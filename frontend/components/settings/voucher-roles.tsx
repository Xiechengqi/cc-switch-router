"use client";
/* Owner-only voucher roles: independent dispute handlers (settings panel) and
 * seller suspensions (运维 → 财务处理 → 卡密卖家). Both write through the signed
 * voucher admin command flow, with the row version as the optimistic lock
 * (0 when the account has no row yet).
 */
import * as React from "react";
import { Search, X } from "lucide-react";
import {
  action,
  field,
  panel,
  primary,
  Feedback,
  PageEnd,
  useVoucherActions,
  useVoucherList,
  useVText,
  type Actions,
} from "@/components/dashboard/voucher-market/voucher-controls";
import type { VoucherHandler, VoucherSeller } from "@/lib/market-vouchers";

const HEADING = "shrink-0 whitespace-nowrap text-xs font-semibold uppercase tracking-wide text-slate-500";
const EMPTY = "rounded-md border border-dashed border-slate-200 px-4 py-10 text-center text-sm text-slate-500";

export function VoucherDisputeHandlers({ work }: { work: Actions }) {
  const t = useVText();
  const list = useVoucherList<VoucherHandler>("handlers", work.revision, "", true);
  const [email, setEmail] = React.useState("");
  const grant = (address: string, enabled: boolean, done?: () => void) => {
    const normalized = address.trim().toLowerCase();
    if (!normalized) return;
    const known = list.items.find((h) => h.email.toLowerCase() === normalized);
    void work.run({ action: "handler", email: normalized, version: known?.version ?? 0, enabled }, done);
  };
  return (
    <section className={panel} aria-labelledby="voucher-handlers-title">
      <header className="grid gap-1">
        <h3 id="voucher-handlers-title" className="font-semibold">
          {t("Independent dispute handlers", "独立交易争议处理人")}
        </h3>
        <p className="text-sm text-muted-foreground">
          {t(
            "Delegate voucher dispute rulings to another administrator. Buyers and sellers never rule on their own orders.",
            "授权其他管理员处理卡密订单争议，订单双方须回避裁决。",
          )}
        </p>
      </header>
      <form
        className="flex min-w-0 flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!work.busy) grant(email, true, () => setEmail(""));
        }}
      >
        <label className="grid min-w-0 flex-1 basis-56 gap-1 text-sm">
          {t("Administrator email", "管理员邮箱")}
          <input
            className={field}
            type="email"
            required
            maxLength={320}
            autoComplete="off"
            value={email}
            disabled={work.busy}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <button className={primary} disabled={work.busy || !email.trim()}>
          {t("Authorize", "授权")}
        </button>
      </form>
      <ul className="divide-y divide-border">
        {list.items.map((h) => (
          <li key={h.userId} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <span className="min-w-0 break-all">
              {h.email}
              {!h.enabled ? (
                <span className="text-slate-400"> · {t("Revoked", "已撤销")}</span>
              ) : !h.isAdmin ? (
                <span className="text-amber-700"> · {t("No longer an administrator", "已非管理员")}</span>
              ) : null}
            </span>
            <button
              type="button"
              className={action}
              disabled={work.busy}
              onClick={() => grant(h.email, !h.enabled)}
            >
              {h.enabled ? t("Revoke", "撤销") : t("Authorize again", "重新授权")}
            </button>
          </li>
        ))}
      </ul>
      {!list.items.length && !list.loading && !list.error && (
        <p className={EMPTY}>{t("No delegated handlers. The Router owner rules on disputes.", "暂无授权处理人，争议由 Router Owner 裁决。")}</p>
      )}
      <PageEnd list={list} />
    </section>
  );
}

export function VoucherSellersDesk({ actor, refreshKey }: { actor: string; refreshKey: number }) {
  const t = useVText(),
    work = useVoucherActions(actor, true);
  const [query, setQuery] = React.useState(""),
    [search, setSearch] = React.useState("");
  const [selected, setSelected] = React.useState<VoucherSeller | null>(null),
    [reason, setReason] = React.useState("");
  React.useEffect(() => {
    const timer = window.setTimeout(() => setSearch(query.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [query]);
  const list = useVoucherList<VoucherSeller>("sellers", work.revision + refreshKey, search, true);
  const suspended = list.items.filter((s) => s.suspended);
  const active = list.items.filter((s) => !s.suspended);
  const row = (s: VoucherSeller) => (
    <li key={s.userId} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-3 text-sm">
      <div className="min-w-0">
        <span className="break-all font-medium text-slate-900">{s.email}</span>
        <small className="block text-slate-500 tabular-nums">
          {t(
            `${s.activeListings} active listings · ${s.openOrders} open orders`,
            `挂售中 ${s.activeListings} · 进行中订单 ${s.openOrders}`,
          )}
        </small>
        {s.suspended && s.reason && <small className="block break-words text-amber-700">{s.reason}</small>}
      </div>
      <button
        type="button"
        className={action}
        disabled={work.busy}
        onClick={() => {
          setSelected(s);
          setReason("");
        }}
      >
        {s.suspended ? t("Restore selling", "恢复出售") : t("Suspend selling", "暂停出售")}
      </button>
    </li>
  );
  return (
    <section className="grid min-w-0 gap-4" aria-labelledby="voucher-sellers-title">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h3 id="voucher-sellers-title" className={HEADING}>
          {t("Voucher sellers", "卡密卖家")}
        </h3>
        <div className="min-w-0 flex-1" />
        <label className="flex h-9 w-44 shrink-0 grow items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 text-sm shadow-sm hover:border-slate-300 focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary sm:grow-0">
          <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden />
          <input
            className="min-w-0 flex-1 bg-transparent text-xs outline-none"
            value={query}
            maxLength={100}
            aria-label={t("Search sellers by email", "按邮箱搜索卖家")}
            placeholder={t("Email", "邮箱")}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="text-slate-400 hover:text-slate-700"
              aria-label={t("Clear search", "清除搜索")}
              onClick={() => setQuery("")}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </label>
      </div>
      <p className="text-sm text-muted-foreground">
        {t(
          "Suspending stops new listings and sales. Open orders still finish or go to dispute review.",
          "暂停后卖家无法新建挂售或成交新单，进行中的订单仍可完成或进入争议复核。",
        )}
      </p>
      <Feedback work={work} />
      {selected && (
        <form
          className={panel}
          onSubmit={(e) => {
            e.preventDefault();
            const text = reason.trim();
            if (!text || work.busy) return;
            void work.run(
              {
                action: "suspend",
                userId: selected.userId,
                version: selected.version,
                suspended: !selected.suspended,
                reason: text,
              },
              () => {
                setSelected(null);
                setReason("");
              },
            );
          }}
        >
          <p className="break-all text-sm font-medium">
            {selected.suspended ? t("Restore selling for", "恢复出售：") : t("Suspend selling for", "暂停出售：")}{" "}
            {selected.email}
          </p>
          <label className="grid gap-1 text-sm">
            {t("Reason (recorded in the audit log)", "原因（写入审计记录）")}
            <textarea
              required
              rows={3}
              maxLength={500}
              className={field}
              value={reason}
              disabled={work.busy}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <button className={primary} disabled={work.busy || !reason.trim()}>
              {selected.suspended ? t("Confirm restore", "确认恢复") : t("Confirm suspension", "确认暂停")}
            </button>
            <button type="button" className={action} disabled={work.busy} onClick={() => setSelected(null)}>
              {t("Cancel", "取消")}
            </button>
          </div>
        </form>
      )}
      {!!suspended.length && (
        <section className="grid gap-2" aria-labelledby="voucher-sellers-suspended">
          <h4 id="voucher-sellers-suspended" className={HEADING.replace("text-slate-500", "text-amber-700")}>
            {t("Suspended", "已暂停")}
            <span className="ml-1.5 tabular-nums text-amber-600">{suspended.length}</span>
          </h4>
          <ul className="divide-y divide-border">{suspended.map(row)}</ul>
        </section>
      )}
      {!!active.length && (
        <section
          className={suspended.length ? "grid gap-2 border-t border-slate-200 pt-5" : "grid gap-2"}
          aria-labelledby="voucher-sellers-active"
        >
          <h4 id="voucher-sellers-active" className={HEADING}>
            {t("Selling", "可出售")}
            <span className="ml-1.5 tabular-nums text-slate-400">{active.length}</span>
          </h4>
          <ul className="divide-y divide-border">{active.map(row)}</ul>
        </section>
      )}
      {!list.items.length && !list.loading && !list.error && (
        <p className={EMPTY}>
          {search ? t("No matching sellers.", "没有符合条件的卖家。") : t("No voucher sellers yet.", "暂无卡密卖家。")}
        </p>
      )}
      <PageEnd list={list} />
    </section>
  );
}
