"use client";

/* Hallmark · component: wallet checkout (cashier redirect + in-site direct payment)
 * genre: modern-minimal · theme: existing Router system
 * states: checking · unavailable (the in-site direct page lives in components/market/direct-topup-cashier)
 */

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { BinancePayCashier, BinancePayCashierTitle } from "@/components/market/binance-pay-cashier";
import { DirectTopupCheckoutPage } from "@/components/market/direct-topup-cashier";
import { isBinancePayTopup } from "@/lib/binance-pay-api";
import {
  getMarketWalletTopup,
  getMarketWalletTopupGatewayStatus,
  type MarketTopupGatewayStatus,
  type MarketWalletTopup,
} from "@/lib/market-wallet-api";
import { verifiedPayableCheckoutUrl } from "@/lib/market-wallet-money";

function walletHref(topupId: string | null) {
  return topupId ? `/account/wallet/?topup=${encodeURIComponent(topupId)}` : "/account/wallet/";
}

function CheckoutRedirect() {
  const { t } = useLocaleText();
  const topupId = useSearchParams().get("topup");
  const [unavailable, setUnavailable] = React.useState(false);
  const [reason, setReason] = React.useState<MarketTopupGatewayStatus["payabilityReason"]>(undefined);
  const [directOrder, setDirectOrder] = React.useState<MarketWalletTopup | null>(null);
  const [binanceOrder, setBinanceOrder] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    setUnavailable(false);
    setReason(undefined);
    setDirectOrder(null);
    setBinanceOrder(false);
    if (!topupId) {
      setUnavailable(true);
      return;
    }
    const redirect = async () => {
      try {
        const order = await getMarketWalletTopup(topupId);
        if (!active) return;
        if (isBinancePayTopup(order)) {
          // Binance Pay has no gateway page: the cashier owns every state.
          setBinanceOrder(true);
          return;
        }
        if (order.orderMode === "direct") {
          // In-site payment: the direct page owns polling and every state.
          setDirectOrder(order);
          return;
        }
        if (order.buyerAbandonedAt || order.status !== "pending") {
          setReason(order.buyerAbandonedAt ? "buyer_stopped" : "order_changed");
          setUnavailable(true);
          return;
        }
        const gateway = await getMarketWalletTopupGatewayStatus(topupId);
        if (!active) return;
        const serverNow = Date.parse(gateway.serverNow);
        const checkoutUrl = verifiedPayableCheckoutUrl(
          order.status,
          order.checkoutUrl,
          gateway,
          !!order.buyerAbandonedAt,
          Number.isFinite(serverNow) ? serverNow : Date.now(),
        );
        if (!checkoutUrl) {
          setReason(gateway.payabilityReason === "payable"
            ? "checkout_unavailable"
            : gateway.payabilityReason ?? "gateway_unknown");
          setUnavailable(true);
          return;
        }
        window.location.replace(checkoutUrl);
      } catch {
        if (active) {
          setReason("gateway_unknown");
          setUnavailable(true);
        }
      }
    };
    void redirect();
    return () => { active = false; };
  }, [topupId]);

  if (directOrder && topupId) return <DirectTopupCheckoutPage topupId={topupId} initialOrder={directOrder} backHref={walletHref(topupId)} />;
  if (binanceOrder && topupId) return <BinanceCheckout topupId={topupId} />;

  return <main className="mx-auto grid min-h-screen w-full max-w-lg content-center gap-4 px-5 py-12 text-center">
    <h1 className="text-xl font-semibold">{t("marketWallet.checkoutRedirectTitle")}</h1>
    <p role="status" className="text-sm text-muted-foreground">
      {t(unavailable ? "marketWallet.checkoutRedirectUnavailable" : "marketWallet.checkoutRedirectChecking")}
    </p>
    {unavailable && reason ? (
      <p className="text-sm text-amber-700">{t(`marketWallet.payability.${reason}` as Parameters<typeof t>[0])}</p>
    ) : null}
    <Link
      className="inline-flex min-h-11 items-center justify-center font-medium text-primary underline underline-offset-2"
      href={walletHref(topupId)}
    >
      {t("marketWallet.checkoutRedirectReturn")}
    </Link>
  </main>;
}

/** Stand-alone Binance Pay cashier, opened from pending-order links in a new tab. */
function BinanceCheckout({ topupId }: { topupId: string }) {
  const { t } = useLocaleText();
  return (
    <main className="relative mx-auto grid min-h-screen w-full max-w-2xl content-start gap-6 overflow-hidden px-4 py-8 sm:px-6 sm:py-14" aria-labelledby="binance-checkout-title">
      {/* Ambient glow: Binance yellow as decoration only. */}
      <div aria-hidden="true" className="pointer-events-none absolute -right-40 -top-40 size-[26rem] rounded-full bg-[#F0B90B]/[0.08] blur-[120px]" />
      <Link href={walletHref(topupId)} className="relative inline-flex min-h-11 items-center gap-1.5 justify-self-start text-sm font-medium text-slate-600 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        <ArrowLeft className="size-4" aria-hidden="true" />{t("marketWallet.checkoutRedirectReturn")}
      </Link>
      <section className="relative grid min-w-0 gap-5 rounded-2xl border border-border bg-white p-4 shadow-[0_10px_15px_rgba(0,0,0,0.08)] sm:p-8">
        <BinancePayCashierTitle as="h1" id="binance-checkout-title" />
        <BinancePayCashier orderId={topupId} doneHref={walletHref(topupId)} />
      </section>
    </main>
  );
}

export default function WalletCheckoutPage() {
  return <React.Suspense fallback={null}><CheckoutRedirect /></React.Suspense>;
}
