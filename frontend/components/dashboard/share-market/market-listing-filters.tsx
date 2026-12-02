"use client";

import type { ReactNode } from "react";
import { CircleDot, Search, X } from "lucide-react";
import { CompactSelect } from "@/components/common/compact-select";
import { useLocaleText } from "@/components/i18n/locale-provider";
import type { ShareMarketListing, ShareProviderCategory } from "@/lib/types";
import { cn } from "@/lib/utils";
import { providerCategoryIdentity, providerCategoryLabel } from "@/lib/provider-presentation";
import { ShareProviderLogo } from "@/components/dashboard/share-provider-logo";
import {
  MARKET_CATALOG_SORTS,
  listingFamilyTabs,
  type MarketCatalogSort,
} from "@/components/dashboard/share-market/buyer-catalog-utils";
import { CatalogOwnerMultiSelect } from "@/components/dashboard/share-market/catalog-owner-multi-select";

export function MarketListingFilters({
  listings,
  family,
  query,
  owners = [],
  ownerOptions = [],
  onFamilyChange,
  onQueryChange,
  onOwnersChange,
  leading,
  trailing,
  mine = false,
  mineCount = 0,
  mineEnabled = false,
  onMineChange,
  idleOnly = false,
  onIdleOnlyChange,
  sort,
  onSortChange,
}: {
  listings: ShareMarketListing[];
  family: ShareProviderCategory | "all";
  query: string;
  owners?: string[];
  ownerOptions?: Array<{ value: string; label: string; rented?: boolean }>;
  onFamilyChange: (family: ShareProviderCategory | "all") => void;
  onQueryChange: (query: string) => void;
  onOwnersChange?: (owners: string[]) => void;
  leading?: ReactNode;
  trailing?: ReactNode;
  mine?: boolean;
  mineCount?: number;
  mineEnabled?: boolean;
  onMineChange?: (mine: boolean) => void;
  idleOnly?: boolean;
  onIdleOnlyChange?: (idleOnly: boolean) => void;
  sort?: MarketCatalogSort;
  onSortChange?: (sort: MarketCatalogSort) => void;
}) {
  const { t, locale } = useLocaleText();
  const familyTabs = listingFamilyTabs(listings, idleOnly);
  const showMine = !!onMineChange;
  const showIdleOnly = !!onIdleOnlyChange;
  const showSort = !!onSortChange && !!sort;
  const showOwner = !!onOwnersChange;
  if (!familyTabs.length && !query && !owners.length && !leading && !trailing && !showMine && !showIdleOnly && !showSort && !showOwner) return null;
  return (
    // Wraps instead of scrolling sideways: the provider tabs, the availability toggle and
    // the sort are three different decisions, and on a narrow screen each deserves a line
    // of its own rather than being pushed off the edge of a single overflowing strip.
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {leading}
      <div className="flex min-w-0 flex-1 basis-full items-center gap-1 overflow-x-auto sm:basis-auto" role="tablist" aria-label={t("shareMarket.catalog.familyFilter")}>
        {showMine ? (
          // "Mine" and "All" lead the provider tabs and the three are one choice:
          // picking a provider leaves "Mine", picking "Mine" clears the provider.
          <>
            <button
              type="button"
              role="tab"
              aria-selected={mine}
              title={mine || mineEnabled ? t("shareMarket.catalog.mineHint") : t("shareMarket.catalog.mineDisabledHint")}
              disabled={!mine && !mineEnabled}
              className={cn(
                "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
                mine
                  ? "bg-sky-100 font-semibold text-sky-800"
                  : "bg-slate-100 font-medium text-slate-600 hover:bg-slate-200 hover:text-slate-900",
                !mine && !mineEnabled ? "cursor-not-allowed opacity-50 hover:bg-slate-100 hover:text-slate-600" : null,
              )}
              onClick={() => {
                if (mine || !mineEnabled) return;
                onMineChange(true);
                onFamilyChange("all");
              }}
            >
              <span>{t("shareMarket.catalog.mine")}</span>
              {mineCount ? <span className={cn("tabular-nums", mine ? "text-sky-600" : "text-slate-400")}>{mineCount}</span> : null}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={!mine && family === "all"}
              className={cn(
                "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
                !mine && family === "all"
                  ? "bg-sky-100 font-semibold text-sky-800"
                  : "bg-slate-100 font-medium text-slate-600 hover:bg-slate-200 hover:text-slate-900",
              )}
              onClick={() => {
                onMineChange(false);
                onFamilyChange("all");
              }}
            >
              {t("shareMarket.catalog.all")}
            </button>
          </>
        ) : null}
        {familyTabs.map((item) => {
          const selectedFamily = !mine && family === item.value;
          const label = t(idleOnly ? "shareMarket.catalog.familyRentableHint" : "shareMarket.catalog.familyCountHint", { family: providerCategoryLabel(item.value, locale), count: item.count });
          return (
            <button
              key={item.value}
              type="button"
              role="tab"
              aria-selected={selectedFamily}
              aria-label={label}
              title={label}
              className={cn(
                "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
                selectedFamily
                  ? "bg-sky-100 font-semibold text-sky-800"
                  : "bg-slate-100 font-medium text-slate-600 hover:bg-slate-200 hover:text-slate-900",
              )}
              onClick={() => {
                if (mine) onMineChange?.(false);
                onFamilyChange(selectedFamily ? "all" : item.value);
              }}
            >
              <ShareProviderLogo provider={{ providerIdentity: providerCategoryIdentity(item.value, locale) }} size={16} />
              <span className={cn("tabular-nums", selectedFamily ? "text-sky-600" : "text-slate-400")}>{item.count}</span>
            </button>
          );
        })}
      </div>
      {showIdleOnly ? (
        <button
          type="button"
          aria-pressed={idleOnly}
          title={t("shareMarket.catalog.availabilityFilter")}
          className={cn(
            "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
            idleOnly
              ? "bg-sky-100 font-semibold text-sky-800"
              : "bg-slate-100 font-medium text-slate-600 hover:bg-slate-200 hover:text-slate-900",
          )}
          onClick={() => onIdleOnlyChange(!idleOnly)}
        >
          <CircleDot className={cn("h-3.5 w-3.5", idleOnly ? "text-sky-600" : "text-slate-400")} />
          <span className="whitespace-nowrap">{t("shareMarket.catalog.onlyRentable")}</span>
        </button>
      ) : null}
      {showSort ? (
        <CompactSelect
          value={sort}
          onChange={(value) => onSortChange(value as MarketCatalogSort)}
          ariaLabel={t("shareMarket.catalog.sort")}
          className="shrink-0"
          triggerClassName="min-w-[9.5rem] pr-2"
          options={MARKET_CATALOG_SORTS.map((value) => ({
            value,
            label: t(`shareMarket.catalog.sort.${value}`),
          }))}
        />
      ) : null}
      {showOwner ? (
        <CatalogOwnerMultiSelect
          className="w-56 shrink-0 grow sm:grow-0"
          values={owners}
          options={ownerOptions}
          onChange={onOwnersChange}
          allLabel={t("shareMarket.catalog.ownerAll")}
          searchLabel={t("shareMarket.catalog.ownerSearch")}
          emptyLabel={t("shareMarket.catalog.ownerEmpty")}
          moreLabel={(count) => t("shareMarket.catalog.ownerMore", { count })}
          rentedLabel={t("shareMarket.catalog.ownerRented")}
          clearLabel={t("common.reset")}
          ariaLabel={t("shareMarket.catalog.ownerFilter")}
        />
      ) : null}
      <label className="flex h-9 w-44 shrink-0 grow items-center gap-1.5 sm:grow-0 rounded-md border border-slate-200 bg-white px-2.5 text-sm shadow-sm hover:border-slate-300 focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary">
        <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
        <input
          aria-label={t("shareMarket.catalog.searchCompact")}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          className="min-w-0 flex-1 bg-transparent text-xs outline-none"
          placeholder={t("shareMarket.catalog.searchCompact")}
        />
        {query ? (
          <button
            type="button"
            aria-label={t("common.reset")}
            className="rounded active:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            onClick={() => onQueryChange("")}
          >
            <X className="h-3.5 w-3.5 text-slate-400" />
          </button>
        ) : null}
      </label>
      {trailing ? <div className="shrink-0">{trailing}</div> : null}
    </div>
  );
}
