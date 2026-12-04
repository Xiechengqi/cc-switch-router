import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("shop filters and cards use Tailwind classes instead of stripped custom CSS", () => {
  const shop = readFileSync(new URL("./online-shop.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../../../app/globals.css", import.meta.url), "utf8");
  assert.match(shop, /justify-between/);
  assert.doesNotMatch(shop, /clientMarket\.shop\.mine/);
  // Share Market toolbar: gray / sky chips at h-9, continents always listed
  // (disabled when empty), the toggle, then the compact search at the far right.
  assert.match(shop, /inline-flex h-9 shrink-0 items-center gap-1\.5 rounded-lg px-2\.5 text-xs/);
  assert.match(shop, /bg-sky-100 font-semibold text-sky-800/);
  assert.match(shop, /SHOP_CONTINENTS\.map\(/);
  // "全部" is never disabled; an empty continent is.
  assert.match(shop, /disabled=\{!selected && value !== "all" && members\.length === 0\}/);
  assert.match(shop, /<CircleDot[\s\S]*?\{rentable\.label\}[\s\S]*?<label className="flex h-9 w-44/);
  // Country chips of the chosen continent stay on one row and scroll sideways.
  assert.match(shop, /flex min-w-0 gap-1 overflow-x-auto/);
  assert.match(shop, /countries\.length > 0/);
  assert.match(shop, /ONLINE_CLIENT_CARD_GRID_CLASS/);
  assert.match(shop, /grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4/);
  assert.match(shop, /clientMarket\.shop\.sellingSearch/);
  assert.match(shop, /clientMarket\.shop\.filter\.listed/);
  assert.match(shop, /clientMarket\.shop\.listAdd/);
  assert.doesNotMatch(shop, /filter\.listable/);
  assert.doesNotMatch(shop, /canAdd/);
  assert.doesNotMatch(css, /client-market-shop-continent/);
});

test("shop cards lead with the egress and never show the tenant", () => {
  const shop = readFileSync(new URL("./online-shop.tsx", import.meta.url), "utf8");
  assert.match(shop, /<header[\s\S]*?<ClientEgressLine listing=\{listing\} emphasize \/>/);
  assert.doesNotMatch(shop, /clientMarket\.shop\.network/);
  assert.doesNotMatch(shop, /tenantEmail/);
  assert.match(shop, /clientDisplayName\(listing\)/);
});

test("Client market buttons never use a blue fill and in-page controls stay at h-9", () => {
  const files = ["online-shop.tsx", "shop-catalog.tsx", "my-rentals.tsx", "seller-workspace.tsx", "online-market.tsx", "lease-actions.tsx"];
  for (const file of files) {
    const text = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(text, /from-accent|to-\[#4D7CFF\]|\bbg-(?:accent|primary)\b(?!\/)/, `${file} must not fill a button with blue`);
  }
  const page = ["online-shop.tsx", "shop-catalog.tsx", "my-rentals.tsx", "seller-workspace.tsx", "online-market.tsx"];
  for (const file of page) {
    const text = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(text, /\b(?:min-)?h-11\b/, `${file} in-page controls are h-9`);
  }
  const css = readFileSync(new URL("../../../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /\.button--primary \{\s*--button-bg: rgb\(var\(--router-card\)\);/);
  const catalog = readFileSync(new URL("./shop-catalog.tsx", import.meta.url), "utf8");
  assert.match(catalog, /continent === "all" \|\| continentOf\(shopCountryKey\(item\.country\)\) === continent/);
});

test("Client listing dialog: Router select, no consent checkbox, no dividers, trial in hours", () => {
  const dialog = readFileSync(new URL("./client-listing-add-dialog.tsx", import.meta.url), "utf8");
  const terms = readFileSync(new URL("./client-listing-terms.tsx", import.meta.url), "utf8");
  assert.match(dialog, /<CompactSelect/);
  assert.doesNotMatch(dialog, /<select\b|type="checkbox"|border-t|shareMarketHref|listing\.change"/);
  assert.match(dialog, /acknowledged: true/);
  // A re-check keeps the last result instead of flashing back to "checking".
  assert.match(dialog, /const lastProbe = probe\?\.id === selectedId \? probe : null;/);
  assert.doesNotMatch(terms, /addTrial|setLimit|removeTrial|removeLimit|trialDays/);
  assert.match(terms, /trialHours: paid && term \? Number\(term\) : 0/);
  assert.match(terms, /noTrialPlaceholder/);
  const css = readFileSync(new URL("../../../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /@layer base \{\s*a \{\s*color: inherit;/, "link colors must not override Tailwind utilities");
});

test("Client catalog links to account rentals and focuses the new order after checkout", () => {
  const shop = readFileSync(new URL("./online-shop.tsx", import.meta.url), "utf8");
  const catalog = readFileSync(new URL("./shop-catalog.tsx", import.meta.url), "utf8");
  const market = readFileSync(new URL("./online-market.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(shop + catalog, /mine\?\.selected|mineCount|SHOP_MINE_KEY/);
  assert.match(market, /href=\{clientMarketTenantHref\(\)\}/);
  assert.match(market, /router\.push\(clientMarketTenantHref\(id\)\)/);
  assert.match(catalog, /ClientOfferAction/);
});

test("the tenant's rental card follows the Share card and opens the console in the dashboard window", () => {
  const rentals = readFileSync(new URL("./my-rentals.tsx", import.meta.url), "utf8");
  const actions = readFileSync(new URL("./lease-actions.tsx", import.meta.url), "utf8");
  // Share card grid on the market page; one card wide in the board's "My rental" dialog.
  assert.match(rentals, /className=\{installationId \? "grid min-w-0 grid-cols-1 gap-3" : MARKET_SHARE_CARD_GRID_CLASS\}/);
  assert.match(rentals, /"grid min-w-0 scroll-mt-20 content-start gap-2\.5 rounded-xl border bg-white p-3 shadow-sm outline-none"/);
  assert.match(rentals, /openConsole\(\{ clientId: lease\.leaseId, kind: "console", url: lease\.clientUrl/);
  assert.match(rentals, /t\("dashboard\.clientConsole"\)/);
  // No new tab, setup checklist, IP-checker hint or details link.
  assert.doesNotMatch(rentals, /target="_blank"|Onboarding|clientMarket\.onboarding|ipHint|clientMarket\.mine\.details|clientMarketTenantHref/);
  // Workspace backups are gone from every rental action.
  assert.doesNotMatch(actions, /backup|lease\.downloaded/);
});

test("Client seller history reads a page on demand and shares the expandable table", () => {
  const source = readFileSync(new URL("./seller-workspace.tsx", import.meta.url), "utf8");
  assert.match(source, /if \(installationId \|\| !historyOpen\) return/);
  assert.match(source, /getClientSellerHistory\(historyPage, search, controller\.signal\)/);
  assert.match(source, /<ExpandableRecordTable[\s\S]*?rows=\{history\.page\.items\}/);
  assert.match(source, /<MarketPagination page=\{history\.page\.page\}/);
});

test("continent and country counts follow the listings on screen, rented ones included unless rentable-only is on", () => {
  const shop = readFileSync(new URL("./online-shop.tsx", import.meta.url), "utf8");
  const catalog = readFileSync(new URL("./shop-catalog.tsx", import.meta.url), "utf8");
  // The cards come from the pool the toggle filters, so `total` is what the list shows.
  assert.match(catalog, /const pool = listed\.filter\(\(item\) => !rentableOnly \|\| onlineListingDirectlyRentable\(item\)\)/);
  assert.match(catalog, /sortShopCountries\(aggregateOnlineShopCountries\(pool\)/);
  assert.match(shop, /list\.reduce\(\(sum, card\) => sum \+ card\.total, 0\)/);
  assert.match(shop, /<span className=\{shopChipCount\(selected\)\}>\{card\.total\}<\/span>/);
  assert.doesNotMatch(shop, /\{card\.idle\}<\/span>|sum \+ card\.idle/);
});

test("Client remembers the market tab and gives explicit catalog links precedence", () => {
  const market = readFileSync(new URL("./online-market.tsx", import.meta.url), "utf8");
  assert.match(market, /useMarketTabPreference\("client"\)/);
  assert.match(market, /explicitDestination\s*\? clientMarketWorkspaceFromQuery/);
  assert.match(market, /"provider", "focus"/);
  assert.match(market, /if \(view === "audit"\) return/);
});

test("the listing picker shows each Client in two lines: flag, name and state; then IP and facts", () => {
  const dialog = readFileSync(new URL("./client-listing-add-dialog.tsx", import.meta.url), "utf8");
  const shop = readFileSync(new URL("./online-shop.tsx", import.meta.url), "utf8");
  assert.match(dialog, /content: <ClientPickRow client=\{c\} \{\.\.\.probedFacts\.get\(c\.installation\.id\)\} \/>/);
  // The specs and uptime live in the row now, not under the picker.
  assert.doesNotMatch(dialog, /<ClientSpecs|<ClientReliability/);
  const row = shop.slice(shop.indexOf("export function ClientPickRow"));
  // Flag, then the subdomain, then the state dot.
  assert.match(row, /<CountryFlag[\s\S]*?\{name\}<\/span>\s*<span\s+role="img"\s+aria-label=\{stateLabel\}/);
  assert.match(row, /const ip = client\.installation\.publicIp;/);
});
