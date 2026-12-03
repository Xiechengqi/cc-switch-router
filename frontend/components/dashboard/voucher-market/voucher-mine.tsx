"use client";
/* The shop's "Mine" tab: what the buyer has here. Their orders (unpaid ones
 * first), every card they hold as its own card (flip an unused one for its
 * code, or select several to export or redeem), and a form to redeem any
 * code. Issuing and listing live under the Selling tab. */
import * as React from "react";
import { Button } from "@heroui/react";
import { isVoucherCode, normalizeVoucherCode } from "@/lib/market-vouchers";
import { cn } from "@/lib/utils";
import { field, heading, useVText, type Actions } from "./voucher-controls";
import { VoucherCardGrid } from "./voucher-cards";
import { VoucherOrders } from "./voucher-orders";

export function VoucherMine({
  work,
  order,
  cardOrder,
  onOrder,
  onCards,
  onSellerOrder,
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

function RedeemForm({ work }: { work: Actions }) {
  const t = useVText();
  const [code, setCode] = React.useState("");
  // Current codes are case-sensitive: never change their case.
  const normalized = normalizeVoucherCode(code);
  const valid = isVoucherCode(normalized);
  return (
    <section
      aria-labelledby="voucher-redeem-heading"
      className="grid gap-2 pt-5"
    >
      <h3 id="voucher-redeem-heading" className={heading}>
        {t("Redeem a code", "兑换卡密")}
      </h3>
      <form
        className="flex min-w-0 max-w-xl flex-wrap items-start gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid)
            void work.run({ action: "redeemCode", code: normalized }, () =>
              setCode(""),
            );
        }}
      >
        <label className="min-w-0 flex-1 basis-60">
          <span className="sr-only">{t("Voucher code", "卡密")}</span>
          <input
            className={cn(field, "font-mono aria-invalid:border-rose-400")}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={64}
            required
            value={code}
            aria-invalid={!!normalized && !valid}
            onChange={(e) => setCode(e.target.value)}
            placeholder={t("8-character code", "8 位卡密")}
          />
        </label>
        <Button
          type="submit"
          variant="primary"
          className="h-9 shrink-0"
          isDisabled={!valid || work.busy}
        >
          {t("Redeem to my balance", "兑换到我的余额")}
        </Button>
      </form>
      <p className="max-w-xl text-xs leading-5 text-slate-500">
        {t(
          "Paste an 8-character code (letters are case-sensitive) or an older VC- code. Its value goes into your balance at once; each code works once.",
          "粘贴 8 位卡密（区分大小写）或旧格式的 VC- 卡密，面额立即兑入你的余额；每个卡密只能兑换一次。",
        )}
      </p>
    </section>
  );
}
