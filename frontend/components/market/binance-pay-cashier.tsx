"use client";

/* Hallmark · component: Binance Pay cashier · genre: modern-minimal · theme: existing Router system (light)
 * states: loading · awaiting (scan / app / manual) · cancelling · late · stopped · closed · review · credited · error
 * One order = one whole amount in one coin to one receiving account. The page
 * polls every 3 s (and on focus) until the order is final. Binance yellow is
 * decoration only; every button stays white.
 */

import * as React from "react";
import Link from "next/link";
import { Button, Modal } from "@heroui/react";
import {
  AlertTriangle, CheckCircle2, ChevronDown, Clock3, Loader2, Lock, QrCode, ScanSearch, Smartphone, Wallet, XCircle,
} from "lucide-react";
import { ConfirmAlertDialog } from "@/components/common/confirm-alert-dialog";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { QrCodeSvg } from "@/components/market/qr-code-svg";
import { CopyTextButton, WALLET_INPUT, WALLET_PRIMARY_BUTTON } from "@/components/market/wallet-primitives";
import {
  BINANCE_PAY_CURRENCIES,
  claimBinancePayOrder,
  getBinancePayOrder,
  type BinancePayAvailability,
  type BinancePayCashier as Cashier,
  type BinancePayCurrency,
} from "@/lib/binance-pay-api";
import { closeMarketWalletTopup, type MarketWalletTopup } from "@/lib/market-wallet-api";
import { DASHBOARD_ACCOUNT_WALLET_PATH } from "@/lib/dashboard-nav";
import { formatMinorUsd, formatTopupCountdown } from "@/lib/market-wallet-money";
import { walletErrorText } from "@/lib/wallet-errors";
import { cn } from "@/lib/utils";

type Translate = ReturnType<typeof useLocaleText>["t"];
type PayTab = "scan" | "app" | "manual";

const POLL_MS = 3_000;
const MAX_BACKOFF_MS = 30_000;
const FINAL_STATUS = new Set(["credited", "expired", "cancelled"]);
const TRANSFER_ID = /^\d{8,20}$/;

/** Decoration only: the Binance mark color, never a fill behind text or on a control. */
const BINANCE_YELLOW = "#F0B90B";

const TAB_CLASS = "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

export type BinanceCashierPhase = "awaiting" | "late" | "stopped" | "review" | "closed" | "credited";

export function binanceCashierPhase(cashier: Cashier): BinanceCashierPhase {
  const { order, binance } = cashier;
  if (order.status === "credited") return "credited";
  if (order.status === "review_required" || binance.claimState === "review") return "review";
  if (FINAL_STATUS.has(order.status)) return "closed";
  if (order.buyerAbandonedAt) return "stopped";
  return order.buyerView?.canPay ? "awaiting" : "late";
}

/** Splits a translated sentence around one value so the value can be emphasized. */
function emphasize(t: Translate, key: Parameters<Translate>[0], value: string) {
  const marker = "\u0001";
  const [before, after = ""] = t(key, { amount: marker }).split(marker);
  return <>{before}<strong className="font-semibold text-slate-900">{value}</strong>{after}</>;
}

function BinanceMark({ className }: { className?: string }) {
  // Four small diamonds around a center one: an abstract nod, not the logo.
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className} fill={BINANCE_YELLOW}>
      <path d="M12 3.5 14.6 6.1 12 8.7 9.4 6.1Z" />
      <path d="M17.9 9.4 20.5 12l-2.6 2.6L15.3 12Z" />
      <path d="M6.1 9.4 8.7 12l-2.6 2.6L3.5 12Z" />
      <path d="M12 15.3l2.6 2.6L12 20.5l-2.6-2.6Z" />
      <path d="M12 9.6 14.4 12 12 14.4 9.6 12Z" />
    </svg>
  );
}

/** Title block, shared by the dialog header and the stand-alone page. */
export function BinancePayCashierTitle({ as: Heading = "h2", id }: { as?: "h1" | "h2"; id?: string }) {
  const { t } = useLocaleText();
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl border border-slate-200 bg-white shadow-sm">
        <BinanceMark className="size-6" />
      </span>
      <div className="grid min-w-0">
        <Heading id={id} className="truncate text-base font-semibold tracking-[-0.01em] text-slate-900">{t("binancePay.cashier.title")}</Heading>
        <p className="truncate text-xs text-slate-500">{t("binancePay.cashier.tagline")}</p>
      </div>
    </div>
  );
}

/**
 * Live cashier body. `initial` avoids a first fetch right after creation;
 * `onOrderChange` keeps the wallet lists in step while this page polls.
 */
export function BinancePayCashier({ orderId, initial, onOrderChange, onDone, onCancelled, doneHref }: {
  orderId: string;
  initial?: Cashier | null;
  onOrderChange?: (order: MarketWalletTopup) => void;
  /** Shown as the "Done" action once credited (dialog close). */
  onDone?: () => void;
  /** Called after the buyer cancels; without it the stopped order stays on screen. */
  onCancelled?: () => void;
  /** Used instead of `onDone` on the stand-alone page. */
  doneHref?: string;
}) {
  const { t, locale } = useLocaleText();
  const [cashier, setCashier] = React.useState<Cashier | null>(initial ?? null);
  const [loadError, setLoadError] = React.useState("");
  const [offsetMs, setOffsetMs] = React.useState(() => initial ? Date.parse(initial.binance.serverTime) - Date.now() : 0);
  const [nowMs, setNowMs] = React.useState(() => Date.now());
  const onOrderChangeRef = React.useRef(onOrderChange);
  onOrderChangeRef.current = onOrderChange;
  const lastOrderKey = React.useRef("");

  const accept = React.useCallback((next: Cashier) => {
    const server = Date.parse(next.binance.serverTime);
    if (Number.isFinite(server)) setOffsetMs(server - Date.now());
    setCashier(next);
    setLoadError("");
    const key = `${next.order.status}:${next.order.buyerView?.state}:${next.order.buyerAbandonedAt}:${next.binance.claimState}`;
    if (key !== lastOrderKey.current) {
      lastOrderKey.current = key;
      onOrderChangeRef.current?.(next.order);
    }
  }, []);

  React.useEffect(() => {
    if (initial) lastOrderKey.current = `${initial.order.status}:${initial.order.buyerView?.state}:${initial.order.buyerAbandonedAt}:${initial.binance.claimState}`;
  // Only the first render's snapshot seeds the change detector.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const final = !!cashier && FINAL_STATUS.has(cashier.order.status);

  // Poll until final: every 3 s while visible, right away on focus, with
  // backoff after failures so a flaky network does not hammer the Router.
  React.useEffect(() => {
    if (final) return;
    let active = true;
    let timer: number | undefined;
    let failures = 0;
    const load = async () => {
      window.clearTimeout(timer);
      if (document.visibilityState !== "visible" && cashier) {
        timer = window.setTimeout(() => void load(), POLL_MS);
        return;
      }
      try {
        const next = await getBinancePayOrder(orderId);
        if (!active) return;
        failures = 0;
        accept(next);
        if (FINAL_STATUS.has(next.order.status)) return;
      } catch (cause) {
        if (!active) return;
        failures++;
        if (!cashier) setLoadError(walletErrorText(cause, t));
      }
      timer = window.setTimeout(() => void load(), Math.min(POLL_MS * 2 ** failures, MAX_BACKOFF_MS));
    };
    const wake = () => { if (document.visibilityState === "visible") void load(); };
    timer = window.setTimeout(() => void load(), cashier ? POLL_MS : 0);
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    return () => {
      active = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
    };
  // `cashier` only tells the first run whether to fetch at once.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId, final, accept, t]);

  const phase = cashier ? binanceCashierPhase(cashier) : null;
  React.useEffect(() => {
    if (phase !== "awaiting") return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [phase]);

  if (!cashier) {
    return loadError ? (
      <p role="alert" className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
        <XCircle className="size-4 shrink-0" aria-hidden />{t("binancePay.cashier.loadFailed")} {loadError}
      </p>
    ) : (
      <p role="status" className="flex items-center justify-center gap-2 py-10 text-sm text-slate-500">
        <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />{t("binancePay.cashier.loading")}
      </p>
    );
  }

  const { order, binance } = cashier;
  const amountText = `${binance.amount} ${binance.currency}`;
  const credit = formatMinorUsd(order.creditAmountMinor);

  if (phase === "credited") {
    return (
      <div className="grid justify-items-center gap-4 py-6 text-center animate-fade-in-up">
        <span className="relative grid size-16 place-items-center">
          <span className="absolute inset-0 rounded-full bg-emerald-200/70 motion-safe:animate-ping motion-safe:[animation-iteration-count:2]" aria-hidden />
          <span className="relative grid size-16 place-items-center rounded-full bg-emerald-100 text-emerald-700">
            <CheckCircle2 className="size-8" aria-hidden />
          </span>
        </span>
        <div role="status" className="grid gap-1">
          <p className="text-lg font-semibold text-slate-900">{t("binancePay.cashier.credited")}</p>
          <p className="text-sm text-slate-600">{t("binancePay.cashier.creditedBody", { credit })}</p>
          <p className="text-xs tabular-nums text-slate-500">{amountText}</p>
        </div>
        {onDone ? (
          <button type="button" className={cn(WALLET_PRIMARY_BUTTON, "w-full sm:w-auto")} onClick={onDone}>{t("binancePay.cashier.done")}</button>
        ) : (
          <Link href={doneHref ?? DASHBOARD_ACCOUNT_WALLET_PATH} className={cn(WALLET_PRIMARY_BUTTON, "w-full sm:w-auto")}>
            <Wallet className="size-4" aria-hidden />{t("binancePay.cashier.done")}
          </Link>
        )}
      </div>
    );
  }

  const payUntil = Date.parse(binance.payUntil);
  const secondsLeft = Math.max(0, (payUntil - (nowMs + offsetMs)) / 1000);
  const awaiting = phase === "awaiting" && secondsLeft > 0;

  return (
    <div className="grid min-w-0 gap-4">
      {phase !== "awaiting" ? <PhaseNotice phase={phase!} /> : null}

      <section aria-label={t("binancePay.cashier.amountLabel")} className={cn(
        "grid min-w-0 gap-3 rounded-2xl border border-slate-300 bg-white p-4 shadow-sm sm:p-5",
        !awaiting && "opacity-80",
      )}>
        <div className="flex min-w-0 items-center justify-between gap-3">
          <span className="text-xs font-medium text-slate-500">{t("binancePay.cashier.amountLabel")}</span>
          {awaiting ? (
            <span
              className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium tabular-nums text-slate-700"
              title={t("binancePay.cashier.timeLeft")}
              aria-label={t("binancePay.cashier.timeLeftLabel", { time: formatTopupCountdown(secondsLeft) })}
            >
              <span className={cn("size-1.5 rounded-full pulse-dot", secondsLeft < 120 ? "bg-amber-500" : "bg-emerald-500")} aria-hidden />
              <Clock3 className="size-3.5 text-slate-400" aria-hidden />
              <span aria-hidden>{formatTopupCountdown(secondsLeft)}</span>
            </span>
          ) : null}
        </div>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
          <p className="flex min-w-0 items-baseline gap-2">
            <span className="text-4xl font-semibold tabular-nums tracking-[-0.02em] text-slate-900 sm:text-5xl">{binance.amount}</span>
            <span className="text-lg font-semibold text-slate-500">{binance.currency}</span>
          </p>
          {awaiting ? <CopyTextButton value={binance.amount} label={t("binancePay.cashier.copyAmount")} /> : null}
        </div>
        <p className="text-xs text-slate-500">{t("binancePay.cashier.credit", { credit })}</p>
        {awaiting ? (
          <p className="flex gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm leading-6 text-amber-900">
            <AlertTriangle className="mt-1 size-4 shrink-0 text-amber-600" aria-hidden />
            <span>{emphasize(t, "binancePay.cashier.exactHint", amountText)}</span>
          </p>
        ) : null}
      </section>

      {awaiting && binance.receiverUid ? (
        <PayMethods cashier={cashier} />
      ) : phase === "awaiting" || phase === "late" ? (
        <p className="text-xs text-slate-500">{t("binancePay.cashier.noDetails")}</p>
      ) : null}

      {awaiting ? (
        <p role="status" className="flex items-center gap-2 text-sm text-slate-600">
          <span className="size-2 rounded-full bg-emerald-500 pulse-dot" aria-hidden />
          {t("binancePay.cashier.autoConfirm")}
        </p>
      ) : null}

      <ClaimBox cashier={cashier} defaultOpen={phase === "late" || phase === "stopped" || phase === "closed"} onClaimed={accept} />

      <div className="flex min-w-0 flex-col gap-3 border-t border-slate-200 pt-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="flex min-w-0 items-start gap-2 text-xs leading-5 text-slate-500">
          <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />{t("binancePay.cashier.secure")}
        </p>
        {order.buyerView?.canClose && (phase === "awaiting" || phase === "late") ? (
          <CancelPayment
            cashier={cashier}
            onCancelled={(next) => {
              accept(next);
              onCancelled?.();
            }}
          />
        ) : null}
      </div>
      <span className="sr-only">{new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(new Date(payUntil))}</span>
    </div>
  );
}

/**
 * Stops the order in Router. The slot stays held through the grace period,
 * so a transfer that was already sent still matches and credits.
 */
function CancelPayment({ cashier, onCancelled }: { cashier: Cashier; onCancelled: (next: Cashier) => void }) {
  const { t } = useLocaleText();
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const orderId = cashier.order.id;

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const order = await closeMarketWalletTopup(orderId);
      // The fresh cashier view hides the receiver; if it fails, hide it here.
      const next = await getBinancePayOrder(orderId).catch((): Cashier => ({
        order,
        binance: { ...cashier.binance, receiverUid: null, receiveLink: null, receiveEmail: null, serverTime: new Date().toISOString() },
      }));
      setOpen(false);
      onCancelled(next);
    } catch (cause) {
      setError(walletErrorText(cause, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button type="button" variant="outline" className="min-h-11 w-full shrink-0 sm:w-auto" onPress={() => { setError(""); setOpen(true); }}>
        {t("binancePay.cashier.cancel")}
      </Button>
      <ConfirmAlertDialog
        open={open}
        busy={busy}
        title={t("binancePay.cashier.cancelTitle")}
        description={<>
          {t("binancePay.cashier.cancelBody")}
          {error ? <span role="alert" className="mt-2 block text-destructive">{error}</span> : null}
        </>}
        confirmLabel={t("binancePay.cashier.cancelConfirm")}
        cancelLabel={t("binancePay.cashier.keepPaying")}
        onConfirm={() => void confirm()}
        onOpenChange={(next) => { if (!next && !busy) setOpen(false); }}
      />
    </>
  );
}

function PhaseNotice({ phase }: { phase: BinanceCashierPhase }) {
  const { t } = useLocaleText();
  const content = {
    late: { tone: "border-amber-200 bg-amber-50 text-amber-900", icon: Clock3, title: "binancePay.cashier.late", body: "binancePay.cashier.lateBody" },
    stopped: { tone: "border-slate-300 bg-slate-50 text-slate-800", icon: XCircle, title: "binancePay.cashier.stopped", body: "binancePay.cashier.stoppedBody" },
    closed: { tone: "border-rose-200 bg-rose-50 text-rose-900", icon: XCircle, title: "binancePay.cashier.closed", body: "binancePay.cashier.closedBody" },
    review: { tone: "border-amber-200 bg-amber-50 text-amber-900", icon: AlertTriangle, title: "binancePay.cashier.review", body: "binancePay.cashier.reviewBody" },
  } as const;
  if (phase === "awaiting" || phase === "credited") return null;
  const { tone, icon: Icon, title, body } = content[phase];
  return (
    <div role="status" className={cn("flex gap-3 rounded-xl border px-4 py-3", tone)}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="grid gap-0.5">
        <p className="text-sm font-semibold">{t(title)}</p>
        <p className="text-sm leading-6 opacity-90">{t(body)}</p>
      </div>
    </div>
  );
}

function PayMethods({ cashier }: { cashier: Cashier }) {
  const { t } = useLocaleText();
  const { binance } = cashier;
  const link = binance.receiveLink;
  const uid = binance.receiverUid ?? "";
  const tabs: PayTab[] = link ? ["scan", "app", "manual"] : ["manual"];
  const [tab, setTab] = React.useState<PayTab>(() => {
    if (!link) return "manual";
    try {
      return window.matchMedia("(pointer: coarse)").matches ? "app" : "scan";
    } catch {
      return "scan";
    }
  });
  const baseId = React.useId();
  const current = tabs.includes(tab) ? tab : tabs[0];
  const icons = { scan: QrCode, app: Smartphone, manual: ScanSearch } as const;
  const values = { uid, currency: binance.currency, amount: binance.amount };

  const onKeyDown = (event: React.KeyboardEvent) => {
    const index = tabs.indexOf(current);
    const next = event.key === "ArrowRight" ? tabs[(index + 1) % tabs.length]
      : event.key === "ArrowLeft" ? tabs[(index - 1 + tabs.length) % tabs.length] : null;
    if (!next) return;
    event.preventDefault();
    setTab(next);
    document.getElementById(`${baseId}-tab-${next}`)?.focus();
  };

  return (
    <section aria-label={t("binancePay.cashier.methods")} className="grid min-w-0 gap-3">
      {tabs.length > 1 ? (
        <div role="tablist" aria-label={t("binancePay.cashier.methods")} className="flex min-w-0 gap-1 overflow-x-auto" onKeyDown={onKeyDown}>
          {tabs.map((value) => {
            const on = value === current;
            const Icon = icons[value];
            return (
              <button
                key={value}
                id={`${baseId}-tab-${value}`}
                type="button"
                role="tab"
                aria-selected={on}
                aria-controls={`${baseId}-panel`}
                tabIndex={on ? 0 : -1}
                onClick={() => setTab(value)}
                className={cn(TAB_CLASS, on ? "bg-sky-100 font-semibold text-sky-800" : "bg-slate-100 font-medium text-slate-600 hover:bg-slate-200 hover:text-slate-900")}
              >
                <Icon className="size-3.5" aria-hidden />{t(`binancePay.cashier.tab.${value}`)}
              </button>
            );
          })}
        </div>
      ) : null}
      <div
        id={`${baseId}-panel`}
        role={tabs.length > 1 ? "tabpanel" : undefined}
        aria-labelledby={tabs.length > 1 ? `${baseId}-tab-${current}` : undefined}
        className="grid min-w-0 gap-4 rounded-xl border border-slate-200 bg-slate-50 p-4"
      >
        {current === "scan" && link ? (
          <div className="grid min-w-0 gap-4 sm:grid-cols-[auto_1fr] sm:items-center">
            <div className="justify-self-center rounded-2xl border border-slate-300 bg-white p-3 shadow-sm ring-4 ring-[#F0B90B]/15">
              <QrCodeSvg value={link} label={t("binancePay.cashier.qrLabel")} size={184} />
            </div>
            <Steps items={[
              t("binancePay.cashier.scanStep1"),
              t("binancePay.cashier.scanStep2", values),
              t("binancePay.cashier.scanStep3"),
            ]} />
          </div>
        ) : null}
        {current === "app" && link ? (
          <div className="grid min-w-0 gap-3">
            <a
              href={link}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => { void navigator.clipboard?.writeText(binance.amount).catch(() => {}); }}
              className={cn(WALLET_PRIMARY_BUTTON, "h-12 w-full text-base focus-visible:outline-offset-[-2px]")}
            >
              <Smartphone className="size-4" aria-hidden />{t("binancePay.cashier.openApp")}
            </a>
            <p className="text-xs text-slate-500">{t("binancePay.cashier.openAppCopies")}</p>
            <Steps items={[t("binancePay.cashier.appStep1", values), t("binancePay.cashier.appStep2", values)]} />
            <p className="text-xs text-slate-500">{t("binancePay.cashier.appNoApp")}</p>
          </div>
        ) : null}
        {current === "manual" ? (
          <div className="grid min-w-0 gap-3">
            <dl className="grid min-w-0 divide-y divide-slate-200 rounded-lg border border-slate-300 bg-white">
              <ValueRow label={t("binancePay.cashier.receiverUid")} value={uid} copyLabel={t("binancePay.cashier.copyUid")} mono />
              {binance.receiveEmail ? <ValueRow label={t("binancePay.cashier.receiverEmail")} value={binance.receiveEmail} copyLabel={t("binancePay.cashier.copyEmail")} /> : null}
              <ValueRow label={t("binancePay.cashier.coin")} value={binance.currency} />
              <ValueRow label={t("binancePay.cashier.amount", { currency: binance.currency })} value={binance.amount} copyLabel={t("binancePay.cashier.copyAmount")} mono />
            </dl>
            <p className="text-xs leading-5 text-slate-500">{t("binancePay.cashier.manualPath", values)}</p>
          </div>
        ) : null}
        <p className="flex items-start gap-2 text-xs leading-5 text-slate-600">
          <span className="mt-1.5 size-1.5 shrink-0 rounded-full" style={{ backgroundColor: BINANCE_YELLOW }} aria-hidden />
          {t("binancePay.cashier.uidNote")}
        </p>
      </div>
    </section>
  );
}

function Steps({ items }: { items: string[] }) {
  return (
    <ol className="grid min-w-0 gap-2.5">
      {items.map((item, index) => (
        <li key={index} className="flex min-w-0 gap-3 text-sm leading-6 text-slate-700">
          <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border border-slate-300 bg-white text-[0.7rem] font-semibold tabular-nums text-slate-700" aria-hidden>{index + 1}</span>
          <span className="min-w-0 break-words">{item}</span>
        </li>
      ))}
    </ol>
  );
}

function ValueRow({ label, value, copyLabel, mono = false }: { label: string; value: string; copyLabel?: string; mono?: boolean }) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-3 px-3 py-2.5">
      <div className="grid min-w-0">
        <dt className="text-xs text-slate-500">{label}</dt>
        <dd className={cn("break-all text-sm font-semibold text-slate-900", mono && "font-mono tabular-nums")}>{value}</dd>
      </div>
      {copyLabel ? <CopyTextButton value={value} label={copyLabel} size="sm" /> : null}
    </div>
  );
}

function ClaimBox({ cashier, defaultOpen, onClaimed }: {
  cashier: Cashier;
  defaultOpen: boolean;
  onClaimed: (next: Cashier) => void;
}) {
  const { t } = useLocaleText();
  const { order, binance } = cashier;
  const [open, setOpen] = React.useState(defaultOpen || binance.claimState !== "none");
  const [value, setValue] = React.useState("");
  const [touched, setTouched] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const inputId = React.useId();
  const helpId = `${inputId}-help`;
  React.useEffect(() => { if (defaultOpen) setOpen(true); }, [defaultOpen]);

  const trimmed = value.replace(/\s+/g, "");
  const valid = TRANSFER_ID.test(trimmed);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (!valid || busy) return;
    setBusy(true);
    setError("");
    try {
      onClaimed(await claimBinancePayOrder(order.id, trimmed));
      setValue("");
      setTouched(false);
    } catch (cause) {
      setError(walletErrorText(cause, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <details
      open={open}
      onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}
      className="group min-w-0 rounded-xl border border-slate-300 bg-white"
    >
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 rounded-xl px-4 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <span className="grid min-w-0 flex-1">
          <span className="text-sm font-medium text-slate-900">{t("binancePay.claim.summary")}</span>
          <span className="text-xs text-slate-500">{t("binancePay.claim.summaryHint")}</span>
        </span>
        <ChevronDown className="size-4 shrink-0 text-slate-400 transition-transform duration-200 group-open:rotate-180 motion-reduce:transition-none" aria-hidden />
      </summary>
      <div className="grid min-w-0 gap-3 border-t border-slate-200 px-4 py-3">
        {binance.claimedTransferId ? (
          <p role="status" className={cn("rounded-lg border px-3 py-2 text-sm",
            binance.claimState === "matched" ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : binance.claimState === "review" ? "border-amber-200 bg-amber-50 text-amber-900"
                : "border-sky-200 bg-sky-50 text-sky-900")}>
            {binance.claimState === "matched" ? t("binancePay.claim.matched")
              : binance.claimState === "review" ? t("binancePay.claim.review")
                : t("binancePay.claim.submitted", { id: binance.claimedTransferId })}
          </p>
        ) : (
          <form className="grid min-w-0 gap-2" onSubmit={(event) => void submit(event)} noValidate>
            <p id={helpId} className="text-xs leading-5 text-slate-500">{t("binancePay.claim.help")}</p>
            <label htmlFor={inputId} className="text-sm font-medium text-slate-900">{t("binancePay.claim.label")}</label>
            <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
              <input
                id={inputId}
                inputMode="numeric"
                autoComplete="off"
                spellCheck={false}
                value={value}
                maxLength={32}
                onChange={(event) => { setValue(event.target.value); setError(""); }}
                onBlur={() => setTouched(!!value)}
                aria-invalid={touched && !valid}
                aria-describedby={helpId}
                placeholder="2834xxxxxxxxxxxxxx"
                className={cn(WALLET_INPUT, "flex-1 font-mono tabular-nums")}
                disabled={busy}
              />
              <button type="submit" disabled={busy || !trimmed} className={cn(WALLET_PRIMARY_BUTTON, "sm:w-auto")}>
                {busy ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> : null}
                {t("binancePay.claim.submit")}
              </button>
            </div>
            {touched && !valid ? <p className="text-xs text-destructive">{t("binancePay.claim.invalid")}</p> : null}
            {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          </form>
        )}
      </div>
    </details>
  );
}

/** Wide dialog on desktop, full screen on phones. Closing never stops the order; "Cancel payment" does. */
export function BinancePayCashierDialog({ cashier, onClose, onOrderChange }: {
  cashier: Cashier | null;
  onClose: () => void;
  onOrderChange?: (order: MarketWalletTopup) => void;
}) {
  const titleId = React.useId();
  return (
    <Modal.Backdrop isOpen={!!cashier} onOpenChange={(open) => { if (!open) onClose(); }}>
      <Modal.Container placement="center" className="p-0 sm:p-4">
        <Modal.Dialog aria-labelledby={titleId} className="light flex h-dvh w-full max-w-none flex-col overflow-hidden rounded-none !bg-white !text-slate-900 sm:h-auto sm:max-h-[calc(100dvh-2rem)] sm:max-w-[40rem] sm:rounded-2xl">
          <Modal.CloseTrigger />
          <Modal.Header className="pr-14">
            <BinancePayCashierTitle id={titleId} />
          </Modal.Header>
          <Modal.Body className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {cashier ? (
              <BinancePayCashier
                key={cashier.order.id}
                orderId={cashier.order.id}
                initial={cashier}
                onOrderChange={onOrderChange}
                onDone={onClose}
                onCancelled={onClose}
              />
            ) : null}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

/**
 * Coin choice for one whole amount. A coin whose (amount, coin) slot is held
 * by another buyer on every receiving account is disabled, never hidden.
 */
export function BinancePayCurrencyPicker({ name, amountMinor, availability, value, loading, error, disabled, onChange }: {
  name: string;
  amountMinor: number | null;
  availability: BinancePayAvailability | null;
  value: BinancePayCurrency | "";
  loading: boolean;
  error: string;
  disabled: boolean;
  onChange: (currency: BinancePayCurrency) => void;
}) {
  const { t } = useLocaleText();
  const amount = amountMinor != null ? String(amountMinor / 100) : "";
  const noneAvailable = !!availability && availability.wholeAmount && !availability.currencies.some((item) => item.available);
  return (
    <fieldset className="grid min-w-0 gap-2 text-sm">
      <legend className="mb-1">{t("binancePay.form.currency")}</legend>
      <div role="radiogroup" aria-label={t("binancePay.form.currency")} aria-busy={loading} className="grid grid-cols-2 gap-2">
        {BINANCE_PAY_CURRENCIES.map((currency) => {
          const busy = !!availability && !availability.currencies.find((item) => item.currency === currency)?.available;
          return (
            <label key={currency} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border border-border bg-card px-3 py-2 transition-colors hover:border-accent/30 has-[:checked]:border-accent has-[:checked]:bg-accent/5 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50">
              <input
                type="radio" name={name} value={currency}
                checked={value === currency} disabled={disabled || !availability || busy}
                onChange={() => onChange(currency)}
                className="size-4 accent-primary"
              />
              <span className="grid min-w-0">
                <span className="font-semibold">{currency}</span>
                <span className="truncate text-xs text-muted-foreground">{busy ? t("binancePay.form.currencyBusy") : `1 ${currency} = 1 USD`}</span>
              </span>
            </label>
          );
        })}
      </div>
      <p role={error || noneAvailable ? "alert" : undefined} className={cn("min-h-[1lh] text-xs", error || noneAvailable ? "text-destructive" : "text-muted-foreground")}>
        {error ? error
          : loading && !availability ? t("binancePay.form.checking")
            : noneAvailable ? t("binancePay.form.noneAvailable")
              : value && amount ? t("binancePay.form.rule", { amount, currency: value }) : ""}
      </p>
    </fieldset>
  );
}
