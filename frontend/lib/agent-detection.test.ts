import assert from "node:assert/strict";
import test from "node:test";

import {
  AGENT_DETECTION_ERROR_CODES,
  CAPTURE_BATCH_LABEL_MAX,
  adjustSignatureCounts,
  agentCounterRows,
  agentDetectionErrorCode,
  agentDetectionErrorKey,
  agentDisplayName,
  batchLabelSignatures,
  captureInvalidField,
  captureVerdict,
  defaultCaptureStartDraft,
  emptySignatureCounts,
  fixtureFilename,
  formatRemaining,
  formatUserCount,
  headerValue,
  isAgentKey,
  isCaptureLabel,
  matchesSignatureFilter,
  matchesVerdictFilter,
  normalizeLabelNote,
  partitionAttention,
  remainingMinutes,
  signatureCounts,
  unidentifiedShare,
  validateCaptureStartDraft,
} from "./agent-detection";
import type { AgentKey, CaptureLabel } from "./types";

type Sig = { label: CaptureLabel | null; detectedAgent: AgentKey | null; conflict: boolean };
const sig = (label: CaptureLabel | null, detectedAgent: AgentKey | null, conflict = false): Sig => ({ label, detectedAgent, conflict });

test("captureVerdict covers pending, match, misdetected and missed", () => {
  assert.equal(captureVerdict(sig(null, "codex")), "pending");
  assert.equal(captureVerdict(sig(null, null)), "pending");
  assert.equal(captureVerdict(sig("codex", "codex")), "match");
  assert.equal(captureVerdict(sig("other", null)), "match");
  assert.equal(captureVerdict(sig("unknown", null)), "match");
  assert.equal(captureVerdict(sig("codex", "claude-code")), "misdetected");
  assert.equal(captureVerdict(sig("other", "grok")), "misdetected");
  assert.equal(captureVerdict(sig("unknown", "pi")), "misdetected");
  assert.equal(captureVerdict(sig("opencode", null)), "missed");
});

test("verdict filters: mismatch is misdetected plus missed; conflict and unidentified cut across", () => {
  assert.equal(matchesVerdictFilter(sig("codex", "grok"), "mismatch"), true);
  assert.equal(matchesVerdictFilter(sig("codex", null), "mismatch"), true);
  assert.equal(matchesVerdictFilter(sig("codex", "codex"), "mismatch"), false);
  assert.equal(matchesVerdictFilter(sig(null, "codex", true), "conflict"), true);
  assert.equal(matchesVerdictFilter(sig(null, "codex", false), "conflict"), false);
  assert.equal(matchesVerdictFilter(sig("codex", null), "unidentified"), true);
  assert.equal(matchesVerdictFilter(sig("codex", "codex"), "unidentified"), false);
  assert.equal(matchesVerdictFilter(sig(null, null), "pending"), true);
  assert.equal(matchesVerdictFilter(sig("codex", "grok"), "all"), true);

  assert.equal(matchesSignatureFilter(sig(null, "codex"), { verdict: "all", agent: "codex" }), true);
  assert.equal(matchesSignatureFilter(sig(null, "grok"), { verdict: "all", agent: "codex" }), false);
  assert.equal(matchesSignatureFilter(sig(null, "grok"), { verdict: "pending", agent: null }), true);
});

test("signatureCounts and adjustSignatureCounts stay consistent", () => {
  const list = [sig(null, "codex"), sig("codex", "codex"), sig("codex", null, true), sig("pi", "grok")];
  const counts = signatureCounts(list);
  assert.deepEqual(counts, { all: 4, pending: 1, match: 1, mismatch: 2, conflict: 1, unidentified: 1 });

  // Labelling the pending codex row as codex moves it from pending to match.
  const adjusted = adjustSignatureCounts(counts, list[0], sig("codex", "codex"));
  assert.deepEqual(adjusted, { all: 4, pending: 0, match: 2, mismatch: 2, conflict: 1, unidentified: 1 });

  // Never goes below zero, even when the server counts were stale.
  const clamped = adjustSignatureCounts(emptySignatureCounts(), sig(null, null), sig("codex", null));
  assert.equal(clamped.pending, 0);
  assert.equal(clamped.mismatch, 1);
});

test("partitionAttention puts mismatches first and keeps order", () => {
  const a = { ...sig("codex", "grok"), id: "a" };
  const b = { ...sig(null, "codex"), id: "b" };
  const c = { ...sig("pi", null), id: "c" };
  const d = { ...sig("pi", "pi"), id: "d" };
  const { attention, rest } = partitionAttention([a, b, c, d]);
  assert.deepEqual(attention.map((item) => item.id), ["a", "c"]);
  assert.deepEqual(rest.map((item) => item.id), ["b", "d"]);
});

test("agent keys, labels and display names", () => {
  assert.equal(isAgentKey("agy"), true);
  assert.equal(isAgentKey("other"), false);
  assert.equal(isCaptureLabel("other"), true);
  assert.equal(isCaptureLabel("unknown"), true);
  assert.equal(isCaptureLabel(""), false);
  assert.equal(agentDisplayName("agy"), "Antigravity");
  assert.equal(agentDisplayName("claude-code"), "Claude Code");
  assert.equal(agentDisplayName(""), "");
  assert.equal(agentDisplayName("future-agent"), "future-agent");
});

test("validateCaptureStartDraft builds the request body", () => {
  const draft = { ...defaultCaptureStartDraft(), reason: "  verify codex 0.50  " };
  const result = validateCaptureStartDraft(draft);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.body, {
    scope: "all",
    filter: draft.filter,
    durationMinutes: 60,
    sampleRatePercent: 100,
    maxSignatures: 1000,
    reason: "verify codex 0.50",
  });
  assert.equal("email" in result.body, false);

  const user = validateCaptureStartDraft({ ...draft, scope: "user", email: " a@b.co " });
  assert.equal(user.ok, true);
  if (user.ok) assert.equal(user.body.email, "a@b.co");
});

test("validateCaptureStartDraft reports field errors", () => {
  const base = { ...defaultCaptureStartDraft(), reason: "x" };
  const bad = validateCaptureStartDraft({
    ...base,
    scope: "user",
    email: "nope",
    durationMinutes: "14",
    sampleRatePercent: "1.5",
    maxSignatures: "",
    reason: "   ",
  });
  assert.equal(bad.ok, false);
  if (bad.ok) return;
  assert.equal(bad.errors.email, "email");
  assert.equal(bad.errors.durationMinutes, "range");
  assert.equal(bad.errors.sampleRatePercent, "integer");
  assert.equal(bad.errors.maxSignatures, "required");
  assert.equal(bad.errors.reason, "required");

  const missingEmail = validateCaptureStartDraft({ ...base, scope: "user", email: "" });
  assert.equal(missingEmail.ok, false);
  if (!missingEmail.ok) assert.equal(missingEmail.errors.email, "required");

  // Email is ignored entirely when the scope is everyone.
  assert.equal(validateCaptureStartDraft({ ...base, scope: "all", email: "nope" }).ok, true);

  const edges = validateCaptureStartDraft({ ...base, durationMinutes: "1440", sampleRatePercent: "101", maxSignatures: "5001" });
  assert.equal(edges.ok, false);
  if (!edges.ok) {
    assert.equal(edges.errors.durationMinutes, undefined);
    assert.equal(edges.errors.sampleRatePercent, "range");
    assert.equal(edges.errors.maxSignatures, "range");
  }

  // 200 code points pass (emoji count once), 201 is too long.
  assert.equal(validateCaptureStartDraft({ ...base, reason: "😀".repeat(200) }).ok, true);
  const long = validateCaptureStartDraft({ ...base, reason: "a".repeat(201) });
  assert.equal(long.ok, false);
  if (!long.ok) assert.equal(long.errors.reason, "tooLong");

  assert.equal(captureInvalidField("maxSignatures"), "maxSignatures");
  assert.equal(captureInvalidField("bogus"), null);
});

test("formatUserCount caps at 200+", () => {
  assert.equal(formatUserCount(0), "0");
  assert.equal(formatUserCount(199), "199");
  assert.equal(formatUserCount(200), "200+");
  assert.equal(formatUserCount(-3), "0");
  assert.equal(formatUserCount(Number.NaN), "0");
});

test("headerValue is case-insensitive", () => {
  const headers: Array<[string, string]> = [["User-Agent", "codex_cli_rs/0.50"], ["authorization", ""]];
  assert.equal(headerValue(headers, "user-agent"), "codex_cli_rs/0.50");
  assert.equal(headerValue(headers, "Authorization"), "");
  assert.equal(headerValue(headers, "x-missing"), undefined);
  assert.equal(headerValue(null, "user-agent"), undefined);
});

test("remaining time rounds up and formats per locale", () => {
  const now = Date.parse("2026-11-30T10:00:00Z");
  assert.equal(remainingMinutes("2026-11-30T10:00:30Z", now), 1);
  assert.equal(remainingMinutes("2026-11-30T09:59:00Z", now), 0);
  assert.equal(remainingMinutes("not a date", now), null);

  assert.equal(formatRemaining("2026-11-30T11:05:00Z", now, "en"), "1h 5m");
  assert.equal(formatRemaining("2026-11-30T10:45:00Z", now, "en"), "45m");
  assert.equal(formatRemaining("2026-11-30T12:00:00Z", now, "en"), "2h");
  assert.equal(formatRemaining("2026-11-30T11:05:00Z", now, "zh-CN"), "1 小时 5 分钟");
  assert.equal(formatRemaining("2026-11-30T10:45:00Z", now, "zh-CN"), "45 分钟");
  assert.equal(formatRemaining("2026-11-30T12:00:00Z", now, "zh-CN"), "2 小时");
  assert.equal(formatRemaining("2026-11-30T09:00:00Z", now, "en"), "");
  assert.equal(formatRemaining("bad", now, "en"), "");
});

test("unidentifiedShare and agentCounterRows", () => {
  assert.equal(unidentifiedShare({ total: 0, unidentified: 0 }), null);
  assert.equal(unidentifiedShare({ total: 200, unidentified: 50 }), 0.25);
  assert.equal(unidentifiedShare({ total: 10, unidentified: 20 }), 1);

  const rows = agentCounterRows({ byAgent: [{ agentKey: "codex", path: 1, header: 2, fingerprint: 3 }] });
  assert.equal(rows.length, 6);
  assert.deepEqual(rows.map((row) => row.agentKey), ["claude-code", "codex", "grok", "agy", "opencode", "pi"]);
  assert.deepEqual(rows[1], { agentKey: "codex", path: 1, header: 2, fingerprint: 3, total: 6 });
  assert.equal(rows[0].total, 0);
  assert.equal(agentCounterRows(null).length, 6);
});

test("fixtureFilename uses a sanitized 8-char id", () => {
  assert.equal(fixtureFilename("0193a1b2-c3d4-7e5f"), "agent-detect-capture-0193a1b2.json");
  assert.equal(fixtureFilename("../../etc"), "agent-detect-capture-etc.json");
  assert.equal(fixtureFilename(""), "agent-detect-capture-session.json");
});

test("batchLabelSignatures enforces 1..200 and keeps revisions", () => {
  assert.equal(batchLabelSignatures(new Map()), null);
  const picked = batchLabelSignatures(new Map([["a", 1], ["b", 4]]));
  assert.deepEqual(picked, [
    { signature: "a", expectedLabelRevision: 1 },
    { signature: "b", expectedLabelRevision: 4 },
  ]);
  const tooMany = new Map(Array.from({ length: CAPTURE_BATCH_LABEL_MAX + 1 }, (_, i) => [`s${i}`, 0] as [string, number]));
  assert.equal(batchLabelSignatures(tooMany), null);
});

test("normalizeLabelNote trims to null", () => {
  assert.equal(normalizeLabelNote("   "), null);
  assert.equal(normalizeLabelNote(" Cursor "), "Cursor");
});

test("error codes map to i18n keys", () => {
  for (const code of AGENT_DETECTION_ERROR_CODES) {
    assert.equal(agentDetectionErrorKey({ code }), `operations.agentDetection.error.${code}`);
  }
  assert.equal(agentDetectionErrorCode({ code: "agent_capture_active" }), "agent_capture_active");
  assert.equal(agentDetectionErrorCode({ code: "wallet_frozen" }), null);
  assert.equal(agentDetectionErrorKey(new Error("boom")), null);
  assert.equal(agentDetectionErrorKey(null), null);
});
