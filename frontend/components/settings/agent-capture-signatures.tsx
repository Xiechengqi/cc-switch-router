"use client";

import { Button } from "@heroui/react";
import { ChevronDown, Download, Loader2, RefreshCw, RotateCw, Tags } from "lucide-react";
import * as React from "react";
import { CompactSelect } from "@/components/common/compact-select";
import { useLocaleText } from "@/components/i18n/locale-provider";
import {
  COMPACT_INPUT_CLASS,
  Feedback,
  SectionHeading,
  choiceTabClass,
  formatDateTime,
  useAgentDetectionErrorText,
} from "@/components/settings/agent-detection-shared";
import {
  AGENT_KEYS,
  CAPTURE_BATCH_LABEL_MAX,
  CAPTURE_LABELS,
  CAPTURE_NOTE_MAX,
  VERDICT_FILTERS,
  adjustSignatureCounts,
  agentDetectionErrorCode,
  agentDisplayName,
  batchLabelSignatures,
  captureVerdict,
  emptySignatureCounts,
  formatUserCount,
  headerValue,
  isAgentKey,
  isCaptureLabel,
  normalizeLabelNote,
  partitionAttention,
} from "@/lib/agent-detection";
import {
  downloadAgentCaptureFixtures,
  labelAgentCaptureSignature,
  labelAgentCaptureSignatures,
  listAgentCaptureSignatures,
  reevaluateAgentCapture,
} from "@/lib/api";
import type { MessageKey } from "@/lib/i18n";
import type {
  AgentKey,
  CaptureLabel,
  CaptureSession,
  CaptureSignature,
  CaptureSignatureCounts,
  CaptureVerdict,
  CaptureVerdictFilter,
} from "@/lib/types";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 50;

// One markup for both layouts. Narrow screens: a card with checkbox | content | expand,
// and the label select on a line of its own. md+: an eight-column table row.
const ROW_GRID =
  "grid grid-cols-[1.25rem_minmax(0,1fr)_2.25rem] items-center gap-x-3 gap-y-1.5 md:grid-cols-[1.25rem_minmax(0,1.6fr)_minmax(0,1.3fr)_minmax(0,1.1fr)_3.5rem_3.5rem_10rem_2.25rem]";

const CHECKBOX_CLASS =
  "h-4 w-4 rounded border-slate-300 accent-sky-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

const VERDICT_TONE: Record<CaptureVerdict, string> = {
  pending: "text-slate-400",
  match: "text-emerald-700",
  misdetected: "text-amber-700",
  missed: "text-amber-700",
};

function labelOptionText(label: CaptureLabel, t: (key: MessageKey) => string) {
  return isAgentKey(label) ? agentDisplayName(label) : t(`operations.agentDetection.sig.label.${label}` as MessageKey);
}

export function AgentCaptureSignatures({
  capture,
  onReevaluated,
}: {
  capture: CaptureSession;
  onReevaluated?: () => void;
}) {
  const { t } = useLocaleText();
  const errorText = useAgentDetectionErrorText();
  const [verdict, setVerdict] = React.useState<CaptureVerdictFilter>("all");
  const [agent, setAgent] = React.useState<AgentKey | "">("");
  const [items, setItems] = React.useState<CaptureSignature[]>([]);
  const [counts, setCounts] = React.useState<CaptureSignatureCounts>(emptySignatureCounts);
  const [total, setTotal] = React.useState(0);
  const [nextOffset, setNextOffset] = React.useState<number | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [reload, setReload] = React.useState(0);
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [selected, setSelected] = React.useState<Map<string, number>>(() => new Map());
  const [expanded, setExpanded] = React.useState<Set<string>>(() => new Set());
  const [saving, setSaving] = React.useState<Set<string>>(() => new Set());
  const [batchLabel, setBatchLabel] = React.useState<CaptureLabel | "">("claude-code");
  const [batchBusy, setBatchBusy] = React.useState(false);
  const [actionBusy, setActionBusy] = React.useState<"reevaluate" | "export" | null>(null);
  const requestSeq = React.useRef(0);
  const headerCheckbox = React.useRef<HTMLInputElement>(null);
  const baseId = React.useId();

  React.useEffect(() => {
    const seq = ++requestSeq.current;
    setLoading(true);
    listAgentCaptureSignatures(capture.id, { verdict, agent: agent || null, limit: PAGE_SIZE })
      .then((response) => {
        if (seq !== requestSeq.current) return;
        setItems(response.signatures || []);
        setCounts({ ...emptySignatureCounts(), ...response.counts });
        setTotal(response.total ?? 0);
        setNextOffset(response.nextOffset ?? null);
        setSelected(new Map());
        setError("");
      })
      .catch((cause) => {
        if (seq === requestSeq.current) setError(errorText(cause));
      })
      .finally(() => {
        if (seq === requestSeq.current) setLoading(false);
      });
  }, [agent, capture.id, errorText, reload, verdict]);

  const loadMore = async () => {
    if (nextOffset === null || loadingMore) return;
    const seq = requestSeq.current;
    setLoadingMore(true);
    try {
      const response = await listAgentCaptureSignatures(capture.id, { verdict, agent: agent || null, offset: nextOffset, limit: PAGE_SIZE });
      if (seq !== requestSeq.current) return;
      setItems((current) => {
        const seen = new Set(current.map((item) => item.signature));
        return [...current, ...(response.signatures || []).filter((item) => !seen.has(item.signature))];
      });
      setCounts({ ...emptySignatureCounts(), ...response.counts });
      setTotal(response.total ?? 0);
      setNextOffset(response.nextOffset ?? null);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setLoadingMore(false);
    }
  };

  const markSaving = (signature: string, on: boolean) =>
    setSaving((current) => {
      const next = new Set(current);
      if (on) next.add(signature);
      else next.delete(signature);
      return next;
    });

  const saveLabel = async (item: CaptureSignature, label: CaptureLabel | null, note: string | null) => {
    markSaving(item.signature, true);
    setNotice("");
    try {
      const { signature: updated } = await labelAgentCaptureSignature(capture.id, item.signature, {
        label,
        note,
        expectedLabelRevision: item.labelRevision,
      });
      // The row stays where it is even if it no longer fits the current tab, so labelling
      // a run of rows does not make the list jump under the pointer.
      setItems((current) => current.map((entry) => (entry.signature === updated.signature ? updated : entry)));
      setCounts((current) => adjustSignatureCounts(current, item, updated));
      setSelected((current) => {
        if (!current.has(updated.signature)) return current;
        const next = new Map(current);
        next.set(updated.signature, updated.labelRevision);
        return next;
      });
      setError("");
      return true;
    } catch (cause) {
      setError(errorText(cause));
      if (agentDetectionErrorCode(cause) === "agent_capture_label_conflict") setReload((n) => n + 1);
      return false;
    } finally {
      markSaving(item.signature, false);
    }
  };

  const applyBatch = async () => {
    const signatures = batchLabelSignatures(selected);
    if (!signatures || batchBusy) return;
    setBatchBusy(true);
    setNotice("");
    try {
      const response = await labelAgentCaptureSignatures(capture.id, { signatures, label: batchLabel || null });
      setNotice(t("operations.agentDetection.sig.batchDone", { count: response.updated }));
      setError("");
      setReload((n) => n + 1);
    } catch (cause) {
      setError(errorText(cause));
      if (agentDetectionErrorCode(cause) === "agent_capture_label_conflict") setReload((n) => n + 1);
    } finally {
      setBatchBusy(false);
    }
  };

  const reevaluate = async () => {
    setActionBusy("reevaluate");
    setNotice("");
    try {
      const response = await reevaluateAgentCapture(capture.id);
      setNotice(t("operations.agentDetection.sig.reevaluated", { ruleset: response.ruleset, evaluated: response.evaluated, changed: response.changed }));
      setError("");
      setReload((n) => n + 1);
      onReevaluated?.();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setActionBusy(null);
    }
  };

  const exportFixtures = async () => {
    setActionBusy("export");
    try {
      await downloadAgentCaptureFixtures(capture.id);
      setError("");
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setActionBusy(null);
    }
  };

  const toggleSelected = (item: CaptureSignature) =>
    setSelected((current) => {
      const next = new Map(current);
      if (next.has(item.signature)) next.delete(item.signature);
      else if (next.size < CAPTURE_BATCH_LABEL_MAX) next.set(item.signature, item.labelRevision);
      return next;
    });

  const toggleExpanded = (signature: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(signature)) next.delete(signature);
      else next.add(signature);
      return next;
    });

  const visibleSelected = items.filter((item) => selected.has(item.signature)).length;
  const allSelected = items.length > 0 && visibleSelected === Math.min(items.length, CAPTURE_BATCH_LABEL_MAX);
  React.useEffect(() => {
    if (headerCheckbox.current) headerCheckbox.current.indeterminate = visibleSelected > 0 && !allSelected;
  }, [allSelected, visibleSelected]);
  const toggleAll = () =>
    setSelected(allSelected ? new Map() : new Map(items.slice(0, CAPTURE_BATCH_LABEL_MAX).map((item) => [item.signature, item.labelRevision])));

  const lanes = verdict === "all" ? partitionAttention(items) : { attention: [] as CaptureSignature[], rest: items };
  const labelOptions = [
    { value: "", label: t("operations.agentDetection.sig.label.none") },
    ...CAPTURE_LABELS.map((label) => ({ value: label, label: labelOptionText(label, t) })),
  ];

  const renderRows = (rows: CaptureSignature[], showHeader: boolean) => (
    <div className="grid gap-2 md:gap-0 md:divide-y md:divide-slate-100 md:overflow-hidden md:rounded-xl md:border md:border-slate-200 md:bg-white">
      {showHeader ? (
        <div className={cn(ROW_GRID, "hidden bg-slate-50 px-3 py-2 text-[11px] font-medium text-slate-500 md:grid")}>
          <input
            ref={headerCheckbox}
            type="checkbox"
            className={CHECKBOX_CLASS}
            aria-label={t("operations.agentDetection.sig.selectAll")}
            checked={allSelected}
            onChange={toggleAll}
          />
          <span>{t("operations.agentDetection.sig.col.ua")}</span>
          <span>{t("operations.agentDetection.sig.col.request")}</span>
          <span>{t("operations.agentDetection.sig.col.detected")}</span>
          <span className="text-right">{t("operations.agentDetection.sig.col.hits")}</span>
          <span className="text-right">{t("operations.agentDetection.sig.col.users")}</span>
          <span>{t("operations.agentDetection.sig.col.label")}</span>
          <span className="sr-only">{t("operations.agentDetection.sig.expand")}</span>
        </div>
      ) : null}
      {rows.map((item) => (
        <SignatureRow
          key={item.signature}
          item={item}
          rowId={`${baseId}-${item.signature.slice(0, 16)}`}
          selected={selected.has(item.signature)}
          selectDisabled={!selected.has(item.signature) && selected.size >= CAPTURE_BATCH_LABEL_MAX}
          expanded={expanded.has(item.signature)}
          saving={saving.has(item.signature) || batchBusy}
          labelOptions={labelOptions}
          onToggleSelected={() => toggleSelected(item)}
          onToggleExpanded={() => toggleExpanded(item.signature)}
          onLabel={(label) => void saveLabel(item, label, item.labelNote)}
          onSaveNote={(note) => saveLabel(item, item.label, note)}
        />
      ))}
    </div>
  );

  return (
    <section className="grid min-w-0 gap-3" aria-labelledby={`${baseId}-heading`}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <SectionHeading id={`${baseId}-heading`} count={counts.all}>
          {t("operations.agentDetection.sig.heading")}
        </SectionHeading>
        <div role="tablist" aria-label={t("operations.agentDetection.sig.filter")} className="flex min-w-0 flex-1 basis-full items-center gap-1 overflow-x-auto sm:basis-auto">
          {VERDICT_FILTERS.map((filter) => {
            const on = verdict === filter;
            return (
              <button
                key={filter}
                type="button"
                role="tab"
                aria-selected={on}
                className={choiceTabClass(on)}
                onClick={() => setVerdict(filter)}
              >
                <span>{t(`operations.agentDetection.sig.filter.${filter}`)}</span>
                <span className={cn("tabular-nums", on ? "text-sky-600" : "text-slate-400")}>{counts[filter]}</span>
              </button>
            );
          })}
        </div>
        <CompactSelect
          value={agent}
          ariaLabel={t("operations.agentDetection.sig.agentFilter")}
          className="shrink-0"
          triggerClassName="min-w-[9rem] pr-2"
          onChange={(value) => setAgent(isAgentKey(value) ? value : "")}
          options={[
            { value: "", label: t("operations.agentDetection.sig.agentAll") },
            ...AGENT_KEYS.map((key) => ({ value: key, label: agentDisplayName(key) })),
          ]}
        />
        <div className="flex shrink-0 items-center gap-2">
          <Button size="sm" variant="outline" className="h-9 shrink-0" isDisabled={actionBusy !== null} onClick={() => void reevaluate()}>
            {actionBusy === "reevaluate" ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCw className="h-4 w-4" />}
            {t("operations.agentDetection.sig.reevaluate")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-9 shrink-0"
            isDisabled={actionBusy !== null}
            aria-describedby={`${baseId}-export-hint`}
            onClick={() => void exportFixtures()}
          >
            {actionBusy === "export" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            {t("operations.agentDetection.sig.export")}
          </Button>
          <Button size="sm" variant="ghost" isIconOnly className="h-9 w-9" aria-label={t("common.reload")} isDisabled={loading} onClick={() => setReload((n) => n + 1)}>
            <RefreshCw className={cn("h-4 w-4", loading ? "animate-spin motion-reduce:animate-none" : null)} />
          </Button>
        </div>
      </div>
      <p id={`${baseId}-export-hint`} className="text-xs text-slate-400">{t("operations.agentDetection.sig.exportHint")}</p>

      <Feedback error={error} notice={notice} />

      {selected.size ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2" role="group" aria-label={t("operations.agentDetection.sig.batchLabel")}>
          <span className="text-xs font-medium tabular-nums text-slate-700">{t("operations.agentDetection.sig.selected", { count: selected.size })}</span>
          {selected.size >= CAPTURE_BATCH_LABEL_MAX ? (
            <span className="text-xs text-amber-700">{t("operations.agentDetection.sig.batchLimit", { max: CAPTURE_BATCH_LABEL_MAX })}</span>
          ) : null}
          <span className="text-xs text-slate-500">{t("operations.agentDetection.sig.batchLabel")}</span>
          <CompactSelect
            value={batchLabel}
            ariaLabel={t("operations.agentDetection.sig.batchLabel")}
            className="w-40 shrink-0 grow sm:grow-0"
            triggerClassName="min-h-9 w-full"
            disabled={batchBusy}
            onChange={(value) => setBatchLabel(isCaptureLabel(value) ? value : "")}
            options={labelOptions}
          />
          <Button size="sm" variant="outline" className="h-9 shrink-0" isDisabled={batchBusy} onClick={() => void applyBatch()}>
            {batchBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Tags className="h-4 w-4" />}
            {t("operations.agentDetection.sig.batchApply")}
          </Button>
          <Button size="sm" variant="ghost" className="h-9 shrink-0" isDisabled={batchBusy} onClick={() => setSelected(new Map())}>
            {t("operations.agentDetection.sig.batchClear")}
          </Button>
        </div>
      ) : null}

      {loading && !items.length ? (
        <div className="flex min-h-32 items-center justify-center gap-2 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" />
          {t("common.loading")}
        </div>
      ) : !items.length ? (
        <div className="grid justify-items-center gap-2 rounded-md border border-dashed border-slate-200 px-4 py-10 text-center text-sm text-slate-500">
          <span>{t("operations.agentDetection.sig.empty")}</span>
          {capture.active ? <p className="text-xs text-slate-400">{t("operations.agentDetection.sig.emptyActive")}</p> : null}
        </div>
      ) : (
        <>
          {lanes.attention.length ? (
            <section className="grid gap-2" aria-labelledby={`${baseId}-attention`}>
              <SectionHeading id={`${baseId}-attention`} tone="attention" count={lanes.attention.length}>
                {t("operations.agentDetection.sig.mismatchLane")}
              </SectionHeading>
              {renderRows(lanes.attention, true)}
            </section>
          ) : null}
          {lanes.rest.length ? (
            <section className="grid gap-2" aria-labelledby={lanes.attention.length ? `${baseId}-rest` : `${baseId}-heading`}>
              {lanes.attention.length ? (
                <SectionHeading id={`${baseId}-rest`} count={lanes.rest.length}>
                  {t("operations.agentDetection.sig.others")}
                </SectionHeading>
              ) : null}
              {renderRows(lanes.rest, !lanes.attention.length)}
            </section>
          ) : null}
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
            <span className="tabular-nums">{t("operations.agentDetection.sig.showing", { shown: items.length, total })}</span>
            {nextOffset !== null ? (
              <Button size="sm" variant="outline" className="h-9" isDisabled={loadingMore} onClick={() => void loadMore()}>
                {loadingMore ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {t("operations.agentDetection.sig.loadMore")}
              </Button>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}

function SignatureRow({
  item,
  rowId,
  selected,
  selectDisabled,
  expanded,
  saving,
  labelOptions,
  onToggleSelected,
  onToggleExpanded,
  onLabel,
  onSaveNote,
}: {
  item: CaptureSignature;
  rowId: string;
  selected: boolean;
  selectDisabled: boolean;
  expanded: boolean;
  saving: boolean;
  labelOptions: Array<{ value: string; label: string }>;
  onToggleSelected: () => void;
  onToggleExpanded: () => void;
  onLabel: (label: CaptureLabel | null) => void;
  onSaveNote: (note: string | null) => Promise<boolean>;
}) {
  const { t, locale } = useLocaleText();
  const ua = headerValue(item.headers, "user-agent") || "";
  const name = ua || item.signature.slice(0, 12);
  // Recomputed client-side so an optimistic label change shows its verdict immediately.
  const verdict = captureVerdict(item);
  const detailsId = `${rowId}-details`;
  const [note, setNote] = React.useState(item.labelNote ?? "");
  const [noteSaved, setNoteSaved] = React.useState(false);
  React.useEffect(() => {
    setNote(item.labelNote ?? "");
  }, [item.labelNote]);

  return (
    <div className={cn(ROW_GRID, "rounded-lg border border-slate-200 bg-white p-3 md:rounded-none md:border-0 md:px-3 md:py-2")}>
      <input
        type="checkbox"
        className={CHECKBOX_CLASS}
        aria-label={t("operations.agentDetection.sig.select", { name })}
        checked={selected}
        disabled={selectDisabled}
        onChange={onToggleSelected}
      />
      <div className="min-w-0">
        <p className="truncate font-mono text-xs text-slate-800" title={ua || undefined}>
          {ua || <span className="italic text-slate-400">{t("operations.agentDetection.sig.noUa")}</span>}
        </p>
        <p className="truncate font-mono text-[11px] text-slate-400" title={item.signature}>{item.signature.slice(0, 12)}</p>
      </div>
      <div className="min-w-0 max-md:col-span-2 max-md:col-start-2">
        <p className="truncate text-xs text-slate-700">
          <span className="font-medium">{item.appType || t("operations.agentDetection.sig.unknownProtocol")}</span>
          <span className="ml-1.5 font-mono text-slate-500">{item.method}</span>
        </p>
        <p className="truncate font-mono text-[11px] text-slate-500" title={item.pathTemplate}>
          {item.pathAgentKey ? <span className="text-slate-400">/agent/{item.pathAgentKey}</span> : null}
          {item.pathTemplate}
        </p>
      </div>
      <div className="min-w-0 max-md:col-span-2 max-md:col-start-2">
        <p className="flex min-w-0 items-baseline gap-1.5 text-xs">
          <span className={cn("truncate font-medium", item.detectedAgent ? "text-slate-800" : "text-slate-500")}>
            {item.detectedAgent ? agentDisplayName(item.detectedAgent) : t("operations.agentDetection.sig.unidentified")}
          </span>
          <span className={cn("shrink-0 text-[11px]", VERDICT_TONE[verdict])}>{t(`operations.agentDetection.sig.verdict.${verdict}`)}</span>
        </p>
        <p className="truncate text-[11px] text-slate-500">
          {t(`operations.agentDetection.sig.source.${item.detectionSource}` as MessageKey)}
          {item.variant ? <span> · {item.variant}</span> : null}
          {item.conflict ? <span className="font-medium text-amber-700"> · {t("operations.agentDetection.sig.conflict")}</span> : null}
        </p>
      </div>
      {/* Hits and users share one line on narrow screens and become two columns on md+. */}
      <div className="flex gap-4 text-xs tabular-nums text-slate-700 max-md:col-span-2 max-md:col-start-2 md:contents">
        <span className="md:text-right">
          <span className="text-slate-400 md:hidden">{t("operations.agentDetection.sig.col.hits")} </span>
          {item.hitCount.toLocaleString(locale)}
        </span>
        <span className="md:text-right">
          <span className="text-slate-400 md:hidden">{t("operations.agentDetection.sig.col.users")} </span>
          {formatUserCount(item.userCount)}
        </span>
      </div>
      <div className="min-w-0 max-md:col-span-3">
        <CompactSelect
          value={item.label ?? ""}
          ariaLabel={t("operations.agentDetection.sig.labelFor", { name })}
          className="w-full"
          triggerClassName="min-h-9 w-full"
          disabled={saving}
          onChange={(value) => onLabel(isCaptureLabel(value) ? value : null)}
          options={labelOptions}
        />
      </div>
      <Button
        size="sm"
        variant="ghost"
        isIconOnly
        className="h-9 w-9 max-md:col-start-3 max-md:row-start-1"
        aria-label={expanded ? t("operations.agentDetection.sig.collapse") : t("operations.agentDetection.sig.expand")}
        aria-expanded={expanded}
        aria-controls={detailsId}
        onClick={onToggleExpanded}
      >
        {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <ChevronDown className={cn("h-4 w-4 transition-transform duration-200", expanded ? "rotate-180" : null)} />}
      </Button>

      {expanded ? (
        <div id={detailsId} className="col-span-full grid min-w-0 gap-4 border-t border-slate-100 pt-3 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          <div className="grid min-w-0 content-start gap-2">
            <h4 className="text-xs font-semibold text-slate-700">{t("operations.agentDetection.sig.headers")}</h4>
            <div className="overflow-x-auto rounded-md border border-slate-200">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] text-slate-500">
                  <tr>
                    <th scope="col" className="px-2.5 py-1.5 font-medium">{t("operations.agentDetection.sig.headerName")}</th>
                    <th scope="col" className="px-2.5 py-1.5 font-medium">{t("operations.agentDetection.sig.headerValue")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono">
                  {item.headers.map(([header, value], index) => (
                    <tr key={`${header}:${index}`} className="align-top">
                      <th scope="row" className="whitespace-nowrap px-2.5 py-1.5 font-normal text-slate-600">{header}</th>
                      <td className="break-all px-2.5 py-1.5 text-slate-800">
                        {value === "" ? <span className="font-sans italic text-slate-400">{t("operations.agentDetection.sig.credentialRemoved")}</span> : value}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {item.truncated ? <p className="text-xs text-amber-700">{t("operations.agentDetection.sig.truncated")}</p> : null}
          </div>

          <div className="grid min-w-0 content-start gap-3 text-xs text-slate-600">
            <div className="grid gap-1.5">
              <h4 className="font-semibold text-slate-700">{t("operations.agentDetection.sig.signals")}</h4>
              {item.signals.length ? (
                <ul className="flex flex-wrap gap-1">
                  {item.signals.map((signal) => (
                    <li key={signal}><code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700">{signal}</code></li>
                  ))}
                </ul>
              ) : <p className="text-slate-400">{t("operations.agentDetection.sig.noSignals")}</p>}
            </div>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
              {item.queryNames.length ? (
                <>
                  <dt className="text-slate-400">{t("operations.agentDetection.sig.queryNames")}</dt>
                  <dd className="break-all font-mono">{item.queryNames.join(", ")}</dd>
                </>
              ) : null}
              {item.variant ? (
                <>
                  <dt className="text-slate-400">{t("operations.agentDetection.sig.variant")}</dt>
                  <dd className="break-all font-mono">{item.variant}</dd>
                </>
              ) : null}
              {item.pathAgentKey ? (
                <>
                  <dt className="text-slate-400">{t("operations.agentDetection.sig.pathAgent")}</dt>
                  <dd>{agentDisplayName(item.pathAgentKey)}</dd>
                </>
              ) : null}
              {item.users.length ? (
                <>
                  <dt className="text-slate-400">{t("operations.agentDetection.sig.users")}</dt>
                  <dd className="grid gap-0.5 break-all">{item.users.map((email) => <span key={email}>{email}</span>)}</dd>
                </>
              ) : null}
            </dl>
            <p className="text-slate-400">
              {t("operations.agentDetection.sig.seen", { first: formatDateTime(item.firstSeenAt, locale), last: formatDateTime(item.lastSeenAt, locale) })}
              {" · "}
              {t("operations.agentDetection.sig.ruleset", { ruleset: item.ruleset })}
            </p>
            {item.labeledAt ? (
              <p className="text-slate-400">{t("operations.agentDetection.sig.labeledBy", { who: item.labeledBy || "-", time: formatDateTime(item.labeledAt, locale) })}</p>
            ) : null}
            <form
              className="grid gap-1.5"
              onSubmit={(event) => {
                event.preventDefault();
                setNoteSaved(false);
                void onSaveNote(normalizeLabelNote(note)).then((ok) => setNoteSaved(ok));
              }}
            >
              <label htmlFor={`${rowId}-note`} className="font-semibold text-slate-700">{t("operations.agentDetection.sig.note")}</label>
              <div className="flex min-w-0 flex-wrap gap-2">
                <input
                  id={`${rowId}-note`}
                  className={cn(COMPACT_INPUT_CLASS, "min-w-[12rem] flex-1 text-xs")}
                  maxLength={CAPTURE_NOTE_MAX}
                  value={note}
                  placeholder={t("operations.agentDetection.sig.notePlaceholder")}
                  disabled={saving}
                  onChange={(event) => {
                    setNote(event.target.value);
                    setNoteSaved(false);
                  }}
                />
                <Button type="submit" size="sm" variant="outline" className="h-9 shrink-0" isDisabled={saving || (normalizeLabelNote(note) ?? null) === (item.labelNote ?? null)}>
                  {t("operations.agentDetection.sig.saveNote")}
                </Button>
              </div>
              {noteSaved ? <p role="status" className="text-emerald-700">{t("operations.agentDetection.sig.noteSaved")}</p> : null}
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
