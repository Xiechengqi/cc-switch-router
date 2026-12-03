const UNITS_PER_DOLLAR = 8_640_000n;

export function formatWalletUnitsAsCny(raw: string, rateMicros: number, locale = "en-US") {
  const units = BigInt(raw);
  const scaled = units * BigInt(rateMicros);
  const converted = scaled >= 0n
    ? (scaled + 500_000n) / 1_000_000n
    : (scaled - 500_000n) / 1_000_000n;
  return `≈${formatWalletUnits(converted.toString(), "¥", locale)}`;
}

export function formatWalletUnits(raw: string, currencySymbol = "$", locale = "en-US") {
  const units = BigInt(raw);
  const negative = units < 0n;
  const absolute = negative ? -units : units;
  const whole = absolute / UNITS_PER_DOLLAR;
  const remainder = absolute % UNITS_PER_DOLLAR;
  const millionths = remainder * 1_000_000n / UNITS_PER_DOLLAR;
  const fraction = millionths.toString().padStart(6, "0").replace(/0+$/, "");
  const decimals = fraction.length < 2 ? fraction.padEnd(2, "0") : fraction;
  if (whole === 0n && remainder > 0n && millionths === 0n) {
    return `${negative ? "−" : ""}<${currencySymbol}0.000001`;
  }
  return `${negative ? "−" : ""}${currencySymbol}${whole.toLocaleString(locale)}.${decimals}`;
}

export function parseUsdMinor(raw: string): number | null {
  const value = raw.trim();
  if (!/^(?:0|[1-9]\d{0,3})(?:\.\d{1,2})?$/.test(value)) return null;
  const [dollars, fraction = ""] = value.split(".");
  const minor = Number(dollars) * 100 + Number(fraction.padEnd(2, "0"));
  return minor >= 100 && minor <= 100_000 ? minor : null;
}

export function parseNonNegativeUsdMinor(raw: string): number | null {
  const value = raw.trim();
  if (!/^(?:0|[1-9]\d{0,12})(?:\.\d{1,2})?$/.test(value)) return null;
  const [dollars, fraction = ""] = value.split(".");
  const minor = BigInt(dollars) * 100n + BigInt(fraction.padEnd(2, "0") || "0");
  return minor <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(minor) : null;
}

export function safeCheckoutUrl(raw: string | null) {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (raw.includes("\\") || /\s/.test(raw)
      || url.origin !== "https://www.dujiaopay.com"
      || !/^\/checkout\/[A-Za-z0-9_-]+$/.test(url.pathname)
      || url.username || url.password || raw.includes("?") || raw.includes("#")) return null;
    return url.href;
  } catch {
    return null;
  }
}

// Omitted status is only for a freshly created order; null means a history
// lookup could not confirm that the checkout is still payable.
export function payableCheckoutUrl(status: string, raw: string | null, gatewayStatus?: string | null, abandoned = false) {
  if (abandoned || status !== "pending" || (gatewayStatus !== undefined && !["awaiting_payment", "pending"].includes(gatewayStatus ?? ""))) return null;
  return safeCheckoutUrl(raw);
}

export function verifiedPayableCheckoutUrl(
  status: string,
  raw: string | null,
  gateway: { gatewayStatus: string; canPay: boolean; selectionDeadline: string | null; expiresAt: string | null } | null | undefined,
  abandoned = false,
  nowMs = Date.now(),
) {
  if (!gateway?.canPay) return null;
  const deadline = gateway.gatewayStatus === "awaiting_payment" ? gateway.selectionDeadline : gateway.expiresAt;
  if (deadline) {
    const deadlineMs = Date.parse(deadline);
    if (!Number.isFinite(deadlineMs) || deadlineMs <= nowMs) return null;
  }
  return payableCheckoutUrl(status, raw, gateway.gatewayStatus, abandoned);
}

export function walletTopupCheckoutHref(orderId: string) {
  return `/wallet-checkout/?topup=${encodeURIComponent(orderId)}`;
}

export function shouldResetTopupIdempotency(order: {
  status: string;
  checkoutUrl: string | null;
  buyerAbandonedAt: string | null;
}) {
  return !!order.buyerAbandonedAt
    || ["credited", "review_required", "expired", "cancelled", "verifying"].includes(order.status)
    || (order.status === "pending" && !order.checkoutUrl);
}

export function topupDisplayStatus(status: string, gatewayStatus?: string | null, abandoned = false) {
  if (abandoned && status === "pending" && (!gatewayStatus || ["awaiting_payment", "pending"].includes(gatewayStatus))) return "buyer_abandoned";
  if (status !== "pending" || !gatewayStatus) return status;
  if (gatewayStatus === "awaiting_payment") return "awaiting_payment";
  if (gatewayStatus === "pending") return "gateway_pending";
  if (gatewayStatus === "confirming") return "gateway_confirming";
  if (gatewayStatus === "paid") return "gateway_paid";
  if (["canceled", "cancelled"].includes(gatewayStatus)) return "gateway_canceled";
  if (gatewayStatus === "expired") return "gateway_expired";
  return "gateway_unknown";
}

export function topupCancelAction(
  status: string,
  gateway: { canCancel: boolean; canAbandon: boolean } | null,
  abandoned = false,
): "gateway_cancel" | "abandon" | "unavailable" {
  if (status !== "pending" || !gateway) return "unavailable";
  if (gateway.canCancel) return "gateway_cancel";
  if (gateway.canAbandon && !abandoned) return "abandon";
  return "unavailable";
}

export function topupAutoCheckCountdown(autoCloseAt: string | null, nowMs: number) {
  if (!autoCloseAt) return null;
  const deadlineMs = Date.parse(autoCloseAt);
  if (!Number.isFinite(deadlineMs) || !Number.isFinite(nowMs)) return null;
  const remainingSeconds = Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000));
  return {
    remainingSeconds,
    phase: remainingSeconds === 0 ? "checking" as const
      : remainingSeconds <= 300 ? "soon" as const : "active" as const,
  };
}

export function formatTopupCountdown(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  return `${String(minutes).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
}

export function safeMarketReturnPath(raw: string | null): string | null {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return null;
  try {
    const url = new URL(raw, "https://router.invalid");
    if (url.origin !== "https://router.invalid") return null;
    if (url.pathname === "/") {
      const keys = [...url.searchParams.keys()];
      if (!url.searchParams.has("marketShare") || keys.some(key => !["marketShare", "seatId", "subscriptionId"].includes(key))) return null;
      for (const key of keys) {
        const values = url.searchParams.getAll(key);
        if (values.length !== 1 || !/^[A-Za-z0-9_-]{1,256}$/.test(values[0])) return null;
      }
    } else if (url.pathname !== "/share-market/" && url.pathname !== "/client-market/") return null;
    return `${url.pathname}${url.search}`;
  } catch {
    return null;
  }
}

/** Fixed top-up range in US cents; the server enforces the same rule. */
export const MIN_TOPUP_MINOR = 100;
export const MAX_TOPUP_MINOR = 100_000;

/** A shortfall in ledger units, rounded up to whole cents. */
export function shortfallMinor(shortfallUnits: string): number {
  const shortfall = BigInt(shortfallUnits);
  if (shortfall <= 0n) return 0;
  const minor = (shortfall + 86_399n) / 86_400n;
  return minor > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(minor);
}

/**
 * The top-up amount (dollars, two decimals) to suggest for a shortfall: the
 * shortfall rounded up to cents, but never below the fixed minimum top-up.
 */
export function suggestedTopupAmount(shortfallUnits: string): string | null {
  const minor = shortfallMinor(shortfallUnits);
  if (minor <= 0) return null;
  const capped = Math.min(MAX_TOPUP_MINOR, Math.max(MIN_TOPUP_MINOR, minor));
  return (capped / 100).toFixed(2);
}

/**
 * Ledger units shown as whole cents (`$0.91`), rounding up — for amounts a
 * person needs to pay or still lacks. Exact amounts belong in the ledger.
 */
export function formatUnitsCentsUp(raw: string, currencySymbol = "$", locale = "en-US"): string {
  const units = BigInt(raw);
  const negative = units < 0n;
  const absolute = negative ? -units : units;
  const cents = (absolute + 86_399n) / 86_400n;
  const whole = cents / 100n;
  return `${negative ? "−" : ""}${currencySymbol}${whole.toLocaleString(locale)}.${(cents % 100n).toString().padStart(2, "0")}`;
}

/** Ledger units shown as whole cents, rounding down — for balances a person has. */
export function formatUnitsCentsDown(raw: string, currencySymbol = "$", locale = "en-US"): string {
  const units = BigInt(raw);
  const negative = units < 0n;
  const absolute = negative ? -units : units;
  const cents = negative ? (absolute + 86_399n) / 86_400n : absolute / 86_400n;
  const whole = cents / 100n;
  return `${negative ? "−" : ""}${currencySymbol}${whole.toLocaleString(locale)}.${(cents % 100n).toString().padStart(2, "0")}`;
}

export function walletTopupHref(shortfallUnits: string, returnTo: string): string {
  const params = new URLSearchParams();
  const amount = suggestedTopupAmount(shortfallUnits);
  if (amount) params.set("amount", amount);
  const path = safeMarketReturnPath(returnTo);
  if (path) params.set("returnTo", path);
  const query = params.toString();
  return `/account/wallet/${query ? `?${query}` : ""}`;
}

export const TOPUP_PRESET_MINOR = [100, 500, 1_000, 5_000, 10_000] as const;
/** Preselected top-up credit (US cents) until the buyer picks their own amount. */
export const DEFAULT_TOPUP_MINOR = 100;
const DEFAULT_TOPUP_MIN_MINOR = 100;
const DEFAULT_TOPUP_MAX_MINOR = 100_000;

/** Only server-provided principal bounds are valid input bounds. Maintenance
 * fees are additional; missing, empty or malformed ranges fail closed. */
export function topupBounds(channel: { minCreditMinor?: unknown; maxCreditMinor?: unknown } | null | undefined) {
  const min = channel?.minCreditMinor;
  const max = channel?.maxCreditMinor;
  if (typeof min !== "number" || typeof max !== "number"
    || !Number.isSafeInteger(min) || !Number.isSafeInteger(max)
    || min < DEFAULT_TOPUP_MIN_MINOR || max > DEFAULT_TOPUP_MAX_MINOR || min > max) return null;
  return { min, max };
}

/** Parses a dollar amount (≤2 decimals) and checks it against channel bounds. */
export function parseTopupMinor(raw: string, bounds: { min: number; max: number }): number | null {
  const value = raw.trim().replace(/^\$/, "");
  if (!/^(?:0|[1-9]\d{0,6})(?:\.\d{1,2})?$/.test(value)) return null;
  const [dollars, fraction = ""] = value.split(".");
  const minor = Number(dollars) * 100 + Number(fraction.padEnd(2, "0"));
  return minor >= bounds.min && minor <= bounds.max ? minor : null;
}

export function formatMinorUsd(minor: number) {
  const whole = Math.trunc(Math.abs(minor) / 100);
  const cents = Math.abs(minor) % 100;
  return `${minor < 0 ? "−" : ""}$${whole.toLocaleString("en-US")}.${String(cents).padStart(2, "0")}`;
}
