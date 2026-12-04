"use client";

import * as React from "react";
import { Button, Modal, TextArea } from "@heroui/react";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/components/auth/auth-provider";
import { InfoHint } from "@/components/common/info-hint";
import { ExpandableRecordTable, RecordDetailList, type RecordTableColumn } from "@/components/common/expandable-record-table";
import { AccountSectionError } from "@/components/dashboard/account-section";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { ApiError } from "@/lib/api";
import type { MessageKey } from "@/lib/i18n";
import {
  APPEAL_WINDOW_DAYS,
  MODERATION_LIMITS,
  appealModerationEvent,
  listOwnModerationEvents,
  type OwnModerationEvent,
} from "@/lib/request-moderation-api";
import { cn, formatDateTime } from "@/lib/utils";

const DAY_MS = 86_400_000;

type Badge = { key: MessageKey; tone: "danger" | "muted" | "attention" | "success" };

const BADGE_TONE: Record<Badge["tone"], string> = {
  danger: "bg-rose-50 text-rose-700",
  muted: "bg-slate-100 text-slate-600",
  attention: "bg-amber-50 text-amber-800",
  success: "bg-emerald-50 text-emerald-700",
};

function statusBadges(event: OwnModerationEvent): Badge[] {
  const badges: Badge[] = [];
  if (event.revokedMs) badges.push({ key: "moderation.revoked", tone: "muted" });
  else badges.push(event.counted ? { key: "moderation.counted", tone: "danger" } : { key: "moderation.notCounted", tone: "muted" });
  if (event.appealResolution === "revoked") badges.push({ key: "moderation.appealRevoked", tone: "success" });
  else if (event.appealResolution === "upheld") badges.push({ key: "moderation.appealUpheld", tone: "muted" });
  else if (event.appealMs) badges.push({ key: "moderation.appealPending", tone: "attention" });
  return badges;
}

/** The server decides (`canAppeal`); the local clock only hides a button that has just run out. */
function appealable(event: OwnModerationEvent, now: number) {
  return event.canAppeal && !event.revokedMs && !event.appealMs && now - event.createdMs < APPEAL_WINDOW_DAYS * DAY_MS;
}

function errorText(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * 账户 → 用量: the account's own enforced blocks, with the 30-day violation
 * count and one appeal per block. No request content is shown (the account
 * sent it). Hidden entirely while the account has no blocks.
 */
export function AccountModerationEvents() {
  const { t, locale } = useLocaleText();
  const { session } = useAuth();
  const actor = session?.authenticated ? session.user?.id || session.user?.email || "" : "";
  const headingId = React.useId();
  const [items, setItems] = React.useState<OwnModerationEvent[]>([]);
  const [violations, setViolations] = React.useState(0);
  const [nextCursor, setNextCursor] = React.useState<string | null>(null);
  const [loaded, setLoaded] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [target, setTarget] = React.useState<OwnModerationEvent | null>(null);
  // Bumped on every new first-page read and on sign-out; late responses are dropped.
  const generation = React.useRef(0);

  const load = React.useCallback(async (cursor: string | null) => {
    const current = cursor ? generation.current : ++generation.current;
    if (cursor) setLoadingMore(true);
    else setLoading(true);
    try {
      const page = await listOwnModerationEvents(cursor);
      if (current !== generation.current) return;
      setItems((previous) => (cursor ? [...previous, ...page.items] : page.items));
      setNextCursor(page.nextCursor);
      setViolations(page.violations30d);
      setLoaded(true);
      setError("");
    } catch (cause) {
      if (current !== generation.current) return;
      // A Router without moderation: nothing to show.
      if (cause instanceof ApiError && (cause.status === 403 || cause.status === 404)) {
        setItems([]);
        setNextCursor(null);
        setViolations(0);
        setLoaded(true);
        setError("");
      } else {
        setError(errorText(cause));
      }
    } finally {
      if (current === generation.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, []);

  React.useEffect(() => {
    generation.current += 1;
    setItems([]);
    setNextCursor(null);
    setViolations(0);
    setLoaded(false);
    setError("");
    setNotice("");
    setTarget(null);
    if (actor) void load(null);
    return () => {
      generation.current += 1;
    };
  }, [actor, load]);

  const onAppealed = React.useCallback(
    (updated: OwnModerationEvent | null, id: number, message: string) => {
      setItems((current) =>
        current.map((item) =>
          item.id !== id
            ? item
            : updated
              ? // The appeal reply carries no category name; keep the one we have.
                { ...item, ...updated, categoryName: updated.categoryName || item.categoryName }
              : { ...item, canAppeal: false },
        ),
      );
      setNotice(message);
    },
    [],
  );

  if (!actor) return null;
  if (error && !loaded) {
    return <AccountSectionError message={t("accountModeration.loadFailed", { error })} onRetry={() => void load(null)} />;
  }
  if (!loaded || (!items.length && violations === 0)) return null;

  const now = Date.now();
  const columns: RecordTableColumn<OwnModerationEvent>[] = [
    {
      id: "time",
      header: t("accountModeration.time"),
      className: "w-[9rem] sm:w-[11rem]",
      cell: (event) => <span className="block truncate text-xs tabular-nums text-slate-600">{formatDateTime(event.createdMs, locale)}</span>,
    },
    {
      id: "category",
      header: t("accountModeration.category"),
      cell: (event) => <span className="block truncate text-slate-800">{event.categoryName}</span>,
    },
    {
      id: "share",
      header: t("accountModeration.share"),
      minWidth: "md",
      cell: (event) => <span className="block truncate text-slate-600">{event.shareName || "—"}</span>,
    },
    {
      id: "status",
      header: t("accountModeration.status"),
      minWidth: "sm",
      cell: (event) => <StatusBadges event={event} />,
    },
    {
      id: "appeal",
      header: <span className="sr-only">{t("accountModeration.appeal")}</span>,
      className: "w-[6.5rem] text-right",
      cell: (event) =>
        appealable(event, now) ? (
          <Button
            size="sm"
            variant="outline"
            className="h-9"
            aria-label={t("accountModeration.appealFor", { time: formatDateTime(event.createdMs, locale) })}
            onPress={() => {
              setNotice("");
              setTarget(event);
            }}
          >
            {t("accountModeration.appeal")}
          </Button>
        ) : !event.revokedMs && !event.appealMs ? (
          <span className="text-xs text-slate-400">{t("accountModeration.appealClosed")}</span>
        ) : null,
    },
  ];

  return (
    <section className="grid min-w-0 gap-3" aria-labelledby={headingId}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1">
          <h3 id={headingId} className="text-sm font-semibold text-foreground">
            {t("accountModeration.title")}
          </h3>
          <InfoHint>{t("accountModeration.hint", { days: APPEAL_WINDOW_DAYS })}</InfoHint>
        </div>
        <p className="text-xs text-slate-500">
          {t("accountModeration.violations")}{" "}
          <span className={cn("ml-1 text-sm font-semibold tabular-nums", violations > 0 ? "text-rose-700" : "text-slate-900")}>{violations}</span>
        </p>
      </div>
      {error ? <AccountSectionError message={t("accountModeration.loadFailed", { error })} onRetry={() => void load(null)} /> : null}
      <p role="status" className={cn("text-sm text-emerald-700", !notice && "sr-only")}>
        {notice}
      </p>
      <ExpandableRecordTable
        rows={items}
        rowKey={(event) => String(event.id)}
        rowLabel={(event) => t("accountModeration.rowLabel", { time: formatDateTime(event.createdMs, locale) })}
        ariaLabel={t("accountModeration.table")}
        columns={columns}
        empty={<p className="rounded-md border border-dashed border-slate-200 px-4 py-10 text-center text-sm text-slate-500">{t("accountModeration.empty")}</p>}
        renderDetail={(event) => (
          <RecordDetailList
            items={[
              { label: t("accountModeration.time"), value: formatDateTime(event.createdMs, locale) },
              { label: t("accountModeration.category"), value: event.categoryName },
              { label: t("accountModeration.share"), value: event.shareName || "—" },
              { label: t("accountModeration.model"), value: event.model || "—" },
              { label: t("accountModeration.status"), value: <StatusBadges event={event} /> },
              { label: t("accountModeration.requestId"), value: <span className="break-all font-mono text-xs text-slate-700">{event.requestId}</span> },
              ...(event.appealMs ? [{ label: t("accountModeration.appealedAt"), value: formatDateTime(event.appealMs, locale) }] : []),
              ...(event.appealResolvedMs ? [{ label: t("accountModeration.resolvedAt"), value: formatDateTime(event.appealResolvedMs, locale) }] : []),
              ...(event.revokedMs ? [{ label: t("accountModeration.revokedAt"), value: formatDateTime(event.revokedMs, locale) }] : []),
            ]}
          />
        )}
      />
      {nextCursor ? (
        <div className="flex justify-center">
          <Button size="sm" variant="outline" className="h-9" isDisabled={loadingMore || loading} onPress={() => void load(nextCursor)}>
            {loadingMore ? <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : null}
            {t("accountModeration.loadMore")}
          </Button>
        </div>
      ) : null}
      <AppealDialog event={target} onClose={() => setTarget(null)} onDone={onAppealed} />
    </section>
  );
}

function StatusBadges({ event }: { event: OwnModerationEvent }) {
  const { t } = useLocaleText();
  return (
    <span className="flex min-w-0 flex-wrap gap-1">
      {statusBadges(event).map((badge) => (
        <span key={badge.key} className={cn("inline-flex max-w-full items-center rounded-md px-1.5 py-0.5 text-xs font-medium", BADGE_TONE[badge.tone])}>
          <span className="truncate">{t(badge.key)}</span>
        </span>
      ))}
    </span>
  );
}

function AppealDialog({
  event,
  onClose,
  onDone,
}: {
  event: OwnModerationEvent | null;
  onClose: () => void;
  onDone: (updated: OwnModerationEvent | null, id: number, message: string) => void;
}) {
  const { t, locale } = useLocaleText();
  const noteId = React.useId();
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  React.useEffect(() => {
    setNote("");
    setBusy(false);
    setError("");
  }, [event?.id]);
  const length = [...note.trim()].length;
  const valid = length > 0 && length <= MODERATION_LIMITS.note;

  async function submit() {
    if (!event || busy) return;
    if (!valid) {
      setError(t("accountModeration.appeal.invalid"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const updated = await appealModerationEvent(event.id, note.trim());
      onDone(updated, event.id, t("accountModeration.appeal.submitted"));
      onClose();
    } catch (cause) {
      if (cause instanceof ApiError && (cause.code === "request_moderation_appeal_closed" || cause.status === 404)) {
        onDone(null, event.id, "");
        setError(t("accountModeration.appeal.closed"));
      } else if (cause instanceof ApiError && (cause.code === "request_moderation_reason_invalid" || cause.code === "request_moderation_reason_too_long")) {
        setError(t("accountModeration.appeal.invalid"));
      } else {
        setError(errorText(cause));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal.Backdrop isOpen={!!event} isDismissable={!busy} onOpenChange={(open) => !open && !busy && onClose()}>
      <Modal.Container placement="center" className="p-0 sm:p-4">
        <Modal.Dialog className="light flex h-dvh w-full max-w-none flex-col overflow-hidden rounded-none bg-card text-card-foreground sm:h-auto sm:max-h-[calc(100dvh-2rem)] sm:max-w-[30rem] sm:rounded-2xl">
          <Modal.CloseTrigger isDisabled={busy} />
          <Modal.Header>
            <div className="min-w-0 pr-8">
              <Modal.Heading>{t("accountModeration.appeal.title")}</Modal.Heading>
              {event ? (
                <p className="mt-1 truncate text-xs text-muted-foreground">
                  {t("accountModeration.appeal.summary", { category: event.categoryName, time: formatDateTime(event.createdMs, locale) })}
                </p>
              ) : null}
            </div>
          </Modal.Header>
          <Modal.Body className="grid min-h-0 flex-1 content-start gap-3 overflow-y-auto overscroll-contain text-sm">
            <form
              id={`${noteId}-form`}
              className="grid gap-1.5"
              onSubmit={(formEvent) => {
                formEvent.preventDefault();
                void submit();
              }}
            >
              <span className="flex items-baseline justify-between gap-2 text-xs font-medium text-muted-foreground">
                <label htmlFor={noteId}>{t("accountModeration.appeal.note")}</label>
                <span className={cn("tabular-nums", length > MODERATION_LIMITS.note && "text-rose-700")} aria-hidden>
                  {length}/{MODERATION_LIMITS.note}
                </span>
              </span>
              <TextArea
                id={noteId}
                value={note}
                rows={5}
                maxLength={MODERATION_LIMITS.note + 50}
                disabled={busy}
                required
                aria-invalid={!!error && !valid}
                aria-describedby={`${noteId}-help`}
                placeholder={t("accountModeration.appeal.placeholder")}
                onChange={(changeEvent) => {
                  setNote(changeEvent.target.value);
                  if (error) setError("");
                }}
              />
              <p id={`${noteId}-help`} className="text-xs leading-5 text-muted-foreground">
                {t("accountModeration.appeal.help")}
              </p>
            </form>
            <div aria-live="assertive">{error ? <p role="alert" className="text-destructive">{error}</p> : null}</div>
          </Modal.Body>
          <Modal.Footer className="flex-wrap justify-between gap-2 border-t border-border pt-3">
            <Button className="min-h-11" variant="ghost" isDisabled={busy} onPress={onClose}>
              {t("common.cancel")}
            </Button>
            <Button className="min-h-11" variant="primary" type="submit" form={`${noteId}-form`} isDisabled={busy || !valid}>
              {busy ? <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> : null}
              {t("accountModeration.appeal.submit")}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
