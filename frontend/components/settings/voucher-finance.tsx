"use client";

import * as React from "react";
import Link from "next/link";
import { Button } from "@heroui/react";
import { useAuth } from "@/components/auth/auth-provider";
import {
  ExpandableRecordTable,
  RecordDetailList,
  type RecordTableColumn,
} from "@/components/common/expandable-record-table";
import { UnderlineTabs } from "@/components/common/underline-tabs";
import {
  actionButton,
  emptyState,
  errorLine,
  field,
  panel,
  Feedback,
  PageEnd,
  ShortId,
  useStatus,
  useVoucherActions,
  useVoucherList,
  useVoucherPulse,
  useVText,
  type Actions,
} from "@/components/dashboard/voucher-market/voucher-controls";
import { VoucherOrders } from "@/components/dashboard/voucher-market/voucher-orders";
import { financeDeskHref } from "@/lib/finance-navigation";
import { parseNonNegativeUsdMinor } from "@/lib/market-wallet-money";
import {
  money,
  multiplierText,
  parseMultiplierBps,
  rateText,
  voucherRead,
  type VoucherAccess,
  type VoucherPolicy,
  type VoucherPricing,
  type Card,
  type Overview,
} from "@/lib/market-vouchers";
import { VoucherDisputeHandlers } from "./voucher-roles";

export function VoucherFinanceSettings({ active }: { active: boolean }) {
  const { session } = useAuth();
  if (!session?.authenticated || !session.user?.id || !active) return null;
  return (
    <VoucherSettings
      key={session.user.id}
      actor={session.user.id}
      owner={session.canManageFinance === true}
    />
  );
}

function VoucherSettings({ actor, owner }: { actor: string; owner: boolean }) {
  const t = useVText(),
    work = useVoucherActions(actor, true);
  const [current, setCurrent] = React.useState<VoucherPolicy | null>(null);
  const [draft, setDraft] = React.useState<VoucherPolicy | null>(null);
  const [limit, setLimit] = React.useState(""),
    [minutes, setMinutes] = React.useState(""),
    [low, setLow] = React.useState(""),
    [high, setHigh] = React.useState("");
  const [pricing, setPricing] = React.useState<VoucherPricing | null>(null);
  const [error, setError] = React.useState("");
  React.useEffect(() => {
    let live = true;
    voucherRead<VoucherAccess>("policy")
      .then(({ policy, pricing }) => {
        if (!live) return;
        setCurrent(policy);
        setDraft(policy);
        setLimit(String(policy.outstandingMinor / 100));
        setMinutes(String(policy.paymentMinutes));
        setLow((policy.minMultiplierBps / 10_000).toFixed(2));
        setHigh((policy.maxMultiplierBps / 10_000).toFixed(2));
        setPricing(pricing);
        setError("");
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [work.revision]);
  const minor = parseNonNegativeUsdMinor(limit),
    windowMinutes = Number(minutes),
    lowBps = parseMultiplierBps(low),
    highBps = parseMultiplierBps(high);
  const rangeValid = lowBps !== null && highBps !== null && lowBps <= highBps;
  const valid =
    !!draft &&
    minor !== null &&
    minor >= 100 &&
    minor <= 100000000 &&
    Number.isInteger(windowMinutes) &&
    windowMinutes >= 5 &&
    windowMinutes <= 60 &&
    rangeValid;
  const changed =
    !!current &&
    !!draft &&
    (minor !== current.outstandingMinor ||
      windowMinutes !== current.paymentMinutes ||
      lowBps !== current.minMultiplierBps ||
      highBps !== current.maxMultiplierBps);
  return (
    <div className="grid min-w-0 gap-5">
      <section className={panel}>
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-semibold">{t("Voucher market settings", "卡密市场设置")}</h3>
          <Button size="sm" variant="outline" className={actionButton} isDisabled={work.busy} onPress={work.refresh}>
            {t("Reload saved settings", "重新载入已保存设置")}
          </Button>
        </header>
        <Feedback work={work} />
        {error && <p role="alert" className={errorLine + " break-words"}>{error}</p>}
        {!draft && !error && <p role="status">{t("Loading…", "加载中…")}</p>}
        {draft && (
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              // Send exactly the policy fields; the server rejects unknown keys.
              if (owner && valid && changed && minor !== null && lowBps !== null && highBps !== null)
                void work.run({
                  action: "policy",
                  version: draft.version,
                  outstandingMinor: minor,
                  paymentMinutes: windowMinutes,
                  minMultiplierBps: lowBps,
                  maxMultiplierBps: highBps,
                });
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <label>
                {t("Unredeemed face value per issuer (USD)", "每人未兑发卡面额上限（USD）")}
                <input
                  className={field}
                  inputMode="decimal"
                  required
                  value={limit}
                  disabled={!owner || work.busy}
                  onChange={(e) => setLimit(e.target.value)}
                />
              </label>
              <label>
                {t("Payment window (5–60 minutes)", "付款时限（5–60 分钟）")}
                <input
                  type="number"
                  required
                  min={5}
                  max={60}
                  className={field}
                  value={minutes}
                  disabled={!owner || work.busy}
                  onChange={(e) => setMinutes(e.target.value)}
                />
              </label>
            </div>
            <fieldset className="grid gap-2">
              <legend className="text-sm font-medium">{t("Seller price multiplier", "卖家售价倍率范围")}</legend>
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-2 text-sm">
                  <span className="sr-only">{t("Lowest multiplier", "最低倍率")}</span>
                  <input
                    className={field + " w-24 tabular-nums"}
                    inputMode="decimal"
                    required
                    value={low}
                    aria-invalid={!rangeValid}
                    disabled={!owner || work.busy}
                    onChange={(e) => setLow(e.target.value)}
                  />
                </label>
                <span aria-hidden className="text-sm text-muted-foreground">
                  ×&nbsp;–
                </span>
                <label className="flex items-center gap-2 text-sm">
                  <span className="sr-only">{t("Highest multiplier", "最高倍率")}</span>
                  <input
                    className={field + " w-24 tabular-nums"}
                    inputMode="decimal"
                    required
                    value={high}
                    aria-invalid={!rangeValid}
                    disabled={!owner || work.busy}
                    onChange={(e) => setHigh(e.target.value)}
                  />
                </label>
                <span aria-hidden className="text-sm text-muted-foreground">
                  ×
                </span>
              </div>
              <p className={"text-xs " + (rangeValid ? "text-muted-foreground" : "text-destructive")}>
                {rangeValid
                  ? t(
                      `A card sells at its face value, at the live USD/CNY rate for CNY, times the seller's multiplier (1.00× is face value). Sellers choose ${multiplierText(lowBps!)}–${multiplierText(highBps!)}; listings outside a narrowed range sell at the nearest bound.`,
                      `卡密售价 = 面额（人民币按实时汇率折算）× 卖家倍率，1.00× 即原价。卖家可设 ${multiplierText(lowBps!)}–${multiplierText(highBps!)}；收窄范围后，超出的挂售按最近的边界出售。`,
                    )
                  : t(
                      "Enter two multipliers from 0.01 to 10.00, the lowest first.",
                      "请填写 0.01–10.00 之间的两个倍率，最低在前。",
                    )}
              </p>
              {pricing ? (
                <p className={"text-xs " + (pricing.usdCnyRateMicros === null ? "text-amber-700" : "text-muted-foreground")}>
                  {pricing.usdCnyRateMicros === null
                    ? t(
                        "The USD/CNY rate is stale: CNY listings are paused until it updates.",
                        "美元/人民币汇率已过期：人民币挂售暂停出售，汇率更新后自动恢复。",
                      )
                    : t(
                        `Live USD/CNY rate: ${rateText(pricing.usdCnyRateMicros)}`,
                        `当前美元/人民币汇率：${rateText(pricing.usdCnyRateMicros)}`,
                      )}
                </p>
              ) : null}
            </fieldset>
            {owner ? (
              <Button
                type="submit"
                size="sm"
                variant="primary"
                className={actionButton + " justify-self-start"}
                isDisabled={!valid || !changed || work.busy}
              >
                {t("Save settings", "保存设置")}
              </Button>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t("Only the Router owner can change these settings.", "只有 Router Owner 可以修改这些设置。")}
              </p>
            )}
          </form>
        )}
        <Link className="justify-self-start text-sm underline" href={financeDeskHref("vouchers")}>
          {t("Open voucher operations", "打开卡密财务工作台")}
        </Link>
      </section>
      {owner && <VoucherDisputeHandlers work={work} />}
    </div>
  );
}

export function VoucherOperations({
  actor,
  owner,
  initialId,
  onSelect,
  refreshKey,
}: {
  actor: string;
  owner: boolean;
  initialId: string;
  onSelect: (id: string) => void;
  refreshKey: number;
}) {
  const t = useVText(),
    work = useVoucherActions(actor, true);
  const [view, setView] = React.useState<"cases" | "all" | "inventory">("cases");
  const revision = work.revision + refreshKey;
  // Orders and cases change under the desk (buyers pay, sellers deliver).
  useVoucherPulse(work);
  return (
    <div className="grid min-w-0 gap-4">
      <Feedback work={work} />
      {owner && (
        <UnderlineTabs
          value={view}
          ariaLabel={t("Voucher operations", "卡密财务工作台")}
          disabled={work.busy}
          onChange={(v) => {
            onSelect("");
            setView(v);
          }}
          items={[
            { id: "cases", label: t("Needs review", "待复核") },
            { id: "all", label: t("All orders", "全部订单") },
            { id: "inventory", label: t("Card inventory", "库存与负债") },
          ]}
        />
      )}
      {view === "inventory" && owner ? (
        <OwnerInventory work={work} revision={revision} />
      ) : (
        <VoucherOrders
          key={view}
          work={{ ...work, revision }}
          admin
          casesOnly={view === "cases"}
          initialId={initialId}
          onSelect={onSelect}
        />
      )}
    </div>
  );
}

function OwnerInventory({ work, revision }: { work: Actions; revision: number }) {
  const t = useVText(),
    status = useStatus();
  const [overview, setOverview] = React.useState<Overview | null>(null),
    [error, setError] = React.useState("");
  const [query, setQuery] = React.useState(""),
    [search, setSearch] = React.useState("");
  const [selected, setSelected] = React.useState<Card | null>(null),
    [reason, setReason] = React.useState("");
  const list = useVoucherList<Card>("cards", revision, search, true);
  const select = (id: string | null) => {
    setSelected(list.items.find((card) => card.id === id) ?? null);
    setReason("");
  };
  const columns: RecordTableColumn<Card>[] = [
    {
      id: "card",
      header: t("Card number", "卡号"),
      cell: (card) => (
        <span title={card.id} className="block truncate font-mono text-xs">
          {card.id.slice(-8)}
        </span>
      ),
    },
    {
      id: "face",
      header: t("Face value", "面额"),
      className: "w-20 text-right sm:w-28",
      cell: (card) => <span className="tabular-nums">{money(card.faceMinor)}</span>,
    },
    {
      id: "state",
      header: t("Status", "状态"),
      className: "w-24 sm:w-36",
      cell: (card) => (
        <span className="block break-words text-xs sm:text-sm">
          {status(card.state)}
          {card.frozen && <span className="block text-amber-700">{t("Frozen", "已冻结")}</span>}
        </span>
      ),
    },
  ];
  React.useEffect(() => {
    let live = true;
    voucherRead<Overview>("overview", {}, true)
      .then((v) => {
        if (live) {
          setOverview(v);
          setError("");
        }
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [revision]);
  return (
    <>
      {error && <p role="alert" className={errorLine + " break-words"}>{error}</p>}
      {overview && (
        <section className={panel}>
          <h3 className="font-semibold">{t("Funded voucher value", "卡密资金")}</h3>
          <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[
              [t("Issued", "累计发行"), overview.issuedMinor],
              [t("Redeemed", "已兑余额"), overview.redeemedMinor],
              [t("Outstanding", "未兑负债"), overview.outstandingMinor],
              [t("Frozen", "冻结面额"), overview.frozenMinor],
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-sm text-muted-foreground">{label}</dt>
                <dd className="font-semibold tabular-nums">{money(Number(value))}</dd>
              </div>
            ))}
          </dl>
          {!!overview.sales.length && (
            <div className="text-sm">
              <p>{t("Agreed offline prices of delivered orders", "已交卡订单的线下约定总价")}</p>
              {overview.sales.map((s) => (
                <span key={s.currency} className="mr-4">
                  {money(BigInt(s.agreedMinor), s.currency)}
                </span>
              ))}
            </div>
          )}
        </section>
      )}
      <section className={panel}>
        <h3 className="font-semibold">{t("Card inventory", "卡密库存")}</h3>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            select(null);
            setSearch(query.trim());
          }}
        >
          <label className="min-w-0 flex-1">
            {t("Card, batch, export or order ID", "卡号、批次、导出或订单编号")}
            <input value={query} maxLength={100} className={field} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <Button type="submit" size="sm" variant="outline" className={actionButton}>
            {t("Find", "查询")}
          </Button>
        </form>
        <ExpandableRecordTable
          rows={list.items}
          rowKey={(card) => card.id}
          rowLabel={(card) => t(`card ${card.id.slice(-8)}`, `卡号尾号 ${card.id.slice(-8)}`)}
          columns={columns}
          ariaLabel={t("Card inventory", "卡密库存")}
          expandedRow={{ key: selected?.id ?? null, onChange: select }}
          renderDetail={(card) => (
            <div className="grid min-w-0 gap-3">
              <RecordDetailList items={[
                {
                  label: t("Card number", "卡号"),
                  value: <span className="break-all font-mono">{card.id}</span>,
                },
                ...(card.batchId ? [{
                  label: t("Issue batch", "制卡批次"),
                  value: <ShortId id={card.batchId} label={["batch number", "批次号"]} />,
                }] : []),
                ...(card.orderId ? [{
                  label: t("Order", "订单"),
                  value: <ShortId id={card.orderId} label={["order number", "订单号"]} />,
                }] : []),
                ...(card.exportId ? [{
                  label: t("Legacy export batch", "旧导出批次"),
                  value: <ShortId id={card.exportId} label={["export batch number", "导出批次号"]} />,
                }] : []),
              ]} />
              {selected && card.state !== "redeemed" && (
                <form
                  className="grid min-w-0 gap-2 border-t border-border pt-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const text = reason.trim();
                    if (!text || work.busy) return;
                    void work.run(
                      {
                        action: "freeze",
                        cardId: selected.id,
                        version: selected.version,
                        frozen: !selected.frozen,
                        reason: text,
                      },
                      () => setSelected((current) => current?.id === selected.id ? null : current),
                    );
                  }}
                >
                  <label className="grid min-w-0 gap-1 text-sm">
                    {t("Reason for the change", "变更原因")}
                    <textarea
                      required
                      rows={3}
                      maxLength={800}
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
                      {selected.frozen ? t("Confirm unfreeze", "确认解冻") : t("Confirm freeze", "确认冻结")}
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
        {!list.items.length && !list.loading && !list.error && (
          <p className={emptyState}>{t("No matching cards.", "没有符合条件的卡密。")}</p>
        )}
        <PageEnd list={list} />
      </section>
    </>
  );
}
