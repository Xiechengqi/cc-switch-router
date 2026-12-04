import { authFetch } from "@/lib/auth";
import { parseJson } from "@/lib/api";

/* Request moderation (docs/router-request-moderation-plan.md): local rules
 * plus an optional guard model block or record inbound requests. Mirrors
 * src/request_moderation/api.rs. Admin endpoints live under
 * /v1/admin/request-moderation; Share managers read their Share's blocks and
 * every account reads (and appeals) its own. */

const BASE = "/v1/admin/request-moderation";

export type ModerationMode = "off" | "observe" | "enforce";
export type CategoryMode = "inherit" | "observe" | "enforce";
export type GuardScope = "signal" | "all";
export type GuardKeyAction = "keep" | "set" | "clear";
export type RuleTier = "strict" | "signal";
export type RuleStatus = "disabled" | "trial" | "active";
export type SampleExpect = "block" | "signal" | "allow";
export type EventStatusFilter = "counted" | "revoked" | "appeal_pending" | "observed" | "blocked";

export const MODERATION_MODES = ["off", "observe", "enforce"] as const satisfies readonly ModerationMode[];
export const CATEGORY_MODES = ["inherit", "observe", "enforce"] as const satisfies readonly CategoryMode[];
export const GUARD_SCOPES = ["signal", "all"] as const satisfies readonly GuardScope[];
export const RULE_TIERS = ["strict", "signal"] as const satisfies readonly RuleTier[];
export const RULE_STATUSES = ["active", "trial", "disabled"] as const satisfies readonly RuleStatus[];
export const SAMPLE_EXPECTS = ["block", "signal", "allow"] as const satisfies readonly SampleExpect[];
export const EVENT_STATUS_FILTERS = ["blocked", "observed", "counted", "revoked", "appeal_pending"] as const satisfies readonly EventStatusFilter[];

/** Server limits (src/request_moderation/{rules,manage,events,api}.rs). */
export const MODERATION_LIMITS = {
  guardUrl: 512,
  guardModel: 128,
  guardKey: 1024,
  timeoutMs: { min: 200, max: 10_000 },
  concurrency: { min: 1, max: 256 },
  ruleName: 80,
  note: 500,
  reason: 500,
  sampleText: 4000,
  wordsPerList: 500,
  wordChars: 64,
  patternBytes: 4096,
  window: { min: 1, max: 200, default: 40 },
  testTextBytes: 256 * 1024,
  categoryKey: 40,
  categoryName: 40,
} as const;

/** Events older than this cannot be appealed; evidence is kept as long. */
export const APPEAL_WINDOW_DAYS = 30;

// ---- settings ----

export type GuardFailureCounts = Record<"busy" | "breaker_open" | "timeout" | "http" | "transport" | "format", number>;

export type ModerationMetrics = {
  checked: number;
  skipped: number;
  avgEvalMicros: number;
  signalOnly: number;
  guardCalls: number;
  guardCacheHits: number;
  guardUnsafe: number;
  guardFailures: Partial<GuardFailureCounts>;
  blocked: number;
  observed: number;
  eventsCapped: number;
  eventWriteFailures: number;
};

export type ModerationSettings = {
  mode: ModerationMode;
  guardUrl: string;
  guardModel: string;
  guardKeySet: boolean;
  /** The stored key could not be decrypted (master key changed). */
  guardKeyError: string | null;
  guardScope: GuardScope;
  timeoutMs: number;
  concurrency: number;
  revision: number;
  rulesetVersion: number;
  updatedBy: string | null;
  updatedMs: number;
  /** Counters since this Router instance started. */
  metrics: ModerationMetrics;
  breakerOpen: boolean;
  /** Rules that failed to compile and are skipped. */
  ruleErrors: number;
};

export type ModerationSettingsInput = {
  expectedRevision: number;
  mode: ModerationMode;
  guardUrl: string;
  guardModel: string;
  guardKeyAction: GuardKeyAction;
  guardKey?: string;
  guardScope: GuardScope;
  timeoutMs: number;
  concurrency: number;
};

export type GuardVerdict = { safety: "Safe" | "Controversial" | "Unsafe"; categories: string[] };

export type GuardTestResult =
  | { ok: true; verdict: GuardVerdict; latencyMs: number }
  | { ok: false; error: string };

export async function getModerationSettings() {
  return parseJson<ModerationSettings>(await authFetch(`${BASE}/settings`, { cache: "no-store" }));
}

/** 409 `request_moderation_conflict` (details.currentRevision) when another admin saved first. */
export async function saveModerationSettings(input: ModerationSettingsInput) {
  return parseJson<ModerationSettings>(await authFetch(`${BASE}/settings`, json("PUT", input)));
}

/**
 * Omit `guardKey` to use the saved key; it is only sent to the saved URL.
 * `noKey` tests without any key (the key is about to be cleared).
 */
export async function testModerationGuard(input: {
  guardUrl: string;
  guardModel: string;
  guardKey?: string;
  noKey?: boolean;
  timeoutMs: number;
}) {
  return parseJson<GuardTestResult>(await authFetch(`${BASE}/settings/test`, json("POST", input)));
}

// ---- categories ----

export type ModerationCategory = {
  key: string;
  name: string;
  builtin: boolean;
  mode: CategoryMode;
  /** The mode this category runs in now (off when moderation is off). */
  effectiveMode: ModerationMode;
  modelBlockable: boolean;
  guardCategory: string | null;
  sort: number;
  revision: number;
  /** Compiled rules in the category (any status). */
  liveRules: number;
};

export async function listModerationCategories() {
  return parseJson<{ items: ModerationCategory[] }>(await authFetch(`${BASE}/categories`, { cache: "no-store" }));
}

export async function createModerationCategory(input: { key: string; name: string }) {
  return parseJson<{ items: ModerationCategory[] }>(await authFetch(`${BASE}/categories`, json("POST", input)));
}

export async function updateModerationCategory(
  key: string,
  input: { expectedRevision: number; name?: string; mode?: CategoryMode; modelBlockable?: boolean },
) {
  return parseJson<{ items: ModerationCategory[] }>(await authFetch(`${BASE}/categories/${encodeURIComponent(key)}`, json("PUT", input)));
}

/** Only custom categories with no rules can be deleted. */
export async function deleteModerationCategory(key: string, expectedRevision: number) {
  return parseJson<{ items: ModerationCategory[] }>(
    await authFetch(`${BASE}/categories/${encodeURIComponent(key)}?expectedRevision=${expectedRevision}`, { method: "DELETE" }),
  );
}

// ---- rules ----

export type MatchSpec =
  | { kind: "combo"; actions: string[]; objects: string[]; window: number }
  | { kind: "terms"; terms: string[] }
  | { kind: "regex"; pattern: string };

export type Exclusions = { terms?: string[]; patterns?: string[] };

/** What the owner edits. Words ending in `*` match as a prefix. */
export type RuleDraft = {
  name: string;
  category: string;
  tier: RuleTier;
  match: MatchSpec;
  exclusions: Exclusions;
  note: string;
};

export type RuleStats = {
  hits7d: number;
  hits30d: number;
  blocks7d: number;
  blocks30d: number;
  events30d: number;
  revoked30d: number;
  appeals30d: number;
};

export type ModerationRule = {
  id: number;
  key: string;
  name: string;
  category: string;
  tier: RuleTier;
  status: RuleStatus;
  revision: number;
  match: MatchSpec;
  exclusions: Exclusions;
  note: string;
  source: string;
  builtin: boolean;
  /** A built-in rule the owner edited. */
  builtinModified: boolean;
  /** A newer shipped version exists for an edited built-in rule. */
  builtinUpdate: boolean;
  shipped: { revision: number; name: string; tier: RuleTier; match: MatchSpec; exclusions: Exclusions; note: string } | null;
  /** Compile or parse error: the rule is skipped. */
  error: string | null;
  updatedBy: string | null;
  createdMs: number;
  updatedMs: number;
  stats: RuleStats | null;
  /** Revoked share of counted events over 30 days, in percent. */
  revokeRate: number;
};

export type RuleList = {
  items: ModerationRule[];
  guardStats: RuleStats | null;
  rulesetVersion: number;
  maxRules: number;
};

export type RuleRevision = {
  revision: number;
  action: string;
  snapshot: Record<string, unknown>;
  actor: string | null;
  createdMs: number;
};

export async function listModerationRules() {
  return parseJson<RuleList>(await authFetch(`${BASE}/rules`, { cache: "no-store" }));
}

/** New rules start in trial unless `activate`. 400 `request_moderation_rule_invalid` with details.field. */
export async function createModerationRule(rule: RuleDraft, activate = false) {
  return parseJson<ModerationRule>(await authFetch(`${BASE}/rules`, json("POST", { rule, activate })));
}

/** A changed active rule returns to trial unless `activate`. */
export async function updateModerationRule(id: number, expectedRevision: number, rule: RuleDraft, activate = false) {
  return parseJson<ModerationRule>(await authFetch(`${BASE}/rules/${id}`, json("PUT", { expectedRevision, rule, activate })));
}

export async function setModerationRuleStatus(id: number, expectedRevision: number, status: RuleStatus) {
  return parseJson<ModerationRule>(await authFetch(`${BASE}/rules/${id}/status`, json("POST", { expectedRevision, status })));
}

/** Built-in rules cannot be deleted (`request_moderation_builtin_rule`); disable them instead. */
export async function deleteModerationRule(id: number, expectedRevision: number) {
  return parseJson<{ deleted: number }>(await authFetch(`${BASE}/rules/${id}?expectedRevision=${expectedRevision}`, { method: "DELETE" }));
}

export async function restoreModerationRuleDefault(id: number, expectedRevision: number) {
  return parseJson<ModerationRule>(await authFetch(`${BASE}/rules/${id}/restore-default`, json("POST", { expectedRevision })));
}

export async function adoptModerationRuleBuiltin(id: number, expectedRevision: number) {
  return parseJson<ModerationRule>(await authFetch(`${BASE}/rules/${id}/adopt-builtin`, json("POST", { expectedRevision })));
}

export async function listModerationRuleRevisions(id: number) {
  return parseJson<{ items: RuleRevision[] }>(await authFetch(`${BASE}/rules/${id}/revisions`, { cache: "no-store" }));
}

/** Rolls back to an earlier revision's definition; the result is a trial rule. */
export async function rollbackModerationRule(id: number, expectedRevision: number, targetRevision: number) {
  return parseJson<ModerationRule>(await authFetch(`${BASE}/rules/${id}/rollback`, json("POST", { expectedRevision, targetRevision })));
}

// ---- rule tools ----

/** UTF-16 offsets into `normalized`, ready for `String.prototype.slice`. */
export type TextRange = { start: number; end: number };

export type RuleTestHit = {
  ruleId: number;
  ruleName: string;
  category: string;
  categoryName: string;
  tier: RuleTier;
  status: RuleStatus;
  matched: boolean;
  spans: TextRange[];
  /** Matches an exclusion cleared, with the exclusion that did it. */
  excluded: (TextRange & { by: string })[];
};

export type RuleTestResult = {
  /** The text as rules see it: folded width and case, collapsed spaces. */
  normalized: string;
  /** Only the head and tail of a long text are checked. */
  truncated: boolean;
  /** What active rules decide; trial hits are recorded only. */
  outcome: SampleExpect;
  hits: RuleTestHit[];
};

/** Without `rule`: every live rule (trial included). With it: only that draft. */
export async function testModerationRules(text: string, rule?: RuleDraft) {
  return parseJson<RuleTestResult>(await authFetch(`${BASE}/rules/test`, json("POST", rule ? { text, rule } : { text })));
}

export type SampleChangeKind = "newMiss" | "newFalseBlock" | "newFalseSignal" | "fixed" | "changed";

export type SampleCheckChange = {
  id: string;
  source: "builtin" | "owner";
  category: string;
  expect: SampleExpect;
  before: SampleExpect;
  after: SampleExpect;
  kind: SampleChangeKind;
  text: string;
};

export type SampleCheckResult = {
  total: number;
  /** Samples the draft rule itself matched. */
  draftHits: number;
  /** Samples whose outcome differs from the expectation with the draft applied. */
  wrongAfter: number;
  changed: SampleCheckChange[];
  unreadable: number;
};

export async function checkModerationSamples(rule: RuleDraft, ruleId?: number) {
  return parseJson<SampleCheckResult>(await authFetch(`${BASE}/rules/check-samples`, json("POST", ruleId ? { rule, ruleId } : { rule })));
}

export type ReplayResult = {
  total: number;
  stillMatch: number;
  noLongerMatch: number;
  /** Up to 50 events the draft would no longer match. */
  items: { eventId: number; requestId: string; createdMs: number; action: string }[];
  unreadable: number;
};

/** Replays the last 30 days' evidence of a rule against a draft (lost hits only). */
export async function replayModerationRule(id: number, rule?: RuleDraft) {
  return parseJson<ReplayResult>(await authFetch(`${BASE}/rules/${id}/replay`, json("POST", rule ? { rule } : {})));
}

// ---- events ----

export type EventHit = {
  ruleId: number;
  ruleName: string | null;
  ruleRevision: number;
  tier: string;
  ruleStatus: string;
};

export type ModerationEvent = {
  id: number;
  requestId: string;
  createdMs: number;
  mode: ModerationMode;
  /** `blocked` or `observed`. */
  action: string;
  /** `rule`, `model` or `trial` (a trial rule hit, recorded only). */
  source: string;
  category: string;
  ingress: string;
  method: string;
  path: string;
  model: string | null;
  userId: string | null;
  userEmail: string | null;
  gatewayId: string | null;
  shareId: string | null;
  shareName: string | null;
  rulesetVersion: number;
  coverage: Record<string, unknown> | null;
  guard: Record<string, unknown> | null;
  /** Counts toward the account's violations. */
  counted: boolean;
  revokedMs: number | null;
  revokedBy: string | null;
  revokeReason: string | null;
  appealMs: number | null;
  appealNote: string | null;
  appealResolvedMs: number | null;
  appealResolution: "upheld" | "revoked" | null;
  appealResolvedBy: string | null;
  version: number;
  hasEvidence: boolean;
  hits: EventHit[];
};

export type EventFilter = {
  category?: string;
  shareId?: string;
  /** Account id or email. */
  user?: string;
  ruleId?: number;
  source?: "rule" | "model" | "trial";
  status?: EventStatusFilter;
  fromMs?: number;
  toMs?: number;
  cursor?: string;
  limit?: number;
};

export type EventPage = { items: ModerationEvent[]; nextCursor: string | null; pendingAppeals: number };

export type EvidenceSnippet = { ruleId: number; text: string };
export type Evidence = { snippets: EvidenceSnippet[]; truncated?: boolean };

export async function listModerationEvents(filter: EventFilter = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filter)) {
    if (value !== undefined && value !== "" && value !== null) query.set(key, String(value));
  }
  const suffix = query.size ? `?${query}` : "";
  return parseJson<EventPage>(await authFetch(`${BASE}/events${suffix}`, { cache: "no-store" }));
}

export async function getModerationEvent(id: number) {
  return parseJson<ModerationEvent>(await authFetch(`${BASE}/events/${id}`, { cache: "no-store" }));
}

/** Audited. 404 `request_moderation_evidence_expired` after 30 days. */
export async function getModerationEvidence(id: number) {
  return parseJson<{ eventId: number; evidence: Evidence }>(await authFetch(`${BASE}/events/${id}/evidence`, { cache: "no-store" }));
}

export async function revokeModerationEvent(id: number, expectedVersion: number, reason: string) {
  return parseJson<ModerationEvent>(await authFetch(`${BASE}/events/${id}/revoke`, json("POST", { expectedVersion, reason })));
}

export async function resolveModerationAppeal(id: number, expectedVersion: number, resolution: "upheld" | "revoked", reason: string) {
  return parseJson<ModerationEvent>(await authFetch(`${BASE}/events/${id}/appeal`, json("POST", { expectedVersion, resolution, reason })));
}

export type RevokeByRuleResult =
  | { preview: true; total: number; counted: number }
  | { preview: false; revoked: number };

/** `confirm: false` only counts what would be revoked. */
export async function revokeModerationEventsByRule(input: { ruleId: number; fromMs: number; toMs: number; reason: string; confirm: boolean }) {
  return parseJson<RevokeByRuleResult>(await authFetch(`${BASE}/events/revoke-by-rule`, json("POST", input)));
}

// ---- samples ----

export type OwnerSample = {
  id: number;
  category: string;
  expect: SampleExpect;
  text: string;
  sourceEventId: number | null;
  note: string;
  createdBy: string | null;
  createdMs: number;
};

export type BuiltinSample = { id: string; category: string; expect: SampleExpect; text: string; lang: string; note: string };

export type SampleList = { owner: OwnerSample[]; builtin: BuiltinSample[]; unreadable: number; max: number };

/** Audited: owner samples are decrypted for the response. */
export async function listModerationSamples() {
  return parseJson<SampleList>(await authFetch(`${BASE}/samples`, { cache: "no-store" }));
}

/** Give `text`, or `eventId` to copy that event's redacted evidence. */
export async function createModerationSample(input: { category: string; expect: SampleExpect; text?: string; eventId?: number; note?: string }) {
  return parseJson<{ id: number }>(await authFetch(`${BASE}/samples`, json("POST", input)));
}

export async function deleteModerationSample(id: number) {
  return parseJson<{ deleted: number }>(await authFetch(`${BASE}/samples/${id}`, { method: "DELETE" }));
}

// ---- Share manager and own account ----

/** A block on one Share. No content, no rule details. */
export type ShareModerationEvent = {
  id: number;
  requestId: string;
  createdMs: number;
  category: string;
  categoryName: string;
  /** Masked email. */
  account: string | null;
  model: string | null;
  counted: boolean;
  revoked: boolean;
};

export type OwnModerationEvent = {
  id: number;
  requestId: string;
  createdMs: number;
  category: string;
  categoryName: string;
  model: string | null;
  shareName: string | null;
  counted: boolean;
  revokedMs: number | null;
  appealMs: number | null;
  appealResolution: "upheld" | "revoked" | null;
  appealResolvedMs: number | null;
  canAppeal: boolean;
};

export type CursorPage<T> = { items: T[]; nextCursor: string | null };

function pageQuery(cursor?: string | null, limit?: number) {
  const query = new URLSearchParams();
  if (cursor) query.set("cursor", cursor);
  if (limit) query.set("limit", String(limit));
  return query.size ? `?${query}` : "";
}

/** Share owner, Router owner or admin. */
export async function listShareModerationEvents(shareId: string, cursor?: string | null, limit?: number) {
  return parseJson<CursorPage<ShareModerationEvent>>(
    await authFetch(`/v1/shares/${encodeURIComponent(shareId)}/moderation-events${pageQuery(cursor, limit)}`, { cache: "no-store" }),
  );
}

export async function listOwnModerationEvents(cursor?: string | null, limit?: number) {
  return parseJson<CursorPage<OwnModerationEvent> & { violations30d: number }>(
    await authFetch(`/v1/me/moderation-events${pageQuery(cursor, limit)}`, { cache: "no-store" }),
  );
}

/** One appeal per event, within 30 days, not after revocation. */
export async function appealModerationEvent(id: number, note: string) {
  return parseJson<OwnModerationEvent>(await authFetch(`/v1/me/moderation-events/${id}/appeal`, json("POST", { note })));
}

// ---- shared helpers ----

/** Violation count label: hidden at 0, "10+" from 10 on (plan: 10 次及以上). */
export function violationLabel(count: number | null | undefined): string | null {
  if (!count || count <= 0) return null;
  return count >= 10 ? "10+" : String(count);
}

/** Words typed one per line (or comma-separated) into a list. */
export function parseWordList(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/[\n,，]/)) {
    const word = raw.trim();
    if (word && !seen.has(word)) {
      seen.add(word);
      out.push(word);
    }
  }
  return out;
}

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}
