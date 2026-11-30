"use client";

// Agent layers in the Model Hub (plan §6.2, §6.4, §8). Dashboard rules: quiet
// h-9 controls, slate-100 chips with a sky-100/sky-800 selected fill, plain
// uppercase headings, no pills and no blue button fills.
import { Button } from "@heroui/react";
import { ArrowUpRight, ChevronDown, CircleDot, Copy } from "lucide-react";
import * as React from "react";
import { agentAccessSnippets, type AgentAccessNote, type AgentAccessSnippet } from "@/lib/agent-access";
import type { MessageKey } from "@/lib/i18n";
import {
  AGENT_DISPLAY_NAMES,
  DEFAULT_MODEL_ROUTING_LAYER,
  MODEL_ROUTING_LAYERS,
  isWildcardModel,
  type DraftAgentLayer,
  type DraftModelRoute,
  type ModelRoutingLayer,
  type ModelRoutingLayerSetting,
} from "@/lib/model-routing";
import type { AgentKey, DetectionMode, UserModelRoutingShare } from "@/lib/types";
import { cn } from "@/lib/utils";

type Translate = (key: MessageKey, values?: Record<string, string | number>) => string;

const chip = (on: boolean) => cn(
  "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:pointer-events-none disabled:opacity-50",
  on ? "bg-sky-100 font-semibold text-sky-800" : "bg-slate-100 font-medium text-slate-600 hover:bg-slate-200 hover:text-slate-900",
);
const heading = "shrink-0 whitespace-nowrap text-xs font-semibold uppercase tracking-wide text-slate-500";

export function modelHubLayerName(layer: ModelRoutingLayer, t: Translate) {
  return layer === DEFAULT_MODEL_ROUTING_LAYER ? t("modelHub.agent.layer.default") : AGENT_DISPLAY_NAMES[layer];
}

export function modelHubLayerTabId(layer: ModelRoutingLayer) {
  return `model-hub-layer-${layer}`;
}

/** `默认通用 | Claude Code | … | pi`: which layer the editor below shows. */
export function ModelHubLayerTabs({ value, onChange, defaultCount, layers, recent, t }: {
  value: ModelRoutingLayer;
  onChange: (layer: ModelRoutingLayer) => void;
  defaultCount: number;
  layers: DraftAgentLayer[];
  /** Recent traffic per Agent, from the live traffic window. */
  recent: Partial<Record<AgentKey, number>>;
  t: Translate;
}) {
  const refs = React.useRef(new Map<ModelRoutingLayer, HTMLButtonElement>());
  const move = (event: React.KeyboardEvent, index: number) => {
    const last = MODEL_ROUTING_LAYERS.length - 1;
    const next = event.key === "ArrowRight" ? (index === last ? 0 : index + 1)
      : event.key === "ArrowLeft" ? (index === 0 ? last : index - 1)
        : event.key === "Home" ? 0 : event.key === "End" ? last : null;
    if (next == null) return;
    event.preventDefault();
    const layer = MODEL_ROUTING_LAYERS[next];
    onChange(layer);
    refs.current.get(layer)?.focus();
  };
  return (
    <div role="tablist" aria-label={t("modelHub.agent.layer.tabs")}
      className="flex min-w-0 items-center gap-1 overflow-x-auto">
      {MODEL_ROUTING_LAYERS.map((layer, index) => {
        const on = layer === value;
        const agent = layer === DEFAULT_MODEL_ROUTING_LAYER ? null : layers.find(item => item.agentKey === layer);
        const count = layer === DEFAULT_MODEL_ROUTING_LAYER ? defaultCount : agent?.routes.length || 0;
        const recentCount = layer === DEFAULT_MODEL_ROUTING_LAYER ? 0 : recent[layer] || 0;
        const off = !!agent && !agent.enabled;
        const name = modelHubLayerName(layer, t);
        return (
          <button key={layer} id={modelHubLayerTabId(layer)} type="button" role="tab" aria-selected={on}
            tabIndex={on ? 0 : -1} ref={node => { if (node) refs.current.set(layer, node); else refs.current.delete(layer); }}
            title={[name, off ? t("modelHub.agent.layer.disabled") : "", recentCount ? t("modelHub.agent.layer.recent", { count: recentCount }) : ""]
              .filter(Boolean).join(" · ")}
            className={cn(chip(on), off && !on && "text-slate-400")}
            onClick={() => onChange(layer)} onKeyDown={event => move(event, index)}>
            <span className="whitespace-nowrap">{name}</span>
            {count ? <span className={cn("tabular-nums", on ? "text-sky-600" : "text-slate-400")}>{count}</span> : null}
            {off ? <span className="sr-only">{t("modelHub.agent.layer.disabled")}</span> : null}
            {recentCount ? <span className={cn("inline-flex items-center gap-1 text-[11px] tabular-nums", on ? "text-sky-700" : "text-slate-500")}>
              <span className="size-1.5 shrink-0 rounded-full bg-sky-500" aria-hidden />
              <span aria-hidden>{recentCount}</span>
              <span className="sr-only">{t("modelHub.agent.layer.recent", { count: recentCount })}</span>
            </span> : null}
          </button>
        );
      })}
    </div>
  );
}

/** 启用 / 只用本层规则 for one Agent layer, plus what its state means. */
export function ModelHubAgentToolbar({ layer, protocols, detectionMode, disabled, onSetting, t }: {
  layer: DraftAgentLayer;
  /** Translated names of the protocols this Agent speaks. */
  protocols: string[];
  detectionMode: DetectionMode | null;
  disabled: boolean;
  onSetting: (setting: ModelRoutingLayerSetting, value: boolean) => void;
  t: Translate;
}) {
  const agent = AGENT_DISPLAY_NAMES[layer.agentKey];
  const toggle = (setting: ModelRoutingLayerSetting, label: MessageKey, title: MessageKey) => {
    const on = layer[setting];
    return (
      <button type="button" aria-pressed={on} disabled={disabled} title={t(title, { agent })} className={chip(on)}
        onClick={() => onSetting(setting, !on)}>
        <CircleDot className={cn("h-3.5 w-3.5", on ? "text-sky-600" : "text-slate-400")} aria-hidden />
        <span className="whitespace-nowrap">{t(label)}</span>
      </button>
    );
  };
  return (
    <div className="grid min-w-0 gap-1.5">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h3 className={heading}>{t("modelHub.agent.toolbar.heading", { agent })}</h3>
        {toggle("enabled", "modelHub.agent.toolbar.enabled", "modelHub.agent.toolbar.enabledTitle")}
        {toggle("strict", "modelHub.agent.toolbar.strict", "modelHub.agent.toolbar.strictTitle")}
        <p className="min-w-0 text-xs text-slate-500">{t("modelHub.agent.toolbar.protocols", { agent, protocols: protocols.join(t("modelHub.agent.toolbar.protocolSeparator")) })}</p>
      </div>
      {!layer.enabled ? <p role="status" className="text-xs text-slate-500">{t("modelHub.agent.toolbar.disabledNote", { agent })}</p>
        : layer.strict ? <p role="status" className="text-xs text-amber-700">{t("modelHub.agent.toolbar.strictNote", { agent })}</p> : null}
      {detectionMode && detectionMode !== "route" ? <p className="text-xs text-slate-500">
        {t(detectionMode === "off" ? "modelHub.agent.detection.off" : "modelHub.agent.detection.observe")}
      </p> : null}
    </div>
  );
}

/** Shown in an Agent layer whose current protocol has no rules of its own. */
export function ModelHubLayerEmpty({ agentKey, rejects, t }: { agentKey: AgentKey; rejects: boolean; t: Translate }) {
  const agent = AGENT_DISPLAY_NAMES[agentKey];
  return (
    <div className="rounded-md border border-dashed border-slate-200 px-4 py-10 text-center text-sm text-slate-500">
      <p>{t(rejects ? "modelHub.agent.empty.strict" : "modelHub.agent.empty.inherit", { agent })}</p>
      {rejects ? <p className="mt-1 text-xs text-amber-700">{t("modelHub.agent.empty.strictHint")}</p> : null}
    </div>
  );
}

/** Read-only default-layer rules that also apply to this Agent (plan §6.2). */
export function ModelHubInheritedRoutes({ agentKey, routes, shares, onOpen, t }: {
  agentKey: AgentKey;
  routes: DraftModelRoute[];
  shares: UserModelRoutingShare[];
  onOpen: (route: DraftModelRoute) => void;
  t: Translate;
}) {
  if (!routes.length) return null;
  const id = `model-hub-inherited-${agentKey}`;
  const shareName = (shareId: string) => shares.find(share => share.shareId === shareId)?.subdomain || shareId;
  return (
    <section className="grid min-w-0 gap-2 border-t border-slate-200 pt-5" aria-labelledby={id}>
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 id={id} className={heading}>
          {t("modelHub.agent.inherited.title")}
          <span className="ml-1.5 tabular-nums text-slate-400">{routes.length}</span>
        </h3>
        <p className="min-w-0 text-xs text-slate-500">{t("modelHub.agent.inherited.hint", { agent: AGENT_DISPLAY_NAMES[agentKey] })}</p>
      </div>
      <ul className="grid min-w-0 gap-1.5">
        {routes.map(route => {
          const backups = route.candidates?.length || 0;
          const model = isWildcardModel(route.requestedModel) ? t("modelHub.agent.inherited.wildcard") : route.requestedModel;
          return (
            <li key={route.clientId}>
              <button type="button" onClick={() => onOpen(route)}
                aria-label={t("modelHub.agent.inherited.open", { model })}
                className="group flex min-h-9 w-full min-w-0 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-left text-xs shadow-sm transition-colors hover:border-slate-300 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
                <span className={cn("min-w-0 truncate text-slate-900", !isWildcardModel(route.requestedModel) && "font-mono")}>{model}</span>
                <span className="min-w-0 flex-1 truncate text-slate-500">
                  → {shareName(route.targetShareId)}{backups ? ` · ${t("modelHub.agent.inherited.backups", { count: backups })}` : ""}
                </span>
                <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const NOTE_KEYS: Record<AgentAccessNote, MessageKey> = {
  noVersion: "modelHub.agent.access.note.noVersion",
  noVersionPi: "modelHub.agent.access.note.noVersionPi",
  v1beta: "modelHub.agent.access.note.v1beta",
  httpsOnly: "modelHub.agent.access.note.httpsOnly",
  agyGeminiSettings: "modelHub.agent.access.note.agyGeminiSettings",
};

/** Copyable configs that send this Agent's requests to its layer (plan §8). */
export function ModelHubAgentAccess({ agentKey, apiBaseUrl, onCopy, t }: {
  agentKey: AgentKey;
  apiBaseUrl: string;
  onCopy: (value: string) => void;
  t: Translate;
}) {
  const snippets = React.useMemo(() => agentAccessSnippets(agentKey, apiBaseUrl), [agentKey, apiBaseUrl]);
  if (!snippets.length) return null;
  const id = `model-hub-access-${agentKey}`;
  return (
    <section className="grid min-w-0 gap-2 border-t border-slate-200 pt-5" aria-labelledby={id}>
      <details className="group min-w-0">
        <summary className="flex min-h-9 cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
          <h3 id={id} className={heading}>{t("modelHub.agent.access.title")}</h3>
          <span className="min-w-0 flex-1 text-xs text-slate-500">{t("modelHub.agent.access.hint", { agent: AGENT_DISPLAY_NAMES[agentKey] })}</span>
          <ChevronDown className="h-4 w-4 shrink-0 text-slate-400 transition-transform duration-200 group-open:rotate-180" aria-hidden />
        </summary>
        <ul className="grid min-w-0 gap-3 pt-3">
          {snippets.map(snippet => <AccessSnippet key={snippet.id} snippet={snippet} onCopy={onCopy} t={t} />)}
        </ul>
      </details>
    </section>
  );
}

function AccessSnippet({ snippet, onCopy, t }: { snippet: AgentAccessSnippet; onCopy: (value: string) => void; t: Translate }) {
  return (
    <li className="grid min-w-0 gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-sm font-semibold tracking-[-0.01em] text-slate-900">{snippet.variant}</span>
        <span className={cn("text-xs", snippet.form === "path" ? "text-sky-700" : "text-slate-500")}>
          {t(snippet.form === "path" ? "modelHub.agent.access.form.path" : "modelHub.agent.access.form.header")}
        </span>
        <span className="min-w-0 flex-1 truncate text-xs text-slate-400">{snippet.file || t("modelHub.agent.access.shell")}</span>
        <Button size="sm" variant="outline" className="h-9 shrink-0" onClick={() => onCopy(snippet.code)}
          aria-label={t("modelHub.agent.access.copy", { variant: snippet.variant })}>
          <Copy className="h-3.5 w-3.5" aria-hidden />{t("common.copy")}
        </Button>
      </div>
      <p className="min-w-0 break-all text-xs text-slate-500">
        {t("modelHub.agent.access.baseUrl")} <code className="font-mono text-slate-900">{snippet.baseUrl}</code>
      </p>
      {snippet.notes.map(note => <p key={note} className={cn("text-xs", note === "noVersion" || note === "noVersionPi" ? "text-amber-700" : "text-slate-500")}>
        {t(NOTE_KEYS[note])}
      </p>)}
      <pre className="max-h-72 min-w-0 overflow-auto whitespace-pre rounded-lg bg-slate-50 p-3 font-mono text-[12px] leading-5 text-slate-900">{snippet.code}</pre>
    </li>
  );
}
