"use client";

import { Button } from "@heroui/react";
import { ArrowDownToLine, History, Loader2, RotateCcw, Trash2, Undo2 } from "lucide-react";
import * as React from "react";
import { ConfirmAlertDialog } from "@/components/common/confirm-alert-dialog";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { Feedback, RadioTabs, SectionHeading } from "@/components/settings/agent-detection-shared";
import {
  EMPTY_STATE_CLASS,
  MatchSummary,
  formatMs,
  isConflict,
  useModerationErrorText,
} from "@/components/settings/request-moderation-rule-shared";
import type { MessageKey } from "@/lib/i18n";
import {
  RULE_STATUSES,
  adoptModerationRuleBuiltin,
  deleteModerationRule,
  listModerationRuleRevisions,
  restoreModerationRuleDefault,
  rollbackModerationRule,
  setModerationRuleStatus,
  type Exclusions,
  type MatchSpec,
  type ModerationRule,
  type RuleRevision,
  type RuleStatus,
} from "@/lib/request-moderation-api";
import { cn } from "@/lib/utils";

const REVISION_ACTIONS = [
  "create",
  "update",
  "update_activate",
  "status",
  "delete",
  "restore_default",
  "adopt_builtin",
  "builtin_install",
  "builtin_update",
] as const;
type RevisionAction = (typeof REVISION_ACTIONS)[number];

function isRevisionAction(value: string): value is RevisionAction {
  return (REVISION_ACTIONS as readonly string[]).includes(value);
}

function isRuleStatus(value: unknown): value is RuleStatus {
  return typeof value === "string" && (RULE_STATUSES as readonly string[]).includes(value);
}

/** A stored snapshot's match definition, if it is one this view understands. */
function snapshotMatch(snapshot: Record<string, unknown>): { match: MatchSpec; exclusions: Exclusions } | null {
  const match = snapshot.match as Partial<MatchSpec> | undefined;
  if (!match || typeof match !== "object") return null;
  const ok =
    (match.kind === "combo" && Array.isArray(match.actions) && Array.isArray(match.objects) && typeof match.window === "number") ||
    (match.kind === "terms" && Array.isArray(match.terms)) ||
    (match.kind === "regex" && typeof match.pattern === "string");
  if (!ok) return null;
  const raw = snapshot.exclusions as Exclusions | undefined;
  const exclusions: Exclusions =
    raw && typeof raw === "object"
      ? {
          terms: Array.isArray(raw.terms) ? raw.terms : undefined,
          patterns: Array.isArray(raw.patterns) ? raw.patterns : undefined,
        }
      : {};
  return { match: match as MatchSpec, exclusions };
}

type Pending =
  | { kind: "delete" }
  | { kind: "restore" }
  | { kind: "adopt" }
  | { kind: "rollback"; revision: number };

const CONFIRM_KEYS: Record<Pending["kind"], { title: MessageKey; body: MessageKey; confirm: MessageKey }> = {
  delete: {
    title: "operations.requestModeration.rules.confirm.deleteTitle",
    body: "operations.requestModeration.rules.confirm.deleteBody",
    confirm: "common.delete",
  },
  restore: {
    title: "operations.requestModeration.rules.confirm.restoreTitle",
    body: "operations.requestModeration.rules.confirm.restoreBody",
    confirm: "operations.requestModeration.rules.restoreDefault",
  },
  adopt: {
    title: "operations.requestModeration.rules.confirm.adoptTitle",
    body: "operations.requestModeration.rules.confirm.adoptBody",
    confirm: "operations.requestModeration.rules.adoptUpdate",
  },
  rollback: {
    title: "operations.requestModeration.rules.confirm.rollbackTitle",
    body: "operations.requestModeration.rules.confirm.rollbackBody",
    confirm: "common.rollback",
  },
};

/** The expanded part of a rule row: definition, statistics, status and the less common actions. */
export function RuleDetails({
  rule,
  onSaved,
  onDeleted,
  onStale,
  onEdit,
}: {
  rule: ModerationRule;
  onSaved: (rule: ModerationRule) => void;
  onDeleted: () => void;
  /** A 409: the list is out of date and should be fetched again. */
  onStale: () => void;
  onEdit: () => void;
}) {
  const { t } = useLocaleText();
  const errorText = useModerationErrorText();
  const baseId = React.useId();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [pending, setPending] = React.useState<Pending | null>(null);
  const [showRevisions, setShowRevisions] = React.useState(false);
  const [revisionsNonce, setRevisionsNonce] = React.useState(0);
  const stats = rule.stats;

  const run = async (label: string, action: () => Promise<void>, success?: string) => {
    if (busy) return;
    setBusy(label);
    setError("");
    setNotice("");
    try {
      await action();
      if (success) setNotice(success);
      setRevisionsNonce((value) => value + 1);
    } catch (cause) {
      setError(errorText(cause));
      if (isConflict(cause)) onStale();
    } finally {
      setBusy(null);
      setPending(null);
    }
  };

  const changeStatus = (status: RuleStatus) =>
    void run(
      "status",
      async () => onSaved(await setModerationRuleStatus(rule.id, rule.revision, status)),
      t("operations.requestModeration.rules.notice.status", { status: t(`moderation.status.${status}`) }),
    );

  const confirmPending = () => {
    if (!pending) return;
    if (pending.kind === "delete") {
      void run("delete", async () => {
        await deleteModerationRule(rule.id, rule.revision);
        onDeleted();
      });
    } else if (pending.kind === "restore") {
      void run("restore", async () => onSaved(await restoreModerationRuleDefault(rule.id, rule.revision)), t("operations.requestModeration.rules.notice.restored"));
    } else if (pending.kind === "adopt") {
      void run("adopt", async () => onSaved(await adoptModerationRuleBuiltin(rule.id, rule.revision)), t("operations.requestModeration.rules.notice.adopted"));
    } else {
      const target = pending.revision;
      void run(
        "rollback",
        async () => onSaved(await rollbackModerationRule(rule.id, rule.revision, target)),
        t("operations.requestModeration.rules.notice.rolledBack", { revision: target }),
      );
    }
  };

  const confirmKeys = pending ? CONFIRM_KEYS[pending.kind] : null;

  return (
    <div className="grid min-w-0 gap-4">
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <div className="grid min-w-0 content-start gap-2">
          <MatchSummary match={rule.match} exclusions={rule.exclusions} />
          {rule.note ? <p className="whitespace-pre-wrap break-words text-xs text-slate-600 [overflow-wrap:anywhere]">{rule.note}</p> : null}
          {rule.builtinModified && rule.shipped ? (
            <details className="group grid gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2">
              <summary className="cursor-pointer text-xs font-medium text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary">
                {rule.builtinUpdate
                  ? t("operations.requestModeration.rules.shippedNew", { revision: rule.shipped.revision })
                  : t("operations.requestModeration.rules.shipped")}
              </summary>
              <div className="mt-2 grid gap-1">
                <p className="text-xs text-slate-600">
                  {rule.shipped.name} · {t(`moderation.tier.${rule.shipped.tier}`)}
                </p>
                <MatchSummary match={rule.shipped.match} exclusions={rule.shipped.exclusions} />
              </div>
            </details>
          ) : null}
        </div>
        <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] content-start gap-x-3 gap-y-1 text-xs">
          <dt className="text-slate-400">{t("operations.requestModeration.rules.stats.hits")}</dt>
          <dd className="tabular-nums text-slate-700">
            {t("operations.requestModeration.rules.stats.window", { d7: stats?.hits7d ?? 0, d30: stats?.hits30d ?? 0 })}
          </dd>
          <dt className="text-slate-400">{t("operations.requestModeration.rules.stats.blocks")}</dt>
          <dd className="tabular-nums text-slate-700">
            {t("operations.requestModeration.rules.stats.window", { d7: stats?.blocks7d ?? 0, d30: stats?.blocks30d ?? 0 })}
          </dd>
          <dt className="text-slate-400">{t("operations.requestModeration.rules.stats.events")}</dt>
          <dd className="tabular-nums text-slate-700">{stats?.events30d ?? 0}</dd>
          <dt className="text-slate-400">{t("operations.requestModeration.rules.stats.revoked")}</dt>
          <dd className="tabular-nums text-slate-700">
            {t("operations.requestModeration.rules.stats.revokedValue", { count: stats?.revoked30d ?? 0, rate: Math.round(rule.revokeRate) })}
          </dd>
          <dt className="text-slate-400">{t("operations.requestModeration.rules.stats.appeals")}</dt>
          <dd className="tabular-nums text-slate-700">{stats?.appeals30d ?? 0}</dd>
          <dt className="text-slate-400">{t("operations.requestModeration.rules.field.revision")}</dt>
          <dd className="tabular-nums text-slate-700">{rule.revision}</dd>
          {rule.source ? (
            <>
              <dt className="text-slate-400">{t("operations.requestModeration.rules.field.source")}</dt>
              <dd className="break-all font-mono text-[11px] text-slate-600">{rule.source}</dd>
            </>
          ) : null}
        </dl>
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span id={`${baseId}-status`} className="text-xs font-semibold text-slate-700">
          {t("operations.requestModeration.rules.field.status")}
        </span>
        <RadioTabs
          value={rule.status}
          ariaLabelledby={`${baseId}-status`}
          disabled={!!busy}
          onSelect={(status) => {
            if (status !== rule.status) changeStatus(status);
          }}
          options={RULE_STATUSES.map((status) => ({ value: status, label: t(`moderation.status.${status}`) }))}
        />
        {busy === "status" ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none text-slate-400" /> : null}
      </div>
      <p className="-mt-2 text-xs text-slate-500">{t(`operations.requestModeration.rules.statusHelp.${rule.status}`)}</p>

      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" className="h-9" isDisabled={!!busy} onPress={onEdit}>
          {t("common.edit")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-9"
          aria-expanded={showRevisions}
          aria-controls={`${baseId}-revisions`}
          onPress={() => setShowRevisions((open) => !open)}
        >
          <History className="h-4 w-4" />
          {showRevisions ? t("operations.requestModeration.rules.revisions.hide") : t("operations.requestModeration.rules.revisions.show")}
        </Button>
        {rule.builtinUpdate ? (
          <Button size="sm" variant="outline" className="h-9" isDisabled={!!busy} onPress={() => setPending({ kind: "adopt" })}>
            <ArrowDownToLine className="h-4 w-4" />
            {t("operations.requestModeration.rules.adoptUpdate")}
          </Button>
        ) : null}
        {rule.builtinModified ? (
          <Button size="sm" variant="outline" className="h-9" isDisabled={!!busy} onPress={() => setPending({ kind: "restore" })}>
            <RotateCcw className="h-4 w-4" />
            {t("operations.requestModeration.rules.restoreDefault")}
          </Button>
        ) : null}
        {rule.builtin ? (
          <span className="text-xs text-slate-400">{t("operations.requestModeration.rules.builtinNoDelete")}</span>
        ) : (
          <Button size="sm" variant="ghost" className="h-9 text-rose-700 hover:text-rose-800" isDisabled={!!busy} onPress={() => setPending({ kind: "delete" })}>
            <Trash2 className="h-4 w-4" />
            {t("common.delete")}
          </Button>
        )}
      </div>

      <Feedback error={error} notice={notice} />

      {showRevisions ? (
        <div id={`${baseId}-revisions`}>
          <RuleRevisions
            key={revisionsNonce}
            rule={rule}
            busy={!!busy}
            onRollback={(revision) => setPending({ kind: "rollback", revision })}
          />
        </div>
      ) : null}

      <ConfirmAlertDialog
        open={!!pending}
        tone="primary"
        title={confirmKeys ? t(confirmKeys.title, { name: rule.name }) : ""}
        description={
          confirmKeys ? (
            <span>
              {t(confirmKeys.body, { name: rule.name, revision: pending?.kind === "rollback" ? pending.revision : rule.revision })}
            </span>
          ) : null
        }
        confirmLabel={confirmKeys ? t(confirmKeys.confirm) : ""}
        cancelLabel={t("common.cancel")}
        busy={!!busy}
        onConfirm={confirmPending}
        onOpenChange={(open) => {
          if (!open && !busy) setPending(null);
        }}
      />
    </div>
  );
}

function RuleRevisions({ rule, busy, onRollback }: { rule: ModerationRule; busy: boolean; onRollback: (revision: number) => void }) {
  const { t, locale } = useLocaleText();
  const errorText = useModerationErrorText();
  const headingId = React.useId();
  const [items, setItems] = React.useState<RuleRevision[] | null>(null);
  const [error, setError] = React.useState("");
  const [open, setOpen] = React.useState<number | null>(null);

  const load = React.useCallback(async () => {
    try {
      const response = await listModerationRuleRevisions(rule.id);
      setItems(response.items);
      setError("");
    } catch (cause) {
      setError(errorText(cause));
    }
  }, [errorText, rule.id]);

  React.useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="grid min-w-0 gap-2" aria-labelledby={headingId}>
      <SectionHeading id={headingId} count={items?.length}>
        {t("operations.requestModeration.rules.revisions.heading")}
      </SectionHeading>
      {error ? (
        <div className="flex flex-wrap items-center gap-2">
          <Feedback error={error} />
          <Button size="sm" variant="outline" className="h-9" onPress={() => void load()}>
            {t("common.retry")}
          </Button>
        </div>
      ) : !items ? (
        <p className="flex items-center gap-2 text-xs text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
          {t("common.loading")}
        </p>
      ) : !items.length ? (
        <p className={EMPTY_STATE_CLASS}>{t("operations.requestModeration.rules.revisions.empty")}</p>
      ) : (
        <ol className="grid min-w-0 divide-y divide-slate-100 rounded-md border border-slate-200 bg-white text-xs">
          {items.map((item) => {
            const definition = snapshotMatch(item.snapshot);
            const current = item.revision === rule.revision;
            const snapshotStatus = item.snapshot.status;
            const name = typeof item.snapshot.name === "string" ? item.snapshot.name : "";
            const tier = item.snapshot.tier === "strict" || item.snapshot.tier === "signal" ? item.snapshot.tier : null;
            const expanded = open === item.revision;
            return (
              <li key={`${item.revision}-${item.createdMs}`} className="grid min-w-0 gap-1.5 px-3 py-2">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-medium tabular-nums text-slate-800">
                    {t("operations.requestModeration.rules.revisionValue", { revision: item.revision })}
                  </span>
                  <span className="text-slate-600">
                    {isRevisionAction(item.action) ? t(`operations.requestModeration.rules.revisions.action.${item.action}`) : item.action}
                  </span>
                  {current ? <span className="text-emerald-700">{t("operations.requestModeration.rules.revisions.current")}</span> : null}
                  <span className="text-slate-400">
                    {item.actor || t("operations.requestModeration.rules.system")} · {formatMs(item.createdMs, locale)}
                  </span>
                  <span className="ml-auto flex shrink-0 items-center gap-1">
                    {definition ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-9"
                        aria-expanded={expanded}
                        onPress={() => setOpen(expanded ? null : item.revision)}
                      >
                        {expanded ? t("operations.requestModeration.rules.revisions.hideDefinition") : t("operations.requestModeration.rules.revisions.showDefinition")}
                      </Button>
                    ) : null}
                    {definition && !current ? (
                      <Button size="sm" variant="outline" className="h-9" isDisabled={busy} onPress={() => onRollback(item.revision)}>
                        <Undo2 className="h-4 w-4" />
                        {t("common.rollback")}
                      </Button>
                    ) : null}
                  </span>
                </div>
                {name || tier || isRuleStatus(snapshotStatus) ? (
                  <p className="min-w-0 truncate text-slate-500">
                    {[name, tier ? t(`moderation.tier.${tier}`) : "", isRuleStatus(snapshotStatus) ? t(`moderation.status.${snapshotStatus}`) : ""]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                ) : null}
                {expanded && definition ? (
                  <MatchSummary className={cn("rounded-md bg-slate-50 px-2.5 py-2")} match={definition.match} exclusions={definition.exclusions} />
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
      <p className="text-[11px] text-slate-400">{t("operations.requestModeration.rules.revisions.rollbackHelp")}</p>
    </section>
  );
}
