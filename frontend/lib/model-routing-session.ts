import type {
  ReplaceUserModelRoutingRequest, UserApiTokenResponse, UserApiTokenResetResponse,
  UserApiTokenStatus, UserModelRoutingResponse,
} from "@/lib/types";
import type { AgentKey } from "@/lib/types";
import {
  canonicalModelRoutes, hasNewUnavailableRouteTarget,
  applyModelRouteCommand, type ModelRouteCommand, type ModelRouteCommandError, type ModelRouteCommandResult,
  type DraftModelRoute, type ModelRouteValidationError,
  DEFAULT_MODEL_ROUTING_LAYER, MAX_TOTAL_MODEL_ROUTES, agentLayerFor, canonicalAgentLayers, draftAgentLayers,
  layerModelRoutes, replaceAgentLayer, totalModelRouteCount, validateModelRoutingLayers,
  type DraftAgentLayer, type ModelRoutingLayer, type ModelRoutingLayerSetting,
} from "@/lib/model-routing";

type Services = {
  getRouting: (signal?: AbortSignal) => Promise<UserModelRoutingResponse>;
  getToken: (signal?: AbortSignal) => Promise<UserApiTokenResponse>;
  replaceRouting: (input: ReplaceUserModelRoutingRequest) => Promise<UserModelRoutingResponse>;
  resetToken: () => Promise<UserApiTokenResetResponse>;
};

export type ModelRoutingSessionState = {
  profile: UserModelRoutingResponse | null;
  /** Default-layer drafts. */
  routes: DraftModelRoute[];
  /** Agent-layer drafts in AGENT_KEYS order; null when the Router has no layers. */
  agentLayers: DraftAgentLayer[] | null;
  token: UserApiTokenStatus | null;
  rawToken: string;
  showToken: boolean;
  loading: boolean;
  busy: boolean;
  error: string;
  /** Router error code/details behind `error`, for translated messages. */
  errorInfo: { code: string; details: Record<string, unknown> | null } | null;
  refreshError: string;
  conflict: boolean;
  validation: ModelRouteValidationError | "target_unavailable" | "too_many_total" | null;
  /** Layer the current `validation` refers to. */
  validationLayer: ModelRoutingLayer | null;
  commandError: ModelRouteCommandError | null;
};

function emptyState(): ModelRoutingSessionState {
  return {
    profile: null, routes: [], agentLayers: null, token: null, rawToken: "", showToken: false,
    loading: false, busy: false, error: "", errorInfo: null, refreshError: "", conflict: false,
    validation: null, validationLayer: null, commandError: null,
  };
}

export function routingDrafts(profile: UserModelRoutingResponse): DraftModelRoute[] {
  return profile.routes.map(route => ({
    clientId: route.id, appType: route.appType, requestedModel: route.requestedModel,
    targetShareId: route.targetShareId, candidates: route.candidates || [],
  }));
}

export function routingDraftIsDirty(
  state: Pick<ModelRoutingSessionState, "profile" | "routes"> & Partial<Pick<ModelRoutingSessionState, "agentLayers">>,
) {
  if (!state.profile) return false;
  if (JSON.stringify(canonicalModelRoutes(state.routes)) !== JSON.stringify(canonicalModelRoutes(state.profile.routes))) return true;
  const saved = draftAgentLayers(state.profile);
  // Layer drafts include enabled/strict, so toggling either one is a change.
  return !!state.agentLayers && !!saved
    && JSON.stringify(canonicalAgentLayers(state.agentLayers)) !== JSON.stringify(canonicalAgentLayers(saved));
}

/** One instance per signed-in actor. Async replies may only update their own
 * generation; background reads never overwrite edits or fetch the API key. */
export class ModelRoutingSession {
  private state = emptyState();
  private listeners = new Set<() => void>();
  private active = false;
  private visible = false;
  private epoch = 0;
  private visibilityEpoch = 0;
  private sequence = 0;
  private credentialSequence = 0;
  private writeSequence = 0;
  private reading = false;
  private credentialRead: Promise<void> | null = null;
  private routeAbort: AbortController | null = null;
  private credentialAbort: AbortController | null = null;
  private pendingRefresh = false;
  private authInvalid = false;

  constructor(private services: Services) { }

  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private patch(change: Partial<ModelRoutingSessionState>) {
    if ("error" in change && !("errorInfo" in change)) change = { ...change, errorInfo: null };
    this.state = { ...this.state, ...change };
    this.listeners.forEach(listener => listener());
  }
  start() {
    if (this.active) return;
    this.authInvalid = false;
    this.active = true;
    this.visible = true;
    this.epoch++;
  }
  private cancelRouteRead() {
    this.sequence++;
    this.routeAbort?.abort();
    this.routeAbort = null;
    this.reading = false;
  }
  private cancelReads() {
    this.cancelRouteRead();
    this.credentialSequence++;
    this.credentialAbort?.abort();
    this.credentialAbort = null;
    this.credentialRead = null;
  }
  suspend() {
    if (!this.active) return;
    this.visible = false;
    this.visibilityEpoch++;
    this.pendingRefresh = false;
    this.cancelReads();
    this.patch({ loading: false, rawToken: "", showToken: false });
  }
  resume = async (): Promise<void> => {
    if (!this.active) return;
    if (!this.visible) { this.visible = true; this.visibilityEpoch++; }
    if (this.authInvalid) return;
    if (this.state.busy) { this.pendingRefresh = true; return; }
    if (!this.state.profile) await this.load();
    else await Promise.all([this.refresh(), this.ensureKey()]);
  };
  stop() {
    this.active = false;
    this.visible = false;
    this.epoch++;
    this.visibilityEpoch++;
    this.writeSequence++;
    this.pendingRefresh = false;
    this.cancelReads();
    this.patch(emptyState());
  }
  private current(epoch: number, sequence?: number) {
    return this.active && this.epoch === epoch
      && (sequence == null || this.visible && sequence === this.sequence);
  }
  private failure(error: unknown, background = false) {
    const status = (error as { status?: number } | null)?.status;
    const message = error instanceof Error ? error.message : String(error);
    if (status === 401 || status === 403) {
      // Permission loss invalidates cached identity and account details too.
      this.authInvalid = true;
      this.epoch++;
      this.writeSequence++;
      this.cancelReads();
      this.pendingRefresh = false;
      this.patch({ ...emptyState(), error: message });
      return;
    }
    if (background) { this.patch({ refreshError: message }); return; }
    const code = (error as { code?: unknown } | null)?.code;
    const details = (error as { details?: unknown } | null)?.details;
    this.patch({
      error: message,
      errorInfo: typeof code === "string" && code
        ? { code, details: details && typeof details === "object" ? details as Record<string, unknown> : null }
        : null,
    });
  }
  private receive(profile: UserModelRoutingResponse, discard: boolean) {
    if (!discard && routingDraftIsDirty(this.state) && this.state.profile) {
      // Keep the edited baseline (default and Agent layers) so the diff stays honest.
      const baseline: UserModelRoutingResponse = { ...profile, revision: this.state.profile.revision, routes: this.state.profile.routes };
      if (this.state.profile.agentLayers) baseline.agentLayers = this.state.profile.agentLayers;
      else delete baseline.agentLayers;
      this.patch({
        profile: baseline,
        conflict: this.state.conflict || profile.revision !== this.state.profile.revision,
        refreshError: "",
      });
    } else {
      this.patch({
        profile, routes: routingDrafts(profile), agentLayers: draftAgentLayers(profile),
        conflict: false, validation: null, commandError: null, refreshError: "",
      });
    }
  }
  private ensureKey = async (): Promise<void> => {
    if (!this.active || !this.visible || this.authInvalid || this.state.busy || this.state.rawToken) return;
    if (this.credentialRead) return this.credentialRead;
    const epoch = this.epoch;
    const visibility = this.visibilityEpoch;
    const sequence = ++this.credentialSequence;
    const abort = new AbortController();
    this.credentialAbort = abort;
    const current = () => this.current(epoch) && this.visible
      && visibility === this.visibilityEpoch && sequence === this.credentialSequence;
    const read = (async () => {
      try {
        const token = await this.services.getToken(abort.signal);
        if (current()) this.patch({ token: token.token, rawToken: token.apiToken || "", showToken: false });
      } catch (error) {
        if (current()) this.failure(error);
      } finally {
        if (current()) { this.credentialRead = null; this.credentialAbort = null; }
      }
    })();
    this.credentialRead = read;
    return read;
  };
  load = async (discard = false): Promise<boolean> => {
    if (!this.active || !this.visible || this.state.busy) return false;
    if (discard) { this.cancelRouteRead(); this.patch({ loading: false }); }
    if (this.state.loading || this.reading) return false;
    this.authInvalid = false;
    const epoch = this.epoch;
    const sequence = ++this.sequence;
    this.reading = true;
    const abort = new AbortController();
    this.routeAbort = abort;
    this.patch({ loading: true, error: "" });
    try {
      const [profile] = await Promise.all([
        this.services.getRouting(abort.signal), this.ensureKey(),
      ]);
      if (!this.current(epoch, sequence)) return false;
      this.receive(profile, discard);
      return true;
    } catch (error) {
      if (this.current(epoch, sequence)) this.failure(error);
      return false;
    } finally {
      if (this.current(epoch, sequence)) {
        this.reading = false;
        this.routeAbort = null;
        this.patch({ loading: false });
      }
    }
  };
  refresh = async (): Promise<void> => {
    if (!this.active || !this.visible || this.authInvalid) return;
    if (this.state.busy) { this.pendingRefresh = true; return; }
    if (!this.state.profile) { await this.load(); return; }
    if (this.state.loading || this.reading) return;
    const epoch = this.epoch;
    const sequence = ++this.sequence;
    this.reading = true;
    const abort = new AbortController();
    this.routeAbort = abort;
    try {
      const profile = await this.services.getRouting(abort.signal);
      if (this.current(epoch, sequence)) this.receive(profile, false);
    } catch (error) {
      if (this.current(epoch, sequence)) this.failure(error, true);
    } finally {
      if (this.current(epoch, sequence)) { this.reading = false; this.routeAbort = null; }
    }
  };
  edit = (update: (routes: DraftModelRoute[]) => DraftModelRoute[]) => {
    if (!this.active || !this.visible || !this.state.profile || this.state.busy || this.state.loading) return;
    this.patch({ routes: update(this.state.routes), error: "", validation: null });
  };
  /** Applies an editor command to one layer; other layers keep their drafts. */
  command = (command: ModelRouteCommand, layer: ModelRoutingLayer = DEFAULT_MODEL_ROUTING_LAYER) => {
    const { profile, routes, agentLayers } = this.state;
    if (!this.active || !this.visible || !profile || this.state.busy || this.state.loading) return;
    if (layer !== DEFAULT_MODEL_ROUTING_LAYER && !agentLayers) return;
    if (command.kind === "restore_change" && this.state.conflict) {
      this.patch({ commandError: "stale_diff" }); return;
    }
    const current = layerModelRoutes(routes, agentLayers, layer);
    const savedRoutes = layer === DEFAULT_MODEL_ROUTING_LAYER
      ? routingDrafts(profile) : agentLayerFor(draftAgentLayers(profile), layer)?.routes || [];
    const result = applyModelRouteCommand(current, command, {
      eligibleShares: profile.eligibleShares, savedRoutes, baseRevision: profile.revision,
    });
    if (layer === DEFAULT_MODEL_ROUTING_LAYER && !agentLayers) {
      this.patch({ routes: result.routes, commandError: result.error?.code || null, error: "", validation: null });
      return result;
    }
    const total = totalModelRouteCount(routes, agentLayers) - current.length + result.routes.length;
    if (result.changed && result.routes.length > current.length && total > MAX_TOTAL_MODEL_ROUTES) {
      const refused: ModelRouteCommandResult = { routes: current, changed: false, error: { code: "too_many_total_routes" } };
      this.patch({ commandError: "too_many_total_routes", error: "", validation: null });
      return refused;
    }
    this.patch(layer === DEFAULT_MODEL_ROUTING_LAYER
      ? { routes: result.routes, commandError: result.error?.code || null, error: "", validation: null }
      : {
        agentLayers: replaceAgentLayer(agentLayers!, layer, item => ({ ...item, routes: result.routes })),
        commandError: result.error?.code || null, error: "", validation: null,
      });
    return result;
  };
  /** Toggles an Agent layer's `enabled` or `strict` draft value. */
  setLayerSetting = (agentKey: AgentKey, setting: ModelRoutingLayerSetting, value: boolean) => {
    const { profile, agentLayers } = this.state;
    if (!this.active || !this.visible || !profile || !agentLayers || this.state.busy || this.state.loading) return;
    this.patch({
      agentLayers: replaceAgentLayer(agentLayers, agentKey, layer => ({ ...layer, [setting]: value })),
      commandError: null, error: "", validation: null,
    });
  };
  setShowToken = (value: boolean | ((value: boolean) => boolean)) => {
    if (!this.active || !this.visible || !this.state.rawToken) return;
    this.patch({ showToken: typeof value === "function" ? value(this.state.showToken) : value });
  };
  save = async (): Promise<void> => {
    const { profile, routes } = this.state;
    if (!this.active || !this.visible || !profile || this.state.busy || this.state.loading || this.state.conflict) return;
    // Layer drafts are saved only when the Router returned layers.
    const agentLayers = profile.agentLayers ? this.state.agentLayers : null;
    const checked = validateModelRoutingLayers(routes, agentLayers);
    const unavailable = hasNewUnavailableRouteTarget(routes, profile) ? DEFAULT_MODEL_ROUTING_LAYER
      : agentLayers?.find(layer => hasNewUnavailableRouteTarget(layer.routes, {
        ...profile, routes: profile.agentLayers?.find(saved => saved.agentKey === layer.agentKey)?.routes || [],
      }))?.agentKey || null;
    const validation = checked?.error || (unavailable ? "target_unavailable" : null);
    if (validation) { this.patch({ validation, validationLayer: checked?.layer || unavailable }); return; }
    const epoch = this.epoch;
    const write = ++this.writeSequence;
    const input = {
      expectedRevision: profile.revision, routes: canonicalModelRoutes(routes),
      ...(agentLayers ? { agentLayers: canonicalAgentLayers(agentLayers) } : {}),
    };
    this.cancelRouteRead();
    const current = () => this.current(epoch) && write === this.writeSequence;
    this.patch({ busy: true, error: "", validation: null });
    try {
      const updated = await this.services.replaceRouting(input);
      if (current()) this.receive(updated, true);
    } catch (error) {
      if (current()) {
        this.failure(error);
        const apiError = error as { status?: number; code?: string } | null;
        if (apiError?.status === 409 && (!apiError.code || apiError.code === "model_routing_revision_conflict")) {
          this.patch({ conflict: true });
        }
      }
    } finally {
      if (current()) this.finishWrite();
    }
  };
  resetToken = async (): Promise<boolean> => {
    if (!this.active || !this.visible || !this.state.profile || this.state.busy || this.state.loading) return false;
    const epoch = this.epoch;
    const visibility = this.visibilityEpoch;
    const write = ++this.writeSequence;
    this.cancelReads();
    const current = () => this.current(epoch) && write === this.writeSequence;
    this.patch({ busy: true, error: "" });
    try {
      const updated = await this.services.resetToken();
      if (!current()) return false;
      const mayReveal = this.visible && visibility === this.visibilityEpoch;
      this.patch({ token: updated.token, rawToken: mayReveal ? updated.apiToken : "", showToken: mayReveal });
      return true;
    } catch (error) {
      if (current()) this.failure(error);
      return false;
    } finally {
      if (current()) this.finishWrite();
    }
  };
  private finishWrite() {
    this.patch({ busy: false });
    const refresh = this.pendingRefresh;
    this.pendingRefresh = false;
    if (this.visible && !this.authInvalid) {
      if (refresh) void this.resume();
      else void this.ensureKey();
    }
  }
}
