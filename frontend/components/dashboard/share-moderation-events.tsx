"use client";

import * as React from "react";
import { Alert, Button } from "@heroui/react";
import { ChevronDown, Loader2, RefreshCw } from "lucide-react";
import { ExpandableRecordTable, RecordDetailList, type RecordTableColumn } from "@/components/common/expandable-record-table";
import { EmptyBlock } from "@/components/dashboard/drawer-panels";
import { ShareEditSection } from "@/components/dashboard/share-edit/share-edit-section";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { ApiError } from "@/lib/api";
import { listShareModerationEvents, type ShareModerationEvent } from "@/lib/request-moderation-api";
import { cn, formatDateTime } from "@/lib/utils";

type TFn = ReturnType<typeof useLocaleText>["t"];

function countLabel(event: ShareModerationEvent, t: TFn) {
  if (event.revoked) return t("moderation.revoked");
  return t(event.counted ? "moderation.counted" : "moderation.notCounted");
}

function CountBadge({ event, t }: { event: ShareModerationEvent; t: TFn }) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center rounded-md px-1.5 py-0.5 text-xs font-medium",
        event.revoked ? "bg-slate-100 text-slate-500 line-through decoration-slate-400" : event.counted ? "bg-rose-50 text-rose-700" : "bg-slate-100 text-slate-600",
      )}
    >
      <span className="truncate">{countLabel(event, t)}</span>
    </span>
  );
}

/**
 * The Share edit dialog's "请求拦截" panel: enforced blocks on this Share,
 * without content. Nothing is read until the manager opens the panel; a new
 * Share or a closed dialog drops what was read (the dialog remounts this per
 * Share, and late responses from an older read are ignored).
 */
export function ShareModerationEvents({ shareId }: { shareId: string }) {
  const { t, locale } = useLocaleText();
  const regionId = React.useId();
  const [open, setOpen] = React.useState(false);
  const [items, setItems] = React.useState<ShareModerationEvent[]>([]);
  const [nextCursor, setNextCursor] = React.useState<string | null>(null);
  const [loaded, setLoaded] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [error, setError] = React.useState("");
  const [hidden, setHidden] = React.useState(false);
  // Bumped on every new read, close, Share change and unmount; a response
  // from an older generation is dropped.
  const generation = React.useRef(0);

  const reset = React.useCallback(() => {
    generation.current += 1;
    setItems([]);
    setNextCursor(null);
    setLoaded(false);
    setLoading(false);
    setLoadingMore(false);
    setError("");
    setHidden(false);
  }, []);

  const load = React.useCallback(
    async (cursor: string | null) => {
      const current = cursor ? generation.current : ++generation.current;
      if (cursor) setLoadingMore(true);
      else setLoading(true);
      try {
        const page = await listShareModerationEvents(shareId, cursor);
        if (current !== generation.current) return;
        setItems((previous) => (cursor ? [...previous, ...page.items] : page.items));
        setNextCursor(page.nextCursor);
        setLoaded(true);
        setError("");
        setHidden(false);
      } catch (cause) {
        if (current !== generation.current) return;
        // Not this account's Share, or a Router without moderation: stay quiet.
        if (cause instanceof ApiError && (cause.status === 403 || cause.status === 404)) {
          setItems([]);
          setNextCursor(null);
          setLoaded(true);
          setHidden(true);
          setError("");
        } else {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      } finally {
        if (current === generation.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [shareId],
  );

  React.useEffect(() => {
    reset();
    setOpen(false);
    return () => {
      generation.current += 1;
    };
  }, [shareId, reset]);

  React.useEffect(() => {
    if (open && !loaded && !loading) void load(null);
    // Only the open toggle starts a read; `load` changes with the Share, which resets `loaded`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, loaded]);

  const toggle = () => {
    if (open) reset();
    setOpen(!open);
  };

  const columns: RecordTableColumn<ShareModerationEvent>[] = [
    {
      id: "time",
      header: t("shareModeration.time"),
      className: "w-[9rem] sm:w-[11rem]",
      cell: (event) => <span className="block truncate text-xs tabular-nums text-slate-600">{formatDateTime(event.createdMs, locale)}</span>,
    },
    {
      id: "account",
      header: t("shareModeration.account"),
      cell: (event) => <span className="block truncate text-slate-800">{event.account || t("shareModeration.unknownAccount")}</span>,
    },
    {
      id: "category",
      header: t("shareModeration.category"),
      minWidth: "sm",
      cell: (event) => <span className="block truncate text-slate-700">{event.categoryName}</span>,
    },
    {
      id: "status",
      header: t("shareModeration.status"),
      className: "w-[7.5rem]",
      cell: (event) => <CountBadge event={event} t={t} />,
    },
    {
      id: "requestId",
      header: t("shareModeration.requestId"),
      minWidth: "md",
      cell: (event) => (
        <span className="block truncate font-mono text-xs text-slate-500" title={event.requestId}>
          {event.requestId}
        </span>
      ),
    },
  ];

  return (
    <ShareEditSection
      title={t("shareModeration.title")}
      hint={t("shareModeration.hint")}
      actions={
        <div className="flex shrink-0 items-center gap-1">
          {open && loaded && !hidden ? (
            <Button
              size="sm"
              variant="ghost"
              isIconOnly
              className="h-9 w-9"
              aria-label={t("shareModeration.refresh")}
              isDisabled={loading || loadingMore}
              onPress={() => void load(null)}
            >
              <RefreshCw aria-hidden className={cn("h-4 w-4", loading && "animate-spin motion-reduce:animate-none")} />
            </Button>
          ) : null}
          <Button size="sm" variant="outline" className="h-9" aria-expanded={open} aria-controls={open ? regionId : undefined} onPress={toggle}>
            {t(open ? "shareModeration.hide" : "shareModeration.show")}
            <ChevronDown aria-hidden className={cn("h-4 w-4 transition-transform motion-reduce:transition-none", open && "rotate-180")} />
          </Button>
        </div>
      }
    >
      {open ? (
        <div id={regionId} className="grid min-w-0 gap-3" aria-busy={loading}>
          {error ? (
            <Alert status="danger">
              <span className="flex flex-wrap items-center gap-2" role="alert">
                <span className="min-w-0 flex-1 break-words">{t("shareModeration.loadFailed", { error })}</span>
                <Button size="sm" variant="outline" className="h-9" isDisabled={loading} onPress={() => void load(null)}>
                  {t("common.retry")}
                </Button>
              </span>
            </Alert>
          ) : null}
          {hidden ? (
            // 403/404: not this account's Share, or moderation is off on this
            // Router. Say so instead of an empty "no blocks" table.
            <EmptyBlock>{t("shareModeration.unavailable")}</EmptyBlock>
          ) : !loaded ? (
            loading ? (
              <EmptyBlock>
                <span role="status" className="inline-flex items-center gap-2">
                  <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" />
                  {t("shareModeration.loading")}
                </span>
              </EmptyBlock>
            ) : null
          ) : (
            <ExpandableRecordTable
              rows={items}
              rowKey={(event) => String(event.id)}
              rowLabel={(event) => t("shareModeration.rowLabel", { time: formatDateTime(event.createdMs, locale) })}
              ariaLabel={t("shareModeration.table")}
              columns={columns}
              empty={<p className="rounded-md border border-dashed border-slate-200 px-4 py-10 text-center text-sm text-slate-500">{t("shareModeration.empty")}</p>}
              renderDetail={(event) => (
                <RecordDetailList
                  items={[
                    { label: t("shareModeration.time"), value: formatDateTime(event.createdMs, locale) },
                    { label: t("shareModeration.account"), value: event.account || t("shareModeration.unknownAccount") },
                    { label: t("shareModeration.category"), value: event.categoryName },
                    { label: t("shareModeration.model"), value: event.model || "—" },
                    { label: t("shareModeration.status"), value: countLabel(event, t) },
                    { label: t("shareModeration.requestId"), value: <span className="break-all font-mono text-xs text-slate-700">{event.requestId}</span> },
                  ]}
                />
              )}
            />
          )}
          {nextCursor ? (
            <div className="flex justify-center">
              <Button size="sm" variant="outline" className="h-9" isDisabled={loadingMore || loading} onPress={() => void load(nextCursor)}>
                {loadingMore ? <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : null}
                {t("shareModeration.loadMore")}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </ShareEditSection>
  );
}
