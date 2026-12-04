import assert from "node:assert/strict";
import test from "node:test";
import {clientMarketWorkspaceFromQuery,clientMarketTenantFromQuery,onlineShopSpecLine,
  onlineListingAvailability,onlineListingBuyerAction,onlineListingDirectlyRentable,onlineListingRentable,
  aggregateOnlineShopCountries,shopContinentForCountry,SHOP_CONTINENTS,shopReliability,
  sortShopListings,matchesShopQuery,endReasonKey} from "./host-utils";

test("seller and rental links select their workspace", () => {
  assert.equal(clientMarketWorkspaceFromQuery("selling", null), "selling");
  assert.equal(clientMarketWorkspaceFromQuery(null, "mine"), "selling");
  assert.equal(clientMarketWorkspaceFromQuery("rentals", null), "catalog");
  assert.equal(clientMarketWorkspaceFromQuery(null, null), "catalog");
  assert.equal(clientMarketWorkspaceFromQuery("audit", null), "audit");
  assert.equal(clientMarketTenantFromQuery("rentals", null), true);
  assert.equal(clientMarketTenantFromQuery(null, "rental-1"), true);
  assert.equal(clientMarketTenantFromQuery("selling", null), false);
});

test("online shop spec line uses GiB memory and leaves disk off the card", () => {
  assert.equal(onlineShopSpecLine(undefined), "");
  assert.equal(onlineShopSpecLine({ arch: "x86_64", cpu: 4, memoryBytes: 3.8 * 2 ** 30 }), "x86_64 · 4C · 3.8G");
  assert.equal(onlineShopSpecLine({ arch: "aarch64", cpu: null, memoryBytes: null }), "aarch64");
});

test("online shop cards count rentable listings and ignore occupied or offline ones", () => {
  assert.equal(onlineListingRentable({ state: "listed", exclusiveManagement: true, occupied: false, healthy: true }), true);
  assert.equal(onlineListingRentable({ state: "listed", exclusiveManagement: true, occupied: true, healthy: true }), false);
  assert.equal(onlineListingRentable({ state: "listed", exclusiveManagement: true, occupied: false, healthy: false }), false);
  assert.equal(onlineListingRentable({ state: "listed", occupied: false, healthy: true }), false);
  const cards = aggregateOnlineShopCountries([
    { country: "jp", state: "listed", exclusiveManagement: true, occupied: false, healthy: true },
    { country: "JP", state: "listed", exclusiveManagement: true, occupied: false, healthy: true },
    { country: "JP", state: "listed", exclusiveManagement: true, occupied: true, healthy: true },
    { country: null, state: "listed", exclusiveManagement: true, occupied: false, healthy: true },
  ]);
  const japan = cards.find((card) => card.code === "JP");
  assert.equal(japan?.idle, 2);
  assert.equal(japan?.total, 3);
  assert.equal(cards.find((card) => card.code === "unknown")?.continent, "other");
});

test("region availability uses the signed-in buyer's terms", () => {
  const listing = { country: "US", state: "listed", exclusiveManagement: true, occupied: false, healthy: true };
  const [buyer] = aggregateOnlineShopCountries([listing]);
  const [owner] = aggregateOnlineShopCountries([{ ...listing, owned: true, ownerRental: true }]);
  const [legacy] = aggregateOnlineShopCountries([{ ...listing, owned: true }]);
  const [gated] = aggregateOnlineShopCountries([{ ...listing, buyerAction: "request_access" }]);
  assert.equal(buyer.idle, 1);
  assert.equal(owner.idle, 1);
  assert.equal(legacy.total, 1);
  assert.equal(legacy.idle, 0);
  assert.equal(gated.idle, 0);
});

test("cards use the shared availability reason and apply self-rental eligibility separately", () => {
  const listing = { state: "listed", occupied: false, healthy: false, exclusiveManagement: true };
  assert.equal(onlineListingAvailability(listing), "unavailable");
  for (const availability of ["upgrading", "switching", "offline", "unavailable", "occupied"] as const) {
    assert.equal(onlineListingAvailability({ ...listing, availability }), availability);
  }
  assert.equal(onlineListingAvailability({ ...listing, availability: "available", owned: true }), "upgrade_required");
  const available = { ...listing, availability: "available" as const };
  const gated = { ...available, buyerAction: "request_access" as const };
  assert.equal(onlineListingBuyerAction(gated, true), "request_access");
  assert.equal(onlineListingDirectlyRentable(gated), false);
  assert.equal(onlineListingBuyerAction(available, false), "login");
  assert.equal(onlineListingDirectlyRentable({ ...available, buyerAction: "login" }), true);
  assert.equal(onlineListingBuyerAction({ ...available, owned: true, ownerRental: true }, true), "self_rent");
  assert.equal(onlineListingDirectlyRentable({ ...available, buyerAction: "unavailable" }), false);
});

test("shop continents keep ISO regions distinct and group unknown codes as other", () => {
  assert.equal(shopContinentForCountry("HK"), "asia");
  assert.equal(shopContinentForCountry("MO"), "asia");
  assert.equal(shopContinentForCountry("TW"), "asia");
  assert.equal(shopContinentForCountry("CN"), "asia");
  assert.equal(shopContinentForCountry("au"), "oceania");
  assert.equal(shopContinentForCountry("US"), "north_america");
  assert.equal(shopContinentForCountry("BR"), "south_america");
  assert.equal(shopContinentForCountry("DE"), "europe");
  assert.equal(shopContinentForCountry("ZA"), "africa");
  assert.equal(shopContinentForCountry("AQ"), "other");
  assert.equal(shopContinentForCountry(""), "other");
  assert.equal(shopContinentForCountry("CHN"), "other");
  assert.equal(SHOP_CONTINENTS[0], "all");
});

test("stable Clients with enough observations lead the catalog, with explicit price and age sorts", () => {
  const now = Date.parse("2026-06-29T12:00:00Z");
  const base = { owned: false, ownerRental: true, exclusiveManagement: true, healthy: true, occupied: false, state: "listed", cyclePriceMinor: 1200 };
  const covered = { observedMinutes30d: 24_000, observedDays30d: 28 };
  const rows = [
    { ...base, ...covered, installationId: "young", registeredAt: "2026-06-01T00:00:00Z", onlineRate30d: 99 },
    { ...base, installationId: "busy", registeredAt: "2025-01-01T00:00:00Z", availability: "occupied" as const, occupied: true },
    { ...base, ...covered, installationId: "old-low", registeredAt: "2026-01-01T00:00:00Z", onlineRate30d: 80, cyclePriceMinor: 500 },
    { ...base, ...covered, installationId: "old-high", registeredAt: "2026-01-01T00:00:00Z", onlineRate30d: 95 },
    { ...base, installationId: "thin", registeredAt: "2025-06-01T00:00:00Z", onlineRate30d: 100, observedDays30d: 3, observedMinutes30d: 3 },
  ];
  assert.equal(shopReliability(rows[4], now).sufficient, false);
  assert.deepEqual(sortShopListings(rows, "stability", now).map((row) => row.installationId), ["young", "old-high", "old-low", "thin", "busy"]);
  assert.equal(sortShopListings(rows, "price", now)[0]?.installationId, "old-low");
  assert.equal(sortShopListings(rows, "age", now)[0]?.installationId, "thin");
});

test("shop search matches title, public name, seller and country, case-insensitively", () => {
  const listing = { title: "Tokyo Home", label: "client-8f3a21c0", sellerEmail: "seller@example.test", country: "JP" };
  const name = (code: string) => (code === "JP" ? "Japan" : code);
  for (const query of ["", "tokyo", "8F3A", "SELLER@", "jp", "japan"]) assert.equal(matchesShopQuery(listing, query, name), true, query);
  assert.equal(matchesShopQuery(listing, "germany", name), false);
  assert.equal(matchesShopQuery({ ...listing, country: null }, "unknown", name), false);
});

test("rental end reasons include seller reclaim and completed trials", () => {
  assert.equal(endReasonKey("provider_reclaim"), "clientMarket.endReason.provider_reclaim");
  assert.equal(endReasonKey("trial_completed"), "clientMarket.endReason.trial_completed");
  assert.equal(endReasonKey("voluntary"), "clientTermination.voluntary");
  assert.equal(endReasonKey("something_new"), "clientTermination.systemExit");
  assert.equal(endReasonKey(null), "clientTermination.systemExit");
});
