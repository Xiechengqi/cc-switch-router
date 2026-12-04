"use client";

import * as React from "react";
import { Alert, Button, Card } from "@heroui/react";
import { Loader2, RefreshCw } from "lucide-react";
import { InfoHint } from "@/components/common/info-hint";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { RadioTabs, SectionHeading } from "@/components/settings/agent-detection-shared";
import { ApiError } from "@/lib/api";
import type { MessageKey } from "@/lib/i18n";
import {
  GUARD_SCOPES,
  MODERATION_LIMITS,
  MODERATION_MODES,
  getModerationSettings,
  saveModerationSettings,
  testModerationGuard,
  type GuardFailureCounts,
  type GuardKeyAction,
  type GuardScope,
  type ModerationMode,
  type ModerationSettings,
} from "@/lib/request-moderation-api";
import { cn, formatDateTime } from "@/lib/utils";

/* 设置 → 站点与访问 → 请求审核 (docs/router-request-moderation-plan.md, 设置与上线).
 * Every field hot-reloads on save. The draft keeps the revision it was read at;
 * a save against a newer revision returns 409 and the admin chooses to reload. */

// Dashboard h-9 field: slate-300 edge, focus ring drawn inside (CLAUDE.md, "Contrast traps").
const FIELD_CLASS =
  "h-9 w-full min-w-0 rounded-md border border-input bg-white px-2.5 text-sm shadow-sm transition-colors hover:border-slate-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary aria-[invalid=true]:border-rose-400 disabled:cursor-not-allowed disabled:opacity-50 placeholder:text-slate-400";

type Draft = {
  mode: ModerationMode;
  guardUrl: string;
  guardModel: string;
  guardScope: GuardScope;
  timeoutMs: string;
  concurrency: string;
};
type FieldName = "guardUrl" | "guardModel" | "guardKey" | "timeoutMs" | "concurrency";
type FieldErrors = Partial<Record<FieldName, MessageKey>>;
type TestState = { kind: "ok"; text: string; categories: string[] } | { kind: "error"; text: string };

const FIELD_NAMES: readonly FieldName[] = ["guardUrl", "guardModel", "guardKey", "timeoutMs", "concurrency"];
const FAILURE_KINDS = ["busy", "breaker_open", "timeout", "http", "transport", "format"] as const satisfies readonly (keyof GuardFailureCounts)[];

function draftFrom(settings: ModerationSettings): Draft {
  return {
    mode: settings.mode,
    guardUrl: settings.guardUrl,
    guardModel: settings.guardModel,
    guardScope: settings.guardScope,
    timeoutMs: String(settings.timeoutMs),
    concurrency: String(settings.concurrency),
  };
}

function sameDraft(a: Draft, b: Draft) {
  return (Object.keys(a) as (keyof Draft)[]).every((key) => a[key].trim() === b[key].trim());
}

function wholeNumberIn(value: string, range: { min: number; max: number }) {
  if (!/^\d+$/.test(value.trim())) return null;
  const number = Number(value.trim());
  return number >= range.min && number <= range.max ? number : null;
}

function invalidKey(field: FieldName): MessageKey {
  return `settings.requestModeration.invalid.${field}`;
}

/** Mirrors check_guard_fields / check_key in src/request_moderation/api.rs. */
function validate(draft: Draft, keyAction: GuardKeyAction, key: string, fields: readonly FieldName[] = FIELD_NAMES): FieldErrors {
  const errors: FieldErrors = {};
  const url = draft.guardUrl.trim();
  const model = draft.guardModel.trim();
  if ([...url].length > MODERATION_LIMITS.guardUrl || (url && !/^https?:\/\/[^\s/?#]+/i.test(url))) errors.guardUrl = invalidKey("guardUrl");
  if ([...model].length > MODERATION_LIMITS.guardModel) errors.guardModel = invalidKey("guardModel");
  if (!url && model) errors.guardUrl = invalidKey("guardUrl");
  if (url && !model) errors.guardModel = invalidKey("guardModel");
  if (wholeNumberIn(draft.timeoutMs, MODERATION_LIMITS.timeoutMs) === null) errors.timeoutMs = invalidKey("timeoutMs");
  if (wholeNumberIn(draft.concurrency, MODERATION_LIMITS.concurrency) === null) errors.concurrency = invalidKey("concurrency");
  if (keyAction === "set") {
    const trimmed = key.trim();
    // eslint-disable-next-line no-control-regex
    if (!trimmed || [...trimmed].length > MODERATION_LIMITS.guardKey || /[\u0000-\u001f\u007f-\u009f]/.test(trimmed)) {
      errors.guardKey = invalidKey("guardKey");
    }
  }
  for (const field of FIELD_NAMES) if (!fields.includes(field)) delete errors[field];
  return errors;
}

function errorText(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}

function serverField(cause: unknown): FieldName | null {
  if (!(cause instanceof ApiError) || cause.code !== "request_moderation_settings_invalid") return null;
  const field = cause.details?.field;
  return FIELD_NAMES.find((name) => name === field) ?? null;
}

export function RequestModerationSettings({ active }: { active: boolean }) {
  const { t, locale } = useLocaleText();
  const baseId = React.useId();
  // `base` is what the draft was read from (its revision is sent on save);
  // `latest` is the newest read, for the runtime counters.
  const [base, setBase] = React.useState<ModerationSettings | null>(null);
  const [latest, setLatest] = React.useState<ModerationSettings | null>(null);
  const [draft, setDraft] = React.useState<Draft | null>(null);
  const [keyChoice, setKeyChoice] = React.useState<GuardKeyAction>("keep");
  const [keyInput, setKeyInput] = React.useState("");
  const [fieldErrors, setFieldErrors] = React.useState<FieldErrors>({});
  const [loadError, setLoadError] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState("");
  const [saved, setSaved] = React.useState(false);
  const [conflict, setConflict] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [testing, setTesting] = React.useState(false);
  const [test, setTest] = React.useState<TestState | null>(null);
  const [refreshToken, setRefreshToken] = React.useState(0);
  const generation = React.useRef(0);
  const dirtyRef = React.useRef(false);
  const baseRevision = React.useRef<number | null>(null);

  const keyAction: GuardKeyAction = base?.guardKeySet ? keyChoice : keyInput.trim() ? "set" : "keep";
  const dirty = !!base && !!draft && (!sameDraft(draft, draftFrom(base)) || keyAction !== "keep");
  dirtyRef.current = dirty;

  const adopt = React.useCallback((next: ModerationSettings) => {
    setBase(next);
    setLatest(next);
    setDraft(draftFrom(next));
    setKeyChoice("keep");
    setKeyInput("");
    setFieldErrors({});
    setConflict(false);
    setTest(null);
    baseRevision.current = next.revision;
  }, []);

  // Read when the section is shown. A clean form follows the server; a dirty
  // one keeps the draft and learns early that someone else saved.
  React.useEffect(() => {
    if (!active) return;
    const current = ++generation.current;
    setLoading(true);
    getModerationSettings()
      .then((next) => {
        if (current !== generation.current) return;
        setLoadError("");
        if (!dirtyRef.current || baseRevision.current === null) adopt(next);
        else {
          setLatest(next);
          if (next.revision !== baseRevision.current) setConflict(true);
        }
      })
      .catch((cause) => {
        if (current === generation.current) setLoadError(errorText(cause));
      })
      .finally(() => {
        if (current === generation.current) setLoading(false);
      });
    return () => {
      generation.current += 1;
    };
  }, [active, refreshToken, adopt]);

  async function reload() {
    const current = ++generation.current;
    setLoading(true);
    setError("");
    setSaved(false);
    try {
      const next = await getModerationSettings();
      if (current !== generation.current) return;
      setLoadError("");
      adopt(next);
    } catch (cause) {
      if (current === generation.current) setError(errorText(cause));
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }

  function edit<K extends keyof Draft>(field: K, value: Draft[K]) {
    setDraft((current) => (current ? { ...current, [field]: value } : current));
    setSaved(false);
    if (field !== "mode" && field !== "guardScope") setTest(null);
    setFieldErrors((current) => {
      if (!(field in current)) return current;
      const next = { ...current };
      delete next[field as FieldName];
      // URL and model are checked as a pair.
      if (field === "guardUrl") delete next.guardModel;
      if (field === "guardModel") delete next.guardUrl;
      return next;
    });
  }

  function editKey(value: string) {
    setKeyInput(value);
    setSaved(false);
    setTest(null);
    setFieldErrors((current) => {
      if (!current.guardKey) return current;
      const next = { ...current };
      delete next.guardKey;
      return next;
    });
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!base || !draft || busy || conflict || !dirty) return;
    const errors = validate(draft, keyAction, keyInput);
    // Mirrors put_settings: the saved key stays with the saved URL.
    if (keyAction === "keep" && base.guardKeySet && draft.guardUrl.trim() !== base.guardUrl.trim()) {
      errors.guardKey = "settings.requestModeration.guardKey.urlChanged";
    }
    setFieldErrors(errors);
    setSaved(false);
    if (Object.keys(errors).length) {
      setError(t("settings.requestModeration.invalid"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const next = await saveModerationSettings({
        expectedRevision: base.revision,
        mode: draft.mode,
        guardUrl: draft.guardUrl.trim(),
        guardModel: draft.guardModel.trim(),
        guardKeyAction: keyAction,
        ...(keyAction === "set" ? { guardKey: keyInput.trim() } : {}),
        guardScope: draft.guardScope,
        timeoutMs: Number(draft.timeoutMs.trim()),
        concurrency: Number(draft.concurrency.trim()),
      });
      generation.current += 1;
      adopt(next);
      setSaved(true);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "request_moderation_conflict") {
        setConflict(true);
      } else if (cause instanceof ApiError && cause.code === "request_moderation_guard_key_url_changed") {
        setFieldErrors({ guardKey: "settings.requestModeration.guardKey.urlChanged" });
        setError(t("settings.requestModeration.invalid"));
      } else {
        const field = serverField(cause);
        if (field) {
          setFieldErrors({ [field]: invalidKey(field) });
          setError(t("settings.requestModeration.invalid"));
        } else {
          setError(errorText(cause));
        }
      }
    } finally {
      setBusy(false);
    }
  }

  async function runTest() {
    if (!draft || testing) return;
    const url = draft.guardUrl.trim();
    const model = draft.guardModel.trim();
    if (!url || !model) {
      setTest({ kind: "error", text: t("settings.requestModeration.test.needEndpoint") });
      return;
    }
    const errors = validate(draft, keyAction, keyInput, ["guardUrl", "guardModel", "guardKey", "timeoutMs"]);
    if (Object.keys(errors).length) {
      setFieldErrors((current) => ({ ...current, ...errors }));
      setTest({ kind: "error", text: t("settings.requestModeration.invalid") });
      return;
    }
    setTesting(true);
    setTest(null);
    try {
      const result = await testModerationGuard({
        guardUrl: url,
        guardModel: model,
        ...(keyAction === "set" ? { guardKey: keyInput.trim() } : {}),
        ...(keyAction === "clear" ? { noKey: true } : {}),
        timeoutMs: Number(draft.timeoutMs.trim()),
      });
      setTest(
        result.ok
          ? {
              kind: "ok",
              text: t("settings.requestModeration.test.ok", { latency: result.latencyMs, safety: result.verdict.safety }),
              categories: result.verdict.categories,
            }
          : { kind: "error", text: t("settings.requestModeration.test.failed", { error: result.error }) },
      );
    } catch (cause) {
      const field = serverField(cause);
      if (field) setFieldErrors((current) => ({ ...current, [field]: invalidKey(field) }));
      setTest({ kind: "error", text: t("settings.requestModeration.test.failed", { error: field ? t(invalidKey(field)) : errorText(cause) }) });
    } finally {
      setTesting(false);
    }
  }

  const fieldId = (field: string) => `${baseId}-${field}`;
  const describedBy = (field: FieldName, help?: boolean) =>
    [help ? `${fieldId(field)}-help` : null, fieldErrors[field] ? `${fieldId(field)}-error` : null].filter(Boolean).join(" ") || undefined;
  const fieldError = (field: FieldName) =>
    fieldErrors[field] ? (
      <p id={`${fieldId(field)}-error`} className="text-xs text-rose-700">
        {t(fieldErrors[field])}
      </p>
    ) : null;
  const disabled = busy || conflict;

  return (
    <Card className="rounded-lg">
      <Card.Header className="flex-row items-start justify-between gap-4 space-y-0">
        <div className="flex min-w-0 items-center gap-1">
          <Card.Title id={`${baseId}-title`}>{t("settings.requestModeration.title")}</Card.Title>
          <InfoHint>{t("settings.requestModeration.help")}</InfoHint>
        </div>
        <Button
          size="sm"
          variant="ghost"
          isIconOnly
          className="h-9 w-9 shrink-0"
          aria-label={t("settings.requestModeration.refresh")}
          isDisabled={loading || busy}
          onPress={() => setRefreshToken((n) => n + 1)}
        >
          <RefreshCw aria-hidden className={cn("h-4 w-4", loading && "animate-spin motion-reduce:animate-none")} />
        </Button>
      </Card.Header>
      <Card.Content className="grid min-w-0 gap-6">
        {!base || !draft ? (
          loadError ? (
            <Alert status="danger">
              <span className="flex flex-wrap items-center gap-2">
                {t("settings.requestModeration.loadFailed", { error: loadError })}
                <Button size="sm" variant="outline" className="h-9" onPress={() => setRefreshToken((n) => n + 1)}>
                  {t("common.retry")}
                </Button>
              </span>
            </Alert>
          ) : (
            <p role="status" className="inline-flex items-center gap-2 text-sm text-slate-500">
              <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" />
              {t("common.loading")}
            </p>
          )
        ) : (
          <>
            <form className="grid min-w-0 gap-6" aria-labelledby={`${baseId}-title`} noValidate onSubmit={(event) => void save(event)}>
              <section className="grid gap-2" aria-labelledby={fieldId("mode")}>
                <SectionHeading id={fieldId("mode")}>{t("settings.requestModeration.mode")}</SectionHeading>
                <RadioTabs
                  value={draft.mode}
                  ariaLabelledby={fieldId("mode")}
                  disabled={disabled}
                  selectOnFocus
                  options={MODERATION_MODES.map((mode) => ({ value: mode, label: t(`moderation.mode.${mode}`) }))}
                  onSelect={(mode) => edit("mode", mode)}
                />
                <p className="text-xs leading-5 text-slate-500">{t(`settings.requestModeration.mode.${draft.mode}.help`)}</p>
              </section>

              <section className="grid gap-4 border-t border-slate-200 pt-5" aria-labelledby={fieldId("guard")}>
                <span className="inline-flex items-center gap-1">
                  <SectionHeading id={fieldId("guard")}>{t("settings.requestModeration.guard")}</SectionHeading>
                  <InfoHint>{t("settings.requestModeration.guard.help")}</InfoHint>
                </span>
                {base.guardKeyError ? <Alert status="danger">{t("settings.requestModeration.guardKey.error")}</Alert> : null}

                <div className="grid min-w-0 gap-4 sm:grid-cols-2">
                  <div className="grid min-w-0 gap-1 sm:col-span-2">
                    <label htmlFor={fieldId("guardUrl")} className="text-sm font-medium text-slate-700">
                      {t("settings.requestModeration.guardUrl")}
                    </label>
                    <input
                      id={fieldId("guardUrl")}
                      type="url"
                      inputMode="url"
                      autoComplete="off"
                      spellCheck={false}
                      className={FIELD_CLASS}
                      placeholder="https://guard.example.com/v1/chat/completions"
                      maxLength={MODERATION_LIMITS.guardUrl}
                      value={draft.guardUrl}
                      disabled={disabled}
                      aria-invalid={!!fieldErrors.guardUrl}
                      aria-describedby={describedBy("guardUrl")}
                      onChange={(event) => edit("guardUrl", event.target.value)}
                    />
                    {fieldError("guardUrl")}
                  </div>

                  <div className="grid min-w-0 content-start gap-1">
                    <label htmlFor={fieldId("guardModel")} className="text-sm font-medium text-slate-700">
                      {t("settings.requestModeration.guardModel")}
                    </label>
                    <input
                      id={fieldId("guardModel")}
                      autoComplete="off"
                      spellCheck={false}
                      className={FIELD_CLASS}
                      placeholder="Qwen3Guard-Gen-4B"
                      maxLength={MODERATION_LIMITS.guardModel}
                      value={draft.guardModel}
                      disabled={disabled}
                      aria-invalid={!!fieldErrors.guardModel}
                      aria-describedby={describedBy("guardModel")}
                      onChange={(event) => edit("guardModel", event.target.value)}
                    />
                    {fieldError("guardModel")}
                  </div>

                  <div className="grid min-w-0 content-start gap-1">
                    <span className="flex items-center justify-between gap-2">
                      <label
                        // Points at the key input only while it is shown; the
                        // keep/replace/clear tabs are labelled by their own aria-label.
                        htmlFor={!base.guardKeySet || keyChoice === "set" ? fieldId("guardKey") : undefined}
                        id={`${fieldId("guardKey")}-label`}
                        className="text-sm font-medium text-slate-700"
                      >
                        {t("settings.requestModeration.guardKey")}
                      </label>
                      <span className={cn("text-xs", base.guardKeySet ? "text-emerald-700" : "text-slate-400")}>
                        {t(base.guardKeySet ? "settings.requestModeration.guardKey.set" : "settings.requestModeration.guardKey.unset")}
                      </span>
                    </span>
                    {base.guardKeySet ? (
                      <RadioTabs
                        value={keyChoice}
                        ariaLabel={t("settings.requestModeration.guardKey.action")}
                        disabled={disabled}
                        selectOnFocus
                        options={[
                          { value: "keep" as const, label: t("settings.requestModeration.guardKey.keep") },
                          { value: "set" as const, label: t("settings.requestModeration.guardKey.replace") },
                          { value: "clear" as const, label: t("settings.requestModeration.guardKey.clear") },
                        ]}
                        onSelect={(choice) => {
                          setKeyChoice(choice);
                          editKey("");
                        }}
                      />
                    ) : null}
                    {!base.guardKeySet || keyChoice === "set" ? (
                      <input
                        id={fieldId("guardKey")}
                        type="password"
                        autoComplete="new-password"
                        spellCheck={false}
                        className={FIELD_CLASS}
                        placeholder={t("settings.requestModeration.guardKey.placeholder")}
                        maxLength={MODERATION_LIMITS.guardKey}
                        value={keyInput}
                        disabled={disabled}
                        aria-invalid={!!fieldErrors.guardKey}
                        aria-describedby={describedBy("guardKey", !base.guardKeySet)}
                        onChange={(event) => editKey(event.target.value)}
                      />
                    ) : null}
                    {!base.guardKeySet ? (
                      <p id={`${fieldId("guardKey")}-help`} className="text-xs leading-5 text-slate-500">
                        {t("settings.requestModeration.guardKey.optional")}
                      </p>
                    ) : keyChoice === "clear" ? (
                      <p className="text-xs leading-5 text-amber-700">{t("settings.requestModeration.guardKey.clearHint")}</p>
                    ) : null}
                    {fieldError("guardKey")}
                  </div>
                </div>

                <div className="grid gap-2" role="group" aria-labelledby={fieldId("scope")}>
                  <span id={fieldId("scope")} className="text-sm font-medium text-slate-700">
                    {t("settings.requestModeration.guardScope")}
                  </span>
                  <RadioTabs
                    value={draft.guardScope}
                    ariaLabelledby={fieldId("scope")}
                    disabled={disabled}
                    selectOnFocus
                    options={GUARD_SCOPES.map((scope) => ({ value: scope, label: t(`settings.requestModeration.guardScope.${scope}`) }))}
                    onSelect={(scope) => edit("guardScope", scope)}
                  />
                  <p className="text-xs leading-5 text-slate-500">{t(`settings.requestModeration.guardScope.${draft.guardScope}.help`)}</p>
                </div>

                <div className="grid min-w-0 gap-4 sm:grid-cols-2">
                  {(
                    [
                      ["timeoutMs", MODERATION_LIMITS.timeoutMs, 100],
                      ["concurrency", MODERATION_LIMITS.concurrency, 1],
                    ] as const
                  ).map(([field, range, step]) => (
                    <div key={field} className="grid min-w-0 content-start gap-1">
                      <label htmlFor={fieldId(field)} className="text-sm font-medium text-slate-700">
                        {t(`settings.requestModeration.${field}`)}
                      </label>
                      <input
                        id={fieldId(field)}
                        type="number"
                        inputMode="numeric"
                        min={range.min}
                        max={range.max}
                        step={step}
                        className={cn(FIELD_CLASS, "tabular-nums")}
                        value={draft[field]}
                        disabled={disabled}
                        aria-invalid={!!fieldErrors[field]}
                        aria-describedby={describedBy(field, true)}
                        onChange={(event) => edit(field, event.target.value)}
                      />
                      <p id={`${fieldId(field)}-help`} className="text-xs leading-5 text-slate-500">
                        {t(`settings.requestModeration.${field}.help`)}
                      </p>
                      {fieldError(field)}
                    </div>
                  ))}
                </div>

                <div className="grid gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-9"
                      isDisabled={testing || busy || !draft.guardUrl.trim() || !draft.guardModel.trim()}
                      onPress={() => void runTest()}
                    >
                      {testing ? <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : null}
                      {t(testing ? "settings.requestModeration.testing" : "settings.requestModeration.test")}
                    </Button>
                    <InfoHint>{t("settings.requestModeration.test.help")}</InfoHint>
                  </div>
                  <div aria-live="polite" className="min-w-0">
                    {test?.kind === "ok" ? (
                      <p className="text-sm text-emerald-700">
                        {test.text}
                        {test.categories.length ? (
                          <span className="block text-xs text-slate-500">
                            {t("settings.requestModeration.test.categories", { list: test.categories.join(", ") })}
                          </span>
                        ) : null}
                      </p>
                    ) : test?.kind === "error" ? (
                      <p className="break-words border-l-2 border-rose-400 bg-rose-50 px-3 py-2 text-sm text-rose-700">{test.text}</p>
                    ) : null}
                  </div>
                </div>
              </section>

              <div className="grid gap-3 border-t border-slate-200 pt-5">
                {conflict ? (
                  <Alert status="warning">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="min-w-0 flex-1">{t("settings.requestModeration.conflict")}</span>
                      <Button size="sm" variant="outline" className="h-9" isDisabled={loading} onPress={() => void reload()}>
                        {t("settings.requestModeration.reload")}
                      </Button>
                    </span>
                  </Alert>
                ) : null}
                {error ? (
                  <Alert status="danger">
                    <span role="alert">{error}</span>
                  </Alert>
                ) : null}
                <p role="status" className={cn("text-sm text-emerald-700", !saved && "sr-only")}>
                  {saved ? t("settings.requestModeration.saved") : ""}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="submit" size="sm" variant="primary" className="h-9" isDisabled={busy || conflict || !dirty}>
                    {busy ? <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : null}
                    {t("common.save")}
                  </Button>
                  {dirty ? (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-9"
                        isDisabled={busy}
                        onPress={() => {
                          setError("");
                          // After a save conflict `latest` is still the old
                          // revision: read the server again instead.
                          if (conflict) void reload();
                          else adopt(latest ?? base);
                        }}
                      >
                        {t("settings.requestModeration.discard")}
                      </Button>
                      <span className="text-xs text-amber-700">{t("settings.requestModeration.unsaved")}</span>
                    </>
                  ) : null}
                  <span className="ml-auto text-xs text-slate-400">
                    {base.updatedMs
                      ? t("settings.requestModeration.updated", {
                          who: base.updatedBy || "—",
                          time: formatDateTime(base.updatedMs, locale),
                        })
                      : t("settings.requestModeration.updatedDefault")}
                  </span>
                </div>
              </div>
            </form>

            {latest ? <RuntimeStatus settings={latest} baseId={baseId} /> : null}
          </>
        )}
      </Card.Content>
    </Card>
  );
}

function RuntimeStatus({ settings, baseId }: { settings: ModerationSettings; baseId: string }) {
  const { t, locale } = useLocaleText();
  const number = (value: number) => value.toLocaleString(locale);
  const metrics = settings.metrics;
  const failures = FAILURE_KINDS.map((kind) => [kind, metrics.guardFailures[kind] ?? 0] as const);
  const failureTotal = failures.reduce((sum, [, count]) => sum + count, 0);
  const rows: { key: MessageKey; value: string; tone?: "attention" }[] = [
    { key: "settings.requestModeration.metrics.checked", value: number(metrics.checked) },
    { key: "settings.requestModeration.metrics.skipped", value: number(metrics.skipped) },
    {
      key: "settings.requestModeration.metrics.avgEval",
      value: t("settings.requestModeration.metrics.avgEvalValue", {
        value: (metrics.avgEvalMicros / 1000).toLocaleString(locale, { maximumFractionDigits: 2 }),
      }),
    },
    { key: "settings.requestModeration.metrics.blocked", value: number(metrics.blocked) },
    { key: "settings.requestModeration.metrics.observed", value: number(metrics.observed) },
    { key: "settings.requestModeration.metrics.signalOnly", value: number(metrics.signalOnly) },
    { key: "settings.requestModeration.metrics.guardCalls", value: number(metrics.guardCalls) },
    { key: "settings.requestModeration.metrics.guardCacheHits", value: number(metrics.guardCacheHits) },
    { key: "settings.requestModeration.metrics.guardUnsafe", value: number(metrics.guardUnsafe) },
    { key: "settings.requestModeration.metrics.guardFailures", value: number(failureTotal), tone: failureTotal ? "attention" : undefined },
    { key: "settings.requestModeration.metrics.eventsCapped", value: number(metrics.eventsCapped) },
    {
      key: "settings.requestModeration.metrics.eventWriteFailures",
      value: number(metrics.eventWriteFailures),
      tone: metrics.eventWriteFailures ? "attention" : undefined,
    },
  ];
  return (
    <section className="grid gap-3 border-t border-slate-200 pt-5" aria-labelledby={`${baseId}-status`}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <SectionHeading id={`${baseId}-status`}>{t("settings.requestModeration.status")}</SectionHeading>
        <span className="text-xs text-slate-400">{t("settings.requestModeration.status.help")}</span>
        <span className="text-xs tabular-nums text-slate-400">
          · {t("settings.requestModeration.rulesetVersion", { version: settings.rulesetVersion })}
        </span>
      </div>
      {settings.breakerOpen ? <Alert status="warning">{t("settings.requestModeration.breakerOpen")}</Alert> : null}
      {settings.ruleErrors > 0 ? (
        <Alert status="warning">{t("settings.requestModeration.ruleErrors", { count: settings.ruleErrors })}</Alert>
      ) : null}
      <dl className="grid min-w-0 grid-cols-2 gap-x-4 gap-y-3 rounded-lg border border-slate-300 bg-slate-50 p-4 sm:grid-cols-3 lg:grid-cols-4">
        {rows.map((row) => (
          <div key={row.key} className="grid min-w-0 content-start gap-0.5">
            <dt className="text-xs text-slate-500">{t(row.key)}</dt>
            <dd className={cn("text-sm font-semibold tabular-nums", row.tone === "attention" ? "text-amber-700" : "text-slate-900")}>{row.value}</dd>
          </div>
        ))}
      </dl>
      {failureTotal ? (
        <p className="text-xs leading-5 text-slate-500">
          {failures
            .filter(([, count]) => count > 0)
            .map(([kind, count]) => `${t(`settings.requestModeration.failure.${kind}`)} ${number(count)}`)
            .join(" · ")}
        </p>
      ) : null}
    </section>
  );
}
