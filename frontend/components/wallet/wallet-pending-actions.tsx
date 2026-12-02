"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight, ArrowUpRight, Clock3 } from "lucide-react";
import { ConfirmAlertDialog } from "@/components/common/confirm-alert-dialog";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { WALLET_SECONDARY_BUTTON, WalletSectionLabel } from "@/components/market/wallet-primitives";
import { voucherMarketHref } from "@/lib/dashboard-nav";
import { closeMarketWalletTopup, type MarketWalletTopup } from "@/lib/market-wallet-api";
import { formatMinorUsd, formatWalletUnits, walletTopupCheckoutHref } from "@/lib/market-wallet-money";
import { walletErrorText } from "@/lib/wallet-errors";
import { decideTransferReturn, type AwaitingReturn } from "@/lib/wallet-transfer-returns";
import { isOpenTopup } from "./use-wallet-data";

const ROW = "flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0";
const LINK_BUTTON = "inline-flex min-h-11 items-center gap-1 whitespace-nowrap rounded-xl px-3 text-sm font-semibold text-accent transition-colors hover:bg-accent/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/**
 * Only what needs the person now: an unpaid top-up, a top-up being confirmed,
 * a legacy return request, or voucher orders in progress. Renders nothing when there is nothing to do.
 */
export function WalletPendingActions({
  topups,
  awaitingReturns,
  voucherOrders,
  onChanged,
  onTopupChanged,
  auditHref,
}: {
  topups: MarketWalletTopup[];
  awaitingReturns: AwaitingReturn[];
  voucherOrders: number;
  onChanged: () => Promise<void>;
  onTopupChanged: (order: MarketWalletTopup) => void;
  /** Router Owner only: where problem top-ups are handled on this page. */
  auditHref?: string;
}) {
  const { t, locale } = useLocaleText();
  const [closing, setClosing] = React.useState<MarketWalletTopup | null>(null);
  const [busy, setBusy] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [error, setError] = React.useState("");
  const time = (value: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
  const open = topups.filter(isOpenTopup);
  const count = open.length + awaitingReturns.length + (voucherOrders > 0 ? 1 : 0);
  if (!count && !notice && !error) return null;

  const run = async (id: string, work: () => Promise<unknown>, done?: string) => {
    if (busy) return;
    setBusy(id);
    setError("");
    setNotice("");
    try {
      await work();
      if (done) setNotice(done);
      await onChanged().catch(() => {});
    } catch (cause) {
      setError(walletErrorText(cause, t));
    } finally {
      setBusy("");
    }
  };

  return (
    <section aria-labelledby="wallet-pending-title" className="grid min-w-0 gap-4 rounded-2xl border border-accent/20 bg-card p-5 shadow-sm sm:p-6">
      <h2 id="wallet-pending-title" className="sr-only">{t("walletPage.pendingLabel")}</h2>
      <WalletSectionLabel pulse={count > 0}>{t("walletPage.pendingLabel")}</WalletSectionLabel>
      {notice ? <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</p> : null}
      {error ? <p role="alert" className="rounded-lg bg-destructive/5 px-3 py-2 text-sm text-destructive">{error}</p> : null}
      <ul className="divide-y divide-border">
        {open.map((order) => {
          const amount = formatMinorUsd(order.amountMinor);
          const awaiting = order.buyerView ? order.buyerView.state === "awaiting_payment" : order.status === "pending";
          const canPay = order.buyerView?.canPay ?? awaiting;
          const canClose = order.buyerView?.canClose ?? awaiting;
          const until = order.buyerView?.payUntil ?? order.autoCloseAt;
          const reviewing = order.status === "review_required";
          return (
            <li key={order.id} className={ROW}>
              <div className="grid min-w-0 gap-0.5">
                <p className="flex items-center gap-2 text-sm font-semibold tabular-nums">
                  {awaiting ? <span aria-hidden className="size-2 rounded-full bg-accent pulse-dot" /> : <Clock3 className="size-4 text-muted-foreground" aria-hidden />}
                  {t(awaiting ? "walletPage.topupAwaiting" : reviewing ? "walletPage.topupReviewing" : "walletPage.topupConfirming", { amount })}
                </p>
                <p className="text-xs text-muted-foreground">
                  {awaiting && until ? t("walletPage.topupAwaitingUntil", { time: time(until) }) : t(reviewing ? "walletPage.topupReviewingNote" : "walletPage.topupConfirmingNote")}
                </p>
              </div>
              {awaiting ? (
                <div className="flex flex-wrap gap-1">
                  {canPay ? (
                    <a className={LINK_BUTTON} href={walletTopupCheckoutHref(order.id)} target="_blank" rel="noopener noreferrer">
                      {t("walletPage.continuePay")}<ArrowUpRight className="size-4" aria-hidden />
                    </a>
                  ) : null}
                  {canClose ? (
                    <button type="button" className={LINK_BUTTON + " text-muted-foreground"} disabled={!!busy} onClick={() => setClosing(order)}>
                      {t("walletPage.closeTopup")}
                    </button>
                  ) : null}
                </div>
              ) : reviewing && auditHref ? (
                <a className={LINK_BUTTON} href={auditHref}>{t("walletPage.topupAudit")}<ArrowRight className="size-4" aria-hidden /></a>
              ) : null}
            </li>
          );
        })}
        {awaitingReturns.map((request) => (
          <li key={request.id} className={ROW}>
            <div className="grid min-w-0 gap-0.5">
              <p className="break-all text-sm font-semibold tabular-nums">
                {t("walletPage.returnRequest", { email: request.senderEmail, amount: formatWalletUnits(request.amountUnits) })}
              </p>
              <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">{request.reason}</p>
            </div>
            <div className="flex flex-wrap gap-1">
              <button type="button" className={WALLET_SECONDARY_BUTTON} disabled={!!busy}
                onClick={() => void run(request.id, () => decideTransferReturn(request.transferId, request.version, true))}>
                {t("walletPage.returnApprove", { amount: formatWalletUnits(request.amountUnits) })}
              </button>
              <button type="button" className={LINK_BUTTON + " text-muted-foreground"} disabled={!!busy}
                onClick={() => void run(request.id, () => decideTransferReturn(request.transferId, request.version, false))}>
                {t("walletPage.returnDecline")}
              </button>
            </div>
          </li>
        ))}
        {voucherOrders > 0 && <li className={ROW}>
          <p className="text-sm font-semibold">{t("walletPage.voucherActive",{count:voucherOrders})}</p>
          <Link className={LINK_BUTTON} href={voucherMarketHref({ view: "mine" })}>{t("walletPage.view")}<ArrowRight className="size-4" aria-hidden /></Link>
        </li>}
      </ul>
      <ConfirmAlertDialog
        open={!!closing}
        title={t("walletPage.closeTitle")}
        description={t("walletPage.closeBody")}
        confirmLabel={t("walletPage.closeTopup")}
        cancelLabel={t("common.cancel")}
        tone="warning"
        busy={!!closing && busy === closing.id}
        onConfirm={() => {
          const order = closing;
          if (!order) return;
          void run(order.id, async () => {
            onTopupChanged(await closeMarketWalletTopup(order.id));
            setClosing(null);
          }, t("walletPage.closed"));
        }}
        onOpenChange={(next) => { if (!next && !busy) setClosing(null); }}
      />
    </section>
  );
}
