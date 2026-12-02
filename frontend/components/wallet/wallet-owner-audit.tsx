"use client";

/* Router Owner only: top-ups that need a person, handled on the balance page.
 * One dialog per order. Opening it asks the server for a dry run, which
 * re-reads DujiaoPay, so the Owner sees the gateway's own transfer hash (with
 * an explorer link) and the credit/fee split before deciding:
 *   - the gateway reports it paid  → 确认到账并入账 (all server checks still run)
 *   - otherwise                    → 关闭订单 (gateway cancel)
 * The full finance desk stays one link away for anything else. */

import * as React from "react";
import Link from "next/link";
import { Button, Modal } from "@heroui/react";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { OWNER_DIALOG_CLASS } from "@/components/settings/market-finance-shared";
import { financeDeskHref } from "@/lib/finance-navigation";
import { chainTransactionUrl } from "@/lib/market-explorer";
import {
  cancelMarketFinanceTopup,
  getMarketFinanceTopups,
  manualCreditMarketFinanceTopup,
  type MarketFinanceTopup,
  type MarketTopupManualCreditResult,
} from "@/lib/market-wallet-api";
import { formatMinorUsd } from "@/lib/market-wallet-money";
import { walletErrorText } from "@/lib/wallet-errors";

const HEADING = "shrink-0 whitespace-nowrap text-xs font-semibold uppercase tracking-wide text-slate-500";
const ROW_ACTION =
  "inline-flex h-9 shrink-0 items-center rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-900 shadow-sm transition-colors hover:border-slate-400 hover:bg-slate-50 active:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";

export const WALLET_AUDIT_ID = "wallet-audit";

export function WalletOwnerAudit({ onChanged }: { onChanged: () => Promise<void> }) {
  const { locale, t: translate } = useLocaleText();
  const t = (en: string, zh: string) => (locale === "zh-CN" ? zh : en);
  const [items, setItems] = React.useState<MarketFinanceTopup[] | null>(null);
  const [error, setError] = React.useState("");
  const [open, setOpen] = React.useState<MarketFinanceTopup | null>(null);
  const [notice, setNotice] = React.useState("");

  const load = React.useCallback(async () => {
    setError("");
    try {
      // The admin list already holds only orders needing a person; take every page.
      const all: MarketFinanceTopup[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 10; page++) {
        const result = await getMarketFinanceTopups(cursor);
        all.push(...result.items);
        if (!result.nextCursor) break;
        cursor = result.nextCursor;
      }
      setItems(all.reverse());
    } catch (cause) {
      setError(walletErrorText(cause, translate));
    }
  }, [translate]);
  React.useEffect(() => { void load(); }, [load]);

  const time = (value: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
  const statusText = (status: string) =>
    ({
      review_required: t("Needs review", "待人工核对"),
      create_unknown: t("Creation unknown", "创建结果未知"),
      pending: t("Unpaid, stale", "未付款（滞留）"),
      created: t("Created, stale", "已创建（滞留）"),
      creating: t("Creating, stale", "创建中（滞留）"),
      verifying: t("Verifying, stale", "确认中（滞留）"),
    })[status] ?? status;

  return (
    <section id={WALLET_AUDIT_ID} aria-labelledby="wallet-audit-title" className="grid min-w-0 scroll-mt-4 gap-2 border-t border-slate-200 pt-5">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h2 id="wallet-audit-title" className={HEADING}>
          {t("Audit", "审计")}
          {items?.length ? <span className="ml-1.5 tabular-nums text-slate-400">{items.length}</span> : null}
        </h2>
        <span className="text-xs text-slate-400">{t("Router Owner only", "仅 Router Owner 可见")}</span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button size="sm" variant="ghost" className="h-9" onPress={() => void load()} aria-label={t("Reload", "刷新")}>
            <RefreshCw className="size-4" aria-hidden />
          </Button>
          <Link className="inline-flex h-9 items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" href={financeDeskHref("cases")}>
            {t("Finance desk", "完整财务台")}<ArrowUpRight className="size-3.5" aria-hidden />
          </Link>
        </div>
      </div>
      {notice ? <p role="status" className="border-l-2 border-emerald-400 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</p> : null}
      {error ? <p role="alert" className="border-l-2 border-rose-400 bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p> : null}
      {items === null && !error ? <p role="status" className="text-sm text-slate-500">{t("Loading…", "加载中…")}</p> : null}
      {items && !items.length ? (
        <div className="rounded-md border border-dashed border-slate-200 px-4 py-10 text-center text-sm text-slate-500">
          {t("No top-ups need you.", "没有需要处理的充值。")}
        </div>
      ) : null}
      {items?.length ? (
        <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white shadow-sm">
          {items.map((order) => (
            <li key={order.id} className="flex min-w-0 flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="grid min-w-0 gap-0.5">
                <p className="text-sm text-slate-700">
                  <strong className="tabular-nums text-slate-900">{formatMinorUsd(order.amountMinor)}</strong>
                  {" · "}
                  <span className={order.status === "review_required" ? "font-medium text-amber-700" : undefined}>{statusText(order.status)}</span>
                </p>
                <p className="break-all text-xs text-slate-500">
                  {order.userEmail ?? order.userId} · {time(order.createdAt)}
                </p>
              </div>
              <button type="button" className={ROW_ACTION} onClick={() => { setNotice(""); setOpen(order); }}>
                {t("Handle", "处理")}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {open ? (
        <AuditDialog
          order={open}
          t={t}
          onClose={() => setOpen(null)}
          onDone={async (message) => {
            setOpen(null);
            setNotice(message);
            await Promise.all([load(), onChanged().catch(() => {})]);
          }}
        />
      ) : null}
    </section>
  );
}

function AuditDialog({
  order,
  t,
  onClose,
  onDone,
}: {
  order: MarketFinanceTopup;
  t: (en: string, zh: string) => string;
  onClose: () => void;
  onDone: (message: string) => Promise<void>;
}) {
  const { t: translate } = useLocaleText();
  const [preview, setPreview] = React.useState<MarketTopupManualCreditResult | null>(null);
  const [checking, setChecking] = React.useState(true);
  const [previewError, setPreviewError] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");

  React.useEffect(() => {
    let alive = true;
    manualCreditMarketFinanceTopup(order.id, { expectedUpdatedAt: order.updatedAt, dryRun: true })
      .then((result) => { if (alive) setPreview(result); })
      .catch((cause) => { if (alive) setPreviewError(walletErrorText(cause, translate)); })
      .finally(() => { if (alive) setChecking(false); });
    return () => { alive = false; };
  }, [order.id, order.updatedAt, translate]);

  const act = async (work: () => Promise<unknown>, message: string) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await work();
      await onDone(message);
    } catch (cause) {
      setError(walletErrorText(cause, translate));
      setBusy(false);
    }
  };
  const explorer = preview ? chainTransactionUrl(preview.chain, preview.txHash) : null;

  return (
    <Modal.Backdrop isOpen onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <Modal.Container placement="center">
        <Modal.Dialog className={OWNER_DIALOG_CLASS}>
          <Modal.CloseTrigger isDisabled={busy} />
          <Modal.Header>
            <Modal.Heading>{t(`Top-up ${formatMinorUsd(order.amountMinor)}`, `充值 ${formatMinorUsd(order.amountMinor)}`)}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="grid max-h-[65vh] gap-3 overflow-y-auto text-sm">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2.5">
              <dt className="text-slate-500">{t("Buyer", "买家")}</dt>
              <dd className="min-w-0 break-all text-slate-900">{order.userEmail ?? order.userId}</dd>
              <dt className="text-slate-500">{t("Order", "订单")}</dt>
              <dd className="min-w-0 break-all font-mono text-xs text-slate-700">{order.merchantOrderId}</dd>
              {preview ? (
                <>
                  <dt className="text-slate-500">{t("Gateway", "DujiaoPay")}</dt>
                  <dd className="text-slate-900">{t("Reports paid", "报告已付款")}{preview.paidSource ? ` · ${preview.paidSource}` : ""}</dd>
                  <dt className="text-slate-500">{t("Transfer", "转账")}</dt>
                  <dd className="min-w-0 break-all font-mono text-xs text-slate-700">
                    {preview.tokenId} · {preview.txHash}
                    {explorer ? (
                      <a className="ml-1 inline-flex items-center gap-0.5 font-sans text-accent hover:underline" href={explorer} target="_blank" rel="noopener noreferrer">
                        {t("View on explorer", "在区块浏览器核对")}<ArrowUpRight className="size-3" aria-hidden />
                      </a>
                    ) : null}
                  </dd>
                  <dt className="text-slate-500">{t("Credit", "入账")}</dt>
                  <dd className="tabular-nums text-slate-900">
                    {formatMinorUsd(preview.creditMinor)}
                    <span className="text-slate-500"> · {t("fee", "维护费")} {formatMinorUsd(preview.feeMinor)}</span>
                  </dd>
                </>
              ) : null}
            </dl>
            {checking ? <p role="status" className="text-slate-500">{t("Checking DujiaoPay…", "正在向 DujiaoPay 核对…")}</p> : null}
            {preview ? (
              <p className="text-slate-600">
                {t(
                  "Open the explorer and check the transfer reached your receiving address for the right amount. Then credit it.",
                  "请先在区块浏览器核对这笔转账确实到了你的收款地址、金额正确，再确认入账。",
                )}
              </p>
            ) : null}
            {previewError ? (
              <p className="border-l-2 border-amber-400 bg-amber-50 px-3 py-2 text-amber-800">
                {t("Cannot credit: ", "不能入账：")}{previewError}
              </p>
            ) : null}
            {error ? <p role="alert" className="border-l-2 border-rose-400 bg-rose-50 px-3 py-2 text-rose-700">{error}</p> : null}
          </Modal.Body>
          <Modal.Footer className="flex flex-wrap justify-end gap-2">
            {!preview && !checking ? (
              <Button variant="outline" className="min-h-11" isDisabled={busy}
                onPress={() => void act(() => cancelMarketFinanceTopup(order.id), t("Order closed.", "订单已关闭。"))}>
                {t("Not paid, close order", "未收到付款，关闭订单")}
              </Button>
            ) : null}
            {preview ? (
              <Button variant="primary" className="min-h-11" isDisabled={busy}
                onPress={() => void act(
                  () => manualCreditMarketFinanceTopup(order.id, { expectedUpdatedAt: order.updatedAt, txHash: preview.txHash, dryRun: false }),
                  t(`Credited ${formatMinorUsd(preview.creditMinor)}.`, `已入账 ${formatMinorUsd(preview.creditMinor)}。`),
                )}>
                {t("Confirm received and credit", "确认到账并入账")}
              </Button>
            ) : null}
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
