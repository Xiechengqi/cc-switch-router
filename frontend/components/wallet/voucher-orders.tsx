"use client";
import * as React from "react";
import { ApiError } from "@/lib/api";
import {
  money,
  voucherNow,
  voucherRead,
  type Listing,
  type Order,
  type OrderDetail,
  type OrderEvent,
  type VoucherAccess,
  type VoucherCommand,
} from "@/lib/market-vouchers";
import {
  action,
  field,
  panel,
  primary,
  PageEnd,
  useStatus,
  useVText,
  useVoucherList,
  type Actions,
} from "./voucher-controls";

export function VoucherOffers({
  access,
  work,
  onOrder,
}: {
  access: VoucherAccess;
  work: Actions;
  onOrder: (id: string) => void;
}) {
  const t = useVText(),
    offers = useVoucherList<Listing>("listings", work.revision);
  const [selected, setSelected] = React.useState<Listing | null>(null),
    [qty, setQty] = React.useState("1");
  const n = Number(qty);
  if (!access.policy.trading || !access.outflowsOpen)
    return <p className={panel}>{t("New market orders are paused.", "市场暂不接受新订单。")}</p>;
  return (
    <section className={panel}>
      <h2 className="text-lg font-semibold">{t("Cards for sale", "选购卡密")}</h2>
      <ul className="divide-y divide-border">
        {offers.items.map((l) => (
          <li key={l.id} className="grid min-w-0 gap-3 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
            <div className="min-w-0">
              <span className="text-sm text-muted-foreground">
                {t("Wallet credit per card", "每张可兑余额")}
              </span>
              <div className="text-xl font-semibold tabular-nums">{money(l.faceMinor)}</div>
              <p className="break-words text-sm text-muted-foreground">
                {t("Seller", "卖家")} {l.sellerTag} · {l.method} · {t("In stock", "库存")} {l.stock}
              </p>
            </div>
            <button
              className={action}
              disabled={work.busy}
              onClick={() => {
                setSelected(l);
                setQty("1");
              }}
            >
              {t("Buy at", "选购")} {money(l.priceMinor, l.currency)}
            </button>
          </li>
        ))}
      </ul>
      {!offers.items.length && !offers.loading && !offers.error && (
        <p>{t("There are no cards for sale yet.", "暂无可购买的卡密。")}</p>
      )}
      <PageEnd list={offers} />
      {selected && (
        <form
          className="grid gap-3 rounded-lg border border-border p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void work.run(
              { action: "buy", listingId: selected.id, version: selected.version, quantity: n },
              (r) => onOrder(r.id),
            );
          }}
        >
          <label>
            {t("Number of cards", "购买张数")}
            <input
              className={field}
              type="number"
              min={1}
              max={selected.stock}
              required
              value={qty}
              onChange={(e) => setQty(e.target.value)}
            />
          </label>
          <p>
            {t("Wallet value", "可兑余额")} <strong>{money(selected.faceMinor * n)}</strong> ·{" "}
            {t("Pay the seller", "向卖家支付")}{" "}
            <strong>{money(selected.priceMinor * n, selected.currency)}</strong>
          </p>
          <p className="text-sm text-muted-foreground">
            {t(
              "Reserve the cards to see this order’s payment instructions.",
              "锁定卡密后，订单将显示本次转账资料。",
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              className={primary}
              disabled={work.busy || !Number.isInteger(n) || n < 1 || n > selected.stock}
            >
              {t("Reserve cards", "确认锁卡")}
            </button>
            <button type="button" className={action} onClick={() => setSelected(null)}>
              {t("Cancel", "取消")}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

export function VoucherOrders({
  work,
  admin = false,
  casesOnly = false,
  initialId = "",
  onSelect,
  onInventory,
}: {
  work: Actions;
  admin?: boolean;
  casesOnly?: boolean;
  initialId?: string;
  onSelect?: (id: string) => void;
  onInventory?: (orderId: string) => void;
}) {
  const t = useVText(),
    status = useStatus();
  const [search, setSearch] = React.useState(""),
    [id, setId] = React.useState(initialId);
  const list = useVoucherList<Order>(casesOnly ? "cases" : "orders", work.revision, search, admin);
  const select = (value: string) => {
    setId(value);
    onSelect?.(value);
  };
  React.useEffect(() => {
    setId(initialId);
  }, [initialId]);
  return (
    <div className="grid min-w-0 gap-4">
      {id && (
        <OrderView
          key={id}
          id={id}
          work={work}
          admin={admin}
          onClose={() => select("")}
          onInventory={onInventory}
        />
      )}
      <section className={panel}>
        <h2 className="font-semibold">{t("Trade orders", "交易订单")}</h2>
        <label>
          {t("Find order or card number", "查找订单或卡号")}
          <input className={field} value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <ul className="divide-y divide-border">
          {list.items.map((o) => (
            <li key={o.id}>
              <button
                className="grid w-full min-w-0 gap-1 py-3 text-left focus-visible:outline-ring"
                onClick={() => select(o.id)}
              >
                <span className="flex flex-wrap justify-between gap-2 font-medium">
                  <span>
                    {money(o.faceMinor)} × {o.quantity}
                  </span>
                  <span>{status(o.state)}</span>
                </span>
                <span className="text-sm text-muted-foreground">
                  {t("Offline price", "线下总价")} {money(o.priceMinor * o.quantity, o.currency)} ·{" "}
                  {new Date(o.createdAt).toLocaleString()}
                </span>
                <small className="break-all">{o.id}</small>
              </button>
            </li>
          ))}
        </ul>
        {!list.loading && !list.items.length && !list.error && (
          <p>{t("No matching orders.", "暂无符合条件的订单。")}</p>
        )}
        <PageEnd list={list} />
      </section>
    </div>
  );
}
function OrderView({
  id,
  work,
  admin,
  onClose,
  onInventory,
}: {
  id: string;
  work: Actions;
  admin: boolean;
  onClose: () => void;
  onInventory?: (orderId: string) => void;
}) {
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
        }
      } catch (e) {
        if (live && seq === request) {
          setError(e instanceof Error ? e.message : String(e));
          if (e instanceof ApiError && [401, 403, 404].includes(e.status)) setOrder(null);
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
  const handle = (operation: Extract<VoucherCommand, { action: "order" }>["operation"]) => {
    if (order)
      void work.run(
        { action: "order", orderId: id, version: order.version, operation, note: note.trim() || undefined },
        () => {
          setNote("");
          setChecked(false);
        },
      );
  };
  const resolve = (decision: Extract<VoucherCommand, { action: "resolve" }>["decision"]) => {
    if (order)
      void work.run(
        { action: "resolve", orderId: id, version: order.version, decision, reason: note.trim() },
        () => {
          setNote("");
          setChecked(false);
        },
      );
  };
  if (!order)
    return (
      <section className={panel}>
        <p role="status">{error || t("Loading order…", "正在加载订单…")}</p>
        <button className={action} onClick={onClose}>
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
  const lateReport = buyer && ["expired", "cancelled"].includes(order.state) && !order.lateState;
  const independent = admin && order.role === "handler";
  const confirmed = checked && !work.busy && !error;
  return (
    <article className={panel}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{status(order.state)}</h2>
        <button className={action} onClick={onClose}>
          {t("Close details", "关闭详情")}
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      <dl className="grid grid-cols-2 gap-3">
        <div>
          <dt className="text-sm text-muted-foreground">{t("Wallet value", "可兑余额")}</dt>
          <dd className="font-semibold">{money(order.faceMinor * order.quantity)}</dd>
        </div>
        <div>
          <dt className="text-sm text-muted-foreground">{t("Offline payment", "线下应付")}</dt>
          <dd className="font-semibold">{money(order.priceMinor * order.quantity, order.currency)}</dd>
        </div>
      </dl>
      <p className="break-all text-xs text-muted-foreground">
        {t("Order", "订单")} {id}
      </p>
      {admin && order.parties && (
        <dl className="grid gap-1 text-sm">
          <div>
            {t("Buyer", "买家")} · {order.parties.buyer}
          </div>
          <div>
            {t("Seller", "卖家")} · {order.parties.seller}
          </div>
        </dl>
      )}
      {admin && !independent && (
        <p className="text-sm">
          {t(
            "You are a participant. An independent handler reviews this order.",
            "你是本单当事人，须由独立处理人裁决。",
          )}
        </p>
      )}
      {late && <p>{t("Late payment under review", "迟到付款正在核对")}</p>}
      {awaiting && (
        <p>
          {t("Pay by", "付款期限")} {new Date(deadline).toLocaleString()}
        </p>
      )}
      {awaiting && clock >= deadline && (
        <p role="status">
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
      {!error && order.instructions && ((awaiting && clock < deadline) || reviewable || late) && (
        <section className="grid min-w-0 gap-1 rounded-lg bg-muted p-3 text-sm">
          <h3 className="font-semibold">
            {awaiting
              ? t("Payment instructions", "本单转账资料")
              : t("Payment details on record", "下单时的收款资料")}{" "}
            · {order.method}
          </h3>
          <p className="whitespace-pre-wrap break-words">{order.instructions}</p>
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
        <button className={primary} onClick={() => onInventory?.(id)}>
          {t("Open this order’s cards", "查看并兑换本单卡密")}
        </button>
      )}
      {(reviewable || late || lateReport || (independent && order.restricted)) && (
        <label>
          {t("Evidence or explanation", "凭据或说明")}
          <textarea maxLength={800} className={field} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
      )}
      {((buyer && awaiting) ||
        (seller && reviewable) ||
        (independent && (order.state === "disputed" || late || order.restricted))) && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          {admin
            ? t("I have checked the payment evidence from both parties.", "我已核实双方的付款证据。")
            : buyer
              ? t(
                  "I have checked this order’s payment status before submitting.",
                  "我已核对本订单的实际付款状态。",
                )
              : t("I verified the full payment in my receiving account.", "我已在收款账户核实全额到账。")}
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        {!admin && buyer && awaiting && (
          <>
            <button
              className={primary}
              disabled={!confirmed || clock > deadline + 120000}
              onClick={() => handle("paid")}
            >
              {t("I have paid", "我已付款")}
            </button>
            <button className={action} disabled={!confirmed} onClick={() => handle("cancel")}>
              {t("Unpaid · cancel", "未付款，取消订单")}
            </button>
          </>
        )}
        {!admin && seller && reviewable && (
          <button className={primary} disabled={!confirmed} onClick={() => handle("deliver")}>
            {t("Payment received · deliver cards", "确认收款并交卡")}
          </button>
        )}
        {!admin && order.state === "paid" && (
          <button className={action} disabled={work.busy || !note.trim()} onClick={() => handle("dispute")}>
            {t("Open dispute", "发起争议")}
          </button>
        )}
        {!admin && (reviewable || late) && (
          <button className={action} disabled={work.busy || !note.trim()} onClick={() => handle("note")}>
            {t("Add evidence", "补充证据")}
          </button>
        )}
        {!admin && lateReport && (
          <button className={action} disabled={work.busy || !note.trim()} onClick={() => handle("late")}>
            {t("Report late payment", "报告迟到付款")}
          </button>
        )}
        {independent && order.state === "disputed" && (
          <>
            <button className={action} disabled={!confirmed || !note.trim()} onClick={() => resolve("deliver")}>
              {t("Award cards to buyer", "裁决交付买家")}
            </button>
            <button className={action} disabled={!confirmed || !note.trim()} onClick={() => resolve("return")}>
              {t("Return cards to seller", "裁决归还卖家")}
            </button>
            <button
              className={action}
              disabled={!confirmed || !note.trim()}
              onClick={() => resolve("falsePayment")}
            >
              {t("Verified false payment · return cards", "核实虚假付款并归还卡密")}
            </button>
          </>
        )}
        {independent && late && (
          <button className={action} disabled={!confirmed || !note.trim()} onClick={() => resolve("closeLate")}>
            {t("Record external resolution", "登记线下处理结果")}
          </button>
        )}
        {independent && order.restricted && (
          <button
            className={action}
            disabled={!confirmed || !note.trim()}
            onClick={() => resolve("clearRestriction")}
          >
            {t("Correct buyer restriction", "更正买家限制")}
          </button>
        )}
      </div>
      <details onToggle={(e) => setShowHistory(e.currentTarget.open)}>
        <summary className="cursor-pointer">{t("Order history", "订单记录")}</summary>
        {showHistory && <History id={id} revision={order.version} admin={admin} />}
      </details>
    </article>
  );
}

function History({ id, revision, admin }: { id: string; revision: number; admin: boolean }) {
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
      <ol className="divide-y divide-border">
        {history.items.map((e) => (
          <li key={e.id} className="grid gap-1 py-2 text-sm">
            <span>
              {new Date(e.at).toLocaleString()} · {roles[e.role]} · {status(e.action)}
            </span>
            {e.note && <p className="whitespace-pre-wrap break-words">{e.note}</p>}
          </li>
        ))}
      </ol>
      <PageEnd list={history} />
    </>
  );
}
