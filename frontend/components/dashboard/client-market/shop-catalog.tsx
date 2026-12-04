"use client";

import * as React from "react";
import Link from "next/link";
import { Button, Drawer } from "@heroui/react";
import { UserRound } from "lucide-react";
import { InfoHint } from "@/components/common/info-hint";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { ClientOnlineHeatmap } from "@/components/dashboard/client-online-heatmap";
import { drawerDialogClassName } from "@/components/dashboard/share-dashboard-utils";
import { MarketPagination } from "@/components/dashboard/share-market/market-pagination";
import { ClientTerminationHostAction } from "@/components/market/client-termination-host-action";
import { ViolationBadge } from "@/components/dashboard/violation-badge";
import type { ClientTerminationHostSummary } from "@/lib/client-termination";
import { providerRankingHref } from "@/lib/dashboard-nav";
import { clientDisplayName, type OnlineListing } from "@/lib/online-client-market";
import { usePersistentState } from "@/lib/use-persistent-state";
import {
  aggregateOnlineShopCountries,
  matchesShopQuery,
  onlineListingDirectlyRentable,
  SHOP_BROWSE_KEY,
  SHOP_CONTINENTS,
  SHOP_PAGE_SIZE,
  SHOP_SORTS,
  SHOP_UNKNOWN_COUNTRY,
  shopContinentForCountry,
  shopCountryKey,
  type ShopContinent,
  sortShopCountries,
  sortShopListings,
  type ShopSort,
} from "./host-utils";
import {
  ClientEgressLine,
  ClientHardware,
  ClientOfferAction,
  ClientOfferCard,
  ClientReliability,
  ClientShopFilters,
  ONLINE_CLIENT_CARD_GRID_CLASS,
  useListingPrice,
} from "./online-shop";

function parseCountry(value: string | null | undefined) {
  const code = value?.trim().toUpperCase() ?? "";
  return code.toLowerCase() === SHOP_UNKNOWN_COUNTRY ? SHOP_UNKNOWN_COUNTRY : /^[A-Z]{2}$/.test(code) ? code : "";
}

function parseContinent(value: string | null | undefined): ShopContinent | undefined {
  return SHOP_CONTINENTS.find((continent) => continent === value);
}

export function ShopCatalog({
  listings,
  loaded,
  authenticated,
  busy,
  onRent,
  terminations,
  onTerminationOpen,
  providerNotice,
  focusId,
  searchParams,
  updateSearch,
}: {
  listings: OnlineListing[];
  loaded: boolean;
  authenticated: boolean;
  busy: boolean;
  onRent: (listing: OnlineListing) => void;
  terminations: ReadonlyMap<string, ClientTerminationHostSummary>;
  onTerminationOpen: (id: string) => void;
  providerNotice?: React.ReactNode;
  focusId: string | null;
  searchParams: URLSearchParams;
  updateSearch: (update: (params: URLSearchParams) => void) => void;
}) {
  const { locale, t } = useLocaleText();
  const names = React.useMemo(() => new Intl.DisplayNames([locale], { type: "region" }), [locale]);
  const countryName = React.useCallback(
    (code: string) => (/^[A-Z]{2}$/.test(code) ? names.of(code) || code : t("clientMarket.shop.unknownRegion")),
    [names, t],
  );
  const [browse, setBrowse] = usePersistentState<{ country: string; continent?: string; rentableOnly: boolean; sort?: ShopSort }>(SHOP_BROWSE_KEY, {
    country: "",
    continent: "all",
    rentableOnly: true,
  });
  const explicitBrowse = Boolean(searchParams.get("provider") || focusId || searchParams.has("country") || searchParams.has("continent"));
  const country = parseCountry(searchParams.get("country")) || (explicitBrowse ? "" : parseCountry(browse.country));
  const continentOf = (code: string) => shopContinentForCountry(code === SHOP_UNKNOWN_COUNTRY ? "" : code);
  const continent = country ? continentOf(country)
    : parseContinent(searchParams.get("continent")) || (explicitBrowse ? "all" : parseContinent(browse.continent)) || "all";
  const query = searchParams.get("q") ?? "";
  const sort = SHOP_SORTS.find((value) => value === browse.sort) ?? "stability";
  const [page, setPage] = React.useState(1);
  const [selectedId, setSelectedId] = React.useState<string | null>(focusId);
  const explicitRentable = searchParams.get("rentable");
  const rentableOnly = explicitRentable === "1" || (explicitRentable !== "0" && !searchParams.has("provider") && browse.rentableOnly !== false);
  const listed = listings.filter((item) => item.state === "listed" && matchesShopQuery(item, query, countryName));
  const pool = listed.filter((item) => !rentableOnly || onlineListingDirectlyRentable(item));
  const inRegion = (item: OnlineListing) =>
    (continent === "all" || continentOf(shopCountryKey(item.country)) === continent) && (!country || shopCountryKey(item.country) === country);
  const cards = sortShopCountries(aggregateOnlineShopCountries(pool), (code) =>
    /^[A-Z]{2}$/.test(code) ? countryName(code) : "￿",
  );
  const visible = sortShopListings(pool.filter(inRegion), sort);
  const canShowMore = rentableOnly && listed.some((item) => inRegion(item) && !onlineListingDirectlyRentable(item));
  const pages = Math.max(1, Math.ceil(visible.length / SHOP_PAGE_SIZE));
  const current = Math.min(page, pages);
  const shown = visible.slice((current - 1) * SHOP_PAGE_SIZE, current * SHOP_PAGE_SIZE);
  const selected = selectedId ? listings.find((item) => item.installationId === selectedId && item.state === "listed") ?? null : null;
  React.useEffect(() => setPage(1), [continent, country, query, rentableOnly, sort]);
  React.useEffect(() => setSelectedId(focusId), [focusId]);

  const selectCountry = (code: string) => {
    const next = parseCountry(code);
    setBrowse((value) => ({ ...value, country: next, continent: next ? continentOf(next) : continent }));
    updateSearch((params) => {
      if (next) {
        params.set("country", next);
        params.delete("continent");
      } else {
        params.delete("country");
        params.set("continent", continent);
      }
    });
  };
  const selectContinent = (next: ShopContinent) => {
    setBrowse((value) => ({ ...value, country: "", continent: next }));
    updateSearch((params) => {
      params.delete("country");
      params.set("continent", next);
    });
  };
  const changeQuery = (next: string) => {
    updateSearch((params) => {
      if (next) params.set("q", next);
      else params.delete("q");
    });
  };
  const changeRentable = (enabled: boolean) => {
    setBrowse((value) => ({ ...value, rentableOnly: enabled }));
    updateSearch((params) => params.set("rentable", enabled ? "1" : "0"));
  };
  const closeDetails = () => {
    setSelectedId(null);
    if (focusId) updateSearch((params) => params.delete("focus"));
  };
  if (!loaded) return <p role="status" className="py-10 text-center text-sm text-muted-foreground">{t("common.loading")}</p>;
  return (
    <div className="grid min-w-0 gap-4">
      {providerNotice}
      <ClientShopFilters
        cards={cards}
        continent={continent}
        onContinent={selectContinent}
        country={country}
        onCountry={selectCountry}
        query={query}
        onQuery={changeQuery}
        rentable={{
          pressed: rentableOnly,
          label: t("clientMarket.shop.onlyRentable"),
          onClick: () => changeRentable(!rentableOnly),
        }}
        sort={sort}
        onSort={(next) => setBrowse((value) => ({ ...value, sort: next }))}
      />
      {focusId && !selected ? <p role="status" className="text-sm text-muted-foreground">{t("clientMarket.shop.focusUnavailable")}</p> : null}
      {shown.length === 0 ? (
        <div className="grid justify-items-center gap-2 rounded-xl border border-dashed border-border px-4 py-12 text-center text-sm text-muted-foreground">
          <p>
            {t(
              canShowMore ? "clientMarket.shop.rentableEmpty"
                : query.trim() || country || continent !== "all"
                ? "clientMarket.shop.noHosts"
                : "clientMarket.shop.noRegions",
            )}
          </p>
          {canShowMore ? (
            <Button size="sm" variant="outline" className="h-9" onPress={() => changeRentable(false)}>
              {t("clientMarket.shop.showAll")}
            </Button>
          ) : query || country || continent !== "all" ? (
            <Button size="sm" variant="outline" className="h-9" onPress={() => {
              setBrowse((value) => ({ ...value, country: "", continent: "all" }));
              updateSearch((params) => {
                params.set("continent", "all");
                params.delete("country");
                params.delete("q");
              });
            }}>{t("common.reset")}</Button>
          ) : null}
        </div>
      ) : (
        <section
          className="grid gap-3"
          aria-label={country ? t("clientMarket.shop.hostListLabel", { name: countryName(country) }) : t("clientMarket.shop.cardGrid")}
        >
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            {t("clientMarket.shop.resultCount", { count: visible.length })}
          </p>
          <div className={ONLINE_CLIENT_CARD_GRID_CLASS}>
            {shown.map((listing) => (
              <ClientOfferCard
                key={listing.installationId}
                listing={listing}
                authenticated={authenticated}
                busy={busy}
                onRent={() => onRent(listing)}
                onOpen={() => setSelectedId(listing.installationId)}
                extra={<ClientTerminationHostAction summary={terminations.get(listing.installationId)} onOpen={onTerminationOpen} />}
              />
            ))}
          </div>
          <MarketPagination page={current} pageCount={pages} onPageChange={setPage} />
        </section>
      )}
      <ClientDetailDrawer
        listing={selected}
        authenticated={authenticated}
        busy={busy}
        onClose={closeDetails}
        onRent={(listing) => {
          closeDetails();
          onRent(listing);
        }}
      />
    </div>
  );
}

function ClientDetailDrawer({
  listing,
  authenticated,
  busy,
  onClose,
  onRent,
}: {
  listing: OnlineListing | null;
  authenticated: boolean;
  busy: boolean;
  onClose: () => void;
  onRent: (listing: OnlineListing) => void;
}) {
  const { t } = useLocaleText();
  const priceOf = useListingPrice();
  const terms = listing ? priceOf(listing) : null;
  const section = "grid gap-2";
  // Same as the Share seat drawer headings (buyer-catalog.tsx).
  const label = "text-xs font-semibold uppercase text-slate-500";
  return (
    <Drawer.Backdrop isOpen={!!listing} onOpenChange={(open) => !open && onClose()}>
      <Drawer.Content placement="right">
        <Drawer.Dialog className={drawerDialogClassName}>
          <Drawer.CloseTrigger />
          <Drawer.Header>
            <div className="min-w-0 pr-10">
              <Drawer.Heading className="truncate text-base">{listing ? clientDisplayName(listing) : ""}</Drawer.Heading>
            </div>
          </Drawer.Header>
          <Drawer.Body className="min-h-0 overflow-y-auto">
            {listing ? (
              <div className="grid gap-6">
                <section className={section}>
                  <div className="flex min-w-0 items-center gap-1">
                    <h3 className={label}>{t("clientMarket.detail.egress")}</h3>
                    <InfoHint className="normal-case">{t("clientMarket.detail.egressHint")}</InfoHint>
                  </div>
                  <ClientEgressLine listing={listing} emphasize />
                </section>
                <section className={section}>
                  <h3 className={label}>{t("clientMarket.detail.reliability")}</h3>
                  <ClientReliability listing={listing} inline />
                  <ClientOnlineHeatmap installationId={listing.installationId} />
                </section>
                <section className={section}>
                  <h3 className={label}>{t("clientMarket.shop.summarySpecs")}</h3>
                  <ClientHardware listing={listing} />
                </section>
                {listing.sellerEmail ? (
                  <section className={section}>
                    <h3 className={label}>{t("clientMarket.detail.seller")}</h3>
                    <p className="flex min-w-0 items-center gap-2 text-sm">
                      <UserRound className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="min-w-0 break-all font-medium">{listing.sellerEmail}</span>
                      <ViolationBadge count={listing.violations30d} />
                    </p>
                    {listing.providerId ? (
                      <Link className="w-fit text-sm text-accent hover:underline" href={providerRankingHref(listing.providerId)}>
                        {t("clientMarket.detail.sellerRank")}
                      </Link>
                    ) : null}
                  </section>
                ) : null}
              </div>
            ) : null}
          </Drawer.Body>
          {listing && terms ? (
            <div className="flex shrink-0 flex-wrap items-end justify-between gap-3 border-t border-border bg-card pt-4">
              <div className="min-w-0">
                <strong className="text-lg tabular-nums">{terms.price}</strong>
                {terms.monthly ? <span className="text-xs text-muted-foreground">{t("online.perMonth")}</span> : null}
                {terms.term ? <p className="text-xs text-muted-foreground">{terms.term}</p> : null}
              </div>
              <ClientOfferAction listing={listing} authenticated={authenticated} busy={busy} onRent={() => onRent(listing)} />
            </div>
          ) : null}
        </Drawer.Dialog>
      </Drawer.Content>
    </Drawer.Backdrop>
  );
}
