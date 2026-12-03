"use client";
import * as React from "react";
import { Check, Copy, Lock, RefreshCw, RotateCw } from "lucide-react";
import {
  faceLabel,
  money,
  multiplierText,
  type Card,
} from "@/lib/market-vouchers";
import { cn } from "@/lib/utils";
import { useStatus, useVText } from "./voucher-controls";

/* One voucher as a physical card. The front carries the face value and
 * state; the back carries the code (unused cards only) and the record.
 * Styling lives in globals.css (`.voucher-card`, `.voucher-surface`) with
 * the tier tokens in tokens.css. The flip is a real button under the faces,
 * so the card works by keyboard; the face turned away is `inert`. */

export type VoucherTier = "paper" | "slate" | "copper" | "silver" | "gold";
const tiers: Record<number, VoucherTier> = {
  100: "paper",
  1000: "slate",
  2000: "copper",
  5000: "silver",
  10000: "gold",
};
export function voucherTier(faceMinor: number): VoucherTier {
  return tiers[faceMinor] ?? "paper";
}
/** The numeral grows with the tier, as the pattern does. */
const numeral: Record<VoucherTier, string> = {
  paper: "text-3xl",
  slate: "text-[2.125rem]",
  copper: "text-4xl",
  silver: "text-[2.75rem]",
  gold: "text-5xl",
};
/** Small status dots: the only places blue may appear on a card. */
const dot: Record<string, string> = {
  held: "bg-emerald-500",
  listed: "bg-sky-500",
  locked: "bg-amber-500",
  redeemed: "bg-slate-400",
  exported: "bg-slate-500",
  frozen: "bg-rose-500",
};
const shell = "aspect-[8/5] min-h-[11.5rem] w-full";
const when = (at?: string | null) => (at ? new Date(at).toLocaleString() : "");
const tail = (id: string) => `…${id.slice(-8)}`;

/** A face of a card: the tier's fill, edge, pattern and ink. */
function Surface({
  tier,
  spent,
  className,
  children,
  ...rest
}: {
  tier: VoucherTier;
  spent?: boolean;
  className?: string;
  children?: React.ReactNode;
} & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-tier={tier}
      data-spent={spent || undefined}
      className={cn("voucher-surface", className)}
      {...rest}
    >
      {children}
    </div>
  );
}

/** The big face value and its caption. */
function Numeral({ faceMinor }: { faceMinor: number }) {
  const t = useVText();
  const tier = voucherTier(faceMinor);
  return (
    <div className="grid gap-0.5">
      <span
        className={cn(
          "font-semibold leading-none tracking-[-0.02em] tabular-nums",
          numeral[tier],
        )}
      >
        {faceLabel(faceMinor)}
      </span>
      <span className="voucher-muted text-xs font-medium">
        {t("Balance card", "余额卡")}
      </span>
    </div>
  );
}

/**
 * The static front of a face value: the shop's offers. `count` above one
 * stacks up to two more cards behind it.
 */
export function VoucherCardArt({
  faceMinor,
  count = 1,
  corner,
  footer,
}: {
  faceMinor: number;
  count?: number;
  /** Top right: badges such as the multiplier. */
  corner?: React.ReactNode;
  /** Bottom row, beside nothing: stock or the seller's tag. */
  footer?: React.ReactNode;
}) {
  const tier = voucherTier(faceMinor);
  const layers = Math.min(2, Math.max(0, count - 1));
  const card = (
    <div className={cn("voucher-card", shell)}>
      <Surface
        tier={tier}
        className="voucher-card__face flex flex-col justify-between p-4"
      >
        <div className="flex min-h-6 flex-wrap items-start justify-end gap-1">
          {corner}
        </div>
        <Numeral faceMinor={faceMinor} />
        <div className="flex min-h-5 items-center justify-between gap-2 text-xs">
          {footer}
        </div>
      </Surface>
    </div>
  );
  if (!layers) return card;
  return (
    <div className="voucher-stack">
      {Array.from({ length: layers }, (_, i) => (
        <Surface
          key={i}
          tier={tier}
          aria-hidden
          className="voucher-stack__layer"
        />
      ))}
      {card}
    </div>
  );
}

/** A badge on a card face: white glass over any tier. */
export function CardBadge({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center gap-1 rounded-md border border-black/10 bg-white/75 px-1.5 text-xs font-medium tabular-nums text-slate-800 backdrop-blur-sm",
        className,
      )}
    >
      {children}
    </span>
  );
}

/** What the back shows in place of a code. */
export type CodeSlot =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; code: string };

/** `AbCd2345` as `AbCd 2345`; a legacy code stays as it is. */
function grouped(code: string) {
  return code.length === 8 ? `${code.slice(0, 4)} ${code.slice(4)}` : code;
}

function CopyCode({ code }: { code: string }) {
  const t = useVText();
  const [copied, setCopied] = React.useState(false);
  React.useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      aria-label={copied ? t("Copied", "已复制") : t("Copy code", "复制卡密")}
      className="pointer-events-auto inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 shadow-sm transition-colors hover:border-slate-400 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onClick={() =>
        void navigator.clipboard.writeText(code).then(
          () => setCopied(true),
          () => setCopied(false),
        )
      }
    >
      {copied ? (
        <Check className="h-4 w-4 text-emerald-700" aria-hidden />
      ) : (
        <Copy className="h-4 w-4" aria-hidden />
      )}
    </button>
  );
}

/**
 * A card the caller holds or held. `onFlip` makes it turn over; `onSelect`
 * adds the corner checkbox, enabled while `selectable`.
 */
export function VoucherCard({
  card,
  flipped,
  onFlip,
  selected = false,
  selectable = false,
  onSelect,
  code,
  onRetryCode,
}: {
  card: Card;
  flipped: boolean;
  onFlip?: () => void;
  selected?: boolean;
  selectable?: boolean;
  onSelect?: (on: boolean) => void;
  code: CodeSlot;
  onRetryCode?: () => void;
}) {
  const t = useVText();
  const status = useStatus();
  const tier = voucherTier(card.faceMinor);
  const frozen = !!card.frozen;
  const key = frozen ? "frozen" : card.state;
  const stateText = frozen ? t("Frozen", "已冻结") : status(card.state);
  const spent = card.state === "redeemed" || card.state === "exported";
  const priced =
    (card.state === "listed" || card.state === "locked") &&
    card.multiplierBps != null;
  const name = t(
    `${faceLabel(card.faceMinor)} card ${card.id.slice(-8)}, ${stateText}`,
    `${faceLabel(card.faceMinor)} 卡片 ${card.id.slice(-8)}，${stateText}`,
  );
  const checkId = React.useId();

  const front = (
    <Surface
      tier={tier}
      spent={spent}
      className="voucher-card__face voucher-card__front flex flex-col justify-between p-4"
      inert={flipped || undefined}
    >
      <div className="flex min-h-6 items-center gap-1.5 pr-9 text-xs font-medium">
        <span
          aria-hidden
          className={cn("h-2 w-2 shrink-0 rounded-full", dot[key])}
        />
        {stateText}
      </div>
      <Numeral faceMinor={card.faceMinor} />
      <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs">
        <span className="voucher-muted font-mono" title={card.id}>
          № {tail(card.id)}
        </span>
        {priced ? (
          <CardBadge>
            {multiplierText(card.effectiveBps ?? card.multiplierBps!)}
            {card.priceMinor != null && card.currency ? (
              <span className="text-slate-500">
                · {money(card.priceMinor, card.currency)}
              </span>
            ) : null}
          </CardBadge>
        ) : card.state === "redeemed" && card.redeemedByOther ? (
          <CardBadge className="text-amber-800">
            {t("Redeemed by someone else", "被他人兑换")}
          </CardBadge>
        ) : onFlip && !frozen && card.state === "held" ? (
          <span className="voucher-muted inline-flex items-center gap-1">
            <RotateCw className="h-3 w-3" aria-hidden />
            {t("Flip for the code", "翻转查看卡密")}
          </span>
        ) : null}
      </div>
    </Surface>
  );

  let codeArea: React.ReactNode;
  if (frozen)
    codeArea = (
      <p className="text-sm font-medium">
        {t("Frozen for review", "已冻结，待审核")}
      </p>
    );
  else if (card.state === "held") {
    codeArea =
      code.kind === "ready" ? (
        <div className="grid gap-1">
          <div className="flex items-center gap-2">
            <span
              className="min-w-0 select-all break-all font-mono text-2xl font-semibold tracking-[0.12em]"
              aria-label={t(`Code ${code.code}`, `卡密 ${code.code}`)}
            >
              {grouped(code.code)}
            </span>
            <CopyCode code={code.code} />
          </div>
          <span className="voucher-muted text-xs">
            {t("Listing this card replaces the code.", "挂售后此卡密将更换")}
          </span>
        </div>
      ) : code.kind === "error" ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 text-sm text-rose-800">{code.message}</span>
          {onRetryCode ? (
            <button
              type="button"
              className="pointer-events-auto inline-flex h-9 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 shadow-sm hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={onRetryCode}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden />
              {t("Retry", "重试")}
            </button>
          ) : null}
        </div>
      ) : (
        <p role="status" className="voucher-muted text-sm">
          {t("Fetching the code…", "正在取卡密…")}
        </p>
      );
  } else if (card.state === "listed" || card.state === "locked")
    codeArea = (
      <p className="flex items-start gap-1.5 text-sm">
        <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
        {t(
          "The code was replaced on listing; no one sees it until a buyer receives the card.",
          "挂售中的卡密已更换，买家收到前任何人都看不到",
        )}
      </p>
    );
  else if (card.state === "exported")
    codeArea = (
      <p className="text-sm">
        {t(
          "An older-format code; it cannot be shown again.",
          "旧格式卡密，无法再次查看",
        )}
      </p>
    );
  else
    codeArea = (
      <p className="text-sm">
        {t("Redeemed; the code no longer works.", "已兑换，卡密已失效")}
      </p>
    );

  const facts: [string, React.ReactNode][] = [
    [t("Card", "卡号"), <span title={card.id}>{tail(card.id)}</span>],
  ];
  if (card.issuedAt) facts.push([t("Issued", "制卡"), when(card.issuedAt)]);
  if (card.sourceOrderId)
    facts.push([
      t("Bought in", "来源订单"),
      <span title={card.sourceOrderId}>{tail(card.sourceOrderId)}</span>,
    ]);
  if (card.state === "locked" && card.orderId)
    facts.push([
      t("Reserved by", "锁定订单"),
      <span title={card.orderId}>{tail(card.orderId)}</span>,
    ]);
  if (card.redeemedAt)
    facts.push([t("Redeemed", "兑换"), when(card.redeemedAt)]);

  const back = (
    <Surface
      tier={tier}
      spent={spent}
      className="voucher-card__face voucher-card__back flex flex-col justify-between gap-2 p-4"
      inert={!flipped || undefined}
    >
      <div className="flex min-h-6 items-center gap-1.5 pr-9 text-xs font-medium">
        <span className="voucher-muted">{t("Code", "卡密")}</span>
        <span className="tabular-nums">{faceLabel(card.faceMinor)}</span>
      </div>
      {codeArea}
      <dl className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-[11px] leading-4">
        {facts.map(([term, value]) => (
          <div key={term} className="flex min-w-0 gap-1">
            <dt className="voucher-muted shrink-0">{term}</dt>
            <dd className="min-w-0 truncate font-mono tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </Surface>
  );

  return (
    <div
      className={cn("voucher-card", shell)}
      data-flipped={flipped}
      data-selected={selected}
      data-interactive={!!onFlip}
    >
      {onFlip ? (
        <button
          type="button"
          className="voucher-card__flip absolute inset-0 z-0 cursor-pointer rounded-[inherit] focus:outline-none"
          aria-pressed={flipped}
          aria-label={
            flipped
              ? t(`${name}. Turn back to the front`, `${name}，翻回正面`)
              : t(`${name}. Turn over`, `${name}，翻到背面`)
          }
          onClick={onFlip}
        />
      ) : null}
      <div className="voucher-card__inner pointer-events-none">
        {front}
        {back}
      </div>
      {onSelect ? (
        <label
          htmlFor={checkId}
          className={cn(
            "absolute right-1.5 top-1.5 z-20 flex h-9 w-9 items-center justify-center rounded-lg",
            selectable ? "cursor-pointer" : "cursor-not-allowed",
          )}
          title={
            selectable
              ? undefined
              : t("This card cannot be selected", "此卡片当前不可选择")
          }
        >
          <input
            id={checkId}
            type="checkbox"
            className="peer sr-only"
            checked={selected}
            disabled={!selectable}
            aria-label={t(`Select ${name}`, `选择 ${name}`)}
            onChange={(e) => onSelect(e.target.checked)}
          />
          <span
            aria-hidden
            className={cn(
              "flex h-5 w-5 items-center justify-center rounded-md border bg-white/90 shadow-sm transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-ring",
              selected ? "border-slate-900 text-slate-900" : "border-slate-400",
              !selectable && "opacity-40",
            )}
          >
            {selected ? (
              <Check className="h-3.5 w-3.5" strokeWidth={3} />
            ) : null}
          </span>
        </label>
      ) : null}
    </div>
  );
}
