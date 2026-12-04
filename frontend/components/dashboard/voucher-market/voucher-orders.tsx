"use client";
import * as React from "react";
import { Button } from "@heroui/react";
import {
  ExpandableRecordTable,
  type RecordTableColumn,
} from "@/components/common/expandable-record-table";
import { ApiError } from "@/lib/api";
import {
  faceLabel,
  money,
  multiplierText,
  rateText,
  voucherNow,
  voucherRead,
  type Order,
  type OrderDetail,
  type OrderEvent,
  type VoucherCommand,
  type VoucherPage,
} from "@/lib/market-vouchers";
import { Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  actionButton,
  CopyButton,
  Count,
  emptyState,
  errorLine,
  field,
  heading,
  PageEnd,
  useStatus,
  useVText,
  useVoucherList,
  type Actions,
} from "./voucher-controls";

const OPEN_ORDER = ["awaiting_payment", "paid", "disputed"];
const WAITING: Record<"buyer" | "seller", string[]> = {
  buyer: ["awaiting_payment"],
  seller: ["paid", "disputed"],
};
/** For a tab badge: orders on a page that wait on the caller (a buyer's
 * unpaid ones, a seller's paid or disputed ones), and whether any order is
 * still moving (either side may act next). */
export type VoucherWaiting = { waiting: number; open: boolean };
export function voucherWaiting(
  items: readonly Order[],
  role: "buyer" | "seller",
): VoucherWaiting {
  return {
    waiting: items.filter((o) => WAITING[role].includes(o.state)).length,
    open: items.some((o) => OPEN_ORDER.includes(o.state)),
  };
}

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
  onWaiting,
  children,
}: {
  work: Actions;
  admin?: boolean;
  casesOnly?: boolean;
  /** The caller's side to list: "buyer" in the shop's Mine, "seller" in Selling. */
  role?: "buyer" | "seller";
  /** Render nothing while the list is empty and no order or filter is open. */
  hideEmpty?: boolean;
  initialId?: string;
  onSelect?: (id: string) => void;
  onInventory?: (orderId: string) => void;
  /** An opened order (say, from a link) belongs to the caller's other side. */
  onOtherRole?: (role: "buyer" | "seller", id: string) => void;
  /** Each read of the newest page (unsearched) reports what waits on `role`,
   * so the page's badges need no second read of the same orders. */
  onWaiting?: (waiting: VoucherWaiting | null) => void;
  /**
   * Rendered between the orders that need the caller and the rest, which
   * then become a later section (Selling: the inventory sits there).
   */
  children?: React.ReactNode;
}) {
  const t = useVText(),
    status = useStatus();
  // Two tables can be mounted at once (Mine and Selling); ids stay unique.
  const ids = React.useId();
  const allId = `${ids}-all`,
    attentionId = `${ids}-attention`,
    restId = `${ids}-rest`;
  const [query, setQuery] = React.useState(""),
    [search, setSearch] = React.useState(""),
    [id, setId] = React.useState(initialId);
  // Typing settles for 300ms before the list reloads.
  React.useEffect(() => {
    const timer = window.setTimeout(() => setSearch(query.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [query]);
  const list = useVoucherList<Order>(
    casesOnly ? "cases" : "orders",
    work,
    search,
    admin,
    "",
    admin ? "" : role,
  );
  const select = (key: string | null) => {
    const value = key ?? "";
    setId(value);
    onSelect?.(value);
  };
  const report = React.useRef(onWaiting);
  report.current = onWaiting;
  const firstPage = list.first as VoucherPage<Order> | null;
  // Past the first page a pulse no longer rereads the list, and a search
  // narrows it: either way the badge needs its own read (`null`).
  const paged = !!firstPage && list.items.length > firstPage.items.length;
  React.useEffect(() => {
    if (!role || admin || casesOnly) return;
    if (search || paged) report.current?.(null);
    else if (firstPage) report.current?.(voucherWaiting(firstPage.items, role));
  }, [firstPage, search, paged, role, admin, casesOnly]);
  React.useEffect(() => {
    setId(initialId);
  }, [initialId]);
  const detail = useOrderDetail(id, admin, work);
  const { order = null, error = "" } = detail.read ?? {};
  const otherRole =
    !admin && role && order && order.role !== role && order.role !== "handler"
      ? order.role
      : null;
  const otherRoleRef = React.useRef(onOtherRole);
  otherRoleRef.current = onOtherRole;
  React.useEffect(() => {
    if (otherRole) otherRoleRef.current?.(otherRole, id);
  }, [id, otherRole]);

  // A linked order can be outside the loaded pages, search, or case list.
  const inList = list.items.some((item) => item.id === id);
  const opened = otherRole ? null : order;
  const rows = opened
    ? inList
      ? list.items.map((item) => item.id === id && item.version <= opened.version ? opened : item)
      : [opened, ...list.items]
    : list.items;
  // Orders waiting on this user come first: a buyer who still has to pay, a
  // seller who has to check a payment. Handlers see every case as theirs.
  const needsMe = (o: Order) =>
    !admin &&
    ((o.role === "buyer" && o.state === "awaiting_payment") ||
      (o.role === "seller" && ["paid", "disputed"].includes(o.state)));
  const attention = rows.filter(needsMe);
  const rest = admin ? rows : rows.filter((o) => !needsMe(o));
  const title = casesOnly
    ? t("Cases", "争议案件")
    : role === "buyer"
      ? t("My orders", "我的订单")
      : role === "seller"
        ? t("Sales orders", "卖出订单")
        : t("Orders", "交易订单");
  const attentionTitle =
    role === "buyer"
      ? t("Waiting for your payment", "待你付款")
      : role === "seller"
        ? t("Check the payment", "待你确认收款")
        : t("Needs you", "待你处理");
  const restTitle = t("Other orders", "其他订单");
  const empty = !list.loading && !rows.length && !list.error && !id;
  const hidden = hideEmpty && empty && !query;
  if (hidden && children === undefined) return null;

  const columns: RecordTableColumn<Order>[] = [
    {
      id: "order",
      header: t("Order", "订单"),
      cell: (o) => (
        <div className="grid min-w-0 gap-0.5">
          <span className="font-semibold tabular-nums text-slate-900">
            {faceLabel(o.faceMinor)} × {o.quantity}
            {!admin && !role ? (
              <span className="ml-1.5 text-xs font-normal text-slate-500">
                {o.role === "buyer"
                  ? t("Buying", "买入")
                  : t("Selling", "卖出")}
              </span>
            ) : null}
          </span>
          <span title={o.id} className="truncate font-mono text-xs text-slate-500">
            {o.id.slice(-8)}
          </span>
        </div>
      ),
    },
    {
      id: "state",
      header: t("Status", "状态"),
      className: "w-24 sm:w-32",
      cell: (o) => (
        // Two lines at most on a phone; the full status is in the title.
        <span
          title={status(o.state)}
          className={cn(
            "line-clamp-2 text-xs leading-4 sm:text-sm sm:leading-5",
            needsMe(o) ? "font-medium text-amber-700" : "text-slate-600",
          )}
        >
          {status(o.state)}
        </span>
      ),
    },
    {
      id: "price",
      header: t("Offline total", "线下总价"),
      className: "w-24 text-right sm:w-28",
      cell: (o) => (
        <span className="block whitespace-nowrap text-xs tabular-nums sm:text-sm">
          {money(o.priceMinor * o.quantity, o.currency)}
        </span>
      ),
    },
    {
      id: "created",
      header: t("Ordered at", "下单时间"),
      minWidth: "md",
      className: "w-40",
      cell: (o) => (
        <time dateTime={o.createdAt} className="text-xs text-slate-600">
          {new Date(o.createdAt).toLocaleString()}
        </time>
      ),
    },
  ];
  const table = (items: Order[], label: string) => (
    <ExpandableRecordTable
      rows={items}
      rowKey={(item) => item.id}
      rowLabel={(item) => t(`order ${item.id.slice(-8)}`, `订单 ${item.id.slice(-8)}`)}
      ariaLabel={label}
      columns={columns}
      expandedRow={{ key: id || null, onChange: select }}
      focusKey={id}
      renderDetail={(item) => (
        <OrderView
          key={item.id}
          id={item.id}
          order={opened && opened.version >= item.version ? opened : null}
          error={error}
          onRetry={detail.retry}
          work={work}
          admin={admin}
          onInventory={onInventory}
        />
      )}
    />
  );
  const linkStatus = id && !inList && !order && (
    error ? (
      <div role="alert" className={cn(errorLine, "flex flex-wrap items-center justify-between gap-2")}>
        <span className="min-w-0 break-words">{error}</span>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" className={actionButton} onPress={detail.retry}>
            {t("Retry", "重试")}
          </Button>
          <Button size="sm" variant="ghost" className={actionButton} onPress={() => select(null)}>
            {t("Close", "关闭")}
          </Button>
        </div>
      </div>
    ) : !list.loading && (
      <p role="status" className="text-sm text-slate-500">
        {t("Loading order…", "正在加载订单…")}
      </p>
    )
  );
  const toolbar = (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <h2 id={allId} className={heading}>
        {title}
        {/* With a lane above, this toolbar heads the other orders only. */}
        <Count value={list.next ? 0 : children !== undefined ? rest.length : list.items.length} />
      </h2>
      <label className="ml-auto flex h-9 w-56 min-w-0 shrink grow items-center gap-1.5 rounded-md border border-input bg-white px-2.5 text-sm shadow-sm hover:border-slate-400 focus-within:outline focus-within:outline-2 focus-within:outline-offset-[-2px] focus-within:outline-ring sm:grow-0">
        <Search className="size-3.5 shrink-0 text-slate-400" aria-hidden />
        <span className="sr-only">
          {t("Find order or card number", "查找订单或卡号")}
        </span>
        <input
          className="min-w-0 flex-1 bg-transparent text-xs outline-none focus-visible:outline-none"
          value={query}
          maxLength={100}
          placeholder={t("Order or card number", "订单号或卡号")}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query ? (
          <button
            type="button"
            aria-label={t("Clear search", "清除搜索")}
            className="grid size-6 shrink-0 place-items-center rounded text-slate-400 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => setQuery("")}
          >
            <X className="size-3.5" aria-hidden />
          </button>
        ) : null}
      </label>
    </div>
  );
  const attentionLane = attention.length ? (
    <section aria-labelledby={attentionId} className="grid gap-2">
      <h3
        id={attentionId}
        className={cn(heading, "text-amber-700")}
      >
        {attentionTitle}
        <Count
          value={list.next ? 0 : attention.length}
          className="text-amber-600"
        />
      </h3>
      {table(attention, attentionTitle)}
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
        {attentionLane}
        {children}
        {hidden ? null : (
          <section
            aria-labelledby={allId}
            className="grid gap-2 border-t border-slate-200 pt-5"
          >
            {toolbar}
            {linkStatus}
            {table(rest, title)}
            {emptyNote}
            {!rest.length && attention.length > 0 && !list.loading ? (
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
      {toolbar}
      {linkStatus}
      {attentionLane}
      {rest.length ? (
        <section
          aria-labelledby={attention.length ? restId : allId}
          className={cn(
            "grid min-w-0 gap-2",
            attention.length > 0 && "border-t border-slate-200 pt-5",
          )}
        >
          {attention.length ? (
            <h3 id={restId} className={heading}>
              {restTitle}
              <Count value={list.next ? 0 : rest.length} />
            </h3>
          ) : null}
          {table(rest, attention.length ? restTitle : title)}
        </section>
      ) : null}
      {emptyNote}
      <PageEnd list={list} />
    </div>
  );
}

/** Keep one authorized detail read alive as the selected row moves between
 * tables. It rereads after every write and every 12s while the page is
 * visible, holding (like the list pulse) while a write runs or a dialog is
 * open. A transient failure keeps the last good order on screen. */
function useOrderDetail(
  id: string,
  admin: boolean,
  work: Pick<Actions, "revision" | "busy" | "claimed">,
) {
  const { revision } = work;
  const held = React.useRef(false);
  held.current = work.busy || work.claimed;
  const [nonce, setNonce] = React.useState(0);
  const [read, setRead] = React.useState<{
    id: string;
    admin: boolean;
    order: OrderDetail | null;
    error: string;
  } | null>(null);
  React.useEffect(() => {
    setRead((current) =>
      current?.id === id && current.admin === admin ? current : null,
    );
    if (!id) return;
    let live = true;
    let sequence = 0;
    const load = async () => {
      const request = ++sequence;
      try {
        const order = await voucherRead<OrderDetail>("order", { id }, admin);
        if (live && request === sequence)
          setRead({ id, admin, order, error: "" });
      } catch (e) {
        if (!live || request !== sequence) return;
        const denied = e instanceof ApiError && [401, 403, 404].includes(e.status);
        setRead((current) => ({
          id,
          admin,
          order: !denied && current?.id === id && current.admin === admin
            ? current.order
            : null,
          error: e instanceof Error ? e.message : String(e),
        }));
      }
    };
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible" && !held.current) void load();
    }, 12000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [id, admin, revision, nonce]);
  return {
    read: read?.id === id && read.admin === admin ? read : null,
    retry: () => setNonce((n) => n + 1),
  };
}

/** Time left to pay, as m:ss (h:mm:ss past an hour). */
function countdown(ms: number) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600),
    m = Math.floor((total % 3600) / 60),
    s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function OrderView({
  id,
  order,
  error,
  onRetry,
  work,
  admin,
  onInventory,
}: {
  id: string;
  order: OrderDetail | null;
  /** The last read failed; `order` (if any) is the last good one. */
  error: string;
  onRetry: () => void;
  work: Actions;
  admin: boolean;
  onInventory?: (orderId: string) => void;
}) {
  const t = useVText();
  const [showHistory, setShowHistory] = React.useState(false);
  const [note, setNote] = React.useState(""),
    [checkedVersion, setCheckedVersion] = React.useState<number | null>(null),
    [clock, setClock] = React.useState(voucherNow);
  React.useEffect(() => {
    const tick = setInterval(() => setClock(voucherNow()), 1000);
    return () => clearInterval(tick);
  }, []);
  // A failed write on this order shows here, not at the top of the page.
  const scope = `order:${id}`;
  const writeError = work.errorScope === scope ? work.error : "";
  const write = async (command: VoucherCommand) => {
    const receipt = await work.run(
      command,
      () => {
        setNote("");
        setCheckedVersion(null);
      },
      { scope },
    );
    // A refusal is often a version that moved on: read the order again.
    if (!receipt) onRetry();
  };
  const handle = (
    operation: Extract<VoucherCommand, { action: "order" }>["operation"],
  ) => {
    if (order)
      void write({
        action: "order",
        orderId: id,
        version: order.version,
        operation,
        note: note.trim() || undefined,
      });
  };
  const resolve = (
    decision: Extract<VoucherCommand, { action: "resolve" }>["decision"],
  ) => {
    if (order)
      void write({
        action: "resolve",
        orderId: id,
        version: order.version,
        decision,
        reason: note.trim(),
      });
  };
  const readError = error ? (
    <div
      role="alert"
      className={cn(errorLine, "flex flex-wrap items-center justify-between gap-2")}
    >
      <span className="min-w-0 break-words">
        {order
          ? t(
              `Could not refresh this order: ${error}`,
              `订单刷新失败：${error}`,
            )
          : error}
      </span>
      <Button size="sm" variant="outline" className={actionButton} onPress={onRetry}>
        {t("Retry", "重试")}
      </Button>
    </div>
  ) : null;
  if (!order)
    return (
      readError ?? (
        <p role="status" className="text-sm text-slate-500">
          {t("Loading order…", "正在加载订单…")}
        </p>
      )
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
  const checked = checkedVersion === order.version;
  // A failed refresh leaves the last good order: acting on it is safe, as
  // every write carries its version and a stale one is refused.
  const confirmed = checked && !work.busy;
  return (
    <article className="grid min-w-0 gap-3">
      {readError}
      <dl className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-3">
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
        <div>
          <dt className="text-xs text-slate-500">{t("Ordered at", "下单时间")}</dt>
          <dd className="text-sm text-slate-900">
            <time dateTime={order.createdAt}>{new Date(order.createdAt).toLocaleString()}</time>
          </dd>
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
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm text-slate-700">
          <span>
            {t("Pay by", "付款期限")} {new Date(deadline).toLocaleString()}
          </span>
          {clock < deadline ? (
            <span className="font-medium tabular-nums text-amber-700">
              {t(
                `${countdown(deadline - clock)} left`,
                `剩余 ${countdown(deadline - clock)}`,
              )}
            </span>
          ) : null}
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
      {order.instructions &&
        ((awaiting && clock < deadline) || reviewable || late) && (
          <section className="grid min-w-0 gap-2 rounded-lg border border-slate-300 bg-slate-50 p-3 text-sm text-slate-700">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <h3 className="min-w-0 font-semibold text-slate-900">
                {awaiting
                  ? t("Payment instructions", "本单转账资料")
                  : t("Payment details on record", "下单时的收款资料")}{" "}
                · {order.method}
              </h3>
              <CopyButton
                text={order.instructions}
                label={t("Copy", "复制")}
              />
            </div>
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
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <p className="min-w-0 break-all">
                {t("Payment reference", "付款备注")}{" "}
                <span className="font-mono font-medium text-slate-900">
                  {order.reference}
                </span>
              </p>
              <CopyButton
                text={order.reference}
                label={t("Copy reference", "复制备注")}
              />
            </div>
          </section>
        )}
      {!admin && buyer && order.state === "delivered" && (
        <Button
          size="sm"
          variant="primary"
          className={cn(actionButton, "justify-self-start")}
          onPress={() => onInventory?.(id)}
        >
          {t("Open this order’s cards", "查看并兑换本单卡密")}
        </Button>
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
            onChange={(e) => setCheckedVersion(e.target.checked ? order.version : null)}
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
      {writeError ? (
        <p role="alert" className={cn(errorLine, "break-words")}>
          {writeError}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {!admin && buyer && awaiting && (
          <>
            <Button
              size="sm"
              variant="primary"
              className={actionButton}
              isDisabled={!confirmed || clock > deadline + 120000}
              onPress={() => handle("paid")}
            >
              {t("I have paid", "我已付款")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              className={actionButton}
              isDisabled={!confirmed}
              onPress={() => handle("cancel")}
            >
              {t("Unpaid · cancel", "未付款，取消订单")}
            </Button>
          </>
        )}
        {!admin && seller && reviewable && (
          <Button
            size="sm"
            variant="primary"
            className={actionButton}
            isDisabled={!confirmed}
            onPress={() => handle("deliver")}
          >
            {t("Payment received · deliver cards", "确认收款并交卡")}
          </Button>
        )}
        {!admin && order.state === "paid" && (
          <Button
            size="sm"
            variant="outline"
            className={actionButton}
            isDisabled={work.busy || !note.trim()}
            onPress={() => handle("dispute")}
          >
            {t("Open dispute", "发起争议")}
          </Button>
        )}
        {!admin && (reviewable || late) && (
          <Button
            size="sm"
            variant="outline"
            className={actionButton}
            isDisabled={work.busy || !note.trim()}
            onPress={() => handle("note")}
          >
            {t("Add evidence", "补充证据")}
          </Button>
        )}
        {!admin && lateReport && (
          <Button
            size="sm"
            variant="outline"
            className={actionButton}
            isDisabled={work.busy || !note.trim()}
            onPress={() => handle("late")}
          >
            {t("Report late payment", "报告迟到付款")}
          </Button>
        )}
        {independent && order.state === "disputed" && (
          <>
            <Button
              size="sm"
              variant="outline"
              className={actionButton}
              isDisabled={!confirmed || !note.trim()}
              onPress={() => resolve("deliver")}
            >
              {t("Award cards to buyer", "裁决交付买家")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              className={actionButton}
              isDisabled={!confirmed || !note.trim()}
              onPress={() => resolve("return")}
            >
              {t("Return cards to seller", "裁决归还卖家")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              className={actionButton}
              isDisabled={!confirmed || !note.trim()}
              onPress={() => resolve("falsePayment")}
            >
              {t(
                "False payment · return cards",
                "核实虚假付款并归还卡密",
              )}
            </Button>
          </>
        )}
        {independent && late && (
          <Button
            size="sm"
            variant="outline"
            className={actionButton}
            isDisabled={!confirmed || !note.trim()}
            onPress={() => resolve("closeLate")}
          >
            {t("Record external resolution", "登记线下处理结果")}
          </Button>
        )}
        {independent && order.restricted && (
          <Button
            size="sm"
            variant="outline"
            className={actionButton}
            isDisabled={!confirmed || !note.trim()}
            onPress={() => resolve("clearRestriction")}
          >
            {t("Correct buyer restriction", "更正买家限制")}
          </Button>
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
