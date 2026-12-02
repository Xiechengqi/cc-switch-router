"use client";

import { Button, Card } from "@heroui/react";
import { Eye, Loader2, Plus, RefreshCw, Square, Trash2 } from "lucide-react";
import * as React from "react";
import { ConfirmAlertDialog } from "@/components/common/confirm-alert-dialog";
import { InfoHint } from "@/components/common/info-hint";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { AgentCaptureSignatures } from "@/components/settings/agent-capture-signatures";
import { AgentCaptureStartDialog } from "@/components/settings/agent-capture-start-dialog";
import {
  Feedback,
  RadioTabs,
  SectionHeading,
  formatDateTime,
  useAgentDetectionErrorText,
} from "@/components/settings/agent-detection-shared";
import {
  DETECTION_MODES,
  agentCounterRows,
  agentDetectionErrorCode,
  agentDisplayName,
  formatRemaining,
  remainingMinutes,
  unidentifiedShare,
} from "@/lib/agent-detection";
import { deleteAgentCapture, getAgentDetection, listAgentCaptures, setAgentDetectionMode, stopAgentCapture } from "@/lib/api";
import type { AgentDetectionStatus, CaptureSession, DetectionMode } from "@/lib/types";
import { cn } from "@/lib/utils";

const POLL_MS = 15_000;
const TICK_MS = 30_000;

const STAT_CARD_CLASS = "grid min-w-0 content-start gap-1 rounded-xl border border-slate-200 bg-white p-4 shadow-sm";
const STAT_LABEL_CLASS = "text-xs font-medium text-slate-500";
const STAT_VALUE_CLASS = "text-2xl font-semibold tabular-nums tracking-tight text-slate-900";

export function AgentDetectionPanel() {
  const { t, locale } = useLocaleText();
  const errorText = useAgentDetectionErrorText();
  const [status, setStatus] = React.useState<AgentDetectionStatus | null>(null);
  const [captures, setCaptures] = React.useState<CaptureSession[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [pendingMode, setPendingMode] = React.useState<DetectionMode | null>(null);
  const [modeBusy, setModeBusy] = React.useState(false);
  const [startOpen, setStartOpen] = React.useState(false);
  const [stopTarget, setStopTarget] = React.useState<CaptureSession | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<CaptureSession | null>(null);
  const [actionBusy, setActionBusy] = React.useState(false);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [now, setNow] = React.useState(() => Date.now());
  const baseId = React.useId();

  const load = React.useCallback(
    async (quiet = false) => {
      if (!quiet) setLoading(true);
      try {
        const [nextStatus, list] = await Promise.all([getAgentDetection(), listAgentCaptures()]);
        setStatus(nextStatus);
        setCaptures(list.captures || []);
        setNow(Date.now());
        if (!quiet) setError("");
      } catch (cause) {
        if (!quiet) setError(errorText(cause));
      } finally {
        if (!quiet) setLoading(false);
      }
    },
    [errorText],
  );

  React.useEffect(() => {
    void load();
  }, [load]);

  const active = captures.find((capture) => capture.active) ?? status?.activeCapture ?? null;
  const history = captures.filter((capture) => !capture.active);

  // Poll while a capture runs so its counters move; tick the clock for the remaining time.
  React.useEffect(() => {
    if (!active) return;
    const poll = window.setInterval(() => void load(true), POLL_MS);
    const tick = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => {
      window.clearInterval(poll);
      window.clearInterval(tick);
    };
  }, [active?.id, load]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep a valid selection: the running capture first, else the newest ended one.
  React.useEffect(() => {
    if (selectedId && captures.some((capture) => capture.id === selectedId)) return;
    setSelectedId(active?.id ?? captures[0]?.id ?? null);
  }, [active?.id, captures, selectedId]);

  const selected = captures.find((capture) => capture.id === selectedId) ?? null;

  const confirmMode = async () => {
    if (!status || !pendingMode) return;
    setModeBusy(true);
    setNotice("");
    try {
      const next = await setAgentDetectionMode(pendingMode, status.version);
      setStatus(next);
      setNotice(t("operations.agentDetection.mode.saved"));
      setError("");
    } catch (cause) {
      setError(errorText(cause));
      if (agentDetectionErrorCode(cause) === "agent_detection_version_conflict") void load(true);
    } finally {
      setModeBusy(false);
      setPendingMode(null);
    }
  };

  const confirmStop = async () => {
    if (!stopTarget) return;
    setActionBusy(true);
    setNotice("");
    try {
      const { capture } = await stopAgentCapture(stopTarget.id);
      setCaptures((current) => current.map((entry) => (entry.id === capture.id ? capture : entry)));
      setError("");
      void load(true);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setActionBusy(false);
      setStopTarget(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setActionBusy(true);
    setNotice("");
    try {
      await deleteAgentCapture(deleteTarget.id);
      setCaptures((current) => current.filter((entry) => entry.id !== deleteTarget.id));
      setError("");
    } catch (cause) {
      setError(errorText(cause));
      if (agentDetectionErrorCode(cause) === "agent_capture_still_active") void load(true);
    } finally {
      setActionBusy(false);
      setDeleteTarget(null);
    }
  };

  const onStarted = (capture: CaptureSession) => {
    setCaptures((current) => [capture, ...current.filter((entry) => entry.id !== capture.id)]);
    setSelectedId(capture.id);
    setNotice(t("operations.agentDetection.capture.started"));
    setError("");
    void load(true);
  };

  const modeLabel = (mode: DetectionMode) => t(`operations.agentDetection.mode.${mode}`);
  const scopeLabel = (capture: CaptureSession) =>
    capture.scope === "all"
      ? t("operations.agentDetection.capture.scope.all")
      : capture.scopeEmail || t("operations.agentDetection.capture.scope.userMissing");

  return (
    <Card className="rounded-lg">
      <Card.Header className="flex-row items-start justify-between gap-4 space-y-0">
        <div className="flex min-w-0 items-center gap-1">
          <Card.Title>{t("operations.agentDetection.title")}</Card.Title>
          <InfoHint>{t("operations.agentDetection.description")}</InfoHint>
        </div>
        <Button size="sm" variant="outline" className="h-9 shrink-0" onClick={() => void load()} isDisabled={loading}>
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          {t("common.reload")}
        </Button>
      </Card.Header>
      <Card.Content className="grid min-w-0 gap-6">
        <Feedback error={error} notice={notice} />

        {!status ? (
          loading ? (
            <div className="flex min-h-32 items-center justify-center gap-2 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t("common.loading")}
            </div>
          ) : null
        ) : (
          <>
            {/* Mode */}
            <section className="grid gap-2" aria-labelledby={`${baseId}-mode`}>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="inline-flex shrink-0 items-center gap-1">
                  <SectionHeading id={`${baseId}-mode`}>{t("operations.agentDetection.mode.heading")}</SectionHeading>
                  <InfoHint>{t(`operations.agentDetection.mode.help.${status.mode}`)}</InfoHint>
                </span>
                <RadioTabs<DetectionMode>
                  ariaLabelledby={`${baseId}-mode`}
                  value={status.mode}
                  disabled={modeBusy}
                  onSelect={(mode) => setPendingMode(mode)}
                  options={DETECTION_MODES.map((mode) => ({ value: mode, label: modeLabel(mode) }))}
                />
                <span className="text-xs tabular-nums text-slate-400">
                  {status.updatedBy
                    ? t("operations.agentDetection.mode.updated", {
                        version: status.version,
                        who: status.updatedBy,
                        time: formatDateTime(status.updatedAt, locale),
                      })
                    : t("operations.agentDetection.mode.version", { version: status.version })}
                </span>
              </div>
            </section>

            {/* Counters */}
            <CountersSection status={status} baseId={baseId} />

            {/* Captures */}
            <section className="grid gap-3 border-t border-slate-200 pt-5" aria-labelledby={`${baseId}-captures`}>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <SectionHeading id={`${baseId}-captures`} count={captures.length}>
                  {t("operations.agentDetection.capture.heading")}
                </SectionHeading>
                <div className="flex-1" />
                {active ? (
                  <span id={`${baseId}-start-hint`} className="text-xs text-slate-400">
                    {t("operations.agentDetection.capture.activeExists")}
                  </span>
                ) : null}
                <div className="shrink-0">
                  <Button
                    size="sm"
                    variant={captures.length ? "outline" : "primary"}
                    className="h-9 shrink-0"
                    isDisabled={Boolean(active)}
                    aria-describedby={active ? `${baseId}-start-hint` : undefined}
                    onClick={() => setStartOpen(true)}
                  >
                    <Plus className="h-4 w-4" />
                    {t("operations.agentDetection.capture.start")}
                  </Button>
                </div>
              </div>

              {!captures.length && !active ? (
                <div className="grid justify-items-center gap-2 rounded-md border border-dashed border-slate-200 px-4 py-10 text-center text-sm text-slate-500">
                  <span>{t("operations.agentDetection.capture.empty")}</span>
                  <p className="max-w-md text-xs text-slate-400">{t("operations.agentDetection.capture.emptyHint")}</p>
                </div>
              ) : null}

              {active ? (
                <ActiveCaptureCard
                  capture={active}
                  now={now}
                  scope={scopeLabel(active)}
                  viewing={selectedId === active.id}
                  onView={() => setSelectedId(active.id)}
                  onStop={() => setStopTarget(active)}
                />
              ) : null}
            </section>

            {history.length ? (
              <section className="grid gap-2 border-t border-slate-200 pt-5" aria-labelledby={`${baseId}-history`}>
                <div className="flex min-w-0 items-center gap-1">
                  <SectionHeading id={`${baseId}-history`} count={history.length}>
                    {t("operations.agentDetection.capture.history")}
                  </SectionHeading>
                  <InfoHint>{t("operations.agentDetection.capture.retention")}</InfoHint>
                </div>
                <ul className="grid gap-2 md:gap-0 md:divide-y md:divide-slate-100 md:overflow-hidden md:rounded-xl md:border md:border-slate-200">
                  {history.map((capture) => {
                    const viewing = selectedId === capture.id;
                    return (
                      <li
                        key={capture.id}
                        className={cn(
                          "flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-slate-200 bg-white p-3 md:rounded-none md:border-0 md:px-4 md:py-2.5",
                          viewing ? "md:bg-sky-50/60" : null,
                        )}
                      >
                        <div className="grid min-w-0 flex-1 basis-60 gap-0.5">
                          <p className="truncate text-sm text-slate-800" title={capture.reason}>{capture.reason}</p>
                          <p className="truncate text-xs text-slate-500">
                            {scopeLabel(capture)}
                            {" · "}
                            {t(`operations.agentDetection.capture.filter.${capture.filter}`)}
                            {" · "}
                            {capture.endReason ? t(`operations.agentDetection.capture.endReason.${capture.endReason}`) : null}
                            {capture.endedAt ? <> {t("operations.agentDetection.capture.ended", { time: formatDateTime(capture.endedAt, locale) })}</> : null}
                          </p>
                        </div>
                        <dl className="flex shrink-0 gap-4 text-xs tabular-nums text-slate-700">
                          <div className="grid">
                            <dt className="text-slate-400">{t("operations.agentDetection.capture.signatures")}</dt>
                            <dd>{capture.signatureCount.toLocaleString(locale)}</dd>
                          </div>
                          <div className="grid">
                            <dt className="text-slate-400">{t("operations.agentDetection.capture.hits")}</dt>
                            <dd>{capture.hitCount.toLocaleString(locale)}</dd>
                          </div>
                        </dl>
                        <div className="flex shrink-0 items-center gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-9"
                            aria-pressed={viewing}
                            isDisabled={viewing}
                            onClick={() => setSelectedId(capture.id)}
                          >
                            <Eye className="h-4 w-4" />
                            {viewing ? t("operations.agentDetection.capture.viewing") : t("operations.agentDetection.capture.view")}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-9 text-rose-700 hover:text-rose-800"
                            onClick={() => setDeleteTarget(capture)}
                          >
                            <Trash2 className="h-4 w-4" />
                            {t("operations.agentDetection.capture.delete")}
                          </Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : null}

            {selected ? (
              <div className="border-t border-slate-200 pt-5">
                <AgentCaptureSignatures key={selected.id} capture={selected} onReevaluated={() => void load(true)} />
              </div>
            ) : null}
          </>
        )}
      </Card.Content>

      <ConfirmAlertDialog
        open={pendingMode !== null}
        title={pendingMode ? t("operations.agentDetection.mode.confirmTitle", { mode: modeLabel(pendingMode) }) : ""}
        description={pendingMode ? t(`operations.agentDetection.mode.confirm.${pendingMode}`) : ""}
        confirmLabel={t("operations.agentDetection.mode.confirmAction")}
        cancelLabel={t("common.cancel")}
        busy={modeBusy}
        onConfirm={() => void confirmMode()}
        onOpenChange={(open) => {
          if (!open && !modeBusy) setPendingMode(null);
        }}
      />
      <ConfirmAlertDialog
        open={stopTarget !== null}
        title={t("operations.agentDetection.capture.stopTitle")}
        description={t("operations.agentDetection.capture.stopBody")}
        confirmLabel={t("operations.agentDetection.capture.stop")}
        cancelLabel={t("common.cancel")}
        busy={actionBusy}
        onConfirm={() => void confirmStop()}
        onOpenChange={(open) => {
          if (!open && !actionBusy) setStopTarget(null);
        }}
      />
      <ConfirmAlertDialog
        open={deleteTarget !== null}
        title={t("operations.agentDetection.capture.deleteTitle")}
        description={t("operations.agentDetection.capture.deleteBody", { count: deleteTarget?.signatureCount ?? 0 })}
        confirmLabel={t("operations.agentDetection.capture.delete")}
        cancelLabel={t("common.cancel")}
        busy={actionBusy}
        onConfirm={() => void confirmDelete()}
        onOpenChange={(open) => {
          if (!open && !actionBusy) setDeleteTarget(null);
        }}
      />
      <AgentCaptureStartDialog open={startOpen} onOpenChange={setStartOpen} onStarted={onStarted} />
    </Card>
  );
}

function CountersSection({ status, baseId }: { status: AgentDetectionStatus; baseId: string }) {
  const { t, locale } = useLocaleText();
  const counters = status.counters;
  const share = unidentifiedShare(counters);
  const rows = agentCounterRows(counters);
  const number = (value: number) => value.toLocaleString(locale);

  return (
    <section className="grid gap-3 border-t border-slate-200 pt-5" aria-labelledby={`${baseId}-counters`}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="inline-flex shrink-0 items-center gap-1">
          <SectionHeading id={`${baseId}-counters`}>{t("operations.agentDetection.counters.heading")}</SectionHeading>
          {status.mode !== "route" ? <InfoHint>{t("operations.agentDetection.counters.observedHint")}</InfoHint> : null}
        </span>
        <span className="text-xs text-slate-400">{t("operations.agentDetection.counters.since", { time: formatDateTime(counters.since, locale) })}</span>
      </div>
      <dl className="grid min-w-0 grid-cols-2 gap-3 md:grid-cols-4">
        <div className={STAT_CARD_CLASS}>
          <dt className={STAT_LABEL_CLASS}>{t("operations.agentDetection.counters.total")}</dt>
          <dd className={STAT_VALUE_CLASS}>{number(counters.total)}</dd>
        </div>
        <div className={STAT_CARD_CLASS}>
          <dt className={STAT_LABEL_CLASS}>{t("operations.agentDetection.counters.unidentified")}</dt>
          <dd className={STAT_VALUE_CLASS}>
            {share === null ? "-" : `${(share * 100).toLocaleString(locale, { maximumFractionDigits: 1 })}%`}
          </dd>
          <dd className="text-xs tabular-nums text-slate-500">{t("operations.agentDetection.counters.unidentifiedCount", { count: number(counters.unidentified) })}</dd>
        </div>
        <div className={STAT_CARD_CLASS}>
          <dt className={cn(STAT_LABEL_CLASS, "flex items-center gap-1")}>
            {t("operations.agentDetection.counters.conflicts")}
            <InfoHint>{t("operations.agentDetection.counters.conflictsHint")}</InfoHint>
          </dt>
          <dd className={cn(STAT_VALUE_CLASS, counters.conflicts > 0 ? "text-amber-700" : null)}>{number(counters.conflicts)}</dd>
        </div>
        <div className={STAT_CARD_CLASS}>
          <dt className={STAT_LABEL_CLASS}>{t("operations.agentDetection.counters.ruleset")}</dt>
          <dd className="break-all font-mono text-sm text-slate-900">{status.ruleset || "-"}</dd>
        </div>
      </dl>
      <ul className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3">
        {rows.map((row) => (
          <li key={row.agentKey} className="grid min-w-0 gap-2 rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-baseline justify-between gap-2">
              <span className="truncate text-sm font-semibold tracking-tight text-slate-900">{agentDisplayName(row.agentKey)}</span>
              <span className="text-lg font-semibold tabular-nums text-slate-900">{number(row.total)}</span>
            </div>
            <dl className="grid grid-cols-3 gap-2 text-xs tabular-nums">
              {(["path", "header", "fingerprint"] as const).map((source) => (
                <div key={source} className="grid min-w-0">
                  <dt className="truncate text-slate-400">{t(`operations.agentDetection.counters.${source}`)}</dt>
                  <dd className={cn("text-slate-700", source === "fingerprint" && status.mode !== "route" ? "text-slate-500" : null)}>
                    {number(row[source])}
                  </dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ActiveCaptureCard({
  capture,
  now,
  scope,
  viewing,
  onView,
  onStop,
}: {
  capture: CaptureSession;
  now: number;
  scope: string;
  viewing: boolean;
  onView: () => void;
  onStop: () => void;
}) {
  const { t, locale } = useLocaleText();
  const minutes = remainingMinutes(capture.expiresAt, now);
  const remaining = minutes ? formatRemaining(capture.expiresAt, now, locale) : t("operations.agentDetection.capture.ending");

  const stats: Array<{ label: string; value: string; hint?: string }> = [
    { label: t("operations.agentDetection.capture.remaining"), value: remaining },
    {
      label: t("operations.agentDetection.capture.signatures"),
      value: t("operations.agentDetection.capture.signaturesOf", {
        count: capture.signatureCount.toLocaleString(locale),
        max: capture.maxSignatures.toLocaleString(locale),
      }),
    },
    { label: t("operations.agentDetection.capture.hits"), value: capture.hitCount.toLocaleString(locale) },
    {
      label: t("operations.agentDetection.capture.dropped"),
      value: capture.droppedCount.toLocaleString(locale),
      hint: t("operations.agentDetection.capture.droppedHint"),
    },
  ];

  return (
    <article className="grid min-w-0 gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex min-w-0 flex-wrap items-start gap-3">
        <div className="grid min-w-0 flex-1 basis-64 gap-1">
          <p className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <span className="relative flex h-2 w-2" aria-hidden="true">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60 motion-reduce:animate-none" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
            </span>
            {t("operations.agentDetection.capture.active")}
          </p>
          <p className="text-xs text-slate-500">
            {t("operations.agentDetection.capture.scope")}: {scope}
            {" · "}
            {t(`operations.agentDetection.capture.filter.${capture.filter}`)}
            {" · "}
            {t("operations.agentDetection.capture.sampleRate")} {capture.sampleRatePercent}%
          </p>
          <p className="break-words text-xs text-slate-500">
            {t("operations.agentDetection.capture.reason")}: <span className="text-slate-700">{capture.reason}</span>
          </p>
          <p className="text-xs text-slate-400">
            {t("operations.agentDetection.capture.createdBy", {
              who: capture.createdByEmail || capture.createdBy,
              time: formatDateTime(capture.createdAt, locale),
            })}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button size="sm" variant="outline" className="h-9" aria-pressed={viewing} isDisabled={viewing} onClick={onView}>
            <Eye className="h-4 w-4" />
            {viewing ? t("operations.agentDetection.capture.viewing") : t("operations.agentDetection.capture.view")}
          </Button>
          <Button size="sm" variant="outline" className="h-9" onClick={onStop}>
            <Square className="h-3.5 w-3.5" />
            {t("operations.agentDetection.capture.stop")}
          </Button>
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-3 border-t border-slate-100 pt-3 sm:grid-cols-4">
        {stats.map((stat) => (
          <div key={stat.label} className="grid min-w-0 gap-0.5" title={stat.hint}>
            <dt className="text-xs text-slate-400">{stat.label}</dt>
            <dd className="text-sm font-semibold tabular-nums text-slate-900">{stat.value}</dd>
          </div>
        ))}
      </dl>
      {capture.droppedCount > 0 ? <p className="text-xs text-amber-700">{t("operations.agentDetection.capture.droppedHint")}</p> : null}
    </article>
  );
}
