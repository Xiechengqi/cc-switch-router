"use client";
/* The shop's "Mine" tab: what the buyer has here. Their orders (unpaid ones
 * first), the cards they hold summed per face value, and a form to redeem
 * a code from an exported TXT file. Issuing, listing and exporting cards live
 * under the Selling tab. */
import * as React from "react";
import { Button } from "@heroui/react";
import { ChevronRight, Search, Wallet, X } from "lucide-react";
import {
  faceLabel,
  money,
  type Card,
  type VoucherInventoryRow,
} from "@/lib/market-vouchers";
import { cn } from "@/lib/utils";
import {
  Count,
  emptyState,
  errorLine,
  field,
  heading,
  PageEnd,
  ShortId,
  useStatus,
  useVText,
  useVoucherList,
  useVoucherView,
  type Actions,
} from "./voucher-controls";
import { QuantityDialog } from "./voucher-selling-dialogs";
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
  const inventory = useVoucherView<{ items: VoucherInventoryRow[] }>(
    "inventory",
    work.revision,
  );
  const faces = (inventory.data?.items ?? []).filter(
    (row) => row.held > 0 || row.frozen > 0,
  );
  const total = faces.reduce((sum, row) => sum + row.held, 0);
  const [redeem, setRedeem] = React.useState<VoucherInventoryRow | null>(null);
  // A link to one order's cards opens the details on that order.
  const [details, setDetails] = React.useState(Boolean(orderFilter));
  React.useEffect(() => {
    if (orderFilter) setDetails(true);
  }, [orderFilter]);
  return (
    <section
      ref={ref}
      aria-labelledby="voucher-mine-cards"
      className="grid scroll-mt-4 gap-2 border-t border-slate-200 pt-5"
    >
      <h3 id="voucher-mine-cards" className={heading}>
        {t("My cards", "我的卡密")}
        <Count value={total} />
      </h3>
      {inventory.error ? (
        <p className={errorLine} role="alert">
          {inventory.error}{" "}
          <button
            type="button"
            className="font-medium underline underline-offset-2"
            onClick={inventory.retry}
          >
            {t("Retry", "重试")}
          </button>
        </p>
      ) : null}
      {faces.length ? (
        <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          {faces.map((row) => (
            <li
              key={row.faceMinor}
              className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3"
            >
              <span className="min-w-0 flex-1 text-sm text-slate-600">
                <strong className="text-base font-semibold tabular-nums text-slate-900">
                  {faceLabel(row.faceMinor)}
                </strong>
                <span className="tabular-nums text-slate-900">
                  {" "}
                  × {row.held}
                </span>{" "}
                {t("unused", "张未使用")}
                {row.held ? (
                  <span className="text-slate-500">
                    {t(
                      ` · ${money(row.faceMinor * row.held)} redeemable to your balance`,
                      ` · 可兑入余额 ${money(row.faceMinor * row.held)}`,
                    )}
                  </span>
                ) : null}
                {row.frozen ? (
                  <span className="block text-xs text-amber-700">
                    {t(
                      `${row.frozen} frozen for review`,
                      `另有 ${row.frozen} 张已冻结，待审核`,
                    )}
                  </span>
                ) : null}
              </span>
              {row.held ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-9 shrink-0"
                  isDisabled={work.busy}
                  onPress={() => {
                    work.setError("");
                    setRedeem(row);
                  }}
                >
                  <Wallet className="size-4" aria-hidden />
                  {t("Redeem to balance", "兑入余额")}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : inventory.data ? (
        <div className={emptyState}>
          <p>{t("No unused cards.", "没有未使用的卡密。")}</p>
          <p className="mt-1 text-xs text-slate-400">
            {t(
              "Cards you buy arrive here once the seller confirms your payment.",
              "卖家确认收款后，买到的卡密会出现在这里。",
            )}
          </p>
        </div>
      ) : !inventory.error ? (
        <p className="text-sm text-slate-500">{t("Loading…", "加载中…")}</p>
      ) : null}
      <details
        className="group"
        open={details}
        onToggle={(e) => setDetails(e.currentTarget.open)}
      >
        <summary className="inline-flex h-9 cursor-pointer list-none items-center gap-1 rounded-md px-1 text-xs font-medium text-slate-600 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <ChevronRight
            className="size-3.5 transition-transform group-open:rotate-90"
            aria-hidden
          />
          {t(
            "Every card, with used and sold ones",
            "全部卡密明细（含已兑换、已售出）",
          )}
        </summary>
        {details ? (
          <CardDetails
            work={work}
            orderFilter={orderFilter}
            onClearFilter={onClearFilter}
          />
        ) : null}
      </details>
      {redeem ? (
        <QuantityDialog
          work={work}
          title={t(
            `Redeem ${faceLabel(redeem.faceMinor)} cards to your balance`,
            `将 ${faceLabel(redeem.faceMinor)} 卡密兑入余额`,
          )}
          available={redeem.held}
          quantityLabel={t("Cards to redeem", "兑入张数")}
          note={
            <p className="text-xs leading-5 text-slate-500">
              {t(
                "Redeemed cards are used up; their value goes into your balance at once.",
                "兑入后卡密即作废，面额立即计入平台余额。",
              )}
            </p>
          }
          summary={(n) => [
            [
              t("Credited to your balance", "到账余额"),
              money(redeem.faceMinor * n),
              true,
            ],
          ]}
          submit={(n) =>
            t(
              `Redeem ${money(redeem.faceMinor * n)}`,
              `兑入 ${money(redeem.faceMinor * n)}`,
            )
          }
          onSubmit={(n) =>
            void work.run(
              {
                action: "redeemHeld",
                faceMinor: redeem.faceMinor,
                quantity: n,
              },
              () => setRedeem(null),
            )
          }
          onCancel={() => {
            work.setError("");
            setRedeem(null);
          }}
        />
      ) : null}
    </section>
  );
}

/** Every card the caller holds or held, newest first, searchable by id. */
function CardDetails({
  work,
  orderFilter,
  onClearFilter,
}: {
  work: Actions;
  orderFilter: string;
  onClearFilter: () => void;
}) {
  const t = useVText(),
    status = useStatus();
  const [search, setSearch] = React.useState(orderFilter);
  React.useEffect(() => setSearch(orderFilter), [orderFilter]);
  const cards = useVoucherList<Card>("cards", work.revision, search.trim());
  return (
    <div className="mt-1 grid gap-2">
      <label className="flex h-9 w-full min-w-0 items-center gap-1.5 rounded-md border border-input bg-white px-2.5 text-sm shadow-sm hover:border-slate-400 focus-within:outline focus-within:outline-2 focus-within:outline-offset-[-2px] focus-within:outline-ring sm:w-72">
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
      {cards.items.length ? (
        <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white">
          {cards.items.map((card) => (
            <li
              key={card.id}
              className="flex min-w-0 items-center gap-3 px-4 py-1.5 text-sm"
            >
              <strong className="w-14 shrink-0 font-semibold tabular-nums text-slate-900">
                {faceLabel(card.faceMinor)}
              </strong>
              <span
                className={cn(
                  "min-w-0 flex-1 truncate",
                  card.frozen ? "text-amber-700" : "text-slate-600",
                )}
              >
                {card.frozen ? t("Frozen", "已冻结") : status(card.state)}
              </span>
              <ShortId id={card.id} label={["card number", "卡号"]} />
            </li>
          ))}
        </ul>
      ) : null}
      {!cards.loading && !cards.items.length && !cards.error ? (
        <div className={emptyState}>
          {search
            ? t("No matching cards.", "没有符合条件的卡密。")
            : t("No cards yet.", "还没有卡密。")}
        </div>
      ) : null}
      <PageEnd list={cards} />
    </div>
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
