"use client";

// Hallmark · component: test drawer · modern-minimal · existing Router tokens
// Pre-emit critique: P4 H4 E4 S5 R5 V4. No automatic requests or retries.
import * as React from "react";
import { Button, Drawer } from "@heroui/react";
import { CircleDot, Loader2 } from "lucide-react";
import { CompactSelect } from "@/components/common/compact-select";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { resolveUserModelRouting, testUserModelRouting } from "@/lib/api";
import {
  AGENT_DISPLAY_NAMES, DEFAULT_MODEL_ROUTING_LAYER, MODEL_ROUTING_LAYERS, buildUnifiedModelCurl, isModelRoutingLayer,
  isWildcardModel, modelRoutingErrorMessageKey, type ModelRoutingLayer,
} from "@/lib/model-routing";
import { ModelRoutingTestSession } from "@/lib/model-routing-test-session";
import type { MessageKey } from "@/lib/i18n";
import type { ModelRoutingApp, ModelRoutingResolveResponse, UserModelRoutingResponse } from "@/lib/types";
import { cn } from "@/lib/utils";

type Translate = ReturnType<typeof useLocaleText>["t"];
type ResolveState = { running: boolean; result: ModelRoutingResolveResponse | null; error: string };
const RESOLVE_IDLE: ResolveState = { running: false, result: null, error: "" };

function layerName(layer: ModelRoutingLayer, t: Translate) {
  return layer === DEFAULT_MODEL_ROUTING_LAYER ? t("modelHub.agent.layer.default") : AGENT_DISPLAY_NAMES[layer];
}

function errorText(cause: unknown, t: Translate) {
  const error = cause as { code?: string; details?: Record<string, unknown> } | null;
  const key = modelRoutingErrorMessageKey(error?.code, error?.details);
  return key ? t(key) : cause instanceof Error ? cause.message : String(cause);
}

/** `layer` is the Agent layer open in the hub; the Agent choice and the dry run
 * appear only for Routers that return `agentLayers`. */
export function ModelHubTestDrawer({ open, onOpenChange, actorKey, app, profile, disabled, model, onModel, onComplete,
  layer = DEFAULT_MODEL_ROUTING_LAYER }: {
  open: boolean; onOpenChange: (open: boolean) => void; actorKey: string; app: ModelRoutingApp;
  profile: UserModelRoutingResponse | null; disabled: boolean; model: string; onModel: (model: string) => void; onComplete: () => Promise<void>;
  layer?: ModelRoutingLayer;
}) {
  const { t } = useLocaleText();
  const layered = !!profile?.agentLayers;
  const [agent, setAgent] = React.useState<ModelRoutingLayer>(layer);
  const [dryRun, setDryRun] = React.useState(false);
  const [resolve, setResolve] = React.useState<ResolveState>(RESOLVE_IDLE);
  const resolveSequence = React.useRef(0);
  // Each opening starts from the layer being edited.
  React.useEffect(() => { if (open) setAgent(layer); }, [open, layer]);
  React.useEffect(() => { if (!layered) setDryRun(false); }, [layered]);
  React.useEffect(() => {
    resolveSequence.current++;
    setResolve(RESOLVE_IDLE);
  }, [actorKey, app, model, agent, dryRun, profile?.revision, disabled, open]);
  const agentKey = layered && agent !== DEFAULT_MODEL_ROUTING_LAYER ? agent : null;
  const runResolve = async () => {
    const sequence = ++resolveSequence.current;
    setResolve({ running: true, result: null, error: "" });
    try {
      const result = await resolveUserModelRouting({ agentKey, appType: app, model: model.trim() });
      if (sequence === resolveSequence.current) setResolve({ running: false, result, error: "" });
    } catch (error) {
      if (sequence === resolveSequence.current) setResolve({ running: false, result: null, error: errorText(error, t) });
    }
  };
  const session = React.useMemo(() => new ModelRoutingTestSession(testUserModelRouting), [actorKey]);
  const state = React.useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const [mode, setMode] = React.useState<"primary" | "saved_route">("primary");
  React.useEffect(() => { session.start(); return () => session.stop(); }, [session]);
  React.useEffect(() => { session.invalidate(); }, [session, app, model, profile?.revision, disabled, open, agent]);
  const supportsDiagnostic = !!profile?.testCapabilities?.savedRoute && !!profile.testCapabilities.revisionCheck;
  const unavailable = mode === "saved_route" && !supportsDiagnostic;
  React.useEffect(() => {
    if (!supportsDiagnostic && mode === "saved_route") { session.invalidate(); setMode("primary"); }
  }, [supportsDiagnostic, mode, session]);
  const [copied, setCopied] = React.useState(false);
  const curl = buildUnifiedModelCurl(profile?.apiBaseUrl || "https://api.example.test", "", { appType: app, requestedModel: model });
  const running = state.running || resolve.running;
  const toggle = (on: boolean) => cn(
    "inline-flex h-11 w-fit shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50",
    on ? "bg-sky-100 font-semibold text-sky-800" : "bg-slate-100 font-medium text-slate-600 hover:bg-slate-200 hover:text-slate-900",
  );
  return <Drawer.Backdrop isOpen={open} onOpenChange={onOpenChange}>
    <Drawer.Content placement="right"><Drawer.Dialog className="w-full max-w-2xl bg-card text-foreground">
      <Drawer.CloseTrigger className="!h-11 !w-11 !bg-secondary !text-foreground" />
      <Drawer.Header><Drawer.Heading className="pr-12 text-base">{t("modelHub.test.title")}</Drawer.Heading></Drawer.Header>
      <Drawer.Body className="grid min-w-0 content-start gap-4 overflow-y-auto pb-6">
        <p className="text-sm leading-relaxed text-muted-foreground">{t("modelHub.test.scope")}</p>
        {layered ? <div className="grid min-w-0 gap-2 text-sm">
          <span>{t("modelHub.agent.test.agent")}</span>
          <CompactSelect value={agent} options={MODEL_ROUTING_LAYERS.map(item => ({
            value: item, label: item === DEFAULT_MODEL_ROUTING_LAYER ? t("modelHub.agent.test.noAgent") : AGENT_DISPLAY_NAMES[item],
          }))} onChange={value => { if (isModelRoutingLayer(value)) setAgent(value); }} disabled={running}
            ariaLabel={t("modelHub.agent.test.agent")} triggerClassName="h-11 w-full" />
          <button type="button" aria-pressed={dryRun} disabled={running} className={toggle(dryRun)} onClick={() => setDryRun(value => !value)}>
            <CircleDot className={cn("h-3.5 w-3.5", dryRun ? "text-sky-600" : "text-slate-400")} aria-hidden />
            {t("modelHub.agent.test.dryRun")}
          </button>
          <p className="text-xs text-slate-500">{t(dryRun ? "modelHub.agent.test.dryRunHint" : "modelHub.agent.test.liveHint")}</p>
        </div> : null}
        {supportsDiagnostic && !dryRun ? <CompactSelect value={mode} options={[
          { value: "primary", label: t("modelHub.test.primary") }, { value: "saved_route", label: t("modelHub.test.savedRoute") },
        ]} onChange={value => { session.invalidate(); setMode(value as typeof mode); }} disabled={running}
          ariaLabel={t("modelHub.test.title")} triggerClassName="h-11 w-full" /> : null}
        {disabled ? <p className="text-sm text-amber-800" role="status">{t("modelHub.test.saveFirst")}</p> : null}
        {unavailable && !dryRun ? <p role="status" className="text-sm text-amber-800">{t("modelHub.test.capabilityMissing")}</p> : null}
        <label className="grid min-w-0 gap-2 text-sm">{t("modelHub.test.model")}
          <input value={model} disabled={running} onChange={event => { session.invalidate(); onModel(Array.from(event.target.value).slice(0, 200).join("")); }}
            className="h-11 min-w-0 rounded border border-input bg-card px-3 hover:bg-secondary focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50" />
        </label>
        {dryRun ? <Button className="min-h-11 whitespace-nowrap" isDisabled={disabled || !profile || !model.trim() || isWildcardModel(model) || running}
          onClick={() => void runResolve()}>
          {resolve.running ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> : null}
          {t(resolve.running ? "modelHub.agent.test.resolving" : "modelHub.agent.test.resolve")}
        </Button> : <Button className="min-h-11 whitespace-nowrap" isDisabled={disabled || unavailable || !profile || !model.trim() || isWildcardModel(model) || running}
          onClick={() => profile && void session.run(profile, app, model, mode, agentKey).then(onComplete)}>
          {state.running ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> : null}
          {t(state.running ? "modelHub.test.running" : "modelHub.test.run")}
        </Button>}
        {resolve.error ? <p role="alert" className="text-sm text-danger">{resolve.error}</p> : null}
        {resolve.result ? <ResolveResult result={resolve.result} profile={profile} t={t} /> : null}
        <details className="min-w-0"><summary className="min-h-11 cursor-pointer py-3 text-sm focus-visible:outline-2 focus-visible:outline-ring">{t("modelHub.test.curl")}</summary>
          <Button variant="outline" className="min-h-11" onClick={() => void navigator.clipboard.writeText(curl).then(() => setCopied(true), () => setCopied(false))}>{t(copied ? "account.apiKeys.copied" : "common.copy")}</Button>
          <pre className="max-h-60 max-w-full overflow-auto whitespace-pre-wrap break-all py-3 text-xs">{curl}</pre>
        </details>
        {state.error ? <div role="alert" className="text-sm text-danger">
          <p>{state.error === "capability_missing" ? t("modelHub.test.capabilityMissing") : state.error === "snapshot_mismatch" ? t("modelHub.test.snapshotMismatch") : state.error === "invalidated" ? t("modelHub.test.invalidated") : state.error}</p>
          {state.unknown ? <p className="pt-2">{t("modelHub.test.unknown")}</p> : null}
        </div> : null}
        {state.result ? <div className="grid min-w-0 gap-3 text-sm" role="status">
          <p className={state.result.success ? "text-emerald-800" : "text-danger"}>{state.result.response ? `HTTP ${state.result.response.statusCode} · ${state.result.durationMs} ms` : state.result.error}</p>
          <p>{state.result.revision == null ? t("modelHub.test.revisionUnknown") : t("modelHub.test.revision", { revision: state.result.revision })}</p>
          {layered && state.result.matchedLayer ? <p className="text-xs text-slate-500">
            {t("modelHub.agent.test.matchedLayer", {
              layer: layerName(state.result.matchedLayer === "agent" && state.result.agentKey ? state.result.agentKey : DEFAULT_MODEL_ROUTING_LAYER, t),
            })}{state.result.inherited ? ` · ${t("modelHub.agent.resolve.inherited")}` : ""}
          </p> : null}
          {state.result.bodyState ? <p>{t(`modelHub.test.body.${state.result.bodyState}`)}</p> : null}
          {state.result.attempts ? <details><summary className="min-h-11 cursor-pointer py-3 focus-visible:outline-2 focus-visible:outline-ring">{t("modelHub.test.attempts")}</summary>
            <ol className="grid gap-2">{state.result.attempts.map((attempt, index) => <li key={index} className="break-words [overflow-wrap:anywhere]">
              {attempt.position + 1}. {profile?.eligibleShares.find(share => share.shareId === attempt.targetShareId)?.subdomain || attempt.targetShareId} · {t(`modelHub.attempt.${attempt.outcome}`)}{attempt.statusCode ? ` · HTTP ${attempt.statusCode}` : ""}
            </li>)}</ol></details> : null}
          {state.result.response ? <details className="min-w-0"><summary className="min-h-11 cursor-pointer py-3 focus-visible:outline-2 focus-visible:outline-ring">{t("modelHub.test.response")}</summary>
            <pre className="max-h-96 max-w-full overflow-auto whitespace-pre-wrap break-all text-xs">{state.result.response.bodyText}</pre>
          </details> : null}
        </div> : null}
      </Drawer.Body>
    </Drawer.Dialog></Drawer.Content>
  </Drawer.Backdrop>;
}

const CANDIDATE_STATUS_KEYS: Record<ModelRoutingResolveResponse["candidates"][number]["status"], MessageKey> = {
  eligible: "modelHub.agent.resolve.status.eligible",
  offline: "modelHub.agent.resolve.status.offline",
  circuit_open: "modelHub.agent.resolve.status.circuit_open",
  missing: "modelHub.agent.resolve.status.missing",
  app_unavailable: "modelHub.agent.resolve.status.app_unavailable",
  unauthorized: "modelHub.agent.resolve.status.unauthorized",
};

/** Plan §7.1 dry run: the saved configuration's answer, with no request sent. */
function ResolveResult({ result, profile, t }: { result: ModelRoutingResolveResponse; profile: UserModelRoutingResponse | null; t: Translate }) {
  const layer = layerName(result.matchedLayer === "agent" && result.agentKey ? result.agentKey : DEFAULT_MODEL_ROUTING_LAYER, t);
  const rule = result.matchedWildcard || result.ruleModel === "*" ? t("modelHub.agent.resolve.wildcard") : result.ruleModel || result.model;
  const errorKey = result.error ? modelRoutingErrorMessageKey(result.error.code, result.error.details) : null;
  const firstEligible = result.candidates.findIndex(candidate => candidate.status === "eligible");
  return <div className="grid min-w-0 gap-2 text-sm" role="status">
    <p className={result.matched ? "text-foreground" : "text-danger"}>
      {result.matched ? t("modelHub.agent.resolve.matched", { layer, rule }) : t("modelHub.agent.resolve.unmatched")}
    </p>
    <ul className="grid gap-1 text-xs text-slate-500">
      <li>{result.agentKey ? AGENT_DISPLAY_NAMES[result.agentKey] : t("modelHub.agent.test.noAgent")} · {t("modelHub.test.revision", { revision: result.revision })}</li>
      {result.agentKey && !result.layerEnabled ? <li>{t("modelHub.agent.resolve.layerDisabled")}</li> : null}
      {result.agentKey && result.layerEnabled && result.strict ? <li>{t("modelHub.agent.resolve.strict")}</li> : null}
      {result.inherited ? <li>{t("modelHub.agent.resolve.inherited")}</li> : null}
    </ul>
    {result.error ? <p className="text-sm text-danger">{errorKey ? t(errorKey) : result.error.message || result.error.code}</p> : null}
    {result.candidates.length ? <ol className="grid gap-1.5" aria-label={t("modelHub.agent.resolve.candidates")}>
      {result.candidates.map((candidate, index) => <li key={`${candidate.targetShareId}:${index}`}
        className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 break-words [overflow-wrap:anywhere]">
        <span className="tabular-nums text-slate-400">{candidate.position + 1}.</span>
        <span className="text-xs">{profile?.eligibleShares.find(share => share.shareId === candidate.targetShareId)?.subdomain || candidate.targetShareId}</span>
        <span className={cn("text-xs", candidate.status === "eligible" ? "text-emerald-700" : "text-slate-500")}>
          {t(CANDIDATE_STATUS_KEYS[candidate.status] || "modelHub.agent.resolve.status.missing")}
          {index === firstEligible ? ` · ${t("modelHub.agent.resolve.first")}` : ""}
        </span>
      </li>)}
    </ol> : null}
  </div>;
}
