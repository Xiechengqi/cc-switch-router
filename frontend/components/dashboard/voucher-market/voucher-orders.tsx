"use client";
import * as React from "react";
import { ApiError } from "@/lib/api";
import {
  money,
  multiplierText,
  rateText,
  voucherNow,
  voucherRead,
  type Order,
  type OrderDetail,
  type OrderEvent,
  type VoucherCommand,
} from "@/lib/market-vouchers";
import { Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  action,
  Count,
  emptyState,
  errorLine,
  field,
  heading,
  panel,
  primary,
  PageEnd,
  useStatus,
  useVText,
  useVoucherList,
  type Actions,
} from "./voucher-controls";

export function VoucherOrders({
  work,
  admin = false,
  casesOnly = false,
  role,
  hideEmpty = false,
  initialId = "",
  onSelect,
  onInventory,
  onOtherRole,
  children,
}: {
  work: Actions;
  admin?: boolean;
  casesOnly?: boolean;
  /** The caller's side to list: "buyer" in the shop's Mine, "seller" in Selling. */
  role?: "buyer" | "seller";
  /** Render nothing (but an opened order) while the list is empty and unfiltered. */
  hideEmpty?: boolean;
  initialId?: string;
  onSelect?: (id: string) => void;
  onInventory?: (orderId: string) => void;
  /** An opened order (say, from a link) belongs to the caller's other side. */
  onOtherRole?: (role: "buyer" | "seller", id: string) => void;
  /**
   * Rendered between the orders that need the caller and the rest, which
   * then become a later section (Selling: the inventory sits there).
   */
  children?: React.ReactNode;
}) {
  const t = useVText(),
    status = useStatus();
  const [search, setSearch] = React.useState(""),
    [id, setId] = React.useState(initialId);
  const list = useVoucherList<Order>(
    casesOnly ? "cases" : "orders",
    work,
    search,
    admin,
    "",
    admin ? "" : role,
  );
  const select = (value: string) => {
    setId(value);
    onSelect?.(value);
  };
  React.useEffect(() => {
    setId(initialId);
  }, [initialId]);
  // Orders waiting on this user come first: a buyer who still has to pay, a
  // seller who has to check a payment. Handlers see every case as theirs.
  const needsMe = (o: Order) =>
    !admin &&
    ((o.role === "buyer" && o.state === "awaiting_payment") ||
      (o.role === "seller" && ["paid", "disputed"].includes(o.state)));
  const attention = list.items.filter(needsMe);
  const rest = admin ? list.items : list.items.filter((o) => !needsMe(o));
  const title = casesOnly
    ? t("Cases", "争议案件")
    : role === "buyer"
      ? t("My orders", "我的订单")
      : role === "seller"
        ? t("Sales orders", "卖出订单")
        : t("Orders", "交易订单");
  const empty = !list.loading && !list.items.length && !list.error;
  const opened = id ? (
    <OrderView
      key={id}
      id={id}
      work={work}
      admin={admin}
      onClose={() => select("")}
      onInventory={onInventory}
      onLoaded={(order) => {
        if (!admin && role && order.role !== role && order.role !== "handler")
          onOtherRole?.(order.role, order.id);
      }}
    />
  ) : null;
  const hidden = hideEmpty && empty && !search;
  if (hidden && !children) return opened;
  const row = (o: Order) => (
    <li key={o.id}>
      <button
        type="button"
        aria-current={o.id === id ? "true" : undefined}
        className="grid w-full min-w-0 gap-1 px-4 py-3 text-left transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=true]:bg-sky-50"
        onClick={() => select(o.id)}
      >
        <span className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
          <span className="font-semibold tabular-nums text-slate-900">
            {money(o.faceMinor)} × {o.quantity}
            {!admin && !role ? (
              <span className="ml-2 text-xs font-normal text-slate-500">
                {o.role === "buyer"
                  ? t("Buying", "买入")
                  : t("Selling", "卖出")}
              </span>
            ) : null}
          </span>
          <span
            className={
              needsMe(o)
                ? "text-sm font-medium text-amber-700"
                : "text-sm text-slate-600"
            }
          >
            {status(o.state)}
          </span>
        </span>
        <span className="text-xs text-slate-500">
          {t("Offline price", "线下总价")}{" "}
          {money(o.priceMinor * o.quantity, o.currency)} ·{" "}
          {new Date(o.createdAt).toLocaleString()}
        </span>
      </button>
    </li>
  );
  const listClass =
    "divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm";
  const toolbar = (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <h2 id="voucher-orders-all" className={heading}>
        {title}
        <Count value={list.next ? 0 : list.items.length} />
      </h2>
      <label className="ml-auto flex h-9 w-56 min-w-0 shrink grow items-center gap-1.5 rounded-md border border-input bg-white px-2.5 text-sm shadow-sm hover:border-slate-400 focus-within:outline focus-within:outline-2 focus-within:outline-offset-[-2px] focus-within:outline-ring sm:grow-0">
        <Search className="size-3.5 shrink-0 text-slate-400" aria-hidden />
        <span className="sr-only">
          {t("Find order or card number", "查找订单或卡号")}
        </span>
        <input
          className="min-w-0 flex-1 bg-transparent text-xs outline-none focus-visible:outline-none"
          value={search}
          maxLength={100}
          placeholder={t("Order or card number", "订单号或卡号")}
          onChange={(e) => setSearch(e.target.value)}
        />
        {search ? (
          <button
            type="button"
            aria-label={t("Clear search", "清除搜索")}
            className="grid size-6 shrink-0 place-items-center rounded text-slate-400 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => setSearch("")}
          >
            <X className="size-3.5" aria-hidden />
          </button>
        ) : null}
      </label>
    </div>
  );
  const attentionLane = attention.length ? (
    <section aria-labelledby="voucher-orders-attention" className="grid gap-2">
      <h3
        id="voucher-orders-attention"
        className={cn(heading, "text-amber-700")}
      >
        {role === "buyer"
          ? t("Waiting for your payment", "待你付款")
          : role === "seller"
            ? t("Check the payment", "待你确认收款")
            : t("Needs you", "待你处理")}
        <Count
          value={list.next ? 0 : attention.length}
          className="text-amber-600"
        />
      </h3>
      <ul className={cn(listClass, "border-amber-200")}>
        {attention.map(row)}
      </ul>
    </section>
  ) : null;
  const emptyNote = empty && (
    <div className={emptyState}>
      <p>
        {search
          ? t("No matching orders.", "没有符合条件的订单。")
          : role === "buyer"
            ? t(
                "No orders yet. Pick a card above to buy.",
                "还没有买入订单。在「全部」里挑一张卡密下单即可。",
              )
            : t("No orders yet.", "还没有订单。")}
      </p>
    </div>
  );
  if (children !== undefined)
    return (
      <div className="grid min-w-0 gap-5">
        {opened}
        {attentionLane}
        {children}
        {hidden ? null : (
          <section
            aria-labelledby="voucher-orders-all"
            className="grid gap-2 pt-5"
          >
            {toolbar}
            {rest.length ? (
              <ul className={listClass}>{rest.map(row)}</ul>
            ) : null}
            {emptyNote}
            {!rest.length && attention.length && !list.loading ? (
              <p className="text-sm text-slate-500">
                {t(
                  "Every order is waiting on you above.",
                  "所有订单都在上方待处理。",
                )}
              </p>
            ) : null}
            <PageEnd list={list} />
          </section>
        )}
      </div>
    );
  return (
    <div className="grid min-w-0 gap-4">
      {opened}
      {toolbar}
      {attentionLane}
      {rest.length ? (
        attention.length ? (
          <section
            aria-labelledby="voucher-orders-rest"
            className="grid gap-2 pt-5"
          >
            <h3 id="voucher-orders-rest" className={heading}>
              {t("Other orders", "其他订单")}
              <Count value={list.next ? 0 : rest.length} />
            </h3>
            <ul className={listClass}>{rest.map(row)}</ul>
          </section>
        ) : (
          <ul className={listClass}>{rest.map(row)}</ul>
        )
      ) : null}
      {emptyNote}
      <PageEnd list={list} />
    </div>
  );
}
function OrderView({
  id,
  work,
  admin,
  onClose,
  onInventory,
  onLoaded,
}: {
  id: string;
  work: Actions;
  admin: boolean;
  onClose: () => void;
  onInventory?: (orderId: string) => void;
  onLoaded?: (order: OrderDetail) => void;
}) {
  const loaded = React.useRef(onLoaded);
  loaded.current = onLoaded;
  const t = useVText(),
    status = useStatus();
  const [order, setOrder] = React.useState<OrderDetail | null>(null),
    [error, setError] = React.useState("");
  const [showHistory, setShowHistory] = React.useState(false);
  const [note, setNote] = React.useState(""),
    [checked, setChecked] = React.useState(false),
    [clock, setClock] = React.useState(voucherNow);
  React.useEffect(() => {
    let live = true,
      seq = 0;
    const load = async () => {
      const request = ++seq;
      try {
        const v = await voucherRead<OrderDetail>("order", { id }, admin);
        if (live && seq === request) {
          setOrder(v);
          setError("");
          loaded.current?.(v);
        }
      } catch (e) {
        if (live && seq === request) {
          setError(e instanceof Error ? e.message : String(e));
          if (e instanceof ApiError && [401, 403, 404].includes(e.status))
            setOrder(null);
        }
      }
    };
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 12000);
    const tick = setInterval(() => setClock(voucherNow()), 1000);
    return () => {
      live = false;
      clearInterval(timer);
      clearInterval(tick);
    };
  }, [id, admin, work.revision]);
  React.useEffect(() => {
    setChecked(false);
  }, [order?.version]);
  const handle = (
    operation: Extract<VoucherCommand, { action: "order" }>["operation"],
  ) => {
    if (order)
      void work.run(
        {
          action: "order",
          orderId: id,
          version: order.version,
          operation,
          note: note.trim() || undefined,
        },
        () => {
          setNote("");
          setChecked(false);
        },
      );
  };
  const resolve = (
    decision: Extract<VoucherCommand, { action: "resolve" }>["decision"],
  ) => {
    if (order)
      void work.run(
        {
          action: "resolve",
          orderId: id,
          version: order.version,
          decision,
          reason: note.trim(),
        },
        () => {
          setNote("");
          setChecked(false);
        },
      );
  };
  if (!order)
    return (
      <section className={panel}>
        <p
          role="status"
          className={error ? errorLine : "text-sm text-slate-500"}
        >
          {error || t("Loading order…", "正在加载订单…")}
        </p>
        <button
          type="button"
          className={cn(action, "justify-self-start")}
          onClick={onClose}
        >
          {t("Close", "关闭")}
        </button>
      </section>
    );
  const buyer = order.role === "buyer",
    seller = order.role === "seller",
    awaiting = order.state === "awaiting_payment";
  const deadline = Date.parse(order.deadline);
  const reviewable = ["paid", "disputed"].includes(order.state);
  const late = order.lateState === "open";
  const lateReport =
    buyer && ["expired", "cancelled"].includes(order.state) && !order.lateState;
  const independent = admin && order.role === "handler";
  const confirmed = checked && !work.busy && !error;
  return (
    <article className={panel}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold tracking-tight text-slate-900">
          {status(order.state)}
        </h2>
        <button type="button" className={action} onClick={onClose}>
          {t("Close details", "关闭详情")}
        </button>
      </header>
      {error && (
        <p role="alert" className={errorLine}>
          {error}
        </p>
      )}
      <dl className="grid grid-cols-2 gap-3">
        <div>
          <dt className="text-xs text-slate-500">
            {t("Wallet value", "可兑余额")}
          </dt>
          <dd className="font-semibold tabular-nums text-slate-900">
            {money(order.faceMinor * order.quantity)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">
            {t("Offline payment", "线下应付")}
          </dt>
          <dd className="font-semibold tabular-nums text-slate-900">
            {money(order.priceMinor * order.quantity, order.currency)}
          </dd>
          {order.multiplierBps !== null ? (
            <dd className="text-xs tabular-nums text-slate-500">
              {order.currency === "CNY" && order.fxRateMicros !== null
                ? t(
                    `USD/CNY ${rateText(order.fxRateMicros)} × ${multiplierText(order.multiplierBps)}`,
                    `汇率 ${rateText(order.fxRateMicros)} × 倍率 ${multiplierText(order.multiplierBps)}`,
                  )
                : t(
                    `Face value × ${multiplierText(order.multiplierBps)}`,
                    `面额 × 倍率 ${multiplierText(order.multiplierBps)}`,
                  )}
            </dd>
          ) : null}
        </div>
      </dl>
      <p className="break-all text-xs text-slate-500">
        {t("Order", "订单")} {id}
      </p>
      {admin && order.parties && (
        <dl className="grid gap-1 text-sm text-slate-700">
          <div>
            {t("Buyer", "买家")} · {order.parties.buyer}
          </div>
          <div>
            {t("Seller", "卖家")} · {order.parties.seller}
          </div>
        </dl>
      )}
      {admin && !independent && (
        <p className="text-sm text-slate-700">
          {t(
            "You are a participant. An independent handler reviews this order.",
            "你是本单当事人，须由独立处理人裁决。",
          )}
        </p>
      )}
      {late && (
        <p className="text-sm text-amber-700">
          {t("Late payment under review", "迟到付款正在核对")}
        </p>
      )}
      {awaiting && (
        <p className="text-sm text-slate-700">
          {t("Pay by", "付款期限")} {new Date(deadline).toLocaleString()}
        </p>
      )}
      {!admin && buyer && awaiting && (
        <p className="text-xs leading-5 text-slate-500">
          {t(
            "Cancelling within 5 minutes of ordering is free. Later cancellations and expired orders count as unpaid; 5 within 24 hours pause buying for 3 hours.",
            "下单 5 分钟内取消不计入记录；之后取消或超时未付款计为未付款，24 小时内累计 5 笔将暂停下单 3 小时。",
          )}
        </p>
      )}
      {awaiting && clock >= deadline && (
        <p
          role="status"
          className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800"
        >
          {clock <= deadline + 120000
            ? t(
                "Payment window closed. If you already sent payment, declare it now.",
                "付款窗口已关闭。如已转账，请立即声明付款。",
              )
            : t(
                "Payment window closed. Once the reservation expires, you can report a late payment.",
                "付款窗口已关闭。订单释放后可报告迟到付款。",
              )}
        </p>
      )}
      {!error &&
        order.instructions &&
        ((awaiting && clock < deadline) || reviewable || late) && (
          <section className="grid min-w-0 gap-1 rounded-lg border border-slate-300 bg-slate-50 p-3 text-sm text-slate-700">
            <h3 className="font-semibold text-slate-900">
              {awaiting
                ? t("Payment instructions", "本单转账资料")
                : t("Payment details on record", "下单时的收款资料")}{" "}
              · {order.method}
            </h3>
            <p className="whitespace-pre-wrap break-words">
              {order.instructions}
            </p>
            {order.qr && (
              <img
                alt={t("Order payment QR", "本单收款码")}
                className="max-h-44 max-w-full object-contain object-left"
                src={order.qr}
              />
            )}
            <p className="break-all">
              {t("Payment reference", "付款备注")} {order.reference}
            </p>
          </section>
        )}
      {!admin && buyer && order.state === "delivered" && (
        <button
          type="button"
          className={cn(primary, "justify-self-start")}
          onClick={() => onInventory?.(id)}
        >
          {t("Open this order’s cards", "查看并兑换本单卡密")}
        </button>
      )}
      {(reviewable ||
        late ||
        lateReport ||
        (independent && order.restricted)) && (
        <label className="grid gap-1.5 text-sm font-medium text-slate-700">
          {t("Evidence or explanation", "凭据或说明")}
          <textarea
            maxLength={800}
            rows={3}
            className={cn(field, "py-2 font-normal")}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
      )}
      {((buyer && awaiting) ||
        (seller && reviewable) ||
        (independent &&
          (order.state === "disputed" || late || order.restricted))) && (
        <label className="flex items-start gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            className="mt-0.5 size-4 shrink-0"
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
          />
          {admin
            ? t(
                "I have checked the payment evidence from both parties.",
                "我已核实双方的付款证据。",
              )
            : buyer
              ? t(
                  "I have checked this order’s payment status before submitting.",
                  "我已核对本订单的实际付款状态。",
                )
              : t(
                  "I verified the full payment in my receiving account.",
                  "我已在收款账户核实全额到账。",
                )}
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        {!admin && buyer && awaiting && (
          <>
            <button
              type="button"
              className={primary}
              disabled={!confirmed || clock > deadline + 120000}
              onClick={() => handle("paid")}
            >
              {t("I have paid", "我已付款")}
            </button>
            <button
              type="button"
              className={action}
              disabled={!confirmed}
              onClick={() => handle("cancel")}
            >
              {t("Unpaid · cancel", "未付款，取消订单")}
            </button>
          </>
        )}
        {!admin && seller && reviewable && (
          <button
            type="button"
            className={primary}
            disabled={!confirmed}
            onClick={() => handle("deliver")}
          >
            {t("Payment received · deliver cards", "确认收款并交卡")}
          </button>
        )}
        {!admin && order.state === "paid" && (
          <button
            type="button"
            className={action}
            disabled={work.busy || !note.trim()}
            onClick={() => handle("dispute")}
          >
            {t("Open dispute", "发起争议")}
          </button>
        )}
        {!admin && (reviewable || late) && (
          <button
            type="button"
            className={action}
            disabled={work.busy || !note.trim()}
            onClick={() => handle("note")}
          >
            {t("Add evidence", "补充证据")}
          </button>
        )}
        {!admin && lateReport && (
          <button
            type="button"
            className={action}
            disabled={work.busy || !note.trim()}
            onClick={() => handle("late")}
          >
            {t("Report late payment", "报告迟到付款")}
          </button>
        )}
        {independent && order.state === "disputed" && (
          <>
            <button
              type="button"
              className={action}
              disabled={!confirmed || !note.trim()}
              onClick={() => resolve("deliver")}
            >
              {t("Award cards to buyer", "裁决交付买家")}
            </button>
            <button
              type="button"
              className={action}
              disabled={!confirmed || !note.trim()}
              onClick={() => resolve("return")}
            >
              {t("Return cards to seller", "裁决归还卖家")}
            </button>
            <button
              type="button"
              className={action}
              disabled={!confirmed || !note.trim()}
              onClick={() => resolve("falsePayment")}
            >
              {t(
                "Verified false payment · return cards",
                "核实虚假付款并归还卡密",
              )}
            </button>
          </>
        )}
        {independent && late && (
          <button
            type="button"
            className={action}
            disabled={!confirmed || !note.trim()}
            onClick={() => resolve("closeLate")}
          >
            {t("Record external resolution", "登记线下处理结果")}
          </button>
        )}
        {independent && order.restricted && (
          <button
            type="button"
            className={action}
            disabled={!confirmed || !note.trim()}
            onClick={() => resolve("clearRestriction")}
          >
            {t("Correct buyer restriction", "更正买家限制")}
          </button>
        )}
      </div>
      <details onToggle={(e) => setShowHistory(e.currentTarget.open)}>
        <summary className="cursor-pointer rounded text-sm font-medium text-slate-700 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
          {t("Order history", "订单记录")}
        </summary>
        {showHistory && (
          <History id={id} revision={order.version} admin={admin} />
        )}
      </details>
    </article>
  );
}

function History({
  id,
  revision,
  admin,
}: {
  id: string;
  revision: number;
  admin: boolean;
}) {
  const t = useVText(),
    status = useStatus(),
    history = useVoucherList<OrderEvent>("events", revision, "", admin, id);
  const roles = {
    buyer: t("Buyer", "买家"),
    seller: t("Seller", "卖家"),
    handler: t("Handler", "处理人"),
    system: t("Router", "系统"),
  };
  return (
    <>
      <ol className="mt-2 divide-y divide-slate-200">
        {history.items.map((e) => (
          <li key={e.id} className="grid gap-1 py-2 text-sm text-slate-700">
            <span>
              {new Date(e.at).toLocaleString()} · {roles[e.role]} ·{" "}
              {status(e.action)}
            </span>
            {e.note && (
              <p className="whitespace-pre-wrap break-words">{e.note}</p>
            )}
          </li>
        ))}
      </ol>
      <PageEnd list={history} />
    </>
  );
}
