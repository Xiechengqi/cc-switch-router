import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { HOME_MAP_COLLAPSED_KEY, homeMapCollapsed } from "@/components/dashboard/home-map-state";

test("a stored map choice wins and phones start collapsed without one", () => {
  assert.equal(homeMapCollapsed(true, false), true);
  assert.equal(homeMapCollapsed(false, true), false);
  assert.equal(homeMapCollapsed(null, true), true);
  assert.equal(homeMapCollapsed(null, false), false);
  assert.equal(homeMapCollapsed("yes", false), false);
  assert.equal(HOME_MAP_COLLAPSED_KEY, "tokenswitch_router_home_map_collapsed_v1");
});

test("the home map reads the choice synchronously and drops the map when collapsed", () => {
  const page = readFileSync(new URL("./clients-page.tsx", import.meta.url), "utf8");
  assert.match(page, /<HomeMap data=\{data\} \/>/);
  assert.doesNotMatch(page, /<LiveMap/);

  const homeMap = readFileSync(new URL("./home-map.tsx", import.meta.url), "utf8");
  assert.match(homeMap, /React\.useSyncExternalStore\(subscribe, getSnapshot, getServerSnapshot\)/);
  assert.match(homeMap, /if \(collapsed == null\) return <div className="h-11 sm:h-\[420px\]" aria-hidden="true" \/>;/);
  const branches = homeMap.slice(homeMap.indexOf("if (!collapsed)"));
  assert.equal(branches.match(/<LiveMap/g)?.length, 1);
  assert.match(branches, /<StatsStrip data=\{data\}/);
});
