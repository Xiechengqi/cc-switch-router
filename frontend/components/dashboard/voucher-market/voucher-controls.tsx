"use client";
import * as React from "react";
import { notifyMarketBalanceChanged } from "@/lib/market-balance-events";
import { ApiError } from "@/lib/api";
import { walletErrorText } from "@/lib/wallet-errors";
import { useLocaleText } from "@/components/i18n/locale-provider";
import {
  money,
  voucherRead,
  voucherWrite,
  type VoucherPage,
  type VoucherCommand,
  type Receipt,
} from "@/lib/market-vouchers";

import { cn } from "@/lib/utils";

/* Dashboard rules (CLAUDE.md "Dashboard Toolbars" and "Contrast traps"):
 * 36px controls, slate-300 field edges, focus drawn inside the element so
 * scrolling lists and dialogs cannot clip it, and white buttons only. */
export const field =
  "min-h-9 w-full min-w-0 rounded-md border border-input bg-white px-2.5 py-1.5 text-sm text-foreground shadow-sm hover:border-slate-400 placeholder:text-muted-foreground/50 disabled:cursor-not-allowed disabled:opacity-60";
export const panel =
  "grid min-w-0 content-start gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5";
export const action =
  "inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 transition-colors duration-200 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 active:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";
// White primary: firmer border and shadow, never a blue fill.
export const primary = cn(
  action,
  "border-slate-300 font-semibold text-slate-900 shadow-sm hover:border-slate-400",
);
/** Filter tab or toggle: gray, sky when selected. */
export function chip(on: boolean) {
  return cn(
    "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
    on
      ? "bg-sky-100 font-semibold text-sky-800"
      : "bg-slate-100 font-medium text-slate-600 hover:bg-slate-200 hover:text-slate-900",
  );
}
export const heading =
  "shrink-0 whitespace-nowrap text-xs font-semibold uppercase tracking-wide text-slate-500";
export const emptyState =
  "rounded-md border border-dashed border-slate-200 px-4 py-10 text-center text-sm text-slate-500";
export const errorLine =
  "border-l-2 border-rose-400 bg-rose-50 px-3 py-2 text-sm text-rose-700";
/** A count beside a section heading; hidden at 0. */
export function Count({
  value,
  className,
}: {
  value: number;
  className?: string;
}) {
  return value ? (
    <span className={cn("ml-1.5 tabular-nums text-slate-400", className)}>
      {value}
    </span>
  ) : null;
}
export function useVText() {
  const { locale } = useLocaleText();
  return React.useCallback(
    (en: string, zh: string) => (locale === "zh-CN" ? zh : en),
    [locale],
  );
}
const errorZh: Record<string, string> = {
  "Voucher record unavailable": "记录不可用。请核对卡密、归属及当前状态。",
  "Wallet transfers are paused": "钱包已暂停转出，请稍后重试。",
  "Outstanding voucher inventory limit exceeded":
    "发行后的未兑面额将超过上限。",
  "Insufficient available funds after service commitments":
    "扣除到期服务款后，可用余额不足。",
  "Shared wallet outflow limit exceeded": "超过钱包的单笔或当日共享转出额度。",
  "Inventory or terms changed; refresh and review":
    "库存或条款已变更，请刷新核对。",
  "Listing terms changed": "卖家已更新挂售条款，请刷新核对。",
  "Order changed; review the current state": "订单已更新，请重新核对状态。",
  "Order changed; review the evidence":
    "订单已有新记录，请刷新后重新核对证据。",
  "Draft expired or its activation token is unavailable":
    "草稿已到期或启用凭据失效，请核对导出批次。",
};
const buyingErrors: Record<string, [string, string]> = {
  VOUCHER_ORDER_LIMIT: [
    "The face value or quantity exceeds your available purchase limit.",
    "所选面额或张数超出当前可用购入额度。",
  ],
  VOUCHER_NEW_BUYER_EXPOSURE: [
    "This seller’s reservation limit for new buyers is full.",
    "该卖家可为新买家预留的额度已满。",
  ],
  VOUCHER_BUYER_RESTRICTED: [
    "New purchases are restricted after unpaid orders or a verified false payment.",
    "因未付款订单或已核实的虚假付款记录，当前账户暂时无法下新单。",
  ],
};
export function useVoucherActions(actor: string, admin = false) {
  const lock = React.useRef(false);
  const alive = React.useRef(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [revision, setRevision] = React.useState(0);
  const [notice, setNotice] = React.useState("");
  const t = useVText();
  const { locale, t: translate } = useLocaleText();
  React.useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const run = async (
    command: VoucherCommand,
    done?: (receipt: Receipt) => void,
  ) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const receipt = await voucherWrite(actor, command, admin);
      // Issuing, buying and redeeming move the wallet; refresh the navbar balance.
      if (actor) notifyMarketBalanceChanged(actor);
      if (alive.current) {
        done?.(receipt);
        setRevision((r) => r + 1);
        setNotice(
          receipt.creditedMinor !== undefined
            ? t(
                `Redeemed ${money(receipt.creditedMinor)} to your wallet.`,
                `已将 ${money(receipt.creditedMinor)} 兑入你的平台余额。`,
              )
            : t("Saved", "已完成"),
        );
      }
    } catch (e) {
      if (alive.current) {
        const message = e instanceof Error ? e.message : String(e);
        if (e instanceof ApiError && e.code && buyingErrors[e.code])
          setError(t(...buyingErrors[e.code]));
        else if (e instanceof ApiError && e.status === 429)
          setError(
            t(
              "Too many requests. Wait a moment before trying again.",
              "操作过于频繁，请稍后重试。",
            ),
          );
        else
          setError(
            (locale === "zh-CN" && errorZh[message]) ||
              walletErrorText(e, translate),
          );
      }
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };
  return {
    busy,
    error,
    notice,
    revision,
    run,
    refresh: () => setRevision((r) => r + 1),
    setError,
  };
}
export type Actions = ReturnType<typeof useVoucherActions>;
export function Feedback({ work }: { work: Actions }) {
  return (
    <>
      {work.error && (
        <p role="alert" className={cn(errorLine, "break-words")}>
          {work.error}
        </p>
      )}
      {work.notice && !work.error && (
        <p
          role="status"
          className="border-l-2 border-emerald-400 bg-emerald-50 px-3 py-2 text-sm text-emerald-800"
        >
          {work.notice}
        </p>
      )}
    </>
  );
}
export function useVoucherList<T>(
  view: string,
  revision: number,
  search = "",
  admin = false,
  id = "",
  /** `orders` only: keep the caller's buying or selling side. */
  role: "" | "buyer" | "seller" = "",
) {
  const [items, setItems] = React.useState<T[]>([]),
    [next, setNext] = React.useState<string | null>(null);
  const [error, setError] = React.useState(""),
    [loading, setLoading] = React.useState(true);
  const generation = React.useRef(0);
  const load = React.useCallback(
    async (before = "") => {
      const request = ++generation.current;
      setLoading(true);
      setError("");
      try {
        const p = await voucherRead<VoucherPage<T>>(
          view,
          role ? { before, search, id, role } : { before, search, id },
          admin,
        );
        if (request === generation.current) {
          setItems((old) => (before ? [...old, ...p.items] : p.items));
          setNext(p.next);
        }
      } catch (e) {
        if (request === generation.current)
          setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (request === generation.current) setLoading(false);
      }
    },
    [view, admin, search, id, role],
  );
  React.useEffect(() => {
    setItems([]);
    setNext(null);
    void load();
    return () => {
      generation.current++;
    };
  }, [load, revision]);
  return { items, next, error, loading, load };
}
export function PageEnd<T>({
  list,
}: {
  list: ReturnType<typeof useVoucherList<T>>;
}) {
  const t = useVText();
  if (list.error)
    return (
      <div
        role="alert"
        className={cn(
          errorLine,
          "flex flex-wrap items-center justify-between gap-2",
        )}
      >
        <span className="min-w-0 break-words">{list.error}</span>
        <button
          type="button"
          className={action}
          onClick={() => void list.load()}
        >
          {t("Retry", "重试")}
        </button>
      </div>
    );
  if (list.loading)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t("Loading…", "加载中…")}
      </p>
    );
  if (list.next)
    return (
      <button
        type="button"
        className={cn(action, "justify-self-center")}
        onClick={() => void list.load(list.next!)}
      >
        {t("Load more", "加载更多")}
      </button>
    );
  return null;
}
const statuses: Record<string, [string, string]> = {
  held: ["In your inventory", "托管可用"],
  listed: ["Listed", "已挂售"],
  locked: ["Reserved", "订单锁定"],
  draft: ["Awaiting export activation", "待启用导出"],
  exported: ["Bearer code active", "已导出"],
  redeemed: ["Redeemed", "已兑换"],
  awaiting_payment: ["Awaiting payment", "待付款"],
  paid: ["Payment declared", "买家已声明付款"],
  disputed: ["In dispute", "争议中"],
  delivered: ["Cards delivered", "卡密已交付"],
  cancelled: ["Cancelled", "已取消"],
  expired: ["Expired", "已超时"],
  returned: ["Returned to seller", "已归还卖家"],
  active: ["Active", "已启用"],
  void: ["Voided", "草稿已作废"],
  ordered: ["Order placed", "已下单"],
  note: ["Evidence added", "已补充说明"],
  late: ["Late payment reported", "已报告迟到付款"],
  lateClosed: ["Late payment case closed", "迟付案件已结案"],
  clearRestriction: ["Restriction cleared", "已解除限制"],
  falsePayment: ["False payment confirmed", "已核实虚假付款"],
  escalated: ["Overdue payment escalated", "逾期付款已转入争议"],
};
export function useStatus() {
  const t = useVText();
  return (value: string) => (statuses[value] ? t(...statuses[value]) : value);
}
