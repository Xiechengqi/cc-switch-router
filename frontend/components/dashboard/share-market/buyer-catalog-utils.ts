import type {
  ShareMarketListing,
  ShareProviderCategory,
  ShareMarketSeat,
} from "@/lib/types";
import {
  listingBestValueRatio,
  listingLowestDailyRate,
} from "@/components/dashboard/share-market/market-utils";
import { PROVIDER_CATEGORY_ORDER, providerCategory } from "@/lib/provider-presentation";

type SelectableSeat = Pick<ShareMarketSeat, "id" | "status" | "readOnly">;

function isIdle(seat: SelectableSeat) {
  return seat.status === "available" && !seat.readOnly;
}

export function shareSeatBuyerAction(listing: ShareMarketListing, seat: ShareMarketSeat, authenticated: boolean) {
  if (listing.isOwner || listing.viewerSubscriptionId || !isIdle(seat)) return "unavailable";
  if (!authenticated) {
    const available = seat.publiclyAvailable ?? (
      listing.status === "active" && listing.shareStatus === "active" && listing.shareOnline && listing.serviceState !== "unavailable"
    );
    return available ? "login" : "unavailable";
  }
  if (seat.canRent) return "rent";
  if (seat.rentPrerequisitesMet && !seat.eligibility.allowed) return "approval";
  return "unavailable";
}

export type ShareSeatBuyerAction = ReturnType<typeof shareSeatBuyerAction>;

export function isImmediatelyRentable(action: ShareSeatBuyerAction) {
  return action === "rent" || action === "login";
}

export const MARKET_SHARE_CARD_SEAT_PREVIEW_LIMIT = 2;

export function marketShareCardSeatPreview<T extends SelectableSeat>(
  seats: T[],
  preferredIds: string[] = [],
) {
  const preferred = preferredIds
    .map((id) => seats.find((seat) => seat.id === id))
    .filter((seat): seat is T => !!seat);
  const idle = seats.filter(isIdle);
  const seen = new Set<string>();
  const preview: T[] = [];
  for (const seat of [...preferred, ...idle, ...seats]) {
    if (seen.has(seat.id)) continue;
    seen.add(seat.id);
    preview.push(seat);
    if (preview.length === MARKET_SHARE_CARD_SEAT_PREVIEW_LIMIT) break;
  }
  return {
    preview,
    hiddenCount: Math.max(0, seats.length - preview.length),
    idleHiddenCount: Math.max(0, idle.length - preview.filter(isIdle).length),
    idleCount: idle.length,
  };
}

export function listingMatchesFamily(
  listing: Pick<ShareMarketListing, "providerIdentity">,
  family: ShareProviderCategory | "all",
) {
  return family === "all"
    || providerCategory(listing.providerIdentity) === family;
}

export function listingMatchesQuery(
  listing: Pick<
    ShareMarketListing,
    "shareName" | "subdomain" | "ownerEmail" | "supportedApps" | "appCapabilities"
  >,
  query: string,
) {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  return [
    listing.shareName,
    listing.subdomain,
    listing.ownerEmail,
    ...listing.supportedApps,
    ...listing.appCapabilities.flatMap((item) => [
      item.providerName,
      item.providerType,
      item.subscriptionLevel,
      item.upstreamModel,
      ...(item.models ?? []),
    ]),
  ].filter(Boolean).join(" ").toLocaleLowerCase().includes(needle);
}

export function listingMatchesOwner(
  listing: Pick<ShareMarketListing, "ownerEmail">,
  owners: string | string[],
) {
  const selected = (Array.isArray(owners) ? owners : [owners])
    .map((owner) => owner.trim().toLocaleLowerCase())
    .filter(Boolean);
  if (!selected.length) return true;
  const email = listing.ownerEmail.trim().toLocaleLowerCase();
  return selected.includes(email);
}

export function catalogOwnerOptions(
  listings: Array<Pick<ShareMarketListing, "ownerEmail" | "viewerSubscriptionId">>,
) {
  const byEmail = new Map<string, { value: string; label: string; rented: boolean }>();
  for (const listing of listings) {
    const label = listing.ownerEmail.trim();
    if (!label) continue;
    const value = label.toLocaleLowerCase();
    const current = byEmail.get(value);
    const rentedHere = !!listing.viewerSubscriptionId;
    if (!current) {
      byEmail.set(value, { value, label, rented: rentedHere });
      continue;
    }
    if (rentedHere) current.rented = true;
  }
  return [...byEmail.values()].sort((left, right) =>
    Number(right.rented) - Number(left.rented)
    || left.label.localeCompare(right.label, undefined, { sensitivity: "base" }),
  );
}

export function listingFamilyTabs(listings: ShareMarketListing[], matchingListings = listings) {
  return PROVIDER_CATEGORY_ORDER.map((value) => ({
    value,
    count: matchingListings.filter((listing) => listingMatchesFamily(listing, value)).length,
  })).filter((item) => listings.some((listing) => listingMatchesFamily(listing, item.value)));
}

export function filterMarketListings(
  listings: ShareMarketListing[],
  family: ShareProviderCategory | "all",
  query: string,
  owner: string | string[] = [],
) {
  return listings.filter((listing) =>
    listingMatchesFamily(listing, family)
    && listingMatchesQuery(listing, query)
    && listingMatchesOwner(listing, owner)
  );
}

export const MARKET_CATALOG_PAGE_SIZE = 12;

export function listingCreatedAtMs(listing: Pick<ShareMarketListing, "createdAt">) {
  const timestamp = Date.parse(listing.createdAt);
  return Number.isFinite(timestamp) ? timestamp : 0;
}

export const MARKET_CATALOG_SORTS = ["recommended", "idle", "price", "discount", "uptime"] as const;

export type MarketCatalogSort = (typeof MARKET_CATALOG_SORTS)[number];

function listingSortValue(listing: ShareMarketListing, seats: ShareMarketSeat[], sort: MarketCatalogSort, rankEnabled: boolean) {
  switch (sort) {
    case "recommended":
      return rankEnabled && listing.rankState === "ranked" ? listing.rankPosition ?? Number.POSITIVE_INFINITY : Number.POSITIVE_INFINITY;
    case "idle":
      return -seats.length;
    case "price":
      return listingLowestDailyRate({ seats });
    case "discount":
      return listingBestValueRatio({ seats });
    case "uptime":
      return listing.reliability.sufficientCoverage && listing.reliability.onlineRate24h != null
        ? -listing.reliability.onlineRate24h
        : Number.POSITIVE_INFINITY;
  }
}

export function sortCatalogListings(
  listings: ShareMarketListing[],
  rentableSeats: (listing: ShareMarketListing) => ShareMarketSeat[],
  sort: MarketCatalogSort,
  recommendationMode?: string,
) {
  return listings.map((listing) => ({ listing, value: listingSortValue(listing, rentableSeats(listing), sort, recommendationMode === "on") }))
    .sort((left, right) => left.value - right.value
      || listingCreatedAtMs(right.listing) - listingCreatedAtMs(left.listing)
      || right.listing.id.localeCompare(left.listing.id))
    .map(({ listing }) => listing);
}

export function pageCountForSize(total: number, pageSize: number) {
  return Math.max(1, Math.ceil(Math.max(0, total) / pageSize) || 1);
}

export function paginateListings<T>(
  listings: T[],
  page: number,
  pageSize = MARKET_CATALOG_PAGE_SIZE,
  total = listings.length,
) {
  const resolvedTotal = Math.max(listings.length, total);
  const pageCount = pageCountForSize(resolvedTotal, pageSize);
  const currentPage = Math.min(Math.max(1, page), pageCount);
  const start = (currentPage - 1) * pageSize;
  return {
    items: listings.slice(start, start + pageSize),
    page: currentPage,
    pageCount,
    pageSize,
    total: resolvedTotal,
  };
}

export function pageForShareId(
  listings: Array<Pick<ShareMarketListing, "shareId">>,
  shareId: string,
  pageSize = MARKET_CATALOG_PAGE_SIZE,
) {
  const index = listings.findIndex((listing) => listing.shareId === shareId);
  if (index < 0) return 1;
  return Math.floor(index / pageSize) + 1;
}
