"use client";

import { Alert, Button, Drawer } from "@heroui/react";
import { History, ListChecks, Loader2, RefreshCw } from "lucide-react";
import * as React from "react";
import { CompactSelect } from "@/components/common/compact-select";
import { ConfirmAlertDialog } from "@/components/common/confirm-alert-dialog";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { Feedback, RadioTabs, SectionHeading, choiceTabClass } from "@/components/settings/agent-detection-shared";
import {
  CHECKBOX_CLASS,
  FIELD_CLASS,
  INSET_FOCUS,
  ModerationTryIt,
  TEXTAREA_CLASS,
  charCount,
  fieldErrorOf,
  formatMs,
  isConflict,
  isRuleField,
  useModerationErrorText,
  utf8Bytes,
  type RuleField,
} from "@/components/settings/request-moderation-rule-shared";
import type { MessageKey } from "@/lib/i18n";
import {
  MODERATION_LIMITS,
  RULE_TIERS,
  checkModerationSamples,
  createModerationRule,
  parseWordList,
  replayModerationRule,
  updateModerationRule,
  type MatchSpec,
  type ModerationCategory,
  type ModerationRule,
  type ReplayResult,
  type RuleDraft,
  type RuleTier,
  type SampleChangeKind,
  type SampleCheckChange,
  type SampleCheckResult,
} from "@/lib/request-moderation-api";
import { cn } from "@/lib/utils";

type MatchKind = MatchSpec["kind"];
const MATCH_KINDS = ["combo", "terms", "regex"] as const satisfies readonly MatchKind[];
const MAX_EXCLUSION_PATTERNS = 32;
const EDITOR_TABS = ["definition", "try", "samples", "replay"] as const;
type EditorTab = (typeof EDITOR_TABS)[number];

type Form = {
  name: string;
  category: string;
  tier: RuleTier;
  kind: MatchKind;
  actions: string;
  objects: string;
  window: string;
  terms: string;
  pattern: string;
  exclusionTerms: string;
  exclusionPatterns: string;
  note: string;
};

function formOf(rule: ModerationRule | null, defaultCategory: string): Form {
  const match = rule?.match;
  return {
    name: rule?.name ?? "",
    category: rule?.category ?? defaultCategory,
    tier: rule?.tier ?? "signal",
    kind: match?.kind ?? "combo",
    actions: match?.kind === "combo" ? match.actions.join("\n") : "",
    objects: match?.kind === "combo" ? match.objects.join("\n") : "",
    window: String(match?.kind === "combo" ? match.window : MODERATION_LIMITS.window.default),
    terms: match?.kind === "terms" ? match.terms.join("\n") : "",
    pattern: match?.kind === "regex" ? match.pattern : "",
    exclusionTerms: (rule?.exclusions.terms ?? []).join("\n"),
    exclusionPatterns: (rule?.exclusions.patterns ?? []).join("\n"),
    note: rule?.note ?? "",
  };
}

/** Regex lines: commas are part of a pattern, so only newlines split. */
function patternLines(text: string) {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function buildDraft(form: Form): RuleDraft {
  const match: MatchSpec =
    form.kind === "combo"
      ? { kind: "combo", actions: parseWordList(form.actions), objects: parseWordList(form.objects), window: Number(form.window) }
      : form.kind === "terms"
        ? { kind: "terms", terms: parseWordList(form.terms) }
        : { kind: "regex", pattern: form.pattern.trim() };
  const terms = parseWordList(form.exclusionTerms);
  const patterns = patternLines(form.exclusionPatterns);
  return {
    name: form.name.trim(),
    category: form.category,
    tier: form.kind === "terms" ? "signal" : form.tier,
    match,
    exclusions: { ...(terms.length ? { terms } : {}), ...(patterns.length ? { patterns } : {}) },
    note: form.note.trim(),
  };
}

type Translate = (key: MessageKey, values?: Record<string, string | number>) => string;

function wordListError(text: string, t: Translate, required: boolean) {
  const words = parseWordList(text);
  if (required && !words.length) return t("operations.requestModeration.rules.validation.listEmpty");
  if (words.length > MODERATION_LIMITS.wordsPerList) return t("operations.requestModeration.rules.validation.listTooMany", { max: MODERATION_LIMITS.wordsPerList });
  const long = words.find((word) => charCount(word.replace(/\*$/, "")) > MODERATION_LIMITS.wordChars);
  if (long) return t("operations.requestModeration.rules.validation.wordTooLong", { word: long, max: MODERATION_LIMITS.wordChars });
  return "";
}

function patternError(pattern: string, t: Translate) {
  if (!pattern.trim()) return t("operations.requestModeration.rules.validation.patternEmpty");
  if (utf8Bytes(pattern) > MODERATION_LIMITS.patternBytes) return t("operations.requestModeration.rules.validation.patternTooLong", { max: MODERATION_LIMITS.patternBytes });
  return "";
}

function validateForm(form: Form, categories: ModerationCategory[], t: Translate) {
  const errors: Partial<Record<RuleField, string>> = {};
  const name = form.name.trim();
  if (!name || charCount(name) > MODERATION_LIMITS.ruleName) errors.name = t("operations.requestModeration.rules.validation.name", { max: MODERATION_LIMITS.ruleName });
  if (!form.category || (categories.length && !categories.some((category) => category.key === form.category))) {
    errors.category = t("operations.requestModeration.rules.validation.category");
  }
  if (form.kind === "combo") {
    const actions = wordListError(form.actions, t, true);
    const objects = wordListError(form.objects, t, true);
    if (actions) errors.actions = actions;
    if (objects) errors.objects = objects;
    const window = Number(form.window);
    if (!Number.isInteger(window) || window < MODERATION_LIMITS.window.min || window > MODERATION_LIMITS.window.max) {
      errors.window = t("operations.requestModeration.rules.validation.window", { min: MODERATION_LIMITS.window.min, max: MODERATION_LIMITS.window.max });
    }
  } else if (form.kind === "terms") {
    const terms = wordListError(form.terms, t, true);
    if (terms) errors.terms = terms;
  } else {
    const pattern = patternError(form.pattern, t);
    if (pattern) errors.pattern = pattern;
  }
  const exclusions = wordListError(form.exclusionTerms, t, false);
  if (exclusions) errors.exclusions = exclusions;
  const patterns = patternLines(form.exclusionPatterns);
  if (patterns.length > MAX_EXCLUSION_PATTERNS) {
    errors.exclusionPatterns = t("operations.requestModeration.rules.validation.patternsTooMany", { max: MAX_EXCLUSION_PATTERNS });
  } else {
    const bad = patterns.map((pattern) => patternError(pattern, t)).find(Boolean);
    if (bad) errors.exclusionPatterns = bad;
  }
  if (charCount(form.note.trim()) > MODERATION_LIMITS.note) errors.note = t("operations.requestModeration.rules.validation.note", { max: MODERATION_LIMITS.note });
  return errors;
}

type Risk = { kind: "samples"; falseBlocks: number; misses: number } | { kind: "checkFailed"; message: string };

/**
 * Create or edit one rule. The parent remounts it (via `key`) each time it opens, so the
 * form always starts from the rule as it was when the drawer opened.
 */
export function RequestModerationRuleEditor({
  open,
  rule: initialRule,
  categories,
  categoryNames,
  onOpenChange,
  onSaved,
  loadLatest,
}: {
  open: boolean;
  /** null: a new rule. */
  rule: ModerationRule | null;
  categories: ModerationCategory[];
  categoryNames: Map<string, string>;
  onOpenChange: (open: boolean) => void;
  onSaved: (rule: ModerationRule, created: boolean) => void;
  /** Fetches the stored rule again after a 409. */
  loadLatest: (id: number) => Promise<ModerationRule | null>;
}) {
  const { t, locale } = useLocaleText();
  const errorText = useModerationErrorText();
  const baseId = React.useId();
  const [base, setBase] = React.useState(initialRule);
  const [form, setForm] = React.useState<Form>(() => formOf(initialRule, categories[0]?.key ?? ""));
  const [activate, setActivate] = React.useState(false);
  const [tab, setTab] = React.useState<EditorTab>("definition");
  const [submitted, setSubmitted] = React.useState(false);
  const [serverField, setServerField] = React.useState<{ field: RuleField; message: string } | null>(null);
  const [error, setError] = React.useState("");
  const [conflict, setConflict] = React.useState(false);
  const [reloading, setReloading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [risk, setRisk] = React.useState<Risk | null>(null);
  const [sampleCheck, setSampleCheck] = React.useState<{ value: SampleCheckResult; key: string } | null>(null);
  const [sampleBusy, setSampleBusy] = React.useState(false);
  const [sampleError, setSampleError] = React.useState("");
  const [replay, setReplay] = React.useState<{ value: ReplayResult; key: string } | null>(null);
  const [replayBusy, setReplayBusy] = React.useState(false);
  const [replayError, setReplayError] = React.useState("");

  // A new rule picks the first category once the list arrives.
  React.useEffect(() => {
    if (!form.category && categories[0]) setForm((current) => (current.category ? current : { ...current, category: categories[0].key }));
  }, [categories, form.category]);

  const draft = React.useMemo(() => buildDraft(form), [form]);
  const draftKey = React.useMemo(() => JSON.stringify(draft), [draft]);
  const clientErrors = React.useMemo(() => validateForm(form, categories, t), [categories, form, t]);
  const valid = Object.keys(clientErrors).length === 0;
  // Fields with content show their error while typing; empty required ones wait for a save.
  const overflow: Partial<Record<RuleField, boolean>> = {
    name: !!form.name.trim(),
    category: !!form.category,
    actions: !!form.actions.trim(),
    objects: !!form.objects.trim(),
    window: !!form.window.trim(),
    terms: !!form.terms.trim(),
    pattern: !!form.pattern.trim(),
    exclusions: true,
    exclusionPatterns: true,
    note: true,
  };
  const dirty = React.useMemo(
    () => JSON.stringify(buildDraft(formOf(base, categories[0]?.key ?? ""))) !== draftKey,
    [base, categories, draftKey],
  );

  const [confirmDiscard, setConfirmDiscard] = React.useState(false);
  /** Backdrop, Esc, the close button and Cancel all come here: unsaved edits are not dropped silently. */
  const requestClose = () => {
    if (saving) return;
    if (dirty) setConfirmDiscard(true);
    else onOpenChange(false);
  };

  const update = <K extends keyof Form>(key: K, value: Form[K]) => {
    setForm((current) => {
      const next = { ...current, [key]: value };
      // A word list can only be a signal rule.
      if (key === "kind" && value === "terms") next.tier = "signal";
      return next;
    });
    setServerField(null);
  };

  const fieldError = (field: RuleField) => {
    if (serverField?.field === field) return serverField.message || t("operations.requestModeration.rules.validation.server");
    const message = clientErrors[field];
    if (!message) return "";
    // Missing values wait for the first save or check; overflows show at once.
    return submitted || overflow[field] ? message : "";
  };

  const draftForTools = () => {
    setSubmitted(true);
    if (!valid) {
      setTab("definition");
      return null;
    }
    return draft;
  };

  const handleRuleError = (cause: unknown, setLocal: (message: string) => void) => {
    const field = fieldErrorOf(cause);
    if (field && isRuleField(field.field)) {
      setServerField({ field: field.field, message: field.message });
      setTab("definition");
      setLocal(errorText(cause));
      return;
    }
    if (isConflict(cause)) setConflict(true);
    setLocal(errorText(cause));
  };

  const runSampleCheck = async () => {
    const current = draftForTools();
    if (!current || sampleBusy) return;
    setSampleBusy(true);
    setSampleError("");
    try {
      const value = await checkModerationSamples(current, base?.id);
      setSampleCheck({ value, key: draftKey });
    } catch (cause) {
      handleRuleError(cause, setSampleError);
    } finally {
      setSampleBusy(false);
    }
  };

  const runReplay = async () => {
    if (!base) return;
    const current = draftForTools();
    if (!current || replayBusy) return;
    setReplayBusy(true);
    setReplayError("");
    try {
      const value = await replayModerationRule(base.id, current);
      setReplay({ value, key: draftKey });
    } catch (cause) {
      handleRuleError(cause, setReplayError);
    } finally {
      setReplayBusy(false);
    }
  };

  const persist = async () => {
    setSaving(true);
    setError("");
    try {
      const saved = base ? await updateModerationRule(base.id, base.revision, draft, activate) : await createModerationRule(draft, activate);
      onSaved(saved, !base);
      onOpenChange(false);
    } catch (cause) {
      handleRuleError(cause, setError);
    } finally {
      setSaving(false);
    }
  };

  /** Checks the samples first (unless already checked for this draft) and asks before a risky save. */
  const save = async () => {
    if (saving) return;
    setSubmitted(true);
    setRisk(null);
    if (!valid) {
      setTab("definition");
      return;
    }
    let check = sampleCheck?.key === draftKey ? sampleCheck.value : null;
    if (!check) {
      setSaving(true);
      try {
        check = await checkModerationSamples(draft, base?.id);
        setSampleCheck({ value: check, key: draftKey });
      } catch (cause) {
        setSaving(false);
        if (fieldErrorOf(cause) || isConflict(cause)) {
          handleRuleError(cause, setError);
          return;
        }
        setRisk({ kind: "checkFailed", message: errorText(cause) });
        return;
      }
      setSaving(false);
    }
    const falseBlocks = check.changed.filter((change) => change.kind === "newFalseBlock").length;
    const misses = check.changed.filter((change) => change.kind === "newMiss").length;
    if (falseBlocks || misses) {
      setRisk({ kind: "samples", falseBlocks, misses });
      return;
    }
    await persist();
  };

  const reloadLatest = async () => {
    if (!base) return;
    setReloading(true);
    try {
      const latest = await loadLatest(base.id);
      if (!latest) {
        setError(t("operations.requestModeration.rules.editor.gone"));
        return;
      }
      setBase(latest);
      setForm(formOf(latest, categories[0]?.key ?? ""));
      setConflict(false);
      setError("");
      setServerField(null);
      setSampleCheck(null);
      setReplay(null);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setReloading(false);
    }
  };

  const activateHelp = !base
    ? "operations.requestModeration.rules.editor.activateHelpNew"
    : base.status === "disabled"
      ? "operations.requestModeration.rules.editor.activateHelpDisabled"
      : base.status === "active"
        ? "operations.requestModeration.rules.editor.activateHelpActive"
        : "operations.requestModeration.rules.editor.activateHelpTrial";

  const sampleRisky = sampleCheck ? sampleCheck.value.changed.some((change) => change.kind === "newFalseBlock" || change.kind === "newMiss") : false;
  const tabs = EDITOR_TABS.filter((item) => item !== "replay" || base);
  const categoryOptions = categories.map((category) => ({ value: category.key, label: category.name }));
  if (form.category && !categories.some((category) => category.key === form.category)) {
    categoryOptions.push({ value: form.category, label: categoryNames.get(form.category) ?? form.category });
  }

  return (
    <>
      <Drawer.Backdrop
        isOpen={open}
        onOpenChange={(next) => {
          if (next) onOpenChange(true);
          else requestClose();
        }}
      >
        <Drawer.Content placement="right">
          <Drawer.Dialog className="light flex h-full w-full max-w-3xl flex-col !bg-white !text-slate-900">
            <Drawer.CloseTrigger className="!h-11 !w-11" isDisabled={saving} />
            <Drawer.Header>
              <Drawer.Heading className="pr-12 text-base">
                {base ? t("operations.requestModeration.rules.editor.editTitle") : t("operations.requestModeration.rules.editor.newTitle")}
              </Drawer.Heading>
              {base ? (
                <p className="flex min-w-0 flex-wrap gap-x-2 text-xs text-slate-500">
                  <span className="break-all font-mono">{base.key}</span>
                  <span className="tabular-nums">{t("operations.requestModeration.rules.revisionValue", { revision: base.revision })}</span>
                  {base.updatedMs ? (
                    <span>{t("operations.requestModeration.rules.updatedBy", { who: base.updatedBy || "-", time: formatMs(base.updatedMs, locale) })}</span>
                  ) : null}
                </p>
              ) : null}
              <div
                role="tablist"
                aria-label={t("operations.requestModeration.rules.editor.tabs")}
                className="-m-1 flex min-w-0 items-center gap-1 overflow-x-auto p-1"
              >
                {tabs.map((item) => (
                  <button
                    key={item}
                    id={`${baseId}-tab-${item}`}
                    type="button"
                    role="tab"
                    aria-selected={tab === item}
                    aria-controls={`${baseId}-panel-${item}`}
                    className={cn(choiceTabClass(tab === item), INSET_FOCUS)}
                    onClick={() => setTab(item)}
                  >
                    {t(`operations.requestModeration.rules.editor.tab.${item}`)}
                  </button>
                ))}
              </div>
            </Drawer.Header>

            {/* Room on each side so focus rings inside the scrolling body are not clipped. */}
            <Drawer.Body className="-mx-2 grid min-w-0 content-start gap-4 px-2 pb-2 pt-1 text-slate-700">
              {conflict && base ? (
                <Alert status="warning">
                  <div className="grid gap-2">
                    <span>{t("operations.requestModeration.rules.editor.conflict")}</span>
                    <div>
                      <Button size="sm" variant="outline" className="h-9" isDisabled={reloading} onPress={() => void reloadLatest()}>
                        {reloading ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <RefreshCw className="h-4 w-4" />}
                        {t("operations.requestModeration.rules.editor.reloadLatest")}
                      </Button>
                    </div>
                  </div>
                </Alert>
              ) : null}

              <div id={`${baseId}-panel-definition`} role="tabpanel" aria-labelledby={`${baseId}-tab-definition`} hidden={tab !== "definition"} className="grid min-w-0 gap-4">
                {base?.builtin ? <p className="text-xs leading-relaxed text-slate-500">{t("operations.requestModeration.rules.editor.builtinNote")}</p> : null}
                <Field id={`${baseId}-name`} label={t("operations.requestModeration.rules.field.name")} error={fieldError("name")}>
                  <input
                    id={`${baseId}-name`}
                    className={FIELD_CLASS}
                    value={form.name}
                    maxLength={MODERATION_LIMITS.ruleName + 20}
                    aria-invalid={!!fieldError("name") || undefined}
                    aria-describedby={fieldError("name") ? `${baseId}-name-error` : undefined}
                    onChange={(event) => update("name", event.target.value)}
                  />
                </Field>

                <div className="grid min-w-0 gap-4 sm:grid-cols-2">
                  <Field id={`${baseId}-category`} label={t("operations.requestModeration.rules.field.category")} error={fieldError("category")}>
                    <CompactSelect
                      value={form.category}
                      ariaLabel={t("operations.requestModeration.rules.field.category")}
                      className="w-full"
                      triggerClassName="min-h-9 w-full border-slate-300"
                      onChange={(value) => update("category", value)}
                      options={categoryOptions}
                    />
                  </Field>
                  <div className="grid min-w-0 content-start gap-1.5">
                    <span id={`${baseId}-tier`} className="text-xs font-semibold text-slate-700">{t("operations.requestModeration.rules.field.tier")}</span>
                    <RadioTabs
                      value={form.kind === "terms" ? "signal" : form.tier}
                      ariaLabelledby={`${baseId}-tier`}
                      selectOnFocus
                      onSelect={(value) => update("tier", value)}
                      options={RULE_TIERS.map((tier) => ({
                        value: tier,
                        label: t(`moderation.tier.${tier}`),
                        disabled: tier === "strict" && form.kind === "terms",
                      }))}
                    />
                    <p className="text-xs text-slate-500">
                      {form.kind === "terms" ? t("operations.requestModeration.rules.editor.termsSignalOnly") : t(`moderation.tier.${form.tier}.help`)}
                    </p>
                    {fieldError("tier") ? <p className="text-xs text-rose-700">{fieldError("tier")}</p> : null}
                  </div>
                </div>

                <div className="grid min-w-0 gap-1.5">
                  <span id={`${baseId}-kind`} className="text-xs font-semibold text-slate-700">{t("operations.requestModeration.rules.field.kind")}</span>
                  <RadioTabs
                    value={form.kind}
                    ariaLabelledby={`${baseId}-kind`}
                    selectOnFocus
                    onSelect={(value) => update("kind", value)}
                    options={MATCH_KINDS.map((kind) => ({ value: kind, label: t(`operations.requestModeration.rules.kind.${kind}`) }))}
                  />
                  <p className="text-xs text-slate-500">{t(`operations.requestModeration.rules.kind.${form.kind}.help`)}</p>
                </div>

                {form.kind === "combo" ? (
                  <>
                    <div className="grid min-w-0 gap-4 sm:grid-cols-2">
                      <WordListField
                        id={`${baseId}-actions`}
                        label={t("operations.requestModeration.rules.field.actions")}
                        help={t("operations.requestModeration.rules.editor.actionsHelp")}
                        value={form.actions}
                        error={fieldError("actions")}
                        onChange={(value) => update("actions", value)}
                      />
                      <WordListField
                        id={`${baseId}-objects`}
                        label={t("operations.requestModeration.rules.field.objects")}
                        help={t("operations.requestModeration.rules.editor.objectsHelp")}
                        value={form.objects}
                        error={fieldError("objects")}
                        onChange={(value) => update("objects", value)}
                      />
                    </div>
                    <Field
                      id={`${baseId}-window`}
                      label={t("operations.requestModeration.rules.field.window")}
                      help={t("operations.requestModeration.rules.editor.windowHelp", { min: MODERATION_LIMITS.window.min, max: MODERATION_LIMITS.window.max })}
                      error={fieldError("window")}
                    >
                      <input
                        id={`${baseId}-window`}
                        type="number"
                        inputMode="numeric"
                        min={MODERATION_LIMITS.window.min}
                        max={MODERATION_LIMITS.window.max}
                        className={cn(FIELD_CLASS, "w-28 tabular-nums")}
                        value={form.window}
                        aria-invalid={!!fieldError("window") || undefined}
                        aria-describedby={fieldError("window") ? `${baseId}-window-error` : undefined}
                        onChange={(event) => update("window", event.target.value)}
                      />
                    </Field>
                  </>
                ) : form.kind === "terms" ? (
                  <WordListField
                    id={`${baseId}-terms`}
                    label={t("operations.requestModeration.rules.field.terms")}
                    help={t("operations.requestModeration.rules.editor.termsHelp")}
                    value={form.terms}
                    error={fieldError("terms")}
                    onChange={(value) => update("terms", value)}
                  />
                ) : (
                  <Field
                    id={`${baseId}-pattern`}
                    label={t("operations.requestModeration.rules.field.pattern")}
                    help={t("operations.requestModeration.rules.editor.patternHelp", { max: MODERATION_LIMITS.patternBytes })}
                    error={fieldError("pattern")}
                  >
                    <textarea
                      id={`${baseId}-pattern`}
                      rows={4}
                      spellCheck={false}
                      className={cn(TEXTAREA_CLASS, "resize-y font-mono text-xs")}
                      value={form.pattern}
                      aria-invalid={!!fieldError("pattern") || undefined}
                      aria-describedby={fieldError("pattern") ? `${baseId}-pattern-error` : undefined}
                      onChange={(event) => update("pattern", event.target.value)}
                    />
                  </Field>
                )}

                <section className="grid min-w-0 gap-4 border-t border-slate-200 pt-4" aria-labelledby={`${baseId}-exclusions`}>
                  <div className="grid gap-1">
                    <SectionHeading id={`${baseId}-exclusions`}>{t("operations.requestModeration.rules.editor.exclusionsHeading")}</SectionHeading>
                    <p className="text-xs text-slate-500">{t("operations.requestModeration.rules.editor.exclusionsHelp")}</p>
                  </div>
                  <div className="grid min-w-0 gap-4 sm:grid-cols-2">
                    <WordListField
                      id={`${baseId}-exclusion-terms`}
                      label={t("operations.requestModeration.rules.field.exclusions")}
                      value={form.exclusionTerms}
                      error={fieldError("exclusions")}
                      onChange={(value) => update("exclusionTerms", value)}
                    />
                    <Field
                      id={`${baseId}-exclusion-patterns`}
                      label={t("operations.requestModeration.rules.field.exclusionPatterns")}
                      help={t("operations.requestModeration.rules.editor.exclusionPatternsHelp", { max: MAX_EXCLUSION_PATTERNS })}
                      error={fieldError("exclusionPatterns")}
                    >
                      <textarea
                        id={`${baseId}-exclusion-patterns`}
                        rows={4}
                        spellCheck={false}
                        className={cn(TEXTAREA_CLASS, "resize-y font-mono text-xs")}
                        value={form.exclusionPatterns}
                        aria-invalid={!!fieldError("exclusionPatterns") || undefined}
                        aria-describedby={fieldError("exclusionPatterns") ? `${baseId}-exclusion-patterns-error` : undefined}
                        onChange={(event) => update("exclusionPatterns", event.target.value)}
                      />
                    </Field>
                  </div>
                </section>

                <Field id={`${baseId}-note`} label={t("operations.requestModeration.rules.field.note")} error={fieldError("note")}>
                  <textarea
                    id={`${baseId}-note`}
                    rows={2}
                    className={cn(TEXTAREA_CLASS, "resize-y")}
                    value={form.note}
                    aria-invalid={!!fieldError("note") || undefined}
                    aria-describedby={fieldError("note") ? `${baseId}-note-error` : undefined}
                    onChange={(event) => update("note", event.target.value)}
                  />
                </Field>
                {base?.source ? (
                  <p className="text-xs text-slate-500">
                    {t("operations.requestModeration.rules.field.source")}: <span className="font-mono">{base.source}</span>
                  </p>
                ) : null}

                <div className="grid gap-1 rounded-md border border-slate-300 bg-slate-50 px-3 py-2.5">
                  <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm font-medium text-slate-800">
                    <input
                      type="checkbox"
                      className={CHECKBOX_CLASS}
                      checked={activate && base?.status !== "disabled"}
                      disabled={base?.status === "disabled"}
                      onChange={(event) => setActivate(event.target.checked)}
                    />
                    {t("operations.requestModeration.rules.editor.activate")}
                  </label>
                  <p className="text-xs text-slate-500">{t(activateHelp)}</p>
                </div>
              </div>

              <div id={`${baseId}-panel-try`} role="tabpanel" aria-labelledby={`${baseId}-tab-try`} hidden={tab !== "try"} className="grid min-w-0 gap-3">
                <p className="text-xs leading-relaxed text-slate-500">{t("operations.requestModeration.rules.editor.tryHelp")}</p>
                <ModerationTryIt getDraft={draftForTools} draftKey={draftKey} />
              </div>

              <div id={`${baseId}-panel-samples`} role="tabpanel" aria-labelledby={`${baseId}-tab-samples`} hidden={tab !== "samples"} className="grid min-w-0 gap-3">
                <p className="text-xs leading-relaxed text-slate-500">{t("operations.requestModeration.rules.editor.samplesHelp")}</p>
                <div>
                  <Button size="sm" variant="outline" className="h-9" isDisabled={sampleBusy} onPress={() => void runSampleCheck()}>
                    {sampleBusy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <ListChecks className="h-4 w-4" />}
                    {t("operations.requestModeration.rules.editor.runSamples")}
                  </Button>
                </div>
                <Feedback error={sampleError} />
                {sampleCheck ? (
                  <>
                    {sampleCheck.key !== draftKey ? <p className="text-xs text-amber-700">{t("operations.requestModeration.rules.editor.stale")}</p> : null}
                    <SampleCheckView result={sampleCheck.value} categoryNames={categoryNames} />
                  </>
                ) : null}
              </div>

              {base ? (
                <div id={`${baseId}-panel-replay`} role="tabpanel" aria-labelledby={`${baseId}-tab-replay`} hidden={tab !== "replay"} className="grid min-w-0 gap-3">
                  <p className="text-xs leading-relaxed text-slate-500">{t("operations.requestModeration.rules.editor.replayHelp")}</p>
                  <div>
                    <Button size="sm" variant="outline" className="h-9" isDisabled={replayBusy} onPress={() => void runReplay()}>
                      {replayBusy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <History className="h-4 w-4" />}
                      {t("operations.requestModeration.rules.editor.runReplay")}
                    </Button>
                  </div>
                  <Feedback error={replayError} />
                  {replay ? (
                    <>
                      {replay.key !== draftKey ? <p className="text-xs text-amber-700">{t("operations.requestModeration.rules.editor.stale")}</p> : null}
                      <ReplayView result={replay.value} />
                    </>
                  ) : null}
                </div>
              ) : null}

              <div aria-live="polite" className="grid gap-2">
                {submitted && !valid && tab !== "definition" ? (
                  <p className="text-xs text-rose-700">{t("operations.requestModeration.rules.editor.fixFirst")}</p>
                ) : null}
                {sampleRisky && sampleCheck?.key === draftKey && tab !== "samples" ? (
                  <p className="text-xs font-medium text-amber-700">{t("operations.requestModeration.rules.editor.samplesRiskHint")}</p>
                ) : null}
                <Feedback error={error} />
              </div>
            </Drawer.Body>

            <Drawer.Footer className="flex-wrap border-t border-slate-200 pt-4">
              <Button variant="outline" className="min-h-11" isDisabled={saving} onPress={requestClose}>
                {t("common.cancel")}
              </Button>
              <Button variant="primary" className="min-h-11" isDisabled={saving || conflict || (!!base && !dirty && !activate)} onPress={() => void save()}>
                {saving ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : null}
                {activate && base?.status !== "disabled"
                  ? t("operations.requestModeration.rules.editor.saveActivate")
                  : t("operations.requestModeration.rules.editor.save")}
              </Button>
            </Drawer.Footer>
          </Drawer.Dialog>
        </Drawer.Content>
      </Drawer.Backdrop>

      <ConfirmAlertDialog
        open={confirmDiscard}
        tone="primary"
        title={t("operations.requestModeration.rules.editor.discardTitle")}
        description={t("operations.requestModeration.rules.editor.discardBody")}
        confirmLabel={t("operations.requestModeration.rules.editor.discardConfirm")}
        cancelLabel={t("operations.requestModeration.rules.editor.keepEditing")}
        onOpenChange={(next) => {
          if (!next) setConfirmDiscard(false);
        }}
        onConfirm={() => {
          setConfirmDiscard(false);
          onOpenChange(false);
        }}
      />

      <ConfirmAlertDialog
        open={!!risk}
        tone="primary"
        title={
          risk?.kind === "checkFailed"
            ? t("operations.requestModeration.rules.editor.checkFailedTitle")
            : t("operations.requestModeration.rules.editor.riskTitle")
        }
        description={
          risk?.kind === "checkFailed" ? (
            <span>{t("operations.requestModeration.rules.editor.checkFailedBody", { error: risk.message })}</span>
          ) : risk?.kind === "samples" ? (
            <span className="grid gap-1">
              {risk.falseBlocks ? <span className="font-semibold text-rose-700">{t("operations.requestModeration.rules.editor.riskFalseBlocks", { count: risk.falseBlocks })}</span> : null}
              {risk.misses ? <span className="font-semibold text-rose-700">{t("operations.requestModeration.rules.editor.riskMisses", { count: risk.misses })}</span> : null}
              <span>{t("operations.requestModeration.rules.editor.riskBody")}</span>
            </span>
          ) : null
        }
        confirmLabel={t("operations.requestModeration.rules.editor.saveAnyway")}
        cancelLabel={t("operations.requestModeration.rules.editor.reviewFirst")}
        busy={saving}
        onOpenChange={(next) => {
          if (next) return;
          const wasSamples = risk?.kind === "samples";
          setRisk(null);
          if (wasSamples) setTab("samples");
        }}
        onConfirm={() => {
          setRisk(null);
          void persist();
        }}
      />
    </>
  );
}

function Field({ id, label, help, error, children }: { id: string; label: string; help?: string; error?: string; children: React.ReactNode }) {
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <label htmlFor={id} className="text-xs font-semibold text-slate-700">
        {label}
      </label>
      {children}
      {help ? <p className="text-xs text-slate-500">{help}</p> : null}
      {error ? (
        <p id={`${id}-error`} className="break-words text-xs text-rose-700 [overflow-wrap:anywhere]">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function WordListField({
  id,
  label,
  help,
  value,
  error,
  onChange,
}: {
  id: string;
  label: string;
  help?: string;
  value: string;
  error?: string;
  onChange: (value: string) => void;
}) {
  const { t } = useLocaleText();
  const count = parseWordList(value).length;
  return (
    <Field id={id} label={label} help={help} error={error}>
      <textarea
        id={id}
        rows={5}
        spellCheck={false}
        className={cn(TEXTAREA_CLASS, "resize-y")}
        value={value}
        aria-invalid={!!error || undefined}
        aria-describedby={error ? `${id}-count ${id}-error` : `${id}-count`}
        onChange={(event) => onChange(event.target.value)}
      />
      <span id={`${id}-count`} className={cn("text-[11px] tabular-nums", count > MODERATION_LIMITS.wordsPerList ? "text-rose-700" : "text-slate-400")}>
        {t("operations.requestModeration.rules.editor.wordCount", { count, max: MODERATION_LIMITS.wordsPerList })}
      </span>
    </Field>
  );
}

const CHANGE_ORDER: SampleChangeKind[] = ["newFalseBlock", "newMiss", "newFalseSignal", "changed", "fixed"];
const CHANGE_TONE: Record<SampleChangeKind, "attention" | "default"> = {
  newFalseBlock: "attention",
  newMiss: "attention",
  newFalseSignal: "attention",
  changed: "default",
  fixed: "default",
};

export function SampleCheckView({ result, categoryNames }: { result: SampleCheckResult; categoryNames: Map<string, string> }) {
  const { t } = useLocaleText();
  const baseId = React.useId();
  const groups = CHANGE_ORDER.map((kind) => ({ kind, items: result.changed.filter((change) => change.kind === kind) })).filter((group) => group.items.length);
  return (
    <div className="grid min-w-0 gap-4" role="status">
      <p className="text-sm text-slate-700">
        {t("operations.requestModeration.rules.check.summary", { total: result.total, hits: result.draftHits, wrong: result.wrongAfter })}
      </p>
      {result.unreadable ? <p className="text-xs text-amber-700">{t("operations.requestModeration.samples.unreadable", { count: result.unreadable })}</p> : null}
      {groups.length ? (
        groups.map((group) => (
          <section key={group.kind} className="grid min-w-0 gap-2" aria-labelledby={`${baseId}-${group.kind}`}>
            <SectionHeading id={`${baseId}-${group.kind}`} tone={CHANGE_TONE[group.kind]} count={group.items.length}>
              {t(`operations.requestModeration.rules.check.kind.${group.kind}`)}
            </SectionHeading>
            <p className="text-xs text-slate-500">{t(`operations.requestModeration.rules.check.kind.${group.kind}.help`)}</p>
            <ul className="grid min-w-0 gap-1.5">
              {group.items.map((change) => (
                <SampleChangeRow key={change.id} change={change} categoryName={categoryNames.get(change.category) ?? change.category} />
              ))}
            </ul>
          </section>
        ))
      ) : (
        <p className="rounded-md border border-dashed border-slate-200 px-4 py-6 text-center text-sm text-slate-500">{t("operations.requestModeration.rules.check.noChanges")}</p>
      )}
    </div>
  );
}

function SampleChangeRow({ change, categoryName }: { change: SampleCheckChange; categoryName: string }) {
  const { t } = useLocaleText();
  return (
    <li className="grid min-w-0 gap-1 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs">
      <p className="flex min-w-0 flex-wrap gap-x-2 text-slate-500">
        <span>{t(`operations.requestModeration.samples.source.${change.source}`)}</span>
        <span>{categoryName}</span>
        <span>{t(`moderation.expect.${change.expect}`)}</span>
        <span className="font-medium text-slate-700">
          {t("operations.requestModeration.rules.check.beforeAfter", {
            before: t(`operations.requestModeration.rules.check.outcome.${change.before}`),
            after: t(`operations.requestModeration.rules.check.outcome.${change.after}`),
          })}
        </span>
      </p>
      <p className="line-clamp-4 whitespace-pre-wrap break-words text-slate-800 [overflow-wrap:anywhere]" title={change.text}>
        {change.text}
      </p>
    </li>
  );
}

function ReplayView({ result }: { result: ReplayResult }) {
  const { t, locale } = useLocaleText();
  return (
    <div className="grid min-w-0 gap-3" role="status">
      <p className="text-sm text-slate-700">
        {t("operations.requestModeration.rules.replay.summary", { total: result.total, still: result.stillMatch, lost: result.noLongerMatch })}
      </p>
      {result.unreadable ? <p className="text-xs text-amber-700">{t("operations.requestModeration.rules.replay.unreadable", { count: result.unreadable })}</p> : null}
      {result.total === 0 ? (
        <p className="rounded-md border border-dashed border-slate-200 px-4 py-6 text-center text-sm text-slate-500">{t("operations.requestModeration.rules.replay.empty")}</p>
      ) : result.items.length ? (
        <div className="grid min-w-0 gap-1.5">
          <SectionHeading tone="attention" count={result.noLongerMatch}>
            {t("operations.requestModeration.rules.replay.lostHeading")}
          </SectionHeading>
          <ul className="grid min-w-0 divide-y divide-slate-100 rounded-md border border-slate-200 bg-white text-xs">
            {result.items.map((item) => (
              <li key={item.eventId} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2">
                <span className="tabular-nums font-medium text-slate-800">#{item.eventId}</span>
                <span className="text-slate-500">{formatMs(item.createdMs, locale)}</span>
                <span className="text-slate-600">{item.action === "blocked" ? t("moderation.action.block") : item.action === "observed" ? t("moderation.action.observe") : item.action}</span>
                <span className="min-w-0 truncate font-mono text-[11px] text-slate-400" title={item.requestId}>
                  {item.requestId}
                </span>
              </li>
            ))}
          </ul>
          {result.noLongerMatch > result.items.length ? (
            <p className="text-xs text-slate-400">{t("operations.requestModeration.rules.replay.more", { shown: result.items.length, total: result.noLongerMatch })}</p>
          ) : null}
        </div>
      ) : (
        <p className="text-sm text-emerald-700">{t("operations.requestModeration.rules.replay.allStill")}</p>
      )}
    </div>
  );
}
