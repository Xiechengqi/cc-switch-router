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
};
export type VoucherAccess = {
  policy: VoucherPolicy;
  mintableUnits: string;
  remainingIssueMinor: number;
  outflowsOpen: boolean;
};
export type Card = {
  id: string;
  batchId: string;
  faceMinor: number;
  state: string;
  version: number;
  frozen: number;
  listingId: string | null;
  orderId: string | null;
  exportId: string | null;
};
export type ExportBatch = {
  id: string;
  state: "draft" | "active" | "void";
  quantity: number;
  totalMinor: number;
  expiresAt: string;
  createdAt: string;
  activatedAt: string | null;
  faces: { faceMinor: number; quantity: number }[];
};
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
/** What the caller holds of one face value, per state (`held` and `listed` exclude frozen cards). */
export type VoucherInventoryRow = {
  faceMinor: number;
  held: number;
  listed: number;
  locked: number;
  draft: number;
  frozen: number;
};
export type Terms = VoucherPayment & { priceMinor: number };
/** Why buyers cannot see a listing of yours; null when they can. */
export type ListingHiddenReason = "empty" | "closed" | "unverified" | "suspended" | "overdue";
export type Listing = Pick<Terms, "priceMinor" | "currency" | "method"> & {
  id: string;
  faceMinor: number;
  stock: number;
  sellerTag: string;
  version: number;
  /** In the market: the viewer's own listing (shown, never buyable). */
  mine?: boolean;
  /** Own listings only. */
  hiddenReason?: ListingHiddenReason | null;
};
export type Order = {
  id: string;
  faceMinor: number;
  quantity: number;
  priceMinor: number;
  currency: string;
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
export type PublicVoucherMarket = VoucherPage<Listing> & { trading: boolean; paymentMinutes: number };
export type Receipt = {
  id: string;
  replayed?: boolean;
  creditedMinor?: number;
  /** `savePayment`: listings delisted because the currency changed. */
  delisted?: number;
  codes?: { faceMinor: number; code: string }[];
  token?: string;
  expiresAt?: string;
};
export type Overview = {
  issuedMinor: number;
  redeemedMinor: number;
  outstandingMinor: number;
  frozenMinor: number;
  sales: { currency: string; agreedMinor: string }[];
};
export type VoucherCommand =
  | { action: "issue"; faceMinor: number; quantity: number }
  | { action: "redeemCard"; cardId: string }
  | { action: "redeemHeld"; faceMinor: number; quantity: number }
  | { action: "redeemCode"; code: string }
  | { action: "prepareExport"; faceMinor: number; quantity: number }
  | { action: "activateExport"; exportId: string; token: string }
  | { action: "cancelExport"; exportId: string }
  | { action: "savePayment"; version: number; payment: VoucherPayment }
  | {
      action: "publish";
      faceMinor: number;
      quantity: number;
      priceMinor: number;
      /** The payment setup's currency the price was entered in. */
      currency: "USD" | "CNY";
    }
  | {
      action: "reprice";
      listingId: string;
      version: number;
      priceMinor: number;
    }
  | { action: "delist"; listingId: string; version: number }
  | { action: "restock"; listingId: string; version: number; quantity: number }
  | { action: "withdraw"; listingId: string; version: number; quantity: number }
  | { action: "buy"; listingId: string; version: number; quantity: number }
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
  if (
    (command?.action === "redeemCode" || command?.action === "redeemCard") &&
    !voucherFaces.some((face) => face === value.creditedMinor)
  )
    throw new Error("Missing redemption amount. Retry to check the receipt.");
  if (
    command?.action === "redeemHeld" &&
    (!Number.isSafeInteger(value.creditedMinor) ||
      value.creditedMinor !== command.faceMinor * command.quantity)
  )
    throw new Error("Missing redemption amount. Retry to check the receipt.");
  if (
    command?.action === "prepareExport" &&
    !value.replayed &&
    (!Array.isArray(value.codes) ||
      value.codes.length !== command.quantity ||
      !Number.isFinite(Date.parse(value.expiresAt || "")) ||
      !value.codes.every(
        (v) => v && voucherFaces.some((f) => f === v.faceMinor) && /^VC-[A-F0-9]{48}$/.test(v.code),
      ) ||
      !/^ACK-[A-F0-9]{48}$/.test(value.token || ""))
  )
    throw new Error("Incomplete export receipt. Check the inactive draft before continuing.");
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
    view === "inventory" &&
    (!Array.isArray(data.items) ||
      !data.items.every((row: VoucherInventoryRow) =>
        voucherFaces.some((face) => face === row?.faceMinor),
      ))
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
 */
export async function voucherPublicListings(face = 0, before = ""): Promise<PublicVoucherMarket> {
  const query = new URLSearchParams();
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
    !Number.isSafeInteger(data.paymentMinutes)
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
/** A face value: whole dollars without cents (`$10`). */
export function faceLabel(minor: number) {
  return minor % 100 === 0
    ? `$${(minor / 100).toLocaleString("en-US")}`
    : money(minor);
}
export function downloadCodes(codes: string[], id: string) {
  const url = URL.createObjectURL(new Blob([codes.join("\n") + "\n"], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "vouchers-" + id + ".txt";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
