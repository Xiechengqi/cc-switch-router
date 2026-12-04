import { authFetch, readAuthState, type AuthState } from "@/lib/auth";
import { ServerClock } from "@/lib/server-clock";
import { ApiError, parseJson } from "@/lib/api";

const USER = "/v1/market-wallet/vouchers";
const ADMIN = "/v1/admin/market-finance/vouchers";
export const voucherFaces = [100, 1000, 2000, 5000, 10000] as const;
/** Cards one command may issue, list, move, redeem or buy (server MAX_BATCH). */
export const voucherMaxBatch = 100;
export type VoucherPolicy = {
  version: number;
  outstandingMinor: number;
  paymentMinutes: number;
  /** The range a seller's price multiplier may take; 10000 is the face value. */
  minMultiplierBps: number;
  maxMultiplierBps: number;
};
/** What prices are made of now. A null rate means it is stale: CNY listings are off sale. */
export type VoucherPricing = {
  minMultiplierBps: number;
  maxMultiplierBps: number;
  usdCnyRateMicros: number | null;
};
export type VoucherAccess = {
  policy: VoucherPolicy;
  mintableUnits: string;
  remainingIssueMinor: number;
  outflowsOpen: boolean;
  pricing: VoucherPricing;
};
export type VoucherCardState = "held" | "listed" | "locked" | "redeemed" | "exported";
export type Card = {
  id: string;
  batchId: string;
  faceMinor: number;
  state: VoucherCardState;
  version: number;
  frozen: number;
  listingId: string | null;
  orderId: string | null;
  exportId: string | null;
  /** The caller's own cards (`cards` view) only, below. */
  issuedAt?: string;
  /** An unused card whose code can be shown now (`revealCodes`). */
  hasCode?: boolean;
  /** First view of the current code; listing replaces the code and clears it. */
  revealedAt?: string | null;
  redeemedAt?: string | null;
  /** Another account redeemed this card's code while the caller held it. */
  redeemedByOther?: boolean;
  /** Listed or reserved cards: the price tier. */
  multiplierBps?: number | null;
  currency?: string | null;
  priceMinor?: number | null;
  effectiveBps?: number;
  /** The delivered order the caller bought it in. */
  sourceOrderId?: string | null;
};
/** Cards the caller holds now, per face (`held`/`listed` exclude frozen). */
export type VoucherCardSummary = {
  faceMinor: number;
  held: number;
  listed: number;
  locked: number;
  frozen: number;
};
/** The `cards` view; the first page adds `summary`. */
export type VoucherCardPage = VoucherPage<Card> & { summary?: VoucherCardSummary[] };
/** How buyers pay a seller: one setup, copied onto every listing. */
export type VoucherPayment = {
  currency: "USD" | "CNY";
  method: string;
  instructions: string;
  qr: string | null;
};
export type VoucherPaymentProfile = VoucherPayment & {
  version: number;
  updatedAt: string;
};
/** Why buyers cannot see a listing of yours; null when they can. */
export type ListingHiddenReason = "empty" | "closed" | "unverified" | "suspended" | "overdue" | "rate";
export type Listing = Pick<VoucherPayment, "currency" | "method"> & {
  id: string;
  faceMinor: number;
  /** Unit price now: the face value at the live rate times the multiplier. Null while a CNY rate is stale. */
  priceMinor: number | null;
  /** The seller's multiplier, and the one it sells at (clamped to the Owner's range). */
  multiplierBps: number;
  effectiveBps: number;
  stock: number;
  sellerTag: string;
  version: number;
  /** In the market: the viewer's own listing (shown, never buyable). */
  mine?: boolean;
  /** Own listings only. */
  hiddenReason?: ListingHiddenReason | null;
  /** Public listings: false while the seller temporarily cannot sell (shown, not buyable). Missing means true. */
  purchasable?: boolean;
};
export type Order = {
  id: string;
  faceMinor: number;
  quantity: number;
  priceMinor: number;
  currency: string;
  /** What the price was made of; null on orders placed before rate pricing. */
  multiplierBps: number | null;
  fxRateMicros: number | null;
  method: string;
  state: string;
  deadline: string;
  createdAt: string;
  version: number;
  lateState: string | null;
  role: "buyer" | "seller" | "handler";
};
export type OrderDetail = Order & {
  restricted: boolean;
  instructions: string | null;
  qr: string | null;
  reference: string;
  parties?: { buyer: string; seller: string };
};
export type OrderEvent = {
  id: string;
  action: string;
  note: string;
  at: string;
  role: "buyer" | "seller" | "handler" | "system";
};
export type VoucherPage<T> = { items: T[]; next: string | null };
/** What anyone, signed in or not, sees of the market. */
export type PublicVoucherMarket = VoucherPage<Listing> & {
  trading: boolean;
  paymentMinutes: number;
  pricing: VoucherPricing;
};
export type Receipt = {
  id: string;
  replayed?: boolean;
  creditedMinor?: number;
  /** `savePayment`: always 0 now that prices follow the currency. */
  delisted?: number;
  /** `redeemCards`: cards redeemed. */
  quantity?: number;
  /** `revealCodes`; a replayed receipt has none, so show the codes again. */
  codes?: VoucherCode[];
  /** `listCards`: the price tiers the cards joined. */
  listings?: string[];
};
export type VoucherCode = { cardId: string; faceMinor: number; code: string };
export type Overview = {
  issuedMinor: number;
  redeemedMinor: number;
  outstandingMinor: number;
  frozenMinor: number;
  sales: { currency: string; agreedMinor: string }[];
};
export type VoucherCommand =
  /** `listMultiplierBps`: list the new cards at that price in the same step. */
  | { action: "issue"; faceMinor: number; quantity: number; listMultiplierBps?: number }
  /** Any card's code, the caller's or not; held, listed and exported cards redeem. */
  | { action: "redeemCode"; code: string }
  | { action: "redeemCards"; cardIds: string[] }
  /** Unused cards only: one flip, or an export (≥ $500 asks for the password). */
  | { action: "revealCodes"; cardIds: string[] }
  | { action: "savePayment"; version: number; payment: VoucherPayment }
  /** Unused cards go on sale at a price tier; each gets a new code. */
  | { action: "listCards"; cardIds: string[]; multiplierBps: number }
  | { action: "repriceCards"; cardIds: string[]; multiplierBps: number }
  | { action: "unlistCards"; cardIds: string[] }
  /** `priceMinor`: the unit price the buyer saw; a rate move since refuses the order. */
  | { action: "buy"; listingId: string; version: number; quantity: number; priceMinor: number }
  | {
      action: "order";
      orderId: string;
      version: number;
      operation: "paid" | "cancel" | "deliver" | "dispute" | "note" | "late";
      note?: string;
    }
  | ({ action: "policy" } & VoucherPolicy)
  | { action: "freeze"; cardId: string; version: number; frozen: boolean; reason: string }
  | {
      action: "resolve";
      orderId: string;
      version: number;
      decision: "deliver" | "return" | "falsePayment" | "closeLate" | "clearRestriction";
      reason: string;
    }
  | { action: "handler"; email: string; version: number; enabled: boolean }
  | { action: "suspend"; userId: string; version: number; suspended: boolean; reason: string };
/** Owner-only: independent administrators allowed to resolve voucher disputes. */
export type VoucherHandler = {
  userId: string;
  email: string;
  version: number;
  enabled: boolean;
  updatedAt: string;
  isAdmin: boolean;
};
/** Owner-only: voucher sellers and anyone whose selling is suspended. */
export type VoucherSeller = {
  userId: string;
  email: string;
  version: number;
  suspended: boolean;
  reason: string | null;
  activeListings: number;
  openOrders: number;
  updatedAt: string | null;
};

const clock = new ServerClock();
export const voucherNow = () => clock.now();
const voucherId = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{48}$/.test(v);
function validReceipt(value: Receipt, command?: VoucherCommand) {
  const accountReceipt =
    (command?.action === "handler" ||
      command?.action === "suspend" ||
      command?.action === "savePayment") &&
    typeof value?.id === "string" &&
    /^[A-Za-z0-9_.@:-]{1,128}$/.test(value.id);
  if (
    !value ||
    !(accountReceipt || voucherId(value.id) || (value.id === "wallet" && (!command || command.action === "policy")))
  )
    throw new Error("Missing voucher receipt. Retry to check the transaction.");
  if (command?.action === "redeemCode" && !voucherFaces.some((face) => face === value.creditedMinor))
    throw new Error("Missing redemption amount. Retry to check the receipt.");
  if (
    command?.action === "redeemCards" &&
    (!Number.isSafeInteger(value.creditedMinor) || (value.creditedMinor ?? 0) < command.cardIds.length * voucherFaces[0])
  )
    throw new Error("Missing redemption amount. Retry to check the receipt.");
  if (
    command?.action === "revealCodes" &&
    !value.replayed &&
    (!Array.isArray(value.codes) ||
      value.codes.length !== command.cardIds.length ||
      !value.codes.every(
        (v, i) =>
          v &&
          v.cardId === command.cardIds[i] &&
          voucherFaces.some((f) => f === v.faceMinor) &&
          voucherCodePattern.test(v.code),
      ))
  )
    throw new Error("Incomplete codes. Flip the card again.");
  return value;
}
export async function voucherRead<T>(
  view: string,
  query: Record<string, string> = {},
  admin = false,
  context: AuthState = readAuthState(),
): Promise<T> {
  const start = performance.now();
  const response = await authFetch(
    (admin ? ADMIN : USER) + "?" + new URLSearchParams({ view, ...query }),
    { cache: "no-store" },
    context,
  );
  clock.update(response.headers.get("x-router-server-time"), start, performance.now());
  if (!response.ok) return parseJson<T>(response);
  // Invalid or truncated success responses must never be reported as a committed write.
  const data = await response.json();
  if (!data || typeof data !== "object") throw new Error("Invalid voucher response");
  if (view === "receipt") validReceipt(data);
  if (
    view === "policy" &&
    (!Number.isSafeInteger(data.remainingIssueMinor) ||
      !data.policy ||
      !Number.isSafeInteger(data.policy.version) ||
      !/^\d+$/.test(data.mintableUnits))
  )
    throw new Error("Invalid voucher settings");
  if (
    ["listings", "myListings", "cards", "orders", "cases", "exports", "events", "handlers", "sellers"].includes(view) &&
    (!Array.isArray(data.items) || (data.next !== null && typeof data.next !== "string"))
  )
    throw new Error("Invalid voucher page");
  if (
    view === "cards" &&
    data.summary !== undefined &&
    (!Array.isArray(data.summary) ||
      !data.summary.every((row: VoucherCardSummary) => voucherFaces.some((face) => face === row?.faceMinor)))
  )
    throw new Error("Invalid voucher inventory");
  if (
    view === "paymentProfile" &&
    (!("payment" in data) ||
      (data.payment !== null && typeof data.payment !== "object"))
  )
    throw new Error("Invalid payment setup");
  if (
    (view === "order" || view === "listing") &&
    (!voucherId(data.id) || data.id !== query.id || !Number.isSafeInteger(data.version))
  )
    throw new Error("Invalid voucher record");
  return data as T;
}
/**
 * Listings without signing in. A signed-in caller's own listings appear marked
 * `mine`; payment accounts stay on the order. `face` is in minor units, 0 for all.
 * `id` looks up one listing: the page holds it only while buyers can see it.
 */
export async function voucherPublicListings(face = 0, before = "", id = ""): Promise<PublicVoucherMarket> {
  const query = new URLSearchParams();
  if (id) query.set("id", id);
  if (face) query.set("face", String(face));
  if (before) query.set("before", before);
  const search = query.toString();
  const response = await authFetch(`/v1/public/voucher-listings${search ? `?${search}` : ""}`, { cache: "no-store" });
  const data = await parseJson<PublicVoucherMarket>(response);
  if (
    !data ||
    !Array.isArray(data.items) ||
    (data.next !== null && typeof data.next !== "string") ||
    typeof data.trading !== "boolean" ||
    !Number.isSafeInteger(data.paymentMinutes) ||
    !data.pricing ||
    !Number.isSafeInteger(data.pricing.minMultiplierBps) ||
    !Number.isSafeInteger(data.pricing.maxMultiplierBps) ||
    (data.pricing.usdCnyRateMicros !== null && !Number.isSafeInteger(data.pricing.usdCnyRateMicros))
  )
    throw new Error("Invalid voucher page");
  return data;
}
export async function voucherWrite(actor: string, command: VoucherCommand, admin = false): Promise<Receipt> {
  const context = readAuthState();
  const body = JSON.stringify({ actor, command });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  // Only opaque intent IDs are persisted. Payment instructions, activation
  // secrets and bearer codes never enter browser storage.
  const slot = ["walletVoucher", actor, admin ? "owner" : "user", hash].join(".");
  const prior = sessionStorage.getItem(slot);
  const key = prior || crypto.randomUUID();
  if (prior) {
    try {
      const receipt = validReceipt(await voucherRead<Receipt>("receipt", { id: key }, false, context), command);
      sessionStorage.removeItem(slot);
      return receipt;
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) throw error;
    }
  }
  sessionStorage.setItem(slot, key);
  const response = await authFetch(
    (admin ? ADMIN : USER) + "/actions",
    {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body,
    },
    context,
  );
  if ([400, 401, 403, 404, 409, 410, 422, 429].includes(response.status)) sessionStorage.removeItem(slot);
  const result = validReceipt(await parseJson<Receipt>(response), command);
  sessionStorage.removeItem(slot);
  return result;
}
const currencySymbol: Record<string, string> = { USD: "$", CNY: "¥" };
/** `$1,234.50` / `¥7.20`; an unknown currency keeps its code (`EUR 3.00`). */
export function money(minor: number | bigint, currency = "USD") {
  if (typeof minor === "number" && !Number.isSafeInteger(minor)) return "—";
  const cents = BigInt(minor);
  if (cents < 0n) return "—";
  const amount = `${(cents / 100n).toLocaleString("en-US")}.${(cents % 100n).toString().padStart(2, "0")}`;
  const symbol = currencySymbol[currency];
  return symbol ? symbol + amount : `${currency} ${amount}`;
}
/** The multiplier a new listing starts at: the face value. */
export const voucherDefaultMultiplierBps = 10_000;
/** `0.90×` */
export function multiplierText(bps: number) {
  return `${(bps / 10_000).toFixed(2)}×`;
}
/** A multiplier typed as `0.9` / `1.05`, in hundredths, or null while it is not one. */
export function parseMultiplierBps(value: string) {
  const text = value.trim();
  if (!/^\d{1,2}(\.\d{0,2})?$|^\.\d{1,2}$/.test(text)) return null;
  const bps = Math.round(Number(text) * 100) * 100;
  return bps >= 100 && bps <= 100_000 ? bps : null;
}
/** `7.2000`: the USD/CNY rate a price was made with. */
export function rateText(micros: number) {
  return (micros / 1_000_000).toFixed(4);
}
/**
 * The unit price the server charges: the face value, at the live rate in CNY,
 * times the multiplier clamped to the Owner's range, rounded half up, at least
 * one minor unit. Null for CNY while the rate is stale.
 */
export function voucherUnitPrice(faceMinor: number, currency: string, bps: number, pricing: VoucherPricing) {
  const rate = currency === "USD" ? 1_000_000 : currency === "CNY" ? pricing.usdCnyRateMicros : null;
  if (rate === null) return null;
  const effective = Math.min(Math.max(bps, pricing.minMultiplierBps), Math.max(pricing.maxMultiplierBps, pricing.minMultiplierBps));
  const scale = 10_000_000_000n;
  const minor = (BigInt(faceMinor) * BigInt(rate) * BigInt(effective) + scale / 2n) / scale;
  return Math.max(1, Number(minor));
}
/** A face value: whole dollars without cents (`$10`). */
export function faceLabel(minor: number) {
  return minor % 100 === 0
    ? `$${(minor / 100).toLocaleString("en-US")}`
    : money(minor);
}
/** A current card code: 8 letters and digits without 0 O o 1 l I; case matters. */
export const voucherCodePattern = /^[2-9A-HJ-NP-Za-km-np-z]{8}$/;
const legacyCodePattern = /^VC-[A-F0-9]{48}$/i;
/**
 * A pasted code as the server reads it: spaces dropped; a legacy `VC-` code
 * is not case-sensitive and goes upper case. Current codes keep their case.
 */
export function normalizeVoucherCode(input: string) {
  const code = input.replace(/\s+/g, "");
  return legacyCodePattern.test(code) ? code.toUpperCase() : code;
}
/** Whether a normalized code has the shape of a current or legacy code. */
export function isVoucherCode(code: string) {
  return voucherCodePattern.test(code) || legacyCodePattern.test(code);
}
/** Codes per redeem submit: each is its own command, so a paste stays bounded. */
export const VOUCHER_CODES_PER_SUBMIT = 20;
/** What separates codes in a paste: whitespace, commas and semicolons. */
export const VOUCHER_CODE_SEPARATOR = /[\s,;，；]+/;
/**
 * The codes in a piece of text, in order. Cards show a code as `AbCd 2345`,
 * so two 4-character halves that make a code join up again; everything else
 * splits at whitespace, commas and semicolons. Case is kept for current
 * codes; duplicates are left in (see `parseVoucherCodes`).
 */
export function splitVoucherCodes(text: string) {
  const parts = text.split(VOUCHER_CODE_SEPARATOR).map(normalizeVoucherCode).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const pair = parts[i] + (parts[i + 1] ?? "");
    if (parts[i].length === 4 && parts[i + 1]?.length === 4 && voucherCodePattern.test(pair)) {
      out.push(pair);
      i++;
    } else out.push(parts[i]);
  }
  return out;
}
/** Codes in a paste, without duplicates. `invalid` is the first one not shaped like a code. */
export function parseVoucherCodes(text: string) {
  const codes = [...new Set(splitVoucherCodes(text))];
  return { codes, invalid: codes.find((code) => !isVoucherCode(code)) };
}
/** Saves text as a file (codes as TXT or JSON); nothing is kept in the browser. */
export function downloadText(name: string, text: string, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
