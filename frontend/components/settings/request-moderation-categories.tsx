"use client";

import { Button } from "@heroui/react";
import { CircleDot, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import * as React from "react";
import { ConfirmAlertDialog } from "@/components/common/confirm-alert-dialog";
import { InfoHint } from "@/components/common/info-hint";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { Feedback, RadioTabs, SectionHeading, choiceTabClass } from "@/components/settings/agent-detection-shared";
import {
  DialogField,
  DialogFooterButtons,
  MODERATION_FIELD_CLASS,
  ModerationDialog,
  charCount,
  moderationErrorCode,
  moderationErrorText,
} from "@/components/settings/request-moderation-events";
import type { MessageKey } from "@/lib/i18n";
import {
  CATEGORY_MODES,
  MODERATION_LIMITS,
  createModerationCategory,
  deleteModerationCategory,
  listModerationCategories,
  updateModerationCategory,
  type CategoryMode,
  type ModerationCategory,
  type ModerationMode,
} from "@/lib/request-moderation-api";
import { cn } from "@/lib/utils";

/* 运维 → 请求拦截 → 类别. Per-category mode (follow global / observe / block),
 * whether the guard model may block it, and custom categories for rules. */

type Translate = (key: MessageKey, values?: Record<string, string | number>) => string;

const KEY_PATTERN = /^[a-z0-9_-]+$/;
const BADGE = "inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium leading-4";

const EFFECTIVE_TONE: Record<ModerationMode, string> = {
  off: "bg-slate-100 text-slate-600",
  observe: "bg-amber-50 text-amber-800",
  enforce: "bg-rose-50 text-rose-700",
};

/** Stale-revision codes: the list is reloaded so the admin works on fresh data. */
const STALE_CODES = new Set(["request_moderation_conflict", "request_moderation_category_in_use"]);

function categoryModeLabel(t: Translate, mode: CategoryMode) {
  return t(`moderation.categoryMode.${mode}` as MessageKey);
}

function modeLabel(t: Translate, mode: ModerationMode) {
  return t(`moderation.mode.${mode}` as MessageKey);
}

function guardLabel(t: Translate, category: ModerationCategory) {
  if (!category.guardCategory) return t("operations.requestModeration.categories.guard.none");
  return t(
    category.modelBlockable ? "operations.requestModeration.categories.guard.blocks" : "operations.requestModeration.categories.guard.records",
    { category: category.guardCategory },
  );
}

export function RequestModerationCategories() {
  const { t } = useLocaleText();
  const [items, setItems] = React.useState<ModerationCategory[] | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [listError, setListError] = React.useState<unknown>(null);
  const [notice, setNotice] = React.useState("");
  // Dialogs hold a key, not a copy: after a conflict reloads the list, an
  // open dialog picks up the new revision (and live rule count) instead of
  // resending the stale one on every retry.
  const [editingKey, setEditingKey] = React.useState<string | null>(null);
  const [creating, setCreating] = React.useState(false);
  const [deletingKey, setDeletingKey] = React.useState<string | null>(null);
  const editing = (editingKey && items?.find((item) => item.key === editingKey)) || null;
  const deleting = (deletingKey && items?.find((item) => item.key === deletingKey)) || null;
  const [deleteBusy, setDeleteBusy] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState<unknown>(null);
  const mounted = React.useRef(true);
  const loadSeq = React.useRef(0);
  const headingId = React.useId();

  const load = React.useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setListError(null);
    try {
      const result = await listModerationCategories();
      if (!mounted.current || seq !== loadSeq.current) return;
      setItems(result.items);
    } catch (cause) {
      if (!mounted.current || seq !== loadSeq.current) return;
      setListError(cause);
    } finally {
      if (mounted.current && seq === loadSeq.current) setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
      loadSeq.current += 1;
    };
  }, [load]);

  /** Mutations return the whole list; take it, and drop any in-flight reload that would overwrite it. */
  const applyItems = React.useCallback((next: ModerationCategory[]) => {
    loadSeq.current += 1;
    setItems(next);
    setLoading(false);
    setListError(null);
  }, []);

  const onStale = React.useCallback(
    (cause: unknown) => {
      const code = moderationErrorCode(cause);
      if (code && STALE_CODES.has(code)) void load();
    },
    [load],
  );

  async function confirmDelete() {
    if (!deleting || deleteBusy) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      const result = await deleteModerationCategory(deleting.key, deleting.revision);
      if (!mounted.current) return;
      applyItems(result.items);
      setDeletingKey(null);
      setNotice(t("operations.requestModeration.categories.deleted"));
    } catch (cause) {
      if (!mounted.current) return;
      setDeleteError(cause);
      onStale(cause);
    } finally {
      if (mounted.current) setDeleteBusy(false);
    }
  }

  const count = items?.length ?? 0;
  const deleteInUse = deleting ? deleting.liveRules > 0 : false;

  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <SectionHeading id={headingId} count={count}>
            {t("operations.requestModeration.categories.heading")}
          </SectionHeading>
          <InfoHint>{t("operations.requestModeration.categories.hint")}</InfoHint>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            className="h-9 w-9 min-w-9 px-0"
            aria-label={t("common.reload")}
            isDisabled={loading}
            onPress={() => {
              setNotice("");
              void load();
            }}
          >
            <RefreshCw className={cn("h-4 w-4", loading ? "animate-spin motion-reduce:animate-none" : null)} aria-hidden />
          </Button>
          <Button
            size="sm"
            variant={count ? "outline" : "primary"}
            className="h-9 shrink-0"
            onPress={() => {
              setNotice("");
              setCreating(true);
            }}
          >
            <Plus className="h-4 w-4" aria-hidden />
            {t("operations.requestModeration.categories.add")}
          </Button>
        </div>
      </div>

      <Feedback error={listError ? moderationErrorText(t, listError, "categories") : undefined} notice={notice || undefined} />

      {items === null ? (
        loading ? (
          <p className="rounded-md border border-dashed border-slate-200 px-4 py-10 text-center text-sm text-slate-500">{t("common.loading")}</p>
        ) : null
      ) : items.length === 0 ? (
        <p className="rounded-md border border-dashed border-slate-200 px-4 py-10 text-center text-sm text-slate-500">
          {t("operations.requestModeration.categories.empty")}
        </p>
      ) : (
        <ul aria-labelledby={headingId} className="grid min-w-0 gap-2">
          {items.map((category) => (
            <CategoryRow
              key={category.key}
              category={category}
              onEdit={() => {
                setNotice("");
                setEditingKey(category.key);
              }}
              onDelete={() => {
                setNotice("");
                setDeleteError(null);
                setDeletingKey(category.key);
              }}
            />
          ))}
        </ul>
      )}

      {editing ? (
        <EditCategoryDialog
          key={editing.key}
          category={editing}
          onClose={() => setEditingKey(null)}
          onSaved={(next) => {
            applyItems(next);
            setEditingKey(null);
            setNotice(t("operations.requestModeration.categories.saved"));
          }}
          onStale={onStale}
        />
      ) : null}

      {creating ? (
        <CreateCategoryDialog
          onClose={() => setCreating(false)}
          onCreated={(next) => {
            applyItems(next);
            setCreating(false);
            setNotice(t("operations.requestModeration.categories.created"));
          }}
        />
      ) : null}

      <ConfirmAlertDialog
        open={deleting !== null}
        title={t("operations.requestModeration.categories.deleteTitle", { name: deleting?.name ?? "" })}
        description={t("operations.requestModeration.categories.deleteBody")}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        tone="primary"
        busy={deleteBusy}
        confirmDisabled={deleteInUse}
        extra={
          deleteInUse ? (
            <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {t("operations.requestModeration.categories.deleteInUse")}
            </p>
          ) : deleteError ? (
            <Feedback error={moderationErrorText(t, deleteError, "categories")} />
          ) : undefined
        }
        onConfirm={() => void confirmDelete()}
        onOpenChange={(open) => {
          if (!open && !deleteBusy) {
            setDeletingKey(null);
            setDeleteError(null);
          }
        }}
      />
    </div>
  );
}

function CategoryRow({ category, onEdit, onDelete }: { category: ModerationCategory; onEdit: () => void; onDelete: () => void }) {
  const { t } = useLocaleText();
  return (
    <li className="flex min-w-0 flex-col gap-3 rounded-md border border-slate-200 bg-white px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="grid min-w-0 gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 truncate text-sm font-semibold text-slate-900">{category.name}</span>
          <span className="min-w-0 truncate font-mono text-xs text-slate-500">{category.key}</span>
          <span className={cn(BADGE, category.builtin ? "bg-slate-100 text-slate-600" : "bg-sky-50 text-sky-800")}>
            {t(category.builtin ? "operations.requestModeration.categories.builtin" : "operations.requestModeration.categories.custom")}
          </span>
        </div>
        <dl className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
          <div className="flex items-center gap-1">
            <dt className="text-slate-400">{t("operations.requestModeration.categories.mode")}</dt>
            <dd className="font-medium text-slate-700">{categoryModeLabel(t, category.mode)}</dd>
          </div>
          <div className="flex items-center gap-1">
            <dt className="text-slate-400">{t("operations.requestModeration.categories.effective")}</dt>
            <dd>
              <span className={cn(BADGE, EFFECTIVE_TONE[category.effectiveMode])}>{modeLabel(t, category.effectiveMode)}</span>
            </dd>
          </div>
          <div className="flex min-w-0 items-center gap-1">
            <dt className="text-slate-400">{t("operations.requestModeration.categories.guard")}</dt>
            <dd className="min-w-0 break-words">{guardLabel(t, category)}</dd>
          </div>
          <div className="flex items-center gap-1">
            <dt className="text-slate-400">{t("operations.requestModeration.categories.rules")}</dt>
            <dd className="tabular-nums">{category.liveRules}</dd>
          </div>
        </dl>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          className="h-9"
          aria-label={t("operations.requestModeration.categories.editLabel", { name: category.name })}
          onPress={onEdit}
        >
          <Pencil className="h-4 w-4" aria-hidden />
          {t("common.edit")}
        </Button>
        {category.builtin ? null : (
          <Button
            size="sm"
            variant="ghost"
            className="h-9 text-rose-700 hover:text-rose-800"
            aria-label={t("operations.requestModeration.categories.deleteLabel", { name: category.name })}
            onPress={onDelete}
          >
            <Trash2 className="h-4 w-4" aria-hidden />
            {t("common.delete")}
          </Button>
        )}
      </div>
    </li>
  );
}

function EditCategoryDialog({
  category,
  onClose,
  onSaved,
  onStale,
}: {
  category: ModerationCategory;
  onClose: () => void;
  onSaved: (items: ModerationCategory[]) => void;
  onStale: (cause: unknown) => void;
}) {
  const { t } = useLocaleText();
  const id = React.useId();
  const [name, setName] = React.useState(category.name);
  const [mode, setMode] = React.useState<CategoryMode>(category.mode);
  const [modelBlockable, setModelBlockable] = React.useState(category.modelBlockable);
  const [busy, setBusy] = React.useState(false);
  const [tried, setTried] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);
  const mounted = React.useRef(true);
  React.useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const max = MODERATION_LIMITS.categoryName;
  const trimmed = name.trim();
  const nameInvalid = !trimmed || charCount(trimmed) > max;
  const canToggleGuard = category.guardCategory !== null;
  const unchanged = trimmed === category.name && mode === category.mode && modelBlockable === category.modelBlockable;

  async function submit() {
    setTried(true);
    if (nameInvalid || busy) return;
    if (unchanged) {
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await updateModerationCategory(category.key, {
        expectedRevision: category.revision,
        name: trimmed,
        mode,
        ...(canToggleGuard ? { modelBlockable } : {}),
      });
      if (!mounted.current) return;
      onSaved(result.items);
    } catch (cause) {
      if (!mounted.current) return;
      setError(cause);
      onStale(cause);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <ModerationDialog
      open
      busy={busy}
      title={t("operations.requestModeration.categories.editTitle")}
      onClose={onClose}
      onSubmit={() => void submit()}
      footer={
        <DialogFooterButtons busy={busy} cancelLabel={t("common.cancel")} submitLabel={t("common.save")} onCancel={onClose} />
      }
    >
      <p className="text-sm text-slate-600">
        <span className="font-mono text-xs text-slate-500">{category.key}</span>
        <span className="ml-2">
          {t(category.builtin ? "operations.requestModeration.categories.builtin" : "operations.requestModeration.categories.custom")}
        </span>
      </p>
      <DialogField
        id={`${id}-name`}
        label={t("operations.requestModeration.categories.name")}
        hint={t("operations.requestModeration.categories.nameHint", { max })}
        error={tried && nameInvalid ? t("operations.requestModeration.categories.nameHint", { max }) : undefined}
        counter={{ value: charCount(name), max }}
      >
        <input
          id={`${id}-name`}
          className={MODERATION_FIELD_CLASS}
          value={name}
          disabled={busy}
          maxLength={max * 2}
          autoComplete="off"
          aria-invalid={tried && nameInvalid ? true : undefined}
          aria-describedby={`${id}-name-hint`}
          onChange={(change) => setName(change.target.value)}
        />
      </DialogField>
      <div className="grid min-w-0 gap-1.5">
        <span id={`${id}-mode`} className="text-xs font-medium text-slate-700">
          {t("operations.requestModeration.categories.mode")}
        </span>
        <RadioTabs
          value={mode}
          options={CATEGORY_MODES.map((value) => ({ value, label: categoryModeLabel(t, value) }))}
          onSelect={setMode}
          ariaLabelledby={`${id}-mode`}
          disabled={busy}
          selectOnFocus
        />
        <span className="text-xs text-slate-500">{t(`operations.requestModeration.categories.modeHelp.${mode}` as MessageKey)}</span>
      </div>
      <div className="grid min-w-0 gap-1.5">
        <span id={`${id}-guard`} className="text-xs font-medium text-slate-700">
          {t("operations.requestModeration.categories.guard")}
        </span>
        <div>
          <button
            type="button"
            aria-pressed={modelBlockable}
            aria-labelledby={`${id}-guard ${id}-guard-label`}
            aria-describedby={`${id}-guard-help`}
            disabled={busy || !canToggleGuard}
            className={cn(choiceTabClass(modelBlockable, !canToggleGuard), "focus-visible:outline-offset-[-2px]")}
            onClick={() => setModelBlockable((value) => !value)}
          >
            <CircleDot className="h-3.5 w-3.5" aria-hidden />
            <span id={`${id}-guard-label`}>{t("operations.requestModeration.categories.modelBlockable")}</span>
          </button>
        </div>
        <span id={`${id}-guard-help`} className="text-xs text-slate-500">
          {canToggleGuard
            ? t("operations.requestModeration.categories.modelBlockableHelp", { category: category.guardCategory ?? "" })
            : t("operations.requestModeration.categories.modelBlockableNone")}
        </span>
      </div>
      <Feedback error={error ? moderationErrorText(t, error, "categories") : undefined} />
    </ModerationDialog>
  );
}

function CreateCategoryDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (items: ModerationCategory[]) => void }) {
  const { t } = useLocaleText();
  const id = React.useId();
  const [key, setKey] = React.useState("");
  const [name, setName] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [tried, setTried] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);
  const mounted = React.useRef(true);
  React.useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const keyMax = MODERATION_LIMITS.categoryKey;
  const nameMax = MODERATION_LIMITS.categoryName;
  const keyValue = key.trim();
  const nameValue = name.trim();
  const keyInvalid = !KEY_PATTERN.test(keyValue) || keyValue.length > keyMax;
  const nameInvalid = !nameValue || charCount(nameValue) > nameMax;

  async function submit() {
    setTried(true);
    if (keyInvalid || nameInvalid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await createModerationCategory({ key: keyValue, name: nameValue });
      if (!mounted.current) return;
      onCreated(result.items);
    } catch (cause) {
      if (!mounted.current) return;
      setError(cause);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <ModerationDialog
      open
      busy={busy}
      title={t("operations.requestModeration.categories.createTitle")}
      onClose={onClose}
      onSubmit={() => void submit()}
      footer={
        <DialogFooterButtons
          busy={busy}
          cancelLabel={t("common.cancel")}
          submitLabel={t("operations.requestModeration.categories.add")}
          submitIcon={<Plus className="h-4 w-4" aria-hidden />}
          onCancel={onClose}
        />
      }
    >
      <DialogField
        id={`${id}-key`}
        label={t("operations.requestModeration.categories.key")}
        hint={t("operations.requestModeration.categories.keyHint", { max: keyMax })}
        error={tried && keyInvalid ? t("operations.requestModeration.categories.keyHint", { max: keyMax }) : undefined}
        counter={{ value: keyValue.length, max: keyMax }}
      >
        <input
          id={`${id}-key`}
          className={cn(MODERATION_FIELD_CLASS, "font-mono")}
          value={key}
          disabled={busy}
          maxLength={keyMax}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-invalid={tried && keyInvalid ? true : undefined}
          aria-describedby={`${id}-key-hint`}
          onChange={(change) => setKey(change.target.value.toLowerCase())}
        />
      </DialogField>
      <DialogField
        id={`${id}-name`}
        label={t("operations.requestModeration.categories.name")}
        hint={t("operations.requestModeration.categories.nameHint", { max: nameMax })}
        error={tried && nameInvalid ? t("operations.requestModeration.categories.nameHint", { max: nameMax }) : undefined}
        counter={{ value: charCount(name), max: nameMax }}
      >
        <input
          id={`${id}-name`}
          className={MODERATION_FIELD_CLASS}
          value={name}
          disabled={busy}
          maxLength={nameMax * 2}
          autoComplete="off"
          aria-invalid={tried && nameInvalid ? true : undefined}
          aria-describedby={`${id}-name-hint`}
          onChange={(change) => setName(change.target.value)}
        />
      </DialogField>
      <p className="rounded-md border border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-600">
        {t("operations.requestModeration.categories.createNote")}
      </p>
      <Feedback error={error ? moderationErrorText(t, error, "categories") : undefined} />
    </ModerationDialog>
  );
}
