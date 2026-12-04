"use client";
/* The shop's "Mine" tab: what the buyer has here. Their orders (unpaid ones
 * first), every card they hold as its own card (flip an unused one for its
 * code, or select several to export or redeem), and a form to redeem any
 * code. Issuing and listing live under the Selling tab. */
import * as React from "react";
import { Button } from "@heroui/react";
import { notifyMarketBalanceChanged } from "@/lib/market-balance-events";
import {
  money,
  parseVoucherCodes,
  VOUCHER_CODES_PER_SUBMIT,
} from "@/lib/market-vouchers";
import { cn } from "@/lib/utils";
import {
  errorLine,
  field,
  heading,
  useVText,
  type Actions,
} from "./voucher-controls";
import { VoucherCardGrid } from "./voucher-cards";
import { VoucherOrders, type VoucherWaiting } from "./voucher-orders";

export function VoucherMine({
  work,
  order,
  cardOrder,
  onOrder,
  onCards,
  onSellerOrder,
  onWaiting,
}: {
  work: Actions;
  /** The order opened from a link or a click. */
  order: string;
  /** Narrows the cards to one order's. */
  cardOrder: string;
  onOrder: (id: string) => void;
  onCards: (orderId: string) => void;
  /** A linked order the caller sold: it belongs under Selling. */
  onSellerOrder: (id: string) => void;
  /** Unpaid orders on the list's newest page, for the tab badge. */
  onWaiting?: (waiting: VoucherWaiting | null) => void;
}) {
  const cardsRef = React.useRef<HTMLElement>(null);
  return (
    <div className="grid min-w-0 gap-5">
      <VoucherOrders
        work={work}
        role="buyer"
        initialId={order}
        onSelect={onOrder}
        onInventory={(orderId) => {
          onCards(orderId);
          cardsRef.current?.scrollIntoView({
            behavior: "smooth",
            block: "start",
          });
        }}
        onOtherRole={(role, id) => {
          if (role === "seller") onSellerOrder(id);
        }}
        onWaiting={onWaiting}
      />
      <MyCards
        ref={cardsRef}
        work={work}
        orderFilter={cardOrder}
        onClearFilter={() => onCards("")}
      />
      <RedeemForm work={work} />
    </div>
  );
}

/** Held cards, summed per face value, with the single cards folded away. */
/** The cards the buyer holds; a link from an order narrows them to it. */
function MyCards({
  ref,
  work,
  orderFilter,
  onClearFilter,
}: {
  ref: React.Ref<HTMLElement>;
  work: Actions;
  orderFilter: string;
  onClearFilter: () => void;
}) {
  const t = useVText();
  return (
    <section
      ref={ref}
      aria-labelledby="voucher-mine-cards"
      className="grid scroll-mt-4 gap-2 border-t border-slate-200 pt-5"
    >
      <h3 id="voucher-mine-cards" className={heading}>
        {t("My cards", "我的卡密")}
      </h3>
      <VoucherCardGrid
        mode="mine"
        work={work}
        orderFilter={orderFilter}
        onClearFilter={onClearFilter}
      />
    </section>
  );
}

/** Where a failed redeem files its error, beside the form. */
const REDEEM_SCOPE = "redeem";

/**
 * Pasted codes, one command each, in order. Each runs quietly; the cards and
 * the balance reload once at the end. The first refusal stops the run, and it
 * and the codes after it stay in the box to fix or retry.
 */
function RedeemForm({ work }: { work: Actions }) {
  const t = useVText();
  const hintId = React.useId();
  const [text, setText] = React.useState("");
  const [progress, setProgress] = React.useState<{
    done: number;
    count: number;
  } | null>(null);
  const [result, setResult] = React.useState<{
    cards: number;
    minor: number;
  } | null>(null);
  // Current codes are case-sensitive: parsing never changes their case.
  const { codes, invalid } = parseVoucherCodes(text);
  const tooMany = codes.length > VOUCHER_CODES_PER_SUBMIT;
  const busy = progress !== null || work.busy;
  const canRedeem = codes.length > 0 && !invalid && !tooMany && !busy;
  const error = work.errorScope === REDEEM_SCOPE ? work.error : "";

  const submit = async () => {
    if (!canRedeem) return;
    setResult(null);
    setProgress({ done: 0, count: codes.length });
    let done = 0;
    let minor = 0;
    for (const code of codes) {
      const receipt = await work.run(
        { action: "redeemCode", code },
        undefined,
        {
          success: "",
          quiet: true,
          scope: REDEEM_SCOPE,
        },
      );
      if (!receipt) break;
      done += 1;
      minor += receipt.creditedMinor ?? 0;
      setProgress({ done, count: codes.length });
    }
    setProgress(null);
    setText(codes.slice(done).join("\n"));
    if (!done) return;
    setResult({ cards: done, minor });
    work.refresh();
    if (work.actor) notifyMarketBalanceChanged(work.actor);
  };

  const hint = invalid
    ? t(
        `Not a voucher code: ${invalid.length > 14 ? `${invalid.slice(0, 12)}…` : invalid}`,
        `卡密格式不对：${invalid.length > 14 ? `${invalid.slice(0, 12)}…` : invalid}`,
      )
    : tooMany
      ? t(
          `Up to ${VOUCHER_CODES_PER_SUBMIT} codes at a time.`,
          `每次最多 ${VOUCHER_CODES_PER_SUBMIT} 个卡密。`,
        )
      : t(
          "One or more 8-character codes (letters are case-sensitive) or older VC- codes, one per line. Their value goes into your balance at once; each code works once.",
          "一行一个，可粘贴多个 8 位卡密（区分大小写）或旧格式的 VC- 卡密，面额立即兑入你的余额；每个卡密只能兑换一次。",
        );

  return (
    <section
      aria-labelledby="voucher-redeem-heading"
      className="grid gap-2 border-t border-slate-200 pt-5"
    >
      <h3 id="voucher-redeem-heading" className={heading}>
        {t("Redeem codes", "兑换卡密")}
      </h3>
      <form
        className="grid min-w-0 max-w-xl gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="min-w-0">
          <span className="sr-only">{t("Voucher codes", "卡密")}</span>
          <textarea
            className={cn(
              field,
              "resize-y font-mono leading-6 aria-invalid:border-rose-400",
            )}
            rows={2}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={text}
            disabled={busy}
            aria-invalid={!!invalid || tooMany}
            aria-describedby={hintId}
            onChange={(e) => {
              setText(e.target.value);
              setResult(null);
              if (error) work.setError("");
            }}
            placeholder={t(
              "8-character codes, one per line",
              "8 位卡密，一行一个",
            )}
          />
        </label>
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
          <p
            id={hintId}
            className={cn(
              "min-w-0 flex-1 basis-60 text-xs leading-5",
              invalid || tooMany ? "text-rose-700" : "text-slate-500",
            )}
          >
            {hint}
          </p>
          <Button
            type="submit"
            size="sm"
            variant="primary"
            className="h-9 shrink-0 tabular-nums"
            isDisabled={!canRedeem}
          >
            {progress
              ? t(
                  `Redeeming ${progress.done}/${progress.count}…`,
                  `兑换中 ${progress.done}/${progress.count}…`,
                )
              : codes.length > 1 && !invalid && !tooMany
                ? t(
                    `Redeem ${codes.length} codes`,
                    `兑换 ${codes.length} 个卡密`,
                  )
                : t("Redeem to my balance", "兑换到我的余额")}
          </Button>
        </div>
      </form>
      {error ? (
        <p role="alert" className={cn(errorLine, "max-w-xl break-words")}>
          {error}
        </p>
      ) : null}
      {result ? (
        <p
          role="status"
          className="max-w-xl rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800"
        >
          {t(
            `Redeemed ${result.cards} code(s): ${money(result.minor)} added to your balance.`,
            `已兑换 ${result.cards} 个卡密，${money(result.minor)} 已入账余额。`,
          )}
        </p>
      ) : null}
    </section>
  );
}
