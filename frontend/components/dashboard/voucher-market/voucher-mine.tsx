"use client";
/* The shop's "Mine" tab: what the buyer has here, top to bottom. A field to
 * redeem codes (the one thing anyone with a code comes for), their orders
 * (only once there are any; unpaid ones first), and every card they hold as
 * its own card, its state on its face (flip an unused one for its code, or
 * select several to export or redeem). Issuing and listing live under the
 * Selling tab. */
import * as React from "react";
import { Button } from "@heroui/react";
import { money, VOUCHER_CODES_PER_SUBMIT } from "@/lib/market-vouchers";
import { cn } from "@/lib/utils";
import { errorLine, heading, useVText, type Actions } from "./voucher-controls";
import { VoucherCardGrid } from "./voucher-cards";
import {
  useVoucherCodeEntry,
  useVoucherCodeRedeem,
  VoucherCodeField,
} from "./voucher-code-field";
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
    // Sections after the first get a rule; orders render nothing until there are some.
    <div className="grid min-w-0 gap-5 [&>*+*]:border-t [&>*+*]:border-slate-200 [&>*+*]:pt-5">
      <RedeemForm work={work} />
      <VoucherOrders
        work={work}
        role="buyer"
        hideEmpty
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
    </div>
  );
}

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
  return (
    <section
      ref={ref}
      aria-labelledby="voucher-mine-cards"
      className="grid scroll-mt-4 gap-3"
    >
      <VoucherCardGrid
        mode="mine"
        headingId="voucher-mine-cards"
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
 * Codes typed or pasted as chips, redeemed one by one into the balance. The
 * first refusal stops the run; it and the codes after it stay to fix or retry.
 */
function RedeemForm({ work }: { work: Actions }) {
  const t = useVText();
  const hintId = React.useId();
  const entry = useVoucherCodeEntry();
  const run = useVoucherCodeRedeem(work, entry, REDEEM_SCOPE);
  const busy = run.running || work.busy;
  const error = work.errorScope === REDEEM_SCOPE ? work.error : "";
  const many = entry.codes.length > 1 && entry.ready;

  const hint = entry.invalid
    ? t(
        `Not a voucher code: ${entry.invalid.length > 14 ? `${entry.invalid.slice(0, 12)}…` : entry.invalid}. A code is 8 letters and digits, or an older VC- code.`,
        `「${entry.invalid.length > 14 ? `${entry.invalid.slice(0, 12)}…` : entry.invalid}」不是卡密：卡密为 8 位字母和数字，或 VC- 开头的旧格式。`,
      )
    : entry.tooMany
      ? t(
          `Up to ${VOUCHER_CODES_PER_SUBMIT} codes at a time.`,
          `每次最多 ${VOUCHER_CODES_PER_SUBMIT} 个卡密。`,
        )
      : t(
          `Case-sensitive. Paste several at once (up to ${VOUCHER_CODES_PER_SUBMIT}); each works once and its face value reaches your balance at once.`,
          `区分大小写，可一次粘贴多个（最多 ${VOUCHER_CODES_PER_SUBMIT} 个）；每个卡密只能兑换一次，面额立即到账。`,
        );

  return (
    <section
      aria-labelledby="voucher-redeem-heading"
      className="grid min-w-0 gap-2"
    >
      <h3 id="voucher-redeem-heading" className={heading}>
        {t("Redeem codes", "兑换卡密")}
      </h3>
      <form
        className="grid min-w-0 max-w-2xl gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          void run.submit();
        }}
      >
        <VoucherCodeField
          entry={entry}
          label={t("Voucher codes", "卡密")}
          describedBy={hintId}
          placeholder={t(
            "Enter or paste a code, e.g. AbCd2345",
            "输入或粘贴卡密，如 AbCd2345",
          )}
          disabled={busy}
          current={run.progress?.current ?? null}
          failed={run.failed}
          onEdit={() => {
            run.reset();
            if (error) work.setError("");
          }}
          action={
            <Button
              type="submit"
              size="sm"
              variant="primary"
              className="h-9 shrink-0 tabular-nums outline-offset-[-2px]! outline-ring!"
              isDisabled={!entry.ready || busy}
            >
              {run.progress
                ? t(
                    `Redeeming ${run.progress.done + 1}/${run.progress.count}…`,
                    `兑换中 ${run.progress.done + 1}/${run.progress.count}…`,
                  )
                : many
                  ? t(
                      `Redeem ${entry.codes.length}`,
                      `兑换 ${entry.codes.length} 个`,
                    )
                  : t("Redeem", "兑换")}
            </Button>
          }
        />
        <p
          id={hintId}
          className={cn(
            "px-1 text-xs leading-5",
            entry.invalid || entry.tooMany ? "text-rose-700" : "text-slate-500",
          )}
        >
          {hint}
        </p>
      </form>
      {error ? (
        <p role="alert" className={cn(errorLine, "max-w-2xl break-words")}>
          {run.failed
            ? t(`${run.failed}: ${error}`, `${run.failed}：${error}`)
            : error}
        </p>
      ) : null}
      {run.result ? (
        <p
          role="status"
          className="max-w-2xl rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800"
        >
          {t(
            `Redeemed ${run.result.cards} code(s): ${money(run.result.minor)} added to your balance.`,
            `已兑换 ${run.result.cards} 个卡密，${money(run.result.minor)} 已入账余额。`,
          )}
          {run.result.left
            ? t(
                ` ${run.result.left} left in the field.`,
                ` 剩余 ${run.result.left} 个留在输入框中。`,
              )
            : null}
        </p>
      ) : null}
    </section>
  );
}
