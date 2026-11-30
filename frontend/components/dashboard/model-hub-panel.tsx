"use client";

import { ModelHubRecentResult } from "./model-hub-recent-result";
import { ModelHubTraffic } from "./model-hub-traffic";
import { agentTrafficCounts, routeShareTraffic } from "@/lib/model-routing-traffic";
import { useModelRoutingTraffic } from "@/lib/use-model-routing-traffic";

import { Button, toast } from "@heroui/react";
import {
  ChevronDown,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Network,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
} from "lucide-react";
import * as React from "react";
import { ConfirmAlertDialog } from "@/components/common/confirm-alert-dialog";
import { SegmentedControl } from "@/components/common/segmented-control";
import { ShareAppLogo } from "@/components/dashboard/share-app-logo";
import { useLocaleText } from "@/components/i18n/locale-provider";
import {
  getUserApiToken,
  getUserModelRouting,
  replaceUserModelRouting,
  resetUserApiToken,
} from "@/lib/api";
import type {
  ModelRoutingApp,
  UserApiTokenStatus,
  UserModelRoutingResponse,
} from "@/lib/types";
import {
  AGENT_DISPLAY_NAMES,
  DEFAULT_MODEL_ROUTING_LAYER,
  MAX_TOTAL_MODEL_ROUTES,
  diffModelRoutingLayers,
  draftAgentLayers,
  inheritedRoutes,
  isAgentKey,
  isModelRoutingLayer,
  layerModelRoutes,
  layerProtocols,
  modelRoutingErrorMessageKey,
  totalModelRouteCount,
  type DraftAgentLayer,
  type ModelRoutingLayer,
  type ModelRoutingLayerChange,
  type ModelRoutingLayerSetting,
  defaultModelRoutingProtocol,
  defaultTestModelForProtocol,
  diffModelRoutes,
  groupModelRoutesByProtocol,
  MAX_USER_MODEL_ROUTES,
  MODEL_ROUTING_PROTOCOLS,
  modelRoutesDraftFingerprint,
  preferredModelRoutingApp,
  protocolHasAttention,
  protocolSlotMode,
  sharesForProtocol,
  type DraftModelRoute,
  type ModelRoutingProtocol,
  type ModelRoutingProtocolMode,
  type ModelRouteCommand,
  type ModelRouteCommandResult,
} from "@/lib/model-routing";
import { ModelRoutingSession, routingDrafts, routingDraftIsDirty } from "@/lib/model-routing-session";
import { usePersistentState } from "@/lib/use-persistent-state";
import { useLoginContextKey } from "@/lib/use-login-context";
import { cn } from "@/lib/utils";
import { ModelHubRuleEditor, modelRouteEditorId } from "./model-hub-rule-editor";
import { ModelHubTestDrawer } from "./model-hub-test-drawer";
import type { MessageKey } from "@/lib/i18n";
import type { AgentKey } from "@/lib/types";
import {
  ModelHubAgentAccess,
  ModelHubAgentToolbar,
  ModelHubInheritedRoutes,
  ModelHubLayerEmpty,
  ModelHubLayerTabs,
  modelHubLayerName,
} from "./model-hub-agent-layer";

const PROTOCOL_TITLE_KEYS: Record<ModelRoutingProtocol, MessageKey> = {
  claude: "modelHub.protocol.claude",
  codex: "modelHub.protocol.codex",
  gemini: "modelHub.protocol.gemini",
};
function protocolLabel(app: ModelRoutingApp, t: (key: MessageKey) => string) {
  return MODEL_ROUTING_PROTOCOLS.includes(app as ModelRoutingProtocol) ? t(PROTOCOL_TITLE_KEYS[app as ModelRoutingProtocol]) : app;
}
const PROTOCOL_STATUS_KEYS: Record<ModelRoutingProtocolMode, MessageKey> = {
  empty: "modelHub.status.empty",
  passthrough: "modelHub.status.passthrough",
  exact: "modelHub.status.exact",
  mixed: "modelHub.status.mixed",
};
const SETTING_CHANGE_KEYS: Record<ModelRoutingLayerSetting, { on: MessageKey; off: MessageKey }> = {
  enabled: { on: "modelHub.agent.changes.enabledOn", off: "modelHub.agent.changes.enabledOff" },
  strict: { on: "modelHub.agent.changes.strictOn", off: "modelHub.agent.changes.strictOff" },
};
const LIST_MODE_KEYS: Record<ModelRoutingProtocolMode, MessageKey> = {
  empty: "modelHub.listMode.empty",
  passthrough: "modelHub.listMode.passthrough",
  exact: "modelHub.listMode.exact",
  mixed: "modelHub.listMode.mixed",
};

export type ModelRoutingController = {
  actorKey: string;
  profile: UserModelRoutingResponse | null;
  /** Default-layer drafts. */
  routes: DraftModelRoute[];
  /** Agent-layer drafts; null when the Router has no Agent layers. */
  agentLayers: DraftAgentLayer[] | null;
  loading: boolean;
  busy: boolean;
  error: string;
  refreshError: string;
  conflict: boolean;
  dirty: boolean;
  rawToken: string;
  token: UserApiTokenStatus | null;
  showToken: boolean;
  setShowToken: React.Dispatch<React.SetStateAction<boolean>>;
  load: () => Promise<void>;
  discardChanges: () => Promise<boolean>;
  refresh: () => Promise<void>;
  save: () => Promise<void>;
  resetToken: () => Promise<boolean>;
  addRouteForShare: (shareId: string) => ModelRoutingApp | undefined;
  /** Every editing call targets the default layer unless `layer` says otherwise. */
  addExactRoute: (appType: ModelRoutingApp, shareId?: string, layer?: ModelRoutingLayer) => void;
  /** Returns whether the draft accepted the new queue. */
  setPassthroughTargets: (appType: ModelRoutingApp, shareIds: string[], options?: ModelRoutingCommandOptions) => boolean;
  removeRoute: (clientId: string, layer?: ModelRoutingLayer) => void;
  /** `focus: false` leaves focus with the caller, e.g. the Transfer list that
   * already keeps it on the moved row or its own arrow buttons. */
  command: (command: ModelRouteCommand, options?: ModelRoutingCommandOptions) => ModelRouteCommandResult | undefined;
  setLayerSetting: (agentKey: AgentKey, setting: ModelRoutingLayerSetting, value: boolean) => void;
};
export type ModelRoutingCommandOptions = { focus?: boolean; layer?: ModelRoutingLayer };

export function useModelRoutingController(active: boolean, viewerKey: string): ModelRoutingController {
  const { t } = useLocaleText();
  const loginContext = useLoginContextKey();
  const session = React.useMemo(() => new ModelRoutingSession({
    getRouting: getUserModelRouting, getToken: getUserApiToken,
    replaceRouting: replaceUserModelRouting, resetToken: resetUserApiToken,
  }), [viewerKey, loginContext]);
  const state = React.useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);

  React.useEffect(() => {
    session.start();
    return () => session.stop();
  }, [session]);

  React.useEffect(() => {
    if (!active) { session.suspend(); return; }
    const resume = () => {
      if (document.visibilityState === "visible") void session.resume();
      else session.suspend();
    };
    resume();
    const refresh = () => {
      if (document.visibilityState === "visible") void session.refresh();
    };
    const timer = window.setInterval(refresh, 15_000);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("focus", resume);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("focus", resume);
      session.suspend();
    };
  }, [active, session]);

  const dirty = routingDraftIsDirty(state);
  React.useEffect(() => {
    if (!dirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirty]);

  const runCommand = React.useCallback((command: ModelRouteCommand, options?: ModelRoutingCommandOptions) => {
    const result = session.command(command, options?.layer);
    if (result?.changed && result.focus && command.kind !== "set_model" && options?.focus !== false) {
      const focus = result.focus;
      const applyFocus = (retry = true) => {
        const section = document.getElementById(modelRouteEditorId(focus.clientId));
        if (!section && focus.control !== "add" && retry) {
          requestAnimationFrame(() => applyFocus(false));
          return;
        }
        const target = section && Array.from(section.querySelectorAll<HTMLElement>("[data-model-route-target]"))
          .find(node => node.dataset.modelRouteTarget === focus.shareId);
        const node = focus.control === "add" ? document.querySelector<HTMLElement>("[data-add-model-route]")
          : focus.control === "model" ? section?.querySelector<HTMLElement>("input") || section
          : target || section;
        node?.focus();
      };
      requestAnimationFrame(() => applyFocus());
    }
    return result;
  }, [session]);
  const addExactRoute = React.useCallback((appType: ModelRoutingApp, shareId?: string, layer?: ModelRoutingLayer) => {
    runCommand({ kind: "add_exact", clientId: `new:${crypto.randomUUID()}`, appType, shareId }, layer ? { layer } : undefined);
  }, [session, runCommand]);
  const addRouteForShare = React.useCallback((shareId: string) => {
    const share = session.getSnapshot().profile?.eligibleShares.find(item => item.shareId === shareId);
    if (!share) return;
    const app = preferredModelRoutingApp(share);
    addExactRoute(app, shareId);
    return app;
  }, [addExactRoute, session]);
  const setPassthroughTargets = React.useCallback((app: ModelRoutingApp, ids: string[], options?: ModelRoutingCommandOptions) =>
    !!runCommand({ kind: "set_default_targets", appType: app, clientId: `new:${crypto.randomUUID()}`, shareIds: ids }, options)?.changed,
  [runCommand]);
  const removeRoute = React.useCallback((clientId: string, layer?: ModelRoutingLayer) => {
    runCommand({ kind: "remove_rule", clientId }, layer ? { layer } : undefined);
  }, [runCommand]);

  const validationKeys: Record<NonNullable<typeof state.validation>, MessageKey> = {
    required: "modelHub.validationRequired", duplicate: "modelHub.validationDuplicate",
    too_many: "modelHub.validationTooMany", pattern: "modelHub.validationPattern",
    too_many_candidates: "modelHub.validationTooManyCandidates",
    duplicate_candidate: "modelHub.validationDuplicateCandidate",
    target_unavailable: "modelHub.targetUnavailable",
    too_many_total: "modelHub.agent.validation.tooManyTotal",
  };
  // Agent-layer errors are translated; every other Router error keeps its text.
  const errorKey = state.errorInfo ? modelRoutingErrorMessageKey(state.errorInfo.code, state.errorInfo.details) : null;
  const errorAgent = state.errorInfo?.details?.agentKey;
  const translatedError = errorKey ? t(errorKey, {
    agent: isAgentKey(errorAgent) ? AGENT_DISPLAY_NAMES[errorAgent] : typeof errorAgent === "string" ? errorAgent : "",
    limit: typeof state.errorInfo?.details?.limit === "number" ? state.errorInfo.details.limit : 100,
  }) : "";
  const validationLayer = state.agentLayers && state.validationLayer && state.validationLayer !== DEFAULT_MODEL_ROUTING_LAYER
    ? state.validationLayer : null;
  const validationMessage = state.validation ? t(validationKeys[state.validation]) : "";
  return {
    ...state,
    actorKey: JSON.stringify([viewerKey, loginContext]),
    error: translatedError || state.error || (validationMessage && validationLayer
      ? t("modelHub.agent.validation.inLayer", { layer: AGENT_DISPLAY_NAMES[validationLayer], message: validationMessage }) : validationMessage)
      || (state.commandError ? t(`modelHub.command.${state.commandError}` as MessageKey) : ""),
    dirty: routingDraftIsDirty(state),
    setShowToken: session.setShowToken,
    load: async () => { await session.load(); },
    discardChanges: () => session.load(true),
    refresh: session.refresh,
    save: session.save,
    resetToken: session.resetToken,
    addExactRoute, addRouteForShare, setPassthroughTargets, removeRoute,
    command: runCommand,
    setLayerSetting: session.setLayerSetting,
  };
}

function protocolStatusLabel(
  mode: ModelRoutingProtocolMode,
  exactCount: number,
  t: ReturnType<typeof useLocaleText>["t"],
  candidateCount = 0,
) {
  const base =
    mode === "exact" || mode === "mixed"
      ? t(PROTOCOL_STATUS_KEYS[mode], { count: exactCount })
      : t(PROTOCOL_STATUS_KEYS[mode]);
  if (candidateCount > 0) {
    return `${base} · ${t("modelHub.candidates", { count: candidateCount })}`;
  }
  return base;
}

export function ModelHubPanel({
  controller,
  forceExpanded = false,
  focusProtocol = null,
}: {
  controller: ModelRoutingController;
  forceExpanded?: boolean | number;
  focusProtocol?: ModelRoutingProtocol | null;
}) {
  const { locale, t } = useLocaleText();
  const [resetConfirmOpen, setResetConfirmOpen] = React.useState(false);
  const [reloadConfirmOpen, setReloadConfirmOpen] = React.useState(false);
  const [persistedExpanded, setPersistedExpanded, expandedHydrated] = usePersistentState<boolean>(
    "cc_switch_router_model_hub_expanded_v1",
    false,
  );
  const [persistedProtocol, setPersistedProtocol, protocolHydrated] = usePersistentState<ModelRoutingProtocol | null>(
    "cc_switch_router_model_hub_protocol_v1",
    null,
  );
  const [persistedLayer, setPersistedLayer, layerHydrated] = usePersistentState<ModelRoutingLayer>(
    "cc_switch_router_model_hub_layer_v1",
    DEFAULT_MODEL_ROUTING_LAYER,
  );
  const [expanded, setExpandedState] = React.useState(controller.dirty || !!forceExpanded);
  const [selectedProtocol, setActiveProtocolState] = React.useState<ModelRoutingProtocol>("codex");
  const [selectedLayer, setSelectedLayerState] = React.useState<ModelRoutingLayer>(DEFAULT_MODEL_ROUTING_LAYER);
  const [testModels, setTestModels] = React.useState<Record<ModelRoutingProtocol, string>>({
    claude: "",
    codex: "",
    gemini: "",
  });
  const [testOpen, setTestOpen] = React.useState(false);
  const protocolInitializedRef = React.useRef(false);
  const lastFocusRequestRef = React.useRef<{ protocol: ModelRoutingProtocol; request: boolean | number } | null>(null);

  // Wrap setters to also persist user choices. One-shot overrides (dirty
  // auto-expand, focusProtocol deep-link) call the raw state setters so they
  // do not overwrite the stored preference.
  const setExpanded = React.useCallback(
    (value: boolean | ((open: boolean) => boolean)) => {
      setExpandedState((open) => {
        const next = typeof value === "function" ? value(open) : value;
        setPersistedExpanded(next);
        return next;
      });
    },
    [setPersistedExpanded],
  );
  const setActiveProtocol = React.useCallback(
    (value: ModelRoutingProtocol) => {
      setActiveProtocolState(value);
      setPersistedProtocol(value);
    },
    [setPersistedProtocol],
  );
  const setActiveLayer = React.useCallback(
    (value: ModelRoutingLayer) => {
      setSelectedLayerState(value);
      setPersistedLayer(value);
    },
    [setPersistedLayer],
  );
  const layerHydratedRef = React.useRef(false);
  React.useEffect(() => {
    if (!layerHydrated || layerHydratedRef.current) return;
    layerHydratedRef.current = true;
    if (isModelRoutingLayer(persistedLayer)) setSelectedLayerState(persistedLayer);
  }, [layerHydrated, persistedLayer]);

  // Restore persisted expanded state after hydration (dirty/forceExpanded can
  // still force it open afterwards via the effect below).
  const expandedHydratedRef = React.useRef(false);
  React.useEffect(() => {
    if (!expandedHydrated || expandedHydratedRef.current) return;
    expandedHydratedRef.current = true;
    if (persistedExpanded === true) setExpandedState(true);
  }, [expandedHydrated, persistedExpanded]);

  // Restore persisted protocol before the default-protocol effect runs.
  React.useEffect(() => {
    if (!protocolHydrated || protocolInitializedRef.current) return;
    if (persistedProtocol && MODEL_ROUTING_PROTOCOLS.includes(persistedProtocol)) setActiveProtocolState(persistedProtocol);
  }, [protocolHydrated, persistedProtocol]);

  const profile = controller.profile;
  // Agent layers exist only when the Router returned them (plan §7.2); without
  // them the hub is the single default layer it has always been.
  const layered = !!controller.agentLayers && !!profile?.agentLayers;
  const activeLayer: ModelRoutingLayer = layered ? selectedLayer : DEFAULT_MODEL_ROUTING_LAYER;
  const activeAgent: AgentKey | null = activeLayer === DEFAULT_MODEL_ROUTING_LAYER ? null : activeLayer;
  const agentLayer = activeAgent ? controller.agentLayers?.find(layer => layer.agentKey === activeAgent) || null : null;
  const layerRoutes = React.useMemo(
    () => layerModelRoutes(controller.routes, controller.agentLayers, activeLayer),
    [controller.routes, controller.agentLayers, activeLayer],
  );
  // An Agent layer offers the protocols that Agent speaks, plus any protocol
  // that already holds rules so they stay reachable.
  const visibleProtocols = React.useMemo<readonly ModelRoutingProtocol[]>(() => {
    if (activeLayer === DEFAULT_MODEL_ROUTING_LAYER) return MODEL_ROUTING_PROTOCOLS;
    const own = layerProtocols(activeLayer);
    return [...own, ...MODEL_ROUTING_PROTOCOLS.filter(app => !own.includes(app) && layerRoutes.some(route => route.appType === app))];
  }, [activeLayer, layerRoutes]);
  const activeProtocol = visibleProtocols.includes(selectedProtocol) ? selectedProtocol : visibleProtocols[0];
  const defaultSlots = React.useMemo(
    () => groupModelRoutesByProtocol(controller.routes),
    [controller.routes],
  );
  const slots = React.useMemo(
    () => activeLayer === DEFAULT_MODEL_ROUTING_LAYER ? defaultSlots : groupModelRoutesByProtocol(layerRoutes),
    [activeLayer, defaultSlots, layerRoutes],
  );
  const tabSlots = activeLayer === DEFAULT_MODEL_ROUTING_LAYER ? slots
    : visibleProtocols.flatMap(app => slots.filter(slot => slot.appType === app));
  const activeSlot = slots.find((slot) => slot.appType === activeProtocol) || slots[1];
  const savedDrafts = React.useMemo(() => profile ? routingDrafts(profile) : [], [profile]);
  const savedAgentLayers = React.useMemo(() => profile ? draftAgentLayers(profile) : null, [profile]);
  const changes = React.useMemo<ModelRoutingLayerChange[]>(() => layered
    ? diffModelRoutingLayers({ routes: savedDrafts, agentLayers: savedAgentLayers }, { routes: controller.routes, agentLayers: controller.agentLayers })
    : diffModelRoutes(savedDrafts, controller.routes).map(change => ({
      layer: DEFAULT_MODEL_ROUTING_LAYER, key: change.changeId, type: "route" as const, change,
    })), [layered, savedDrafts, savedAgentLayers, controller.routes, controller.agentLayers]);
  /** Editor calls carry the layer only when the Router has layers. */
  const inLayer = (options?: { focus?: boolean }): ModelRoutingCommandOptions | undefined =>
    layered ? { ...options, layer: activeLayer } : options;
  const editLayer = layered ? activeLayer : undefined;
  const maskedToken = controller.rawToken
    ? `${controller.rawToken.slice(0, 8)}${"*".repeat(16)}${controller.rawToken.slice(-4)}`
    : controller.token?.prefix
      ? `${controller.token.prefix}${"*".repeat(16)}`
      : "-";
  const testModel = testModels[activeProtocol] || "";

  React.useEffect(() => {
    if (controller.dirty || forceExpanded) setExpandedState(true);
  }, [controller.dirty, forceExpanded]);

  React.useEffect(() => {
    if (focusProtocol && (lastFocusRequestRef.current?.protocol !== focusProtocol || lastFocusRequestRef.current.request !== forceExpanded)) {
      // Deep links add default-layer rules, so show that layer.
      setSelectedLayerState(DEFAULT_MODEL_ROUTING_LAYER);
      setActiveProtocolState(focusProtocol);
      lastFocusRequestRef.current = { protocol: focusProtocol, request: forceExpanded };
      protocolInitializedRef.current = true;
      return;
    }
    if (!profile || protocolInitializedRef.current || !protocolHydrated) return;
    // No one-shot override: honor the persisted tab if the user picked one
    // before, otherwise fall back to the computed default.
    setActiveProtocolState(persistedProtocol && MODEL_ROUTING_PROTOCOLS.includes(persistedProtocol)
      ? persistedProtocol : defaultModelRoutingProtocol(controller.routes, profile.eligibleShares));
    protocolInitializedRef.current = true;
  }, [controller.routes, focusProtocol, forceExpanded, profile, protocolHydrated, persistedProtocol]);

  React.useEffect(() => {
    if (!profile) {
      protocolInitializedRef.current = false;
      return;
    }
    const saved = groupModelRoutesByProtocol(routingDrafts(profile));
    const draft = groupModelRoutesByProtocol(controller.routes);
    const layer = layerRoutes === controller.routes ? [] : groupModelRoutesByProtocol(layerRoutes);
    setTestModels((current) => {
      const next = { ...current };
      for (const slot of [...saved, ...draft, ...layer]) {
        if (!next[slot.appType]) next[slot.appType] = defaultTestModelForProtocol(slot);
      }
      return next;
    });
  }, [controller.routes, layerRoutes, profile]);

  const copy = React.useCallback(async (_kind: "endpoint" | "token" | "curl" | "snippet", value: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      toast.success(t("common.copySuccess"));
    } catch {
      toast.danger(t("common.copyFailed"));
    }
  }, [t]);

  // Plan P5-1: polled only while the hub is open; a new viewer starts empty.
  const { traffic, status: trafficStatus } = useModelRoutingTraffic(expanded && !!profile, controller.actorKey);
  const trafficFor = (routeId?: string) => trafficStatus === "ready" && routeId && !routeId.startsWith("new:")
    ? routeShareTraffic(traffic.events, routeId, Date.now()) : undefined;
  const recentByAgent = React.useMemo(
    () => layered && trafficStatus === "ready" ? agentTrafficCounts(traffic.events) : {},
    [layered, trafficStatus, traffic.events],
  );
  // Opens a read-only inherited rule where it lives: the default layer.
  const openDefaultRoute = (route: DraftModelRoute) => {
    setActiveLayer(DEFAULT_MODEL_ROUTING_LAYER);
    if (MODEL_ROUTING_PROTOCOLS.includes(route.appType as ModelRoutingProtocol)) setActiveProtocol(route.appType as ModelRoutingProtocol);
    const focus = (retry: boolean) => {
      const node = document.getElementById(modelRouteEditorId(route.clientId));
      if (node) node.focus();
      else if (retry) requestAnimationFrame(() => focus(false));
    };
    requestAnimationFrame(() => focus(true));
  };

  if (controller.loading && !profile) {
    return (
      <section id="model-hub" className="flex min-h-32 items-center justify-center rounded-2xl border border-border bg-card px-4 py-6 text-sm text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />
        {t("common.loading")}
      </section>
    );
  }

  const summary = defaultSlots.map((slot) => {
    const mode = protocolSlotMode(slot);
    const attention = protocolHasAttention(controller.routes, profile?.eligibleShares || [], slot.appType);
    return `${t(PROTOCOL_TITLE_KEYS[slot.appType])} ${attention ? t("modelHub.status.attention") : protocolStatusLabel(mode, slot.exact.length, t)}`;
  }).join(" · ");
  const mode = activeSlot ? protocolSlotMode(activeSlot) : "empty";
  const shares = sharesForProtocol(profile?.eligibleShares || [], activeProtocol);
  const totalRoutes = layered ? totalModelRouteCount(controller.routes, controller.agentLayers) : controller.routes.length;
  const layerFull = layerRoutes.length >= MAX_USER_MODEL_ROUTES;
  const addBlocked = layerFull || (layered && totalRoutes >= MAX_TOTAL_MODEL_ROUTES);
  const addBlockedMessage = layerFull ? t("modelHub.validationTooMany") : t("modelHub.agent.validation.tooManyTotal");
  const inherited = activeAgent ? inheritedRoutes(controller.routes, controller.agentLayers, activeAgent, activeProtocol) : [];
  const layerLabel = layered ? modelHubLayerName(activeLayer, t) : undefined;

  const busy = controller.busy || controller.loading;
  const iconAction = "inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors duration-200 hover:bg-secondary hover:text-foreground disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring pointer-coarse:size-11";
  const field = "flex h-11 min-w-0 items-center gap-1 rounded-lg border border-border bg-card pl-3 pr-1 shadow-[0_1px_3px_rgba(0,0,0,0.04)]";
  const fieldLabel = "flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground";

  return (
    <section id="model-hub" className="grid min-w-0 overflow-hidden rounded-2xl border border-border bg-card shadow-[0_4px_6px_rgba(0,0,0,0.07)]">
      <header className="relative flex min-w-0 flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-5">
        {/* Ambient accent glow: felt, not seen. */}
        <span aria-hidden className="pointer-events-none absolute -left-16 -top-24 size-56 rounded-full bg-primary/[0.06] blur-3xl" />
        <div className="relative flex min-w-0 items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-accent to-accent-secondary text-primary-foreground shadow-[0_4px_14px_rgba(0,82,255,0.25)]">
            <Network className="size-5" aria-hidden />
          </span>
          <div className="min-w-0">
            <h2 className="text-base font-semibold tracking-[-0.01em] text-foreground">{t("modelHub.title")}</h2>
            {/* Expanded, the protocol tabs carry the per-protocol status; do not repeat it here. */}
            <p className="mt-0.5 min-w-0 truncate text-xs text-muted-foreground" title={expanded ? undefined : summary}>
              {expanded ? t("modelHub.priorityHint") : summary}
            </p>
          </div>
        </div>
        <div className="relative flex items-center gap-2">
          <button type="button" className={iconAction} disabled={busy} title={t("common.reload")} aria-label={t("common.reload")}
            onClick={() => void controller.load()}>
            <RefreshCw className={cn("size-4", controller.loading && "animate-spin")} aria-hidden />
          </button>
          <Button size="sm" variant="outline" onClick={() => setExpanded(open => !open)} aria-expanded={expanded}>
            <ChevronDown className={cn("size-4 transition-transform duration-200", expanded && "rotate-180")} aria-hidden />
            {expanded ? t("modelHub.collapseRoutes") : t("modelHub.expandRoutes")}
          </Button>
          <Button variant="primary" size="sm" isDisabled={!controller.dirty || busy || controller.conflict} onClick={() => void controller.save()}>
            {controller.busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Save className="size-4" aria-hidden />}
            {t("common.save")}
            {changes.length ? <span className="rounded-full bg-white/25 px-1.5 text-[11px] tabular-nums">{changes.length}</span> : null}
          </Button>
        </div>
      </header>

      <div className="grid min-w-0 gap-3 border-t border-border bg-secondary/40 px-4 py-3 sm:px-5 lg:grid-cols-2">
        <div className="grid min-w-0 gap-1.5">
          <span className={fieldLabel}>{t("modelHub.endpoint")}</span>
          <div className={field}>
            <code className="min-w-0 flex-1 truncate font-mono text-xs text-foreground" title={profile?.apiBaseUrl}>{profile?.apiBaseUrl || "-"}</code>
            <button type="button" className={iconAction} title={t("common.copy")} aria-label={t("common.copy")} onClick={() => void copy("endpoint", profile?.apiBaseUrl || "")}>
              <Copy className="size-3.5" aria-hidden />
            </button>
          </div>
        </div>
        <div className="grid min-w-0 gap-1.5">
          <span className={fieldLabel}><KeyRound className="size-3.5" aria-hidden />{t("modelHub.apiKey")}</span>
          <div className={field}>
            <code className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">{controller.showToken && controller.rawToken ? controller.rawToken : maskedToken}</code>
            <button type="button" disabled={!controller.rawToken} className={iconAction} title={controller.showToken ? t("account.apiKeys.hideToken") : t("account.apiKeys.showToken")} aria-label={controller.showToken ? t("account.apiKeys.hideToken") : t("account.apiKeys.showToken")} onClick={() => controller.setShowToken(value => !value)}>
              {controller.showToken ? <EyeOff className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
            </button>
            <button type="button" disabled={!controller.rawToken} className={iconAction} title={t("common.copy")} aria-label={t("common.copy")} onClick={() => void copy("token", controller.rawToken)}>
              <Copy className="size-3.5" aria-hidden />
            </button>
            <button type="button" disabled={busy || !profile} className={cn(iconAction, "text-rose-600 hover:bg-rose-50 hover:text-rose-700")} title={t("account.apiKeys.reset")} aria-label={t("account.apiKeys.reset")} onClick={() => setResetConfirmOpen(true)}>
              <RotateCcw className="size-3.5" aria-hidden />
            </button>
          </div>
        </div>
      </div>

      {controller.error || controller.conflict || controller.refreshError || changes.length ? (
        <div className="grid min-w-0 gap-2 border-t border-border px-4 py-3 sm:px-5">
          {controller.error ? (
            <div className="rounded-lg border-l-2 border-rose-500 bg-rose-50 px-3 py-2 text-sm text-rose-700" role="alert">{controller.error}</div>
          ) : null}
          {controller.conflict ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
              <span>{t("modelHub.remoteChanged")}</span>
              <Button size="sm" variant="outline" isDisabled={busy} onClick={() => setReloadConfirmOpen(true)}>{t("common.reload")}</Button>
            </div>
          ) : null}
          {controller.refreshError ? <p role="status" className="text-xs text-muted-foreground">{t("modelHub.refreshFailed")}</p> : null}
          {changes.length ? <details className="group min-w-0 rounded-lg border border-primary/20 bg-primary/[0.03] px-3 text-xs">
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 font-medium text-foreground focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
              <span className="size-1.5 rounded-full bg-primary" aria-hidden />
              {t("modelHub.changes.title", { count: changes.length })}
              <ChevronDown className="ml-auto size-4 text-muted-foreground transition-transform duration-200 group-open:rotate-180" aria-hidden />
            </summary>
            <ul className="grid gap-1 pb-2">{changes.map(item => <li key={item.key} className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-primary/10 pt-1">
              <span className="min-w-0 break-words text-muted-foreground [overflow-wrap:anywhere]">
                {layered ? <>{modelHubLayerName(item.layer, t)} · </> : null}
                {item.type === "setting" ? <span className="font-medium text-foreground">
                  {t(SETTING_CHANGE_KEYS[item.setting][item.after ? "on" : "off"])}
                </span> : <>
                  <span className="font-medium text-foreground">{t(`modelHub.changes.${item.change.kind}`)}</span> · {protocolLabel((item.change.after || item.change.before)!.appType, t)} · <span className="font-mono">{(item.change.after || item.change.before)?.requestedModel || "—"}</span>
                </>}
              </span>
              <Button size="sm" variant="ghost" className="min-h-11 whitespace-nowrap" isDisabled={busy || controller.conflict}
                onClick={() => item.type === "setting"
                  ? controller.setLayerSetting(item.layer, item.setting, item.before)
                  : controller.command({ kind: "restore_change", changeId: item.change.changeId, baseRevision: profile!.revision,
                    draftFingerprint: modelRoutesDraftFingerprint(layerModelRoutes(controller.routes, controller.agentLayers, item.layer)) },
                  layered ? { layer: item.layer } : undefined)}>{t("modelHub.changes.restore")}</Button>
            </li>)}</ul>
          </details> : null}
        </div>
      ) : null}

      {expanded ? (
        <div className="grid min-w-0 gap-6 border-t border-border px-4 py-5 sm:px-5">
          {layered ? <div className="grid min-w-0 gap-3">
            <ModelHubLayerTabs value={activeLayer} onChange={setActiveLayer} defaultCount={controller.routes.length}
              layers={controller.agentLayers || []} recent={recentByAgent} t={t} />
            {agentLayer ? <ModelHubAgentToolbar layer={agentLayer} disabled={busy || !profile}
              protocols={layerProtocols(agentLayer.agentKey).map(app => t(PROTOCOL_TITLE_KEYS[app]))}
              detectionMode={profile?.agentDetection?.mode || null}
              onSetting={(setting, value) => controller.setLayerSetting(agentLayer.agentKey, setting, value)} t={t} /> : null}
          </div> : null}
          <SegmentedControl
            value={activeProtocol}
            onChange={setActiveProtocol}
            ariaLabel={t("modelHub.protocolTabs")}
            fullWidth
            size="lg"
            items={tabSlots.map((slot) => {
              const slotMode = protocolSlotMode(slot);
              const slotAttention = protocolHasAttention(layerRoutes, profile?.eligibleShares || [], slot.appType);
              const slotCandidates =
                (slot.passthrough?.candidates?.length || 0) +
                slot.exact.reduce((sum, route) => sum + (route.candidates?.length || 0), 0);
              return {
                id: slot.appType,
                label: (
                  <span className="inline-flex min-w-0 items-center justify-center gap-1.5">
                    <ShareAppLogo app={slot.appType} size={14} />
                    <span className="truncate">{t(PROTOCOL_TITLE_KEYS[slot.appType])}</span>
                    <span className={cn(
                      "hidden rounded-full px-1.5 py-px text-[10px] font-medium sm:inline",
                      slotAttention ? "bg-amber-100 text-amber-800" : slotMode === "empty" ? "text-slate-400" : "bg-primary/10 text-primary",
                    )}>
                      {slotAttention ? t("modelHub.status.attention") : protocolStatusLabel(slotMode, slot.exact.length, t, slotCandidates)}
                    </span>
                  </span>
                ),
                title: `${t(PROTOCOL_TITLE_KEYS[slot.appType])} · ${slotAttention ? t("modelHub.status.attention") : protocolStatusLabel(slotMode, slot.exact.length, t)}`,
                className: slotAttention ? "text-amber-700" : undefined,
              };
            })}
          />

          {mode === "empty" && agentLayer ? (
            <ModelHubLayerEmpty agentKey={agentLayer.agentKey} rejects={agentLayer.enabled && agentLayer.strict} t={t} />
          ) : mode === "empty" ? (
            <p className="rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">{t("modelHub.emptyProtocol")}</p>
          ) : null}

          <section className="grid min-w-0 gap-3" aria-labelledby="model-hub-traffic-heading">
            <RouteBlockHeading id="model-hub-traffic-heading" label={t("modelHub.traffic.title")} hint={t("modelHub.traffic.scope")}
              live={trafficStatus === "ready" && traffic.events.some(event => event.appType === activeProtocol && (event.phase === "routing" || event.phase === "streaming"))} />
            <ModelHubTraffic events={traffic.events} app={activeProtocol} shares={profile?.eligibleShares || []}
              status={trafficStatus} locale={locale} t={t}
              showAgent={layered} captureUntil={profile?.agentCapture?.until ?? null} />
          </section>

          <section className="grid min-w-0 gap-3" aria-labelledby="model-hub-default-heading">
            <RouteBlockHeading id="model-hub-default-heading" label={t("modelHub.passthrough")} hint={t("modelHub.passthroughHint.none")} live={!!activeSlot?.passthrough} />
            <ModelHubRuleEditor kind="default" route={activeSlot?.passthrough} app={activeProtocol} appLabel={t(PROTOCOL_TITLE_KEYS[activeProtocol])} shares={shares}
              disabled={busy || !profile} traffic={trafficFor(activeSlot?.passthrough?.clientId)}
              addBlockedReason={!activeSlot?.passthrough && addBlocked ? addBlockedMessage : undefined}
              onAction={action => {
                if (activeSlot?.passthrough) return !!controller.command({ ...action, clientId: activeSlot.passthrough.clientId }, inLayer({ focus: false }))?.changed;
                return action.kind === "append_targets" && controller.setPassthroughTargets(activeProtocol, action.shareIds, inLayer({ focus: false }));
              }} onTargets={ids => controller.setPassthroughTargets(activeProtocol, ids, inLayer())} locale={locale} t={t} />
            {activeSlot?.passthrough ? <ModelHubRecentResult profile={controller.dirty ? null : profile} routeId={activeSlot.passthrough.clientId} layerLabel={layerLabel} locale={locale} t={t} /> : null}
            {!activeSlot?.passthrough && shares.length === 1 ? <Button variant="outline" className="min-h-11 w-fit whitespace-nowrap"
              isDisabled={busy || (layered && addBlocked)} onClick={() => controller.setPassthroughTargets(activeProtocol, [shares[0].shareId], inLayer())}>{t("modelHub.setDefault")}</Button> : null}
          </section>

          <section className="grid min-w-0 gap-3" aria-labelledby="model-hub-exact-heading">
            <RouteBlockHeading id="model-hub-exact-heading" label={t("modelHub.exactModels")} count={activeSlot?.exact.length || 0}
              live={!!activeSlot?.exact.length}
              action={<Button size="sm" variant="outline" isDisabled={busy || !profile || addBlocked}
                data-add-model-route onClick={() => controller.addExactRoute(activeProtocol, undefined, editLayer)}>
                <Plus className="size-3.5" aria-hidden />{t("modelHub.addRoute")}
              </Button>} />
            {activeSlot?.exact.length ? <div className="grid min-w-0 gap-3">{activeSlot.exact.map((route, index) => (
              <div key={route.clientId} className="grid min-w-0 gap-2 rounded-xl border border-border bg-secondary/30 p-3 sm:p-4">
                <ModelHubRuleEditor kind="exact" position={index + 1} route={route} app={activeProtocol} appLabel={t(PROTOCOL_TITLE_KEYS[activeProtocol])} shares={shares}
                  disabled={busy} traffic={trafficFor(route.clientId)}
                  duplicate={!!route.requestedModel.trim() && layerRoutes.some(other => other.clientId !== route.clientId && other.appType === route.appType && other.requestedModel.trim() === route.requestedModel.trim())}
                  onAction={action => !!controller.command({ ...action, clientId: route.clientId }, inLayer({ focus: false }))?.changed}
                  onTargets={shareIds => controller.command({ kind: "set_targets", clientId: route.clientId, shareIds }, inLayer())}
                  onModel={value => controller.command({ kind: "set_model", clientId: route.clientId, value }, inLayer())}
                  onRemove={() => controller.removeRoute(route.clientId, editLayer)} locale={locale} t={t} />
                <ModelHubRecentResult profile={controller.dirty ? null : profile} routeId={route.clientId} layerLabel={layerLabel} locale={locale} t={t} />
              </div>
            ))}</div> : <p className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-xs text-muted-foreground">{t("modelHub.exactEmpty")}</p>}
          </section>

          {activeAgent ? <ModelHubInheritedRoutes agentKey={activeAgent} routes={inherited} shares={profile?.eligibleShares || []}
            onOpen={openDefaultRoute} t={t} /> : null}
          {activeAgent && profile?.apiBaseUrl ? <ModelHubAgentAccess agentKey={activeAgent} apiBaseUrl={profile.apiBaseUrl}
            onCopy={value => void copy("snippet", value)} t={t} /> : null}

          <footer className="flex min-w-0 flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
            <p className="min-w-0 flex-1 text-[11px] leading-5 text-muted-foreground">{t(LIST_MODE_KEYS[mode])}</p>
            <Button variant="outline" className="min-h-11 whitespace-nowrap" isDisabled={!profile || controller.loading}
              onClick={() => setTestOpen(true)}>{t("modelHub.test.open")}</Button>
          </footer>
        </div>
      ) : null}
      <ModelHubTestDrawer open={testOpen} onOpenChange={setTestOpen} actorKey={controller.actorKey} app={activeProtocol}
        profile={profile} disabled={controller.dirty || controller.conflict || controller.busy || controller.loading}
        model={testModel} onModel={value => setTestModels(current => ({ ...current, [activeProtocol]: value }))} onComplete={controller.refresh}
        layer={activeLayer} />

      <ConfirmAlertDialog open={resetConfirmOpen} title={t("account.apiKeys.resetConfirmTitle")} description={t("modelHub.resetKeyImpact")} confirmLabel={t("account.apiKeys.resetConfirmAction")} cancelLabel={t("common.cancel")} tone="danger" busy={controller.busy} onConfirm={() => void controller.resetToken().then((reset) => reset && setResetConfirmOpen(false))} onOpenChange={(open) => !controller.busy && setResetConfirmOpen(open)} />
      <ConfirmAlertDialog open={reloadConfirmOpen} title={t("modelHub.unsavedTitle")}
        description={t("modelHub.reloadDiscardDescription")} confirmLabel={t("common.reload")} cancelLabel={t("common.cancel")}
        tone="warning" busy={controller.loading || controller.busy}
        onConfirm={() => void controller.discardChanges().then(loaded => loaded && setReloadConfirmOpen(false))}
        onOpenChange={setReloadConfirmOpen} />
    </section>
  );
}

/** Section label in the Router's pill style; the dot pulses once the block routes traffic. */
function RouteBlockHeading({ id, label, hint, count, live, action }: {
  id: string; label: string; hint?: string; count?: number; live: boolean; action?: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <h3 id={id} className="inline-flex items-center gap-2 rounded-full border border-primary/25 bg-primary/5 px-3 py-1 text-xs font-medium text-primary">
          <span className={cn("model-route-dot", live ? "bg-primary model-route-dot-live" : "bg-primary/40")} aria-hidden />
          {label}
          {count ? <span className="font-mono text-[11px] tabular-nums text-primary/70">{count}</span> : null}
        </h3>
        {hint ? <p className="min-w-0 text-xs text-muted-foreground">{hint}</p> : null}
      </div>
      {action}
    </div>
  );
}
