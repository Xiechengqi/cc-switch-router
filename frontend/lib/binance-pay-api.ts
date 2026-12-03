import { authFetch } from "@/lib/auth";
import { parseJson } from "@/lib/api";
import type { MarketWalletTopup } from "@/lib/market-wallet-api";

/* Binance Pay top-up: the buyer sends exactly N USDT/USDC through Binance Pay
 * to one of the Router's own receiving accounts; the Router reads that
 * account's Pay history and credits N USD. No gateway, no hosted checkout. */

export const BINANCE_PAY_CURRENCIES = ["USDT", "USDC"] as const;
export type BinancePayCurrency = (typeof BINANCE_PAY_CURRENCIES)[number];

/** `submitted`: the buyer pasted a Binance order ID that is not matched yet. */
export type BinancePayClaimState = "none" | "submitted" | "matched" | "review";

/**
 * Mirrors the Router's check on a receive link: an https link on binance.com
 * or one of its subdomains, without credentials, at most 512 characters.
 */
export function isBinanceReceiveLink(value: string) {
  if (value.length > 512) return false;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return url.protocol === "https:" && !url.username && !url.password
      && (host === "binance.com" || host.endsWith(".binance.com"));
  } catch {
    return false;
  }
}

export type BinancePayCashierDetails = {
  currency: BinancePayCurrency;
  /** Whole-coin amount as text, e.g. "25". */
  amount: string;
  amountMinor: number;
  /** Receiver details are present only while the order can still be paid. */
  receiverUid: string | null;
  receiveLink: string | null;
  receiveEmail: string | null;
  payUntil: string;
  /** Late payments inside the grace window still match automatically. */
  graceUntil: string;
  claimedTransferId: string | null;
  claimState: BinancePayClaimState;
  serverTime: string;
};

export type BinancePayCashier = {
  order: MarketWalletTopup;
  binance: BinancePayCashierDetails;
};

export type BinancePayAvailability = {
  wholeAmount: boolean;
  currencies: { currency: BinancePayCurrency; available: boolean }[];
};

export function isBinancePayTopup(order: Pick<MarketWalletTopup, "paymentTokenId">) {
  return !!order.paymentTokenId?.startsWith("binance-");
}

const BUYER = "/v1/market-wallet/binance-pay";

export async function getBinancePayAvailability(channelId: string, amountMinor: number) {
  const query = new URLSearchParams({ channelId, amountMinor: String(amountMinor) });
  return parseJson<BinancePayAvailability>(
    await authFetch(`${BUYER}/availability?${query}`, { cache: "no-store" }),
  );
}

export async function createBinancePayOrder(
  channelId: string,
  amountMinor: number,
  currency: BinancePayCurrency,
  quoteId: string,
  idempotencyKey: string,
) {
  return parseJson<BinancePayCashier>(
    await authFetch(`${BUYER}/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
      body: JSON.stringify({ channelId, amountMinor, quoteId, currency }),
    }),
  );
}

export async function getBinancePayOrder(id: string) {
  return parseJson<BinancePayCashier>(
    await authFetch(`${BUYER}/orders/${encodeURIComponent(id)}`, { cache: "no-store" }),
  );
}

/** Attach the Binance Pay order ID ("订单号") of the buyer's transfer. */
export async function claimBinancePayOrder(id: string, transferId: string) {
  return parseJson<BinancePayCashier>(
    await authFetch(`${BUYER}/orders/${encodeURIComponent(id)}/claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transferId }),
    }),
  );
}

// ---------------------------------------------------------------------------
// Owner

export type BinancePayAccountStatus = "enabled" | "disabled";
export type BinancePayAccountHealth = "healthy" | "degraded" | "failing";

export type BinancePayChannelSummary = {
  id: string;
  displayName: string;
  rolloutState: "off" | "canary" | "live";
  version: number;
  archived: boolean;
};

export type BinancePayAccount = {
  id: string;
  label: string;
  binanceUid: string;
  apiKeyHint: string;
  proxyHint: string;
  receiveEmail: string | null;
  receiveLink: string | null;
  status: BinancePayAccountStatus;
  health: BinancePayAccountHealth;
  consecutiveFailures: number;
  lastErrorCode: string | null;
  lastErrorAt: string | null;
  verifiedAt: string;
  lastPollAt: string | null;
  lastPollOkAt: string | null;
  coveredThrough: string | null;
  version: number;
  createdAt: string;
  openOrders: number;
  heldSlots: number;
  todayCreditedCount: number;
  todayCreditedMinor: number;
};

export type BinancePayTransfer = {
  accountId: string;
  accountLabel: string;
  transferId: string;
  orderType: string;
  currency: string;
  amount: string;
  transactionTime: string | null;
  status: "unmatched" | "matched" | "review" | "ignored";
  reviewReason: string | null;
  orderId: string | null;
  firstSeenAt: string;
};

export type BinancePayReview = {
  orderId: string;
  userId: string;
  accountId: string;
  accountLabel: string;
  currency: string;
  amountMinor: number;
  status: string;
  reviewReason: string | null;
  claimedTransferId: string | null;
  createdAt: string;
  updatedAt: string;
  transfers: BinancePayTransfer[];
};

export type BinancePayOwnerSummary = {
  channel: BinancePayChannelSummary | null;
  accounts: BinancePayAccount[];
  reviews: BinancePayReview[];
  unmatched: BinancePayTransfer[];
  serverTime: string;
};

export type BinancePayAccountInput = {
  label: string;
  apiKey: string;
  apiSecret: string;
  /** socks5:// or socks5h:// URL; every Binance call of this account uses it. */
  proxyUrl: string;
  expectedUid?: string;
  receiveEmail?: string;
  receiveLink?: string;
};

const OWNER = "/v1/admin/binance-pay";

async function ownerWrite(path: string, method: "POST" | "PUT", body: unknown) {
  return parseJson<BinancePayOwnerSummary>(
    await authFetch(`${OWNER}${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

const account = (id: string) => `/accounts/${encodeURIComponent(id)}`;

export async function getBinancePayOwnerSummary() {
  return parseJson<BinancePayOwnerSummary>(await authFetch(OWNER, { cache: "no-store" }));
}

export function addBinancePayAccount(input: BinancePayAccountInput) {
  return ownerWrite("/accounts", "POST", input);
}

export function updateBinancePayAccount(id: string, input: {
  label: string;
  receiveEmail?: string;
  receiveLink?: string;
  expectedVersion: number;
}) {
  return ownerWrite(account(id), "PUT", input);
}

/** Omitted fields keep their sealed value; the account is re-verified. */
export function replaceBinancePayCredentials(id: string, input: {
  apiKey?: string;
  apiSecret?: string;
  proxyUrl?: string;
  expectedVersion: number;
}) {
  return ownerWrite(`${account(id)}/credentials`, "PUT", input);
}

export function verifyBinancePayAccount(id: string) {
  return ownerWrite(`${account(id)}/verify`, "POST", {});
}

export function setBinancePayAccountStatus(id: string, status: BinancePayAccountStatus, expectedVersion: number) {
  return ownerWrite(`${account(id)}/status`, "PUT", { status, expectedVersion });
}

export function archiveBinancePayAccount(id: string, expectedVersion: number) {
  return ownerWrite(`${account(id)}/archive`, "POST", { expectedVersion });
}

export function resolveBinancePayOrder(orderId: string, input: {
  action: "credit" | "dismiss";
  transferId?: string;
  expectedUpdatedAt: string;
  reasonCode?: string;
}) {
  return ownerWrite(`/orders/${encodeURIComponent(orderId)}/resolve`, "POST", input);
}

export function ignoreBinancePayTransfer(accountId: string, transferId: string, reasonCode?: string) {
  return ownerWrite("/transfers/ignore", "POST", { accountId, transferId, ...(reasonCode ? { reasonCode } : {}) });
}
