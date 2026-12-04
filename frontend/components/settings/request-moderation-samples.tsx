"use client";

import { Button, Modal } from "@heroui/react";
import { ChevronDown, Loader2, Plus, RefreshCw, Search, Trash2, X } from "lucide-react";
import * as React from "react";
import { CompactSelect } from "@/components/common/compact-select";
import { ConfirmAlertDialog } from "@/components/common/confirm-alert-dialog";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { Feedback, RadioTabs, SECTION_HEADING_CLASS, SectionHeading, choiceTabClass } from "@/components/settings/agent-detection-shared";
import {
  DIALOG_CLASS,
  EMPTY_STATE_CLASS,
  FIELD_CLASS,
  TEXTAREA_CLASS,
  charCount,
  fieldErrorOf,
  formatMs,
  useModerationCategories,
  useModerationErrorText,
} from "@/components/settings/request-moderation-rule-shared";
import {
  MODERATION_LIMITS,
  SAMPLE_EXPECTS,
  createModerationSample,
  deleteModerationSample,
  listModerationSamples,
  type BuiltinSample,
  type ModerationCategory,
  type OwnerSample,
  type SampleExpect,
  type SampleList,
} from "@/lib/request-moderation-api";
import { cn } from "@/lib/utils";

type ExpectFilter = "all" | SampleExpect;
const EXPECT_FILTERS = ["all", ...SAMPLE_EXPECTS] as const satisfies readonly ExpectFilter[];
const EXPECT_TONE: Record<SampleExpect, string> = {
  block: "text-rose-700",
  signal: "text-amber-700",
  allow: "text-emerald-700",
};

type AnySample = (OwnerSample & { builtin?: false }) | (BuiltinSample & { builtin: true });

export function RequestModerationSamples() {
  const { t } = useLocaleText();
  const errorText = useModerationErrorText();
  const baseId = React.useId();
  const { categories, names: categoryNames, error: categoryError, reload: reloadCategories } = useModerationCategories();
  const [list, setList] = React.useState<SampleList | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState("");
  const [expect, setExpect] = React.useState<ExpectFilter>("all");
  const [category, setCategory] = React.useState("");
  const [query, setQuery] = React.useState("");
  const [adding, setAdding] = React.useState<{ open: boolean; nonce: number } | null>(null);
  const [deleting, setDeleting] = React.useState<OwnerSample | null>(null);
  const [deleteBusy, setDeleteBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [showBuiltin, setShowBuiltin] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      setList(await listModerationSamples());
      setLoadError("");
    } catch (cause) {
      setLoadError(errorText(cause));
    } finally {
      setLoading(false);
    }
  }, [errorText]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const owner = list?.owner ?? [];
  const builtin = list?.builtin ?? [];
  const needle = query.trim().toLowerCase();
  const inScope = (sample: { category: string; text: string; note: string }) =>
    (!category || sample.category === category) &&
    (!needle || sample.text.toLowerCase().includes(needle) || sample.note.toLowerCase().includes(needle));
  const scopedOwner = owner.filter(inScope);
  const scopedBuiltin = builtin.filter(inScope);
  const expectCounts = Object.fromEntries(
    EXPECT_FILTERS.map((filter) => [
      filter,
      filter === "all" ? scopedOwner.length : scopedOwner.filter((sample) => sample.expect === filter).length,
    ]),
  ) as Record<ExpectFilter, number>;
  const byExpect = <T extends { expect: SampleExpect }>(sample: T) => expect === "all" || sample.expect === expect;
  const shownOwner = scopedOwner.filter(byExpect).sort((a, b) => b.createdMs - a.createdMs);
  const shownBuiltin = scopedBuiltin.filter(byExpect);
  const atLimit = !!list && owner.length >= list.max;
  const filtered = !!category || !!needle || expect !== "all";

  const categoryOptions = [
    { value: "", label: t("operations.requestModeration.rules.allCategories") },
    ...categories.map((item) => ({ value: item.key, label: item.name })),
  ];

  const confirmDelete = async () => {
    if (!deleting || deleteBusy) return;
    setDeleteBusy(true);
    setError("");
    setNotice("");
    try {
      await deleteModerationSample(deleting.id);
      const id = deleting.id;
      setList((current) => (current ? { ...current, owner: current.owner.filter((sample) => sample.id !== id) } : current));
      setNotice(t("operations.requestModeration.samples.notice.deleted"));
      setDeleting(null);
    } catch (cause) {
      setError(errorText(cause));
      setDeleting(null);
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h3 className={cn(SECTION_HEADING_CLASS, "text-slate-500")}>
          {t("operations.requestModeration.samples.heading")}
          {list ? (
            <span className="ml-1.5 tabular-nums text-slate-400">
              {t("operations.requestModeration.rules.countOfMax", { count: owner.length, max: list.max })}
            </span>
          ) : null}
        </h3>

        <div
          role="tablist"
          aria-label={t("operations.requestModeration.samples.expectFilter")}
          className="flex min-w-0 flex-1 basis-full items-center gap-1 overflow-x-auto sm:basis-auto"
        >
          {EXPECT_FILTERS.map((filter) => (
            <button
              key={filter}
              type="button"
              role="tab"
              aria-selected={expect === filter}
              className={choiceTabClass(expect === filter)}
              onClick={() => setExpect(filter)}
            >
              {filter === "all" ? t("operations.requestModeration.rules.filter.all") : t(`moderation.expect.${filter}`)}
              <span className={cn("tabular-nums", expect === filter ? "text-sky-600" : "text-slate-400")}>{expectCounts[filter]}</span>
            </button>
          ))}
        </div>

        <CompactSelect
          value={category}
          ariaLabel={t("operations.requestModeration.rules.categoryFilter")}
          className="w-40 shrink-0 grow sm:grow-0"
          triggerClassName="min-h-9 w-full"
          onChange={setCategory}
          options={categoryOptions}
        />

        <label className="flex h-9 w-44 shrink-0 grow items-center gap-1.5 rounded-md border border-input bg-white px-2.5 text-sm shadow-sm hover:border-slate-400 focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring sm:grow-0">
          <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden />
          <span className="sr-only">{t("operations.requestModeration.samples.search")}</span>
          <input
            value={query}
            placeholder={t("operations.requestModeration.samples.searchPlaceholder")}
            className="min-w-0 flex-1 bg-transparent text-xs outline-none"
            onChange={(event) => setQuery(event.target.value)}
          />
          {query ? (
            <button
              type="button"
              aria-label={t("operations.requestModeration.rules.clearSearch")}
              className="-mr-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary"
              onClick={() => setQuery("")}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </label>

        <div className="shrink-0">
          <Button
            size="sm"
            variant={owner.length ? "outline" : "primary"}
            className="h-9 shrink-0"
            isDisabled={!list || atLimit || !categories.length}
            onPress={() => {
              setNotice("");
              setAdding((current) => ({ open: true, nonce: (current?.nonce ?? 0) + 1 }));
            }}
          >
            <Plus className="h-4 w-4" />
            {t("operations.requestModeration.samples.add")}
          </Button>
        </div>
      </div>

      <p className="text-xs text-slate-500">{t("operations.requestModeration.samples.help")}</p>
      {atLimit ? <p className="text-xs text-amber-700">{t("operations.requestModeration.samples.error.limit", { max: list?.max ?? 0 })}</p> : null}
      {list?.unreadable ? (
        <p className="text-xs font-medium text-amber-700">{t("operations.requestModeration.samples.unreadable", { count: list.unreadable })}</p>
      ) : null}
      {categoryError ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-rose-700">
          <span>{errorText(categoryError)}</span>
          <Button size="sm" variant="ghost" className="h-9" onPress={() => void reloadCategories()}>
            {t("common.retry")}
          </Button>
        </div>
      ) : null}
      <Feedback error={error} notice={notice} />

      {loading && !list ? (
        <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
          {t("common.loading")}
        </div>
      ) : loadError && !list ? (
        <div className="grid justify-items-start gap-2">
          <Feedback error={loadError} />
          <Button size="sm" variant="outline" className="h-9" onPress={() => void load()}>
            <RefreshCw className="h-4 w-4" />
            {t("common.retry")}
          </Button>
        </div>
      ) : (
        <>
          {shownOwner.length ? (
            <ul className="grid min-w-0 gap-2">
              {shownOwner.map((sample) => (
                <SampleRow
                  key={sample.id}
                  sample={sample}
                  categoryName={categoryNames.get(sample.category) ?? sample.category}
                  onDelete={() => setDeleting(sample)}
                />
              ))}
            </ul>
          ) : (
            <div className={EMPTY_STATE_CLASS}>
              {filtered ? t("operations.requestModeration.samples.emptyFiltered") : t("operations.requestModeration.samples.empty")}
              {!filtered ? <p className="mt-1 text-xs text-slate-400">{t("operations.requestModeration.samples.emptyHint")}</p> : null}
            </div>
          )}

          <section className="grid min-w-0 gap-2 border-t border-slate-200 pt-5" aria-labelledby={`${baseId}-builtin`}>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <SectionHeading id={`${baseId}-builtin`} count={shownBuiltin.length} hideZero={false}>
                {t("operations.requestModeration.samples.builtinHeading")}
              </SectionHeading>
              <Button
                size="sm"
                variant="ghost"
                className="h-9"
                aria-expanded={showBuiltin}
                aria-controls={`${baseId}-builtin-list`}
                onPress={() => setShowBuiltin((open) => !open)}
              >
                <ChevronDown className={cn("h-4 w-4 transition-transform", showBuiltin ? "rotate-180" : null)} />
                {showBuiltin ? t("operations.requestModeration.samples.hideBuiltin") : t("operations.requestModeration.samples.showBuiltin")}
              </Button>
            </div>
            <p className="text-xs text-slate-500">{t("operations.requestModeration.samples.builtinHelp")}</p>
            <div id={`${baseId}-builtin-list`} hidden={!showBuiltin}>
              {shownBuiltin.length ? (
                <ul className="grid min-w-0 gap-2">
                  {shownBuiltin.map((sample) => (
                    <SampleRow
                      key={sample.id}
                      sample={{ ...sample, builtin: true }}
                      categoryName={categoryNames.get(sample.category) ?? sample.category}
                    />
                  ))}
                </ul>
              ) : (
                <div className={EMPTY_STATE_CLASS}>{t("operations.requestModeration.samples.emptyFiltered")}</div>
              )}
            </div>
          </section>
        </>
      )}

      {adding ? (
        <AddSampleDialog
          key={adding.nonce}
          open={adding.open}
          categories={categories}
          defaultCategory={category || categories[0]?.key || ""}
          onOpenChange={(open) => setAdding((current) => (current ? { ...current, open } : current))}
          onCreated={() => {
            setNotice(t("operations.requestModeration.samples.notice.added"));
            void load();
          }}
        />
      ) : null}

      <ConfirmAlertDialog
        open={!!deleting}
        tone="primary"
        title={t("operations.requestModeration.samples.confirmDeleteTitle")}
        description={
          deleting ? (
            <span className="grid gap-2">
              <span>{t("operations.requestModeration.samples.confirmDeleteBody")}</span>
              <span className="line-clamp-3 whitespace-pre-wrap break-words rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 [overflow-wrap:anywhere]">
                {deleting.text}
              </span>
            </span>
          ) : null
        }
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        busy={deleteBusy}
        onConfirm={() => void confirmDelete()}
        onOpenChange={(open) => {
          if (!open && !deleteBusy) setDeleting(null);
        }}
      />
    </div>
  );
}

function SampleRow({ sample, categoryName, onDelete }: { sample: AnySample; categoryName: string; onDelete?: () => void }) {
  const { t, locale } = useLocaleText();
  const textId = React.useId();
  const [expanded, setExpanded] = React.useState(false);
  const long = sample.text.length > 280 || sample.text.split("\n").length > 4;
  return (
    <li className="grid min-w-0 gap-1.5 rounded-lg border border-slate-200 bg-white p-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <span className={cn("font-semibold", EXPECT_TONE[sample.expect])}>{t(`moderation.expect.${sample.expect}`)}</span>
        <span className="text-slate-600">{categoryName}</span>
        {sample.builtin ? (
          <span className="text-slate-400">
            {t("operations.requestModeration.samples.builtin")}
            {sample.lang ? ` · ${sample.lang}` : null}
          </span>
        ) : (
          <span className="text-slate-400">
            {sample.createdBy || t("operations.requestModeration.rules.system")} · {formatMs(sample.createdMs, locale)}
            {sample.sourceEventId ? ` · ${t("operations.requestModeration.samples.fromEvent", { id: sample.sourceEventId })}` : null}
          </span>
        )}
        {onDelete ? (
          <Button
            size="sm"
            variant="ghost"
            isIconOnly
            className="ml-auto h-9 w-9 min-w-9 text-slate-500 hover:text-rose-700"
            aria-label={t("operations.requestModeration.samples.delete")}
            onPress={onDelete}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        ) : null}
      </div>
      <p
        id={textId}
        className={cn("whitespace-pre-wrap break-words text-sm text-slate-800 [overflow-wrap:anywhere]", long && !expanded ? "line-clamp-4" : null)}
      >
        {sample.text}
      </p>
      {long ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={textId}
          className="justify-self-start rounded text-xs font-medium text-sky-700 hover:text-sky-900 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded ? t("operations.requestModeration.samples.collapse") : t("operations.requestModeration.samples.expand")}
        </button>
      ) : null}
      {sample.note ? <p className="break-words text-xs text-slate-500 [overflow-wrap:anywhere]">{sample.note}</p> : null}
    </li>
  );
}

function AddSampleDialog({
  open,
  categories,
  defaultCategory,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  categories: ModerationCategory[];
  defaultCategory: string;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
}) {
  const { t } = useLocaleText();
  const errorText = useModerationErrorText();
  const id = React.useId();
  const [category, setCategory] = React.useState(defaultCategory);
  const [expect, setExpect] = React.useState<SampleExpect>("block");
  const [text, setText] = React.useState("");
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [field, setField] = React.useState<"text" | "note" | "category" | null>(null);

  const length = charCount(text);
  const noteLength = charCount(note.trim());
  const textInvalid = !text.trim() || length > MODERATION_LIMITS.sampleText;
  const noteInvalid = noteLength > MODERATION_LIMITS.note;

  const submit = async () => {
    if (busy || textInvalid || noteInvalid || !category) return;
    setBusy(true);
    setError("");
    setField(null);
    try {
      await createModerationSample({ category, expect, text, note: note.trim() || undefined });
      onCreated();
      onOpenChange(false);
    } catch (cause) {
      const fieldError = fieldErrorOf(cause);
      if (fieldError && (fieldError.field === "text" || fieldError.field === "note" || fieldError.field === "category")) setField(fieldError.field);
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal.Backdrop
      isOpen={open}
      onOpenChange={(next) => {
        if (!next && busy) return;
        onOpenChange(next);
      }}
    >
      <Modal.Container placement="center">
        <Modal.Dialog className={DIALOG_CLASS}>
          <Modal.CloseTrigger isDisabled={busy} />
          <Modal.Header>
            <Modal.Heading>{t("operations.requestModeration.samples.addTitle")}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="-mx-1.5 grid max-h-[65vh] gap-4 overflow-y-auto px-1.5 pb-1 text-sm text-slate-700">
            <p className="text-xs text-slate-500">{t("operations.requestModeration.samples.addHelp")}</p>
            <div className="grid min-w-0 gap-4 sm:grid-cols-2">
              <div className="grid min-w-0 content-start gap-1.5">
                <span className="text-xs font-semibold text-slate-700">{t("operations.requestModeration.samples.field.category")}</span>
                <CompactSelect
                  value={category}
                  ariaLabel={t("operations.requestModeration.samples.field.category")}
                  className="w-full"
                  triggerClassName={cn("min-h-9 w-full border-slate-300", field === "category" ? "border-rose-400" : null)}
                  onChange={setCategory}
                  options={categories.map((item) => ({ value: item.key, label: item.name }))}
                />
              </div>
              <div className="grid min-w-0 content-start gap-1.5">
                <span id={`${id}-expect`} className="text-xs font-semibold text-slate-700">
                  {t("operations.requestModeration.samples.field.expect")}
                </span>
                <RadioTabs
                  value={expect}
                  ariaLabelledby={`${id}-expect`}
                  selectOnFocus
                  onSelect={setExpect}
                  options={SAMPLE_EXPECTS.map((value) => ({ value, label: t(`moderation.expect.${value}`) }))}
                />
              </div>
            </div>
            <div className="grid min-w-0 gap-1.5">
              <label htmlFor={`${id}-text`} className="text-xs font-semibold text-slate-700">
                {t("operations.requestModeration.samples.field.text")}
              </label>
              <textarea
                id={`${id}-text`}
                rows={7}
                value={text}
                placeholder={t("operations.requestModeration.samples.textPlaceholder")}
                aria-invalid={(length > MODERATION_LIMITS.sampleText || field === "text") || undefined}
                aria-describedby={`${id}-text-count`}
                className={cn(TEXTAREA_CLASS, "resize-y")}
                onChange={(event) => {
                  setText(event.target.value);
                  if (field === "text") setField(null);
                }}
              />
              <span
                id={`${id}-text-count`}
                className={cn("text-[11px] tabular-nums", length > MODERATION_LIMITS.sampleText ? "text-rose-700" : "text-slate-400")}
              >
                {t("operations.requestModeration.samples.textCount", { count: length, max: MODERATION_LIMITS.sampleText })}
              </span>
            </div>
            <div className="grid min-w-0 gap-1.5">
              <label htmlFor={`${id}-note`} className="text-xs font-semibold text-slate-700">
                {t("operations.requestModeration.samples.field.note")}
              </label>
              <input
                id={`${id}-note`}
                value={note}
                placeholder={t("operations.requestModeration.samples.notePlaceholder")}
                aria-invalid={(noteInvalid || field === "note") || undefined}
                className={FIELD_CLASS}
                onChange={(event) => {
                  setNote(event.target.value);
                  if (field === "note") setField(null);
                }}
              />
              {noteInvalid ? (
                <p className="text-xs text-rose-700">{t("operations.requestModeration.rules.validation.note", { max: MODERATION_LIMITS.note })}</p>
              ) : null}
            </div>
            <Feedback error={error} />
          </Modal.Body>
          <Modal.Footer>
            <Button variant="outline" className="min-h-11" isDisabled={busy} onPress={() => onOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" className="min-h-11" isDisabled={busy || textInvalid || noteInvalid || !category} onPress={() => void submit()}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : null}
              {t("operations.requestModeration.samples.save")}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
