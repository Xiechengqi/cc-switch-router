import { authFetch, readAuthState } from "./auth";
import { parseJson } from "./api";
import type { ShareUserPolicy, ShareUserGrant, ShareUserValueUsageInitializationMap } from "./types";
import type { valueQuotaMessagesEn } from "./share-value-quota-messages";
import { sharePolicyFingerprint } from "./share-settings";
import { sameLoginContext } from "./password-auth";

export type ValueQuotaMessageKey = keyof typeof valueQuotaMessagesEn;
type ValueQuotaT = (key: ValueQuotaMessageKey, values?: Record<string, string | number>) => string;

/** 1,000,000,000 USD, the domain upper bound shared with the Rust validator. */
export const USD_LIMIT_MAX_MICROS = 1_000_000_000_000_000n;
export type UsdAmountError = "empty" | "format" | "too_many_decimals" | "too_small" | "too_large";
export type UsdAmountParse = { ok: true; micros: string } | { ok: false; error: UsdAmountError };

/**
 * Lenient for people, exact for the wire: accepts `$10.00`, `US$ 1,250.5`,
 * ` 10`, `.5`, `05` and `10.`, but never a sign, an exponent, misgrouped
 * thousands separators or more than six decimals. BigInt only.
 */
export function parseUsdLimit(input: string, { allowZero = false }: { allowZero?: boolean } = {}): UsdAmountParse {
  let text = input.trim();
  if (!text) return { ok: false, error: "empty" };
  const symbol = /^(?:US\$|\$)\s*/i.exec(text);
  if (symbol) text = text.slice(symbol[0].length);
  if (!text) return { ok: false, error: "empty" };
  const match = /^(\d{1,3}(?:,\d{3})+|\d*)(?:\.(\d*))?$/.exec(text);
  if (!match || (!match[1] && !match[2])) return { ok: false, error: "format" };
  const fraction = match[2] ?? "";
  if (fraction.length > 6) return { ok: false, error: "too_many_decimals" };
  const whole = match[1].replaceAll(",", "") || "0";
  const micros = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
  if (micros === 0n && !allowZero) return { ok: false, error: "too_small" };
  if (micros > USD_LIMIT_MAX_MICROS) return { ok: false, error: "too_large" };
  return { ok: true, micros: String(micros) };
}
export function usdLimitToMicros(input: string): string | undefined {
  const parsed = parseUsdLimit(input);
  return parsed.ok ? parsed.micros : undefined;
}
export function usdAmountErrorKey(error: UsdAmountError): ValueQuotaMessageKey {
  return `dashboard.userLimit.value.amountError.${error}`;
}
export function microsToUsdInput(input: string): string {
  if (!/^(0|[1-9]\d*)$/.test(input)) return "";
  const n = BigInt(input);
  const fraction = String(n % 1_000_000n).padStart(6, "0").replace(/0+$/, "");
  return String(n / 1_000_000n) + (fraction ? "." + fraction : "");
}
const grouped = (whole: bigint) => whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
/** Limits read as `US$10`, `US$10.50`, `US$1,000`. */
export function formatUsdLimit(micros: string | null | undefined): string {
  if (!micros || !/^(0|[1-9]\d*)$/.test(micros)) return "—";
  const n = BigInt(micros);
  const fraction = String(n % 1_000_000n).padStart(6, "0").replace(/0+$/, "");
  return "US$" + grouped(n / 1_000_000n) + (fraction ? "." + fraction.padEnd(2, "0") : "");
}
/** Usage keeps at least cents and never rounds a tiny positive amount to zero. */
export function formatQuotaPicos(input: string | null | undefined): string {
  if (!input || !/^(0|[1-9]\d*)$/.test(input)) return "—";
  const n = BigInt(input), scale = 1_000_000_000_000n;
  if (n > 0n && n < 1_000_000n) return "< US$0.000001";
  const fraction = String(n % scale / 1_000_000n).padStart(6, "0").replace(/0+$/, "").padEnd(2, "0");
  return "US$" + grouped(n / scale) + "." + fraction;
}
export function valueQuotaAvailability(usedPicos?: string | null, limitMicros?: string | null) {
  if (!usedPicos || !limitMicros || !/^(0|[1-9]\d{0,38})$/.test(usedPicos) || !/^[1-9]\d{0,15}$/.test(limitMicros)) return undefined;
  const used = BigInt(usedPicos), limit = BigInt(limitMicros) * 1_000_000n;
  return {remainingPicos: (used >= limit ? 0n : limit-used).toString(), exhausted: used >= limit, nearLimit: used*5n >= limit*4n,
    /** Basis points, capped at 100%, for a progress bar. */
    basisPoints: Number(used >= limit ? 10_000n : used * 10_000n / limit)};
}
/** Dates in USD quota lines follow the app locale, not the browser default. */
export function formatQuotaTime(ms: number | null | undefined, locale: string, style: "short" | "full" = "full") {
  const date = new Date(ms ?? Number.NaN);
  if (!Number.isFinite(date.getTime())) return "—";
  const tag = locale === "zh-CN" ? "zh-CN" : "en-US";
  return style === "short"
    ? date.toLocaleString(tag, {month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"})
    : date.toLocaleString(tag);
}
export type ValueMeteringStatus = "observed" | "conservative" | "pending" | "blocked" | "unavailable" | "scheduled";
export type ValueQuotaStatus = {
  email: string; policyEpoch: string; windowId: string; windowStartsAtMs: number; resetsAtMs?: number | null;
  meteredFromMs: number; activePricingRevision: string; usagePricingRevisionsDigest: string; usageWatermark: number;
  limitUsdMicros?: string | null; usedPicos: string; pendingRiskPicos: string; meteringStatus: string; syncedAtMs: number;
  observedPicos: string; manualOffsetPicos: string;
  /** Present on self-contained rows while a USD policy waits for its next window. */
  pendingLimitUsdMicros?: string | null; pendingEffectiveFromMs?: number | null;
  tokenPeriod?: string | null; pendingTokenPeriod?: string | null;
  /** Why the window is not plainly observed, e.g. on `unavailable` rows. */
  reasonCode?: string | null;
  /** Attempts in this window metered at $0 because no price applied (older Servers omit these). */
  unpricedRequests?: number; unpricedTokens?: number; unpricedModels?: string[];
};
/** A per-user failure returned in place of a status row (e.g. by a correction). */
export type ValueStatusRowError = {email: string; code: string};

/**
 * Status rows and per-row errors, apart. An error row (`{email, error:{code}}`)
 * must never replace the last good status of that user.
 */
export function splitValueStatusRows(items: unknown): {items: ValueQuotaStatus[]; errors: ValueStatusRowError[]} {
  const errors: ValueStatusRowError[] = [];
  if (Array.isArray(items)) for (const item of items) {
    const raw = item as Record<string, unknown> | null;
    if (!raw || typeof raw !== "object" || typeof raw.email !== "string" || raw.error == null) continue;
    const error = raw.error as {code?: unknown};
    errors.push({email: raw.email.trim().toLowerCase(), code: typeof error === "object" && typeof error.code === "string" ? error.code : "failed"});
  }
  return {items: normalizeValueStatuses(items), errors};
}
/** Accept `syncedAt` as an alias and drop rows that cannot be attributed or carry an error. */
export function normalizeValueStatuses(items: unknown): ValueQuotaStatus[] {
  if (!Array.isArray(items)) return [];
  return items.flatMap(item => {
    if (!item || typeof item !== "object") return [];
    const raw = item as Record<string, unknown>;
    if (typeof raw.email !== "string" || raw.error != null) return [];
    const synced = typeof raw.syncedAtMs === "number" ? raw.syncedAtMs : typeof raw.syncedAt === "number" ? raw.syncedAt
      : typeof raw.syncedAt === "string" && Number.isFinite(Date.parse(raw.syncedAt)) ? Date.parse(raw.syncedAt) : 0;
    return [{...(raw as unknown as ValueQuotaStatus), email: raw.email.trim().toLowerCase(), syncedAtMs: synced}];
  });
}

export const VALUE_PREVIEW_REASON_CODES = ["ready", "scheduled_next_window", "metered_from_now", "unverified_surface",
  "pricing_unavailable", "storage_unavailable", "router_upgrade_required", "blocked_needs_reconcile", "invalid_policy", "resource_upgrade_required", "history_incomplete", "history_preparing", "pending_evidence_missing", "conversion_upgrade_required"] as const;
export type ValuePreviewReasonCode = typeof VALUE_PREVIEW_REASON_CODES[number];
const BLOCKING_REASONS: ReadonlySet<string> = new Set(VALUE_PREVIEW_REASON_CODES.slice(3));
export function knownReasonCode(code: unknown): ValuePreviewReasonCode | undefined {
  return VALUE_PREVIEW_REASON_CODES.find(known => known === code);
}
export type ValuePreviewRow = {
  conversionRequired?: boolean; conversionCredential?: string; credentialExpiresAtMs?: number; calibrationRequired?: boolean;
  sourceUnit?: "tokens" | "usdEquivalent"; targetUnit?: "tokens" | "usdEquivalent";
  tokenLimit?: number | null; limitUsdMicros?: string | null; observedTokens?: number; effectiveTokens?: number; pendingTokens?: number; remainingTokens?: number | null; pendingRiskPicos?: string; remainingPicos?: string | null;
  coverage?: { status?: {meteringStatus: string; observedPicos: string}; complete: boolean; missingFacts: number; evidenceTokens: number; evidenceRequests: number; pricingBasis?: string; preparationState?: string; processed?: number;
    /** Requests carried over at $0 because their model has no price; never a blocker on their own. */
    unpricedFacts?: number; unpricedTokens?: number; unpricedModels?: string[] };email: string; usedPicos?: string | null; effectiveFromMs: number; meteredFromMs: number;
  windowId?: string; canInitializeUsage?: boolean;
  reason?: string | null; reasonCode?: string | null; ready?: boolean | null};
/** A requested policy the Server rejected outright (bad amount, period, user…). */
export type ValuePreviewInvalidRow = {email: string; reasonCode?: string | null; reason?: string | null};
export type ValueQuotaPreview = {
  ready: boolean;
  invalidRows?: ValuePreviewInvalidRow[]; reason?: string | null; reasonCode?: string | null; activePricingRevision?: string | null; configRevision: number;
  capabilityReady?: boolean;
  checks?: ValueReadinessCheck[];
  pricing?: {publishedRevision: string | null; effectiveFromMs: number | null; acknowledgedAtMs: number | null; version: number;
    activation?: {activePricingRevision?: string; confirmedAtMs?: number; current: boolean}; publication?: {state: string}};
  rows: ValuePreviewRow[];
};
export type ValueRowOutcome = "scheduled" | "meteredFromNow" | "ready" | "blocked";
/** Old Servers send no reason code; fall back to the window times they always sent. */
export function valuePreviewRowOutcome(row: ValuePreviewRow, now = Date.now()): ValueRowOutcome {
  const code = row.reasonCode ?? undefined;
  if (row.ready === false || (code && BLOCKING_REASONS.has(code))) return "blocked";
  if (code === "scheduled_next_window") return "scheduled";
  if (code === "metered_from_now") return "meteredFromNow";
  if (code === "ready") return "ready";
  if (code) return "blocked";
  return row.effectiveFromMs > now + 5_000 ? "scheduled" : "ready";
}
/** A scheduled start or carried-over usage must be seen before it is applied. */
export function valuePreviewNeedsAcknowledgement(preview: ValueQuotaPreview | undefined, now = Date.now()) {
  return !!preview?.rows.some(row => {
    const outcome = valuePreviewRowOutcome(row, now);
    return outcome === "scheduled" || (outcome !== "blocked" && !!row.usedPicos && /^[1-9]\d*$/.test(row.usedPicos));
  });
}
export type ValueQuotaMessage = {key: ValueQuotaMessageKey; values?: Record<string, string | number>} | {raw: string};
function reasonMessage(code: string | null | undefined, reason: string | null | undefined): ValueQuotaMessage {
  const known = knownReasonCode(code);
  if (known) return {key: `dashboard.userLimit.value.reason.${known}`};
  return reason?.trim() ? {raw: reason.trim()} : {key: "dashboard.userLimit.value.notReady"};
}
/** The first reason that keeps this preview from being applied, translated per row when possible. */
export function valuePreviewBlocker(preview: ValueQuotaPreview, now = Date.now()): {email?: string; message: ValueQuotaMessage} | undefined {
  const invalid = preview.invalidRows?.[0];
  if (invalid) return {email: invalid.email, message: reasonMessage(invalid.reasonCode ?? "invalid_policy", invalid.reason)};
  const row = preview.rows.find(item => valuePreviewRowOutcome(item, now) === "blocked");
  if (row) return {email: row.email, message: reasonMessage(row.reasonCode, row.reason)};
  if (!preview.ready) return {message: preview.capabilityReady === false && !preview.reasonCode
    ? {key: "dashboard.userLimit.value.notReady"} : reasonMessage(preview.reasonCode, preview.reason)};
  return undefined;
}
/** Usage counted at $0 for want of a price, summed over the given counts; undefined when there is none. */
export type UnpricedUsage = {requests: number; tokens: number; models: string[]};
const positiveCount = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
const modelNames = (value: unknown) => Array.isArray(value) ? value.filter((name): name is string => typeof name === "string" && !!name.trim()) : [];
function unpricedUsage(parts: {requests?: unknown; tokens?: unknown; models?: unknown}[]): UnpricedUsage | undefined {
  let requests = 0, tokens = 0;
  const models = new Set<string>();
  for (const part of parts) {
    const count = positiveCount(part.requests);
    if (!count) continue;
    requests += count; tokens += positiveCount(part.tokens);
    for (const name of modelNames(part.models)) models.add(name);
  }
  return requests ? {requests, tokens, models: [...models].sort()} : undefined;
}
/** A window's $0 usage: the status still counts it, the badge only explains it. */
export function valueStatusUnpriced(status: ValueQuotaStatus | undefined): UnpricedUsage | undefined {
  return status ? unpricedUsage([{requests: status.unpricedRequests, tokens: status.unpricedTokens, models: status.unpricedModels}]) : undefined;
}
/** $0 carry-over across the preview rows that will apply; blocked rows say why on their own. */
export function valuePreviewUnpriced(rows: readonly ValuePreviewRow[], now = Date.now()): UnpricedUsage | undefined {
  return unpricedUsage(rows.filter(row => valuePreviewRowOutcome(row, now) !== "blocked")
    .map(row => ({requests: row.coverage?.unpricedFacts, tokens: row.coverage?.unpricedTokens, models: row.coverage?.unpricedModels})));
}
/** Why a status row is not plainly observed; nothing for confirmed usage. */
export function valueStatusReason(status: ValueQuotaStatus | undefined): ValueQuotaMessage | undefined {
  const code = status?.reasonCode?.trim();
  if (!status || !code || valueMeteringState(status) === "observed") return undefined;
  if (knownReasonCode(code)) return {key: `dashboard.userLimit.value.reason.${knownReasonCode(code)!}`};
  if (code === "price_unavailable") return {key: "dashboard.userLimit.value.reason.pricing_unavailable"};
  return {raw: code};
}
export function renderValueQuotaMessage(message: ValueQuotaMessage, t: ValueQuotaT) {
  return "raw" in message ? message.raw : t(message.key, message.values);
}

export type ValueReadinessCheck = {code: string; ready: boolean; state?: string; app?: string; providerId?: string; profileId?: string | null; driverId?: string | null;
  model?: string; scope?: string; reasonCode?: string; effectiveFromMs?: number | null;
  /** The `code` of another check this one only waits on, e.g. an unacknowledged tariff waiting on an unpublished one. */
  blockedBy?: string | null};
/** Why a model's usage has no price. Owner-managed quotas meter it at $0; Market seats block on it. */
export const UNPRICED_REASON_CODES = ["model_unpriced", "model_unresolved", "tier_unpriced", "resource_unpriced", "tariff_not_effective"] as const;
export type UnpricedReasonCode = typeof UNPRICED_REASON_CODES[number];
export function knownUnpricedReason(code: unknown): UnpricedReasonCode | undefined {
  return UNPRICED_REASON_CODES.find(known => known === code);
}
/** Passed checks that still warn: usage of that model counts as $0 until it is priced. */
export function valueReadinessWarnings(checks: readonly ValueReadinessCheck[] | null | undefined): ValueReadinessCheck[] {
  return (checks ?? []).filter(check => check.ready === true && check.state === "unpriced");
}
/** The specific sentence for a check whose reason names a missing price, blocking or not. */
export function valueReadinessReasonKey(check: ValueReadinessCheck): ValueQuotaMessageKey | undefined {
  const reason = knownUnpricedReason(check.reasonCode);
  if (!reason) return undefined;
  return check.ready === true ? `dashboard.userLimit.value.unpriced.reason.${reason}` : `dashboard.userLimit.value.readiness.${reason}`;
}
/** Most fundamental first: what an operator should fix before anything else. */
export const VALUE_READINESS_ORDER = ["router_protocol", "sqlite_authority", "metering_storage", "tariff_published",
  "acknowledged_tariff", "resource_metering", "text_surface", "model_price_coverage"] as const;
export type ValueReadinessCode = typeof VALUE_READINESS_ORDER[number];
export function knownReadinessCode(code: unknown): ValueReadinessCode | undefined {
  return VALUE_READINESS_ORDER.find(known => known === code);
}
/** A failed check, and the failed root it ultimately waits on when it is only a consequence. */
export type ValueReadinessItem = {check: ValueReadinessCheck; waitingOn?: string};
const readinessRank = (code: string) => {
  const index = VALUE_READINESS_ORDER.indexOf(code as ValueReadinessCode);
  return index < 0 ? VALUE_READINESS_ORDER.length : index;
};
/**
 * Every failed check, roots first, each group in priority order (unknown codes
 * last, otherwise as sent). A check is a root unless its `blockedBy` names
 * another failed check; a consequence points at the root at the end of that
 * chain. A blocker cycle has no root to point at, so its checks count as roots.
 */
export function valueReadinessItems(checks: readonly ValueReadinessCheck[] | null | undefined): ValueReadinessItem[] {
  const failed = (checks ?? []).filter(check => check.ready !== true);
  const failedCodes = new Set(failed.map(check => check.code));
  const blocker = new Map(failed.map(check => [check.code, check.blockedBy ?? undefined]));
  const items = failed.map((check, index) => {
    let at = check.code, next = check.blockedBy ?? undefined;
    const seen = new Set([at]);
    while (next && next !== at && failedCodes.has(next) && !seen.has(next)) { seen.add(next); at = next; next = blocker.get(at); }
    const cycle = !!next && next !== at && failedCodes.has(next);
    return {item: cycle || at === check.code ? {check} : {check, waitingOn: at}, index};
  });
  return items.sort((a, b) => Number(!!a.item.waitingOn) - Number(!!b.item.waitingOn)
    || readinessRank(a.item.check.code) - readinessRank(b.item.check.code) || a.index - b.index).map(({item}) => item);
}
/** Failed checks that are causes rather than consequences, most fundamental first. */
export function valueReadinessRoots(checks: readonly ValueReadinessCheck[] | null | undefined): ValueReadinessCheck[] {
  return valueReadinessItems(checks).filter(item => !item.waitingOn).map(item => item.check);
}
/**
 * The one-line summary: the first root, and how many other kinds of root
 * remain (several unverified bindings are one kind of problem, not several).
 */
export function valueReadinessSummary(checks: readonly ValueReadinessCheck[] | null | undefined): {root?: ValueReadinessCheck; more: number} {
  const roots = valueReadinessRoots(checks);
  return {root: roots[0], more: Math.max(0, new Set(roots.map(check => check.code)).size - 1)};
}
export function valueCapabilityReady(preview: ValueQuotaPreview | undefined) {
  return preview?.capabilityReady === true && Array.isArray(preview.checks)
    && ["router_protocol", "sqlite_authority", "metering_storage", "acknowledged_tariff", "text_surface"]
      .every(code => preview.checks!.some(check => check.code === code))
    && preview.checks.length > 0 && preview.checks.every(check => check.ready === true);
}
/** A real Error, so callers never render "[object Object]". */
export class ValueQuotaClientError extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.name = "ValueQuotaClientError"; this.code = code; }
}
export type ValueReadinessError = "conflict"|"offline"|"timeout"|"upgrade"|"controlAuth"|"invalidResponse"|"failed";
export function valueReadinessError(error: unknown):ValueReadinessError {
  const candidate = error as {code?: string; status?: number; details?: {readinessCode?: string}};
  if (candidate?.code === "quota_revision_conflict" || candidate?.status === 409) return "conflict";
  const code = candidate?.details?.readinessCode ?? candidate?.code;
  const codes = {quota_server_offline:"offline",quota_server_timeout:"timeout",quota_server_upgrade_required:"upgrade",
    quota_control_unauthorized:"controlAuth",quota_server_invalid_response:"invalidResponse"} as const;
  return codes[code as keyof typeof codes] ?? "failed";
}
/** Every quota request failure becomes one translated sentence. */
export function valueQuotaErrorMessage(error: unknown): ValueQuotaMessage {
  const candidate = error as {code?: string; status?: number; details?: {readinessCode?: string; reasonCode?: string}};
  const code = candidate?.details?.reasonCode ?? candidate?.code;
  if (code === "quota_target_invalid") return {key: "dashboard.userLimit.value.error.targetInvalid"};
  if (code === "price_unavailable") return {key: "dashboard.userLimit.value.reason.pricing_unavailable"};
  if (code === "quota_unavailable" && !candidate?.details?.readinessCode) return {key: "dashboard.userLimit.value.error.unavailable"};
  if (code === "value_quota_not_active") return {key: "dashboard.userLimit.value.error.notActive"};
  const known = knownReasonCode(code);
  if (known) return {key: `dashboard.userLimit.value.reason.${known}`};
  return {key: `dashboard.userLimit.value.readiness.${valueReadinessError(error)}`};
}
export function compatibleValueStatus(items: ValueQuotaStatus[] | undefined, grant: ShareUserGrant | undefined) {
  if (!grant?.active || !grant.valueMetering) return undefined;
  return items?.find(item => item.email === grant.email.trim().toLowerCase()
    && item.policyEpoch === grant.valueMetering!.quotaPolicyEpoch
    && (item.limitUsdMicros ?? null) === (grant.policy.valueQuota?.limitUsdMicros ?? null));
}
export type ValueQuotaView = {
  /** The USD limit enforced now, with its authoritative status when synced. */
  enforced?: {limitMicros: string; status?: ValueQuotaStatus};
  /** A USD policy that starts later; the current policy stays enforced until then. */
  scheduled?: {limitMicros: string; effectiveFromMs: number};
};
const usdMicros = (value: unknown): value is string => typeof value === "string" && /^[1-9]\d*$/.test(value);
const scheduledPolicy = (grant: ShareUserGrant) => {
  const pending = grant.pendingValueQuota;
  return pending?.policy?.valueQuota && usdMicros(pending.policy.valueQuota.limitUsdMicros) && typeof pending.effectiveFromMs === "number"
    ? pending : undefined;
};
/**
 * The USD limit in force while a USD policy is scheduled. Server keeps sending
 * the real window status (with the pending fields alongside) as long as a USD
 * policy is enforced; without that row, a grant whose policy differs from the
 * schedule still names the enforced limit.
 */
function enforcedBeforeSchedule(grant: ShareUserGrant, pending: NonNullable<ShareUserGrant["pendingValueQuota"]>, statuses?: ValueQuotaStatus[]) {
  const key = grant.email.trim().toLowerCase();
  const live = statuses?.find(item => item.email === key && item.meteringStatus !== "scheduled" && usdMicros(item.limitUsdMicros)
    && (!grant.valueMetering || item.policyEpoch === grant.valueMetering.quotaPolicyEpoch));
  if (live) return {limitMicros: live.limitUsdMicros!, status: live};
  const quota = grant.policy.valueQuota;
  if (quota && usdMicros(quota.limitUsdMicros) && sharePolicyFingerprint(grant.policy) !== sharePolicyFingerprint(pending.policy)) {
    return {limitMicros: quota.limitUsdMicros};
  }
  return undefined;
}
/** What the grant itself says, for a row the status feed has not reported yet. */
function viewFromGrant(grant: ShareUserGrant, statuses?: ValueQuotaStatus[]): ValueQuotaView | undefined {
  const pending = scheduledPolicy(grant);
  if (pending) {
    const view: ValueQuotaView = {scheduled: {limitMicros: pending.policy.valueQuota!.limitUsdMicros, effectiveFromMs: pending.effectiveFromMs}};
    const enforced = enforcedBeforeSchedule(grant, pending, statuses);
    if (enforced) view.enforced = enforced;
    return view;
  }
  if (!grant.policy.valueQuota || !usdMicros(grant.policy.valueQuota.limitUsdMicros)) return undefined;
  return {enforced: {limitMicros: grant.policy.valueQuota.limitUsdMicros, status: compatibleValueStatus(statuses, grant)}};
}
/**
 * Owners read policy from grants and attach matching status. A grantee's rows
 * from `/v1/me/share-value-quotas` are self-contained and read alone; until
 * the first row arrives, the grantee's own grant still names the USD limit,
 * so a USD user never reads as "0 / ∞".
 */
export function valueQuotaView(grant: ShareUserGrant | undefined, email: string, statuses: ValueQuotaStatus[] | undefined,
  selfContained = false): ValueQuotaView | undefined {
  const key = email.trim().toLowerCase();
  if (selfContained) {
    const status = statuses?.find(item => item.email === key);
    const view: ValueQuotaView = {};
    if (status && usdMicros(status.limitUsdMicros)) view.enforced = {limitMicros: status.limitUsdMicros, status};
    if (status && usdMicros(status.pendingLimitUsdMicros) && typeof status.pendingEffectiveFromMs === "number") {
      view.scheduled = {limitMicros: status.pendingLimitUsdMicros, effectiveFromMs: status.pendingEffectiveFromMs};
    }
    if (view.enforced || view.scheduled) return view;
    if (!grant?.policy || grant.active === false) return undefined;
    const fallback = viewFromGrant(grant);
    if (fallback?.enforced) fallback.enforced = {limitMicros: fallback.enforced.limitMicros};
    return fallback;
  }
  if (!grant) return undefined;
  return viewFromGrant(grant, statuses);
}
export function mergeValueStatuses(previous: ValueQuotaStatus[], incoming: ValueQuotaStatus[]) {
  return incoming.map(item => {
    const old = previous.find(p => p.email === item.email && p.policyEpoch === item.policyEpoch);
    return old && (old.windowStartsAtMs > item.windowStartsAtMs
      || (old.windowId === item.windowId && old.usageWatermark > item.usageWatermark)) ? old : item;
  });
}
/** A mutation's rows replace only those users; everyone else keeps their row. */
export function upsertValueStatuses(previous: ValueQuotaStatus[], incoming: ValueQuotaStatus[]) {
  const emails = new Set(incoming.map(item => item.email));
  return [...previous.filter(item => !emails.has(item.email)), ...mergeValueStatuses(previous, incoming)];
}
export const VALUE_STATUS_STALE_MS = 180_000;
export function valueStatusTextKey(status: ValueQuotaStatus | undefined, now = Date.now()) {
  if (!status) return "dashboard.userLimit.value.unsynced";
  if (now - status.syncedAtMs > VALUE_STATUS_STALE_MS) return "dashboard.userLimit.value.stale";
  return `dashboard.userLimit.value.state.${valueMeteringState(status)}` as const;
}
export function valueMeteringState(status: ValueQuotaStatus): ValueMeteringStatus {
  const states = ["observed", "conservative", "pending", "blocked", "unavailable", "scheduled"] as const;
  return states.find(state => state === status.meteringStatus) ?? "unavailable";
}
export async function prepareQuotaHistory(shareId: string, expectedConfigRevision: number, emails: string[], signal?: AbortSignal) {
  return parseJson<{items: {email: string; preparation: {state: "preparing" | "complete"; processed: number}}[]}>(await authFetch(`/v1/shares/${encodeURIComponent(shareId)}/quota-history-prepare`, {
    method: "POST", headers: {"content-type": "application/json"}, signal,
    body: JSON.stringify({expectedConfigRevision, emails}),
  }));
}
export async function previewValueQuota(shareId: string, expectedConfigRevision: number, policies: Record<string, ShareUserPolicy> = {}, signal?: AbortSignal) {
  const result = await parseJson<ValueQuotaPreview>(await authFetch(`/v1/shares/${encodeURIComponent(shareId)}/value-quota-preview`, {
    method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({expectedConfigRevision,policies}),
    signal, cache: "no-store",
  }, readAuthState()));
  if (!result || typeof result.ready !== "boolean" || result.configRevision !== expectedConfigRevision || !Array.isArray(result.rows)
    || result.rows.some(row => !row || typeof row.email !== "string")
    || (result.invalidRows != null && (!Array.isArray(result.invalidRows) || result.invalidRows.some(row => !row || typeof row.email !== "string")))
    || (result.checks != null && (!Array.isArray(result.checks) || result.checks.some(c => !c || typeof c.code !== "string" || typeof c.ready !== "boolean")))) {
    throw new ValueQuotaClientError("quota_server_invalid_response");
  }
  return result;
}
export type QuotaModelCharge = {
  model: string; attempts: number; unconfirmedAttempts: number;
  confirmedPicos: string; legacyEstimatePicos: string; conservativePicos: string; partialPicos: string;
};
export type ChargeBreakdown = {stale: boolean; status: ValueQuotaStatus; rows: QuotaModelCharge[]};
export async function getQuotaBreakdown(share: string, email: string, signal: AbortSignal) {
  const result = await parseJson<ChargeBreakdown>(await authFetch(
    `/v1/shares/${encodeURIComponent(share)}/value-quota-breakdown?${new URLSearchParams({email})}`,
    {cache:"no-store",signal},
  ));
  const picos = (n: unknown) => typeof n === "string" && /^(0|[1-9]\d{0,38})$/.test(n);
  if (result?.status?.email !== email || !picos(result.status.usedPicos) || !picos(result.status.manualOffsetPicos)
    || !picos(result.status.pendingRiskPicos) || !Array.isArray(result.rows)
    || result.rows.some(row => !row || typeof row.model !== "string" || !Number.isSafeInteger(row.unconfirmedAttempts)
      || ![row.confirmedPicos, row.legacyEstimatePicos, row.conservativePicos, row.partialPicos].every(picos))) {
    throw new ValueQuotaClientError("quota_server_invalid_response");
  }
  return result;
}
export type LegacyCreditReview = {
  status?: ValueQuotaStatus;
  previewDigest: string; creditPicos: string; applied: boolean; hasMore: boolean;
  rows: { requestId: string; attemptId: string; model: string; beforePicos: string; afterPicos: string }[];
};
export async function reviewLegacyQuotaCredit(share: string, email: string, signal: AbortSignal,
  apply?: {previewDigest: string; reason: string}) {
  return parseJson<LegacyCreditReview>(await authFetch(
    `/v1/shares/${encodeURIComponent(share)}/legacy-quota-credit`, {
      method: "POST", headers: {"Content-Type": "application/json"}, cache: "no-store", signal,
      body: JSON.stringify({email, ...apply}),
    },
  ));
}
export async function getValueQuotaStatus(shareId: string, signal?: AbortSignal) {
  const result = await parseJson<{items: unknown}>(await authFetch(`/v1/shares/${encodeURIComponent(shareId)}/value-quota-status`, {signal}));
  return {items: normalizeValueStatuses(result?.items)};
}
export async function getMyValueQuotaStatus(shareId: string, signal?: AbortSignal) {
  const result = await parseJson<{items: unknown}>(await authFetch(`/v1/me/share-value-quotas?shareId=${encodeURIComponent(shareId)}`, {signal}));
  return {items: normalizeValueStatuses(result?.items)};
}
/**
 * A rental's realized value this paid period: rent against the API list-price
 * value of what the renter actually used. An estimate from Router request
 * logs; `partial` marks a lower bound.
 */
export type RentalValueUsage = {
  subscriptionId: string;
  periodStart?: string;
  periodEnd?: string;
  rentMicros?: string;
  valueUsedMicros?: string;
  pricedCoveragePercent: number;
  ratioBps?: number;
  partial: boolean;
  reason?: "trial" | "no_paid_period" | "no_usage" | string;
  pricingRevision: string;
  pricedAt: number;
};
export async function getRentalValueUsage(subscriptionId: string, signal?: AbortSignal) {
  return parseJson<RentalValueUsage>(await authFetch(
    `/v1/share-market/subscriptions/${encodeURIComponent(subscriptionId)}/value-usage`, {signal, cache: "no-store"}));
}

/** Why a Share cannot sell a USD-equivalent seat quota right now, if it cannot. */
export type MarketValueQuotaReadiness = {ready: boolean; valueTrialReady?: boolean; resourceReady?: boolean; reason?: string; checks?: ValueReadinessCheck[]};
/** Bounded structured facts only; never render an arbitrary upstream message. */
export function parseMarketValueReadiness(raw: unknown): MarketValueQuotaReadiness {
  const invalid = () => new ValueQuotaClientError("quota_server_invalid_response");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalid();
  const value = raw as Record<string, unknown>;
  if (typeof value.ready !== "boolean") throw invalid();
  let checks: ValueReadinessCheck[] | undefined;
  let unpricedBlocker: ValueReadinessCheck | undefined;
  if (value.checks != null) {
    if (!Array.isArray(value.checks) || value.checks.length > 128) throw invalid();
    checks = value.checks.map((raw: unknown) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalid();
      const item = raw as Record<string, unknown>;
      if (typeof item.code !== "string" || !/^[a-zA-Z0-9_]{1,64}$/.test(item.code) || typeof item.ready !== "boolean") throw invalid();
      const safe: Record<string, unknown> = {code:item.code, ready:item.ready};
      for (const key of ["app","providerId","profileId","driverId","model","state","scope","reasonCode","blockedBy"]) {
        const text = item[key];
        if (typeof text === "string" && text.length > 0 && text.length <= 256 && text.trim() === text && !/[\u0000-\u001f\u007f]/.test(text)) safe[key] = text;
      }
      if (Number.isSafeInteger(item.effectiveFromMs) && (item.effectiveFromMs as number) >= 0) safe.effectiveFromMs = item.effectiveFromMs;
      // A paid seat is refused for usage an owner grant would meter at $0: always a blocker here.
      if (safe.ready && marketUnpriced(safe as ValueReadinessCheck)) {
        safe.ready = false;
        unpricedBlocker ??= safe as ValueReadinessCheck;
      }
      return safe as ValueReadinessCheck;
    });
  }
  const ready = value.ready && !unpricedBlocker;
  if (ready && checks && (checks.length === 0 || checks.some(check => !check.ready))) throw invalid();
  const reason = typeof value.reason === "string" && /^[a-zA-Z0-9_]{1,64}$/.test(value.reason) ? value.reason : undefined;
  return {ready, valueTrialReady:ready && value.valueTrialReady === true,
    resourceReady:ready && value.resourceReady === true && checks?.some(check=>check.code === "resource_metering" && check.ready) === true,
    reason:reason ?? (unpricedBlocker ? unpricedBlocker.code : undefined), checks};
}
/** A missing price, which owner grants meter at $0 but Market seats must not sell. */
function marketUnpriced(check: ValueReadinessCheck) {
  return check.state === "unpriced" || (check.code === "model_price_coverage" && !!knownUnpricedReason(check.reasonCode));
}
export async function getMarketValueQuotaReadiness(shareId: string, signal?: AbortSignal) {
  const result = await parseJson<MarketValueQuotaReadiness>(await authFetch(
    `/v1/shares/${encodeURIComponent(shareId)}/market-value-quota-readiness`, {signal, cache: "no-store"}));
  return parseMarketValueReadiness(result);
}
export type ValueUsageEdit = {
  action: "set" | "clear"; targetPicos?: string; expectedGrantRevision: number; windowId: string;
  expectedWatermark: number; operationId: string; reason: string;
};
export async function editValueUsage(shareId: string, expectedConfigRevision: number, edits: Record<string, ValueUsageEdit>) {
  const actor = readAuthState();
  const result = await parseJson<{items: unknown}>(await authFetch(`/v1/shares/${encodeURIComponent(shareId)}/value-usage-edits`, {
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({expectedConfigRevision,edits}),
  }, actor));
  if (!sameLoginContext(actor, readAuthState())) throw new DOMException("The signed-in user changed", "AbortError");
  return splitValueStatusRows(result?.items);
}
/** Usage targets share the limit parser's leniency but keep pico precision. */
export function usdUsageToPicos(input: string): string | undefined {
  let text = input.trim();
  const symbol = /^(?:US\$|\$)\s*/i.exec(text);
  if (symbol) text = text.slice(symbol[0].length);
  const match = /^(\d{1,3}(?:,\d{3})+|\d*)(?:\.(\d{0,12}))?$/.exec(text);
  if (!match || (!match[1] && !match[2])) return undefined;
  const picos = BigInt(match[1].replaceAll(",", "") || "0")*1_000_000_000_000n+BigInt((match[2] ?? "").padEnd(12,"0"));
  return picos <= 1_000_000_000_000_000_000_000n ? String(picos) : undefined;
}

/** Editing must retain every pico; formatted display values may be rounded. */
export function picosToUsdInput(input: string | undefined): string {
  if (!input || !/^(0|[1-9]\d{0,21})$/.test(input)) return "";
  const n = BigInt(input), scale = 1_000_000_000_000n;
  const fraction = String(n % scale).padStart(12, "0").replace(/0+$/, "");
  return `${n / scale}${fraction ? `.${fraction}` : ""}`;
}

export function parseInitialValueUsage(preview: ValueQuotaPreview, email: string, raw: string, reason: string, existing: boolean):
  {ok: true; initialization?: ShareUserValueUsageInitializationMap[string]} | {ok: false} {
  if (!raw.trim()) return {ok: true};
  const amount = usdUsageToPicos(raw), row = preview.rows.find(row => row.email === email);
  if (existing || amount == null || row?.canInitializeUsage !== true || typeof row.windowId !== "string" || !row.windowId || row.windowId.length > 512
    || !preview.ready || !preview.checks?.some(check => check.code === "value_usage_initialization" && check.ready)
    || ["scheduled", "blocked"].includes(valuePreviewRowOutcome(row))
    || (amount !== "0" && (!reason.trim() || new TextEncoder().encode(reason).length > 1000))) return {ok: false};
  return {ok: true, ...(amount !== "0" ? {initialization: {targetPicos: amount, windowId: row.windowId, reason: reason.trim()}} : {})};
}

/** Structural unit/window changes require the signed, current-window preview. */
export function quotaConversionNeeded(previous: {policy: import("./types").ShareUserPolicy} | undefined,
  policy: import("./types").ShareUserPolicy) {
  return !!previous?.policy.valueQuota !== !!policy.valueQuota || (!!policy.valueQuota && !!previous
    && ((previous.policy.tokenPeriod || "lifetime") !== (policy.tokenPeriod || "lifetime")
      || (previous.policy.tokenPeriodAnchorAtMs ?? null) !== (policy.tokenPeriodAnchorAtMs ?? null)));
}
export function quotaConversionInput(row: ValuePreviewRow, calibration?: {amount: string; reason: string}) {
  if (!row.conversionRequired) return undefined;
  if (!row.conversionCredential || row.ready === false || (row.credentialExpiresAtMs ?? 0) <= Date.now()) throw new Error("quota_conversion_preview_stale");
  const input: import("./types").ShareUserQuotaConversion = {credential: row.conversionCredential};
  if (row.calibrationRequired) {
    if (!calibration?.amount.trim() || !calibration.reason.trim() || new TextEncoder().encode(calibration.reason.trim()).length > 1000) throw new Error("quota_conversion_calibration_required");
    if (row.targetUnit === "usdEquivalent") {
      const amount = usdUsageToPicos(calibration.amount);
      if (amount == null || BigInt(amount) < BigInt(row.coverage?.status?.observedPicos ?? "0")) throw new Error("quota_conversion_calibration_invalid");
      input.targetUsedPicos = amount;
    } else {
      const raw = calibration.amount.trim();
      if (!/^\d+(?:\.\d{1,6})?$/.test(raw)) throw new Error("quota_conversion_calibration_invalid");
      const [whole, fraction = ""] = raw.split(".");
      const amount = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
      if (amount > BigInt(Number.MAX_SAFE_INTEGER) || amount < BigInt(row.observedTokens ?? 0)) throw new Error("quota_conversion_calibration_invalid");
      input.targetUsedTokens = Number(amount);
    }
    input.reason = calibration.reason.trim();
  }
  return input;
}

/** Preview a valid local calibration; pending usage remains independently reserved. */
export function calibratedConversionRow(row: ValuePreviewRow, calibration?: {amount: string; reason: string}): ValuePreviewRow {
  if (!row.calibrationRequired || !calibration) return row;
  try {
    const input = quotaConversionInput(row, calibration);
    if (input?.targetUsedPicos != null) {
      const used = BigInt(input.targetUsedPicos), pending = BigInt(row.pendingRiskPicos ?? "0");
      const remaining = row.limitUsdMicros == null ? null : BigInt(row.limitUsdMicros) * 1_000_000n - used - pending;
      return {...row, usedPicos: used.toString(), remainingPicos: remaining == null ? null : (remaining < 0n ? 0n : remaining).toString()};
    }
    if (input?.targetUsedTokens != null) return {...row, effectiveTokens: input.targetUsedTokens,
      remainingTokens: row.tokenLimit == null ? null : Math.max(0, row.tokenLimit-input.targetUsedTokens-(row.pendingTokens ?? 0))};
  } catch { /* Invalid drafts keep the authoritative preview until corrected. */ }
  return row;
}
