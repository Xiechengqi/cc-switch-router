import assert from "node:assert/strict";
import test from "node:test";
import {
  AGENT_PROTOCOLS,
  diffModelRoutingLayers,
  draftAgentLayers,
  effectiveModelRoutes,
  inheritedRoutes,
  layerProtocols,
  modelRoutingErrorMessageKey,
  modelRoutingLayerLabel,
  totalModelRouteCount,
  validateModelRoutingLayers,
  type DraftAgentLayer,
  type DraftModelRoute as AgentDraftModelRoute,
} from "./model-routing";
import {
  buildUnifiedModelCurl,
  modelRoutingShareAccountLines,
  modelRoutingShareAccountView,
  modelRouteTargets,
  moveModelRouteTarget,
  modelRouteTransferSelection,
  transferModelRouteTargets,
  replacePassthroughTargets,
  MAX_MODEL_ROUTE_TARGETS,
  canonicalModelRoutes,
  clientBelongsToViewer,
  listViewerShares,
  shareBelongsToViewer,
  defaultModelRoutingProtocol,
  defaultTestModelForProtocol,
  firstShareForProtocol,
  groupModelRoutesByProtocol,
  protocolHasAttention,
  hasWildcardForApp,
  isWildcardModel,
  isPassthroughOnlyApp,
  clientListTabFromQuery,
  configuredEligibleRouteShareIds,
  consumeModelRouteDeepLink,
  hrefWithClientListTab,
  hrefWithConsumedModelRouteDeepLink,
  modelRouteDeepLinkShareId,
  patchDraftModelRoute,
  protocolSlotMode,
  searchForClientListTab,
  sharesForProtocol,
  validateModelRoutes,
  WILDCARD_MODEL,
  type DraftModelRoute,
} from "@/lib/model-routing";
import type {
  DashboardClient,
  ShareModelHealthStatus,
  ShareView,
  UserModelRoutingResponse,
  UserModelRoutingShare,
} from "@/lib/types";
import { modelHealthTone, modelHealthTitle } from "@/components/dashboard/share-dashboard-utils";

const shares: UserModelRoutingShare[] = [
  {
    shareId: "share-codex",
    shareName: "Codex",
    subdomain: "codex-share",
    directApiUrl: "https://codex-share.example.com",
    access: "owner",
    freeAccess: false,
    apps: ["codex"],
    isOnline: true,
  },
  {
    shareId: "share-claude",
    shareName: "Claude",
    subdomain: "claude-share",
    directApiUrl: "https://claude-share.example.com",
    access: "free",
    freeAccess: true,
    apps: ["claude"],
    isOnline: true,
  },
];

test("unified curl examples shell-quote values and encode Gemini model paths", () => {
  const claude = buildUnifiedModelCurl("https://api.example.com", "key", {
    appType: "claude",
    requestedModel: "claude-opus-4",
  });
  assert.match(claude, /anthropic-version: 2023-06-01/);

  const codex = buildUnifiedModelCurl(
    "https://api.example.com/",
    "key-with-'quote",
    {
      appType: "codex",
      requestedModel: "owner's-$(touch /tmp/not-run)",
    },
  );
  assert.match(codex, /key-with-'"'"'quote/);
  assert.match(codex, /owner'"'"'s-\$\(touch \/tmp\/not-run\)/);
  assert.ok(!codex.includes("https://api.example.com//v1"));

  const gemini = buildUnifiedModelCurl("https://api.example.com", "key", {
    appType: "gemini",
    requestedModel: "publishers/google/gemini:pro?mode#one",
  });
  assert.match(
    gemini,
    /publishers%2Fgoogle%2Fgemini%3Apro%3Fmode%23one:generateContent/,
  );
});

test("model route keys are trimmed, deterministic, and case-sensitive", () => {
  const routes = canonicalModelRoutes([
    { appType: "codex", requestedModel: " GPT-5.6 ", targetShareId: " one " },
    { appType: "claude", requestedModel: "sonnet", targetShareId: "two" },
  ]);
  assert.deepEqual(routes, [
    { appType: "claude", requestedModel: "sonnet", targetShareId: "two", candidates: [] },
    { appType: "codex", requestedModel: "GPT-5.6", targetShareId: "one", candidates: [] },
  ]);
  assert.equal(
    validateModelRoutes([
      ...routes,
      { appType: "codex", requestedModel: "gpt-5.6", targetShareId: "two" },
    ]),
    null,
  );
  assert.equal(
    validateModelRoutes([
      ...routes,
      { appType: "codex", requestedModel: " GPT-5.6 ", targetShareId: "two" },
    ]),
    "duplicate",
  );
});

test("changing an app atomically moves only the edited route to an eligible Share", () => {
  const routes: DraftModelRoute[] = [
    {
      clientId: "route-1",
      appType: "codex",
      requestedModel: "gpt-5.6",
      targetShareId: "share-codex",
    },
  ];
  const updated = patchDraftModelRoute(
    routes,
    "route-1",
    { appType: "claude" },
    shares,
  );
  assert.equal(updated.length, 1);
  assert.deepEqual(updated[0], {
    clientId: "route-1",
    appType: "claude",
    requestedModel: "gpt-5.6",
    targetShareId: "share-claude",
  });
  assert.equal(routes[0]?.targetShareId, "share-codex");
});

test("mine tab query state preserves unrelated dashboard parameters", () => {
  const mine = searchForClientListTab(
    "focusKind=share&focusId=s-1&region=jp",
    "mine",
  );
  assert.equal(new URLSearchParams(mine).get("tab"), "mine");
  assert.equal(new URLSearchParams(mine).get("focusId"), "s-1");
  assert.equal(clientListTabFromQuery("offline", "mine", true), "mine");
  assert.equal(clientListTabFromQuery("offline", null, true), "offline");
  assert.equal(clientListTabFromQuery("mine", null, true), "all");
  assert.equal(clientListTabFromQuery("all", "mine", false), "all");

  const other = searchForClientListTab(
    "tab=mine&shareId=s-2&action=add-route&region=jp",
    "online",
  );
  const params = new URLSearchParams(other);
  assert.equal(params.get("tab"), null);
  assert.equal(params.get("shareId"), null);
  assert.equal(params.get("action"), null);
  assert.equal(params.get("region"), "jp");

  assert.equal(new URLSearchParams(searchForClientListTab("tab=mine", "all")).get("tab"), null);
  assert.equal(searchForClientListTab("tab=mine", "online"), "");
  assert.equal(
    hrefWithClientListTab("https://router.example/clients/?tab=mine&focusId=s-1", "offline"),
    "/clients/?focusId=s-1",
  );
  assert.equal(
    hrefWithClientListTab("/clients/?region=jp", "mine"),
    "/clients/?region=jp&tab=mine",
  );
  assert.equal(
    clientListTabFromQuery("offline", null, true),
    "offline",
    "leaving mine must keep the stored status tab, not collapse to all",
  );
});

test("add-route deep links are consumed without removing the mine tab", () => {
  const search = "tab=mine&shareId=share-claude&action=add-route&region=jp";
  assert.equal(modelRouteDeepLinkShareId(search), "share-claude");
  const consumed = new URLSearchParams(consumeModelRouteDeepLink(search));
  assert.equal(consumed.get("tab"), "mine");
  assert.equal(consumed.get("region"), "jp");
  assert.equal(consumed.get("shareId"), null);
  assert.equal(consumed.get("action"), null);
  assert.equal(
    hrefWithConsumedModelRouteDeepLink(
      "https://router.example/clients/?tab=mine&shareId=share-claude&action=add-route&region=jp",
    ),
    "/clients/?tab=mine&region=jp",
  );
});

test("only currently eligible configured targets extend the mine view", () => {
  const profile: UserModelRoutingResponse = {
    enabled: true,
    apiBaseUrl: "https://api.example.com",
    revision: 2,
    eligibleShares: shares,
    routes: [
      {
        id: "one",
        appType: "claude",
        requestedModel: "sonnet",
        targetShareId: "share-claude",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
      {
        id: "stale",
        appType: "codex",
        requestedModel: "old",
        targetShareId: "share-revoked",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ],
  };
  assert.deepEqual(
    [...configuredEligibleRouteShareIds(profile)],
    ["share-claude"],
  );
});

test("mine membership accepts owners, live ShareTo grants, and explicitly routed free Shares", () => {
  const client = {
    installation: { id: "client-1", ownerEmail: "host@example.com" },
    shareIds: ["owned", "shared", "free"],
  } as DashboardClient;
  const baseShare = {
    shareName: "Share",
    subdomain: "share-name",
    userGrants: {},
  } as ShareView;
  const shareById = new Map<string, ShareView>([
    ["owned", { ...baseShare, shareId: "owned", ownerEmail: "owner@example.com" }],
    [
      "shared",
      {
        ...baseShare,
        shareId: "shared",
        userGrants: {
          alias: {
            email: "viewer@example.com",
            role: "shareto",
            active: true,
            policy: { tokenPeriod: "lifetime", expiresAt: 2_000 },
          },
        },
      },
    ],
    ["free", { ...baseShare, shareId: "free", freeAccess: true }],
  ]);

  assert.equal(
    clientBelongsToViewer(client, shareById, "OWNER@example.com", new Set(), 1_000),
    true,
  );
  assert.equal(
    clientBelongsToViewer(client, shareById, "viewer@example.com", new Set(), 1_000),
    true,
  );
  assert.equal(
    clientBelongsToViewer(client, shareById, "viewer@example.com", new Set(), 3_000),
    false,
  );
  assert.equal(
    clientBelongsToViewer(client, shareById, "free-user@example.com", new Set(["free"]), 3_000),
    true,
  );

  assert.equal(shareBelongsToViewer(shareById.get("owned")!, "owner@example.com"), true);
  assert.equal(shareBelongsToViewer(shareById.get("shared")!, "viewer@example.com", new Set(), 1_000), true);
  assert.equal(shareBelongsToViewer(shareById.get("shared")!, "viewer@example.com", new Set(), 3_000), false);
  assert.equal(shareBelongsToViewer(shareById.get("free")!, "free-user@example.com"), false);
  assert.equal(
    shareBelongsToViewer(shareById.get("free")!, "free-user@example.com", new Set(["free"])),
    true,
  );

  const hosted = {
    installation: { id: "host-1", ownerEmail: "host@example.com" },
    shareIds: ["sibling"],
  } as DashboardClient;
  const sibling = { ...baseShare, shareId: "sibling", ownerEmail: "other@example.com" };
  const orphanOwned = { ...baseShare, shareId: "orphan", ownerEmail: "host@example.com" };
  const listed = listViewerShares(
    [shareById.get("owned")!, shareById.get("shared")!, shareById.get("free")!, sibling, orphanOwned],
    [client, hosted],
    "host@example.com",
    new Set(["free"]),
    1_000,
  );
  assert.deepEqual(
    listed.map((share) => share.shareId),
    ["owned", "shared", "free", "sibling", "orphan"],
  );
});

test("the standalone wildcard is accepted but partial patterns are not", () => {
  assert.equal(
    validateModelRoutes([
      { appType: "codex", requestedModel: "gpt-5.6-sol", targetShareId: "share-codex" },
      { appType: "codex", requestedModel: WILDCARD_MODEL, targetShareId: "share-claude" },
    ]),
    null,
  );

  // Anything else containing `*` must be refused, otherwise the catch-all would
  // read as prefix/suffix matching the Router deliberately does not implement.
  for (const pattern of ["gpt-*", "*-turbo", "a*b", "**"]) {
    assert.equal(
      validateModelRoutes([
        { appType: "codex", requestedModel: pattern, targetShareId: "share-codex" },
      ]),
      "pattern",
      `${pattern} must be rejected`,
    );
  }

  // One wildcard per app: a second one for the same app is an ordinary duplicate.
  assert.equal(
    validateModelRoutes([
      { appType: "codex", requestedModel: WILDCARD_MODEL, targetShareId: "share-codex" },
      { appType: "codex", requestedModel: WILDCARD_MODEL, targetShareId: "share-claude" },
    ]),
    "duplicate",
  );
  assert.equal(
    validateModelRoutes([
      { appType: "codex", requestedModel: WILDCARD_MODEL, targetShareId: "share-codex" },
      { appType: "claude", requestedModel: WILDCARD_MODEL, targetShareId: "share-claude" },
    ]),
    null,
  );
});

test("wildcard helpers ignore surrounding whitespace and stay per-app", () => {
  assert.equal(isWildcardModel(" * "), true);
  assert.equal(isWildcardModel("gpt-*"), false);
  assert.equal(isWildcardModel(""), false);

  const routes = [
    { appType: "codex" as const, requestedModel: "*", targetShareId: "share-codex" },
    { appType: "claude" as const, requestedModel: "opus", targetShareId: "share-claude" },
  ];
  assert.equal(hasWildcardForApp(routes, "codex"), true);
  assert.equal(hasWildcardForApp(routes, "claude"), false);
  assert.equal(hasWildcardForApp(routes, "gemini"), false);
});

test("wildcard routes render curl with a placeholder instead of the reserved token", () => {
  // `model: "*"` would be forwarded verbatim and rejected upstream, so the
  // sample must never suggest it as a callable model name.
  const codex = buildUnifiedModelCurl("https://api.example.com", "sk-test", {
    appType: "codex",
    requestedModel: WILDCARD_MODEL,
  });
  assert.match(codex, /"model":"<MODEL>"/);
  assert.ok(!codex.includes('"model":"*"'));

  const gemini = buildUnifiedModelCurl("https://api.example.com", "sk-test", {
    appType: "gemini",
    requestedModel: WILDCARD_MODEL,
  });
  assert.match(gemini, /\/v1beta\/models\/<MODEL>:generateContent/);

  // Exact routes keep percent-encoding their real model name.
  const exact = buildUnifiedModelCurl("https://api.example.com", "sk-test", {
    appType: "gemini",
    requestedModel: "gemini/pro",
  });
  assert.match(exact, /gemini%2Fpro:generateContent/);
});

test("wildcards sort ahead of exact keys so canonical drafts stay stable", () => {
  const canonical = canonicalModelRoutes([
    { appType: "codex", requestedModel: "gpt-5.6-sol", targetShareId: "share-a" },
    { appType: "codex", requestedModel: " * ", targetShareId: "share-c" },
    { appType: "claude", requestedModel: "*", targetShareId: "share-d" },
  ]);
  assert.deepEqual(
    canonical.map((route) => `${route.appType}:${route.requestedModel}`),
    ["claude:*", "codex:*", "codex:gpt-5.6-sol"],
  );
});

test("pure passthrough is a lone wildcard, and any exact route ends it", () => {
  const wildcard = { appType: "codex" as const, requestedModel: "*", targetShareId: "share-c", clientId: "1" };
  const exact = { appType: "codex" as const, requestedModel: "gpt-5.6-sol", targetShareId: "share-a", clientId: "2" };
  const otherApp = { appType: "claude" as const, requestedModel: "claude-opus-5", targetShareId: "share-b", clientId: "3" };

  assert.equal(isPassthroughOnlyApp([wildcard], "codex"), true);
  // Another app's routes are irrelevant to this app's shape.
  assert.equal(isPassthroughOnlyApp([wildcard, otherApp], "codex"), true);
  // One exact route alongside it and no single upstream represents the entry point.
  assert.equal(isPassthroughOnlyApp([wildcard, exact], "codex"), false);
  assert.equal(isPassthroughOnlyApp([exact], "codex"), false);
  assert.equal(isPassthroughOnlyApp([], "codex"), false);
  // The app with no wildcard is never passthrough, even when another one is.
  assert.equal(isPassthroughOnlyApp([wildcard, otherApp], "claude"), false);
});

test("protocol slots keep one passthrough and many exact models without emitting empty apps", () => {
  const routes: DraftModelRoute[] = [
    { clientId: "w", appType: "codex", requestedModel: "*", targetShareId: "share-a" },
    { clientId: "e", appType: "codex", requestedModel: "gpt-5.5", targetShareId: "share-b" },
    { clientId: "c", appType: "claude", requestedModel: "opus", targetShareId: "share-c" },
  ];
  const slots = groupModelRoutesByProtocol(routes);
  assert.deepEqual(slots.map((slot) => slot.appType), ["claude", "codex", "gemini"]);
  assert.equal(protocolSlotMode(slots[0]), "exact");
  assert.equal(protocolSlotMode(slots[1]), "mixed");
  assert.equal(protocolSlotMode(slots[2]), "empty");
  assert.equal(slots[1].passthrough?.targetShareId, "share-a");
  assert.deepEqual(slots[1].exact.map((route) => route.requestedModel), ["gpt-5.5"]);
  assert.equal(slots[2].passthrough, null);
  assert.deepEqual(slots[2].exact, []);

  const saved = canonicalModelRoutes([
    ...slots.flatMap((slot) => [
      ...(slot.passthrough ? [slot.passthrough] : []),
      ...slot.exact,
    ]),
  ]);
  assert.deepEqual(
    saved.map((route) => `${route.appType}:${route.requestedModel}`),
    ["claude:opus", "codex:*", "codex:gpt-5.5"],
  );
});

test("the first protocol tab prefers attention, then a configured protocol, then OpenAI", () => {
  const mixed: UserModelRoutingShare[] = [
    shares[0],
    shares[1],
    {
      shareId: "share-gemini",
      shareName: "Gemini",
      subdomain: "gemini-share",
      directApiUrl: "https://gemini-share.example.com",
      access: "owner",
      freeAccess: false,
      apps: ["gemini"],
      isOnline: true,
    },
  ];
  assert.equal(defaultModelRoutingProtocol([], mixed), "codex");
  assert.equal(
    defaultModelRoutingProtocol(
      [{ appType: "gemini", requestedModel: "gemini-pro", targetShareId: "share-gemini" }],
      mixed,
    ),
    "gemini",
  );
  assert.equal(
    defaultModelRoutingProtocol(
      [
        { appType: "claude", requestedModel: "opus", targetShareId: "share-claude" },
        { appType: "codex", requestedModel: "gpt-5.6", targetShareId: "missing" },
      ],
      mixed,
    ),
    "codex",
  );
  assert.equal(
    protocolHasAttention(
      [{ appType: "codex", requestedModel: "gpt-5.6", targetShareId: "missing" }],
      mixed,
      "codex",
    ),
    true,
  );
  const slots = groupModelRoutesByProtocol([
    { clientId: "1", appType: "codex", requestedModel: "gpt-5.6", targetShareId: "share-codex" },
    { clientId: "2", appType: "codex", requestedModel: "*", targetShareId: "share-codex" },
  ]);
  assert.equal(defaultTestModelForProtocol(slots[1]), "gpt-5.6");
});

test("routing share options reuse the share card's three account lines", () => {
  const base = {
    shareId: "share-codex",
    shareName: "Codex",
    subdomain: "codex-share",
    directApiUrl: "https://codex-share.example.com",
    access: "owner",
    freeAccess: false,
    isOnline: true,
  };
  const quota = modelRoutingShareAccountLines({
    ...base,
    apps: ["codex"],
    appCapabilities: [{
      app: "codex",
      providerName: "OpenAI",
      providerType: "official_oauth",
      kind: "official_oauth",
      accountLabel: "owner@example.com",
      modelPolicy: { mode: "single", upstreamModel: "gpt-5" },
      models: [{ actualModel: "gpt-5" }],
      quota: { status: "ok", plan: "Plus", tiers: [{ label: "weekly", utilization: 55 }] },
    }],
  }, "en", "Passthrough", "Provider details unavailable");
  assert.match(quota.primaryLine, /Plus/);
  assert.match(quota.primaryLine, /weekly 55%/);
  assert.equal(quota.identityLine, "owner@example.com");
  assert.equal(quota.modelsLine, "Codex: gpt-5");

  const api = modelRoutingShareAccountLines({
    ...base,
    apps: ["codex"],
    appCapabilities: [{
      app: "codex",
      providerName: "Private",
      providerType: "openai_apikey",
      kind: "openai_apikey",
      apiUrl: "https://api.example.com/v1",
      accountLabel: "hidden@example.com",
      modelPolicy: { mode: "single", upstreamModel: "gpt-5" },
    }],
  }, "en", "Passthrough", "Provider details unavailable");
  assert.equal(api.primaryLine, "https://api.example.com/v1");
  assert.equal(api.identityLine, "-");

  const passthrough = modelRoutingShareAccountLines({
    ...base,
    apps: ["claude"],
    appCapabilities: [{
      app: "claude",
      providerName: "Anthropic",
      providerType: "claude_oauth",
      kind: "claude_oauth",
      accountLabel: "claude@example.com",
      modelPolicy: { mode: "passthrough" },
    }],
  }, "en", "Passthrough", "Provider details unavailable");
  assert.equal(passthrough.modelsLine, "Claude: Passthrough");

  const ordered = modelRoutingShareAccountLines({
    ...base,
    apps: ["codex", "claude"],
    appCapabilities: [
      { app: "codex", providerName: "OpenAI", providerType: "codex_oauth", kind: "codex_oauth", modelPolicy: { mode: "single", upstreamModel: "gpt-5" } },
      { app: "claude", providerName: "Anthropic", providerType: "claude_oauth", kind: "claude_oauth", modelPolicy: { mode: "single", upstreamModel: "opus" } },
    ],
  }, "en", "Passthrough", "Provider details unavailable");
  assert.ok(ordered.modelsLine.indexOf("Claude:") < ordered.modelsLine.indexOf("Codex:"));

  const missing = modelRoutingShareAccountLines({ ...base, apps: ["codex"] }, "en", "Passthrough", "Provider details unavailable");
  assert.deepEqual(missing, { primaryLine: "-", identityLine: "Provider details unavailable", modelsLine: "-" });
});

test("protocol share pickers stay inside the enabled app and prefer the first eligible Share", () => {
  const mixed: UserModelRoutingShare[] = [
    { ...shares[1], shareId: "share-multi", apps: ["claude", "codex"] },
    shares[0],
    shares[1],
  ];
  assert.deepEqual(
    sharesForProtocol(mixed, "codex").map((share) => share.shareId),
    ["share-multi", "share-codex"],
  );
  assert.equal(firstShareForProtocol(mixed, "gemini"), null);
  assert.equal(firstShareForProtocol(mixed, "claude")?.shareId, "share-multi");
});

test("default queues atomically promote, reorder, remove and clear without changing other protocols", () => {
  const exact: DraftModelRoute = { clientId: "exact", appType: "codex", requestedModel: "model", targetShareId: "exact-share" };
  const other: DraftModelRoute = { clientId: "other", appType: "claude", requestedModel: "*", targetShareId: "claude-share" };
  const original = [exact, other];
  const added = replacePassthroughTargets(original, "codex", ["one", "two", "three"]);
  const slot = () => groupModelRoutesByProtocol(added)[1].passthrough!;
  assert.deepEqual(modelRouteTargets(slot()), ["one", "two", "three"]);
  assert.deepEqual(original, [exact, other]);
  const id = slot().clientId;
  const reordered = replacePassthroughTargets(added, "codex", moveModelRouteTarget(modelRouteTargets(slot()), 2, 0));
  assert.deepEqual(modelRouteTargets(reordered[2]), ["three", "one", "two"]);
  assert.equal(reordered[2].clientId, id);
  assert.equal(reordered[0], exact);
  assert.equal(reordered[1], other);
  const removedPrimary = replacePassthroughTargets(reordered, "codex", modelRouteTargets(reordered[2]).slice(1));
  assert.equal(removedPrimary[2].targetShareId, "one");
  assert.deepEqual(removedPrimary[2].candidates, ["two"]);
  assert.deepEqual(replacePassthroughTargets(removedPrimary, "codex", []), original);
});

test("duplicate wildcard drafts remain visible and deletable instead of disappearing", () => {
  const routes: DraftModelRoute[] = [
    { clientId: "first", appType: "codex", requestedModel: "*", targetShareId: "a" },
    { clientId: "duplicate", appType: "codex", requestedModel: " * ", targetShareId: "b" },
  ];
  const slot = groupModelRoutesByProtocol(routes)[1];
  assert.equal(slot.passthrough?.clientId, "first");
  assert.deepEqual(slot.exact.map(route => route.clientId), ["duplicate"]);
  assert.equal(validateModelRoutes(routes), "duplicate");
  assert.equal(validateModelRoutes([slot.passthrough!]), null);
});

test("queue limits mean six total targets, with no duplicate or implicit seventh target", () => {
  const six = Array.from({ length: 6 }, (_, i) => `share-${i}`);
  assert.equal(MAX_MODEL_ROUTE_TARGETS, 6);
  const routes = replacePassthroughTargets([], "codex", six);
  assert.equal(validateModelRoutes(routes), null);
  for (const invalid of [[...six, "seventh"], ["one", "one"], ["one", " "]]) {
    assert.equal(replacePassthroughTargets(routes, "codex", invalid), routes);
  }
  const full: DraftModelRoute[] = Array.from({ length: 100 }, (_, i) => ({
    clientId: String(i), appType: "codex", requestedModel: `model-${i}`, targetShareId: "one",
  }));
  assert.equal(replacePassthroughTargets(full, "codex", ["two"]), full);
  const withWildcard = [...full.slice(1), routes[0]];
  assert.equal(replacePassthroughTargets(withWildcard, "codex", ["two"])[99].targetShareId, "two");
  for (const [from, to] of [[-1, 0], [0, 7], [0.5, 1], [NaN, 0], [1, 1]]) {
    assert.equal(moveModelRouteTarget(six, from, to), six);
  }
  assert.deepEqual(canonicalModelRoutes(routes)[0].candidates, six.slice(1));
});

test("changing a primary removes it from backups, and validation catches duplicate and oversized backups", () => {
  const original: DraftModelRoute[] = [{ clientId: "r", appType: "codex", requestedModel: "m", targetShareId: "a", candidates: ["b", "c"] }];
  const updated = patchDraftModelRoute(original, "r", { targetShareId: "b" }, shares);
  assert.deepEqual(modelRouteTargets(updated[0]), ["b", "c"]);
  assert.deepEqual(modelRouteTargets(original[0]), ["a", "b", "c"]);
  assert.equal(validateModelRoutes([{ ...original[0], candidates: ["a"] }]), "duplicate_candidate");
  assert.equal(validateModelRoutes([{ ...original[0], candidates: ["b", " b "] }]), "duplicate_candidate");
  assert.equal(validateModelRoutes([{ ...original[0], candidates: ["1", "2", "3", "4", "5", "6"] }]), "too_many_candidates");
});

test("backup eligibility drives attention and mine membership with protocol isolation", () => {
  const route = { id: "r", appType: "codex" as const, requestedModel: "*", targetShareId: "share-codex", candidates: ["backup"], createdAt: "", updatedAt: "" };
  const backup: UserModelRoutingShare = { ...shares[0], shareId: "backup", isOnline: false };
  assert.equal(protocolHasAttention([route], [...shares, backup], "codex"), false, "offline is still configurable");
  assert.equal(protocolHasAttention([route], shares, "codex"), true);
  assert.equal(protocolHasAttention([route], shares, "claude"), false);
  const profile: UserModelRoutingResponse = { enabled: true, apiBaseUrl: "", revision: 1, routes: [route], eligibleShares: [...shares, backup] };
  assert.deepEqual([...configuredEligibleRouteShareIds(profile)], ["share-codex", "backup"]);
  profile.eligibleShares = [...shares, { ...backup, apps: ["claude"] }];
  assert.deepEqual([...configuredEligibleRouteShareIds(profile)], ["share-codex"]);
  assert.equal(protocolHasAttention([route], profile.eligibleShares, "codex"), true);
});

test("legacy routing responses retain strict per-protocol account and health matching", () => {
  const now = 1_800_000_000_000;
  const health: ShareModelHealthStatus = { state: "healthy", checkedAt: now / 1000 - 10, staleAt: now / 1000 + 3900, appType: "codex", healthFingerprint: "current", source: "server_manual", reasonCode: "probe_success", recentResults: [] };
  const share: UserModelRoutingShare = {
    ...shares[0], apps: ["codex", "claude"], appCapabilities: [
      { app: "codex", kind: "codex_oauth", accountEmail: "codex@example.test", healthFingerprint: "current", liveModelHealthStatus: health, modelPolicy: { mode: "single", upstreamModel: "codex-model" } },
      { app: "claude", kind: "claude_oauth", accountEmail: "claude@example.test", healthFingerprint: "claude-fingerprint", modelPolicy: { mode: "single", upstreamModel: "claude-model" } },
    ],
  };
  const labels = { passthrough: "Passthrough", unavailable: "Unavailable" };
  const view = () => modelRoutingShareAccountView(share, "codex", "en", labels, now);
  assert.match(view().toneClassName!, /bg-emerald-50/);
  assert.equal(view().identityLine, "codex@example.test");
  assert.equal(view().modelsLine, "Codex: codex-model");
  const claude = modelRoutingShareAccountView(share, "claude", "en", labels, now);
  assert.equal(claude.identityLine, "claude@example.test");
  assert.equal(claude.modelsLine, "Claude: claude-model");
  assert.match(claude.toneClassName!, /bg-slate-50/);
  for (const [state, tone] of [["degraded", "amber"], ["unavailable", "red"], ["unknown", "slate"]] as const) {
    share.appCapabilities![0].liveModelHealthStatus = { ...health, state };
    assert.match(view().toneClassName!, new RegExp(`bg-${tone}-50`));
    assert.ok(view().healthLabel, "health is conveyed in text, not color alone");
  }
  for (const invalid of [
    { ...health, appType: "claude" }, { ...health, healthFingerprint: "old" },
    { ...health, staleAt: now / 1000 - 1 }, { ...health, checkedAt: now / 1000 + 1 },
    { ...health, checkedAt: undefined },
  ]) {
    share.appCapabilities![0].liveModelHealthStatus = invalid;
    assert.match(view().toneClassName!, /bg-slate-50/);
  }
  delete share.appCapabilities![0].liveModelHealthStatus;
  share.appCapabilities![0].modelHealthStatus = health;
  assert.match(view().toneClassName!, /bg-emerald-50/);
  delete share.appCapabilities![0].healthFingerprint;
  assert.match(view().toneClassName!, /bg-slate-50/);
  delete share.appCapabilities;
  assert.match(view().toneClassName!, /bg-slate-50/);
  assert.equal(view().identityLine, "Unavailable");
});

test("Transfer batches preserve queue order, filter stale checks and enforce capacity atomically", () => {
  const selected = ["primary", "backup"];
  const available = ["one", "two", "three", "four", "five"];
  assert.deepEqual(modelRouteTransferSelection(available, ["two", "revoked", "one", "one"]), ["one", "two"]);
  assert.deepEqual(transferModelRouteTargets(selected, available, ["two", "one", "revoked"], "in"), ["primary", "backup", "one", "two"]);
  assert.equal(transferModelRouteTargets(selected, available, available, "in"), selected, "never silently truncate an over-capacity transfer");
  assert.equal(transferModelRouteTargets(selected, available, ["revoked", "primary"], "in"), selected);
  const six = transferModelRouteTargets(selected, available, available.slice(0, 4), "in");
  assert.equal(six.length, MAX_MODEL_ROUTE_TARGETS);
  assert.deepEqual(transferModelRouteTargets(six, [], ["primary", "two", "revoked"], "out"), ["backup", "one", "three", "four"]);
  assert.deepEqual(transferModelRouteTargets(six, [], six, "out"), []);
  assert.deepEqual(transferModelRouteTargets(["revoked"], [], ["revoked"], "out"), [], "unavailable targets remain removable");
  assert.equal(transferModelRouteTargets(selected, available, [], "out"), selected);
  const filtered = ["two"];
  assert.deepEqual(transferModelRouteTargets(selected, filtered, ["one", "two"], "in"), ["primary", "backup", "two"], "only visible checked results move");
  assert.deepEqual(selected, ["primary", "backup"], "inputs stay immutable");
});

test("all routing protocols reuse the All card Share health without changing their own account identity", (t) => {
  const now = 1_800_000_000_000;
  t.mock.method(Date, "now", () => now);
  const health: ShareModelHealthStatus = { state: "healthy", checkedAt: now / 1000 - 10, staleAt: now / 1000 + 3900, appType: "codex", model: "observed-codex-model", healthFingerprint: "current", source: "server_manual", reasonCode: "probe_success", recentResults: [] };
  const apps = ["claude", "codex", "gemini"] as const;
  const share: UserModelRoutingShare = {
    ...shares[0], apps: [...apps], modelHealthStatus: { ...health, state: "unavailable" }, liveModelHealthStatus: health,
    appCapabilities: apps.map(app => ({ app, kind: "official_oauth", accountEmail: `${app}@example.test`, healthFingerprint: app === "codex" ? "current" : `${app}-fingerprint`, modelPolicy: { mode: "single", upstreamModel: `${app}-model` } })),
  };
  const overview = { appType: "claude", appRuntimes: { codex: { modelProbe: { healthFingerprint: "current" } } } } as unknown as ShareView;
  const labels = { passthrough: "Passthrough", unavailable: "Unavailable" };
  const cases: ShareModelHealthStatus[] = [
    health, { ...health, state: "degraded", reasonCode: "probe_slow" },
    { ...health, state: "unavailable", reasonCode: "upstream_rate_limited", statusCode: 429 },
    { ...health, state: "unknown" }, { ...health, staleAt: now / 1000 - 1 },
    { ...health, checkedAt: now / 1000 + 1 }, { ...health, healthFingerprint: "old" },
    { ...health, source: "router_connection_test" }, { ...health, source: "periodic" },
  ];
  for (const status of cases) {
    share.liveModelHealthStatus = status;
    overview.modelHealthStatus = share.modelHealthStatus;
    overview.liveModelHealthStatus = status;
    for (const locale of ["en", "zh-CN"] as const) for (const app of apps) {
      const view = modelRoutingShareAccountView(share, app, locale, labels, now);
      assert.equal(view.toneClassName, modelHealthTone(overview, undefined, locale).className, `${app} ${status.state}`);
      assert.equal(view.panelTitle, modelHealthTitle(overview, undefined, locale));
      assert.equal(view.identityLine, `${app}@example.test`);
      assert.match(view.modelsLine, new RegExp(`${app}-model`));
      assert.match(view.healthLabel!, /^Share · /, "the label identifies Share health, not an unobserved protocol check");
    }
  }
  delete share.liveModelHealthStatus;
  for (const app of apps) assert.match(modelRoutingShareAccountView(share, app, "en", labels, now).toneClassName!, /bg-red-50/, "canonical fallback is also shared");
  share.liveModelHealthStatus = { ...health, state: "unknown", checkedAt: undefined, staleAt: undefined };
  for (const app of apps) assert.match(modelRoutingShareAccountView(share, app, "en", labels, now).toneClassName!, /bg-slate-50/, "unknown live evidence cannot be replaced by old canonical color");
});

// ---- Agent layers (plan §5.4, §7) ----

function layerRoute(clientId: string, appType: "claude" | "codex" | "gemini", requestedModel: string, targetShareId = "share-a"): AgentDraftModelRoute {
  return { clientId, appType, requestedModel, targetShareId, candidates: [] };
}
function agentLayer(agentKey: DraftAgentLayer["agentKey"], routes: AgentDraftModelRoute[], options: Partial<Pick<DraftAgentLayer, "enabled" | "strict">> = {}): DraftAgentLayer {
  return { agentKey, enabled: true, strict: false, routes, ...options };
}
const defaults = [
  layerRoute("d-star", "codex", "*"),
  layerRoute("d-gpt", "codex", "gpt-5"),
  layerRoute("d-mini", "codex", "gpt-5-mini"),
  layerRoute("d-claude", "claude", "*"),
];
const ids = (routes: Array<{ route: AgentDraftModelRoute } | AgentDraftModelRoute>) =>
  routes.map(item => "route" in item ? `${item.route.clientId}` : item.clientId);

test("effective rules: an Agent exact rule overrides the same default model and inherits the rest", () => {
  const layer = agentLayer("grok", [layerRoute("g-gpt", "codex", "gpt-5", "share-b")]);
  const effective = effectiveModelRoutes(defaults, layer, "codex");
  assert.deepEqual(ids(effective), ["g-gpt", "d-mini", "d-star"]);
  assert.deepEqual(effective.map(item => item.layer), ["agent", "default", "default"]);
  assert.deepEqual(ids(inheritedRoutes(defaults, [layer], "grok", "codex")), ["d-mini", "d-star"]);
});

test("effective rules: an Agent `*` for the protocol replaces every default rule", () => {
  const layer = agentLayer("grok", [layerRoute("g-star", "codex", "*")]);
  assert.deepEqual(ids(effectiveModelRoutes(defaults, layer, "codex")), ["g-star"]);
  assert.deepEqual(inheritedRoutes(defaults, [layer], "grok", "codex"), []);
  // Other protocols still inherit.
  assert.deepEqual(ids(inheritedRoutes(defaults, [layer], "grok", "claude")), ["d-claude"]);
});

test("effective rules: strict uses only the Agent's rules, even with none", () => {
  const layer = agentLayer("codex", [], { strict: true });
  assert.deepEqual(effectiveModelRoutes(defaults, layer, "codex"), []);
  assert.deepEqual(inheritedRoutes(defaults, [layer], "codex", "codex"), []);
});

test("effective rules: a disabled layer uses only the default rules, before strict", () => {
  const layer = agentLayer("codex", [layerRoute("c-gpt", "codex", "gpt-5")], { enabled: false, strict: true });
  assert.deepEqual(ids(effectiveModelRoutes(defaults, layer, "codex")), ["d-star", "d-gpt", "d-mini"]);
  assert.deepEqual(ids(inheritedRoutes(defaults, [layer], "codex", "codex")), ["d-star", "d-gpt", "d-mini"]);
});

test("inherited rules: none for the default layer or without Agent layers", () => {
  assert.deepEqual(inheritedRoutes(defaults, [agentLayer("pi", [])], "default", "codex"), []);
  assert.deepEqual(inheritedRoutes(defaults, null, "pi", "codex"), []);
  // A missing layer behaves like the PUT default: enabled, not strict, no rules.
  assert.deepEqual(ids(inheritedRoutes(defaults, [], "pi", "codex")), ["d-gpt", "d-mini", "d-star"]);
});

test("layer protocols follow plan §8", () => {
  assert.deepEqual(layerProtocols("default"), ["claude", "codex", "gemini"]);
  assert.deepEqual(layerProtocols("claude-code"), ["claude"]);
  assert.deepEqual(layerProtocols("grok"), ["codex", "claude"]);
  assert.deepEqual(layerProtocols("agy"), ["gemini", "codex"]);
  assert.deepEqual(Object.keys(AGENT_PROTOCOLS), ["claude-code", "codex", "grok", "agy", "opencode", "pi"]);
});

test("draftAgentLayers is null without layer support", () => {
  assert.equal(draftAgentLayers({}), null);
  assert.equal(draftAgentLayers({ agentLayers: [] })!.length, 6);
});

test("validation runs per layer, then the 500-rule total", () => {
  assert.equal(validateModelRoutingLayers(defaults, null), null);
  // The same model in two layers is fine.
  assert.equal(validateModelRoutingLayers(defaults, [agentLayer("grok", [layerRoute("g", "codex", "gpt-5")])]), null);
  assert.deepEqual(validateModelRoutingLayers(defaults, [
    agentLayer("grok", [layerRoute("g1", "codex", "gpt-5"), layerRoute("g2", "codex", "gpt-5")]),
  ]), { layer: "grok", error: "duplicate" });
  assert.deepEqual(validateModelRoutingLayers(defaults, [
    agentLayer("pi", [layerRoute("p1", "codex", "*"), layerRoute("p2", "codex", "*")]),
  ]), { layer: "pi", error: "duplicate" });
  const many = (prefix: string) => Array.from({ length: 100 }, (_, index) => layerRoute(`${prefix}${index}`, "codex", `${prefix}-${index}`));
  const layers = (["claude-code", "codex", "grok", "agy"] as const).map(key => agentLayer(key, many(key)));
  assert.equal(totalModelRouteCount(defaults, layers), 404);
  assert.equal(validateModelRoutingLayers(many("d"), layers), null);
  assert.deepEqual(validateModelRoutingLayers(many("d"), [...layers, agentLayer("pi", [layerRoute("x", "codex", "x")])]),
    { layer: "default", error: "too_many_total" });
  assert.deepEqual(validateModelRoutingLayers(defaults, [agentLayer("pi", many("p").concat(layerRoute("x", "codex", "x")))]),
    { layer: "pi", error: "too_many" });
});

test("layer diff lists route and setting changes with their layer", () => {
  const saved = { routes: defaults, agentLayers: [agentLayer("grok", [layerRoute("g", "codex", "gpt-5")])] };
  const draft = {
    routes: defaults,
    agentLayers: [agentLayer("grok", [layerRoute("g", "codex", "gpt-5.1")], { strict: true }), agentLayer("pi", [], { enabled: false })],
  };
  const changes = diffModelRoutingLayers(saved, draft);
  assert.deepEqual(changes.map(change => change.key), ["grok:strict", "grok:g:model", "pi:enabled"]);
  assert.deepEqual(changes.map(change => change.layer), ["grok", "grok", "pi"]);
  assert.equal(changes[0].type === "setting" && changes[0].before === false && changes[0].after === true, true);
  assert.equal(changes[1].type === "route" && changes[1].change.kind, "model");
  // Without layer drafts only the default layer is compared.
  assert.deepEqual(diffModelRoutingLayers(saved, { routes: defaults, agentLayers: null }), []);
});

test("Router error codes map to translated messages", () => {
  assert.equal(modelRoutingErrorMessageKey("user_model_route_agent_unknown", { agentKey: "x", source: "path" }), "modelHub.agent.error.agentUnknownPath");
  assert.equal(modelRoutingErrorMessageKey("user_model_route_agent_unknown", { agentKey: "x", source: "header" }), "modelHub.agent.error.agentUnknownHeader");
  assert.equal(modelRoutingErrorMessageKey("user_model_route_not_configured", { strict: true }), "modelHub.agent.error.strictNotConfigured");
  assert.equal(modelRoutingErrorMessageKey("user_model_route_not_configured", { strict: false }), null);
  assert.equal(modelRoutingErrorMessageKey("model_routing_agent_invalid", { agentKey: "x" }), "modelHub.agent.error.agentInvalid");
  assert.equal(modelRoutingErrorMessageKey("model_routing_layer_limit", { agentKey: "grok", limit: 100 }), "modelHub.agent.error.layerLimit");
  assert.equal(modelRoutingErrorMessageKey("model_routing_revision_conflict"), null);
  assert.equal(modelRoutingErrorMessageKey(undefined), null);
  assert.equal(modelRoutingLayerLabel("agy", "Default"), "Antigravity");
  assert.equal(modelRoutingLayerLabel("default", "Default"), "Default");
});
