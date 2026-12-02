import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  ALL_PROVIDERS,
  boardProviderTabs,
  boardViewFrom,
  matchesProvider,
  rentableFirst,
  shareInStatusTab,
} from "@/components/dashboard/board-share-view";
import type { ShareView } from "@/lib/types";

function share(shareId: string, familyId?: string, overrides: Partial<ShareView> = {}): ShareView {
  return {
    shareId,
    capacityPoolId: shareId,
    shareName: shareId,
    freeAccess: false,
    subdomain: shareId,
    appType: "codex",
    tokenLimit: 1_000,
    parallelLimit: 3,
    tokensUsed: 0,
    requestsCount: 0,
    shareStatus: "active",
    createdAt: "2026-08-20T00:00:00Z",
    expiresAt: "2026-08-25T00:00:00Z",
    isOnline: true,
    routeState: "active",
    activeRequests: 0,
    onlineRate24h: 100,
    providerIdentity: familyId
      ? { schemaVersion: 1, familyId, category: "official", displayName: familyId.toUpperCase(), catalogVersion: "1" }
      : undefined,
    ...overrides,
  };
}

test("an unknown stored view falls back to the Client view", () => {
  assert.equal(boardViewFrom("share"), "share");
  assert.equal(boardViewFrom("client"), "client");
  assert.equal(boardViewFrom("grid"), "client");
  assert.equal(boardViewFrom(null), "client");
});

test("provider tabs list every provider and count only what the other filters leave", () => {
  const all = [share("a", "openai"), share("b", "openai"), share("c", "anthropic"), share("d")];
  const tabs = boardProviderTabs(all, [all[0], all[2], all[3]]);
  assert.deepEqual(tabs.map((tab) => [tab.key, tab.count]), [
    ["anthropic", 1],
    ["openai", 1],
    ["unknown", 1],
  ]);
  const narrowed = boardProviderTabs(all, [all[2]]);
  assert.deepEqual(narrowed.map((tab) => [tab.key, tab.count]), [["anthropic", 1], ["openai", 0], ["unknown", 0]]);
  assert.ok(matchesProvider(all[0], ALL_PROVIDERS));
  assert.ok(matchesProvider(all[0], "openai"));
  assert.ok(!matchesProvider(all[2], "openai"));
});

test("Shares with a free seat come first and the order is otherwise kept", () => {
  const list = [share("a"), share("b"), share("c"), share("d")];
  assert.deepEqual(rentableFirst(list, new Set(["c", "a"])).map((item) => item.shareId), ["a", "c", "b", "d"]);
  assert.equal(rentableFirst(list, new Set()), list);
  assert.equal(rentableFirst(list, new Set(["x"])), list);
});

test("status tabs read a Share's own state and count available as online", () => {
  const offline = share("o", undefined, { isOnline: false });
  const available = share("v", undefined, { operationalSummary: { state: "available", additionalReasonCount: 0 } });
  assert.ok(shareInStatusTab(offline, "offline"));
  assert.ok(!shareInStatusTab(offline, "online"));
  assert.ok(shareInStatusTab(available, "online"));
  assert.ok(shareInStatusTab(offline, "all"));
});

test("the board has a Client/Share view switch, provider tabs and no rentable-only filter", () => {
  const board = readFileSync(new URL("./client-board.tsx", import.meta.url), "utf8");
  assert.match(board, /usePersistentState<BoardView>\("tokenswitch_router_board_view_v1", "client"\)/);
  assert.match(board, /aria-label=\{t\("dashboard\.providerFilter"\)\}/);
  assert.doesNotMatch(board, /rentableSharesOnly|filterRentableShares/);
  assert.match(board, /rentableFirst\(list\.filter\(\(share\) => matchesProvider\(share, providerFilter\)\), rentableShareIds\)/);
});
