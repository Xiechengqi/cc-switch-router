"use client";

import { Button, Modal } from "@heroui/react";
import { FlaskConical, Gavel, Loader2, RefreshCw, Search, Undo2, X } from "lucide-react";
import * as React from "react";
import { CompactSelect } from "@/components/common/compact-select";
import { ExpandableRecordTable, RecordDetailList, type RecordTableColumn } from "@/components/common/expandable-record-table";
import { InfoHint } from "@/components/common/info-hint";
import { useLocaleText } from "@/components/i18n/locale-provider";
import {
  COMPACT_INPUT_CLASS,
  Feedback,
  RadioTabs,
  SECTION_HEADING_CLASS,
  SectionHeading,
  choiceTabClass,
  formatDateTime,
} from "@/components/settings/agent-detection-shared";
import { ApiError } from "@/lib/api";
import type { MessageKey } from "@/lib/i18n";
import {
  APPEAL_WINDOW_DAYS,
  EVENT_STATUS_FILTERS,
  MODERATION_LIMITS,
  SAMPLE_EXPECTS,
  createModerationSample,
  getModerationEvent,
  getModerationEvidence,
  listModerationCategories,
  listModerationEvents,
  listModerationRules,
  resolveModerationAppeal,
  revokeModerationEvent,
  revokeModerationEventsByRule,
  type EventFilter,
  type EventStatusFilter,
  type Evidence,
  type ModerationCategory,
  type ModerationEvent,
  type ModerationRule,
  type SampleExpect,
} from "@/lib/request-moderation-api";
import { cn } from "@/lib/utils";

/* 运维 → 请求拦截 → 事件. Admin review list: filter, expand a row to read its
 * evidence (audited server-side, so only on expand), revoke, resolve appeals,
 * keep a sample, and bulk-revoke after a bad rule. */

type Translate = (key: MessageKey, values?: Record<string, string | number>) => string;
type StatusTab = "all" | EventStatusFilter;

const DAY_MS = 24 * 60 * 60 * 1000;
const SEARCH_DEBOUNCE_MS = 400;
const GUARD_RULE_ID = 0;

// ---------------------------------------------------------------- shared bits
// Also used by request-moderation-categories.tsx.

/** Compact field for dialogs: slate-300 edge so it stays visible on a white dialog. */
export const MODERATION_FIELD_CLASS = cn(COMPACT_INPUT_CLASS, "w-full border-slate-300 hover:border-slate-400");

/** Inset ring for links and buttons inside the table, which clips anything drawn outside. */
const INSET_FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
const TEXT_LINK_CLASS = cn("rounded-sm text-xs font-medium text-sky-700 underline-offset-2 hover:underline", INSET_FOCUS);

export function charCount(text: string) {
  return [...text].length;
}

export function moderationErrorCode(cause: unknown) {
  return cause instanceof ApiError ? cause.code : undefined;
}

/** Localised text for a request-moderation API failure; falls back to the server message. */
export function moderationErrorText(t: Translate, cause: unknown, scope: "events" | "categories"): string {
  const code = moderationErrorCode(cause);
  if (code === "request_moderation_conflict") return t(`operations.requestModeration.${scope}.error.conflict`);
  if (code === "request_moderation_evidence_expired") return t("moderation.evidenceExpired");
  if (code === "request_moderation_evidence_unreadable") return t("operations.requestModeration.events.evidence.unreadable");
  if (code) {
    const key = `operations.requestModeration.${scope}.error.${code}` as MessageKey;
    const text = t(key);
    if (text !== key) return text;
  }
  return cause instanceof Error ? cause.message : String(cause);
}

/** White form dialog with a bare close trigger and 44px footer buttons. */
export function ModerationDialog({
  open,
  busy,
  title,
  onClose,
  onSubmit,
  footer,
  className,
  children,
}: {
  open: boolean;
  busy: boolean;
  title: React.ReactNode;
  onClose: () => void;
  onSubmit: () => void;
  footer: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Modal.Backdrop
      isOpen={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <Modal.Container placement="center">
        <Modal.Dialog className={cn("light w-[min(560px,calc(100vw-2rem))] max-w-none !bg-white !text-slate-900", className)}>
          <Modal.CloseTrigger isDisabled={busy} />
          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy) onSubmit();
            }}
          >
            <Modal.Header>
              <Modal.Heading>{title}</Modal.Heading>
            </Modal.Header>
            {/* -mx-1 px-1: room for the tab and field focus rings inside the scrolling body. */}
            <Modal.Body className="-mx-1 grid max-h-[70vh] gap-4 overflow-y-auto px-1 pb-1">{children}</Modal.Body>
            <Modal.Footer>{footer}</Modal.Footer>
          </form>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

/** Label, field, and a hint line that turns rose when `error` is set. */
export function DialogField({
  id,
  label,
  hint,
  error,
  counter,
  children,
}: {
  id: string;
  label: React.ReactNode;
  hint?: React.ReactNode;
  error?: string;
  counter?: { value: number; max: number };
  children: React.ReactNode;
}) {
  return (
    <div className="grid min-w-0 content-start gap-1">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-xs font-medium text-slate-700">
          {label}
        </label>
        {counter ? (
          <span aria-hidden className={cn("text-xs tabular-nums", counter.value > counter.max ? "text-rose-700" : "text-slate-400")}>
            {counter.value}/{counter.max}
          </span>
        ) : null}
      </div>
      {children}
      {error || hint ? (
        <span id={`${id}-hint`} className={error ? "text-xs text-rose-700" : "text-xs text-slate-500"}>
          {error || hint}
        </span>
      ) : null}
    </div>
  );
}

export function DialogFooterButtons({
  busy,
  cancelLabel,
  submitLabel,
  submitIcon,
  submitDisabled,
  tone = "primary",
  onCancel,
}: {
  busy: boolean;
  cancelLabel: string;
  submitLabel: React.ReactNode;
  submitIcon?: React.ReactNode;
  submitDisabled?: boolean;
  tone?: "primary" | "danger";
  onCancel: () => void;
}) {
  return (
    <>
      <Button variant="ghost" className="min-h-11" isDisabled={busy} onPress={onCancel}>
        {cancelLabel}
      </Button>
      <Button type="submit" variant={tone} className="min-h-11" isDisabled={busy || submitDisabled}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : submitIcon}
        {submitLabel}
      </Button>
    </>
  );
}

// ------------------------------------------------------------------- helpers

function formatMs(ms: number | null | undefined, locale: string) {
  return ms ? formatDateTime(new Date(ms).toISOString(), locale) : "";
}

function isBlocked(event: ModerationEvent) {
  return event.action === "blocked";
}

function appealPending(event: ModerationEvent) {
  return event.appealMs !== null && event.appealResolvedMs === null;
}

function canRevoke(event: ModerationEvent) {
  return isBlocked(event) && event.revokedMs === null;
}

function actionLabel(t: Translate, event: ModerationEvent) {
  return isBlocked(event) ? t("moderation.action.block") : t("moderation.action.observe");
}

function sourceLabel(t: Translate, source: string) {
  if (source === "rule") return t("moderation.source.rule");
  if (source === "model") return t("moderation.source.model");
  if (source === "trial") return t("moderation.status.trial");
  return source;
}

function modeLabel(t: Translate, mode: string) {
  return mode === "off" || mode === "observe" || mode === "enforce" ? t(`moderation.mode.${mode}`) : mode;
}

function tierLabel(t: Translate, tier: string) {
  return tier === "strict" || tier === "signal" ? t(`moderation.tier.${tier}`) : tier;
}

function ruleStatusLabel(t: Translate, status: string) {
  return status === "active" || status === "trial" || status === "disabled" ? t(`moderation.status.${status}`) : status;
}

function statusTabLabel(t: Translate, status: StatusTab) {
  switch (status) {
    case "all":
      return t("operations.requestModeration.events.status.all");
    case "blocked":
      return t("moderation.action.block");
    case "observed":
      return t("moderation.action.observe");
    case "counted":
      return t("moderation.counted");
    case "revoked":
      return t("moderation.revoked");
    case "appeal_pending":
      return t("moderation.appealPending");
  }
}

function accountLabel(t: Translate, event: ModerationEvent) {
  return event.userEmail || event.userId || t("operations.requestModeration.events.noAccount");
}

function num(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function coverageText(t: Translate, coverage: Record<string, unknown> | null) {
  if (!coverage) return "";
  const parts = [t("operations.requestModeration.events.coverage.texts", { count: num(coverage.texts) })];
  if (num(coverage.images)) parts.push(t("operations.requestModeration.events.coverage.images", { count: num(coverage.images) }));
  if (num(coverage.files)) parts.push(t("operations.requestModeration.events.coverage.files", { count: num(coverage.files) }));
  if (coverage.truncated === true) parts.push(t("operations.requestModeration.events.coverage.truncated"));
  if (typeof coverage.missing === "string") parts.push(t("operations.requestModeration.events.coverage.missing", { reason: coverage.missing }));
  return parts.join(" · ");
}

function guardText(t: Translate, guard: Record<string, unknown> | null) {
  if (!guard) return "";
  const latency = num(guard.latencyMs);
  if (typeof guard.failure === "string") {
    return t("operations.requestModeration.events.guard.failure", { failure: guard.failure, latency });
  }
  const categories = Array.isArray(guard.categories) ? guard.categories.filter((c): c is string => typeof c === "string") : [];
  return (
    t("operations.requestModeration.events.guard.verdict", {
      safety: typeof guard.safety === "string" ? guard.safety : "?",
      categories: categories.length ? ` (${categories.join(", ")})` : "",
      latency,
    }) + (guard.cached === true ? t("operations.requestModeration.events.guard.cached") : "")
  );
}

function evidenceText(evidence: Evidence) {
  return evidence.snippets.map((snippet) => snippet.text).join("\n");
}

function toLocalInput(ms: number) {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fromLocalInput(value: string) {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

const BADGE = "inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium leading-4";

function StatusBadges({ event }: { event: ModerationEvent }) {
  const { t } = useLocaleText();
  return (
    <div className="flex min-w-0 flex-wrap gap-1">
      {event.revokedMs !== null ? (
        <span className={cn(BADGE, "bg-slate-100 text-slate-600 line-through decoration-slate-400")}>{t("moderation.revoked")}</span>
      ) : event.counted ? (
        <span className={cn(BADGE, "bg-rose-50 text-rose-700")}>{t("moderation.counted")}</span>
      ) : (
        <span className={cn(BADGE, "bg-slate-100 text-slate-500")}>{t("moderation.notCounted")}</span>
      )}
      {appealPending(event) ? (
        <span className={cn(BADGE, "bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-200")}>{t("moderation.appealPending")}</span>
      ) : event.appealResolution === "upheld" ? (
        <span className={cn(BADGE, "bg-slate-100 text-slate-600")}>{t("moderation.appealUpheld")}</span>
      ) : event.appealResolution === "revoked" ? (
        <span className={cn(BADGE, "bg-emerald-50 text-emerald-700")}>{t("moderation.appealRevoked")}</span>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ the view

type EvidenceState =
  | { id: number; kind: "loading" }
  | { id: number; kind: "ready"; evidence: Evidence }
  | { id: number; kind: "missing" }
  | { id: number; kind: "error"; cause: unknown };

type DialogState =
  | { kind: "revoke"; event: ModerationEvent }
  | { kind: "appeal"; event: ModerationEvent }
  | { kind: "sample"; event: ModerationEvent; text: string }
  | { kind: "bulk" };

export function RequestModerationEvents() {
  const { t, locale } = useLocaleText();
  const baseId = React.useId();

  const [status, setStatus] = React.useState<StatusTab>("all");
  const [category, setCategory] = React.useState("");
  const [ruleId, setRuleId] = React.useState("");
  const [search, setSearch] = React.useState("");
  const [user, setUser] = React.useState("");
  const [share, setShare] = React.useState<{ id: string; name: string } | null>(null);

  const [items, setItems] = React.useState<ModerationEvent[]>([]);
  const [nextCursor, setNextCursor] = React.useState<string | null>(null);
  const [pendingAppeals, setPendingAppeals] = React.useState(0);
  const [loading, setLoading] = React.useState(true);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [listError, setListError] = React.useState<unknown>(null);
  const [notice, setNotice] = React.useState("");

  const [categories, setCategories] = React.useState<ModerationCategory[]>([]);
  const [rules, setRules] = React.useState<ModerationRule[]>([]);

  const [expandedId, setExpandedId] = React.useState<number | null>(null);
  const [evidence, setEvidence] = React.useState<EvidenceState | null>(null);
  const [dialog, setDialog] = React.useState<DialogState | null>(null);

  const mounted = React.useRef(true);
  const listSeq = React.useRef(0);
  const evidenceSeq = React.useRef(0);

  React.useEffect(() => {
    mounted.current = true;
    return () => {
      // Drop in-flight list and evidence reads; their results are never shown.
      mounted.current = false;
      listSeq.current += 1;
      evidenceSeq.current += 1;
    };
  }, []);

  React.useEffect(() => {
    const timer = window.setTimeout(() => setUser(search.trim()), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [search]);

  // Names for the category and rule filters; the list still works without them.
  React.useEffect(() => {
    void listModerationCategories()
      .then((page) => mounted.current && setCategories(page.items))
      .catch(() => undefined);
    void listModerationRules()
      .then((page) => mounted.current && setRules(page.items))
      .catch(() => undefined);
  }, []);

  const filter = React.useMemo<EventFilter>(
    () => ({
      status: status === "all" ? undefined : status,
      category: category || undefined,
      ruleId: ruleId ? Number(ruleId) : undefined,
      user: user || undefined,
      shareId: share?.id,
    }),
    [status, category, ruleId, user, share],
  );

  const clearEvidence = React.useCallback(() => {
    evidenceSeq.current += 1;
    setExpandedId(null);
    setEvidence(null);
  }, []);

  const load = React.useCallback(
    async (cursor?: string) => {
      const seq = ++listSeq.current;
      if (cursor) {
        setLoadingMore(true);
      } else {
        setLoading(true);
        clearEvidence();
      }
      try {
        const page = await listModerationEvents({ ...filter, cursor });
        if (seq !== listSeq.current) return;
        setItems((current) => {
          if (!cursor) return page.items;
          const seen = new Set(current.map((item) => item.id));
          return [...current, ...page.items.filter((item) => !seen.has(item.id))];
        });
        setNextCursor(page.nextCursor);
        setPendingAppeals(page.pendingAppeals);
        setListError(null);
      } catch (cause) {
        if (seq === listSeq.current) setListError(cause);
      } finally {
        if (seq === listSeq.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [filter, clearEvidence],
  );

  React.useEffect(() => {
    void load();
  }, [load]);

  const categoryName = React.useCallback(
    (key: string) => categories.find((item) => item.key === key)?.name ?? key,
    [categories],
  );

  const ruleName = React.useCallback(
    (event: ModerationEvent, id: number) => {
      if (id === GUARD_RULE_ID) return t("operations.requestModeration.events.evidence.guardSubmission");
      const name = event.hits.find((hit) => hit.ruleId === id)?.ruleName ?? rules.find((rule) => rule.id === id)?.name;
      return name || t("operations.requestModeration.events.hits.deleted", { id });
    },
    [rules, t],
  );

  /** Puts a fresh copy of an event into the list and into an open dialog. */
  const replaceRow = React.useCallback((fresh: ModerationEvent) => {
    setItems((current) => current.map((item) => (item.id === fresh.id ? fresh : item)));
    setDialog((current) => (current && current.kind !== "bulk" && current.event.id === fresh.id ? { ...current, event: fresh } : current));
  }, []);

  const refreshRow = React.useCallback(
    async (id: number) => {
      try {
        const fresh = await getModerationEvent(id);
        if (mounted.current) replaceRow(fresh);
      } catch {
        // The dialog already shows why the write failed.
      }
    },
    [replaceRow],
  );

  const onEventSaved = React.useCallback(
    (before: ModerationEvent, after: ModerationEvent, message: string) => {
      replaceRow(after);
      if (appealPending(before) && !appealPending(after)) setPendingAppeals((count) => Math.max(0, count - 1));
      setNotice(message);
      setDialog(null);
    },
    [replaceRow],
  );

  const expand = (key: string | null) => {
    evidenceSeq.current += 1;
    const seq = evidenceSeq.current;
    const id = key === null ? null : Number(key);
    setExpandedId(id);
    setEvidence(null);
    if (id === null) return;
    const event = items.find((item) => item.id === id);
    if (!event) return;
    if (!event.hasEvidence) {
      setEvidence({ id, kind: "missing" });
      return;
    }
    setEvidence({ id, kind: "loading" });
    getModerationEvidence(id).then(
      (response) => {
        if (seq === evidenceSeq.current) setEvidence({ id, kind: "ready", evidence: response.evidence });
      },
      (cause: unknown) => {
        if (seq !== evidenceSeq.current) return;
        setEvidence(
          moderationErrorCode(cause) === "request_moderation_evidence_expired" ? { id, kind: "missing" } : { id, kind: "error", cause },
        );
      },
    );
  };

  const statusTabs: StatusTab[] = ["all", ...EVENT_STATUS_FILTERS];

  const categoryOptions = [
    { value: "", label: t("operations.requestModeration.events.category.all") },
    ...categories.map((item) => ({ value: item.key, label: item.name })),
  ];

  const ruleOptions = [
    { value: "", label: t("operations.requestModeration.events.rule.all") },
    ...rules.map((rule) => ({
      value: String(rule.id),
      label: rule.name,
      description: `#${rule.id} · ${categoryName(rule.category)} · ${ruleStatusLabel(t, rule.status)}`,
    })),
  ];
  // A rule picked from a row may not be in the loaded list (deleted rule).
  if (ruleId && !ruleOptions.some((option) => option.value === ruleId)) {
    ruleOptions.push({ value: ruleId, label: `#${ruleId}`, description: "" });
  }

  const columns: RecordTableColumn<ModerationEvent>[] = [
    {
      id: "time",
      header: t("operations.requestModeration.events.col.time"),
      className: "w-[45%] sm:w-36 lg:w-40",
      cell: (event) => (
        <div className="grid min-w-0 gap-0.5">
          <span className="truncate tabular-nums text-slate-900">{formatMs(event.createdMs, locale)}</span>
          <span className="truncate text-xs text-slate-500 md:hidden">
            <span className="sm:hidden">{actionLabel(t, event)} · </span>
            {categoryName(event.category)}
          </span>
        </div>
      ),
    },
    {
      id: "decision",
      header: t("operations.requestModeration.events.col.decision"),
      minWidth: "sm",
      className: "w-28",
      cell: (event) => (
        <div className="grid min-w-0 gap-0.5">
          <span className={cn("truncate text-xs font-medium", isBlocked(event) ? "text-rose-700" : "text-slate-600")}>{actionLabel(t, event)}</span>
          <span className="truncate text-xs text-slate-500">{sourceLabel(t, event.source)}</span>
        </div>
      ),
    },
    {
      id: "category",
      header: t("operations.requestModeration.events.col.category"),
      minWidth: "md",
      className: "w-28",
      cell: (event) => <span className="block truncate text-slate-700">{categoryName(event.category)}</span>,
    },
    {
      id: "who",
      header: t("operations.requestModeration.events.col.who"),
      minWidth: "md",
      cell: (event) => (
        <div className="grid min-w-0 gap-0.5">
          <span className={cn("truncate", event.userEmail || event.userId ? "text-slate-800" : "text-slate-400")} title={accountLabel(t, event)}>
            {accountLabel(t, event)}
          </span>
          {event.shareName || event.shareId ? (
            <span className="truncate text-xs text-slate-500" title={event.shareName ?? event.shareId ?? undefined}>
              {event.shareName ?? event.shareId}
            </span>
          ) : null}
        </div>
      ),
    },
    {
      id: "request",
      header: t("operations.requestModeration.events.col.request"),
      minWidth: "lg",
      className: "w-40",
      cell: (event) => (
        <div className="grid min-w-0 gap-0.5">
          <span className="truncate text-xs text-slate-700">{event.ingress}</span>
          {event.model ? (
            <span className="truncate text-xs text-slate-500" title={event.model}>
              {event.model}
            </span>
          ) : null}
        </div>
      ),
    },
    {
      id: "status",
      header: t("operations.requestModeration.events.col.status"),
      className: "sm:w-40",
      cell: (event) => <StatusBadges event={event} />,
    },
  ];

  const renderDetail = (event: ModerationEvent) => {
    const state = evidence && evidence.id === event.id ? evidence : null;
    const detailItems: { label: React.ReactNode; value: React.ReactNode }[] = [
      {
        label: t("operations.requestModeration.events.detail.requestId"),
        value: <span className="break-all font-mono text-xs text-slate-800">{event.requestId}</span>,
      },
      {
        label: t("operations.requestModeration.events.col.decision"),
        value: `${actionLabel(t, event)} · ${sourceLabel(t, event.source)}`,
      },
      { label: t("operations.requestModeration.events.detail.mode"), value: modeLabel(t, event.mode) },
      { label: t("operations.requestModeration.events.col.category"), value: categoryName(event.category) },
      {
        label: t("operations.requestModeration.events.detail.account"),
        value: (
          <span className="grid justify-items-start gap-0.5">
            <span className="break-all">{accountLabel(t, event)}</span>
            {event.userEmail || event.userId ? (
              <button
                type="button"
                className={TEXT_LINK_CLASS}
                onClick={() => {
                  const value = event.userEmail || event.userId || "";
                  setSearch(value);
                  setUser(value);
                }}
              >
                {t("operations.requestModeration.events.filterAccount")}
              </button>
            ) : null}
          </span>
        ),
      },
      {
        label: t("operations.requestModeration.events.detail.share"),
        value: (
          <span className="grid justify-items-start gap-0.5">
            <span className="break-words">{event.shareName || event.shareId || "-"}</span>
            {event.shareId && share?.id !== event.shareId ? (
              <button
                type="button"
                className={TEXT_LINK_CLASS}
                onClick={() => setShare({ id: event.shareId!, name: event.shareName || event.shareId! })}
              >
                {t("operations.requestModeration.events.filterShare")}
              </button>
            ) : null}
          </span>
        ),
      },
      ...(event.gatewayId
        ? [{ label: t("operations.requestModeration.events.detail.gateway"), value: <span className="break-all">{event.gatewayId}</span> }]
        : []),
      {
        label: t("operations.requestModeration.events.detail.request"),
        value: (
          <span className="break-all">
            {event.ingress} · {event.method} {event.path}
          </span>
        ),
      },
      ...(event.model ? [{ label: t("operations.requestModeration.events.detail.model"), value: <span className="break-all">{event.model}</span> }] : []),
      { label: t("operations.requestModeration.events.detail.ruleset"), value: <span className="tabular-nums">{event.rulesetVersion}</span> },
      ...(event.coverage ? [{ label: t("operations.requestModeration.events.detail.coverage"), value: coverageText(t, event.coverage) }] : []),
      ...(event.guard ? [{ label: t("operations.requestModeration.events.detail.guard"), value: guardText(t, event.guard) }] : []),
      {
        label: t("operations.requestModeration.events.detail.counting"),
        value: event.counted ? t("moderation.counted") : t("moderation.notCounted"),
      },
    ];
    if (event.revokedMs !== null) {
      detailItems.push({
        label: t("operations.requestModeration.events.detail.revoked"),
        value: (
          <span className="grid gap-0.5">
            <span className="text-slate-600">
              {t("operations.requestModeration.events.byLine", { time: formatMs(event.revokedMs, locale), actor: event.revokedBy ?? "-" })}
            </span>
            {event.revokeReason ? <span className="whitespace-pre-wrap break-words">{event.revokeReason}</span> : null}
          </span>
        ),
      });
    }
    if (event.appealMs !== null) {
      detailItems.push({
        label: t("operations.requestModeration.events.detail.appeal"),
        value: (
          <span className="grid gap-0.5">
            <span className="text-slate-600">{formatMs(event.appealMs, locale)}</span>
            <span className="whitespace-pre-wrap break-words">{event.appealNote || t("operations.requestModeration.events.appeal.noNote")}</span>
          </span>
        ),
      });
    }
    if (event.appealResolution) {
      detailItems.push({
        label: t("operations.requestModeration.events.detail.appealResult"),
        value: (
          <span className="grid gap-0.5">
            <span>{event.appealResolution === "upheld" ? t("moderation.appealUpheld") : t("moderation.appealRevoked")}</span>
            <span className="text-slate-600">
              {t("operations.requestModeration.events.byLine", {
                time: formatMs(event.appealResolvedMs, locale),
                actor: event.appealResolvedBy ?? "-",
              })}
            </span>
          </span>
        ),
      });
    }

    const hitsId = `${baseId}-hits-${event.id}`;
    const evidenceId = `${baseId}-evidence-${event.id}`;

    return (
      <div className="grid min-w-0 gap-5">
        <RecordDetailList items={detailItems} />

        {event.hits.length ? (
          <section className="grid min-w-0 gap-2" aria-labelledby={hitsId}>
            <SectionHeading id={hitsId} count={event.hits.length}>
              {t("operations.requestModeration.events.hits.heading")}
            </SectionHeading>
            <ul className="grid min-w-0 gap-1.5">
              {event.hits.map((hit) => (
                <li
                  key={hit.ruleId}
                  className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-md border border-slate-300 bg-white px-3 py-2"
                >
                  <span className="grid min-w-0 gap-0.5">
                    <span className="break-words text-sm font-medium text-slate-900">
                      {hit.ruleName || t("operations.requestModeration.events.hits.deleted", { id: hit.ruleId })}
                      <span className="ml-1.5 text-xs font-normal tabular-nums text-slate-400">#{hit.ruleId}</span>
                    </span>
                    <span className="text-xs text-slate-500">
                      {t("operations.requestModeration.events.hits.meta", {
                        tier: tierLabel(t, hit.tier),
                        status: ruleStatusLabel(t, hit.ruleStatus),
                        revision: hit.ruleRevision,
                      })}
                    </span>
                  </span>
                  {ruleId !== String(hit.ruleId) ? (
                    <button type="button" className={TEXT_LINK_CLASS} onClick={() => setRuleId(String(hit.ruleId))}>
                      {t("operations.requestModeration.events.filterRule")}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section className="grid min-w-0 gap-2" aria-labelledby={evidenceId} aria-busy={state?.kind === "loading" || undefined}>
          <span className="inline-flex items-center gap-1">
            <SectionHeading id={evidenceId}>{t("operations.requestModeration.events.evidence.heading")}</SectionHeading>
            <InfoHint>
              {t("operations.requestModeration.events.evidence.audited")} {t("operations.requestModeration.events.evidence.redacted")}
            </InfoHint>
          </span>
          {!state || state.kind === "loading" ? (
            <p className="inline-flex items-center gap-2 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />
              {t("operations.requestModeration.events.evidence.loading")}
            </p>
          ) : state.kind === "missing" ? (
            <p className="text-sm text-slate-500">{t("moderation.evidenceExpired")}</p>
          ) : state.kind === "error" ? (
            <Feedback error={moderationErrorText(t, state.cause, "events")} />
          ) : state.evidence.snippets.length === 0 ? (
            <p className="text-sm text-slate-500">{t("operations.requestModeration.events.evidence.empty")}</p>
          ) : (
            <>
              <ul className="grid min-w-0 gap-2">
                {state.evidence.snippets.map((snippet, index) => (
                  <li key={index} className="grid min-w-0 gap-1 rounded-md border border-slate-300 bg-white p-3">
                    <span className="text-xs font-medium text-slate-600">
                      {ruleName(event, snippet.ruleId)}
                      {snippet.ruleId !== GUARD_RULE_ID ? (
                        <span className="ml-1.5 font-normal tabular-nums text-slate-400">#{snippet.ruleId}</span>
                      ) : null}
                    </span>
                    {/* Plain text only: React escapes it, and nothing here is ever parsed as markup. */}
                    <p className="whitespace-pre-wrap break-words text-sm leading-6 text-slate-800 [overflow-wrap:anywhere]">{snippet.text}</p>
                  </li>
                ))}
              </ul>
              {state.evidence.truncated ? (
                <p className="text-xs text-slate-500">{t("operations.requestModeration.events.evidence.truncated")}</p>
              ) : null}
            </>
          )}
        </section>

        <div className="flex min-w-0 flex-wrap items-center gap-2 border-t border-slate-200 pt-3">
          {canRevoke(event) ? (
            <Button
              size="sm"
              variant="outline"
              className="h-9 focus-visible:outline-offset-[-2px]"
              onPress={() => setDialog({ kind: "revoke", event })}
            >
              <Undo2 className="h-4 w-4" aria-hidden />
              {t("operations.requestModeration.events.action.revoke")}
            </Button>
          ) : null}
          {appealPending(event) ? (
            <Button
              size="sm"
              variant={canRevoke(event) ? "outline" : "primary"}
              className="h-9 focus-visible:outline-offset-[-2px]"
              onPress={() => setDialog({ kind: "appeal", event })}
            >
              <Gavel className="h-4 w-4" aria-hidden />
              {t("operations.requestModeration.events.action.resolveAppeal")}
            </Button>
          ) : null}
          {state?.kind === "ready" && state.evidence.snippets.length ? (
            <Button
              size="sm"
              variant="ghost"
              className="h-9 focus-visible:outline-offset-[-2px]"
              onPress={() => setDialog({ kind: "sample", event, text: evidenceText(state.evidence) })}
            >
              <FlaskConical className="h-4 w-4" aria-hidden />
              {t("operations.requestModeration.events.action.addSample")}
            </Button>
          ) : null}
        </div>
      </div>
    );
  };

  const countLabel = items.length
    ? nextCursor
      ? t("operations.requestModeration.events.countMore", { count: items.length })
      : String(items.length)
    : "";

  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h3 className={cn(SECTION_HEADING_CLASS, "text-slate-500")}>
          {t("operations.requestModeration.events.heading")}
          {countLabel ? <span className="ml-1.5 tabular-nums text-slate-400">{countLabel}</span> : null}
        </h3>
        <div
          role="group"
          aria-label={t("operations.requestModeration.events.statusFilter")}
          className="-m-1 flex min-w-0 flex-1 basis-full items-center gap-1 overflow-x-auto p-1 sm:basis-auto"
        >
          {statusTabs.map((value) => (
            <button key={value} type="button" aria-pressed={status === value} className={choiceTabClass(status === value)} onClick={() => setStatus(value)}>
              {statusTabLabel(t, value)}
              {value === "appeal_pending" && pendingAppeals > 0 ? (
                <span className={cn("tabular-nums", status === value ? "text-sky-600" : "text-amber-700")}>{pendingAppeals}</span>
              ) : null}
            </button>
          ))}
        </div>
        <CompactSelect
          value={category}
          ariaLabel={t("operations.requestModeration.events.categoryFilter")}
          className="w-36 shrink-0 grow sm:grow-0"
          triggerClassName="h-9 w-full"
          options={categoryOptions}
          onChange={setCategory}
        />
        <CompactSelect
          value={ruleId}
          ariaLabel={t("operations.requestModeration.events.ruleFilter")}
          className="w-44 shrink-0 grow sm:grow-0"
          triggerClassName="h-9 w-full"
          options={ruleOptions}
          onChange={setRuleId}
        />
        <label className="flex h-9 w-48 shrink-0 grow items-center gap-1.5 rounded-md border border-input bg-white px-2.5 text-sm shadow-sm hover:border-slate-400 focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring sm:grow-0">
          <Search className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden />
          <input
            type="search"
            aria-label={t("operations.requestModeration.events.search")}
            placeholder={t("operations.requestModeration.events.search")}
            value={search}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") setUser(search.trim());
            }}
            className="min-w-0 flex-1 bg-transparent text-xs outline-none [&::-webkit-search-cancel-button]:hidden"
          />
          {search ? (
            <button
              type="button"
              aria-label={t("operations.requestModeration.events.clearSearch")}
              className={cn("rounded", INSET_FOCUS)}
              onClick={() => {
                setSearch("");
                setUser("");
              }}
            >
              <X className="h-3.5 w-3.5 text-slate-500" aria-hidden />
            </button>
          ) : null}
        </label>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            isIconOnly
            className="h-9 w-9"
            aria-label={t("common.reload")}
            isDisabled={loading}
            onPress={() => void load()}
          >
            <RefreshCw className={cn("h-4 w-4", loading && "animate-spin motion-reduce:animate-none")} aria-hidden />
          </Button>
          <Button size="sm" variant="outline" className="h-9" onPress={() => setDialog({ kind: "bulk" })}>
            <Undo2 className="h-4 w-4" aria-hidden />
            {t("operations.requestModeration.events.bulkRevoke")}
          </Button>
        </div>
      </div>

      {share ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <button
            type="button"
            className={cn(choiceTabClass(true), "max-w-full")}
            aria-label={`${t("operations.requestModeration.events.clearShareFilter")}: ${share.name}`}
            onClick={() => setShare(null)}
          >
            <span className="truncate">{t("operations.requestModeration.events.shareFilter", { name: share.name })}</span>
            <X className="h-3.5 w-3.5 shrink-0" aria-hidden />
          </button>
        </div>
      ) : null}

      {pendingAppeals > 0 && status !== "appeal_pending" ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <SectionHeading tone="attention" count={pendingAppeals}>
            {t("operations.requestModeration.events.pendingAppeals")}
          </SectionHeading>
          <Button size="sm" variant="ghost" className="h-9 text-amber-800 hover:text-amber-900" onPress={() => setStatus("appeal_pending")}>
            {t("operations.requestModeration.events.showPending")}
          </Button>
        </div>
      ) : null}

      <Feedback error={listError ? moderationErrorText(t, listError, "events") : undefined} notice={notice} />

      {loading && !items.length ? (
        <p className="inline-flex items-center gap-2 rounded-md border border-dashed border-slate-200 px-4 py-10 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />
          {t("common.loading")}
        </p>
      ) : (
        <div className={cn("grid min-w-0 gap-3", loading && "opacity-60")} aria-busy={loading || undefined}>
          <ExpandableRecordTable
            rows={items}
            rowKey={(event) => String(event.id)}
            rowLabel={(event) => t("operations.requestModeration.events.rowLabel", { id: event.id })}
            columns={columns}
            renderDetail={renderDetail}
            rowTone={(event) => (appealPending(event) ? "attention" : undefined)}
            ariaLabel={t("operations.requestModeration.events.tableLabel")}
            expandedRow={{ key: expandedId === null ? null : String(expandedId), onChange: expand }}
            empty={
              listError ? null : (
                <div className="rounded-md border border-dashed border-slate-200 px-4 py-10 text-center text-sm text-slate-500">
                  {t("operations.requestModeration.events.empty")}
                  <p className="mt-1 text-xs text-slate-400">{t("operations.requestModeration.events.emptyHint")}</p>
                </div>
              )
            }
          />
          {nextCursor ? (
            <div className="flex justify-center">
              <Button size="sm" variant="outline" className="h-9" isDisabled={loadingMore || loading} onPress={() => void load(nextCursor)}>
                {loadingMore ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : null}
                {t("operations.requestModeration.events.loadMore")}
              </Button>
            </div>
          ) : null}
        </div>
      )}

      {dialog?.kind === "revoke" ? (
        <RevokeDialog
          event={dialog.event}
          categoryName={categoryName(dialog.event.category)}
          onClose={() => setDialog(null)}
          onSaved={(after) => onEventSaved(dialog.event, after, t("operations.requestModeration.events.revoke.done"))}
          onRefresh={refreshRow}
        />
      ) : null}
      {dialog?.kind === "appeal" ? (
        <AppealDialog
          event={dialog.event}
          categoryName={categoryName(dialog.event.category)}
          onClose={() => setDialog(null)}
          onSaved={(after) => onEventSaved(dialog.event, after, t("operations.requestModeration.events.appeal.done"))}
          onRefresh={refreshRow}
        />
      ) : null}
      {dialog?.kind === "sample" ? (
        <SampleDialog
          event={dialog.event}
          initialText={dialog.text}
          categories={categories}
          onClose={() => setDialog(null)}
          onSaved={(id) => {
            setNotice(t("operations.requestModeration.events.sample.done", { id }));
            setDialog(null);
          }}
        />
      ) : null}
      {dialog?.kind === "bulk" ? (
        <BulkRevokeDialog
          rules={rules}
          initialRuleId={ruleId}
          categoryName={categoryName}
          onClose={() => setDialog(null)}
          onDone={(count) => {
            setDialog(null);
            setNotice(t("operations.requestModeration.events.bulk.done", { count }));
            void load();
          }}
        />
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------- dialogs

function EventSummary({ event, categoryName }: { event: ModerationEvent; categoryName: string }) {
  const { t, locale } = useLocaleText();
  return (
    <div className="grid min-w-0 gap-1 rounded-md border border-slate-300 bg-slate-50 px-3 py-2.5 text-sm">
      <span className="break-words text-slate-800">
        {t("operations.requestModeration.events.summary", {
          time: formatMs(event.createdMs, locale),
          category: categoryName,
          account: accountLabel(t, event),
        })}
      </span>
      <span className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
        <span className="break-all font-mono">{event.requestId}</span>
        <StatusBadges event={event} />
      </span>
    </div>
  );
}

/** Errors after which the row is reloaded: someone else acted on it first. */
const STALE_EVENT_CODES = new Set([
  "request_moderation_conflict",
  "request_moderation_already_revoked",
  "request_moderation_not_blocked",
  "request_moderation_no_appeal",
]);

function RevokeDialog({
  event,
  categoryName,
  onClose,
  onSaved,
  onRefresh,
}: {
  event: ModerationEvent;
  categoryName: string;
  onClose: () => void;
  onSaved: (after: ModerationEvent) => void;
  onRefresh: (id: number) => Promise<void>;
}) {
  const { t } = useLocaleText();
  const id = React.useId();
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);
  const [tried, setTried] = React.useState(false);
  const length = charCount(reason.trim());
  const reasonInvalid = length === 0 || length > MODERATION_LIMITS.reason;
  const allowed = canRevoke(event);

  const submit = async () => {
    setTried(true);
    if (!allowed || reasonInvalid) return;
    setBusy(true);
    setError(null);
    try {
      onSaved(await revokeModerationEvent(event.id, event.version, reason.trim()));
    } catch (cause) {
      setError(cause);
      const code = moderationErrorCode(cause);
      if (code && STALE_EVENT_CODES.has(code)) await onRefresh(event.id);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModerationDialog
      open
      busy={busy}
      title={t("operations.requestModeration.events.revoke.title")}
      onClose={onClose}
      onSubmit={() => void submit()}
      footer={
        <DialogFooterButtons
          busy={busy}
          cancelLabel={t("common.cancel")}
          submitLabel={t("operations.requestModeration.events.revoke.submit")}
          submitIcon={<Undo2 className="h-4 w-4" aria-hidden />}
          submitDisabled={!allowed}
          onCancel={onClose}
        />
      }
    >
      <EventSummary event={event} categoryName={categoryName} />
      <p className="text-sm leading-6 text-slate-600">{t("operations.requestModeration.events.revoke.body")}</p>
      <DialogField
        id={`${id}-reason`}
        label={t("operations.requestModeration.events.reason")}
        hint={t("operations.requestModeration.events.reasonHint", { max: MODERATION_LIMITS.reason })}
        error={tried && reasonInvalid ? t("operations.requestModeration.events.error.request_moderation_reason_invalid") : undefined}
        counter={{ value: length, max: MODERATION_LIMITS.reason }}
      >
        <textarea
          id={`${id}-reason`}
          className={cn(MODERATION_FIELD_CLASS, "h-auto min-h-24 py-2")}
          rows={3}
          required
          autoFocus
          value={reason}
          disabled={busy || !allowed}
          aria-invalid={tried && reasonInvalid ? true : undefined}
          aria-describedby={`${id}-reason-hint`}
          onChange={(change) => setReason(change.target.value)}
        />
      </DialogField>
      {!allowed ? <p className="text-sm text-amber-800">{t("operations.requestModeration.events.revoke.notAllowed")}</p> : null}
      <Feedback error={error ? moderationErrorText(t, error, "events") : undefined} />
    </ModerationDialog>
  );
}

function AppealDialog({
  event,
  categoryName,
  onClose,
  onSaved,
  onRefresh,
}: {
  event: ModerationEvent;
  categoryName: string;
  onClose: () => void;
  onSaved: (after: ModerationEvent) => void;
  onRefresh: (id: number) => Promise<void>;
}) {
  const { t, locale } = useLocaleText();
  const id = React.useId();
  const [resolution, setResolution] = React.useState<"upheld" | "revoked">("upheld");
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);
  const [tried, setTried] = React.useState(false);
  const length = charCount(reason.trim());
  const reasonRequired = resolution === "revoked";
  const reasonInvalid = (reasonRequired && length === 0) || length > MODERATION_LIMITS.reason;
  const pending = appealPending(event);

  const submit = async () => {
    setTried(true);
    if (!pending || reasonInvalid) return;
    setBusy(true);
    setError(null);
    try {
      onSaved(await resolveModerationAppeal(event.id, event.version, resolution, reason.trim()));
    } catch (cause) {
      setError(cause);
      const code = moderationErrorCode(cause);
      if (code && STALE_EVENT_CODES.has(code)) await onRefresh(event.id);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModerationDialog
      open
      busy={busy}
      title={t("operations.requestModeration.events.appeal.title")}
      onClose={onClose}
      onSubmit={() => void submit()}
      footer={
        <DialogFooterButtons
          busy={busy}
          cancelLabel={t("common.cancel")}
          submitLabel={t("operations.requestModeration.events.appeal.submit")}
          submitIcon={<Gavel className="h-4 w-4" aria-hidden />}
          submitDisabled={!pending}
          onCancel={onClose}
        />
      }
    >
      <EventSummary event={event} categoryName={categoryName} />
      <div className="grid min-w-0 gap-1">
        <span className="text-xs font-medium text-slate-700">
          {t("operations.requestModeration.events.appeal.note")}
          {event.appealMs ? <span className="ml-1.5 font-normal text-slate-400">{formatMs(event.appealMs, locale)}</span> : null}
        </span>
        <p className="whitespace-pre-wrap break-words rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 [overflow-wrap:anywhere]">
          {event.appealNote || t("operations.requestModeration.events.appeal.noNote")}
        </p>
      </div>
      <div className="grid gap-1.5">
        <span id={`${id}-decision`} className="text-xs font-medium text-slate-700">
          {t("operations.requestModeration.events.appeal.decision")}
        </span>
        <RadioTabs<"upheld" | "revoked">
          ariaLabelledby={`${id}-decision`}
          value={resolution}
          selectOnFocus
          disabled={busy || !pending}
          onSelect={setResolution}
          options={[
            { value: "upheld", label: t("operations.requestModeration.events.appeal.upheld") },
            { value: "revoked", label: t("operations.requestModeration.events.appeal.revoked") },
          ]}
        />
      </div>
      <DialogField
        id={`${id}-reason`}
        label={t("operations.requestModeration.events.reason")}
        hint={t(
          reasonRequired ? "operations.requestModeration.events.reasonHint" : "operations.requestModeration.events.reasonOptionalHint",
          { max: MODERATION_LIMITS.reason },
        )}
        error={tried && reasonInvalid ? t("operations.requestModeration.events.error.request_moderation_reason_invalid") : undefined}
        counter={{ value: length, max: MODERATION_LIMITS.reason }}
      >
        <textarea
          id={`${id}-reason`}
          className={cn(MODERATION_FIELD_CLASS, "h-auto min-h-24 py-2")}
          rows={3}
          required={reasonRequired}
          value={reason}
          disabled={busy || !pending}
          aria-invalid={tried && reasonInvalid ? true : undefined}
          aria-describedby={`${id}-reason-hint`}
          onChange={(change) => setReason(change.target.value)}
        />
      </DialogField>
      {!pending ? <p className="text-sm text-amber-800">{t("operations.requestModeration.events.appeal.closed")}</p> : null}
      <Feedback error={error ? moderationErrorText(t, error, "events") : undefined} />
    </ModerationDialog>
  );
}

function SampleDialog({
  event,
  initialText,
  categories,
  onClose,
  onSaved,
}: {
  event: ModerationEvent;
  initialText: string;
  categories: ModerationCategory[];
  onClose: () => void;
  onSaved: (id: number) => void;
}) {
  const { t } = useLocaleText();
  const id = React.useId();
  const [category, setCategory] = React.useState(event.category);
  // A revoked block was a false positive; anything else is kept as a block.
  const [expect, setExpect] = React.useState<SampleExpect>(event.revokedMs !== null ? "allow" : "block");
  const [text, setText] = React.useState(initialText.slice(0, MODERATION_LIMITS.sampleText * 2));
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);
  const [tried, setTried] = React.useState(false);
  const textLength = charCount(text.trim());
  const noteLength = charCount(note.trim());
  const textInvalid = textLength === 0 || textLength > MODERATION_LIMITS.sampleText;
  const noteInvalid = noteLength > MODERATION_LIMITS.note;

  const options = categories.length
    ? categories.map((item) => ({ value: item.key, label: item.name }))
    : [{ value: event.category, label: event.category }];
  if (!options.some((option) => option.value === category)) options.push({ value: category, label: category });

  const submit = async () => {
    setTried(true);
    if (textInvalid || noteInvalid) return;
    setBusy(true);
    setError(null);
    try {
      const created = await createModerationSample({
        category,
        expect,
        text: text.trim(),
        eventId: event.id,
        note: note.trim() || undefined,
      });
      onSaved(created.id);
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModerationDialog
      open
      busy={busy}
      title={t("operations.requestModeration.events.sample.title")}
      className="w-[min(640px,calc(100vw-2rem))]"
      onClose={onClose}
      onSubmit={() => void submit()}
      footer={
        <DialogFooterButtons
          busy={busy}
          cancelLabel={t("common.cancel")}
          submitLabel={t("operations.requestModeration.events.sample.submit")}
          submitIcon={<FlaskConical className="h-4 w-4" aria-hidden />}
          onCancel={onClose}
        />
      }
    >
      <p className="text-sm leading-6 text-slate-600">{t("operations.requestModeration.events.sample.body")}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid min-w-0 content-start gap-1">
          <span className="text-xs font-medium text-slate-700">{t("operations.requestModeration.events.sample.category")}</span>
          <CompactSelect
            value={category}
            ariaLabel={t("operations.requestModeration.events.sample.category")}
            disabled={busy}
            className="w-full"
            triggerClassName="h-9 w-full"
            options={options}
            onChange={setCategory}
          />
        </div>
        <div className="grid min-w-0 content-start gap-1">
          <span id={`${id}-expect`} className="text-xs font-medium text-slate-700">
            {t("operations.requestModeration.events.sample.expect")}
          </span>
          <RadioTabs<SampleExpect>
            ariaLabelledby={`${id}-expect`}
            value={expect}
            selectOnFocus
            disabled={busy}
            onSelect={setExpect}
            options={SAMPLE_EXPECTS.map((value) => ({ value, label: t(`moderation.expect.${value}`) }))}
          />
        </div>
      </div>
      <DialogField
        id={`${id}-text`}
        label={t("operations.requestModeration.events.sample.text")}
        hint={t("operations.requestModeration.events.sample.textHint", { max: MODERATION_LIMITS.sampleText })}
        error={tried && textInvalid ? t("operations.requestModeration.events.sample.textHint", { max: MODERATION_LIMITS.sampleText }) : undefined}
        counter={{ value: textLength, max: MODERATION_LIMITS.sampleText }}
      >
        <textarea
          id={`${id}-text`}
          className={cn(MODERATION_FIELD_CLASS, "h-auto min-h-40 py-2 leading-6")}
          rows={8}
          required
          value={text}
          disabled={busy}
          aria-invalid={tried && textInvalid ? true : undefined}
          aria-describedby={`${id}-text-hint`}
          onChange={(change) => setText(change.target.value)}
        />
      </DialogField>
      <DialogField
        id={`${id}-note`}
        label={t("operations.requestModeration.events.sample.note")}
        hint={t("operations.requestModeration.events.sample.noteHint", { max: MODERATION_LIMITS.note })}
        error={tried && noteInvalid ? t("operations.requestModeration.events.sample.noteHint", { max: MODERATION_LIMITS.note }) : undefined}
        counter={{ value: noteLength, max: MODERATION_LIMITS.note }}
      >
        <input
          id={`${id}-note`}
          className={MODERATION_FIELD_CLASS}
          value={note}
          disabled={busy}
          autoComplete="off"
          aria-invalid={tried && noteInvalid ? true : undefined}
          aria-describedby={`${id}-note-hint`}
          onChange={(change) => setNote(change.target.value)}
        />
      </DialogField>
      <Feedback error={error ? moderationErrorText(t, error, "events") : undefined} />
    </ModerationDialog>
  );
}

function BulkRevokeDialog({
  rules,
  initialRuleId,
  categoryName,
  onClose,
  onDone,
}: {
  rules: ModerationRule[];
  initialRuleId: string;
  categoryName: (key: string) => string;
  onClose: () => void;
  onDone: (count: number) => void;
}) {
  const { t } = useLocaleText();
  const id = React.useId();
  const [ruleId, setRuleId] = React.useState(initialRuleId);
  const [from, setFrom] = React.useState(() => toLocalInput(Date.now() - APPEAL_WINDOW_DAYS * DAY_MS));
  // `to` is exclusive: round up to the next minute so a block from just now is included.
  const [to, setTo] = React.useState(() => toLocalInput(Date.now() + 60_000));
  const [reason, setReason] = React.useState("");
  const [preview, setPreview] = React.useState<{ total: number; counted: number } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);
  const [tried, setTried] = React.useState(false);

  const fromMs = fromLocalInput(from);
  const toMs = fromLocalInput(to);
  const length = charCount(reason.trim());
  const ruleInvalid = !ruleId;
  const rangeInvalid = fromMs === null || toMs === null || fromMs >= toMs;
  const reasonInvalid = length === 0 || length > MODERATION_LIMITS.reason;

  const edit = <T,>(setter: (value: T) => void) => (value: T) => {
    setter(value);
    setPreview(null);
    setError(null);
  };

  const options = [
    { value: "", label: t("operations.requestModeration.events.bulk.pickRule") },
    ...rules.map((rule) => ({
      value: String(rule.id),
      label: rule.name,
      description: `#${rule.id} · ${categoryName(rule.category)} · ${ruleStatusLabel(t, rule.status)}`,
    })),
  ];
  if (ruleId && !options.some((option) => option.value === ruleId)) options.push({ value: ruleId, label: `#${ruleId}`, description: "" });

  const submit = async () => {
    setTried(true);
    if (ruleInvalid || rangeInvalid || reasonInvalid || fromMs === null || toMs === null) return;
    if (preview && preview.total === 0) return;
    setBusy(true);
    setError(null);
    const input = { ruleId: Number(ruleId), fromMs, toMs, reason: reason.trim() };
    try {
      if (!preview) {
        const result = await revokeModerationEventsByRule({ ...input, confirm: false });
        if (result.preview) setPreview({ total: result.total, counted: result.counted });
      } else {
        const result = await revokeModerationEventsByRule({ ...input, confirm: true });
        onDone(result.preview ? 0 : result.revoked);
      }
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModerationDialog
      open
      busy={busy}
      title={t("operations.requestModeration.events.bulk.title")}
      onClose={onClose}
      onSubmit={() => void submit()}
      footer={
        <DialogFooterButtons
          busy={busy}
          cancelLabel={t("common.cancel")}
          tone="primary"
          submitDisabled={preview?.total === 0}
          submitLabel={
            preview
              ? t("operations.requestModeration.events.bulk.confirm", { count: preview.total })
              : t("operations.requestModeration.events.bulk.preview")
          }
          submitIcon={preview ? <Undo2 className="h-4 w-4" aria-hidden /> : undefined}
          onCancel={onClose}
        />
      }
    >
      <p className="text-sm leading-6 text-slate-600">{t("operations.requestModeration.events.bulk.body")}</p>
      <div className="grid min-w-0 content-start gap-1">
        <span className="text-xs font-medium text-slate-700">{t("operations.requestModeration.events.bulk.rule")}</span>
        {rules.length || ruleId ? (
          <CompactSelect
            value={ruleId}
            ariaLabel={t("operations.requestModeration.events.bulk.rule")}
            disabled={busy}
            className="w-full"
            triggerClassName={cn("h-9 w-full", tried && ruleInvalid && "border-rose-400")}
            options={options}
            onChange={edit(setRuleId)}
          />
        ) : (
          <p className="text-sm text-slate-500">{t("operations.requestModeration.events.bulk.noRules")}</p>
        )}
        {tried && ruleInvalid ? <span className="text-xs text-rose-700">{t("operations.requestModeration.events.bulk.pickRule")}</span> : null}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <DialogField
          id={`${id}-from`}
          label={t("operations.requestModeration.events.bulk.from")}
          error={tried && rangeInvalid ? t("operations.requestModeration.events.error.request_moderation_range_invalid") : undefined}
        >
          <input
            id={`${id}-from`}
            type="datetime-local"
            className={MODERATION_FIELD_CLASS}
            value={from}
            disabled={busy}
            aria-invalid={tried && rangeInvalid ? true : undefined}
            aria-describedby={`${id}-from-hint`}
            onChange={(change) => edit(setFrom)(change.target.value)}
          />
        </DialogField>
        <DialogField id={`${id}-to`} label={t("operations.requestModeration.events.bulk.to")}>
          <input
            id={`${id}-to`}
            type="datetime-local"
            className={MODERATION_FIELD_CLASS}
            value={to}
            disabled={busy}
            aria-invalid={tried && rangeInvalid ? true : undefined}
            onChange={(change) => edit(setTo)(change.target.value)}
          />
        </DialogField>
      </div>
      <DialogField
        id={`${id}-reason`}
        label={t("operations.requestModeration.events.reason")}
        hint={t("operations.requestModeration.events.reasonHint", { max: MODERATION_LIMITS.reason })}
        error={tried && reasonInvalid ? t("operations.requestModeration.events.error.request_moderation_reason_invalid") : undefined}
        counter={{ value: length, max: MODERATION_LIMITS.reason }}
      >
        <textarea
          id={`${id}-reason`}
          className={cn(MODERATION_FIELD_CLASS, "h-auto min-h-20 py-2")}
          rows={3}
          required
          value={reason}
          disabled={busy}
          aria-invalid={tried && reasonInvalid ? true : undefined}
          aria-describedby={`${id}-reason-hint`}
          onChange={(change) => edit(setReason)(change.target.value)}
        />
      </DialogField>
      {preview ? (
        <p
          role="status"
          className={cn(
            "rounded-md border px-3 py-2 text-sm",
            preview.total ? "border-amber-300 bg-amber-50 text-amber-900" : "border-slate-300 bg-slate-50 text-slate-700",
          )}
        >
          {preview.total
            ? t("operations.requestModeration.events.bulk.previewResult", { total: preview.total, counted: preview.counted })
            : t("operations.requestModeration.events.bulk.previewEmpty")}
        </p>
      ) : null}
      <Feedback error={error ? moderationErrorText(t, error, "events") : undefined} />
    </ModerationDialog>
  );
}
