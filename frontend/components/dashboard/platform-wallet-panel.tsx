"use client";

/* Platform balance.
 * Layout: balance and needs attention (only when something does) beside one
 * card with three tabs, top up (official top-up when open, otherwise the
 * voucher market), redeem vouchers (with a link to buy them) and send, all
 * worked in place → one activity list. Every tab stays mounted while hidden,
 * so a draft, a pasted code or a transfer under review survives switching.
 * Security, limits and corrections are fixed rules enforced by the server;
 * nothing here asks people to manage them. */

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Button } from "@heroui/react";
import { ArrowUpRight, CheckCircle2, Clock3, RefreshCw, WalletCards } from "lucide-react";
import { useAuth } from "@/components/auth/auth-provider";
import { AccountSectionHeader } from "@/components/dashboard/account-section";
import { MarketBuyerDisputesList } from "@/components/dashboard/market-buyer-disputes-list";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { UnderlineTabs } from "@/components/common/underline-tabs";
import { WalletTopupForm } from "@/components/market/wallet-topup-form";
import { WalletVoucherRedeem } from "@/components/market/wallet-voucher-redeem";
import { WalletTransferPanel } from "@/components/dashboard/wallet-transfer-panel";
import { WalletBalanceHero } from "@/components/wallet/wallet-balance-hero";
import { WalletLedger, unitsToDollarInput } from "@/components/wallet/wallet-ledger";
import { WalletOwnerAudit, WALLET_AUDIT_ID } from "@/components/wallet/wallet-owner-audit";
import { WalletPendingActions } from "@/components/wallet/wallet-pending-actions";
import { useWalletData } from "@/components/wallet/use-wallet-data";
import { ApiError } from "@/lib/api";
import { WALLET_ACTIONS_ID } from "@/lib/dashboard-nav";
import { subscribeMarketBalanceChanged } from "@/lib/market-balance-events";
import { getMarketWalletTopup, recheckMarketWalletTopup, type MarketWallet, type MarketWalletTopup } from "@/lib/market-wallet-api";
import { safeMarketReturnPath } from "@/lib/market-wallet-money";

export { WalletActionButton } from "@/components/market/wallet-topup-form";

type TransferPrefill = { email: string; amount: string } | null;
type WalletTab = "topup" | "redeem" | "send";
const TABS_ID = "wallet-actions";

/** Brings the action card into view; links, the navbar and the ledger land here. */
const focusActions = () => {
  const card = document.getElementById(WALLET_ACTIONS_ID);
  card?.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  card?.focus({ preventScroll: true });
};

/** `rememberKey` keeps the latest balance for the next visit to paint at once. */
export function PlatformWalletPanel({ initialWallet, rememberKey }: { initialWallet: MarketWallet; rememberKey?: string }) {
  const { session } = useAuth();
  const { t } = useLocaleText();
  const params = useSearchParams();
  const actorId = session?.user?.id || "";
  const isOwner = session?.canManageFinance === true;
  const data = useWalletData(actorId, initialWallet, rememberKey);
  const { wallet } = data;

  const [tab, setTab] = React.useState<WalletTab>(params.get("task") === "transfer" ? "send" : "topup");
  const [prefill, setPrefill] = React.useState<TransferPrefill>(null);
  const [formBusy, setFormBusy] = React.useState(false);
  // A transfer under review: changing its prefill would drop the quote.
  const [transferBusy, setTransferBusy] = React.useState(false);
  const [refreshError, setRefreshError] = React.useState("");

  // Links from notifications and other pages land on the matching card.
  const linkedTask = params.get("task");
  React.useEffect(() => {
    if (linkedTask === "transfer") { setTab("send"); focusActions(); }
    if (linkedTask === "audit" && isOwner) document.getElementById(WALLET_AUDIT_ID)?.scrollIntoView({ block: "start" });
  }, [linkedTask, isOwner]);

  // Returning from checkout: follow that order until it settles.
  const returnedTopupId = params.get("topup");
  const [returnedTopup, setReturnedTopup] = React.useState<MarketWalletTopup | null>(null);
  const [returnPath, setReturnPath] = React.useState<string | null>(null);
  const suggestedAmount = params.get("amount");
  const { reload } = data;
  // Redeeming a voucher (here or in the navbar dialog) credits the balance.
  React.useEffect(() => {
    if (!actorId) return;
    return subscribeMarketBalanceChanged(actorId, () => void reload().catch(() => {}));
  }, [actorId, reload]);
  React.useEffect(() => {
    let saved: string | null = null;
    try {
      if (returnedTopupId) {
        const key = `marketWalletReturnTo:${returnedTopupId}`;
        saved = safeMarketReturnPath(window.sessionStorage.getItem(key)) ?? safeMarketReturnPath(window.localStorage.getItem(key));
      }
    } catch {
      // Storage is optional; the wallet works without it.
    }
    // Once a settled order leaves the address, keep the way back it had.
    setReturnPath((previous) => safeMarketReturnPath(params.get("returnTo")) ?? saved ?? previous);
  }, [params, returnedTopupId]);
  React.useEffect(() => {
    if (!returnedTopupId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The buyer just paid or left checkout: ask for a fresh check once.
    void recheckMarketWalletTopup(returnedTopupId).catch(() => {});
    const poll = async () => {
      try {
        const order = await getMarketWalletTopup(returnedTopupId);
        if (!active) return;
        setReturnedTopup(order);
        data.replaceTopup(order);
        const state = order.buyerView?.state;
        const settled = state ? state === "credited" || state === "closed" : ["credited", "expired", "cancelled"].includes(order.status);
        if (settled) {
          try { window.localStorage.removeItem(`marketWalletReturnTo:${returnedTopupId}`); } catch { /* optional */ }
          if (order.status === "credited") await reload().catch(() => {});
          // Drop the order from the address: a refresh or a later visit to
          // this URL would otherwise report the same old order again.
          const url = new URL(window.location.href);
          url.searchParams.delete("topup");
          url.searchParams.delete("cancelled");
          window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
          return;
        }
      } catch (cause) {
        if (!active) return;
        // A rejected order id is final; transient failures keep following.
        if (cause instanceof ApiError && cause.status < 500 && cause.status !== 429) return;
      }
      if (active) timer = setTimeout(poll, 5_000);
    };
    void poll();
    return () => { active = false; if (timer) clearTimeout(timer); };
  }, [returnedTopupId]);

  const refresh = () => {
    setRefreshError("");
    void reload().catch(() => setRefreshError(t("walletPage.refreshFailed")));
  };
  const credited = returnedTopup?.status === "credited";
  // A closed order needs no banner: nothing more will happen to it, and the
  // ledger lists it.
  const returnedState = returnedTopup
    ? returnedTopup.buyerView?.state ?? (credited ? "credited" : ["expired", "cancelled"].includes(returnedTopup.status) ? "closed" : "confirming")
    : null;
  const showReturned = returnedState !== null && returnedState !== "closed";
  const tabs = [
    { id: "topup" as const, label: t("walletPage.topupLabel") },
    { id: "redeem" as const, label: t("walletPage.tab.redeem") },
    { id: "send" as const, label: t("walletPage.tab.send") },
  ];
  const panel = (id: WalletTab) => ({
    id: `${TABS_ID}-panel-${id}`,
    role: "tabpanel" as const,
    "aria-labelledby": `${TABS_ID}-tab-${id}`,
    hidden: tab !== id,
    className: "grid min-w-0 gap-4",
  });

  return (
    <div className="grid w-full min-w-0 gap-6">
      <AccountSectionHeader
        icon={WalletCards}
        title={t("account.nav.wallet")}
        hint={t("marketWallet.subtitle")}
        actions={(
          <Button variant="outline" size="sm" isDisabled={formBusy} onPress={refresh}>
            <RefreshCw className="size-4" aria-hidden="true" />{t("common.reload")}
          </Button>
        )}
      />

      {showReturned || returnPath ? (
        <div role="status" aria-live="polite" className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm">
          {showReturned ? (
            <span className="flex items-center gap-2">
              {credited ? <CheckCircle2 className="size-4 text-emerald-700" aria-hidden="true" /> : <Clock3 className="size-4 text-muted-foreground" aria-hidden="true" />}
              {t(`walletPage.topupState.${returnedState}`)}
            </span>
          ) : <span />}
          {returnPath ? (
            <Link href={returnPath} className="inline-flex min-h-11 items-center whitespace-nowrap font-medium text-accent underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              {t(credited ? "walletPage.returnedToMarket" : "walletPage.returnWhilePending")}<ArrowUpRight className="ml-1 size-4" aria-hidden="true" />
            </Link>
          ) : null}
        </div>
      ) : null}
      {refreshError || data.error ? <p role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">{refreshError || data.error}</p> : null}

      <div className="grid min-w-0 gap-6 lg:grid-cols-[0.9fr_1.1fr] lg:items-start">
        <div className="grid min-w-0 gap-6">
          <WalletBalanceHero wallet={wallet} />
          <WalletPendingActions
            topups={data.topups}
            awaitingReturns={data.awaitingReturns}
            voucherOrders={wallet.pendingVoucherOrders ?? 0}
            onChanged={reload}
            onTopupChanged={data.replaceTopup}
            auditHref={isOwner ? `#${WALLET_AUDIT_ID}` : undefined}
          />
        </div>

        <section
          id={WALLET_ACTIONS_ID}
          tabIndex={-1}
          aria-label={t("walletPage.actions")}
          className="grid min-w-0 scroll-mt-20 gap-5 rounded-2xl border border-border bg-card p-5 shadow-md outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:p-6"
        >
          <UnderlineTabs idPrefix={TABS_ID} ariaLabel={t("walletPage.actions")} items={tabs} value={tab} onChange={setTab} />
          <div {...panel("topup")}>
            <WalletTopupForm
              wallet={wallet}
              topups={data.topups}
              ready={data.ready}
              active={tab === "topup"}
              returnPath={returnPath}
              suggestedAmount={suggestedAmount}
              onBusyChange={setFormBusy}
              onOrderCreated={data.replaceTopup}
              onReload={reload}
              voucherLink={false}
            />
            <p className="text-xs leading-5 text-muted-foreground">{t("walletPage.topupNote")}</p>
          </div>
          <div {...panel("redeem")}>
            {actorId ? <WalletVoucherRedeem actor={actorId} embedded /> : null}
          </div>
          <div {...panel("send")}>
            {prefill ? (
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2">
                <p className="min-w-0 break-all text-sm text-slate-700">{t("walletTransfer.returnTo", { email: prefill.email })}</p>
                <Button size="sm" variant="ghost" className="h-9 shrink-0" isDisabled={transferBusy} onPress={() => setPrefill(null)}>{t("common.cancel")}</Button>
              </div>
            ) : null}
            <WalletTransferPanel
              key={prefill ? `${prefill.email}:${prefill.amount}` : "new"}
              embedded
              inlineConfirmation
              initialRecipient={prefill?.email}
              initialAmount={prefill?.amount}
              walletVersion={wallet.version}
              onBusyChange={setTransferBusy}
              onTransferred={reload}
            />
          </div>
        </section>
      </div>

      {isOwner ? <WalletOwnerAudit onChanged={reload} /> : null}
      {wallet.canTopup || wallet.hasWalletActivity ? (
        <WalletLedger
          topups={data.topups}
          transactions={data.transactions}
          hasMoreTopups={!!data.topupCursor}
          hasMoreTransactions={!!data.transactionCursor}
          loadMore={data.loadMore}
          onSendBack={(email, amountUnits) => { setPrefill({ email, amount: unitsToDollarInput(amountUnits) }); setTab("send"); focusActions(); }}
        />
      ) : null}
      {wallet.hasWalletActivity ? <MarketBuyerDisputesList /> : null}
    </div>
  );
}
