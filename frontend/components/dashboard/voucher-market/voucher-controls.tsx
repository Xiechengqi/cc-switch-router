"use client";
import * as React from "react";
import { Check, Copy, Minus, Plus } from "lucide-react";
import { toast } from "@heroui/react";
import { notifyMarketBalanceChanged } from "@/lib/market-balance-events";
import { ApiError } from "@/lib/api";
import { walletErrorText } from "@/lib/wallet-errors";
import { useLocaleText } from "@/components/i18n/locale-provider";
import {
  faceLabel,
  money,
  multiplierText,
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
  "Set up how buyers pay you before listing": "请先完成收款设置，再挂售。",
  "This face value is already listed; add cards to that listing":
    "该面额已在挂售，请向现有挂售补货。",
  "Not enough unused cards of this face value; refresh and review":
    "该面额的未使用卡密不足，请刷新后核对。",
  "Choose USD or CNY": "请选择美元或人民币。",
  "Choose a price multiplier in hundredths": "倍率最多两位小数。",
  "Choose a price multiplier within the allowed range":
    "倍率超出允许范围，请刷新后核对。",
  "The exchange rate is unavailable; try again later":
    "人民币汇率暂时无法更新，请稍后再试。",
  "The price moved with the exchange rate; review the new price":
    "售价已随汇率变动，请核对新售价。",
  "The lowest multiplier must not exceed the highest":
    "最低倍率不能高于最高倍率。",
};
const orderDone: Record<string, [string, string]> = {
  paid: ["Payment declared", "已声明付款"],
  cancel: ["Order cancelled", "订单已取消"],
  deliver: ["Cards delivered", "卡密已交付"],
  dispute: ["Dispute opened", "已发起争议"],
  note: ["Evidence added", "已补充说明"],
  late: ["Late payment reported", "已报告迟到付款"],
};
/** What a successful command tells the user; "" for commands whose result shows on screen. */
function successText(
  command: VoucherCommand,
  receipt: Receipt,
  t: (en: string, zh: string) => string,
) {
  if (receipt.creditedMinor !== undefined)
    return t(
      `Redeemed ${money(receipt.creditedMinor)} to your wallet`,
      `已将 ${money(receipt.creditedMinor)} 兑入平台余额`,
    );
  switch (command.action) {
    case "issue":
      return t(
        `Issued ${faceLabel(command.faceMinor)} × ${command.quantity}`,
        `已制卡 ${faceLabel(command.faceMinor)} × ${command.quantity} 张`,
      );
    case "prepareExport":
    case "buy":
      return "";
    case "activateExport":
      return t("Codes activated", "卡密已启用");
    case "cancelExport":
      return t("Export draft voided", "已作废导出草稿");
    case "savePayment":
      return t("Payment setup saved", "收款设置已保存");
    case "publish":
      return t(
        `Listed ${faceLabel(command.faceMinor)} × ${command.quantity}`,
        `已挂售 ${faceLabel(command.faceMinor)} × ${command.quantity} 张`,
      );
    case "reprice":
      return t(
        `Multiplier set to ${multiplierText(command.multiplierBps)}`,
        `倍率已改为 ${multiplierText(command.multiplierBps)}`,
      );
    case "delist":
      return t("Delisted", "已下架");
    case "restock":
      return t(
        `Listed ${command.quantity} more`,
        `已追加挂售 ${command.quantity} 张`,
      );
    case "withdraw":
      return t(
        `Took ${command.quantity} back to unused`,
        `已撤回 ${command.quantity} 张到未使用`,
      );
    case "order":
      return t(...orderDone[command.operation]);
    default:
      return t("Saved", "已保存");
  }
}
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
  /** Open dialogs showing `error` themselves; the page line stays quiet. */
  const [claims, setClaims] = React.useState(0);
  /** Background refreshes (useVoucherPulse); unlike `revision`, never shows loading. */
  const [pulse, setPulse] = React.useState(0);
  const t = useVText();
  const { locale, t: translate } = useLocaleText();
  React.useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  /** Resolves to the receipt, or undefined when the command failed (the error shows inline).
   * `options.success` replaces the toast text; "" sends none. */
  const run = async (
    command: VoucherCommand,
    done?: (receipt: Receipt) => void,
    options?: { success?: string },
  ): Promise<Receipt | undefined> => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const receipt = await voucherWrite(actor, command, admin);
      // Issuing, buying and redeeming move the wallet; refresh the navbar balance.
      if (actor) notifyMarketBalanceChanged(actor);
      if (alive.current) {
        done?.(receipt);
        setRevision((r) => r + 1);
        const text = options?.success ?? successText(command, receipt, t);
        if (text) toast.success(text);
      }
      return receipt;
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
  /** Takes over showing the error until the returned cleanup, which clears it. */
  const claim = React.useCallback(() => {
    setClaims((c) => c + 1);
    return () => {
      setClaims((c) => c - 1);
      setError("");
    };
  }, []);
  const beat = React.useCallback(() => setPulse((p) => p + 1), []);
  return {
    busy,
    error,
    revision,
    pulse,
    beat,
    claimed: claims > 0,
    claim,
    run,
    refresh: () => setRevision((r) => r + 1),
    setError,
  };
}
export type Actions = ReturnType<typeof useVoucherActions>;
/** How often an open voucher page rereads what other people may change. */
export const VOUCHER_POLL_MS = 15_000;
/** While an order waits on the other side (payment or delivery). */
export const VOUCHER_ACTIVE_POLL_MS = 8_000;
/**
 * Beats `work.pulse` every `ms` while the page is visible, and once on
 * returning to it, so lists pick up other people's orders and listings.
 * It holds while a write runs or a dialog is open: the dialog works on the
 * figures it opened with, and a version check refuses stale ones.
 */
export function useVoucherPulse(
  work: Pick<Actions, "beat" | "busy" | "claimed">,
  ms = VOUCHER_POLL_MS,
) {
  const { beat } = work;
  const held = React.useRef(false);
  held.current = work.busy || work.claimed;
  React.useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible" && !held.current) beat();
    };
    const timer = window.setInterval(tick, ms);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [beat, ms]);
}
/**
 * When a list reloads: `revision` after a write (shows loading, so actions
 * wait for fresh figures) and `pulse` in the background (silent). A pulse of
 * 0 means the view is hidden and should not poll.
 */
export type VoucherClock = number | { revision: number; pulse: number };
function clockOf(clock: VoucherClock) {
  return typeof clock === "number" ? { revision: clock, pulse: 0 } : clock;
}
/** A dialog that shows `work.error` itself calls this so it is not repeated on the page. */
export function useClaimedError(work: Pick<Actions, "claim">) {
  const { claim } = work;
  React.useEffect(claim, [claim]);
}
/** The last failure, inline; successes are toasts. Quiet while a dialog shows it. */
export function Feedback({ work }: { work: Actions }) {
  return work.error && !work.claimed ? (
    <p role="alert" className={cn(errorLine, "break-words")}>
      {work.error}
    </p>
  ) : null;
}
/** A whole-number field with − / + buttons, clamped to 1…max. */
export function QuantityStepper({
  value,
  max,
  total = max,
  onChange,
  label,
  disabled: off,
}: {
  value: number;
  max: number;
  /** All there are, when more than one batch (`max`) can take. */
  total?: number;
  onChange: (value: number) => void;
  label: string;
  disabled?: boolean;
}) {
  const t = useVText();
  const top = Math.max(1, max);
  const disabled = off || max < 1;
  const set = (n: number) =>
    onChange(Math.min(top, Math.max(1, Math.floor(n) || 1)));
  // The field may be empty or out of range while typing; it settles on blur.
  const [draft, setDraft] = React.useState(String(value));
  React.useEffect(() => setDraft(String(value)), [value]);
  const button =
    "inline-flex h-9 w-9 shrink-0 items-center justify-center text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="inline-flex h-9 items-stretch overflow-hidden rounded-md border border-input bg-white shadow-sm">
        <button
          type="button"
          className={cn(button, "border-r border-slate-200")}
          aria-label={t("One fewer", "减一张")}
          disabled={disabled || value <= 1}
          onClick={() => set(value - 1)}
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <input
          type="number"
          inputMode="numeric"
          min={1}
          max={top}
          step={1}
          aria-label={label}
          disabled={disabled}
          className="w-16 min-w-0 bg-transparent text-center text-sm tabular-nums text-foreground outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            const n = Number(e.target.value);
            if (e.target.value && Number.isInteger(n) && n >= 1) {
              onChange(Math.min(top, n));
              // Typing past the limit shows the limit, even when the value
              // was already there and the prop does not change.
              if (n > top) setDraft(String(top));
            }
          }}
          onBlur={() => {
            const n = Math.min(
              top,
              Math.max(1, Math.floor(Number(draft)) || 1),
            );
            onChange(n);
            setDraft(String(n));
          }}
        />
        <button
          type="button"
          className={cn(button, "border-l border-slate-200")}
          aria-label={t("One more", "加一张")}
          disabled={disabled || value >= top}
          onClick={() => set(value + 1)}
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
      <button
        type="button"
        className={chip(value === top)}
        disabled={disabled}
        onClick={() => set(top)}
      >
        {total > top
          ? t(`Max ${top}`, `最多 ${top}`)
          : t(`All ${top}`, `全部 ${top}`)}
      </button>
    </div>
  );
}
export function useVoucherList<T>(
  view: string,
  clock: VoucherClock,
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
  const { revision, pulse } = clockOf(clock);
  const generation = React.useRef(0);
  /** The filters last loaded; a write alone refetches without blanking the list. */
  const loaded = React.useRef<unknown>(null);
  const inFlight = React.useRef(false);
  /** Pages on screen; past the first, a background reload would cut the list short. */
  const pages = React.useRef(0);
  const load = React.useCallback(
    /** `silent`: a background reload that keeps the screen as it is on failure. */
    async (before = "", silent = false) => {
      if (silent && (inFlight.current || pages.current > 1)) return;
      const request = ++generation.current;
      inFlight.current = true;
      if (!silent) {
        setLoading(true);
        setError("");
      }
      try {
        const p = await voucherRead<VoucherPage<T>>(
          view,
          role ? { before, search, id, role } : { before, search, id },
          admin,
        );
        if (request === generation.current) {
          setItems((old) => (before ? [...old, ...p.items] : p.items));
          setNext(p.next);
          pages.current = before ? pages.current + 1 : 1;
          if (silent) setError("");
        }
      } catch (e) {
        if (request === generation.current && !silent)
          setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (request === generation.current) {
          inFlight.current = false;
          if (!silent) setLoading(false);
        }
      }
    },
    [view, admin, search, id, role],
  );
  React.useEffect(() => {
    if (loaded.current !== load) {
      loaded.current = load;
      pages.current = 0;
      setItems([]);
      setNext(null);
    }
    void load();
    return () => {
      generation.current++;
      inFlight.current = false;
    };
  }, [load, revision]);
  const latest = React.useRef(load);
  latest.current = load;
  React.useEffect(() => {
    if (pulse) void latest.current("", true);
  }, [pulse]);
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
  held: ["Unused", "未使用"],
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

/** One signed read (not a list), refetched after every write and, silently, on each pulse. */
export function useVoucherView<T>(view: string, clock: VoucherClock) {
  const { revision, pulse } = clockOf(clock);
  const [data, setData] = React.useState<T | null>(null);
  const [error, setError] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [nonce, setNonce] = React.useState(0);
  const generation = React.useRef(0);
  const inFlight = React.useRef(false);
  const read = React.useCallback(
    (silent: boolean) => {
      if (silent && inFlight.current) return;
      const request = ++generation.current;
      const current = () => request === generation.current;
      inFlight.current = true;
      if (!silent) {
        setError("");
        setLoading(true);
      }
      voucherRead<T>(view)
        .then((value) => {
          if (!current()) return;
          setData(value);
          if (silent) setError("");
        })
        .catch((e) => {
          if (current() && !silent)
            setError(e instanceof Error ? e.message : String(e));
        })
        .finally(() => {
          if (!current()) return;
          inFlight.current = false;
          if (!silent) setLoading(false);
        });
    },
    [view],
  );
  React.useEffect(() => {
    read(false);
    return () => {
      generation.current++;
      inFlight.current = false;
    };
  }, [read, revision, nonce]);
  const latest = React.useRef(read);
  latest.current = read;
  React.useEffect(() => {
    if (pulse) latest.current(true);
  }, [pulse]);
  return { data, error, loading, retry: () => setNonce((n) => n + 1) };
}

/** The last 8 characters of a long id; a click copies all of it. */
export function ShortId({
  id,
  label,
}: {
  id: string;
  label: [string, string];
}) {
  const t = useVText();
  const [copied, setCopied] = React.useState(false);
  React.useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const name = copied
    ? t("Copied", "已复制")
    : t(`Copy ${label[0]} ${id}`, `复制${label[1]} ${id}`);
  return (
    <button
      type="button"
      title={id}
      aria-label={name}
      className="inline-flex h-9 items-center gap-1 rounded-md px-1.5 font-mono text-xs text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onClick={() =>
        void navigator.clipboard.writeText(id).then(
          () => setCopied(true),
          () => setCopied(false),
        )
      }
    >
      {id.slice(-8)}
      {copied ? (
        <Check className="h-3 w-3 text-emerald-700" aria-hidden />
      ) : (
        <Copy className="h-3 w-3" aria-hidden />
      )}
    </button>
  );
}
