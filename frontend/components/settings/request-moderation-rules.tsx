"use client";

import { Button } from "@heroui/react";
import { ChevronDown, Loader2, Pencil, Plus, RefreshCw, Search, X } from "lucide-react";
import * as React from "react";
import { CompactSelect } from "@/components/common/compact-select";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { Feedback, SECTION_HEADING_CLASS, SectionHeading, choiceTabClass } from "@/components/settings/agent-detection-shared";
import { RequestModerationRuleEditor } from "@/components/settings/request-moderation-rule-editor";
import { RuleDetails } from "@/components/settings/request-moderation-rule-revisions";
import {
  EMPTY_STATE_CLASS,
  ModerationTryIt,
  formatMs,
  useModerationCategories,
  useModerationErrorText,
} from "@/components/settings/request-moderation-rule-shared";
import {
  RULE_STATUSES,
  listModerationRules,
  type ModerationRule,
  type RuleList,
  type RuleStatus,
} from "@/lib/request-moderation-api";
import { cn } from "@/lib/utils";

type StatusFilter = "all" | RuleStatus;
const STATUS_FILTERS = ["all", ...RULE_STATUSES] as const satisfies readonly StatusFilter[];
/** Revoke rates at or above this (percent) are flagged: the rule blocks too much by mistake. */
const HIGH_REVOKE_RATE = 20;
const STATUS_TONE: Record<RuleStatus, string> = {
  active: "text-emerald-700",
  trial: "text-amber-700",
  disabled: "text-slate-400",
};

// Cards on phones, a table from md up (same treatment as the capture signature list).
const ROW_GRID =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 md:grid-cols-[minmax(0,1.7fr)_minmax(0,1.1fr)_4.5rem_minmax(0,1.2fr)_4.5rem_minmax(0,1.2fr)_5.75rem]";
const ROW_META = "col-span-2 min-w-0 text-xs md:col-span-1";

function needsAttention(rule: ModerationRule) {
  return !!rule.error || rule.builtinUpdate;
}

/** Highest revoke rate first (the rules that misfire most), then the busiest. */
function compareRules(a: ModerationRule, b: ModerationRule) {
  return b.revokeRate - a.revokeRate || (b.stats?.hits30d ?? 0) - (a.stats?.hits30d ?? 0) || a.name.localeCompare(b.name);
}

/** Write responses carry no statistics; keep the listed ones. */
function mergeSaved(previous: ModerationRule | undefined, saved: ModerationRule): ModerationRule {
  if (!previous || saved.stats) return saved;
  return { ...saved, stats: previous.stats, revokeRate: previous.revokeRate };
}

export function RequestModerationRules() {
  const { t } = useLocaleText();
  const errorText = useModerationErrorText();
  const baseId = React.useId();
  const { categories, names: categoryNames, error: categoryError, reload: reloadCategories } = useModerationCategories();
  const [list, setList] = React.useState<RuleList | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState("");
  const [status, setStatus] = React.useState<StatusFilter>("all");
  const [category, setCategory] = React.useState("");
  const [query, setQuery] = React.useState("");
  const [expanded, setExpanded] = React.useState<Set<number>>(() => new Set());
  const [editor, setEditor] = React.useState<{ open: boolean; rule: ModerationRule | null; nonce: number } | null>(null);
  const [notice, setNotice] = React.useState("");
  const [tryOpen, setTryOpen] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const next = await listModerationRules();
      setList(next);
      setLoadError("");
      return next;
    } catch (cause) {
      setLoadError(errorText(cause));
      return null;
    } finally {
      setLoading(false);
    }
  }, [errorText]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const replaceRule = React.useCallback((saved: ModerationRule) => {
    setList((current) => {
      if (!current) return current;
      const index = current.items.findIndex((item) => item.id === saved.id);
      if (index < 0) return { ...current, items: [...current.items, saved] };
      const items = [...current.items];
      items[index] = mergeSaved(items[index], saved);
      return { ...current, items };
    });
  }, []);

  const removeRule = React.useCallback((id: number) => {
    setList((current) => (current ? { ...current, items: current.items.filter((item) => item.id !== id) } : current));
  }, []);

  const loadLatest = React.useCallback(async (id: number) => {
    const next = await listModerationRules();
    setList(next);
    return next.items.find((item) => item.id === id) ?? null;
  }, []);

  const items = list?.items ?? [];
  const needle = query.trim().toLowerCase();
  const scoped = items.filter(
    (rule) =>
      (!category || rule.category === category) &&
      (!needle || rule.name.toLowerCase().includes(needle) || rule.key.toLowerCase().includes(needle)),
  );
  const statusCounts = Object.fromEntries(
    STATUS_FILTERS.map((filter) => [filter, filter === "all" ? scoped.length : scoped.filter((rule) => rule.status === filter).length]),
  ) as Record<StatusFilter, number>;
  const shown = scoped.filter((rule) => status === "all" || rule.status === status).sort(compareRules);
  const attention = shown.filter(needsAttention);
  const healthy = shown.filter((rule) => !needsAttention(rule));
  const atLimit = !!list && items.length >= list.maxRules;
  const filtered = !!category || !!needle || status !== "all";

  const categoryOptions = [
    { value: "", label: t("operations.requestModeration.rules.allCategories") },
    ...categories.map((item) => ({ value: item.key, label: item.name })),
  ];

  const openEditor = (rule: ModerationRule | null) => {
    setNotice("");
    setEditor((current) => ({ open: true, rule, nonce: (current?.nonce ?? 0) + 1 }));
  };

  const toggleExpanded = (id: number) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const renderRows = (rows: ModerationRule[]) => (
    <div className="grid gap-2 md:gap-0 md:divide-y md:divide-slate-100 md:overflow-hidden md:rounded-xl md:border md:border-slate-200 md:bg-white">
      <div className={cn(ROW_GRID, "hidden bg-slate-50 px-3 py-2 text-[11px] font-medium text-slate-500 md:grid")} aria-hidden>
        <span>{t("operations.requestModeration.rules.column.rule")}</span>
        <span>{t("operations.requestModeration.rules.column.category")}</span>
        <span>{t("operations.requestModeration.rules.column.status")}</span>
        <span>{t("operations.requestModeration.rules.column.hits")}</span>
        <span>{t("operations.requestModeration.rules.column.revokeRate")}</span>
        <span>{t("operations.requestModeration.rules.column.updated")}</span>
        <span className="sr-only">{t("common.actions")}</span>
      </div>
      {rows.map((rule) => (
        <RuleRow
          key={rule.id}
          rule={rule}
          categoryName={categoryNames.get(rule.category) ?? rule.category}
          expanded={expanded.has(rule.id)}
          onToggle={() => toggleExpanded(rule.id)}
          onEdit={() => openEditor(rule)}
          onSaved={(saved) => replaceRule(saved)}
          onDeleted={() => removeRule(rule.id)}
          onStale={() => void load()}
        />
      ))}
    </div>
  );

  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h3 id={`${baseId}-heading`} className={cn(SECTION_HEADING_CLASS, "text-slate-500")}>
          {t("operations.requestModeration.rules.heading")}
          {list ? (
            <span className="ml-1.5 tabular-nums text-slate-400">
              {t("operations.requestModeration.rules.countOfMax", { count: items.length, max: list.maxRules })}
            </span>
          ) : null}
        </h3>

        <div
          role="tablist"
          aria-label={t("operations.requestModeration.rules.statusFilter")}
          className="flex min-w-0 flex-1 basis-full items-center gap-1 overflow-x-auto sm:basis-auto"
        >
          {STATUS_FILTERS.map((filter) => (
            <button
              key={filter}
              type="button"
              role="tab"
              aria-selected={status === filter}
              className={choiceTabClass(status === filter)}
              onClick={() => setStatus(filter)}
            >
              {filter === "all" ? t("operations.requestModeration.rules.filter.all") : t(`moderation.status.${filter}`)}
              <span className={cn("tabular-nums", status === filter ? "text-sky-600" : "text-slate-400")}>{statusCounts[filter]}</span>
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
          <span className="sr-only">{t("operations.requestModeration.rules.search")}</span>
          <input
            value={query}
            placeholder={t("operations.requestModeration.rules.searchPlaceholder")}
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
            variant={items.length ? "outline" : "primary"}
            className="h-9 shrink-0"
            isDisabled={!list || atLimit}
            onPress={() => openEditor(null)}
          >
            <Plus className="h-4 w-4" />
            {t("operations.requestModeration.rules.new")}
          </Button>
        </div>
      </div>

      {atLimit ? <p className="text-xs text-amber-700">{t("operations.requestModeration.rules.error.limit", { max: list?.maxRules ?? 0 })}</p> : null}
      {categoryError ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-rose-700">
          <span>{errorText(categoryError)}</span>
          <Button size="sm" variant="ghost" className="h-9" onPress={() => void reloadCategories()}>
            {t("common.retry")}
          </Button>
        </div>
      ) : null}
      {list?.guardStats && list.guardStats.events30d ? (
        <p className="text-xs text-slate-500">
          {t("operations.requestModeration.rules.guardStats", {
            blocks: list.guardStats.blocks30d,
            events: list.guardStats.events30d,
            revoked: list.guardStats.revoked30d,
          })}
        </p>
      ) : null}
      <Feedback notice={notice} />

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
          {loadError ? <Feedback error={loadError} /> : null}
          {attention.length ? (
            <section className="grid min-w-0 gap-2" aria-labelledby={`${baseId}-attention`}>
              <SectionHeading id={`${baseId}-attention`} tone="attention" count={attention.length}>
                {t("operations.requestModeration.rules.attention")}
              </SectionHeading>
              <p className="text-xs text-slate-500">{t("operations.requestModeration.rules.attentionHelp")}</p>
              {renderRows(attention)}
            </section>
          ) : null}

          {healthy.length ? (
            attention.length ? (
              <section className="grid min-w-0 gap-2 border-t border-slate-200 pt-5" aria-labelledby={`${baseId}-healthy`}>
                <SectionHeading id={`${baseId}-healthy`} count={healthy.length}>
                  {t("operations.requestModeration.rules.others")}
                </SectionHeading>
                {renderRows(healthy)}
              </section>
            ) : (
              renderRows(healthy)
            )
          ) : !attention.length ? (
            <div className={EMPTY_STATE_CLASS}>
              {filtered ? t("operations.requestModeration.rules.emptyFiltered") : t("operations.requestModeration.rules.empty")}
              {!filtered ? <p className="mt-1 text-xs text-slate-400">{t("operations.requestModeration.rules.emptyHint")}</p> : null}
            </div>
          ) : null}
        </>
      )}

      <section className="grid min-w-0 gap-2 border-t border-slate-200 pt-5" aria-labelledby={`${baseId}-try`}>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <SectionHeading id={`${baseId}-try`}>{t("operations.requestModeration.tryIt.heading")}</SectionHeading>
          <Button
            size="sm"
            variant="ghost"
            className="h-9"
            aria-expanded={tryOpen}
            aria-controls={`${baseId}-try-panel`}
            onPress={() => setTryOpen((open) => !open)}
          >
            <ChevronDown className={cn("h-4 w-4 transition-transform", tryOpen ? "rotate-180" : null)} />
            {tryOpen ? t("operations.requestModeration.tryIt.hide") : t("operations.requestModeration.tryIt.show")}
          </Button>
        </div>
        <p className="text-xs text-slate-500">{t("operations.requestModeration.tryIt.help")}</p>
        <div id={`${baseId}-try-panel`} hidden={!tryOpen}>
          <ModerationTryIt />
        </div>
      </section>

      {editor ? (
        <RequestModerationRuleEditor
          key={editor.nonce}
          open={editor.open}
          rule={editor.rule}
          categories={categories}
          categoryNames={categoryNames}
          loadLatest={loadLatest}
          onOpenChange={(open) => setEditor((current) => (current ? { ...current, open } : current))}
          onSaved={(saved, created) => {
            replaceRule(saved);
            setNotice(
              created
                ? t("operations.requestModeration.rules.notice.created", { name: saved.name, status: t(`moderation.status.${saved.status}`) })
                : t("operations.requestModeration.rules.notice.saved", { name: saved.name, status: t(`moderation.status.${saved.status}`) }),
            );
          }}
        />
      ) : null}
    </div>
  );
}

function RuleRow({
  rule,
  categoryName,
  expanded,
  onToggle,
  onEdit,
  onSaved,
  onDeleted,
  onStale,
}: {
  rule: ModerationRule;
  categoryName: string;
  expanded: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onSaved: (rule: ModerationRule) => void;
  onDeleted: () => void;
  onStale: () => void;
}) {
  const { t, locale } = useLocaleText();
  const detailsId = React.useId();
  const stats = rule.stats;
  const highRevoke = rule.revokeRate >= HIGH_REVOKE_RATE && (stats?.events30d ?? 0) > 0;
  const markers = [
    rule.builtin ? t("operations.requestModeration.rules.builtin") : t("operations.requestModeration.rules.custom"),
    rule.builtinModified ? t("operations.requestModeration.rules.modified") : null,
    rule.builtinUpdate ? t("operations.requestModeration.rules.updateAvailable") : null,
    rule.error ? t("operations.requestModeration.rules.compileError") : null,
  ].filter(Boolean);

  return (
    <div
      className={cn(
        "rounded-lg border bg-white p-3 md:rounded-none md:border-0 md:px-3 md:py-2",
        needsAttention(rule) ? "border-amber-300" : "border-slate-200",
      )}
    >
      <div className={ROW_GRID}>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-slate-900" title={rule.name}>
            {rule.name}
          </p>
          <p className="flex min-w-0 flex-wrap gap-x-1.5 text-[11px] text-slate-500">
            <span className="min-w-0 truncate font-mono" title={rule.key}>
              {rule.key}
            </span>
            {markers.map((marker) => (
              <span key={marker} className={cn(marker === markers[0] ? null : "text-amber-700")}>
                · {marker}
              </span>
            ))}
          </p>
        </div>
        <div className={cn(ROW_META, "text-slate-600")}>
          <span className="md:block">{categoryName}</span>
          <span className="text-slate-400 md:hidden"> · </span>
          <span className="text-slate-500 md:block">{t(`moderation.tier.${rule.tier}`)}</span>
        </div>
        <div className={cn(ROW_META, "font-medium", STATUS_TONE[rule.status])}>{t(`moderation.status.${rule.status}`)}</div>
        <div className={cn(ROW_META, "tabular-nums text-slate-600")}>
          {stats
            ? t("operations.requestModeration.rules.hitsValue", { hits: stats.hits30d, blocks: stats.blocks30d })
            : <span className="text-slate-400">-</span>}
        </div>
        <div className={cn(ROW_META, "tabular-nums", highRevoke ? "font-semibold text-amber-700" : "text-slate-500")}>
          <span className="md:hidden">{t("operations.requestModeration.rules.column.revokeRate")} </span>
          {stats?.events30d ? `${rule.revokeRate.toFixed(rule.revokeRate % 1 ? 1 : 0)}%` : "-"}
        </div>
        <div className={cn(ROW_META, "text-slate-500")}>
          <span className="block truncate" title={rule.updatedBy ?? undefined}>
            {rule.updatedBy || t("operations.requestModeration.rules.system")}
          </span>
          <span className="block text-[11px] text-slate-400">{formatMs(rule.updatedMs, locale)}</span>
        </div>
        <div className="col-start-2 row-start-1 flex items-center justify-end gap-1 md:col-auto md:row-auto">
          <Button
            size="sm"
            variant="ghost"
            isIconOnly
            className="h-9 w-9 min-w-9"
            aria-label={t("operations.requestModeration.rules.editNamed", { name: rule.name })}
            onPress={onEdit}
          >
            <Pencil className="h-4 w-4" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            isIconOnly
            className="h-9 w-9 min-w-9"
            aria-expanded={expanded}
            aria-controls={detailsId}
            aria-label={t("operations.requestModeration.rules.detailsNamed", { name: rule.name })}
            onPress={onToggle}
          >
            <ChevronDown className={cn("h-4 w-4 transition-transform", expanded ? "rotate-180" : null)} />
          </Button>
        </div>
      </div>
      {highRevoke ? (
        <p className="mt-1.5 text-xs font-medium text-amber-700">{t("operations.requestModeration.rules.highRevoke", { rate: Math.round(rule.revokeRate) })}</p>
      ) : null}
      {rule.error ? (
        <p className="mt-1.5 break-words text-xs text-rose-700 [overflow-wrap:anywhere]">
          {t("operations.requestModeration.rules.errorLine", { error: rule.error })}
        </p>
      ) : null}
      {expanded ? (
        <div id={detailsId} className="mt-3 border-t border-slate-100 pt-3">
          <RuleDetails rule={rule} onSaved={onSaved} onDeleted={onDeleted} onStale={onStale} onEdit={onEdit} />
        </div>
      ) : null}
    </div>
  );
}

