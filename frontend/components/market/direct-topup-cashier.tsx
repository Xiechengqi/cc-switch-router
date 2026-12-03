"use client";

/* Hallmark · component: DujiaoPay in-site (direct) cashier
 * genre: modern-minimal · theme: existing Router system (light)
 * states: checking · payable · confirming · unavailable · stopped · closed · credited · rate-limited · error · cancelling
 * One order = one fixed chain and token. Router asks the gateway for the
 * address and exact amount at most every 5 s, and only shows them while the
 * order can still be paid. Used by the stand-alone /wallet-checkout page and
 * by the dialog that the top-up form opens (and reopens after a refresh).
 */

import * as React from "react";
import Link from "next/link";
import { Button, Modal } from "@heroui/react";
import { AlertTriangle, ArrowLeft, CheckCircle2, Clock3, Loader2, Lock, XCircle } from "lucide-react";
import { ConfirmAlertDialog } from "@/components/common/confirm-alert-dialog";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { QrCodeSvg } from "@/components/market/qr-code-svg";
import {
  CopyTextButton,
  WALLET_PRIMARY_BUTTON,
  WALLET_SECONDARY_BUTTON,
  WalletBadge,
  WalletSectionLabel,
} from "@/components/market/wallet-primitives";
import { ApiError } from "@/lib/api";
import {
  closeMarketWalletTopup,
  getMarketWalletTopup,
  getMarketWalletTopupPaymentInstructions,
  type MarketTopupPaymentInstructions,
  type MarketWalletTopup,
} from "@/lib/market-wallet-api";
import { formatTopupCountdown } from "@/lib/market-wallet-money";
import { walletErrorText } from "@/lib/wallet-errors";
import { cn } from "@/lib/utils";

type Translate = ReturnType<typeof useLocaleText>["t"];
type PollState = "checking" | "live" | "rate_limited" | "error";

const CLOSED_STATUS = new Set(["credited", "expired", "cancelled"]);
const PAYABILITY_KEYS = new Set([
  "buyer_stopped", "cancel_pending", "order_changed", "gateway_closed", "payment_processing",
  "gateway_unknown", "payment_evidence", "deadline_passed", "checkout_unavailable",
]);
const INSTRUCTIONS_INTERVAL_MS = 5_000;
const MAX_BACKOFF_MS = 30_000;
/** Refresh the order record on every Nth instructions poll (~15 s). */
const ORDER_REFRESH_EVERY = 3;
/** Dashboard heading style: quiet, not the marketing mono pill. */
const DIALOG_LABEL = "text-xs font-semibold uppercase tracking-wide text-slate-500";

/** True for a DujiaoPay order that is paid in-site rather than on the hosted checkout. */
export function isDirectTopup(order: Pick<MarketWalletTopup, "orderMode" | "paymentTokenId">) {
  return order.orderMode === "direct" && !order.paymentTokenId?.startsWith("binance-");
}

/** Worth reopening after a refresh: not final and not stopped by the buyer. */
export function isOpenDirectTopup(order: MarketWalletTopup) {
  return isDirectTopup(order) && !CLOSED_STATUS.has(order.status) && !order.buyerAbandonedAt;
}

function payabilityText(t: Translate, reason: string | null | undefined) {
  const key = reason === "payable" ? "checkout_unavailable" : reason && PAYABILITY_KEYS.has(reason) ? reason : "gateway_unknown";
  return t(`marketWallet.payability.${key}` as Parameters<Translate>[0]);
}

function usdText(minor: number, locale: string) {
  return new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(minor / 100);
}

function retryAfterMs(cause: ApiError): number | null {
  const details = cause.details ?? {};
  for (const key of ["retryAfterSeconds", "retryAfter", "retry_after"]) {
    const value = Number(details[key]);
    if (Number.isFinite(value) && value > 0) return Math.min(value * 1000, MAX_BACKOFF_MS);
  }
  return null;
}

/**
 * Polls the order and, while it can be paid, the gateway's payment
 * instructions: every 5 s, backing off to 30 s on errors or 429s, and
 * stopping once the order is final.
 */
function useDirectCheckout(topupId: string, initialOrder: MarketWalletTopup, onOrderChange?: (order: MarketWalletTopup) => void) {
  const [order, setOrder] = React.useState(initialOrder);
  const [instructions, setInstructions] = React.useState<MarketTopupPaymentInstructions | null>(null);
  const [pollState, setPollState] = React.useState<PollState>("checking");
  const [lastCheckedAt, setLastCheckedAt] = React.useState<number | null>(null);
  const [serverOffsetMs, setServerOffsetMs] = React.useState(0);
  const [nowMs, setNowMs] = React.useState(() => Date.now());
  const orderRef = React.useRef(initialOrder);
  const onOrderChangeRef = React.useRef(onOrderChange);
  onOrderChangeRef.current = onOrderChange;
  const closed = CLOSED_STATUS.has(order.status);

  const acceptOrder = React.useCallback((next: MarketWalletTopup) => {
    orderRef.current = next;
    setOrder(next);
    if (CLOSED_STATUS.has(next.status) || next.buyerAbandonedAt) setInstructions(null);
    onOrderChangeRef.current?.(next);
  }, []);

  React.useEffect(() => {
    if (closed) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [closed]);

  React.useEffect(() => {
    let active = true;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let delayMs = INSTRUCTIONS_INTERVAL_MS;
    let tick = 0;

    const refreshOrder = async () => {
      const next = await getMarketWalletTopup(topupId);
      if (active) acceptOrder(next);
      return next;
    };

    const poll = async () => {
      if (!active) return;
      tick += 1;
      try {
        let current = orderRef.current;
        if (tick % ORDER_REFRESH_EVERY === 0 || current.status !== "pending") {
          current = await refreshOrder();
          if (!active) return;
        }
        if (CLOSED_STATUS.has(current.status)) {
          setInstructions(null);
          setPollState("live");
          return; // Terminal: stop polling.
        }
        const payableOrder = current.status === "pending" && !current.buyerAbandonedAt
          && current.hasPaymentInstructions !== false;
        if (payableOrder) {
          const next = await getMarketWalletTopupPaymentInstructions(topupId);
          if (!active) return;
          // A cancel may have landed while this request was in flight.
          if (orderRef.current.buyerAbandonedAt || CLOSED_STATUS.has(orderRef.current.status)) {
            setInstructions(null);
          } else {
            setInstructions(next);
          }
          const offset = Date.parse(next.serverNow) - Date.now();
          if (Number.isFinite(offset)) setServerOffsetMs(offset);
          if (!next.canPay && !["pending", "awaiting_payment", "confirming"].includes(next.gatewayStatus)) {
            // The gateway order is ending; pick up the local outcome promptly.
            current = await refreshOrder();
            if (!active) return;
            if (CLOSED_STATUS.has(current.status)) {
              setInstructions(null);
              setPollState("live");
              return;
            }
          }
        } else {
          setInstructions(null);
        }
        setPollState("live");
        setLastCheckedAt(Date.now());
        delayMs = INSTRUCTIONS_INTERVAL_MS;
      } catch (cause) {
        if (!active) return;
        if (cause instanceof ApiError && cause.status === 429) {
          setPollState("rate_limited");
          delayMs = retryAfterMs(cause) ?? Math.min(delayMs * 2, MAX_BACKOFF_MS);
        } else if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500 && cause.status !== 408) {
          // The order is gone or not ours: polling cannot recover.
          setPollState("error");
          setInstructions(null);
          return;
        } else {
          setPollState("error");
          delayMs = Math.min(delayMs * 2, MAX_BACKOFF_MS);
        }
      }
      if (active) timeout = setTimeout(() => void poll(), delayMs);
    };

    void poll();
    return () => {
      active = false;
      if (timeout) clearTimeout(timeout);
    };
  }, [topupId, acceptOrder]);

  const serverNowMs = nowMs + serverOffsetMs;
  const expiresMs = instructions?.expiresAt ? Date.parse(instructions.expiresAt) : Number.NaN;
  const remainingSeconds = Number.isFinite(expiresMs) ? Math.max(0, Math.ceil((expiresMs - serverNowMs) / 1000)) : null;
  const windowEnded = remainingSeconds === 0;
  const payable = !!instructions?.canPay && !!instructions.payAddress && !!instructions.payableAmount
    && !windowEnded && !closed && !order.buyerAbandonedAt && order.status === "pending";
  return {
    order,
    acceptOrder,
    instructions,
    pollState,
    lastCheckedAt,
    closed,
    remainingSeconds,
    windowEnded,
    payable,
    confirming: instructions?.gatewayStatus === "confirming",
    fiatMinor: instructions?.fiatAmountMinor ?? order.amountMinor,
    symbol: instructions?.tokenSymbol ?? "",
    chainName: instructions?.chainName ?? instructions?.chain ?? "",
  };
}

type CheckoutView = ReturnType<typeof useDirectCheckout>;

function statusLineText(t: Translate, locale: string, view: CheckoutView) {
  const { pollState, closed, lastCheckedAt } = view;
  if (pollState === "checking") return t("marketCheckout.poll.checking");
  if (pollState === "rate_limited") return t("marketCheckout.poll.rateLimited");
  if (pollState === "error") return t("marketCheckout.poll.error");
  if (closed) return t("marketCheckout.poll.stopped");
  return lastCheckedAt
    ? t("marketCheckout.poll.live", { time: new Intl.DateTimeFormat(locale, { timeStyle: "medium" }).format(lastCheckedAt) })
    : t("marketCheckout.poll.checking");
}

function StatusLine({ view }: { view: CheckoutView }) {
  const { locale, t } = useLocaleText();
  return (
    <p role="status" aria-live="polite" className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
      {!view.closed && view.pollState !== "error" ? <span className="size-1.5 shrink-0 rounded-full bg-accent pulse-dot" aria-hidden="true" /> : null}
      {statusLineText(t, locale, view)}
    </p>
  );
}

function notPayableText(t: Translate, view: CheckoutView) {
  const { order, instructions, windowEnded, pollState } = view;
  if (order.buyerAbandonedAt) return payabilityText(t, "buyer_stopped");
  if (order.status === "verifying") return t("marketCheckout.verifying");
  if (order.status === "review_required") return t("marketWallet.reviewHelp");
  if (["created", "creating", "create_unknown"].includes(order.status)) return t("marketCheckout.creating");
  if (windowEnded) return payabilityText(t, "deadline_passed");
  if (instructions) return payabilityText(t, instructions.payabilityReason);
  if (pollState === "error") return t("marketCheckout.loadFailed");
  return payabilityText(t, "gateway_unknown");
}

/** Loading line, or why the order cannot be paid right now. */
function NotPayableNotice({ view }: { view: CheckoutView }) {
  const { t } = useLocaleText();
  if (view.pollState === "checking" && !view.instructions) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />{t("marketCheckout.loading")}
      </p>
    );
  }
  return (
    <p className="flex items-start gap-2 text-sm text-amber-800">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      {notPayableText(t, view)}
    </p>
  );
}

function Countdown({ seconds }: { seconds: number }) {
  const { t } = useLocaleText();
  return (
    <p className={cn(
      "inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-sm font-medium tabular-nums",
      seconds <= 300 ? "bg-amber-100 text-amber-900" : "bg-muted text-foreground",
    )}>
      <Clock3 className="size-4" aria-hidden="true" />
      <span>{t("marketCheckout.expiresIn", { time: formatTopupCountdown(seconds) })}</span>
    </p>
  );
}

function SendWarning({ view }: { view: CheckoutView }) {
  const { t } = useLocaleText();
  return (
    <div role="note" className="flex gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm leading-relaxed text-amber-950">
      <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-700" aria-hidden="true" />
      <div className="grid gap-1">
        <p className="font-semibold">{t("marketCheckout.warningTitle", { amount: view.instructions?.payableAmount ?? "", symbol: view.symbol, chain: view.chainName })}</p>
        <p>{t("marketCheckout.warningBody")}</p>
      </div>
    </div>
  );
}

function FeeBreakdown({ order }: { order: MarketWalletTopup }) {
  const { locale, t } = useLocaleText();
  return (
    <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-xs tabular-nums">
      <dt className="text-muted-foreground">{t("walletPolicy.credit")}</dt><dd>{usdText(order.creditAmountMinor ?? order.amountMinor, locale)}</dd>
      <dt className="text-muted-foreground">{t("walletPolicy.fee", { rate: (order.platformFeeRateBps ?? 0) / 100 })}</dt><dd>{usdText(order.platformFeeMinor ?? 0, locale)}</dd>
      <dt className="font-medium">{t("walletPolicy.total")}</dt><dd>{usdText(order.amountMinor, locale)}</dd>
    </dl>
  );
}

function ConfirmationProgress({ instructions }: { instructions: MarketTopupPaymentInstructions }) {
  const { t } = useLocaleText();
  const confirmations = Math.max(0, instructions.confirmations ?? 0);
  const required = instructions.minConfirmations && instructions.minConfirmations > 0 ? instructions.minConfirmations : null;
  const percent = required ? Math.min(100, Math.round((confirmations / required) * 100)) : null;
  return (
    <div className="grid gap-2 rounded-xl border border-accent/20 bg-accent/5 p-4">
      <p className="text-sm font-semibold text-foreground">{t("marketCheckout.confirmingTitle")}</p>
      <div
        role="progressbar"
        aria-label={t("marketCheckout.confirmingTitle")}
        aria-valuemin={0}
        aria-valuemax={required ?? undefined}
        aria-valuenow={required ? Math.min(confirmations, required) : undefined}
        aria-valuetext={required
          ? t("marketCheckout.confirmations", { count: confirmations, required })
          : t("marketCheckout.confirmationsUnknown", { count: confirmations })}
        className="h-2 overflow-hidden rounded-full bg-muted"
      >
        <div
          className={`h-full rounded-full bg-gradient-to-r from-[#0052FF] to-[#4D7CFF] transition-[width] duration-700 ease-out motion-reduce:transition-none ${percent == null ? "w-1/3 animate-pulse motion-reduce:animate-none" : ""}`}
          style={percent == null ? undefined : { width: `${Math.max(percent, 4)}%` }}
        />
      </div>
      <p className="text-xs tabular-nums text-muted-foreground">
        {required
          ? t("marketCheckout.confirmations", { count: confirmations, required })
          : t("marketCheckout.confirmationsUnknown", { count: confirmations })}
      </p>
      <p className="text-xs text-muted-foreground">{t("marketCheckout.confirmingHelp")}</p>
    </div>
  );
}

function closedText(t: Translate, order: MarketWalletTopup) {
  if (order.status === "credited") return t("marketCheckout.credited");
  if (order.localCloseReason === "never_created") return t("marketCheckout.closedNeverCreated");
  return order.status === "expired" ? t("marketCheckout.closedExpired") : t("marketCheckout.closedCancelled");
}

function ClosedState({ order, action, className }: { order: MarketWalletTopup; action: React.ReactNode; className?: string }) {
  const { t } = useLocaleText();
  const credited = order.status === "credited";
  return (
    <section className={cn(
      "relative grid gap-4 rounded-2xl border p-6 sm:p-8",
      credited ? "border-emerald-200 bg-emerald-50/60" : "border-border bg-card",
      className,
    )}>
      <p className="flex items-start gap-3 text-base">
        {credited
          ? <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-emerald-700" aria-hidden="true" />
          : <XCircle className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden="true" />}
        <span role="status">{closedText(t, order)}</span>
      </p>
      {!credited ? <p className="text-sm text-muted-foreground">{t("marketCheckout.closedHelp")}</p> : null}
      {action}
    </section>
  );
}

/**
 * Asks the Router to close the order: the gateway order is cancelled when it
 * still can be, otherwise the order is stopped locally. A payment that was
 * already sent still credits once confirmed.
 */
function CancelPayment({ order, onCancelled }: { order: MarketWalletTopup; onCancelled: (next: MarketWalletTopup) => void }) {
  const { t } = useLocaleText();
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await closeMarketWalletTopup(order.id);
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
        {t("marketCheckout.cancel")}
      </Button>
      <ConfirmAlertDialog
        open={open}
        busy={busy}
        title={t("marketCheckout.cancelTitle")}
        description={<>
          {t("marketCheckout.cancelBody")}
          {error ? <span role="alert" className="mt-2 block text-destructive">{error}</span> : null}
        </>}
        confirmLabel={t("marketCheckout.cancelConfirm")}
        cancelLabel={t("marketCheckout.keepPaying")}
        onConfirm={() => void confirm()}
        onOpenChange={(next) => { if (!next && !busy) setOpen(false); }}
      />
    </>
  );
}

function canCancel(view: CheckoutView) {
  return !view.closed && !view.order.buyerAbandonedAt && !!view.order.buyerView?.canClose;
}

// ---------------------------------------------------------------------------
// Stand-alone page

/** Full-page in-site checkout at /wallet-checkout/?topup=<id>. */
export function DirectTopupCheckoutPage({ topupId, initialOrder, backHref }: {
  topupId: string;
  initialOrder: MarketWalletTopup;
  backHref: string;
}) {
  const { locale, t } = useLocaleText();
  const view = useDirectCheckout(topupId, initialOrder);
  const { order, instructions, closed, payable, confirming, remainingSeconds, fiatMinor, symbol, chainName } = view;
  const headingRef = React.useRef<HTMLHeadingElement>(null);

  // Move focus to the outcome so screen-reader users hear the final state.
  React.useEffect(() => {
    if (closed) headingRef.current?.focus();
  }, [closed]);

  const backLink = (
    <Link href={backHref} className={`${WALLET_SECONDARY_BUTTON} justify-self-start`}>
      <ArrowLeft className="size-4" aria-hidden="true" />{t("marketWallet.checkoutRedirectReturn")}
    </Link>
  );

  return (
    <main className="relative mx-auto grid min-h-screen w-full max-w-5xl content-start gap-8 overflow-hidden px-4 py-10 sm:px-6 sm:py-14" aria-labelledby="direct-checkout-title">
      {/* Ambient accent glow, felt more than seen. */}
      <div aria-hidden="true" className="pointer-events-none absolute -right-40 -top-40 size-[28rem] rounded-full bg-[#0052FF]/[0.06] blur-[120px]" />

      <header className="relative grid gap-3">
        <WalletSectionLabel pulse={!closed && payable}>{t("marketCheckout.label")}</WalletSectionLabel>
        <h1 id="direct-checkout-title" ref={headingRef} tabIndex={-1} className="font-display text-3xl leading-tight tracking-[-0.02em] outline-none sm:text-[2.75rem]">
          {order.status === "credited"
            ? t("marketCheckout.creditedTitle")
            : closed
              ? t("marketCheckout.closedTitle")
              : <>{t("marketCheckout.title")}{" "}<span className="bg-gradient-to-r from-[#0052FF] to-[#4D7CFF] bg-clip-text text-transparent">{usdText(fiatMinor, locale)}</span></>}
        </h1>
        {!closed ? <p className="max-w-2xl text-base leading-relaxed text-muted-foreground">{t("marketCheckout.subtitle")}</p> : null}
      </header>

      {closed ? (
        <ClosedState
          order={order}
          className="max-w-2xl shadow-[0_4px_6px_rgba(0,0,0,0.07)]"
          action={
            <Link href={backHref} className={`${order.status === "credited" ? WALLET_PRIMARY_BUTTON : WALLET_SECONDARY_BUTTON} justify-self-start`}>
              {order.status === "credited" ? null : <ArrowLeft className="size-4" aria-hidden="true" />}
              {t("marketWallet.checkoutRedirectReturn")}
            </Link>
          }
        />
      ) : payable && instructions ? (
        <div className="relative grid min-w-0 gap-6 lg:grid-cols-[0.9fr_1.1fr]">
          <section aria-label={t("marketCheckout.qrSection")} className="grid min-w-0 content-start justify-items-center gap-4 rounded-2xl border border-border bg-white p-6 shadow-[0_10px_15px_rgba(0,0,0,0.08)] sm:p-8">
            <div className="rounded-xl border border-border p-2">
              <QrCodeSvg value={instructions.payAddress!} size={232} label={t("marketCheckout.qrLabel", { chain: chainName, symbol })} />
            </div>
            <p className="text-center text-sm text-muted-foreground">{t("marketCheckout.qrHelp", { chain: chainName })}</p>
            {remainingSeconds != null ? <Countdown seconds={remainingSeconds} /> : null}
          </section>

          <section aria-label={t("marketCheckout.detailsSection")} className="grid min-w-0 content-start gap-5 rounded-2xl border border-border bg-card p-6 shadow-[0_4px_6px_rgba(0,0,0,0.07)] sm:p-8">
            <div className="flex flex-wrap gap-2">
              <WalletBadge tone="accent">{symbol}</WalletBadge>
              <WalletBadge>{chainName}</WalletBadge>
            </div>
            <div className="grid gap-2">
              <p className="font-mono text-xs uppercase tracking-[0.15em] text-muted-foreground">{t("marketCheckout.exactAmount")}</p>
              <div className="flex min-w-0 items-start gap-3">
                <p className="min-w-0 flex-1 break-all font-mono text-3xl font-semibold tabular-nums tracking-tight sm:text-4xl">
                  {instructions.payableAmount}<span className="ml-2 text-lg font-medium text-muted-foreground sm:text-xl">{symbol}</span>
                </p>
                <CopyTextButton value={instructions.payableAmount!} label={t("marketCheckout.copyAmount")} />
              </div>
              <p className="text-xs text-muted-foreground">{t("marketCheckout.fiatEquivalent", { amount: usdText(fiatMinor, locale) })}</p>
              <FeeBreakdown order={order} />
            </div>
            <div className="grid gap-2">
              <p className="font-mono text-xs uppercase tracking-[0.15em] text-muted-foreground">{t("marketCheckout.address", { chain: chainName })}</p>
              <div className="flex min-w-0 items-start gap-3 rounded-xl bg-muted/60 p-3">
                <p className="min-w-0 flex-1 break-all font-mono text-sm leading-6">{instructions.payAddress}</p>
                <CopyTextButton value={instructions.payAddress!} label={t("marketCheckout.copyAddress")} />
              </div>
            </div>
            <SendWarning view={view} />
            {confirming ? <ConfirmationProgress instructions={instructions} /> : null}
          </section>
        </div>
      ) : (
        <section className="relative grid max-w-2xl gap-4 rounded-2xl border border-border bg-card p-6 shadow-[0_4px_6px_rgba(0,0,0,0.07)] sm:p-8">
          {confirming && instructions ? <ConfirmationProgress instructions={instructions} /> : null}
          <NotPayableNotice view={view} />
          {backLink}
        </section>
      )}

      <footer className="relative flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5">
        <StatusLine view={view} />
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
          {payable ? (
            <Link href={backHref} className="inline-flex min-h-11 items-center justify-center gap-1 text-sm font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              <ArrowLeft className="size-4" aria-hidden="true" />{t("marketWallet.checkoutRedirectReturn")}
            </Link>
          ) : null}
          {canCancel(view) ? <CancelPayment order={order} onCancelled={view.acceptOrder} /> : null}
        </div>
      </footer>
    </main>
  );
}

// ---------------------------------------------------------------------------
// Dialog

function DialogCashier({ topupId, initialOrder, onOrderChange, onDone, onCancelled }: {
  topupId: string;
  initialOrder: MarketWalletTopup;
  onOrderChange?: (order: MarketWalletTopup) => void;
  onDone: () => void;
  onCancelled: () => void;
}) {
  const { locale, t } = useLocaleText();
  const view = useDirectCheckout(topupId, initialOrder, onOrderChange);
  const { order, instructions, closed, payable, confirming, remainingSeconds, fiatMinor, symbol, chainName } = view;

  if (closed) {
    return (
      <ClosedState
        order={order}
        className="animate-fade-in-up"
        action={
          <button type="button" className={cn(WALLET_PRIMARY_BUTTON, "w-full sm:w-auto sm:justify-self-start")} onClick={onDone}>
            {t("marketCheckout.done")}
          </button>
        }
      />
    );
  }

  return (
    <div className="grid min-w-0 gap-5">
      {payable && instructions ? (
        <>
          <div className="grid min-w-0 gap-5 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-start">
            <section aria-label={t("marketCheckout.qrSection")} className="grid justify-items-center gap-3">
              <div className="rounded-xl border border-slate-300 bg-white p-2">
                <QrCodeSvg value={instructions.payAddress!} size={184} label={t("marketCheckout.qrLabel", { chain: chainName, symbol })} />
              </div>
              <p className="max-w-[13rem] text-center text-xs text-muted-foreground">{t("marketCheckout.qrHelp", { chain: chainName })}</p>
              {remainingSeconds != null ? <Countdown seconds={remainingSeconds} /> : null}
            </section>

            <section aria-label={t("marketCheckout.detailsSection")} className="grid min-w-0 content-start gap-4">
              <div className="flex flex-wrap gap-2">
                <WalletBadge tone="accent">{symbol}</WalletBadge>
                <WalletBadge>{chainName}</WalletBadge>
              </div>
              <div className="grid gap-1.5">
                <p className={DIALOG_LABEL}>{t("marketCheckout.exactAmount")}</p>
                <div className="flex min-w-0 items-start gap-3">
                  <p className="min-w-0 flex-1 break-all font-mono text-2xl font-semibold tabular-nums tracking-tight sm:text-3xl">
                    {instructions.payableAmount}<span className="ml-2 text-base font-medium text-muted-foreground">{symbol}</span>
                  </p>
                  <CopyTextButton value={instructions.payableAmount!} label={t("marketCheckout.copyAmount")} />
                </div>
                <p className="text-xs text-muted-foreground">{t("marketCheckout.fiatEquivalent", { amount: usdText(fiatMinor, locale) })}</p>
              </div>
              <div className="grid gap-1.5">
                <p className={DIALOG_LABEL}>{t("marketCheckout.address", { chain: chainName })}</p>
                <div className="flex min-w-0 items-start gap-3 rounded-xl border border-slate-300 bg-slate-50 p-3">
                  <p className="min-w-0 flex-1 break-all font-mono text-sm leading-6">{instructions.payAddress}</p>
                  <CopyTextButton value={instructions.payAddress!} label={t("marketCheckout.copyAddress")} />
                </div>
              </div>
              <FeeBreakdown order={order} />
            </section>
          </div>
          <SendWarning view={view} />
          {confirming ? <ConfirmationProgress instructions={instructions} /> : null}
        </>
      ) : (
        <div className="grid gap-4 rounded-xl border border-slate-300 bg-slate-50 p-4">
          {confirming && instructions ? <ConfirmationProgress instructions={instructions} /> : null}
          <NotPayableNotice view={view} />
        </div>
      )}

      <div className="flex min-w-0 flex-col gap-3 border-t border-slate-200 pt-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="grid min-w-0 gap-1">
          <StatusLine view={view} />
          <p className="flex min-w-0 items-start gap-2 text-xs leading-5 text-slate-500">
            <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />{t("marketCheckout.closeKeepsOrder")}
          </p>
        </div>
        {canCancel(view) ? (
          <CancelPayment
            order={order}
            onCancelled={(next) => {
              view.acceptOrder(next);
              onCancelled();
            }}
          />
        ) : null}
      </div>
    </div>
  );
}

/** Wide dialog on desktop, full screen on phones. Closing never stops the order; "Cancel payment" does. */
export function DirectTopupCashierDialog({ order, onClose, onOrderChange }: {
  order: MarketWalletTopup | null;
  onClose: () => void;
  onOrderChange?: (order: MarketWalletTopup) => void;
}) {
  const { locale, t } = useLocaleText();
  const titleId = React.useId();
  return (
    <Modal.Backdrop isOpen={!!order} onOpenChange={(open) => { if (!open) onClose(); }}>
      <Modal.Container placement="center" className="p-0 sm:p-4">
        <Modal.Dialog aria-labelledby={titleId} className="light flex h-dvh w-full max-w-none flex-col overflow-hidden rounded-none !bg-white !text-slate-900 sm:h-auto sm:max-h-[calc(100dvh-2rem)] sm:max-w-[44rem] sm:rounded-2xl">
          <Modal.CloseTrigger />
          <Modal.Header className="pr-14">
            <div className="grid min-w-0">
              <h2 id={titleId} className="truncate text-base font-semibold tracking-[-0.01em] text-slate-900">
                {t("marketCheckout.title")}{order ? <> <span className="tabular-nums">{usdText(order.amountMinor, locale)}</span></> : null}
              </h2>
              <p className="truncate text-xs text-slate-500">{t("marketCheckout.subtitle")}</p>
            </div>
          </Modal.Header>
          <Modal.Body className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {order ? (
              <DialogCashier
                key={order.id}
                topupId={order.id}
                initialOrder={order}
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
