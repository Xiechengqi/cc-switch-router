"use client";
/* The shop's "Mine" tab: what the buyer has here. Their orders (unpaid ones
 * first), the cards they hold with one-click redeeming, and a form to redeem
 * a code from an exported TXT file. Issuing, listing and exporting cards live
 * under the Selling tab. */
import * as React from "react";
import { Button } from "@heroui/react";
import { Search, X } from "lucide-react";
import { money, type Card } from "@/lib/market-vouchers";
import { cn } from "@/lib/utils";
import {
  Count,
  action,
  emptyState,
  field,
  heading,
  PageEnd,
  useStatus,
  useVText,
  useVoucherList,
  type Actions,
} from "./voucher-controls";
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
  const t = useVText(),
    status = useStatus();
  const [search, setSearch] = React.useState(orderFilter);
  React.useEffect(() => setSearch(orderFilter), [orderFilter]);
  const cards = useVoucherList<Card>("cards", work.revision, search.trim());
  const redeemable = (card: Card) => card.state === "held" && !card.frozen;
  return (
    <section
      ref={ref}
      aria-labelledby="voucher-mine-cards"
      className="grid scroll-mt-4 gap-2 border-t border-slate-200 pt-5"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h3 id="voucher-mine-cards" className={heading}>
          {t("My cards", "我的卡密")}
          <Count
            value={cards.next ? 0 : cards.items.filter(redeemable).length}
          />
        </h3>
        <label className="ml-auto flex h-9 w-56 min-w-0 shrink grow items-center gap-1.5 rounded-md border border-input bg-white px-2.5 text-sm shadow-sm hover:border-slate-400 focus-within:outline focus-within:outline-2 focus-within:outline-offset-[-2px] focus-within:outline-ring sm:grow-0">
          <Search className="size-3.5 shrink-0 text-slate-400" aria-hidden />
          <span className="sr-only">
            {t("Find cards by card or order ID", "按卡号或订单号查找")}
          </span>
          <input
            className="min-w-0 flex-1 bg-transparent text-xs outline-none focus-visible:outline-none"
            value={search}
            maxLength={100}
            placeholder={t("Card or order ID", "卡号或订单号")}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search ? (
            <button
              type="button"
              aria-label={t("Clear search", "清除搜索")}
              className="grid size-6 shrink-0 place-items-center rounded text-slate-400 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => {
                setSearch("");
                if (orderFilter) onClearFilter();
              }}
            >
              <X className="size-3.5" aria-hidden />
            </button>
          ) : null}
        </label>
      </div>
      {cards.items.length ? (
        <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          {cards.items.map((card) => (
            <li
              key={card.id}
              className="flex min-w-0 flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <span className="min-w-0 text-sm text-slate-700">
                <strong className="tabular-nums text-slate-900">
                  {money(card.faceMinor)}
                </strong>{" "}
                · {card.frozen ? t("Frozen", "已冻结") : status(card.state)}
                <small className="block break-all text-xs text-slate-500">
                  {card.id}
                </small>
              </span>
              {redeemable(card) ? (
                <button
                  type="button"
                  className={action}
                  disabled={work.busy}
                  onClick={() =>
                    void work.run({ action: "redeemCard", cardId: card.id })
                  }
                >
                  {t("Redeem to balance", "兑入余额")}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {!cards.loading && !cards.items.length && !cards.error ? (
        <div className={emptyState}>
          <p>
            {search
              ? t("No matching cards.", "没有符合条件的卡密。")
              : t("No cards yet.", "还没有卡密。")}
          </p>
          {!search ? (
            <p className="mt-1 text-xs text-slate-400">
              {t(
                "Cards you buy arrive here once the seller confirms your payment.",
                "卖家确认收款后，买到的卡密会出现在这里。",
              )}
            </p>
          ) : null}
        </div>
      ) : null}
      <PageEnd list={cards} />
    </section>
  );
}

function RedeemForm({ work }: { work: Actions }) {
  const t = useVText();
  const [code, setCode] = React.useState("");
  return (
    <section
      aria-labelledby="voucher-redeem-heading"
      className="grid gap-2 border-t border-slate-200 pt-5"
    >
      <h3 id="voucher-redeem-heading" className={heading}>
        {t("Redeem a code", "兑换卡密")}
      </h3>
      <form
        className="flex min-w-0 max-w-xl flex-wrap items-start gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (code.trim())
            void work.run(
              { action: "redeemCode", code: code.trim().toUpperCase() },
              () => setCode(""),
            );
        }}
      >
        <label className="min-w-0 flex-1 basis-60">
          <span className="sr-only">{t("Voucher code", "卡密")}</span>
          <input
            className={cn(field, "font-mono")}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={64}
            required
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="VC-…"
          />
        </label>
        <Button
          type="submit"
          variant="primary"
          className="h-9 shrink-0"
          isDisabled={!code.trim() || work.busy}
        >
          {t("Redeem to my balance", "兑换到我的余额")}
        </Button>
      </form>
      <p className="max-w-xl text-xs leading-5 text-slate-500">
        {t(
          "Paste a code from an exported TXT file. Its value goes into your balance at once; each code works once.",
          "粘贴导出的 TXT 文件里的卡密，面额立即兑入你的余额；每个卡密只能兑换一次。",
        )}
      </p>
    </section>
  );
}
