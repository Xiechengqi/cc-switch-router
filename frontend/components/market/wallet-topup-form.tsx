"use client";

/* Hallmark · component: wallet top-up form · genre: modern-minimal · theme: existing Router system
 * states: default · hover · focus · active · disabled · loading · error · success
 * Shared by the balance page and the navbar balance dialog so payment-tab,
 * idempotency and quote rules exist exactly once.
 */

import * as React from "react";
import Link from "next/link";
import { Button } from "@heroui/react";
import { ArrowRight, CheckCircle2, Coins, CreditCard, Loader2, Ticket, Wallet } from "lucide-react";
import { CompactSelect } from "@/components/common/compact-select";
import { InfoHint } from "@/components/common/info-hint";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { BinancePayCashierDialog, BinancePayCurrencyPicker } from "@/components/market/binance-pay-cashier";
import { DirectTopupCashierDialog, isOpenDirectTopup } from "@/components/market/direct-topup-cashier";
import { WALLET_PRIMARY_BUTTON, WalletBadge } from "@/components/market/wallet-primitives";
import { ApiError } from "@/lib/api";
import {
  BINANCE_PAY_CURRENCIES,
  createBinancePayOrder,
  getBinancePayAvailability,
  getBinancePayOrder,
  isBinancePayTopup,
  type BinancePayAvailability,
  type BinancePayCashier,
  type BinancePayCurrency,
} from "@/lib/binance-pay-api";
import type { MessageKey } from "@/lib/i18n";
import { defaultPaymentTokenId, paymentTokenLabel } from "@/lib/market-payment-tokens";
import {
  createMarketWalletTopup,
  getMarketWalletChannels,
  getMarketWalletTopup,
  type MarketWallet,
  type MarketWalletChannel,
  type MarketWalletTopup,
} from "@/lib/market-wallet-api";
import {
  DEFAULT_TOPUP_MINOR,
  TOPUP_PRESET_MINOR,
  formatMinorUsd,
  parseTopupMinor,
  parseUsdMinor,
  shouldResetTopupIdempotency,
  topupBounds,
  walletTopupCheckoutHref,
} from "@/lib/market-wallet-money";
import { voucherMarketHref } from "@/lib/dashboard-nav";
import { topupMethodOptions, type TopupMethod } from "@/lib/topup-methods";
import { quoteWalletTopup, type TopupQuote } from "@/lib/wallet-policy-api";
import { walletErrorText } from "@/lib/wallet-errors";

const CLOSED_TOPUP_STATUS = new Set(["credited", "expired", "cancelled"]);
/** Slots free up as other buyers pay; recheck at this cadence while visible. */
const BINANCE_AVAILABILITY_REFRESH_MS = 15_000;

function binanceCurrencyOf(order: Pick<MarketWalletTopup, "paymentTokenId">): BinancePayCurrency | null {
  const code = order.paymentTokenId?.replace(/^binance-/, "").toUpperCase();
  return BINANCE_PAY_CURRENCIES.find((currency) => currency === code) ?? null;
}

/**
 * The order whose payment dialog is open (Binance Pay or DujiaoPay in-site).
 * Per tab: a refresh keeps it, other tabs never see it.
 */
const OPEN_CASHIER_KEY = "walletOpenCashier";

/**
 * The buyer's last choices, per browser. Only public values are kept: a
 * top-up method ("crypto"), a token id ("bsc-usdt") and an amount ("25.00").
 */
const TOPUP_KIND_KEY = "walletTopupKind";
const METHOD_KEY = "walletTopupMethod";
const AMOUNT_KEY = "walletTopupAmount";

function remembered(key: string) {
  try { return window.localStorage.getItem(key) ?? ""; } catch { return ""; }
}

function remember(key: string, value: string) {
  try { window.localStorage.setItem(key, value); } catch { /* The default is picked again next time. */ }
}

/** Keeps an amount the buyer chose or typed, once it parses. */
function rememberAmount(value: string) {
  const minor = parseUsdMinor(value);
  if (minor != null && minor > 0) remember(AMOUNT_KEY, (minor / 100).toFixed(2));
}

const TOPUP_KIND_ICON: Record<TopupMethod, { icon: typeof Coins; className: string }> = {
  crypto: { icon: Coins, className: "bg-sky-50 text-sky-700 ring-sky-200" },
  // Binance's own yellow, kept to the icon tile like the cashier does.
  binance_pay: { icon: Wallet, className: "bg-[#F0B90B]/15 text-[#8A6A00] ring-[#F0B90B]/40" },
};

function storeOpenCashierId(orderId: string | null) {
  try {
    if (orderId) window.sessionStorage.setItem(OPEN_CASHIER_KEY, orderId);
    else window.sessionStorage.removeItem(OPEN_CASHIER_KEY);
  } catch {
    // Without storage the cashier just does not come back after a refresh.
  }
}

function takeOpenCashierId() {
  try {
    const orderId = window.sessionStorage.getItem(OPEN_CASHIER_KEY);
    if (orderId) window.sessionStorage.removeItem(OPEN_CASHIER_KEY);
    return orderId;
  } catch {
    return null;
  }
}

/** Still worth showing: unpaid, or late but inside the matching window. */
function reopenableCashier({ order }: BinancePayCashier) {
  return order.status === "pending" && !order.buyerAbandonedAt;
}

function errorText(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}

/** Localized message for a failed top-up creation. */
function topupErrorKey(cause: unknown): MessageKey | null {
  if (!(cause instanceof ApiError)) return null;
  switch (cause.code) {
    case "MARKET_TOPUP_PENDING_LIMIT": return "marketWallet.pendingLimit";
    case "MARKET_TOPUP_ABANDONED_LIMIT": return "marketWallet.abandonedLimit";
    case "MARKET_TOPUP_REVIEW_LIMIT": return "marketWallet.reviewLimit";
    case "MARKET_TOPUP_CHECKOUT_UNAVAILABLE": return "marketWallet.checkoutUnavailable";
    case "MARKET_TOPUP_PAUSED": return "marketWallet.error.topupPaused";
    case "DUJIAOPAY_RATE_LIMITED": return "marketWallet.error.gatewayRateLimited";
    case "DUJIAOPAY_NO_CAPACITY": return "marketWallet.error.gatewayNoCapacity";
    case "DUJIAOPAY_UNAVAILABLE": return "marketWallet.error.gatewayUnavailable";
    case "DUJIAOPAY_REJECTED": return "marketWallet.error.gatewayRejected";
    case "DUJIAOPAY_AUTH_FAILED": return "marketWallet.error.gatewayAuthFailed";
    default: return null;
  }
}

function closePaymentWindow(paymentWindow: Window | null) {
  try { paymentWindow?.close(); } catch { /* The payment tab may have navigated away. */ }
}

export function WalletActionButton({
  label,
  phase = "default",
  disabled = false,
  previewState,
}: {
  label: string;
  phase?: "default" | "loading" | "error" | "success";
  disabled?: boolean;
  previewState?: "hover" | "focus" | "active";
}) {
  return (
    <button
      type="submit"
      disabled={disabled || phase === "loading"}
      data-phase={phase}
      data-preview={previewState}
      className={`${WALLET_PRIMARY_BUTTON} h-12 w-full text-base data-[phase=error]:from-destructive data-[phase=error]:to-destructive data-[preview=hover]:-translate-y-0.5 data-[preview=focus]:outline-2 data-[preview=focus]:outline-offset-2 data-[preview=focus]:outline-ring data-[preview=active]:scale-[0.98]`}
    >
      {phase === "loading" ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        : phase === "success" ? <CheckCircle2 className="size-4" aria-hidden="true" />
          : <CreditCard className="size-4" aria-hidden="true" />}
      {label}
    </button>
  );
}

/**
 * Vouchers are the main way to buy balance: another user is paid directly and
 * the card redeems at once. When official top-up is closed this is the only
 * way in, so it takes the form's place instead of a dead-end notice.
 * `onNavigate` closes a dialog that outlives the route change.
 */
export function VoucherBuyPanel({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useLocaleText();
  return (
    <div className="grid min-w-0 content-start justify-items-start gap-3 rounded-lg border border-slate-300 bg-slate-50 p-4">
      <p className="flex items-center gap-2 text-sm font-semibold text-slate-900">
        <Ticket className="size-4 shrink-0 text-accent" aria-hidden />
        {t("walletVoucher.ctaTitle")}
      </p>
      <p className="text-sm leading-6 text-slate-600">{t("walletVoucher.ctaBody")}</p>
      <Link href={voucherMarketHref({ view: "shop" })} onClick={onNavigate} className={`${WALLET_PRIMARY_BUTTON} w-full focus-visible:outline-offset-[-2px] sm:w-auto`}>
        {t("walletVoucher.cta")}
        <ArrowRight className="size-4 transition-transform duration-200 group-hover:translate-x-1 motion-reduce:transition-none" aria-hidden />
      </Link>
    </div>
  );
}

/** One line under each top-up method: what the buyer pays with. */
function topupMethodHint(method: TopupMethod, methods: readonly { tokenId: string; symbol?: string | null }[], t: ReturnType<typeof useLocaleText>["t"]) {
  if (method === "binance_pay") return t("marketWallet.topupMethodHint.binance_pay");
  const coins = [...new Set(methods.map((m) => (m.symbol || paymentTokenLabel(m.tokenId).symbol).toUpperCase()))];
  return coins.length ? t("marketWallet.topupMethodHint.crypto", { coins: coins.join(" · ") }) : t("marketWallet.topupMethodHint.cryptoAny");
}

export function WalletTopupForm({
  wallet,
  topups,
  ready,
  returnPath = null,
  suggestedAmount = null,
  externalBusy = false,
  active = true,
  idPrefix = "market-wallet-topup",
  onBusyChange,
  onOrderCreated,
  onReload,
  onNavigate,
  voucherLink = true,
}: {
  wallet: MarketWallet;
  /** Newest top-up orders, used to avoid paying twice for an unsettled amount. */
  topups: MarketWalletTopup[];
  /** False until `topups` reflects the server; submitting waits for it. */
  ready: boolean;
  returnPath?: string | null;
  suggestedAmount?: string | null;
  externalBusy?: boolean;
  /** Keep the draft/idempotency key mounted while another wallet tab is shown. */
  active?: boolean;
  idPrefix?: string;
  onBusyChange?: (busy: boolean) => void;
  onOrderCreated: (order: MarketWalletTopup) => void;
  onReload: () => Promise<void>;
  /** Called before a link leaves for the voucher market, e.g. to close a dialog. */
  onNavigate?: () => void;
  /** Off where a voucher redeem block (with its own buy link) sits next to the form. */
  voucherLink?: boolean;
}) {
  const { t } = useLocaleText();
  const [channels, setChannels] = React.useState<MarketWalletChannel[]>([]);
  const [channelId, setChannelId] = React.useState("");
  const [tokenId, setTokenId] = React.useState("");
  const [amount, setAmount] = React.useState("");
  const [amountTouched, setAmountTouched] = React.useState(false);
  const [quote, setQuote] = React.useState<{ fingerprint: string; value: TopupQuote } | null>(null);
  const [quoteError, setQuoteError] = React.useState("");
  const [quoteRefresh, setQuoteRefresh] = React.useState(0);
  const [busy, setBusy] = React.useState(false);
  const [topupError, setTopupError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [checkoutFallback, setCheckoutFallback] = React.useState<{ orderId: string; url: string } | null>(null);
  const [binanceCurrency, setBinanceCurrency] = React.useState<BinancePayCurrency | "">("");
  const [availability, setAvailability] = React.useState<{ key: string; value: BinancePayAvailability } | null>(null);
  const [availabilityError, setAvailabilityError] = React.useState("");
  const [availabilityRefresh, setAvailabilityRefresh] = React.useState(0);
  const [cashier, setCashier] = React.useState<BinancePayCashier | null>(null);
  const [directOrder, setDirectOrder] = React.useState<MarketWalletTopup | null>(null);
  const [openingCashier, setOpeningCashier] = React.useState(false);
  const [nowMs, setNowMs] = React.useState(() => Date.now());
  const idempotencyRef = React.useRef<{ fingerprint: string; key: string; quoteId: string; orderId?: string } | null>(null);
  const busyRef = React.useRef(false);
  const channelReloadVersionRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  const paymentWindowRef = React.useRef<Window | null>(null);
  /** The order shown in the cashier dialog, mirrored to this tab's sessionStorage. */
  const openCashierIdRef = React.useRef<string | null>(null);
  const onBusyChangeRef = React.useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  const amountId = `${idPrefix}-amount`;
  const amountHelpId = `${idPrefix}-amount-help`;
  const disabled = busy || externalBusy;
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      channelReloadVersionRef.current++;
      closePaymentWindow(paymentWindowRef.current);
      onBusyChangeRef.current?.(false);
    };
  }, []);

  const methodOptions = React.useMemo(() => topupMethodOptions(channels), [channels]);
  const selectedChannel = methodOptions.find((option) => option.channel.id === channelId)?.channel ?? null;
  const directChannel = selectedChannel?.orderMode === "direct";
  const channelMethods = React.useMemo(() => directChannel ? selectedChannel?.methods ?? [] : [], [directChannel, selectedChannel]);
  const bounds = topupBounds(selectedChannel);
  const parsedAmount = bounds ? parseTopupMinor(amount, bounds) : null;
  const amountError = !!bounds && amountTouched && amount && parsedAmount == null;
  const methodReady = !directChannel || channelMethods.some((method) => method.tokenId === tokenId);
  // Binance Pay: whole amounts only, and a coin whose exact-amount slot is free.
  const binanceChannel = selectedChannel?.methodCategory === "binance_pay";
  const binanceWholeError = binanceChannel && parsedAmount != null && parsedAmount % 100 !== 0;
  const availabilityKey = binanceChannel && parsedAmount != null && !binanceWholeError ? `${channelId}:${parsedAmount}` : "";
  const currentAvailability = availability?.key === availabilityKey ? availability.value : null;
  const availableCurrencies = currentAvailability?.currencies.filter((item) => item.available).map((item) => item.currency) ?? [];
  const availableCurrencyKey = currentAvailability ? availableCurrencies.join(",") : null;
  const binanceReady = !binanceChannel || (!!binanceCurrency && availableCurrencies.includes(binanceCurrency));
  const payReady = methodReady && binanceReady;
  // Shown on every channel: after a refresh the form starts on the first
  // channel, and the unpaid order must still be one tap away.
  const pendingBinance = topups.find((order) => isBinancePayTopup(order) && order.status === "pending"
    && !order.buyerAbandonedAt && order.buyerView?.canPay !== false) ?? null;
  const pendingDirect = pendingBinance ? null : topups.find((order) => isOpenDirectTopup(order)
    && order.status === "pending" && order.buyerView?.canPay !== false) ?? null;
  const quoteFingerprint = `${channelId}:${parsedAmount}:${directChannel ? tokenId : ""}:${selectedChannel?.policyVersion}:${selectedChannel?.maintenanceFeeBps}:${selectedChannel?.channelRevision}:${selectedChannel?.channelSettingsVersion}:${bounds?.min}:${bounds?.max}`;
  const activeQuote = quote?.fingerprint === quoteFingerprint && Date.parse(quote.value.expiresAt) > nowMs ? quote.value : null;
  const quoteExpired = quote?.fingerprint === quoteFingerprint && Date.parse(quote.value.expiresAt) <= nowMs;

  // A refresh drops the open cashier. Reopen it once in this tab while the
  // order can still be paid or matched; the id is taken out of storage first,
  // so a second form on the same page does not open it too.
  React.useEffect(() => {
    if (!active || !wallet.canTopup) return;
    const orderId = takeOpenCashierId();
    if (!orderId) return;
    void (async () => {
      const order = await getMarketWalletTopup(orderId);
      if (isBinancePayTopup(order)) {
        const value = await getBinancePayOrder(orderId);
        if (mountedRef.current && reopenableCashier(value)) showCashier(value);
      } else if (mountedRef.current && isOpenDirectTopup(order)) {
        showDirectCashier(order);
      }
    })().catch(() => {
      // The wallet's pending list and the banner still lead back to the order.
    });
    // showCashier / showDirectCashier only touch state setters and a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, wallet.canTopup]);
  // Within the app (not on a refresh) a closed host takes its cashier along;
  // it should not pop up again on the next page.
  React.useEffect(() => () => {
    if (openCashierIdRef.current) storeOpenCashierId(null);
  }, []);

  React.useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [active]);

  React.useEffect(() => {
    if (suggestedAmount && parseUsdMinor(suggestedAmount) != null) {
      setAmount((current) => current || suggestedAmount);
    }
  }, [suggestedAmount]);
  // Start from the buyer's last amount, else the default, so paying is one tap.
  // A shortfall link's amount (above) wins over both.
  React.useEffect(() => {
    if (!bounds || suggestedAmount) return;
    const saved = remembered(AMOUNT_KEY);
    const preset = saved && parseTopupMinor(saved, bounds) != null ? saved
      : ((DEFAULT_TOPUP_MINOR >= bounds.min && DEFAULT_TOPUP_MINOR <= bounds.max ? DEFAULT_TOPUP_MINOR : bounds.min) / 100).toFixed(2);
    setAmount((current) => current || preset);
  }, [bounds?.min, bounds?.max, suggestedAmount]);

  React.useEffect(() => {
    const attemptedOrderId = idempotencyRef.current?.orderId;
    if (attemptedOrderId && topups.some((order) =>
      order.id === attemptedOrderId && shouldResetTopupIdempotency(order))) {
      idempotencyRef.current = null;
    }
    // A fallback link to an order that was since closed or abandoned would
    // only lead the buyer to a payment page that refuses to pay.
    setCheckoutFallback((current) => current && topups.some((order) => order.id === current.orderId
      && (CLOSED_TOPUP_STATUS.has(order.status) || !!order.buyerAbandonedAt)) ? null : current);
  }, [topups]);

  const refreshChannels = React.useCallback(async () => {
    const version = ++channelReloadVersionRef.current;
    const nextChannels = await getMarketWalletChannels();
    if (version !== channelReloadVersionRef.current) return;
    const options = topupMethodOptions(nextChannels);
    setChannels(nextChannels);
    setChannelId((current) => {
      if (options.some((option) => option.channel.id === current)) return current;
      const saved = options.find((option) => option.method === remembered(TOPUP_KIND_KEY));
      return (saved ?? options[0])?.channel.id || "";
    });
  }, []);

  React.useEffect(() => {
    if (!wallet.canTopup || !active) return;
    void refreshChannels().catch((cause) => setQuoteError(errorText(cause)));
    // Limits can change even with no pending order. Revalidate when returning
    // from another tab and at a bounded cadence while the form is visible.
    const refresh = () => { if (document.visibilityState === "visible") void refreshChannels().catch(() => {}); };
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      channelReloadVersionRef.current++;
    };
  }, [active, wallet.canTopup, refreshChannels]);

  React.useEffect(() => {
    let current = true;
    setQuoteError("");
    if (!active || !wallet.canTopup || !channelId || parsedAmount == null || !methodReady) { setQuote(null); return; }
    const timer = window.setTimeout(() => {
      void quoteWalletTopup(channelId, parsedAmount, directChannel ? tokenId : undefined)
        .then(async (value) => {
          if (!current) return;
          if (value.policyVersion !== selectedChannel?.policyVersion
            || value.feeBps !== selectedChannel.maintenanceFeeBps
            || value.channelRevision !== selectedChannel.channelRevision
            || value.channelSettingsVersion !== selectedChannel.channelSettingsVersion) {
            setQuote(null);
            setQuoteError(t("walletPolicy.quoteExpired"));
            await refreshChannels();
            return;
          }
          setQuote({ fingerprint: quoteFingerprint, value });
        })
        .catch((cause) => { if (current) {
          setQuote(null);
          const range = cause instanceof ApiError ? topupBounds(cause.details) : null;
          setQuoteError(cause instanceof ApiError && cause.code === "MARKET_TOPUP_AMOUNT_OUT_OF_RANGE"
            ? range ? t("marketWallet.error.amountOutOfRange", { min: formatMinorUsd(range.min), max: formatMinorUsd(range.max) }) : t("marketWallet.amountRangeUnavailable")
            : errorText(cause));
          if (cause instanceof ApiError && ["MARKET_TOPUP_AMOUNT_OUT_OF_RANGE", "MARKET_TOPUP_QUOTE_CHANGED"].includes(cause.code ?? "")) void refreshChannels().catch(() => {});
        } });
    }, 450);
    return () => { current = false; window.clearTimeout(timer); };
  // The fingerprint captures the channel's monetary configuration, without
  // re-quoting just because polling returned an equivalent channel object.
  }, [active, channelId, parsedAmount, directChannel, tokenId, methodReady, quoteFingerprint, wallet.canTopup, quoteRefresh, quoteExpired, refreshChannels, t]);

  React.useEffect(() => {
    // A payment method belongs to one channel. One is always selected, so the
    // fee and the pay button show at once: the buyer's last choice, otherwise
    // a stablecoin on a low-fee chain. The chain stays visible in the method
    // list and again in the payment dialog, next to the address.
    setTokenId((current) => {
      const ids = channelMethods.map((method) => method.tokenId);
      if (ids.includes(current)) return current;
      const saved = remembered(METHOD_KEY);
      return ids.includes(saved) ? saved : defaultPaymentTokenId(ids);
    });
  }, [channelMethods]);

  React.useEffect(() => {
    if (!active || !availabilityKey || parsedAmount == null) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void getBinancePayAvailability(channelId, parsedAmount)
        .then((value) => { if (current) { setAvailability({ key: availabilityKey, value }); setAvailabilityError(""); } })
        .catch((cause) => { if (current) setAvailabilityError(walletErrorText(cause, t)); });
    }, 300);
    return () => { current = false; window.clearTimeout(timer); };
  // `topups` changes when an own order opens or closes, which frees or takes a slot.
  }, [active, availabilityKey, channelId, parsedAmount, availabilityRefresh, topups, t]);

  React.useEffect(() => {
    if (!active || !availabilityKey) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") setAvailabilityRefresh((value) => value + 1);
    }, BINANCE_AVAILABILITY_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [active, availabilityKey]);

  React.useEffect(() => {
    // Keep the buyer's coin while it is free; otherwise preselect the first free one.
    if (availableCurrencyKey == null) return;
    const free = availableCurrencyKey ? availableCurrencyKey.split(",") as BinancePayCurrency[] : [];
    setBinanceCurrency((current) => current && free.includes(current) ? current : free[0] ?? "");
  }, [availableCurrencyKey]);

  const setBusyState = (next: boolean) => {
    busyRef.current = next;
    setBusy(next);
    onBusyChangeRef.current?.(next);
  };

  const startTopup = async () => {
    if (!active || !ready || busyRef.current || externalBusy || !wallet.canTopup || !channelId || parsedAmount == null || !methodReady || !activeQuote) return;
    const attemptedOrderId = idempotencyRef.current?.orderId;
    if (attemptedOrderId && topups.some((order) => order.id === attemptedOrderId
      && shouldResetTopupIdempotency(order))) {
      idempotencyRef.current = null;
    }
    setBusyState(true);
    setTopupError("");
    setNotice("");
    setCheckoutFallback(null);
    // In-site (direct) orders are paid in a dialog on this page: no tab.
    const inSite = directChannel;
    let paymentWindow: Window | null = null;
    if (!inSite) try {
      // Open during the user gesture; opening after the awaited API call is
      // commonly blocked by browsers. No third-party page gets an opener.
      paymentWindow = window.open("about:blank", "_blank");
      if (paymentWindow) {
        paymentWindow.opener = null;
        paymentWindow.document.title = t("marketWallet.creating");
        paymentWindow.document.body.textContent = t("marketWallet.creating");
      }
    } catch {
      try { paymentWindow?.close(); } catch { /* The manual payment link remains available. */ }
      paymentWindow = null;
    }
    const fingerprint = `${quoteFingerprint}:${activeQuote.policyVersion}:${activeQuote.channelRevision}:${activeQuote.channelSettingsVersion}:${activeQuote.feeMinor}`;
    if (idempotencyRef.current?.fingerprint !== fingerprint) {
      idempotencyRef.current = { fingerprint, key: crypto.randomUUID(), quoteId: activeQuote.id };
    }
    const attempt = idempotencyRef.current;
    paymentWindowRef.current = paymentWindow;
    try {
      const order = await createMarketWalletTopup(channelId, parsedAmount, attempt.key, attempt.quoteId, directChannel ? tokenId : undefined);
      if (!mountedRef.current) { closePaymentWindow(paymentWindow); return; }
      if (idempotencyRef.current === attempt) attempt.orderId = order.id;
      if (shouldResetTopupIdempotency(order)) idempotencyRef.current = null;
      onOrderCreated(order);
      if (returnPath) {
        const key = `marketWalletReturnTo:${order.id}`;
        try {
          window.sessionStorage.setItem(key, returnPath);
        } catch {
          // A blocked storage API must not block payment.
        }
        try {
          // A noopener fallback tab cannot read this tab's sessionStorage.
          window.localStorage.setItem(key, returnPath);
        } catch {
          // Return navigation is optional.
        }
        try {
          // A new tab has its own sessionStorage. Its initial copy is made
          // before the API returns, so write the per-order return path there.
          paymentWindow?.sessionStorage.setItem(key, returnPath);
        } catch {
          // A blocked storage API must not block payment.
        }
      }
      if (order.buyerAbandonedAt) {
        closePaymentWindow(paymentWindow);
        idempotencyRef.current = null;
        setNotice(t("marketWallet.abandonedHelp"));
      } else if (order.status === "credited") {
        closePaymentWindow(paymentWindow);
        void onReload().catch(() => {});
      } else if (inSite) {
        showDirectCashier(order);
      } else {
        // The same-origin checkout page owns the one fresh gateway preflight.
        // Do not close a newly opened tab merely because payment is unavailable:
        // it must show the buyer why the existing order cannot be paid.
        const localCheckout = walletTopupCheckoutHref(order.id);
        if (!paymentWindow || paymentWindow.closed) {
          setCheckoutFallback({ orderId: order.id, url: localCheckout });
        } else {
          try {
            paymentWindow.location.replace(localCheckout);
            setNotice(t("marketWallet.openedPaymentTab"));
          } catch {
            closePaymentWindow(paymentWindow);
            setCheckoutFallback({ orderId: order.id, url: localCheckout });
          }
        }
      }
    } catch (cause) {
      closePaymentWindow(paymentWindow);
      if (!mountedRef.current) return;
      if (cause instanceof ApiError && cause.code === "MARKET_TOPUP_QUOTE_CHANGED") {
        idempotencyRef.current = null;
        setQuote(null);
        setQuoteRefresh((value) => value + 1);
        setTopupError(t("walletPolicy.quoteExpired"));
        void refreshChannels().catch(() => {});
        return;
      }
      setTopupError(createErrorText(cause));
      void onReload().catch(() => {});
    } finally {
      paymentWindowRef.current = null;
      if (mountedRef.current) setBusyState(false);
    }
  };

  /** Binance Pay needs no gateway tab: the order opens straight in the cashier. */
  const startBinanceTopup = async () => {
    if (!active || !ready || busyRef.current || externalBusy || !wallet.canTopup || !channelId || parsedAmount == null
      || !payReady || !binanceCurrency || !activeQuote) return;
    setBusyState(true);
    setTopupError("");
    setNotice("");
    const fingerprint = `${quoteFingerprint}:${binanceCurrency}:${activeQuote.id}`;
    if (idempotencyRef.current?.fingerprint !== fingerprint) {
      idempotencyRef.current = { fingerprint, key: crypto.randomUUID(), quoteId: activeQuote.id };
    }
    const attempt = idempotencyRef.current;
    try {
      const created = await createBinancePayOrder(channelId, parsedAmount, binanceCurrency, attempt.quoteId, attempt.key);
      if (!mountedRef.current) return;
      // A quote backs one order: the next order (other coin, other amount) needs a fresh one.
      idempotencyRef.current = null;
      setQuote(null);
      setQuoteRefresh((value) => value + 1);
      onOrderCreated(created.order);
      if (created.order.status === "credited") void onReload().catch(() => {});
      else showCashier(created);
    } catch (cause) {
      if (!mountedRef.current) return;
      if (cause instanceof ApiError && cause.code === "MARKET_TOPUP_QUOTE_CHANGED") {
        idempotencyRef.current = null;
        setQuote(null);
        setQuoteRefresh((value) => value + 1);
        setTopupError(t("walletPolicy.quoteExpired"));
        void refreshChannels().catch(() => {});
        return;
      }
      if (cause instanceof ApiError && cause.code === "MARKET_BINANCE_PAY_SLOT_BUSY") {
        // Nothing was created; the same key may be reused for the other coin.
        idempotencyRef.current = null;
        setAvailabilityRefresh((value) => value + 1);
      }
      setTopupError(createErrorText(cause));
    } finally {
      if (mountedRef.current) setBusyState(false);
    }
  };

  function showCashier(value: BinancePayCashier) {
    openCashierIdRef.current = value.order.id;
    storeOpenCashierId(value.order.id);
    setDirectOrder(null);
    setCashier(value);
  }

  function showDirectCashier(order: MarketWalletTopup) {
    openCashierIdRef.current = order.id;
    storeOpenCashierId(order.id);
    setCashier(null);
    setDirectOrder(order);
  }

  function hideCashier() {
    if (openCashierIdRef.current) storeOpenCashierId(null);
    openCashierIdRef.current = null;
    setCashier(null);
    setDirectOrder(null);
  }

  /** Payment-dialog updates: keep the wallet list current and forget settled orders. */
  function cashierOrderChanged(order: MarketWalletTopup) {
    onOrderCreated(order);
    // A settled or stopped order has nothing to reopen after a refresh.
    if (order.id === openCashierIdRef.current && (order.status !== "pending" || order.buyerAbandonedAt)) {
      storeOpenCashierId(null);
    }
    if (order.status === "credited") void onReload().catch(() => {});
  }

  const closeCashier = () => {
    hideCashier();
    void onReload().catch(() => {});
  };

  const openPendingCashier = async (orderId: string) => {
    if (openingCashier) return;
    setOpeningCashier(true);
    setTopupError("");
    try {
      const value = await getBinancePayOrder(orderId);
      if (mountedRef.current) showCashier(value);
    } catch (cause) {
      if (mountedRef.current) setTopupError(walletErrorText(cause, t));
    } finally {
      if (mountedRef.current) setOpeningCashier(false);
    }
  };

  function createErrorText(cause: unknown) {
    if (cause instanceof ApiError && cause.code === "MARKET_TOPUP_AMOUNT_OUT_OF_RANGE") {
      const range = topupBounds(cause.details);
      return range ? t("marketWallet.error.amountOutOfRange", {
        min: formatMinorUsd(range.min), max: formatMinorUsd(range.max),
      }) : t("marketWallet.amountRangeUnavailable");
    }
    const key = topupErrorKey(cause);
    if (key) return t(key);
    return cause instanceof ApiError && cause.code?.startsWith("MARKET_BINANCE_PAY_") ? walletErrorText(cause, t) : errorText(cause);
  }

  const submitTopup = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAmountTouched(true);
    if (busyRef.current || externalBusy || !ready || !wallet.canTopup || !channelId || parsedAmount == null || !payReady || !activeQuote) return;
    void (binanceChannel ? startBinanceTopup() : startTopup());
  };

  if (!wallet.canTopup)
    return (
      <div className="grid min-w-0 gap-3">
        {wallet.mode === "shadow" ? <p className="text-sm text-muted-foreground">{t("marketWallet.shadow")}</p> : null}
        <VoucherBuyPanel onNavigate={onNavigate} />
      </div>
    );

  const fee = activeQuote?.feeMinor ?? 0;
  const pendingCurrency = pendingBinance ? binanceCurrencyOf(pendingBinance) : null;
  const pendingBanner = pendingBinance && pendingCurrency ? {
    text: t("binancePay.form.active", { amount: String(pendingBinance.amountMinor / 100), currency: pendingCurrency }),
    action: t("binancePay.form.continue"),
    open: () => void openPendingCashier(pendingBinance.id),
  } : pendingDirect ? {
    text: t("marketCheckout.form.active", { amount: formatMinorUsd(pendingDirect.amountMinor) }),
    action: t("marketCheckout.form.continue"),
    open: () => showDirectCashier(pendingDirect),
  } : null;
  return (
    <>
    <form className="grid min-w-0 content-start gap-4" data-topup-channel={channelId} onSubmit={submitTopup}>
      {wallet.mode === "shadow" ? <p className="text-sm text-muted-foreground">{t("marketWallet.shadow")}</p> : null}
      {methodOptions.length > 1 ? <div className="grid min-w-0 gap-1.5 text-sm">
        <span className="font-medium text-slate-700">{t("marketWallet.topupMethod")}</span>
        <CompactSelect
          ariaLabel={t("marketWallet.topupMethod")} className="w-full" triggerClassName="min-h-14 rounded-xl py-2 pl-2.5"
          value={channelId}
          onChange={(value) => {
            setChannelId(value);
            const method = methodOptions.find((option) => option.channel.id === value)?.method;
            if (method) remember(TOPUP_KIND_KEY, method);
            idempotencyRef.current = null;
          }}
          disabled={disabled}
          options={methodOptions.map((option) => {
            const label = t(`marketWallet.topupMethod.${option.method}`);
            const { icon: Icon, className } = TOPUP_KIND_ICON[option.method];
            const hint = topupMethodHint(option.method, option.channel.methods ?? [], t);
            return {
              value: option.channel.id, label,
              content: <span className="flex min-w-0 items-center gap-3">
                <span className={`grid size-9 shrink-0 place-items-center rounded-lg ring-1 ring-inset ${className}`} aria-hidden="true"><Icon className="size-[18px]" /></span>
                <span className="grid min-w-0 gap-0.5">
                  <span className="truncate text-sm font-semibold text-slate-900">{label}</span>
                  <span className="truncate text-xs font-normal text-slate-500">{hint}</span>
                </span>
              </span>,
            };
          })}
        />
      </div> : null}
      {selectedChannel?.canary ? <span className="flex items-center gap-1 text-xs"><WalletBadge tone="warning" pulse>{t("marketWallet.canaryBadge")}</WalletBadge><InfoHint>{t("marketWallet.canaryHelp")}</InfoHint></span> : null}
      <fieldset className="grid min-w-0 gap-2 text-sm" aria-describedby={amountHelpId}>
        <legend className="sr-only">{t("marketWallet.amount")}</legend>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
          {TOPUP_PRESET_MINOR.map((minor) => {
            const allowed = !!bounds && minor >= bounds.min && minor <= bounds.max;
            const pressed = parsedAmount === minor;
            return <button
              key={minor} type="button" aria-pressed={pressed}
              disabled={!allowed || disabled}
              onClick={() => { setAmount((minor / 100).toFixed(2)); rememberAmount(String(minor / 100)); setAmountTouched(true); idempotencyRef.current = null; }}
              className={`min-h-12 rounded-xl border text-base font-semibold tabular-nums transition-all duration-200 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none ${pressed
                ? "border-accent bg-accent/5 text-accent shadow-[0_4px_14px_rgba(0,82,255,0.18)]"
                : "border-border bg-card hover:-translate-y-0.5 hover:border-accent/30 hover:shadow-sm motion-reduce:hover:translate-y-0"}`}
            >
              ${minor / 100}
            </button>;
          })}
        </div>
        <label className="relative grid min-w-0">
          <span className="sr-only">{t("marketWallet.customAmount")}</span>
          <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-muted-foreground" aria-hidden="true">$</span>
          <input
            id={amountId}
            inputMode="decimal" autoComplete="off" value={amount}
            onChange={(event) => { setAmount(event.target.value); rememberAmount(event.target.value); idempotencyRef.current = null; }}
            onBlur={() => setAmountTouched(true)}
            aria-invalid={!!amountError} aria-describedby={amountHelpId}
            className="h-12 min-w-0 rounded-xl border border-input bg-background pl-7 pr-3 text-base tabular-nums outline-2 outline-transparent focus-visible:outline-ring aria-invalid:border-destructive disabled:cursor-not-allowed disabled:opacity-50"
            placeholder={t("marketWallet.customAmount")} disabled={!bounds || disabled}
          />
        </label>
        <span id={amountHelpId} className={`min-h-[1lh] text-xs ${amountError || binanceWholeError ? "text-destructive" : "text-muted-foreground"}`}>
          {!bounds ? t(selectedChannel ? "marketWallet.amountRangeUnavailable" : "marketWallet.noChannelHelp")
            : amountError ? t("marketWallet.amountRangeError", { min: formatMinorUsd(bounds.min), max: formatMinorUsd(bounds.max) })
              : binanceWholeError ? t("binancePay.form.wholeOnly")
              // Binance Pay is a fixed 1:1 amount; only DujiaoPay converts at a live rate.
              : activeQuote ? t(binanceChannel
                ? fee > 0 ? "binancePay.form.feeDeducted" : "binancePay.form.creditOnly"
                : fee > 0 ? "walletPage.feeDeducted" : "walletPage.creditOnly", { fee: formatMinorUsd(fee), credit: formatMinorUsd(activeQuote.creditMinor) })
                : ""}
        </span>
      </fieldset>
      {directChannel && channelMethods.length > 1 ? <fieldset className="grid min-w-0 gap-2 text-sm">
        <legend className="mb-1">{t("marketWallet.paymentMethod")}</legend>
        <div role="radiogroup" aria-label={t("marketWallet.paymentMethod")} className="grid gap-2 sm:grid-cols-2">
          {channelMethods.map((method) => (
            <label key={method.tokenId} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border border-border bg-card px-3 py-2 transition-colors hover:border-accent/30 has-[:checked]:border-accent has-[:checked]:bg-accent/5 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50">
              <input
                type="radio" name={`${idPrefix}-method`} value={method.tokenId}
                checked={tokenId === method.tokenId} disabled={disabled}
                onChange={() => { setTokenId(method.tokenId); remember(METHOD_KEY, method.tokenId); idempotencyRef.current = null; }}
                className="size-4 accent-primary"
              />
              <span className="grid min-w-0">
                <span className="font-semibold">{method.symbol || paymentTokenLabel(method.tokenId).symbol}</span>
                <span className="truncate text-xs text-muted-foreground">{method.chainName || paymentTokenLabel(method.tokenId).chainName}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset> : null}
      {binanceChannel ? (
        <BinancePayCurrencyPicker
          name={`${idPrefix}-binance-currency`}
          amountMinor={binanceWholeError ? null : parsedAmount}
          availability={currentAvailability}
          value={binanceCurrency}
          loading={!!availabilityKey && !currentAvailability}
          error={availabilityKey ? availabilityError : ""}
          disabled={disabled || !availabilityKey}
          onChange={(currency) => { setBinanceCurrency(currency); idempotencyRef.current = null; }}
        />
      ) : null}
      {pendingBanner ? (
        <div role="status" className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <span className="min-w-0">{pendingBanner.text}</span>
          <Button type="button" size="sm" variant="outline" className="h-9 shrink-0 bg-white" isDisabled={openingCashier} onPress={pendingBanner.open}>
            {openingCashier ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> : null}
            {pendingBanner.action}
          </Button>
        </div>
      ) : null}
      {directChannel && !channelMethods.length ? <p className="text-xs text-muted-foreground">{t("marketWallet.noPaymentMethods")}</p> : null}
      {quoteError ? <div className="flex flex-wrap items-center gap-2"><p role="alert" className="text-sm text-destructive">{quoteError}</p><Button size="sm" variant="outline" onPress={() => setQuoteRefresh((value) => value + 1)}>{t("common.retry")}</Button></div> : null}
      <WalletActionButton
        label={busy ? t("marketWallet.creating")
          : activeQuote && binanceChannel && binanceCurrency ? t("binancePay.form.pay", { amount: String(activeQuote.payMinor / 100), currency: binanceCurrency })
            : activeQuote ? t("walletPolicy.pay", { amount: formatMinorUsd(activeQuote.payMinor) })
              : parsedAmount != null && methodReady ? t("marketWallet.quotingTotal") : t("marketWallet.pay")}
        phase={busy ? "loading" : topupError ? "error" : "default"}
        disabled={!ready || !methodOptions.length || parsedAmount == null || !payReady || !activeQuote || disabled}
      />
      {topupError ? <p role="alert" className="text-sm text-destructive">{topupError}</p> : null}
      {notice ? <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</p> : null}
      {checkoutFallback ? <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
        {t("marketWallet.paymentTabBlocked")} <a href={checkoutFallback.url} target="_blank" rel="noopener noreferrer" className="font-semibold underline underline-offset-2">{t("marketWallet.openPaymentTab")}</a>
      </p> : null}
      {!methodOptions.length ? <p className="text-xs text-muted-foreground">{t("marketWallet.noChannelHelp")}</p> : null}
      {voucherLink && !busy && !externalBusy ? (
        <Link href={voucherMarketHref({ view: "shop" })} onClick={onNavigate} className="group inline-flex min-h-11 items-center gap-1 justify-self-start text-sm font-medium text-accent underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring">
          <Ticket className="size-4" aria-hidden />{t("walletVoucher.alt")}
          <ArrowRight className="size-4 transition-transform duration-200 group-hover:translate-x-1 motion-reduce:transition-none" aria-hidden />
        </Link>
      ) : null}
    </form>
    {/* Outside the form: React events bubble through portals, and the
        cashier's own claim form must not submit this one. */}
    <BinancePayCashierDialog cashier={cashier} onClose={closeCashier} onOrderChange={cashierOrderChanged} />
    <DirectTopupCashierDialog order={directOrder} onClose={closeCashier} onOrderChange={cashierOrderChanged} />
    </>
  );
}
