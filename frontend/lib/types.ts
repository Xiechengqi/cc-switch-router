import type { ShareOperation, ShareCapabilityPolicy, CapabilityConsent } from "@/lib/share-capabilities";
export type AuthUser = {
  id: string;
  email: string;
};

export type PasswordState = {
  hasPassword: boolean;
  version: number;
  loginEventId?: string | null;
};

export type AuthResult = {
  user: AuthUser;
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  refreshExpiresAt: string;
  password?: PasswordState;
};

export type SessionStatus = {
  password?: PasswordState;
  authenticated: boolean;
  user?: AuthUser;
  expiresAt?: string;
  isAdmin: boolean;
  canAuditClientMarket?: boolean;
  canManageFinance?: boolean;
};

export type MapViewportSettings = {
  visibleStartPx: number;
};

/** The Router's point on the map, set by hand when the IP lookup is wrong. */
export type MapServerLocation = {
  lat: number;
  lon: number;
};

export type MapDisplaySettings = {
  showFlows: boolean;
  showHeat: boolean;
  viewport: MapViewportSettings;
  /** `null` keeps the location found from the Router's public IP. */
  serverLocation?: MapServerLocation | null;
  revision: string;
};

export type MapDisplaySettingsUpdate = {
  expectedRevision: string;
  showFlows?: boolean;
  showHeat?: boolean;
  viewport?: Partial<MapViewportSettings>;
  /** Only the Router owner may send this; `null` goes back to the IP lookup. */
  serverLocation?: MapServerLocation | null;
};

export type AnnouncementSettings = {
  enabled: boolean;
  contentEn: string;
  contentZhCn: string;
  updatedAt: string;
};

export type AnnouncementSettingsUpdate = {
  expectedRevision: string;
  enabled?: boolean;
  contentEn?: string;
  contentZhCn?: string;
};

export type AnnouncementResponse = {
  enabled: boolean;
  revision: string;
  contentEn: string;
  contentZhCn: string;
};

export type DashboardResponse = {
  generatedAt: string;
  stats: {
    clients: number;
    activeShares: number;
    totalActiveRequests: number;
  };
  map: {
    server?: MapPoint;
    countries: CountryMapPoint[];
  };
  mapDisplay: MapDisplaySettings;
  clients: DashboardClient[];
  /** 全量 share 列表；ClientBoard 按 installation 分组为横向卡片。 */
  shares?: ShareView[];
  tickerShares?: DashboardTickerShare[];
  countryCounts?: Record<string, number>;
  countryBoards?: Record<string, CountryBoard>;
  userCountryCounts?: Record<string, number>;
  recentRequestEvents?: RecentRequestEvent[];
};

export type MapPoint = {
  id: string;
  label: string;
  pointType: string;
  platform?: string;
  countryCode?: string;
  country?: string;
  region?: string;
  city?: string;
  lat?: number;
  lon?: number;
  lastSeenAt?: string;
  isActive: boolean;
  activeRequests: number;
};

export type CountryMapPoint = {
  countryCode: string;
  countryCodeIso3: string;
  countryName?: string;
  lat: number;
  lon: number;
  clientCount: number;
  shareCount: number;
  onlineShareCount: number;
  inflightRequests: number;
  clientIds: string[];
};

export type CountryShareBoard = {
  shareId: string;
  shareName: string;
  subdomain: string;
  appType: string;
  isOnline: boolean;
  activeRequests: number;
  operationalState: string;
};

export type CountryClientBoard = {
  installationId: string;
  platform: string;
  label: string;
  ownerEmail?: string;
  shareCount: number;
  operationalState: string;
  shares: CountryShareBoard[];
  overflowShareCount?: number;
};

export type CountryBoard = {
  countryCode: string;
  countryCodeIso3: string;
  countryName?: string;
  lat: number;
  lon: number;
  clientCount: number;
  shareCount: number;
  onlineShareCount: number;
  inflightRequests: number;
  clientIds: string[];
  clients: CountryClientBoard[];
  overflowClientCount?: number;
};

export type RouteState = "active" | "reconnecting" | "offline";

export type OperationalState =
  | "available"
  | "online"
  | "reconnecting"
  | "degraded"
  | "offline"
  | "maintenance"
  | "disabled";

export type OperationalReasonCode =
  | "route_reconnecting"
  | "route_offline"
  | "health_check_failed"
  | "no_online_shares"
  | "partial_share_outage"
  | "parallel_capacity_full"
  | "parallel_capacity_warning"
  | "usage_limit_warning"
  | "expired"
  | "expires_soon"
  | "provider_unavailable"
  | "medium_latency"
  | "high_latency"
  | "edit_pending"
  | "edit_failed"
  | "maintenance_enabled"
  | "manually_disabled";

export type OperationalReason = {
  code: OperationalReasonCode | string;
  severity: "info" | "warning" | "critical" | string;
  startedAt?: string;
  entityType?: "client" | "share" | "provider" | string;
  entityId?: string;
  currentValue?: string;
  threshold?: string;
};

export type OperationalSummary = {
  state: OperationalState;
  primaryReason?: OperationalReason;
  additionalReasonCount: number;
  changedAt?: string;
};

export type ShareServiceReadiness = {
  ready: boolean;
  primaryBlocker?: OperationalReason;
  additionalBlockerCount: number;
};

export type DashboardClientProcessOperation = {
  id: string;
  kind: "shutdown" | "restart";
  /** `requested` until the Client confirms, then `accepted` until it is back (restart) or resumed (shutdown). */
  status: "requested" | "accepted";
  requestedAt: string;
  byRole: "client_owner" | "router_owner" | "tenant";
};

export type DashboardClient = {
  rental?: {state: string; /** Only the seller, tenant and admins see it. */ tenantEmail?: string | null; selfRental: boolean; exclusiveManagement: boolean; migrationRequired?: boolean; controlId?: string; alias?: string};
  canUpgrade?: boolean;
  /** Same rule as `canUpgrade`: the owner while not rented, the tenant while rented. */
  canRestart?: boolean;
  /** The verified owner or the Router owner, while the Client is online and not rented. */
  canShutdown?: boolean;
  /** An open restart or shutdown; only viewers who may act on the Client see it. */
  processOperation?: DashboardClientProcessOperation;
  chatAvailable?: boolean;
  logCollectionEnabled?: boolean;
  /** The owner while not rented, the tenant while rented. */
  canOpenClientConsole?: boolean;
  /** The owner only, and only while not rented. */
  canOpenClientTerminal?: boolean;
  installation: {
    /** The Client supports online leasing (`/_ctl/market/*`). */
    marketLeaseV1?: boolean;
    /** Listed or leased on the online Client Market; exempt from offline removal. */
    marketListed?: boolean;
    id: string;
    platform: string;
    appVersion: string;
    /** Present only when the owner email is verified. */
    ownerEmail?: string;
    region?: string;
    countryCode?: string;
    publicIp?: string;
    createdAt: string;
    lastSeenAt: string;
    provisionSource?: string;
    upgrade?: {
      delegateUpgradeToRouterOwner: boolean;
      updateAvailable: boolean;
      upgradeCapable: boolean;
      commitId?: string;
    };
  };
  clientTunnel?: {
    ownerEmail: string;
    subdomain: string;
    tunnelUrl: string;
    enabled: boolean;
    online: boolean;
    routeState: RouteState;
    routeStateSince?: string;
  };
  /** 该 installation 名下所有独立 share 的 id 集合。 */
  shareIds?: string[];
  /** 该 installation 名下 share 总数；等价于 shareIds.length。 */
  shareCount?: number;
  onlineMinutes24h?: number;
  onlineRate24h?: number;
  observedMinutes24h?: number;
  observationCoverage24h?: number;
  healthChecks?: HealthCheckEntry[];
  healthTimeline?: HealthTimelineBucket[];
  operationalSummary?: OperationalSummary;
  removalAt?: string;
};

export type ClientLogsResponse = {
  installationId: string;
  content: string;
  lines: number;
  limit: number;
  truncated: boolean;
  fetchedAt: string;
};

export type ServerLogScope = "public" | "mine" | "all";

export type ServerLogClient = {
  installationId?: string;
  clientAlias: string;
  subdomain?: string;
  ownerEmail?: string;
  platform: string;
  appVersion: string;
  countryCode?: string;
  region?: string;
  createdAt: string;
  lastSeenAt: string;
  tunnelEnabled?: boolean;
};

export type ServerLogMeta = {
  ingestEnabled: boolean;
  publicEnabled: boolean;
  authenticated: boolean;
  isRouterOwner: boolean;
  scopes: ServerLogScope[];
  clients: ServerLogClient[];
  retentionDays: number;
  publicWindowSeconds: number;
};

export type ServerLogEvent = {
  eventId: string;
  clientAlias: string;
  clientSubdomain?: string;
  installationId?: string;
  streamId?: string;
  sequence?: number;
  occurredAtMs: number;
  receivedAtMs: number;
  level: string;
  target: string;
  message: string;
  fields?: Record<string, unknown>;
  file?: string;
  line?: number;
  serverVersion?: string;
  commitId?: string;
};

export type ServerLogEventsResponse = {
  events: ServerLogEvent[];
  nextCursor?: string;
  publicWindowSeconds?: number;
  serverTimeMs: number;
};

export type ClientSubdomainChangeRequest = {
  subdomain: string;
  /** Set when the name belongs to one of the user's offline Clients; the Router
   * refuses the change if the name's holder is no longer that Client. */
  expectedSourceInstallationId?: string;
};

export type ClientSubdomainChangeResponse = {
  ok: boolean;
  takeoverId: string;
  status: "completed" | "activation_pending" | "recovery_pending";
  mode: "claim_free" | "adopt_offline";
  targetInstallationId: string;
  sourceInstallationId?: string;
  previousSubdomain: string;
  subdomain: string;
  tunnelUrl: string;
  warning?: string;
};

export type ClientSubdomainChangeStatus =
  | "invalid"
  | "reserved"
  | "same"
  | "busy"
  | "taken"
  | "free"
  | "own_offline"
  | "own_online"
  | "own_restarting";

export type ClientSubdomainChangeBlocker =
  | "target_offline"
  | "tunnel_disabled"
  | "change_in_progress"
  | "client_market"
  | "source_client_market"
  | "share_tenants"
  | "process_operation"
  | "rate_limited"
  | "share_label_conflict";

export type ClientSubdomainChangePreview = {
  subdomain: string;
  currentSubdomain: string;
  status: ClientSubdomainChangeStatus;
  /** Why an `invalid` name is invalid (Router wording). */
  message?: string;
  available: boolean;
  blockers: ClientSubdomainChangeBlocker[];
  shareChanges: { shareId: string; shareName: string; from: string; to: string }[];
  /** The offline Client that holds the name, for `own_*` statuses. */
  source?: { installationId: string; subdomain: string; shareCount: number; tenantCount: number };
  changesLeftToday: number;
  tunnelUrl: string;
};

export type ShareTokenPeriod =
  "lifetime" | "day" | "week" | "sevenDays" | "calendarMonth" | "thirtyDays" | "accountReset";

export type AccountQuotaCycle = {
  streamIncarnation: string; sourceRef: string; sourceEpoch: number; bucketId: string;
  cycleId: string; cycleSequence: number; cycleRevision: number;
  startsAtMs: number; endsAtMs?: number | null; observedAtMs: number; eventId: string;
  basis: "upstreamWindow" | "derivedFromWindow" | "knownNaturalBoundary" | "publicAnnouncement" | "redeemConfirmation";
};
export type AccountResetCapability = {
  support: "supported" | "conditional" | "unsupported";
  syncStatus: "ready" | "initializing" | "stale" | "error" | "needsReconcile";
  reason?: string | null; minimumContractVersion: number;
};
export type AccountResetPreview = {
  diagnostics?: { coverageFromMs?: number | null; lastObservedAtMs?: number | null; pendingRequests?: number | null; ledgerError: boolean; boundaryNeedsReconcile: boolean; capacityLimited: boolean; readAtMs: number };
  ledgerHealth?: { revisionCount: number; capacityWarning: boolean; admissionLimit: number; retentionPolicy: string };
  shareId: string; configRevision: number; accountQuotaCycle?: AccountQuotaCycle;
  accountResetCapability: AccountResetCapability; complete: boolean; usageWatermark: number;
  rows: Array<{ email: string; currentTokens?: number | null; expectedTokens?: number | null;
    tokenLimit?: number | null; wouldExceed?: boolean | null; reason?: string | null }>;
};

export type ShareUserPolicy = {
  allowedOperations?: ShareOperation[];
  parallelLimit?: number;
  tokenLimit?: number;
  /** `unpricedUsage` omitted means `zero` (serve and meter unpriced usage at $0). */
  valueQuota?: { limitUsdMicros: string; tariffPolicyId: "api-equivalent-v1" | "api-equivalent-v2"; unpricedUsage?: "zero" | "reject" };
  tokenPeriod: ShareTokenPeriod;
  tokenPeriodAnchorAtMs?: number;
  expiresAt?: number;
};

export type ShareUserUsageRebase = {
  period: ShareTokenPeriod;
  anchorAtMs?: number;
  windowStartsAtMs?: number;
  windowEndsAtMs?: number;
  targetTokens: number;
  observedTokensAtRebase: number;
  observedRequestsAtRebase: number;
  usageWatermark: number;
  appliedAtMs: number;
  appliedBy?: string;
  source: "manual" | "providerReset";
};

export type ShareUserQuotaView = {
  usageWatermark?: number;
  period: ShareTokenPeriod;
  anchorAtMs?: number;
  windowStartsAtMs?: number;
  windowEndsAtMs?: number;
  effectiveTokensUsed: number;
  observedTokensUsed: number;
  manualOffsetTokens: number;
  observedRequestsCount: number;
  rebaseApplies: boolean;
};

export type ShareUserUsageEdit = {
  expectedAccountCycle?: AccountQuotaCycle;
  action: "set" | "clear";
  targetTokens?: number;
  expectedGrantRevision?: number;
  period?: ShareTokenPeriod;
  anchorAtMs?: number;
  source?: "manual" | "providerReset";
};

export type ShareUserUsageEditMap = Record<string, ShareUserUsageEdit>;

export type ShareUserQuotaConversion = { credential: string; targetUsedPicos?: string; targetUsedTokens?: number; reason?: string };
export type ShareUserGrant = {
  /** Local draft only, sent as explicit permission intent when saved. */
  reconfirmOperations?: import("./share-capabilities").ShareOperation[];
  effectiveOperations?: import("./share-capabilities").ShareOperation[];
  quotaConversionId?: string;
  /** Local draft only; the save builder emits an explicit conversion input. */
  quotaUnitConversion?: ShareUserQuotaConversion;
  quotaUnitConversionPolicy?: string;
  valueMetering?: { quotaPolicyEpoch: string; valueMeteredFromMs: number; effectiveFromMs: number; pricingRevision: string };
  pendingValueQuota?: { policy: ShareUserPolicy; effectiveFromMs: number; retainAccess: boolean };
  accountQuotaCycle?: AccountQuotaCycle;
  accountResetCapability?: AccountResetCapability;
  email: string;
  role: "owner" | "shareto";
  active: boolean;
  policy: ShareUserPolicy;
  usage?: Record<string, unknown>;
  usageRebase?: ShareUserUsageRebase;
  usageQuota?: ShareUserQuotaView;
  createdAtMs?: number;
  updatedAtMs?: number;
  revokedAtMs?: number;
  revision?: number;
  manager?: "owner" | "manual" | "routerShareMarket";
  entitlementId?: string;
};

export type ShareUserGrantMap = Record<string, ShareUserGrant>;

export type ShareView = {
  grantCapabilityPolicy?: boolean;
  capabilityPolicy?: ShareCapabilityPolicy;
  providerIdentity?: PublicProviderIdentity;
  routerId?: string;
  shareId: string;
  capacityPoolId: string;
  shareName: string;
  ownerEmail?: string;
  description?: string;
  freeAccess: boolean;
  subdomain: string;
  canViewSecret?: boolean;
  /** Server-authorized account display permission; independent of management. */
  canViewAccountIdentity?: boolean;
  canManage?: boolean;
  canEditSettings?: boolean;
  activeEdit?: ShareEditView;
  appType: string;
  providerId?: string;
  /** 全部 app/provider bindings（{app: provider_id}）。 */
  bindings?: Record<string, string>;
  tokenLimit: number;
  parallelLimit: number;
  tokensUsed: number;
  requestsCount: number;
  shareStatus: string;
  createdAt: string;
  expiresAt: string;
  isOnline: boolean;
  routeState: RouteState;
  routeStateSince?: string;
  activeRequests: number;
  activeRequestsByApp?: Record<string, number>;
  activeRequestsByUser?: Record<string, Record<string, number>>;
  tokensUsedByApp?: Record<string, number>;
  requestsCountByApp?: Record<string, number>;
  onlineMinutes24h?: number;
  onlineRate24h: number;
  observedMinutes24h?: number;
  observationCoverage24h?: number;
  recentRequests?: ShareRequestLog[];
  healthChecks?: HealthCheckEntry[];
  healthTimeline?: HealthTimelineBucket[];
  recentModelHealthChecks?: ShareModelHealthCheck[];
  support?: ShareSupport;
  appRuntimes?: ShareAppRuntimes;
  appProviders?: ShareAppProviders;
  modelHealth?: ShareModelHealthSummary;
  modelHealthStatus?: ShareModelHealthStatus;
  liveModelHealthStatus?: ShareModelHealthStatus;
  operationalSummary?: OperationalSummary;
  /** 后端权威的服务就绪结果；缺失时兼容旧 Router 响应。 */
  serviceReadiness?: ShareServiceReadiness;
  userGrants?: ShareUserGrantMap;
  supportedUserTokenPeriods?: ShareTokenPeriod[];
  configRevision?: number;
  autoStart?: boolean;
  allowPersonalCredits?: boolean;
  autoConsumeBankedReset?: boolean;
  bankedResetExpiryLeadMinutes?: number;
  previousResponseCacheEnabled?: boolean;
  grokMediaPolicy?: GrokMediaPolicy;
};

export type GrokMediaPolicy = {
  imageGenerationEnabled: boolean;
  imageEditEnabled: boolean;
  videoGenerationEnabled: boolean;
};

export type ShareClientBan = {
  id: string;
  shareId: string;
  clientIp: string;
  reasonCode: string;
  failureCount: number;
  firstFailureAt: string;
  lastFailureAt: string;
  bannedAt: string;
  bannedUntil: string;
};

export type ShareClientBanPage = {
  items: ShareClientBan[];
  nextCursor?: string;
};

export type ShareClientUnbanResponse = {
  ok: boolean;
  banId: string;
  alreadyUnbanned: boolean;
};

export type ShareSettingsPatch = {
  grantCapabilityEdits?: Record<string, import("./share-grant-capabilities").GrantCapabilityEdit>;
  capabilityPolicy?: ShareCapabilityPolicy; capabilityConsent?: CapabilityConsent;
  expectedAccountCycle?: AccountQuotaCycle;
  ownerEmail?: string;
  description?: string | null;
  freeAccess?: boolean;
  tokenLimit?: number;
  parallelLimit?: number;
  expiresAt?: string;
  autoStart?: boolean;
  allowPersonalCredits?: boolean;
  autoConsumeBankedReset?: boolean;
  bankedResetExpiryLeadMinutes?: number;
  previousResponseCacheEnabled?: boolean;
  grokMediaPolicy?: GrokMediaPolicy;
  support?: ShareSupport;
  userGrants?: ShareUserGrantMap;
  userUsageEdits?: ShareUserUsageEditMap;
  userValueUsageInitializations?: ShareUserValueUsageInitializationMap;
  userQuotaConversions?: Record<string, ShareUserQuotaConversion>;
  userGrantEdits?: Record<string, { expectedRevision: number; policy: ShareUserPolicy | null }>;
  managedGrant?: {
    operationId: string;
    entitlementId: string;
    shareSequence: number;
    expectedConfigRevision: number;
    action: "upsert" | "revoke";
    email: string;
    policy?: ShareUserPolicy;
  };
};

export type ShareUserValueUsageInitializationMap = Record<string, {
  targetPicos: string;
  windowId: string;
  reason: string;
}>;

export type ShareApiAuthResponse = {
  authenticated: boolean;
  user?: {
    email: string;
    scopes: string[];
  };
  canManage: boolean;
};

export type ShareApiContextResponse = {
  mode: "share";
  shareId: string;
  subdomain: string;
};

export type ShareApiShareResponse = {
  share: ShareView;
  auth: ShareApiAuthResponse;
};

export type ShareEditView = {
  id: string;
  shareId: string;
  installationId: string;
  revision: number;
  status: "pending" | "applied" | "rejected" | string;
  patch: ShareSettingsPatch;
  createdByEmail: string;
  createdAt: string;
  updatedAt: string;
  appliedAt?: string;
  errorMessage?: string;
};

export type UserApiTokenStatus = {
  prefix: string;
  createdAt: string;
  lastUsedAt?: string;
  scopes: string[];
};

export type UserApiTokenResponse = {
  apiToken?: string;
  token: UserApiTokenStatus;
};

export type UserApiTokenResetResponse = {
  apiToken: string;
  token: UserApiTokenStatus;
};

export type ModelRoutingApp = "claude" | "codex" | "gemini";

export type UserModelRouteInput = {
  appType: ModelRoutingApp;
  requestedModel: string;
  targetShareId: string;
  /** Ordered failover Share ids after the primary target. */
  candidates?: string[];
};

export type UserModelRoute = UserModelRouteInput & {
  id: string;
  createdAt: string;
  updatedAt: string;
};

export type UserModelRoutingShareCapability = {
  app: ModelRoutingApp | string;
  healthFingerprint?: string;
  modelHealthStatus?: ShareModelHealthStatus;
  liveModelHealthStatus?: ShareModelHealthStatus;
  providerName?: string;
  providerType?: string;
  kind?: string;
  apiUrl?: string;
  subscriptionLevel?: string;
  /** Browser projection: complete for authorized viewers, masked otherwise. */
  accountLabel?: string;
  accountEmail?: string;
  modelPolicy?: ShareProviderModelPolicy;
  models?: Array<{ slot?: string; actualModel?: string }>;
  quota?: ShareUpstreamProvider["quota"];
};

export type UserModelRoutingShare = {
  providerIdentity?: PublicProviderIdentity;
  shareId: string;
  shareName: string;
  subdomain: string;
  directApiUrl: string;
  access: "owner" | "shared" | "free" | string;
  freeAccess: boolean;
  canViewAccountIdentity?: boolean;
  apps: ModelRoutingApp[];
  appCapabilities?: UserModelRoutingShareCapability[];
  /** Share-level account health, shared with the All view; appType is the observed protocol. */
  modelHealthStatus?: ShareModelHealthStatus;
  liveModelHealthStatus?: ShareModelHealthStatus;
  isOnline: boolean;
};

export type UserModelRoutingResponse = {
  enabled: boolean;
  apiBaseUrl: string;
  revision: number;
  routes: UserModelRoute[];
  eligibleShares: UserModelRoutingShare[];
  updatedAt?: string;
  testCapabilities?: { savedRoute: boolean; revisionCheck: boolean; totalTimeoutMs: number; maxAttempts: number; responsePreviewBytes: number };
  routeRecentResults?: ModelRouteRecentResult[];
  /** Agent-aware routing (plan §6.2). Present only on Routers that support
   * layers: always six entries in fixed order. `routes` stays the default layer. */
  agentLayers?: UserModelRoutingAgentLayer[];
  agentDetection?: { mode: DetectionMode; ruleset: string };
  /** Only while an Owner capture session covers this user (plan §10.9). */
  agentCapture?: { until: string };
};

/** Which layer a rule came from: the Agent's own layer or the default one. */
export type ModelRoutingMatchedLayer = "agent" | "default";

/** A protocol with any rule here uses only this layer's rules; one with none
 * inherits the default layer. There are no per-layer switches. */
export type UserModelRoutingAgentLayer = {
  agentKey: AgentKey;
  routes: UserModelRoute[];
};

export type UserModelRoutingAgentLayerInput = {
  agentKey: AgentKey;
  routes: UserModelRouteInput[];
};

export type ReplaceUserModelRoutingRequest = {
  expectedRevision: number;
  routes: UserModelRouteInput[];
  /** Replaces every Agent layer. Sent only to Routers whose GET returned `agentLayers`. */
  agentLayers?: UserModelRoutingAgentLayerInput[];
};

export type UserModelRoutingTestRequest = {
  appType: ModelRoutingApp;
  requestedModel: string;
  mode?: "primary" | "saved_route";
  expectedRevision?: number;
  /** Test an Agent layer's rules; omitted = default layer. */
  agentKey?: AgentKey;
};

/** `POST /v1/me/model-routing/resolve`: read-only dry run, nothing is sent upstream. */
export type ModelRoutingResolveRequest = {
  agentKey?: AgentKey | null;
  appType: ModelRoutingApp;
  model: string;
};

export type ModelRoutingResolveCandidateStatus =
  | "eligible" | "offline" | "circuit_open" | "missing" | "app_unavailable" | "unauthorized";

export type ModelRoutingResolveCandidate = {
  targetShareId: string;
  /** 0 = primary. */
  position: number;
  status: ModelRoutingResolveCandidateStatus;
};

export type ModelRoutingResolveResponse = {
  agentKey: AgentKey | null;
  appType: ModelRoutingApp;
  model: string;
  revision: number;
  /** The Agent layer has its own rules for this protocol, so the default layer is skipped. */
  strict: boolean;
  matched: boolean;
  matchedLayer: ModelRoutingMatchedLayer | null;
  inherited: boolean;
  routeId: string | null;
  /** The matched rule key; `*` for the wildcard. */
  ruleModel: string | null;
  matchedWildcard: boolean;
  candidates: ModelRoutingResolveCandidate[];
  error: { code: string; message: string; details: Record<string, unknown> } | null;
};

export type ModelRouteBodyState = "complete" | "truncated" | "read_error" | "timeout";
export type ModelRouteAttempt = {
  targetShareId: string; position: number; outcome: "missing" | "app_unavailable" | "unauthorized"
    | "model_blocked" | "breaker_open" | "offline" | "response" | "ingress_rejected"
    /** Only from Routers that still capped forwards at four. */
    | "budget_exhausted";
  statusCode?: number; durationMs: number;
};
/** Plan P5-1: one unified-API request as the Router executed it. */
export type ModelRouteTrafficPhase = "routing" | "streaming" | "complete" | "interrupted";
export type ModelRouteTrafficEvent = {
  sequence: string; appType: ModelRoutingApp; requestedModel: string;
  routeId?: string; revision?: number; matchedWildcard: boolean; startedAt: string;
  phase: ModelRouteTrafficPhase; statusCode?: number; errorCode?: string;
  targetShareId?: string; position?: number; continuedSearch: boolean;
  attempts: ModelRouteAttempt[]; headersMs?: number; durationMs?: number;
  /** Agent-aware Routers always send the fields below; older ones omit them
   * (see `normalizeTrafficEvent`). `agentKey` is set even when only observed. */
  agentKey?: AgentKey | null; detectionSource?: AgentDetectionSource; variant?: string | null;
  conflict?: boolean; matchedLayer?: ModelRoutingMatchedLayer | null; inherited?: boolean;
  ruleset?: string;
  /** A fingerprint found an Agent, but the Owner mode is not `route`, so it did not pick the layer. */
  observed?: boolean;
};
export type ModelRouteTrafficSnapshot = {
  instanceId: string; cursor: string; reset: boolean;
  windowSeconds: number; perUserCapacity: number; events: ModelRouteTrafficEvent[];
};
export type ModelRouteRecentResult = {
  routeId: string; revision: number; requestSequence: string; observedAt: string;
  source: "request" | "diagnostic"; phase: "response_headers" | "body_complete" | "body_incomplete";
  targetShareId?: string; position?: number; statusCode?: number;
  continuedSearch: boolean; usedBackup: boolean; bodyState?: ModelRouteBodyState;
};

export type UserModelRoutingTestHttp = {
  statusCode: number;
  statusText: string;
  headers: [string, string][];
  bodyText: string;
  bodyTruncated: boolean;
};

export type UserModelRoutingTestResponse = {
  success: boolean;
  appType: ModelRoutingApp;
  requestedModel: string;
  curl: string;
  targetShareId?: string;
  matchedWildcard: boolean;
  response?: UserModelRoutingTestHttp;
  durationMs: number;
  error?: string;
  code?: string;
  mode?: "primary" | "saved_route";
  revision?: number;
  routeId?: string;
  attempts?: ModelRouteAttempt[];
  bodyState?: ModelRouteBodyState;
  agentKey?: AgentKey | null;
  matchedLayer?: ModelRoutingMatchedLayer | null;
  inherited?: boolean;
};

export type NotificationChannelSettings = {
  channel: string;
  enabled: boolean;
  available: boolean;
  state: "ready" | "unbound" | "invalid" | string;
  targetLabel?: string;
  providerLabel?: string;
  verifiedAt?: string;
};

/** GET/PATCH /v1/me/notifications */
export type NotificationSettings = {
  email: string;
  /** The single channel notifications are delivered on. */
  deliveryChannel: string;
  channels: NotificationChannelSettings[];
  telegramBotConfigured: boolean;
  telegramBotStatus: "disabled" | "reconciling" | "ready" | "error" | string;
  telegramBotTransportStatus?: string;
  telegramBotUsername?: string;
  telegramBotFailureCode?: string;
  telegramBotFailureHint?: string;
  telegramBotFailureDetails?: Record<string, unknown>;
  telegramBotLastFailureAt?: string;
};

export type UserNotificationHistoryItem = {
  id: string;
  channel: string;
  deliveryKind: string;
  eventKind: string;
  eventCount: number;
  title: string;
  body: string;
  targetLabel: string;
  status: "sent" | "pending" | "failed" | "suppressed" | string;
  attempts: number;
  createdAt: string;
  sentAt?: string | null;
  nextAttemptAt?: string | null;
  failureCode?: string | null;
};

export type UserNotificationHistoryResponse = {
  items: UserNotificationHistoryItem[];
  nextCursor?: string | null;
};

/** POST /v1/me/notifications/telegram/bind-link — single use, short lived. */
export type TelegramBindLink = {
  url: string;
  token: string;
  botUsername: string;
  expiresAt: string;
};

export type AccountUsagePeriod = "24h" | "7d" | "30d";

export type UsageTokenTotals = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalTokens: number;
};

export type UsageModelRow = UsageTokenTotals & {
  model: string;
};

export type UsageDailyBucket = UsageTokenTotals & {
  date: string;
};

export type UsageCallerRow = UsageTokenTotals & {
  email: string;
};

export type UsageShareRow = UsageTokenTotals & {
  shareId: string;
  shareName?: string;
  models?: UsageModelRow[];
};

export type AccountUsageResponse = UsageTokenTotals & {
  period: AccountUsagePeriod | string;
  bucketGranularity?: "hour" | "day" | string;
  days: number;
  models: UsageModelRow[];
  daily: UsageDailyBucket[];
  byShare?: UsageShareRow[];
};

export type ProviderShareUsage = UsageTokenTotals & {
  shareId: string;
  shareName?: string;
  models: UsageModelRow[];
  callers?: UsageCallerRow[];
};

export type ProviderInstallationUsage = UsageTokenTotals & {
  installationId: string;
  label?: string;
  shares: ProviderShareUsage[];
};

export type ProviderUsageResponse = UsageTokenTotals & {
  period: AccountUsagePeriod | string;
  bucketGranularity?: "hour" | "day" | string;
  days: number;
  installations: ProviderInstallationUsage[];
  /** Absent from routers older than the provider trend. */
  daily?: UsageDailyBucket[];
};

export type UsageCardSettingsResponse = {
  userId: string;
  email: string;
  publicStatsEnabled: boolean;
};

export type UpdateUsageCardSettingsRequest = {
  publicStatsEnabled: boolean;
};

export type ShareRequestLog = {
  exportSequence?: number;
  requestId: string;
  requestKind?: "text" | "image" | "video" | string;
  operation?: string;
  parentRequestId?: string;
  shareId?: string;
  shareName?: string;
  providerId?: string;
  providerName?: string;
  appType?: string;
  model: string;
  requestModel?: string;
  requestAgent: string;
  /** Agent CLI the Router recognised; display only, absent when unknown. */
  agentKey?: AgentKey | null;
  requestedModel?: string;
  actualModel?: string;
  actualModelSource?: string;
  requestedReasoningEffort?: string;
  effectiveReasoningEffort?: string;
  clientServiceTier?: string;
  effectiveServiceTier?: string;
  serviceTierDecision?: string;
  usageState?:
    "pending" | "observed" | "missing" | "parse_error" | "interrupted" | "not_applicable" | string;
  streamStatus?: string;
  usageRevision?: number;
  statusCode: number;
  latencyMs: number;
  firstTokenMs?: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  cacheUsageObserved?: boolean;
  usageEstimated?: boolean;
  isStreaming?: boolean;
  isHealthCheck?: boolean;
  userEmail?: string;
  userCountry?: string;
  userCountryIso3?: string;
  errorMessage?: string;
  mediaTaskId?: string;
  mediaStatus?: string;
  videoDurationSeconds?: number;
  videoResolution?: string;
  videoAspectRatio?: string;
  createdAt: number;
};

export type ShareRequestLogsPage = {
  logs: ShareRequestLog[];
  nextCursor?: string;
  hasMore: boolean;
};

export type ShareRecentError = {
  id: string;
  shareId: string;
  requestId?: string;
  capturedAt: string;
  statusCode: number;
  method?: string;
  path?: string;
  contentType?: string;
  callerEmail?: string;
  bodyText: string;
  bodyTruncated: boolean;
  bodyCaptureReason:
    | "buffered"
    | "sse_not_buffered"
    | "empty_body"
    | "read_failed"
    | "router_local"
    | string;
};

export type ShareRecentErrorsResponse = {
  errors: ShareRecentError[];
};

export type ShareRequestedModelBlocks = {
  shareId: string;
  revision: number;
  blockedModelsByApp: Partial<Record<"claude" | "codex" | "gemini", string[]>>;
  updatedAt?: string;
};

export type ImageGenerationRequestLog = {
  requestId: string;
  shareId: string;
  shareName: string;
  installationId: string;
  providerId: string;
  providerName: string;
  appType: string;
  model: string;
  status: "running" | "succeeded" | "failed" | string;
  statusCode?: number;
  latencyMs: number;
  createdAt: number;
  completedAt?: number;
  promptPreview?: string;
  errorMessage?: string;
  resultMimeType?: string;
  resultSizeBytes?: number;
  resultUrl?: string;
  createdByEmail?: string;
  userCountry?: string;
};

export type ShareUsageDailyBucket = {
  date: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalTokens: number;
};

export type ShareUsageEmailRow = {
  email: string;
  role: "owner" | "shareto" | "gateway" | "deprecated" | string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalTokens: number;
  percent: number;
  equivalentUsdMicros: string | null;
  pricedCoveragePercent: number;
  daily: ShareUsageDailyBucket[];
};

export type ShareUsageByEmailResponse = {
  shareId: string;
  period: "24h" | "1w" | "30d" | string;
  bucketGranularity?: "hour" | "day" | string;
  days: number;
  totalTokens: number;
  equivalentUsdMicros: string | null;
  pricedCoveragePercent: number;
  rows: ShareUsageEmailRow[];
};

export type ShareUserLimitStatusRow = {
  email: string;
  role: string;
  manager?: ShareUserGrant["manager"];
  parallelLimit?: number;
  tokenLimit?: number;
  tokenPeriod: ShareTokenPeriod;
  tokenPeriodAnchorAtMs?: number;
  expiresAt?: number;
  tokensUsed: number | null;
  quotaStatus?: string;
  percent?: number;
  windowStartsAt?: string | null;
  resetsAt?: string | null;
  /** UI only: the enforced Token limit is not known yet (a USD policy is scheduled, no live row). */
  limitUnknown?: boolean;
  /** Site-wide counted request-moderation blocks in the last 30 days; Share managers only, absent at 0. */
  violations30d?: number;
};

export type ShareUserLimitStatusResponse = {
  shareId: string;
  rows: ShareUserLimitStatusRow[];
};

/**
 * §9 notes enum. Kept as a closed union so a backend addition is a type error
 * here rather than a silently unlabelled chip; `audit:model-prices` asserts
 * this list, the Rust enum and the i18n keys stay in lockstep.
 */
export type ShareUsagePricingNote =
  | "priceKeyNotFound"
  | "cacheWriteAssumed5m"
  | "longContextApplied"
  | "serviceTierFellBack"
  | "contextTierFellBack"
  | "unknownServiceTier"
  | "usageStateNotFullyObserved";

export type ShareUserUsagePriceLine = {
  kind: "input" | "output" | "cacheRead" | "cacheWrite";
  tokens: number;
  rateMicrosPer1m: number;
  /** Micro-USD as a decimal string; never parse with `Number`. */
  amountMicros: string;
};

export type ShareUserUsageModelRow = {
  modelKey: string;
  priceKey?: string;
  displayName: string;
  appType: string;
  serviceTier: "standard" | "priority" | "flex" | "ultrafast";
  contextTier: "base" | "long";
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  unattributed: number;
  total: number;
  requestCount: number;
  /** An amount was actually computed for this row. */
  priced: boolean;
  /** Which price set produced the amount; absent when unpriced or from an older Router. */
  priceSource?: "catalog" | "owner";
  /**
   * The row has tokens but no price: it is metered at $0. Absent from older
   * Routers, which still blocked such usage instead.
   */
  unpriced?: boolean;
  equivalentUsdMicros?: string;
  lines: ShareUserUsagePriceLine[];
  notes: ShareUsagePricingNote[];
};

export type ShareUserUsageTotals = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  unattributed: number;
  total: number;
};

export type ShareUserUsageBreakdownRow = {
  email: string;
  windowStartsAt?: string | null;
  resetsAt?: string | null;
  /** §10: the quota column carries a rebase offset the breakdown cannot show. */
  rebaseApplied: boolean;
  observedTotals: ShareUserUsageTotals;
  equivalentUsdMicros?: string;
  pricedCoveragePercent: number;
  estimatedRequestPercent: number;
  byModel: ShareUserUsageModelRow[];
  notes: ShareUsagePricingNote[];
  /** Tokens of this window metered at $0 because their model has no price. */
  unpricedTokens?: number;
  unpricedModels?: string[];
};

export type ShareUserUsageBreakdownResponse = {
  shareId: string;
  pricingRevision: string;
  pricedAt: number;
  rows: ShareUserUsageBreakdownRow[];
  /** The caller manages the Share and may set prices for its client. */
  canSetPrice?: boolean;
  /** The caller is a Router admin and may set Router-wide prices. */
  canSetGlobalPrice?: boolean;
};

/** Decimal USD per 1M tokens, exactly as typed; never parsed with `Number`. */
export type ShareModelPriceRates = {
  inputUsdPer1m: string;
  outputUsdPer1m: string;
  cacheReadUsdPer1m: string;
  cacheWrite5mUsdPer1m: string;
  cacheWrite1hUsdPer1m?: string;
};

/** A price the Share owner set for one model on the Share's client (installation). */
export type OwnerModelPrice = {
  modelKey: string;
  displayName: string;
  rates: ShareModelPriceRates;
  version: number;
  updatedAtMs: number;
  updatedBy: string;
  /**
   * The catalog prices this model now, so this owner price no longer applies
   * (owner prices only fill models the catalog doesn't price). Absent on older Routers.
   */
  shadowed?: boolean;
};

export type ShareModelPricesResponse = {
  installationId: string;
  prices: OwnerModelPrice[];
};

export type ShareModelPriceUpsertResult = {
  price: OwnerModelPrice;
  effectiveFromMs: number;
};

export type ShareModelPriceDeleteResult = {
  deleted: true;
  effectiveFromMs: number;
};

export type ShareModelPriceSuggestion = {
  modelKey: string;
  displayName: string;
  rates: ShareModelPriceRates;
};

export type ShareModelPriceSuggestionsResponse = {
  suggestions: ShareModelPriceSuggestion[];
};

export type AdminModelPriceResult = {
  modelKey: string;
  displayName: string;
  effectiveFrom: number;
  pricingRevision: string;
  executionTariff?: {state: "pending" | "published" | "unknown"; revision: string | null; effectiveFromMs: number | null};
};

export type AdminModelPriceRates = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h?: number;
};

export type AdminModelPriceListItem = {
  modelKey: string;
  displayName: string;
  priced: boolean;
  source?: "derived" | "admin" | null;
  discoveredFrom: Array<"catalog" | "share" | "usage" | "admin">;
  effectiveFrom?: number | null;
  ratesMicrosPer1m?: AdminModelPriceRates;
};

export type AdminModelPriceList = {
  pricingRevision: string;
  total: number;
  priced: number;
  unpriced: number;
  adminOverrides: number;
  models: AdminModelPriceListItem[];
};

export type AdminModelPriceHistoryItem = {
  effectiveFrom: number;
  effectiveTo?: number | null;
  displayName: string;
  source: "derived" | "admin";
  current: boolean;
  ratesMicrosPer1m: AdminModelPriceRates;
};

/** email (lowercased) -> breakdown row. */
export type ShareUserUsageBreakdownMap = Record<string, ShareUserUsageBreakdownRow>;

export type ShareListingPricingRates = {
  input: string;
  output: string;
  cacheRead: string;
  cacheWrite5m: string;
};

export type ShareListingPricingModel = {
  modelKey: string;
  displayName: string;
  rates: ShareListingPricingRates;
  longContextThreshold?: number;
};

export type ShareListingUsageMix = {
  windowDays: number;
  composition: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
  modelShare: { modelKey: string; displayName: string; share: number }[];
  staleAfter: number;
};

export type ShareListingPricingResponse = {
  listingId: string;
  catalogRevision: string;
  models: ShareListingPricingModel[];
  /** `null` below the k-anonymity floor, or when the rollup has no bucket yet. */
  usageMix: ShareListingUsageMix | null;
};

export type ShareModelHealthCheck = {
  requestId: string;
  shareId: string;
  subdomain: string;
  appType: string;
  requestedModel: string;
  actualModel: string;
  status: string;
  statusCode?: number;
  latencyMs: number;
  firstTokenMs?: number;
  errorMessage?: string;
  checkedAt: number;
  source: string;
};

export type DashboardTickerShare = {
  shareId: string;
  shareName: string;
  subdomain: string;
  recentRequests: ShareRequestLog[];
};

export type RecentRequestEvent = {
  requestId: string;
  shareId?: string;
  shareName?: string;
  shareSubdomain?: string;
  subdomain?: string;
  countryCode?: string;
  userCountry?: string;
  userCountryIso3?: string;
  userEmail?: string;
  startedAt?: string;
  createdAt?: string;
  isInflight?: boolean;
  latencyMs?: number;
  requestAgent?: string;
  /** Agent CLI the Router recognised; display only, absent when unknown. */
  agentKey?: AgentKey | null;
  requestedModel?: string;
  actualModel?: string;
  model?: string;
  statusCode?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  totalTokens?: number;
  usageState?:
    "pending" | "observed" | "missing" | "parse_error" | "interrupted" | string;
  streamStatus?: string;
  usageRevision?: number;
  isHealthCheck?: boolean;
  healthStatus?: string;
  healthAppType?: string;
  healthModel?: string;
};

export type ShareSupport = {
  claude?: boolean;
  codex?: boolean;
  gemini?: boolean;
};

export type ModelHealthSummary = {
  appType: string;
  requestedModel: string;
  actualModel: string;
  status: "success" | "failed" | "skipped" | string;
  recentResults?: string[];
  checkedAt?: number;
  lastCheckedAt?: number;
  lastSuccessAt?: number;
  lastFailedAt?: number;
  errorMessage?: string;
  statusCode?: number;
  latencyMs?: number;
  source?: string;
  providerId?: string;
  providerName?: string;
};

export type ShareModelHealthSummary = {
  claude?: ModelHealthSummary[];
  codex?: ModelHealthSummary[];
  gemini?: ModelHealthSummary[];
};

export type ShareModelHealthStatus = {
  state: "healthy" | "degraded" | "unavailable" | "unknown";
  appType?: string;
  model?: string;
  healthFingerprint?: string;
  checkedAt?: number;
  staleAt?: number;
  statusCode?: number;
  reasonCode: string;
  recentResults: string[];
  source?: "periodic" | "server_manual" | "router_connection_test";
  latencyMs?: number;
};

export type ShareProviderModelPolicyScope = "global" | "per_app";
export type ShareProviderModelPolicySource =
  "bundle_global" | "app_independent" | "profile_fixed";
export type ShareProviderModelPolicy =
  { mode: "passthrough" } | { mode: "single"; upstreamModel: string };

export type ProviderModelProbe = {
  apiType: "openai" | "anthropic" | "gemini" | string;
  requestedModel: string;
  wireModel: string;
  method: "POST" | string;
  path: string;
  body: Record<string, unknown>;
  stream: boolean;
  responseMode: "json" | "anthropic_sse" | "responses_sse" | "gemini_sse" | string;
  payloadRevision: number;
  healthFingerprint?: string;
};

export type ShareUpstreamQuotaTierHint = {
  name: string;
  label: string;
  scope: "account" | "model_family" | string;
  capacityPool: string;
  modelFamily?: string;
  relativeWeeklyCapacity?: number;
  source: string;
  reason: string;
};

export type ShareUpstreamProvider = {
  providerName?: string;
  kind?: string;
  app?: string;
  providerType?: string;
  /** Read-only display values: masked by Router for unauthorized viewers. */
  accountLabel?: string;
  accountEmail?: string;
  subscriptionLevel?: string;
  apiUrl?: string;
  quota?: {
    status?: string;
    plan?: string;
    credentialMessage?: string;
    activityCost?: string;
    queriedAt?: number;
    subscriptionPeriodEnd?: string;
    availability?: string;
    blockedUntil?: string;
    blockedReason?: string;
    blockedScope?: string;
    tiers?: Array<{
      name?: string;
      label?: string;
      utilization?: number;
      resetsAt?: string;
      used?: number;
      limit?: number;
      unit?: string;
      scope?: "account" | "model_family";
      capacityPool?: string;
      modelFamily?: string;
      relativeWeeklyCapacity?: number;
      source?: string;
      expiresAt?: string;
    }>;
    unobservedTiers?: ShareUpstreamQuotaTierHint[];
    bankedReset?: {
      availableCount: number;
      detailsAvailable: boolean;
      expiresAt?: string[];
    };
    providerUsage?: {
      status: "complete" | "unavailable";
      source: "buddy_official_request_usage";
      scope: "account";
      timezone: "UTC" | "Asia/Shanghai";
      collectedAt: number;
      rangeStart?: string;
      rangeEnd?: string;
      usageToday?: number;
      usage7Days?: number;
      usageThisMonth?: number;
      usageTotal?: number;
      requestCount?: number;
    };
  };
  models?: Array<{
    slot?: string;
    actualModel?: string;
  }>;
  modelPolicyScope?: ShareProviderModelPolicyScope;
  modelPolicySource?: ShareProviderModelPolicySource;
  modelPolicy?: ShareProviderModelPolicy;
  modelProbe?: ProviderModelProbe;
};

export type ShareAppProvider = {
  geminiIngress?: { profileId: string; driverId: string };
  providerIdentity?: PublicProviderIdentity & { revision: number };
  id: string;
  name: string;
  app: "claude" | "codex" | "gemini" | string;
  bundleId?: string;
  supportedApps?: string[];
  kind?: string;
  providerType?: string;
  isCurrent?: boolean;
  enabled?: boolean;
  codexImageGenerationEnabled?: boolean;
  /** Read-only display values: masked by Router for unauthorized viewers. */
  accountLabel?: string;
  accountEmail?: string;
  subscriptionLevel?: string;
  apiUrl?: string;
  quota?: ShareUpstreamProvider["quota"];
  models?: ShareUpstreamProvider["models"];
  modelPolicyScope?: ShareProviderModelPolicyScope;
  modelPolicySource?: ShareProviderModelPolicySource;
  modelPolicy?: ShareProviderModelPolicy;
  modelProbe?: ProviderModelProbe;
};

export type ShareAppProviders = {
  claude?: ShareAppProvider[];
  codex?: ShareAppProvider[];
  gemini?: ShareAppProvider[];
};

export type ShareAppRuntimes = {
  claude?: ShareUpstreamProvider;
  codex?: ShareUpstreamProvider;
  gemini?: ShareUpstreamProvider;
  kiro?: ShareUpstreamProvider;
  cursor?: ShareUpstreamProvider;
  antigravity?: ShareUpstreamProvider;
  copilot?: ShareUpstreamProvider;
};

export type HealthCheckEntry = {
  checkedAt: number;
  isHealthy: boolean;
};

export type HealthTimelineBucket = {
  startAt: string;
  endAt: string;
  status: "healthy" | "degraded" | "unhealthy" | "offline" | "unknown" | string;
  score: number;
  onlineMinutes: number;
  observedMinutes: number;
  requestCount: number;
  failureCount: number;
};

export type SettingsCategoryId =
  | "site_access"
  | "accounts_security"
  | "marketplace"
  | "wallet"
  | "notifications"
  | "monitoring"
  | "data_retention"
  | "connectivity"
  | "deployment";

/** essential: shown; advanced: collapsed; bootstrap: read-only; managed: hidden. */
export type SettingsTier = "essential" | "advanced" | "bootstrap" | "managed";

export type SettingsPanelId =
  | "federation"
  | "map_display"
  | "announcement"
  | "provision_key"
  | "model_prices"
  | "market_orders"
  | "rental_terms"
  | "provider_commission"
  | "wallet_general"
  | "payment_channels"
  | "wallet_risk"
  | "wallet_vouchers"
  | "email_health"
  | "telegram_health"
  | "bark_health"
  | "request_moderation";

export type SettingsSection = {
  id: string;
  category: SettingsCategoryId;
  label: string;
  groups: string[];
  panels: SettingsPanelId[];
};

export type SettingsCategory = {
  id: SettingsCategoryId;
  label: string;
  description: string;
  fieldCount: number;
};

export type SettingsField = {
  key: string;
  label: string;
  group: string;
  category: SettingsCategoryId;
  section: string;
  tier: SettingsTier;
  fieldType:
    | "text"
    | "select"
    | "int"
    | "decimal"
    | "bool"
    | "path"
    | "url"
    | "email"
    | "email_list"
    | "ip_list"
    | "url_list"
    | "secret";
  required: boolean;
  restartRequired: boolean;
  risk: "normal" | "caution" | "critical";
  default?: string | null;
  description: string;
  placeholder?: string | null;
  unit?: string | null;
  constraints: {
    min?: number;
    max?: number;
    step?: number;
    minItems?: number;
    maxItems?: number;
  };
  dependencies?: Array<{ key: string; equals: string }>;
  options?: string[];
};

export type SettingsSchema = {
  fields: SettingsField[];
  groups: string[];
  categories: SettingsCategory[];
  sections: SettingsSection[];
};

export type SettingValueEntry = {
  key: string;
  value?: string | null;
  hasValue: boolean;
  isSecret: boolean;
  source: "env_file" | "default" | "runtime" | "unset";
  effectiveValue?: string | null;
  effectiveHasValue: boolean;
  effectiveSource: "env_file" | "default" | "runtime" | "unset";
  pendingRestart: boolean;
};

export type SettingsSnapshot = {
  revision: string;
  generatedAt: string;
  envPath: string;
  schema: SettingsSchema;
  values: SettingValueEntry[];
  pendingRestartKeys: string[];
  /** Router env-file entries nothing reads any more. */
  unrecognizedKeys: string[];
};

export type SettingsValidationResponse = {
  valid: boolean;
  fieldErrors: Record<string, string[]>;
  formErrors: string[];
  restartRequiredKeys: string[];
};

export type ClientServerReleaseValidationStatus =
  | "valid"
  | "not_found"
  | "incomplete_assets"
  | "commit_mismatch"
  | "unavailable";

export type ClientServerReleaseValidation = {
  release: string;
  valid: boolean;
  status: ClientServerReleaseValidationStatus;
  message: string;
  tagName?: string;
  targetCommitish?: string;
  missingAssets?: string[];
  checkedAt: string;
};

export type SettingsUpdateResponse = {
  updatedKeys: string[];
  unchangedKeys: string[];
  restartRequiredKeys: string[];
  dynamicGroupsRefreshed: string[];
  envPath: string;
  revision: string;
};

export type ClientNotificationDelivery = {
  id: string;
  channel: string;
  deliveryKind: string;
  eventKind: string;
  eventCount: number;
  targetMasked: string;
  status: string;
  failureKind?: string | null;
  blockedReasonCode?: string | null;
  attempts: number;
  createdAt: string;
  nextAttemptAt?: string | null;
  sentAt?: string | null;
  errorMessage?: string | null;
};

export type ClientNotificationDeliveriesResponse = {
  deliveries: ClientNotificationDelivery[];
};

export type ClientChatDelivery = {
  id: string;
  roomId: string;
  installationId: string;
  clientLabel: string;
  recipientMasked: string;
  messageCount: number;
  status: string;
  attempts: number;
  createdAt: string;
  nextAttemptAt?: string | null;
  sentAt?: string | null;
  errorMessage?: string | null;
};

export type ClientChatDeliveriesResponse = {
  deliveries: ClientChatDelivery[];
};

export type AdminAuditEntry = {
  id: string;
  actorEmail?: string | null;
  action: string;
  payloadJson?: string | null;
  ip?: string | null;
  createdAt: string;
};

export type AdminAuditResponse = {
  entries: AdminAuditEntry[];
};

// ---------------------------------------------------------------------------
// Agent detection (admin)
// Owner mode, detection counters and capture audit (plan §4.6, §10; API contract
// sections "A0 — Owner mode" and "A1 — capture audit"). All endpoints live under
// /v1/admin/agent-detection. `AgentKey` and `AgentDetectionSource` are shared with
// the user-side Model Hub types.
// ---------------------------------------------------------------------------

export type AgentKey = "claude-code" | "codex" | "grok" | "agy" | "opencode" | "pi";
export type AgentDetectionSource = "path" | "header" | "fingerprint" | "none";
/** off = fingerprints not run; observe = run but never route; route = fingerprints pick the layer. */
export type DetectionMode = "off" | "observe" | "route";

export type AgentDetectionAgentCounter = {
  agentKey: AgentKey;
  path: number;
  header: number;
  fingerprint: number;
};

/** In-process counters since `since` (process start or last reset). Counts only, no request data. */
export type AgentDetectionCounters = {
  since: string;
  total: number;
  unidentified: number;
  conflicts: number;
  byAgent: AgentDetectionAgentCounter[];
};

export type CaptureScope = "all" | "user";
export type CaptureFilter = "all" | "unidentified" | "unidentified_or_conflict";
export type CaptureEndReason = "expired" | "limit" | "stopped";

export type CaptureSession = {
  id: string;
  createdBy: string;
  createdByEmail: string | null;
  createdAt: string;
  reason: string;
  scope: CaptureScope;
  scopeUserId: string | null;
  scopeEmail: string | null;
  filter: CaptureFilter;
  sampleRatePercent: number;
  maxSignatures: number;
  expiresAt: string;
  endedAt: string | null;
  endReason: CaptureEndReason | null;
  active: boolean;
  signatureCount: number;
  hitCount: number;
  droppedCount: number;
};

/** GET / PUT /v1/admin/agent-detection */
export type AgentDetectionStatus = {
  mode: DetectionMode;
  version: number;
  updatedBy: string | null;
  updatedAt: string;
  ruleset: string;
  counters: AgentDetectionCounters;
  activeCapture: CaptureSession | null;
};

export type SetAgentDetectionModeRequest = {
  mode: DetectionMode;
  expectedVersion: number;
};

export type CaptureListResponse = { captures: CaptureSession[] };
export type CaptureResponse = { capture: CaptureSession };

/** POST /v1/admin/agent-detection/captures. Ranges: duration 15..1440, rate 1..100, max 100..5000, reason 1..200 chars. */
export type StartCaptureRequest = {
  scope: CaptureScope;
  email?: string;
  filter: CaptureFilter;
  durationMinutes: number;
  sampleRatePercent: number;
  maxSignatures: number;
  reason: string;
};

/** The six Agents, `other` (a known non-Agent client, named in the note) or `unknown`. */
export type CaptureLabel = AgentKey | "other" | "unknown";
/** Computed per signature, never stored (plan §10.8). */
export type CaptureVerdict = "pending" | "match" | "misdetected" | "missed";
/** Signature list tabs. `mismatch` = misdetected ∪ missed; `conflict` and `unidentified` cut across verdicts. */
export type CaptureVerdictFilter = "all" | "pending" | "match" | "mismatch" | "conflict" | "unidentified";

export type CaptureSignature = {
  /** 64 hex chars. */
  signature: string;
  /** "" when the protocol could not be inferred. */
  appType: string;
  method: string;
  pathTemplate: string;
  /** "" when the request had no /agent/<key> prefix. */
  pathAgentKey: string;
  queryNames: string[];
  /** Redacted, ordered; value "" for credential headers. */
  headers: Array<[string, string]>;
  truncated: boolean;
  detectedAgent: AgentKey | null;
  detectionSource: AgentDetectionSource;
  variant: string | null;
  conflict: boolean;
  signals: string[];
  ruleset: string;
  hitCount: number;
  /** Capped at 200; shown as "200+". */
  userCount: number;
  /** First five emails. */
  users: string[];
  firstSeenAt: string;
  lastSeenAt: string;
  label: CaptureLabel | null;
  labelNote: string | null;
  labelRevision: number;
  labeledBy: string | null;
  labeledAt: string | null;
  verdict: CaptureVerdict;
};

export type CaptureSignatureCounts = Record<CaptureVerdictFilter, number>;

export type CaptureSignaturesQuery = {
  verdict?: CaptureVerdictFilter;
  agent?: AgentKey | null;
  offset?: number;
  /** 1..200, server default 50. */
  limit?: number;
};

export type CaptureSignaturesResponse = {
  signatures: CaptureSignature[];
  counts: CaptureSignatureCounts;
  /** Total for the current filter. */
  total: number;
  nextOffset: number | null;
};

export type LabelCaptureSignatureRequest = {
  label: CaptureLabel | null;
  /** At most 500 chars. */
  note?: string | null;
  expectedLabelRevision: number;
};

export type LabelCaptureSignatureResponse = { signature: CaptureSignature };

/** All-or-nothing; 1..200 signatures. */
export type BatchLabelCaptureSignaturesRequest = {
  signatures: Array<{ signature: string; expectedLabelRevision: number }>;
  label: CaptureLabel | null;
  note?: string | null;
};

export type BatchLabelCaptureSignaturesResponse = { updated: number };

export type ReevaluateCaptureResponse = { ruleset: string; evaluated: number; changed: number };

/** One exported regression case; same shape as tests/fixtures/agent_detect. */
export type CaptureFixture = {
  source: string;
  ruleset: string;
  appType: string | null;
  path: string;
  pathAgentKey: string | null;
  headers: Array<[string, string]>;
  expected: { agent: AgentKey | null };
  note: string | null;
};
// ---- end Agent detection (admin) ----

export type RouterUpgradeStatus = "running" | "cancelling" | "restarting" | "success" | "failed" | "cancelled" | "interrupted";
export type RouterUpgradePhase = "preparing" | "downloading" | "validating" | "hashing" | "installing" | "restarting" | "verifying" | "complete";

export type RouterUpgradeLog = {
  seq: number;
  taskId: string;
  step: number;
  totalSteps: number;
  level: "info" | "progress" | "success" | "warn" | "error";
  message: string;
  progress: number | null;
  at: string;
};

export type RouterUpgradeTask = {
  schemaVersion: number;
  taskId: string;
  revision: number;
  status: RouterUpgradeStatus;
  phase: RouterUpgradePhase;
  canCancel: boolean;
  actor: string;
  sourceInstanceId: string;
  target: { version: string; commit: string; buildTime: string; upgradeProtocolVersion: number } | null;
  targetSha256: string | null;
  binaryReplaced: boolean;
  restartConfirmed: boolean;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  downloadedBytes: number;
  totalBytes: number | null;
  progress: number | null;
  error: string | null;
  persistenceError: boolean;
  lastSeq: number;
  logsTruncated: boolean;
  logs: RouterUpgradeLog[];
};

export type VersionResponse = {
  version: string;
  commit: string;
  buildTime: string;
  binaryPath: string;
  rollbackPath: string;
  rollbackAvailable: boolean;
  uptimeSecs: number;
  service: {
    manager: "systemd" | "nohup";
    active: boolean;
    unitName?: string | null;
    activeState?: string | null;
    unitFileState?: string | null;
  };
  latest: {
    binaryUrl: string;
    available: boolean;
    etag?: string | null;
    contentLength?: number | null;
    error?: string | null;
  };
};

export type MetricsHealth = "healthy" | "warning" | "critical";

export type MetricEvent = {
  id?: number | null;
  timestamp: number;
  severity: "info" | "warning" | "critical" | string;
  kind: string;
  message: string;
  details?: Record<string, unknown>;
};

export type AlertIncident = {
  copy?: { titleEn: string; titleZh: string; summaryEn: string; summaryZh: string };
  triggerCopy?: { summaryEn: string; summaryZh: string };
  id: string;
  fingerprint: string;
  scope: string;
  kind: string;
  entityKind: string;
  entityId?: string | null;
  severity: "info" | "warning" | "critical" | string;
  status: "firing" | "acknowledged" | "silenced" | "resolved" | string;
  title: string;
  message: string;
  details: Record<string, unknown>;
  occurrenceCount: number;
  startedAt: number;
  lastSeenAt: number;
  lastTransitionAt: number;
  resolvedAt?: number | null;
  acknowledgedAt?: number | null;
  acknowledgedBy?: string | null;
  acknowledgementNote?: string | null;
  silencedAt?: number | null;
  silencedUntil?: number | null;
  silencedBy?: string | null;
  silenceNote?: string | null;
};

export type AlertDelivery = {
  id: string;
  incidentId: string;
  transitionId: string;
  channel: string;
  title: string;
  eventKind: string;
  transition: string;
  severity: string;
  bodyPreview: string;
  status: string;
  attempts: number;
  providerMessageId?: string | null;
  nextAttemptAt?: number | null;
  lastError?: string | null;
  createdAt: number;
  updatedAt: number;
  sentAt?: number | null;
};

export type AlertChannelState = {
  channel: string;
  enabled: boolean;
  configured: boolean;
  status:
    "disabled" | "misconfigured" | "ready" | "healthy" | "degraded" | string;
  lastAttemptAt?: number | null;
  lastSuccessAt?: number | null;
  lastError?: string | null;
  failureCode?: string | null;
  failureHint?: string | null;
  failureDetails?: Record<string, unknown> | null;
};

export type AlertChannelTestResponse = {
  ok: boolean;
  channel: string;
  providerMessageId?: string | null;
  testedAt: number;
};

export type UserNotificationChannelState = {
  channel: string;
  enabled: boolean;
  configured: boolean;
  status:
    "disabled" | "misconfigured" | "reconciling" | "ready" | "healthy" | "degraded" | string;
  runtimeReady: boolean;
  transportStatus?: string;
  providerLabel?: string | null;
  runtimeVerifiedAt?: string | null;
  lastAttemptAt?: string | null;
  lastSuccessAt?: string | null;
  lastError?: string | null;
  failureCode?: string | null;
  failureHint?: string | null;
  failureDetails?: Record<string, unknown> | null;
  lastFailureAt?: string | null;
  testTargetAvailable: boolean;
  testTargetLabel?: string | null;
  bindingVerifiedAt?: string | null;
};

export type UserNotificationChannelTestResponse = {
  ok: boolean;
  channel: string;
  targetLabel?: string | null;
  providerMessageId?: string | null;
  testedAt: string;
};

export type AlertingOverview = {
  activeCount: number;
  criticalCount: number;
  resolvedCount: number;
  failedDeliveryCount: number;
  incidents: AlertIncident[];
  deliveries: AlertDelivery[];
  channels: AlertChannelState[];
};

export type DiskUsage = {
  label: string;
  mountPoint: string;
  usedBytes: number;
  totalBytes: number;
};

export type HostMetricsInfo = {
  hostname?: string | null;
  osName?: string | null;
  osVersion?: string | null;
  kernelVersion?: string | null;
  arch: string;
  cpuBrand?: string | null;
  cpuCores: number;
  memoryTotalBytes?: number | null;
  disks: Array<{ name: string; mountPoint: string; totalBytes: number }>;
};

export type HostMetricsStatus = {
  timestamp: number;
  uptimeSecs?: number | null;
  cpuPercent?: number | null;
  load1?: number | null;
  load5?: number | null;
  load15?: number | null;
  memoryUsedBytes?: number | null;
  memoryTotalBytes?: number | null;
  memoryAvailableBytes?: number | null;
  swapUsedBytes?: number | null;
  swapTotalBytes?: number | null;
  disks: DiskUsage[];
  network: {
    rxBytesPerSec?: number | null;
    txBytesPerSec?: number | null;
    tcpEstablished?: number | null;
    tcpTimeWait?: number | null;
  };
  process: {
    openFds?: number | null;
    maxFds?: number | null;
    fdUsagePercent?: number | null;
    threads?: number | null;
    rssBytes?: number | null;
    cpuPercent?: number | null;
    uptimeSecs?: number | null;
  };
};

export type ClockSourceResult = {
  url: string;
  ok: boolean;
  offsetMs?: number | null;
  rttMs?: number | null;
  error?: string | null;
};

export type ClockHealthStatus = {
  enabled: boolean;
  status:
    | "healthy"
    | "warning"
    | "critical"
    | "degraded"
    | "unknown"
    | "disabled"
    | string;
  direction: "ahead" | "behind" | "aligned" | "unknown" | string;
  confidence: "quorum" | "single_source" | "unavailable" | string;
  offsetMs?: number | null;
  uncertaintyMs?: number | null;
  validSources: number;
  totalSources: number;
  ntpSynchronized?: boolean | null;
  sampledAt?: number | null;
  lastSuccessAt?: number | null;
  probeAgeSecs?: number | null;
  ingressExpiredTotal: number;
  ingressFutureTotal: number;
  ingressContractErrorTotal: number;
  sources: ClockSourceResult[];
};

type FdErrors = { emfile: number; enfile: number };
type ListenerFdErrors = {
  sshAccept: FdErrors;
  forwardAccept: FdErrors;
  forwardBind: FdErrors;
  httpAccept: FdErrors;
};
type HttpConnectionStatus = {
  limit: number;
  idle: number;
  active: number;
  upgraded: number;
  idleClosedTotal: number;
};

export type RouterMetricsStatus = {
  httpConnections?: HttpConnectionStatus;
  listenerFdErrors?: ListenerFdErrors;
  proxyRequestBody?: {
    memoryLimitBytes: number;
    memoryUsedBytes: number;
    memoryPeakBytes: number;
    completedTotal: number;
    firstByteTimeoutTotal: number;
    idleTimeoutTotal: number;
    hardTimeoutTotal: number;
    tooLargeTotal: number;
    readErrorTotal: number;
    capacityRejectedTotal: number;
    decodeRejectedTotal: number;
    cancelledTotal: number;
  };
  activeRoutes: number;
  pendingRoutes: number;
  healthProbeFailureCache: number;
  sshActiveSessions: number;
  sshForwardListeners: number;
  sshForwardListenerCreatedTotal: number;
  sshForwardListenerShutdownTotal: number;
  sshForwardBindErrorsTotal: number;
  sshForwardAcceptErrorsTotal: number;
  sshForwardEmfileErrorsTotal: number;
  sshPendingChannelOpens: number;
  sshChannelOpenStartedTotal: number;
  sshChannelOpenSucceededTotal: number;
  sshChannelOpenExplicitFailuresTotal: number;
  sshChannelOpenTimeoutTotal: number;
  sshChannelOpenSessionErrorsTotal: number;
  sshChannelOpenCancelledTotal: number;
  sshActiveBridges: number;
  sshBridgeCreatedTotal: number;
  sshBridgeCompletedTotal: number;
  sshBridgeCancelledTotal: number;
  sshBridgeWriteStallTotal: number;
  sshBridgeHalfCloseIdleTotal: number;
  sshBridgeIoErrorsTotal: number;
  sshForwardCapacityRejectedTotal: number;
  proxyInflight: number;
  proxyRequestsTotal: number;
  proxyUpstreamErrorsTotal: number;
  proxy5xxTotal: number;
  shareActiveRequests: number;
  shareOldestInflightAgeSecs: number;
  shareOldestProgressAgeSecs: number;
  shareRequestWatchdogForcedReleaseTotal: number;
  shareRequestManualReleaseTotal: number;
  proxyRequestBodyTimeoutTotal: number;
  proxyResponseHeaderTimeoutTotal: number;
  proxyDownstreamStallTimeoutTotal: number;
  proxyRequestHardTimeoutTotal: number;
  proxyStreamSemanticTerminalTotal: number;
  proxyStreamFirstEventTimeoutTotal: number;
  proxyStreamIdleTimeoutTotal: number;
  proxyStreamParserOverflowTotal: number;
  proxyStreamUpstreamErrorsTotal: number;
  healthProbeFailuresTotal: number;
  healthProbeCachedFailuresTotal: number;
  dbErrorsTotal: number;
};

export type ClientMetricsItem = {
  installationId: string;
  clientLabel: string;
  status: "online" | "recovering" | "offline" | "unknown" | string;
  monitoringEnabled: boolean;
  platform: string;
  appVersion: string;
  countryCode?: string | null;
  lastHeartbeatAt?: number | null;
  offlineSince?: number | null;
  lastRecoveredAt?: number | null;
  offlineEpisode: number;
};

export type ClientMetricsSnapshot = {
  timestamp: number;
  total: number;
  monitored: number;
  online: number;
  recovering: number;
  offline: number;
  unknown: number;
  items: ClientMetricsItem[];
};

export type LlmServiceWindow = {
  succeeded: number;
  failed: number;
  cancelled: number;
  rejected: number;
  pending: number;
  unknown: number;
  errorRate: number | null;
  reasons: Record<string, number>;
};

export type LlmMetricsSnapshot = {
  service?: LlmServiceWindow;
  rpm: number;
  tpm: number;
  inputTpm: number;
  outputTpm: number;
  inflight: number;
  errorRate: number;
  rateLimitPerMinute: number;
  p95LatencyMs?: number | null;
  p95TtftMs?: number | null;
  averageTtftMs?: number | null;
  averageTps?: number | null;
  ttftSampleCount: number;
  tpsSampleCount: number;
  activeModels: number;
  activeShares: number;
  failoverSuccessRate?: number | null;
  cacheHitRate?: number | null;
};

export type MetricsSnapshot = {
  status: MetricsHealth;
  sampledAt: number;
  enabled: boolean;
  sampleIntervalSecs: number;
  lastPersistedAt?: number | null;
  clock: ClockHealthStatus;
  host: HostMetricsStatus;
  router: RouterMetricsStatus;
  clients: ClientMetricsSnapshot;
  llm: LlmMetricsSnapshot;
  alerts: MetricEvent[];
  incidents: AlertIncident[];
};

export type ClockMetricsPoint = {
  timestamp: number;
  offsetMs?: number | null;
  uncertaintyMs?: number | null;
  validSources?: number | null;
};

export type HostMetricsPoint = {
  timestamp: number;
  cpuPercent?: number | null;
  memoryUsagePercent?: number | null;
  diskUsagePercent?: number | null;
  fdUsagePercent?: number | null;
  rxBytesPerSec?: number | null;
  txBytesPerSec?: number | null;
  processRssBytes?: number | null;
};

export type RouterMetricsPoint = {
  httpConnections?: HttpConnectionStatus | null;
  listenerFdErrors?: ListenerFdErrors | null;
  timestamp: number;
  activeRoutes: number;
  forwardListeners: number;
  proxyInflight: number;
  proxyUpstreamErrorsTotal: number;
  healthProbeFailuresTotal: number;
  dbErrorsTotal: number;
};

export type ClientMetricsPoint = {
  timestamp: number;
  total: number;
  online: number;
  recovering: number;
  offline: number;
  unknown: number;
};

export type LlmMetricsPoint = {
  service?: LlmServiceWindow;
  timestamp: number;
  rpm: number;
  tpm: number;
  inputTpm: number;
  outputTpm: number;
  errorRate: number;
  rateLimited: number;
  concurrencyLimited: number;
  p95LatencyMs?: number | null;
  p95TtftMs?: number | null;
  averageTtftMs?: number | null;
  averageTps?: number | null;
  ttftSampleCount: number;
  tpsSampleCount: number;
};

export type MetricsSeriesResponse = {
  range: string;
  step: string;
  clock: ClockMetricsPoint[];
  host: HostMetricsPoint[];
  router: RouterMetricsPoint[];
  clients: ClientMetricsPoint[];
  llm: LlmMetricsPoint[];
};

export type LlmTopResponse = {
  range: string;
  by: string;
  items: Array<{
    service?: LlmServiceWindow;
    key: string;
    requests: number;
    totalTokens: number;
    errors: number;
    errorRate: number;
    p95LatencyMs?: number | null;
    averageTtftMs?: number | null;
    averageTps?: number | null;
    ttftSampleCount: number;
    tpsSampleCount: number;
    lastRequestAt?: number | null;
  }>;
};

export type LlmReliabilityResponse = {
  range: string;
  totalRequests: number;
  substitutedRequests: number;
  substitutionRate: number;
  substitutionSuccessRate?: number | null;
  items: Array<{
    requestedModel: string;
    actualModel: string;
    requests: number;
    errors: number;
    errorRate: number;
  }>;
};

export type ClearMetricsResponse = {
  ok: boolean;
  deletedRows: Record<string, number>;
};

export type ClientChatMessage = {
  id: string;
  seq: number;
  body: string;
  authorLabel: string;
  authorKind: "user" | "system" | string;
  messageKind: "text" | "market_event" | string;
  eventType?: string;
  eventPayload?: Record<string, unknown>;
  isMine: boolean;
  status: "visible" | "deleted" | string;
  createdAt: string;
};

export type ClientChatMessagePreview = {
  seq: number;
  body: string;
  authorLabel: string;
  authorKind: "user" | "system" | string;
  messageKind: "text" | "market_event" | string;
  eventType?: string;
  eventPayload?: Record<string, unknown>;
  createdAt: string;
};

export type ClientChatRoom = {
  id: string;
  installationId: string;
  clientLabel: string;
  status: "active" | "archived" | string;
  canPost: boolean;
  readOnly: boolean;
  latestSeq: number;
  unreadCount: number;
  lastMessageAt?: string | null;
  lastMessage?: ClientChatMessagePreview | null;
  archivedAt?: string | null;
};

export type ClientChatRoomListResponse = {
  rooms: ClientChatRoom[];
  totalUnread: number;
};

export type ClientChatMessageListResponse = {
  messages: ClientChatMessage[];
  latestSeq: number;
  hasMore: boolean;
};

export type ClientChatVisit = {
  installationId: string;
  lastReadSeq: number;
};

// P18: test-connection types
export type ShareConnectionTestRequest = {
  app: "claude" | "codex" | "gemini";
  operation?: "text" | "image_generation" | "image_edit" | "video_generation";
  timeoutMs?: number;
};

export type ShareConnectionTestResponse = {
  success: boolean;
  request: {
    method: string;
    url: string;
    headers: [string, string][];
    body: string | null;
  };
  response: {
    statusCode: number;
    statusText: string;
    headers: [string, string][];
    bodyText: string;
    bodyTruncated: boolean;
  } | null;
  durationMs: number;
  error: string | null;
  failure?: {
    code: string;
    scope?: string | null;
    retryable: boolean;
    providerId?: string | null;
    retryAt?: string | null;
    source: "client";
  } | null;
  terminalEvent?: string | null;
  schedulingRecovery?: {
    shareModelHealthDeleted: number;
    gatewayModelFailuresDeleted: number;
    gatewayRuntimeStatesDeleted: number;
  };
};

export type ShareAccountRateLimitRecovery = {
  ok: boolean;
  outcome: "not_blocked" | "recovered" | "still_rate_limited" | "provider_changed" | "state_changed" | "upstream_failed";
  providerId: string;
  previousUntil: number | null;
  currentUntil: number | null;
  upstreamStatus: number | null;
  message: string;
  testedAt: number;
};

export type ShareModelHealthCalendarDay = {
  date: string;
  active: boolean;
  expectedChecks: number;
  completedChecks: number;
  successfulChecks: number;
  observedChecks: number;
  upstreamFailureChecks: number;
  monitoringGapChecks: number;
  successRate?: number;
  coverageRate?: number;
  mixedEpoch: boolean;
  evidenceVersion: number;
};

export type ShareModelHealthProbeEpoch = {
  epochId: string;
  startsAt: number;
  endsAt?: number;
  appType: "claude" | "codex" | "gemini" | string;
  apiType: "anthropic" | "openai" | "gemini" | string;
  providerId: string;
  providerName?: string;
  requestedModel: string;
  wireModel: string;
  policyMode?: "passthrough" | "single" | string;
  evidenceVersion: number;
};

export type ClientOnlineCalendarDay = {
  date: string;
  onlineMinutes: number;
  observedMinutes: number;
  onlineRate?: number;
};

export type ClientOnlineCalendar = {
  installationId: string;
  timezone: "UTC" | string;
  startDate: string;
  endDate: string;
  days: ClientOnlineCalendarDay[];
};

export type ShareModelHealthCalendar = {
  shareId: string;
  timezone: "UTC" | string;
  expectedChecksPerFullDay: number;
  startDate: string;
  endDate: string;
  days: ShareModelHealthCalendarDay[];
  epochs: ShareModelHealthProbeEpoch[];
  currentProbe?: ShareModelHealthProbeEpoch;
  sharedProbe: boolean;
  evidenceVersion: number;
};

export type ShareUsageRefreshRequest = {
  app?: "claude" | "codex" | "gemini";
};

export type ShareUsageRefreshResponse = {
  ok: boolean;
  refreshed: Array<{
    app: string;
    providerId?: string | null;
    providerName?: string | null;
    authProvider?: string | null;
    refreshed: boolean;
    error?: string | null;
  }>;
};

export type ClientMarketHostStatus =
  | "onboarding"
  | "maintaining"
  | "idle"
  | "reserved"
  | "allocated"
  | "locked"
  | "draining"
  | "disabled"
  | "unreachable"
  | "abnormal";

export type HostIpIntel = {
  query: string;
  ip?: string;
  location?: string;
  score?: number;
  level?: string;
  riskScore?: number;
  riskLevel?: string;
  confidence?: number;
  countryCode: string;
  country?: string;
  region?: string;
  city?: string;
  latitude?: number;
  longitude?: number;
  timezone?: string;
  asn?: string;
  asName?: string;
  isp?: string;
  owner?: string;
  networkType?: string;
  classificationType?: string;
  proxy?: boolean;
  vpn?: boolean;
  hosting?: boolean;
  tor?: boolean;
  source: string;
};

export type ClientMarketConnection = {
  state: "online" | "reconnecting" | "offline" | "disabled" | string;
  since?: string;
  lastHeartbeatAt?: string;
};

export type MarketPricingModel =
  | "free"
  | "legacy_metered_daily"
  | "prepaid_calendar_month"
  | string;

export type MarketBillingInterval = "calendar_month" | string;

export type ClientMarketHost = {
  id: string;
  providerId?: string;
  marketProviderId?: string;
  ip?: string;
  port?: number;
  hostOwnerEmail: string;
  dailyRateMinor?: number;
  pricingModel: MarketPricingModel;
  cyclePriceMinor?: number;
  billingInterval?: MarketBillingInterval;
  currency?: "USD";
  freeDurationDays?: number;
  trialHours?: number | null;
  defaultTrialHours?: number;
  offerRevision: number;

  contacts?: ProviderContact[];
  sellerApprovalRequired?: boolean;
  eligibility: MarketEligibility;
  countryCode?: string;
  hostname?: string;
  sshHostKeyFingerprint?: string;
  status: ClientMarketHostStatus | string;
  clientSubdomain?: string;
  clientOwnerEmail?: string;
  installationId?: string;
  canWebTerminal?: boolean;
  isHostOwner?: boolean;
  isClientOwner?: boolean;
  canRetireUnreachable?: boolean;
  clientConnection?: ClientMarketConnection;
  binaryPreparation?: { status: "pending" | "running" | "ready" | "failed"; commitId?: string; updatedAt: string };
  lastVerifiedAt?: string;
  lastError?: string;
  note?: string;
  ipIntel?: HostIpIntel;
  createdAt?: string;
  updatedAt?: string;
};

export type ProviderContactChannel = "wechat" | "telegram" | "custom";

export type ProviderContact = {
  channel: ProviderContactChannel | string;
  handle: string;
};

export type MarketWalletQuoteFunding = {
  assetCode: "USD";
  availableUnits: string;
  heldUnits: string;
  committedUnits: string;
  requiredUnits: string;
  shortfallUnits: string;
};

export type MarketAccessProductKind = "share" | "client_host";
export type MarketAccessPricingKind = "free" | "paid";
export type MarketAccessMode = "whitelist" | "blacklist";
export type MarketAccessDecision = "inherit" | "allow" | "deny";

export type MarketEligibilityStatus =
  | "allowed"
  | "login_required"
  | "access_required"
  | string;

export type MarketAccessRequestSummary = {
  id: string;
  status: "requested" | string;
  revision: number;
  requestedAt: string;
};

export type MarketEligibility = {
  allowed: boolean;
  status: MarketEligibilityStatus;
  request?: MarketAccessRequestSummary;
};

export type MarketAccessPolicy = {
  productKind: MarketAccessProductKind;
  pricingKind: MarketAccessPricingKind;
  mode: MarketAccessMode;
  revision: number;
  riskAcknowledgedAt?: string;
  updatedAt: string;
};

export type MarketCounterpartyAccessRule = {
  productKind: MarketAccessProductKind;
  pricingKind: MarketAccessPricingKind;
  decision: MarketAccessDecision;
};

export type MarketCounterparty = {
  id: string;
  buyerEmail: string;
  buyerUserId?: string;
  status: "active" | "revoked" | string;
  revision: number;
  accessRules: MarketCounterpartyAccessRule[];

  createdAt: string;
  updatedAt: string;
};

export type MarketAccessRequest = {
  id: string;
  supplierUserId: string;
  supplierEmail: string;
  buyerUserId: string;
  buyerEmail: string;
  productKind: MarketAccessProductKind;
  pricingKind: MarketAccessPricingKind;
  targetKind: "share_seat" | "client_host" | string;
  targetId: string;
  targetLabel: string;
  dailyRateMinor?: number;
  pricingModel: MarketPricingModel;
  cyclePriceMinor?: number;
  billingInterval?: MarketBillingInterval;
  currency?: "USD";
  status: "requested" | "approved" | "rejected" | "cancelled" | string;
  revision: number;
  requestedAt: string;
  resolvedAt?: string;
  resolvedByUserId?: string;
  resolutionReason?: string;
  resolutionNote?: string;
};

export type MarketAccessDashboard = {
  policies: MarketAccessPolicy[];
  counterparties: MarketCounterparty[];
  accessRequests: MarketAccessRequest[];

};

export type MarketAccessInboxSummary = {
  pendingRequests: number;
};

export type ClientMarketProviderCountry = {
  code: string;
  idle: number;
  total: number;
  freeIdle: number;
  freeTotal: number;
};

export type MarketProviderRecommendationMode = "off" | "shadow" | "on";

export type ClientMarketProvider = {
  providerId: string;
  marketProviderId?: string;
  rankState?: "ranked" | "collecting" | "unranked" | string;
  rankPosition?: number;
  providerScoreBps?: number;
  ownerEmail: string;
  official: boolean;
  joinedAt: string;
  offerStableSince: string;
  hostTotal: number;
  idleTotal: number;
  allocatedTotal: number;
  allocationRate: number;
  freeHostTotal: number;
  freeAllocatedTotal: number;
  paidHostTotal: number;
  paidAllocatedTotal: number;
  externalClientOwnerTotal: number;
  externalClientsOver3Days: number;
  externalClientsOver30Days: number;
  onlineRate30d?: number;
  anomalousHostRate: number;
  minDailyRateMinor?: number;
  maxDailyRateMinor?: number;
  minCyclePriceMinor?: number;
  maxCyclePriceMinor?: number;
  successfulAllocations: number;

  countries: ClientMarketProviderCountry[];
};

export type MarketProviderRankGeneration = {
  id: string;
  algorithmVersion: string;
  publishedAt: string;
  stale: boolean;
  weights: {
    serviceQuality: number;
    effectiveChoice: number;
    fulfillment: number;
    supplyBreadth: number;
  };
  minimumIndependentBuyers: number;
  minimumObservationDays: number;
  /** Older Routers omit the windows; the method view then leaves them out. */
  windows?: {
    shareQualityDays: number;
    hostQualityDays: number;
    effectiveChoiceDays: number;
    fulfillmentDays: number;
    performanceDays: number;
  };
  refreshIntervalSecs?: number;
};

export type MarketProvider = {
  id: string;
  displayName: string;
  official: boolean;
  status: string;
  rankState: "ranked" | "collecting" | string;
  rankPosition?: number;
  /** Places gained (positive) or lost since a day earlier. */
  rankChange?: number;
  scoreBps?: number;
  components: {
    serviceQualityBps: number;
    effectiveChoiceBps: number;
    fulfillmentBps: number;
    supplyBreadthBps: number;
  };
  independentBuyerCount: number;
  observationDays: number;
  inventory: {
    activeShareCount: number;
    availableShareSeats: number;
    hostTotal: number;
    idleHostTotal: number;
    countryCount: number;
    appCount: number;
    hasShareMarket: boolean;
    hasClientMarket: boolean;
  };
  quality: {
    shareProbeSuccesses: number;
    shareProbeTotal: number;
    hostOnlineSamples: number;
    hostObservedSamples: number;
    fulfillmentSuccesses: number;
    fulfillmentTotal: number;
  };
  performance: {
    averageTtftMs?: number;
    averageTps?: number;
    sampleCount?: number;
    displayOnly: boolean;
  };

  exploration: boolean;
  joinedAt: string;
};

export type MarketProviderList = {
  generation: MarketProviderRankGeneration;
  providers: MarketProvider[];
};

export type MarketProviderDetail = MarketProvider & {
  shareSupply: Array<{
    listingId: string;
    shareId?: string;
    shareName: string;
    apps: string[];
    /** Missing from Routers older than the logo grouping; those count as unknown. */
    providerIdentity?: PublicProviderIdentity;
    availableSeats: number;
    totalSeats: number;
  }>;
  clientSupply: Array<{
    countryCode: string;
    idleHosts: number;
    totalHosts: number;
  }>;
};

export type MyMarketProvider = {
  profile: {
    id: string;
    displayName: string;
    defaultDisplayName: string;
    status: string;
    official: boolean;
  } | null;
  standing: MarketProvider | null;
  generation: MarketProviderRankGeneration | null;
  displayNameMinChars: number;
  displayNameMaxChars: number;
};

export type ClientMarketQuoteItem = {
  id: string;
  hostId: string;
  providerId: string;
  hostOwnerEmail: string;
  countryCode?: string;
  hostname?: string;
  ip?: string;
  dailyRateMinor?: number;
  pricingModel: MarketPricingModel;
  cyclePriceMinor?: number;
  billingInterval?: MarketBillingInterval;
  currency?: string;
  freeDurationDays?: number;
  offerRevision: number;
  trialSecondsRemaining: number;
  trialAllowanceSeconds: number;
  trialSecondsConsumed: number;
};

export type ClientMarketAllocationQuote = {
  id: string;
  status: string;
  expiresAt: string;
  items: ClientMarketQuoteItem[];

  walletFunding?: MarketWalletQuoteFunding;
  fundingRail?: "legacy_provider" | "platform_wallet";
  terminationPolicy?: { version: number; rateBps: number } | null;
};

export type ClientTrialState = {
  epoch: number;
  allowanceSeconds: number;
  consumedSeconds: number;
  remainingSeconds: number;
  lastResetAt: string | null;
};

export type WalletLifecycle = {
  id?: string;
  status: string;
  trialSecondsRemaining: number;
  renewalPolicy: string;
  /** `end`: Share trial only — the seat returns when the trial ends. */
  afterTrial?: "continue" | "end";
  periodEnd?: string | null;
  nextRentalTrial?: ClientTrialState;
};

export type ClientMarketRental = {
  installationId: string;
  hostId: string;
  providerId: string;
  hostOwnerEmail: string;
  clientOwnerEmail: string;
  status:
    | "active"
    | "billing_suspended"
    | "releasing"
    | "release_failed"
    | "released"
    | string;
  dailyRateMinor?: number;
  pricingModel: MarketPricingModel;
  cyclePriceMinor?: number;
  billingInterval?: MarketBillingInterval;

  walletContractId?: string;
  walletContract?: WalletLifecycle;
  openWalletDispute?: boolean;
  currency?: "USD";
  freeDurationDays?: number;
  offerRevision: number;
  activatedAt?: string;
  expiresAt?: string;

  contacts?: ProviderContact[];
  isClientOwner: boolean;
  canRelease: boolean;
  canFinalizeRelease: boolean;
  /** Rental may already be ended while its Host remains quarantined. */
  hostCleanupPending: boolean;
  cleanupFailureKind?: string;
  nextCleanupProbeAt?: string;
  cleanupProbeAttempts?: number;
  /** Pending/running cleanup job — used to resume progress UI after refresh. */
  activeCleanupJobId?: string;
  providerTerminalAuthorizedUntil?: string;
  providerTerminalAccessActive: boolean;
  canManageProviderTerminal: boolean;
  updatedAt: string;
};

export type ClientMarketHostTransferDocument = {
  version: number;
  exportedAt?: string;
  hosts: Array<{
    ip: string;
    port: number;
    note?: string;
    dailyRateMinor?: number;
    cyclePriceMinor?: number;
    pricingModel?: MarketPricingModel;
    billingInterval?: MarketBillingInterval;
    currency?: "USD";
    freeDurationDays?: number;
    trialHours?: number;
    expectedFingerprint?: string;
    informationalStatus?: string;
  }>;
};

export type ClientTunnelSubdomainAvailability = {
  available: boolean;
  reason?: string;
};

export type CreateClientSelectionPersist = {
  mode: "official_default" | "custom";
  providerIds: string[];
};

/** A USD-equivalent quota: API list-price usage, never money. */
export type ShareValueQuota = NonNullable<ShareUserPolicy["valueQuota"]>;

export type ShareMarketSeatInput = {
  parallelLimit?: number;
  tokenLimit?: number;
  /** Mutually exclusive with `tokenLimit`; shares `tokenPeriod`. */
  valueQuota?: ShareValueQuota;
  tokenPeriod: ShareTokenPeriod;
  dailyRateMinor?: number;
  cyclePriceMinor?: number;
  currency?: "USD";
  serviceDurationDays?: number;
  trialHours?: number;
  trialTokenLimit?: number;
  /** USD seats only; omitted inherits the default, "0" means time-only. */
  trialValueLimitUsdMicros?: string;
  /** Paid seats only: whether buyers may end a paid period early (default allowed). */
  earlyTermination?: ShareEarlyTermination;
  /** Paid seats only: seller's compensation rate in basis points (0–5000); null/omitted follows the platform. */
  terminationRateBps?: number | null;
};

export type ShareEarlyTermination = "allowed" | "forbidden";

/** Termination terms frozen when a rental is quoted. `version` is the platform policy version. */
export type ShareTerminationTerms = {
  version: number;
  rateBps: number;
  earlyTermination?: ShareEarlyTermination;
  rateSource?: "router" | "seat";
};

export type ShareTerminationBlockedReason =
  | "service_not_started"
  | "legacy_paid_period"
  | "archive_unavailable"
  | "archive_incomplete"
  | "lifetime_archive_incomplete"
  | "paid_period_expired"
  | "paid_period_rolling_over"
  | "early_termination_forbidden"
  | "billing_under_review";

export type ShareMarketSubscription = {
  controlProgress?: {
    stage: "awaiting_revocation" | "awaiting_final_usage" | "awaiting_settlement" | "retry_scheduled" | "manual_intervention";
    attempts: number;
    nextAttemptAt?: string;
    errorCode?: string;
  };
  canTerminateImmediately?: boolean;
  /** A service-problem claim can still end the rental when the seat forbids early termination. */
  canReportServiceIssue?: boolean;
  terminationBlockedReason?: ShareTerminationBlockedReason;
  terminationId?: string;
  trial?: { phase: "trial" | "activating" | "paid" | "revoking"; tokenAllowance: number; tokensUsed: number; tokensRemaining: number | null; endReason?: string; valueAllowanceUsdMicros?: string; valueUsedUsdMicros?: string; valueRemainingUsdMicros?: string | null };
  id: string;
  seatId: string;
  listingId: string;
  shareId: string;
  installationId: string;
  shareName: string;
  appType: string;
  apps: string[];
  subdomain?: string;
  shareOnline?: boolean;
  ownerEmail: string;
  renterEmail?: string;
  /** The other party's counted request-moderation blocks in the last 30 days (owner for the renter, renter for the owner); absent at 0. */
  violations30d?: number;
  status: string;
  integrityState: "compatible" | "violated" | "remediating" | "terminated" | string;
  integrityReason?: string;
  integrityViolatedAt?: string;

  seatPosition: number;
  parallelLimit?: number;
  tokenLimit?: number;
  valueQuota?: ShareValueQuota;
  tokenPeriod: ShareTokenPeriod;
  dailyRateMinor?: number;
  pricingModel: MarketPricingModel;
  cyclePriceMinor?: number;
  billingInterval?: MarketBillingInterval;

  walletContractId?: string;
  walletContract?: WalletLifecycle;
  openWalletDispute?: boolean;
  currency?: "USD";
  serviceDurationDays?: number;
  trialHours?: number;
  trialTokenLimit?: number;
  trialValueLimitUsdMicros?: string;
  offerRevision: number;
  activatedAt?: string;
  serviceStartedAt?: string;
  expiresAt?: string;

  contacts?: ProviderContact[];
  canRelease: boolean;
  canForceRevoke: boolean;
  canRetryGrant: boolean;

  releaseReason?: string;
  failureCode?: string;
  grantAttempts?: number;
  releasedAt?: string;
  createdAt: string;
  updatedAt: string;
};

export type ShareMarketSeat = ShareMarketSeatInput & {
  /** Effective terms a new rental of this seat would get. */
  terminationTerms?: ShareTerminationTerms;
  trialHoursOverride?: number | null;
  trialTokenLimitOverride?: number | null;
  trialValueLimitUsdMicrosOverride?: string | null;
  id: string;
  position: number;
  status: string;
  pricingModel: MarketPricingModel;
  billingInterval?: MarketBillingInterval;
  offerRevision: number;
  isFree: boolean;
  publiclyAvailable?: boolean;
  canRent: boolean;
  rentPrerequisitesMet: boolean;
  sellerApprovalRequired: boolean;
  rentBlockReason?: string;
  eligibility: MarketEligibility;
  readOnly: boolean;
  canDelete: boolean;
  deleteBlockedReason?: string;
  canRepublish: boolean;
  retiredAt?: string;
  subscription?: ShareMarketSubscription;
};

export type ShareMarketProviderFamily =
  | "anthropic"
  | "openai"
  | "google"
  | "xai"
  | "cursor"
  | "kiro"
  | "copilot"
  | "api"
  | "multi"
  | "other";

/** Display classification is independent of the immutable rental providerFamily snapshot. */
export type ShareProviderCategory = keyof typeof import("./generated/provider-presentation.json").categories;
export type PublicProviderIdentity = {
  schemaVersion: number;
  familyId?: string;
  category: ShareProviderCategory | string;
  displayName: string;
  icon?: string;
  iconColor?: string;
  catalogVersion: string;
};

export type ShareMarketProviderHealthState =
  | "healthy"
  | "degraded"
  | "unavailable"
  | "unknown";

export type ShareMarketProviderQuota = {
  status?: string;
  plan?: string;
  activityCost?: string;
  providerUsage?: NonNullable<ShareUpstreamProvider["quota"]>["providerUsage"];
  subscriptionPeriodEnd?: string;
  tiers: Array<{
    label: string;
    utilization: number;
    resetsAt?: string;
    used?: number;
    limit?: number;
    unit?: string;
    scope?: "account" | "model_family";
    capacityPool?: string;
    modelFamily?: string;
    relativeWeeklyCapacity?: number;
    source?: string;
    expiresAt?: string;
  }>;
  unobservedTiers?: ShareUpstreamQuotaTierHint[];
};

export type ShareMarketAppCapability = {
  app: string;
  providerFamily: ShareMarketProviderFamily;
  providerName?: string;
  providerType?: string;
  subscriptionLevel?: string;
  modelMode: "fixed" | "passthrough" | "unknown";
  upstreamModel?: string;
  models?: string[];
  available?: boolean;
  healthState: ShareMarketProviderHealthState;
  accountHint?: string;
  quota?: ShareMarketProviderQuota;
};

export type ShareMarketPerformance = {
  averageTtftMs?: number;
  averageTps?: number;
  recentRequestCount: number;
  ttftSampleCount: number;
  tpsSampleCount: number;
  latestSampleAt?: string;
  windowHours: number;
};

export type ShareMarketReliability = {
  onlineRate24h?: number;
  observedMinutes24h: number;
  observationCoverage24h: number;
  sufficientCoverage: boolean;
  latestObservedAt?: string;
};

export type ShareMarketListing = {
  providerIdentity?: PublicProviderIdentity;
  id: string;
  marketProviderId?: string;
  rankState?: "ranked" | "collecting" | "unranked" | string;
  rankPosition?: number;
  providerScoreBps?: number;
  shareId: string;
  installationId: string;
  shareName: string;
  appType: string;
  supportedApps: string[];
  providerFamily: ShareMarketProviderFamily;
  providerFamilies: ShareMarketProviderFamily[];
  appCapabilities: ShareMarketAppCapability[];
  modelHealthStatus?: ShareModelHealthStatus;
  liveModelHealthStatus?: ShareModelHealthStatus;
  ownerEmail: string;
  /** The seller's counted request-moderation blocks in the last 30 days; public, absent at 0. */
  violations30d?: number;
  status: string;
  shareStatus: string;
  subdomain?: string;
  shareOnline: boolean;
  serviceState: "available" | "degraded" | "unavailable";
  serviceBlockReason?: string;
  serviceReasons?: string[];
  isOwner: boolean;
  canViewAccountIdentity?: boolean;
  viewerSubscriptionId?: string;
  canDelete: boolean;
  deleteBlockedReason?: string;
  canReopen: boolean;
  reopenBlockedReason?: string;
  reopenableSeatCount: number;
  contacts?: ProviderContact[];

  performance: ShareMarketPerformance;
  reliability: ShareMarketReliability;
  tokenLimit?: number;
  parallelLimit?: number;
  tokensUsed?: number;
  supportedUserTokenPeriods: ShareTokenPeriod[];
  seats: ShareMarketSeat[];
  createdAt: string;
  updatedAt: string;
};

export type ShareMarketCatalog = {
  listings: ShareMarketListing[];
  trialHours: number;
  recommendationMode?: MarketProviderRecommendationMode | string;
};

export type ShareMarketRentAppService = {
  app: string;
  providerFamily: ShareMarketProviderFamily;
  providerType?: string;
  modelMode: "fixed" | "passthrough" | "unknown";
  upstreamModel?: string;
  models?: string[];
};

export type ShareMarketRentService = {
  schemaVersion: number;
  allowedOperations?: import("./share-capabilities").ShareOperation[];
  measurementPolicy?: string;
  supportedApps: string[];
  apps: ShareMarketRentAppService[];
  shareParallelLimit?: number;
  shareTokenLimit?: number;
  shareTokensUsed: number;
};

export type ShareMarketRentQuote = {
  id: string;
  status: "active" | "consumed" | "expired";
  expiresAt: string;
  trialSecondsRemaining: number;

  walletFunding?: MarketWalletQuoteFunding;
  offer: {
    terminationPolicy?: ShareTerminationTerms;
    seatId: string;
    listingId: string;
    shareId: string;
    shareName: string;
    ownerEmail: string;
    seatPosition: number;
    parallelLimit?: number;
    tokenLimit?: number;
    valueQuota?: ShareValueQuota;
    /** Tariff published when quoted; audit only. */
    valuePricingRevision?: string;
    tokenPeriod: ShareTokenPeriod;
    dailyRateMinor?: number;
    pricingModel: MarketPricingModel;
    cyclePriceMinor?: number;
    billingInterval?: MarketBillingInterval;
    currency?: "USD";
    serviceDurationDays?: number;
    trialHours?: number;
    trialTokenLimit?: number;
    trialValueLimitUsdMicros?: string;
    trial?: { version: number; policyVersion: number; hoursInherited: boolean; tokensInherited: boolean; tokenAllowance: number; tokenBudget: number; valueAllowanceUsdMicros?: string; valueBudgetUsdMicros?: string; valueInherited?: boolean; unitLocked?: boolean };
    offerRevision: number;
    service: ShareMarketRentService;
  };
};

export type ShareMarketOwnedListings = {
  listings: ShareMarketListing[];
};

export type ShareMarketSubscriptions = {
  subscriptions: ShareMarketSubscription[];
  nextCursor?: string;
  historyTotal?: number;
};

export type ShareRentalOrderStatus = {
  subscriptionId: string;
  state: "pending" | "ready" | "failed" | "inactive";
};

export type ShareControlOperationSummary = {
  pending: number;
  dispatched: number;
  deadLettered: number;
};

export type ShareControlDeadLetter = {
  id: string;
  shareId: string;
  subscriptionId: string;
  action: "upsert" | "revoke" | string;
  email: string;
  attempts: number;
  lastError?: string;
  errorCode?: string;
  createdAt: string;
  updatedAt: string;
  deadLetteredAt: string;
  canRequeue: boolean;
};

export type ShareControlDeadLetterPage = {
  operations: ShareControlDeadLetter[];
  summary: ShareControlOperationSummary;
  nextCursor?: string;
};

export type ShareMarketOwnedShare = {
  providerIdentity?: PublicProviderIdentity;
  shareId: string;
  shareName: string;
  appType: string;
  subdomain: string;
  ownerEmail: string;
  supportedApps: string[];
  appCapabilities?: ShareMarketAppCapability[];
  shareStatus: string;
  expiresAt?: string;
  parallelLimit?: number;
  tokenLimit?: number;
  alreadyListed: boolean;
  activeListingId?: string;
  reopenListingId?: string;
  hasActiveRentals: boolean;
  marketState: "listed" | "stopped" | "rented" | "public_access" | "inactive" | "available";
  canCreateListing: boolean;
  createBlockedReason?: string;
  freeAccess: boolean;
  supportedUserTokenPeriods: ShareTokenPeriod[];
};

export type ShareMarketReopenExistingSeatInput = {
  seatId: string;
  offerRevision: number;
  seat: ShareMarketSeatInput;
};

export type ShareMarketReopenListingInput = {
  existingSeats: ShareMarketReopenExistingSeatInput[];
  newSeats: ShareMarketSeatInput[];
};

export type ShareMarketReopenListingResponse = {
  ok: true;
  listingId: string;
  reopenedSeatIds: string[];
  newSeatIds: string[];
};
