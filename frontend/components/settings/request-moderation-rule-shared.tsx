"use client";

import { Button } from "@heroui/react";
import { FlaskConical, Loader2 } from "lucide-react";
import * as React from "react";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { COMPACT_INPUT_CLASS, Feedback } from "@/components/settings/agent-detection-shared";
import { ApiError } from "@/lib/api";
import type { MessageKey } from "@/lib/i18n";
import {
  MODERATION_LIMITS,
  listModerationCategories,
  testModerationRules,
  type Exclusions,
  type MatchSpec,
  type ModerationCategory,
  type RuleDraft,
  type RuleTestHit,
  type RuleTestResult,
  type TextRange,
} from "@/lib/request-moderation-api";
import { cn } from "@/lib/utils";

// Fields sit on white cards and in white dialogs, so their edge is slate-300 (CLAUDE.md,
// "Contrast traps"); the focus outline is drawn inside the border.
export const FIELD_CLASS = cn(
  COMPACT_INPUT_CLASS,
  "w-full border-slate-300 hover:border-slate-400 focus-visible:outline-offset-[-2px]",
);
export const TEXTAREA_CLASS =
  "block w-full min-w-0 rounded-md border border-slate-300 bg-white px-2.5 py-2 text-sm leading-relaxed shadow-sm hover:border-slate-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary aria-[invalid=true]:border-rose-400 disabled:cursor-not-allowed disabled:opacity-50 placeholder:text-slate-400";
export const CHECKBOX_CLASS =
  "h-4 w-4 shrink-0 rounded border-slate-300 accent-sky-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
/** Tabs and chips inside a scrolling dialog body draw their focus ring inside. */
export const INSET_FOCUS = "focus-visible:outline-offset-[-2px]";
export const EMPTY_STATE_CLASS = "rounded-md border border-dashed border-slate-200 px-4 py-10 text-center text-sm text-slate-500";
export const DIALOG_CLASS = "light w-[min(560px,calc(100vw-2rem))] max-w-none !bg-white !text-slate-900";

const textEncoder = typeof TextEncoder === "undefined" ? null : new TextEncoder();
export function utf8Bytes(text: string) {
  return textEncoder ? textEncoder.encode(text).length : text.length;
}
export function charCount(text: string) {
  return Array.from(text).length;
}

export function formatMs(ms: number | null | undefined, locale: string) {
  if (!ms) return "";
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(ms));
}

export function formatBytes(bytes: number) {
  return bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${bytes} B`;
}

// ---- errors ----

export type FieldError = { field: string; message: string };

export function moderationErrorCode(cause: unknown) {
  return cause instanceof ApiError ? cause.code : undefined;
}

export function isConflict(cause: unknown) {
  return moderationErrorCode(cause) === "request_moderation_conflict";
}

/** The field a 400 `request_moderation_{rule,sample}_invalid` points at. */
export function fieldErrorOf(cause: unknown): FieldError | null {
  if (!(cause instanceof ApiError)) return null;
  if (cause.code !== "request_moderation_rule_invalid" && cause.code !== "request_moderation_sample_invalid") return null;
  const field = typeof cause.details?.field === "string" ? cause.details.field : "";
  if (!field) return null;
  const message = typeof cause.details?.message === "string" ? cause.details.message : "";
  return { field, message };
}

const RULE_FIELDS = ["name", "category", "tier", "note", "actions", "objects", "window", "terms", "pattern", "exclusions", "exclusionPatterns"] as const;
export type RuleField = (typeof RULE_FIELDS)[number];
export function isRuleField(value: string): value is RuleField {
  return (RULE_FIELDS as readonly string[]).includes(value);
}

const ERROR_KEYS: Record<string, MessageKey> = {
  request_moderation_conflict: "operations.requestModeration.rules.error.conflict",
  request_moderation_rule_limit: "operations.requestModeration.rules.error.limit",
  request_moderation_builtin_rule: "operations.requestModeration.rules.error.builtin",
  request_moderation_text_too_long: "operations.requestModeration.tryIt.error.tooLong",
  request_moderation_sample_limit: "operations.requestModeration.samples.error.limit",
  request_moderation_evidence_expired: "moderation.evidenceExpired",
};

/** Localised text for a moderation API failure; falls back to the server message. */
export function useModerationErrorText() {
  const { t } = useLocaleText();
  return React.useCallback(
    (cause: unknown) => {
      if (cause instanceof ApiError) {
        const fieldError = fieldErrorOf(cause);
        if (fieldError) {
          const label = isRuleField(fieldError.field)
            ? t(`operations.requestModeration.rules.field.${fieldError.field}`)
            : fieldError.field === "text"
              ? t("operations.requestModeration.samples.field.text")
              : fieldError.field;
          return t("operations.requestModeration.rules.error.invalid", { field: label, message: fieldError.message || cause.message });
        }
        const key = cause.code ? ERROR_KEYS[cause.code] : undefined;
        if (key) {
          const max = cause.details?.max ?? cause.details?.maxBytes;
          return t(key, { max: typeof max === "number" ? max : "?" });
        }
        return cause.message;
      }
      return cause instanceof Error ? cause.message : String(cause);
    },
    [t],
  );
}

// ---- categories ----

/** Category list for selects and key → name lookups. */
export function useModerationCategories() {
  const [categories, setCategories] = React.useState<ModerationCategory[]>([]);
  const [error, setError] = React.useState<unknown>(null);
  const reload = React.useCallback(async () => {
    try {
      const response = await listModerationCategories();
      setCategories([...response.items].sort((a, b) => a.sort - b.sort || a.key.localeCompare(b.key)));
      setError(null);
    } catch (cause) {
      setError(cause);
    }
  }, []);
  React.useEffect(() => {
    void reload();
  }, [reload]);
  const names = React.useMemo(() => new Map(categories.map((category) => [category.key, category.name])), [categories]);
  return { categories, names, error, reload };
}

// ---- match summary ----

function WordList({ words }: { words: string[] }) {
  if (!words.length) return <span className="text-slate-400">-</span>;
  return <span className="break-words [overflow-wrap:anywhere]">{words.join(", ")}</span>;
}

/** A rule's match definition and exclusions as a compact definition list. */
export function MatchSummary({ match, exclusions, className }: { match: MatchSpec; exclusions: Exclusions; className?: string }) {
  const { t } = useLocaleText();
  const excludedTerms = exclusions.terms ?? [];
  const excludedPatterns = exclusions.patterns ?? [];
  return (
    <dl className={cn("grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs text-slate-700", className)}>
      <dt className="text-slate-400">{t("operations.requestModeration.rules.field.kind")}</dt>
      <dd>
        {t(`operations.requestModeration.rules.kind.${match.kind}`)}
        {match.kind === "combo" ? <span className="text-slate-500"> · {t("operations.requestModeration.rules.windowValue", { window: match.window })}</span> : null}
      </dd>
      {match.kind === "combo" ? (
        <>
          <dt className="text-slate-400">{t("operations.requestModeration.rules.field.actions")}</dt>
          <dd><WordList words={match.actions} /></dd>
          <dt className="text-slate-400">{t("operations.requestModeration.rules.field.objects")}</dt>
          <dd><WordList words={match.objects} /></dd>
        </>
      ) : match.kind === "terms" ? (
        <>
          <dt className="text-slate-400">{t("operations.requestModeration.rules.field.terms")}</dt>
          <dd><WordList words={match.terms} /></dd>
        </>
      ) : (
        <>
          <dt className="text-slate-400">{t("operations.requestModeration.rules.field.pattern")}</dt>
          <dd className="break-all font-mono text-[11px]">{match.pattern}</dd>
        </>
      )}
      {excludedTerms.length ? (
        <>
          <dt className="text-slate-400">{t("operations.requestModeration.rules.field.exclusions")}</dt>
          <dd><WordList words={excludedTerms} /></dd>
        </>
      ) : null}
      {excludedPatterns.length ? (
        <>
          <dt className="text-slate-400">{t("operations.requestModeration.rules.field.exclusionPatterns")}</dt>
          <dd className="grid gap-0.5 font-mono text-[11px]">
            {excludedPatterns.map((pattern, index) => (
              <span key={index} className="break-all">{pattern}</span>
            ))}
          </dd>
        </>
      ) : null}
    </dl>
  );
}

// ---- highlighted text ----

type Range = TextRange & { label: string };
type Segment = { text: string; mark: "hit" | "excluded" | null; labels: string[] };

/** Splits `text` at every range boundary. Hits win over excluded matches where they overlap. */
export function highlightSegments(text: string, hits: Range[], excluded: Range[]): Segment[] {
  const clamp = (value: number) => Math.max(0, Math.min(text.length, value));
  const points = new Set<number>([0, text.length]);
  for (const range of [...hits, ...excluded]) {
    points.add(clamp(range.start));
    points.add(clamp(range.end));
  }
  const sorted = [...points].sort((a, b) => a - b);
  const segments: Segment[] = [];
  for (let index = 0; index < sorted.length - 1; index += 1) {
    const start = sorted[index];
    const end = sorted[index + 1];
    if (start === end) continue;
    const covering = (ranges: Range[]) => ranges.filter((range) => range.start <= start && range.end >= end);
    const hitLabels = covering(hits).map((range) => range.label);
    const excludedLabels = hitLabels.length ? [] : covering(excluded).map((range) => range.label);
    const mark = hitLabels.length ? "hit" : excludedLabels.length ? "excluded" : null;
    const labels = [...new Set(hitLabels.length ? hitLabels : excludedLabels)];
    const previous = segments[segments.length - 1];
    if (previous && previous.mark === mark && previous.labels.join("\n") === labels.join("\n")) previous.text += text.slice(start, end);
    else segments.push({ text: text.slice(start, end), mark, labels });
  }
  return segments;
}

export function HighlightedText({ text, hits, excluded, className }: { text: string; hits: Range[]; excluded: Range[]; className?: string }) {
  const segments = React.useMemo(() => highlightSegments(text, hits, excluded), [excluded, hits, text]);
  return (
    <pre
      className={cn(
        "max-h-72 min-w-0 overflow-auto whitespace-pre-wrap break-words rounded-md border border-slate-300 bg-slate-50 px-3 py-2 font-sans text-sm leading-relaxed text-slate-800 [overflow-wrap:anywhere]",
        className,
      )}
    >
      {segments.map((segment, index) =>
        segment.mark === "hit" ? (
          <mark key={index} title={segment.labels.join("\n")} className="rounded-sm bg-amber-100 px-px text-amber-950 ring-1 ring-amber-300">
            {segment.text}
          </mark>
        ) : segment.mark === "excluded" ? (
          <mark
            key={index}
            title={segment.labels.join("\n")}
            className="rounded-sm bg-sky-50 px-px text-sky-950 underline decoration-sky-400 decoration-dashed underline-offset-2"
          >
            {segment.text}
          </mark>
        ) : (
          <React.Fragment key={index}>{segment.text}</React.Fragment>
        ),
      )}
    </pre>
  );
}

// ---- try it ----

const OUTCOME_TONE = { block: "text-rose-700", signal: "text-amber-700", allow: "text-emerald-700" } as const;

/** What the rules found in a text: the normalized text with highlights, the outcome and each rule's hit. */
export function TestResultView({ result, draft = false }: { result: RuleTestResult; draft?: boolean }) {
  const { t } = useLocaleText();
  const [focus, setFocus] = React.useState<number | null>(null);
  React.useEffect(() => setFocus(null), [result]);
  const shown = focus === null ? result.hits : result.hits.filter((hit) => hit.ruleId === focus);
  const hitRanges = React.useMemo(
    () => shown.flatMap((hit) => hit.spans.map((span) => ({ ...span, label: hit.ruleName }))),
    [shown],
  );
  const excludedRanges = React.useMemo(
    () =>
      shown.flatMap((hit) =>
        hit.excluded.map((span) => ({ ...span, label: t("operations.requestModeration.tryIt.excludedBy", { rule: hit.ruleName, by: span.by }) })),
      ),
    [shown, t],
  );
  const outcomeKey = draft ? "draftOutcome" : "outcome";
  return (
    <div className="grid min-w-0 gap-3" role="status">
      <p className={cn("text-sm font-semibold", OUTCOME_TONE[result.outcome])}>
        {t(`operations.requestModeration.tryIt.${outcomeKey}.${result.outcome}`)}
      </p>
      {result.truncated ? <p className="text-xs text-amber-700">{t("operations.requestModeration.tryIt.truncated")}</p> : null}
      <div className="grid min-w-0 gap-1.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
          <span className="font-semibold text-slate-700">{t("operations.requestModeration.tryIt.normalized")}</span>
          <span className="inline-flex items-center gap-1">
            <span aria-hidden className="h-3 w-3 rounded-sm bg-amber-100 ring-1 ring-amber-300" />
            {t("operations.requestModeration.tryIt.legendHit")}
          </span>
          <span className="inline-flex items-center gap-1">
            <span aria-hidden className="h-3 w-3 rounded-sm bg-sky-50 ring-1 ring-sky-300" />
            {t("operations.requestModeration.tryIt.legendExcluded")}
          </span>
        </div>
        <HighlightedText text={result.normalized} hits={hitRanges} excluded={excludedRanges} />
        <p className="text-[11px] text-slate-400">{t("operations.requestModeration.tryIt.normalizedHelp")}</p>
      </div>
      {result.hits.length ? (
        <ul className="grid min-w-0 gap-1.5" aria-label={t("operations.requestModeration.tryIt.hits")}>
          {result.hits.map((hit) => (
            <TestHitRow
              key={hit.ruleId}
              hit={hit}
              text={result.normalized}
              draft={draft}
              focused={focus === hit.ruleId}
              onFocus={() => setFocus((current) => (current === hit.ruleId ? null : hit.ruleId))}
            />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-slate-500">{t("operations.requestModeration.tryIt.noHits")}</p>
      )}
    </div>
  );
}

function TestHitRow({ hit, text, draft, focused, onFocus }: { hit: RuleTestHit; text: string; draft: boolean; focused: boolean; onFocus: () => void }) {
  const { t } = useLocaleText();
  return (
    <li className="grid min-w-0 gap-1 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 truncate font-medium text-slate-800">{hit.ruleName}</span>
        <span className="text-slate-500">
          {hit.categoryName} · {t(`moderation.tier.${hit.tier}`)}
          {draft ? null : <> · {t(`moderation.status.${hit.status}`)}</>}
        </span>
        <span className={cn("font-medium", hit.matched ? "text-amber-700" : "text-sky-700")}>
          {hit.matched
            ? t("operations.requestModeration.tryIt.matched", { count: hit.spans.length })
            : t("operations.requestModeration.tryIt.cleared")}
        </span>
        {hit.spans.length || hit.excluded.length ? (
          <button
            type="button"
            aria-pressed={focused}
            onClick={onFocus}
            className={cn(
              "ml-auto inline-flex h-7 shrink-0 items-center rounded-md px-2 text-[11px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary",
              INSET_FOCUS,
              focused ? "bg-sky-100 font-semibold text-sky-800" : "bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900",
            )}
          >
            {t("operations.requestModeration.tryIt.onlyThis")}
          </button>
        ) : null}
      </div>
      {hit.excluded.length ? (
        <ul className="grid gap-0.5 text-slate-500">
          {hit.excluded.map((span, index) => (
            <li key={index} className="break-words [overflow-wrap:anywhere]">
              {t("operations.requestModeration.tryIt.excludedLine", { text: text.slice(span.start, span.end), by: span.by })}
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/**
 * Paste a text, run the rules on it. Without `getDraft`: every live rule (trial included).
 * With it: only the unsaved draft; `getDraft` returns null when the draft is not valid yet.
 */
export function ModerationTryIt({
  getDraft,
  draftKey,
  textareaClassName,
}: {
  getDraft?: () => RuleDraft | null;
  /** Changes whenever the draft does, so an older result can be marked stale. */
  draftKey?: string;
  textareaClassName?: string;
}) {
  const { t } = useLocaleText();
  const errorText = useModerationErrorText();
  const id = React.useId();
  const [text, setText] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [result, setResult] = React.useState<{ value: RuleTestResult; key?: string } | null>(null);
  const bytes = utf8Bytes(text);
  const tooLong = bytes > MODERATION_LIMITS.testTextBytes;

  const run = async () => {
    if (!text.trim() || tooLong || busy) return;
    let draft: RuleDraft | undefined;
    if (getDraft) {
      const built = getDraft();
      if (!built) {
        setError(t("operations.requestModeration.rules.editor.fixFirst"));
        return;
      }
      draft = built;
    }
    setBusy(true);
    setError("");
    try {
      const value = await testModerationRules(text, draft);
      setResult({ value, key: draftKey });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-w-0 gap-2">
      <label htmlFor={`${id}-text`} className="sr-only">
        {t("operations.requestModeration.tryIt.textLabel")}
      </label>
      <textarea
        id={`${id}-text`}
        value={text}
        rows={5}
        aria-invalid={tooLong || undefined}
        aria-describedby={`${id}-size`}
        placeholder={t("operations.requestModeration.tryIt.placeholder")}
        className={cn(TEXTAREA_CLASS, "min-h-28 resize-y", textareaClassName)}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" className="h-9 shrink-0" isDisabled={busy || !text.trim() || tooLong} onPress={() => void run()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <FlaskConical className="h-4 w-4" />}
          {getDraft ? t("operations.requestModeration.tryIt.runDraft") : t("operations.requestModeration.tryIt.run")}
        </Button>
        <span id={`${id}-size`} className={cn("text-xs tabular-nums", tooLong ? "text-rose-700" : "text-slate-400")}>
          {t("operations.requestModeration.tryIt.size", { size: formatBytes(bytes), max: formatBytes(MODERATION_LIMITS.testTextBytes) })}
        </span>
      </div>
      <Feedback error={error} />
      {result ? (
        <>
          {getDraft && result.key !== draftKey ? (
            <p className="text-xs text-amber-700">{t("operations.requestModeration.rules.editor.stale")}</p>
          ) : null}
          <TestResultView result={result.value} draft={!!getDraft} />
        </>
      ) : null}
    </div>
  );
}
