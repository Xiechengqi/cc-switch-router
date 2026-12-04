"use client";
/* Owner-only voucher roles: independent dispute handlers (settings panel) and
 * seller suspensions (运维 → 财务处理 → 卡密卖家). Both write through the signed
 * voucher admin command flow, with the row version as the optimistic lock
 * (0 when the account has no row yet).
 */
import * as React from "react";
import { Button } from "@heroui/react";
import { Search, X } from "lucide-react";
import {
  ExpandableRecordTable,
  RecordDetailList,
  type RecordTableColumn,
} from "@/components/common/expandable-record-table";
import {
  actionButton,
  emptyState,
  field,
  heading,
  panel,
  Feedback,
  PageEnd,
  useVoucherActions,
  useVoucherList,
  useVText,
  type Actions,
} from "@/components/dashboard/voucher-market/voucher-controls";
import type { VoucherHandler, VoucherSeller } from "@/lib/market-vouchers";
import { cn } from "@/lib/utils";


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
        <Button
          type="submit"
          size="sm"
          variant="primary"
          className={actionButton}
          isDisabled={work.busy || !email.trim()}
        >
          {t("Authorize", "授权")}
        </Button>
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
            <Button
              size="sm"
              variant="outline"
              className={actionButton}
              isDisabled={work.busy}
              onPress={() => grant(h.email, !h.enabled)}
            >
              {h.enabled ? t("Revoke", "撤销") : t("Authorize again", "重新授权")}
            </Button>
          </li>
        ))}
      </ul>
      {!list.items.length && !list.loading && !list.error && (
        <p className={emptyState}>{t("No delegated handlers. The Router owner rules on disputes.", "暂无授权处理人，争议由 Router Owner 裁决。")}</p>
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
  const select = (id: string | null) => {
    setSelected(list.items.find((seller) => seller.userId === id) ?? null);
    setReason("");
  };
  const listingsLabel = t("Active listings", "在售挂售");
  const ordersLabel = t("Open orders", "进行中订单");
  const columns: RecordTableColumn<VoucherSeller>[] = [
    {
      id: "seller",
      header: t("Seller email", "卖家邮箱"),
      cell: (seller) => (
        <span title={seller.email} className="block truncate font-medium">
          {seller.email}
        </span>
      ),
    },
    {
      id: "listings",
      header: listingsLabel,
      minWidth: "sm",
      className: "w-28 text-right",
      cell: (seller) => <span className="tabular-nums">{seller.activeListings}</span>,
    },
    {
      id: "orders",
      header: ordersLabel,
      className: "w-20 text-right sm:w-28",
      cell: (seller) => <span className="tabular-nums">{seller.openOrders}</span>,
    },
  ];
  const table = (rows: VoucherSeller[], label: string) => (
    <ExpandableRecordTable
      rows={rows}
      rowKey={(seller) => seller.userId}
      rowLabel={(seller) => seller.email}
      columns={columns}
      ariaLabel={label}
      expandedRow={{ key: selected?.userId ?? null, onChange: select }}
      renderDetail={(seller) => (
        <div className="grid min-w-0 gap-3">
          <RecordDetailList items={[
            {
              label: t("Seller email", "卖家邮箱"),
              value: <span className="break-all">{seller.email}</span>,
            },
            { label: listingsLabel, value: seller.activeListings },
            { label: ordersLabel, value: seller.openOrders },
            ...(seller.suspended && seller.reason ? [{
              label: t("Suspension reason", "暂停原因"),
              value: <span className="whitespace-pre-wrap">{seller.reason}</span>,
            }] : []),
          ]} />
          {selected && (
            <form
              className="grid min-w-0 gap-2 border-t border-border pt-3"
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
                  () => setSelected((current) => current?.userId === selected.userId ? null : current),
                );
              }}
            >
              <label className="grid min-w-0 gap-1 text-sm">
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
                <Button
                  type="submit"
                  size="sm"
                  variant="primary"
                  className={actionButton}
                  isDisabled={work.busy || !reason.trim()}
                >
                  {selected.suspended ? t("Confirm restore", "确认恢复出售") : t("Confirm suspension", "确认暂停出售")}
                </Button>
                <Button size="sm" variant="outline" className={actionButton} isDisabled={work.busy} onPress={() => select(null)}>
                  {t("Cancel", "取消")}
                </Button>
              </div>
            </form>
          )}
        </div>
      )}
    />
  );
  return (
    <section className="grid min-w-0 gap-4" aria-labelledby="voucher-sellers-title">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h3 id="voucher-sellers-title" className={heading}>
          {t("Voucher sellers", "卡密卖家")}
        </h3>
        <div className="min-w-0 flex-1" />
        <label className="flex h-9 w-44 shrink-0 grow items-center gap-1.5 rounded-md border border-input bg-white px-2.5 text-sm shadow-sm hover:border-slate-400 focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary sm:grow-0">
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
              className="rounded text-slate-400 hover:text-slate-700 active:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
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
      {!!suspended.length && (
        <section className="grid gap-2" aria-labelledby="voucher-sellers-suspended">
          <h4 id="voucher-sellers-suspended" className={cn(heading, "text-amber-700")}>
            {t("Suspended", "已暂停")}
            <span className="ml-1.5 tabular-nums text-amber-600">{suspended.length}</span>
          </h4>
          {table(suspended, t("Suspended voucher sellers", "已暂停的卡密卖家"))}
        </section>
      )}
      {!!active.length && (
        <section
          className={suspended.length ? "grid gap-2 border-t border-slate-200 pt-5" : "grid gap-2"}
          aria-labelledby="voucher-sellers-active"
        >
          <h4 id="voucher-sellers-active" className={heading}>
            {t("Selling", "可出售")}
            <span className="ml-1.5 tabular-nums text-slate-400">{active.length}</span>
          </h4>
          {table(active, t("Active voucher sellers", "可出售的卡密卖家"))}
        </section>
      )}
      {!list.items.length && !list.loading && !list.error && (
        <p className={emptyState}>
          {search ? t("No matching sellers.", "没有符合条件的卖家。") : t("No voucher sellers yet.", "暂无卡密卖家。")}
        </p>
      )}
      <PageEnd list={list} />
    </section>
  );
}
