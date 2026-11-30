// Pure helpers for the Owner "Agent detection" panel (plan §4.6, §10).
// No React, no fetch: everything here runs under `tsx --test`.
import type {
  AgentDetectionCounters,
  AgentKey,
  CaptureFilter,
  CaptureLabel,
  CaptureScope,
  CaptureSignature,
  CaptureSignatureCounts,
  CaptureVerdict,
  CaptureVerdictFilter,
  DetectionMode,
  StartCaptureRequest,
} from "./types";

export const AGENT_KEYS = ["claude-code", "codex", "grok", "agy", "opencode", "pi"] as const satisfies readonly AgentKey[];

export const AGENT_DISPLAY_NAMES: Record<AgentKey, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  grok: "Grok",
  agy: "Antigravity",
  opencode: "OpenCode",
  pi: "pi",
};

export const DETECTION_MODES = ["off", "observe", "route"] as const satisfies readonly DetectionMode[];

/** Label options in menu order: the six Agents, then "other" and "unknown". */
export const CAPTURE_LABELS = [...AGENT_KEYS, "other", "unknown"] as const satisfies readonly CaptureLabel[];

export const VERDICT_FILTERS = ["all", "pending", "match", "mismatch", "conflict", "unidentified"] as const satisfies readonly CaptureVerdictFilter[];

export const CAPTURE_FILTERS = ["unidentified_or_conflict", "unidentified", "all"] as const satisfies readonly CaptureFilter[];

/** Server-side cap on distinct users per signature (plan §10.5). */
export const CAPTURE_USER_COUNT_CAP = 200;

/** Batch labelling accepts 1..200 signatures in one call. */
export const CAPTURE_BATCH_LABEL_MAX = 200;

export const CAPTURE_NOTE_MAX = 500;

export const CAPTURE_LIMITS = {
  durationMinutes: { min: 15, max: 1440, default: 60 },
  sampleRatePercent: { min: 1, max: 100, default: 100 },
  maxSignatures: { min: 100, max: 5000, default: 1000 },
  reason: { min: 1, max: 200 },
} as const;

export function isAgentKey(value: unknown): value is AgentKey {
  return typeof value === "string" && (AGENT_KEYS as readonly string[]).includes(value);
}

export function isCaptureLabel(value: unknown): value is CaptureLabel {
  return typeof value === "string" && (CAPTURE_LABELS as readonly string[]).includes(value);
}

/** Display name for an Agent key; unknown keys are shown verbatim, empty stays empty. */
export function agentDisplayName(key: string | null | undefined): string {
  if (!key) return "";
  return isAgentKey(key) ? AGENT_DISPLAY_NAMES[key] : key;
}

/**
 * Verdict of one signature (plan §10.8, contract A1):
 * pending = no label; match = label equals detectedAgent, or label in {other, unknown} with
 * nothing detected; misdetected = an Agent was detected but differs from the label;
 * missed = the label is an Agent and nothing was detected.
 */
export function captureVerdict(signature: Pick<CaptureSignature, "label" | "detectedAgent">): CaptureVerdict {
  const { label } = signature;
  const detected = signature.detectedAgent ?? null;
  if (!label) return "pending";
  if (detected === null) return isAgentKey(label) ? "missed" : "match";
  return label === detected ? "match" : "misdetected";
}

export function isMismatchVerdict(verdict: CaptureVerdict) {
  return verdict === "misdetected" || verdict === "missed";
}

/** Whether a signature belongs to a verdict filter tab. Tabs overlap: "conflict" and "unidentified" cut across verdicts. */
export function matchesVerdictFilter(
  signature: Pick<CaptureSignature, "label" | "detectedAgent" | "conflict">,
  filter: CaptureVerdictFilter,
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "pending":
    case "match": {
      return captureVerdict(signature) === filter;
    }
    case "mismatch":
      return isMismatchVerdict(captureVerdict(signature));
    case "conflict":
      return signature.conflict === true;
    case "unidentified":
      return (signature.detectedAgent ?? null) === null;
  }
}

export type SignatureFilter = { verdict: CaptureVerdictFilter; agent?: AgentKey | null };

export function matchesSignatureFilter(
  signature: Pick<CaptureSignature, "label" | "detectedAgent" | "conflict">,
  filter: SignatureFilter,
): boolean {
  if (filter.agent && signature.detectedAgent !== filter.agent) return false;
  return matchesVerdictFilter(signature, filter.verdict);
}

export function emptySignatureCounts(): CaptureSignatureCounts {
  return { all: 0, pending: 0, match: 0, mismatch: 0, conflict: 0, unidentified: 0 };
}

export function signatureCounts(signatures: Array<Pick<CaptureSignature, "label" | "detectedAgent" | "conflict">>): CaptureSignatureCounts {
  const counts = emptySignatureCounts();
  for (const signature of signatures) {
    for (const filter of VERDICT_FILTERS) if (matchesVerdictFilter(signature, filter)) counts[filter] += 1;
  }
  return counts;
}

/**
 * Applies one signature's change (e.g. a new label) to server-provided counts so the
 * tab numbers stay right without refetching. Counts never go below zero.
 */
export function adjustSignatureCounts(
  counts: CaptureSignatureCounts,
  before: Pick<CaptureSignature, "label" | "detectedAgent" | "conflict">,
  after: Pick<CaptureSignature, "label" | "detectedAgent" | "conflict">,
): CaptureSignatureCounts {
  const next = { ...counts };
  for (const filter of VERDICT_FILTERS) {
    const delta = Number(matchesVerdictFilter(after, filter)) - Number(matchesVerdictFilter(before, filter));
    next[filter] = Math.max(0, next[filter] + delta);
  }
  return next;
}

/** Splits a loaded page into the amber "mismatch" attention lane and the rest, keeping order. */
export function partitionAttention<T extends Pick<CaptureSignature, "label" | "detectedAgent">>(signatures: T[]) {
  const attention: T[] = [];
  const rest: T[] = [];
  for (const signature of signatures) (isMismatchVerdict(captureVerdict(signature)) ? attention : rest).push(signature);
  return { attention, rest };
}

/** The server stops counting at 200 distinct users; show that as "200+". */
export function formatUserCount(count: number): string {
  if (!Number.isFinite(count) || count < 0) return "0";
  return count >= CAPTURE_USER_COUNT_CAP ? `${CAPTURE_USER_COUNT_CAP}+` : String(Math.floor(count));
}

/** First header value by case-insensitive name; undefined when absent. */
export function headerValue(headers: Array<[string, string]> | null | undefined, name: string): string | undefined {
  const wanted = name.toLowerCase();
  return headers?.find(([key]) => key.toLowerCase() === wanted)?.[1];
}

/** Minutes left until `expiresAt`; null when the time is unparseable, 0 once past. */
export function remainingMinutes(expiresAt: string, nowMs: number): number | null {
  const end = Date.parse(expiresAt);
  if (!Number.isFinite(end)) return null;
  return Math.max(0, Math.ceil((end - nowMs) / 60_000));
}

/** Compact remaining time: "1h 5m" / "1 小时 5 分钟"; "" when unknown or expired. */
export function formatRemaining(expiresAt: string, nowMs: number, locale: string): string {
  const minutes = remainingMinutes(expiresAt, nowMs);
  if (minutes === null || minutes <= 0) return "";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const zh = locale.toLowerCase().startsWith("zh");
  if (zh) {
    if (!hours) return `${rest} 分钟`;
    return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
  }
  if (!hours) return `${rest}m`;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

/** Unidentified share of all counted requests, 0..1; null when nothing was counted. */
export function unidentifiedShare(counters: Pick<AgentDetectionCounters, "total" | "unidentified">): number | null {
  if (!counters.total || counters.total <= 0) return null;
  return Math.min(1, Math.max(0, counters.unidentified / counters.total));
}

export type AgentCounterRow = { agentKey: AgentKey; path: number; header: number; fingerprint: number; total: number };

/** Always six rows in the fixed Agent order, zero-filled for Agents the server omitted. */
export function agentCounterRows(counters: Pick<AgentDetectionCounters, "byAgent"> | null | undefined): AgentCounterRow[] {
  return AGENT_KEYS.map((agentKey) => {
    const entry = counters?.byAgent?.find((item) => item.agentKey === agentKey);
    const path = Math.max(0, entry?.path ?? 0);
    const header = Math.max(0, entry?.header ?? 0);
    const fingerprint = Math.max(0, entry?.fingerprint ?? 0);
    return { agentKey, path, header, fingerprint, total: path + header + fingerprint };
  });
}

/** `agent-detect-capture-<id8>.json`; anything outside [A-Za-z0-9_-] is dropped first. */
export function fixtureFilename(captureId: string): string {
  const safe = captureId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 8) || "session";
  return `agent-detect-capture-${safe}.json`;
}

// ---- Start-capture form --------------------------------------------------

export type CaptureStartDraft = {
  scope: CaptureScope;
  email: string;
  filter: CaptureFilter;
  durationMinutes: string;
  sampleRatePercent: string;
  maxSignatures: string;
  reason: string;
};

export type CaptureStartField = "email" | "durationMinutes" | "sampleRatePercent" | "maxSignatures" | "reason";
export type CaptureStartFieldError = "required" | "email" | "integer" | "range" | "tooLong";

export type CaptureStartValidation =
  | { ok: true; body: StartCaptureRequest }
  | { ok: false; errors: Partial<Record<CaptureStartField, CaptureStartFieldError>> };

export function defaultCaptureStartDraft(): CaptureStartDraft {
  return {
    scope: "all",
    email: "",
    filter: "unidentified_or_conflict",
    durationMinutes: String(CAPTURE_LIMITS.durationMinutes.default),
    sampleRatePercent: String(CAPTURE_LIMITS.sampleRatePercent.default),
    maxSignatures: String(CAPTURE_LIMITS.maxSignatures.default),
    reason: "",
  };
}

/** Character count as the server sees it (Unicode scalar values, not UTF-16 units). */
export function charLength(value: string) {
  return Array.from(value).length;
}

function boundedInteger(raw: string, min: number, max: number): { value: number } | { error: CaptureStartFieldError } {
  const text = raw.trim();
  if (!text) return { error: "required" };
  if (!/^\d+$/.test(text)) return { error: "integer" };
  const value = Number(text);
  if (value < min || value > max) return { error: "range" };
  return { value };
}

export function validateCaptureStartDraft(draft: CaptureStartDraft): CaptureStartValidation {
  const errors: Partial<Record<CaptureStartField, CaptureStartFieldError>> = {};
  const email = draft.email.trim();
  if (draft.scope === "user") {
    if (!email) errors.email = "required";
    else if (!/^[^\s@]+@[^\s@]+$/.test(email)) errors.email = "email";
  }
  const duration = boundedInteger(draft.durationMinutes, CAPTURE_LIMITS.durationMinutes.min, CAPTURE_LIMITS.durationMinutes.max);
  if ("error" in duration) errors.durationMinutes = duration.error;
  const rate = boundedInteger(draft.sampleRatePercent, CAPTURE_LIMITS.sampleRatePercent.min, CAPTURE_LIMITS.sampleRatePercent.max);
  if ("error" in rate) errors.sampleRatePercent = rate.error;
  const max = boundedInteger(draft.maxSignatures, CAPTURE_LIMITS.maxSignatures.min, CAPTURE_LIMITS.maxSignatures.max);
  if ("error" in max) errors.maxSignatures = max.error;
  const reason = draft.reason.trim();
  if (!reason) errors.reason = "required";
  else if (charLength(reason) > CAPTURE_LIMITS.reason.max) errors.reason = "tooLong";
  if (Object.keys(errors).length || "error" in duration || "error" in rate || "error" in max) return { ok: false, errors };
  return {
    ok: true,
    body: {
      scope: draft.scope,
      ...(draft.scope === "user" ? { email } : {}),
      filter: draft.filter,
      durationMinutes: duration.value,
      sampleRatePercent: rate.value,
      maxSignatures: max.value,
      reason,
    },
  };
}

/** Maps the server's `agent_capture_invalid` {field} onto a form field, when it names one. */
export function captureInvalidField(field: unknown): CaptureStartField | null {
  const known: CaptureStartField[] = ["email", "durationMinutes", "sampleRatePercent", "maxSignatures", "reason"];
  return typeof field === "string" && (known as string[]).includes(field) ? (field as CaptureStartField) : null;
}

// ---- Labelling -----------------------------------------------------------

/** Batch body from the selection; null when empty or over the 200-signature limit. */
export function batchLabelSignatures(
  selected: ReadonlyMap<string, number>,
): Array<{ signature: string; expectedLabelRevision: number }> | null {
  if (selected.size === 0 || selected.size > CAPTURE_BATCH_LABEL_MAX) return null;
  return Array.from(selected, ([signature, expectedLabelRevision]) => ({ signature, expectedLabelRevision }));
}

export function normalizeLabelNote(note: string): string | null {
  const trimmed = note.trim();
  return trimmed ? trimmed : null;
}

// ---- Errors --------------------------------------------------------------

export const AGENT_DETECTION_ERROR_CODES = [
  "agent_detection_version_conflict",
  "agent_detection_mode_invalid",
  "agent_capture_active",
  "agent_capture_label_conflict",
  "agent_capture_still_active",
  "agent_capture_user_not_found",
  "agent_capture_invalid",
] as const;

export type AgentDetectionErrorCode = (typeof AGENT_DETECTION_ERROR_CODES)[number];

/** The known error code carried by an API failure (duck-typed so this module stays fetch-free). */
export function agentDetectionErrorCode(cause: unknown): AgentDetectionErrorCode | null {
  const code = cause && typeof cause === "object" && "code" in cause ? (cause as { code?: unknown }).code : undefined;
  return typeof code === "string" && (AGENT_DETECTION_ERROR_CODES as readonly string[]).includes(code)
    ? (code as AgentDetectionErrorCode)
    : null;
}

/** Message key for a known code, e.g. `operations.agentDetection.error.agent_capture_active`. */
export function agentDetectionErrorKey(cause: unknown): `operations.agentDetection.error.${AgentDetectionErrorCode}` | null {
  const code = agentDetectionErrorCode(cause);
  return code ? `operations.agentDetection.error.${code}` : null;
}
