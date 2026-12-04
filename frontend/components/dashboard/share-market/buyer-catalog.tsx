"use client";

import * as React from "react";
import Link from "next/link";
import { Alert, Button, Drawer } from "@heroui/react";
import { MessageCircle } from "lucide-react";
import { useAuth } from "@/components/auth/auth-provider";
import { useClientChat } from "@/components/chat/client-chat";
import { ProviderContactsList } from "@/components/common/provider-contacts";
import { MarketAccessDialog } from "@/components/common/seller-approval-dialog";
import { ShareProviderStatusPanel } from "@/components/dashboard/share-provider-status-panel";
import { ViolationBadge } from "@/components/dashboard/violation-badge";
import { MARKET_SHARE_CARD_GRID_CLASS, MarketShareCardMetric, listingCardId, listingUptimeValue } from "./market-share-card";
import { MarketProviderLogos } from "./market-share-identity";
import { ShareModelHealthHeatmap } from "@/components/dashboard/share-model-health-heatmap";
import { ListingPricingCard } from "./listing-pricing-card";
import { drawerDialogClassName } from "@/components/dashboard/share-dashboard-utils";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { getShareMarketRentedListings } from "@/lib/api";
import { shareMarketTenantHref } from "@/lib/dashboard-nav";
import type { MessageKey } from "@/lib/i18n";
import type { MarketEligibility, ShareMarketCatalog, ShareMarketListing, ShareProviderCategory, ShareMarketSeat } from "@/lib/types";
import { cn } from "@/lib/utils";
import { formatSeatPrice, formatSeatQuota, isSeatIdle, listingPriceSummary, marketProviderStatusView } from "./market-utils";
import {
  catalogOwnerOptions,
  filterMarketListings,
  isImmediatelyRentable,
  listingMatchesFamily,
  MARKET_CATALOG_PAGE_SIZE,
  pageForShareId,
  paginateListings,
  shareSeatBuyerAction,
  sortCatalogListings,
  type MarketCatalogSort,
  type ShareSeatBuyerAction,
} from "./buyer-catalog-utils";
import { SeatDiscountNote } from "./seat-value-quota";
import { MarketListingFilters } from "./market-listing-filters";
import { MarketPagination } from "./market-pagination";
import { useShareSeatCheckout, type ShareCheckoutSeat } from "./share-seat-checkout";

type SeatOffer = { seat: ShareMarketSeat; action: ShareSeatBuyerAction };
type SelectedListing = { listingId: string; seatId?: string };
type Translate = ReturnType<typeof useLocaleText>["t"];

const rentReasonKeys = {
  owner: "shareMarket.blockReason.owner",
  already_renting: "shareMarket.blockReason.already_renting",
  direct_access: "shareMarket.blockReason.direct_access",
  login_required: "shareMarket.blockReason.login_required",
  share_unavailable: "shareMarket.blockReason.share_unavailable",
  share_offline: "shareMarket.blockReason.share_offline",
  runtime_syncing: "shareMarket.blockReason.runtime_syncing",
  share_expired: "shareMarket.blockReason.share_expired",
  share_upgrade_required: "shareMarket.blockReason.share_upgrade_required",
  share_tokens_exhausted: "shareMarket.blockReason.share_tokens_exhausted",
  model_unavailable: "shareMarket.blockReason.model_unavailable",
  app_unavailable: "shareMarket.blockReason.app_unavailable",
  provider_unavailable: "shareMarket.blockReason.provider_unavailable",
  service_unavailable: "shareMarket.blockReason.service_unavailable",
  seat_unavailable: "shareMarket.blockReason.seat_unavailable",
  approval_required: "shareMarket.blockReason.approval_required",
  access_required: "shareMarket.blockReason.access_required",
  unavailable: "shareMarket.blockReason.unavailable",
} satisfies Record<string, MessageKey>;

function rentBlockReason(reason: string | undefined, t: Translate) {
  return t(reason && Object.hasOwn(rentReasonKeys, reason) ? rentReasonKeys[reason as keyof typeof rentReasonKeys] : rentReasonKeys.unavailable);
}

function seatActionLabel(offer: SeatOffer, t: Translate) {
  if (offer.action === "rent") return t("shareMarket.rent");
  if (offer.action === "approval") return t(offer.seat.eligibility.request ? "marketApproval.requested" : "marketApproval.apply");
  if (offer.action === "login") return t("nav.login");
  return t("shareMarket.unavailable");
}

function seatQuota(seat: ShareMarketSeat, locale: string, t: Translate) {
  return formatSeatQuota(seat, locale, t("common.unlimited"), (period) => t(`shareMarket.period.${period}`), (amount) => t("shareMarket.quota.usdAmount", { amount }));
}

function seatsToChoose(offers: SeatOffer[]) {
  const direct = offers.filter(({ action }) => isImmediatelyRentable(action));
  return direct.length ? direct : offers.filter(({ action }) => action === "approval");
}

function ListingCard({ listing, offers, focused, busy, onOpen, onAction, onManage }: {
  listing: ShareMarketListing;
  offers: SeatOffer[];
  focused: boolean;
  busy: boolean;
  onOpen: () => void;
  onAction: (offer: SeatOffer) => void;
  onManage?: () => void;
}) {
  const { locale, t } = useLocaleText();
  const choices = seatsToChoose(offers);
  const rentCount = offers.filter(({ action }) => isImmediatelyRentable(action)).length;
  const prices = choices.length ? choices.map(({ seat }) => seat) : listing.seats;
  const price = listingPriceSummary({ seats: prices }, locale, t("shareMarket.free"), t("market.day"), t("market.month"));
  const priceLabel = price.isFrom ? t("shareMarket.catalog.fromPrice", { price: price.price }) : price.price;
  const quotas = [...new Set(prices.map((seat) => seatQuota(seat, locale, t)))];
  const models = [...new Set(listing.appCapabilities.filter((app) => app.available !== false).flatMap((app) =>
    app.modelMode === "passthrough"
      ? [t("shareMarket.modelPassthrough")]
      : [...(app.models ?? []), app.upstreamModel].filter((model): model is string => !!model),
  ))].join(" · ");
  const status = rentCount
    ? t("shareMarket.catalog.rentableSeats", { count: rentCount })
    : choices.length ? t("shareMarket.catalog.approvalRequired")
      : listing.viewerSubscriptionId ? t("shareMarket.catalog.rented")
        : listing.isOwner ? t("shareMarket.workspace.selling")
          : rentBlockReason(offers.find(({ seat }) => isSeatIdle(seat))?.seat.rentBlockReason
            ?? offers[0]?.seat.rentBlockReason, t);
  const reliability = listing.reliability;
  const uptime = reliability.onlineRate24h != null && reliability.sufficientCoverage
    ? listingUptimeValue(listing)
    : t(reliability.onlineRate24h == null ? "shareMarket.catalog.noObservations" : "shareMarket.catalog.thinSamples");

  return (
    <article id={listingCardId("catalog", listing.shareId)} className={cn("grid min-w-0 scroll-mt-20 grid-rows-[auto_auto_1fr_auto] gap-2.5 rounded-xl border bg-white p-3 shadow-sm", focused ? "border-ring" : "border-border")}>
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <MarketProviderLogos source={listing} />
          <button type="button" aria-haspopup="dialog" title={listing.shareName} onClick={onOpen}
            className="min-w-0 truncate rounded text-left text-sm font-semibold hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            {listing.shareName}
          </button>
        </div>
        <strong className="shrink-0 whitespace-nowrap text-sm font-semibold tabular-nums">{priceLabel}</strong>
      </div>
      <p className="truncate text-xs text-slate-600" title={models}>{models || listing.providerIdentity?.displayName || t("shareMarket.catalog.modelUnknown")}</p>
      <dl className="grid grid-cols-2 gap-x-2 gap-y-1 rounded-lg bg-slate-50 px-2.5 py-2 leading-4">
        <MarketShareCardMetric label={t("shareMarket.catalog.uptime24h")} value={uptime} />
        <MarketShareCardMetric label={t("shareMarket.catalog.quotaCycle")} value={quotas.length === 1 ? quotas[0] : t("shareMarket.catalog.seatSpecificQuota")} />
      </dl>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t border-border pt-2">
        <span className={cn("text-xs font-medium", rentCount ? "text-emerald-700" : choices.length ? "text-amber-800" : "text-slate-600")}>{status}</span>
        {listing.viewerSubscriptionId ? (
          <Link href={shareMarketTenantHref(listing.viewerSubscriptionId)} className="button button--outline h-9 shrink-0 whitespace-nowrap">{t("shareRent.receipt.open")}</Link>
        ) : listing.isOwner && onManage ? (
          <Button size="sm" variant="outline" className="h-9" onPress={onManage}>{t("shareMarket.workspace.selling")}</Button>
        ) : choices.length ? (
          <Button size="sm" variant="primary" className="h-9" isDisabled={busy}
            onPress={() => choices.length === 1 ? onAction(choices[0]) : onOpen()}>
            {choices.length === 1 ? seatActionLabel(choices[0], t) : t("shareMarket.catalog.chooseSeat")}
          </Button>
        ) : null}
      </div>
    </article>
  );
}

function SeatChoice({ offer, selected, onSelect }: { offer: SeatOffer; selected: boolean; onSelect: () => void }) {
  const { locale, t } = useLocaleText();
  const { seat, action } = offer;
  const ready = isImmediatelyRentable(action);
  return (
    <button type="button" aria-pressed={selected} onClick={onSelect}
      className={cn(
        "grid w-full grid-cols-[auto_minmax(0,1fr)_auto] gap-2.5 rounded-lg border p-2.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        selected ? "border-sky-400 bg-sky-50" : "border-input hover:bg-slate-50",
      )}>
      <span className="text-xs font-semibold tabular-nums text-slate-600">#{seat.position}</span>
      <span className="min-w-0 text-xs">
        <strong className={ready ? "text-emerald-700" : action === "approval" ? "text-amber-800" : "text-slate-600"}>
          {ready ? t("shareMarket.available") : action === "approval" ? t("shareMarket.catalog.approvalRequired")
            : isSeatIdle(seat) ? rentBlockReason(seat.rentBlockReason, t) : t("shareMarket.occupied")}
        </strong>
        <span className="mt-1 block text-slate-600">
          {t("shareMarket.parallelShort", { value: seat.parallelLimit == null ? "∞" : seat.parallelLimit })}
          {" · "}
          {seatQuota(seat, locale, t)}
        </span>
        <SeatDiscountNote seat={seat} />
        <span className="mt-0.5 block text-slate-500">
          {seat.pricingModel === "prepaid_calendar_month"
            ? t("shareMarket.serviceDuration.monthlyManaged")
            : seat.serviceDurationDays == null
              ? t("shareMarket.serviceDuration.permanent")
              : t("shareMarket.serviceDuration.daysValue", { count: seat.serviceDurationDays })}
          {!seat.isFree && seat.trialHours != null ? ` · ${t("shareMarket.dialog.trialHours")} ${seat.trialHours}` : ""}
        </span>
      </span>
      <strong className="text-sm tabular-nums">{formatSeatPrice(seat, locale, t("shareMarket.free"), t("market.day"))}</strong>
    </button>
  );
}

export function ShareMarketBuyerCatalog({
  catalog,
  authed,
  focusedShareId,
  marketProviderId,
  onClearMarketProvider,
  onChanged,
  onInteractionChange,
  onSwitchSelling,
}: {
  catalog: ShareMarketCatalog;
  authed: boolean;
  focusedShareId?: string;
  marketProviderId?: string;
  onClearMarketProvider?: () => void;
  onChanged: () => Promise<void> | void;
  onInteractionChange?: (active: boolean) => void;
  onSwitchSelling?: () => void;
}) {
  const { locale, t } = useLocaleText();
  const { session } = useAuth();
  const chat = useClientChat();
  const [query, setQuery] = React.useState("");
  const [owners, setOwners] = React.useState<string[]>([]);
  const [family, setFamily] = React.useState<ShareProviderCategory | "all">("all");
  const [rentableOnly, setRentableOnly] = React.useState(false);
  const [sort, setSort] = React.useState<MarketCatalogSort>("recommended");
  const [page, setPage] = React.useState(1);
  const [selected, setSelected] = React.useState<SelectedListing | null>(null);
  const [accessTarget, setAccessTarget] = React.useState<(ShareCheckoutSeat & { eligibility: MarketEligibility }) | null>(null);
  const [showDiagnostics, setShowDiagnostics] = React.useState(false);
  const [focusedRental, setFocusedRental] = React.useState<{ shareId: string; listing?: ShareMarketListing } | null>(null);
  const focusOpened = React.useRef<string | undefined>(undefined);

  const checkout = useShareSeatCheckout({
    onChanged,
    onPresented: () => setSelected(null),
    onAccessRequired: (item, eligibility) => setAccessTarget({ ...item, eligibility }),
    restoreTarget: (draft) => {
      const listing = catalog.listings.find((item) => item.shareId === draft.shareId);
      const seat = listing?.seats.find((item) => item.id === draft.seatId);
      return listing && seat ? { listing, seat } : undefined;
    },
  });
  const { busySeatId, error, setError } = checkout;
  const interacting = checkout.interactionActive || !!accessTarget;
  React.useEffect(() => {
    onInteractionChange?.(interacting);
    return () => onInteractionChange?.(false);
  }, [interacting, onInteractionChange]);

  const offersByListing = React.useMemo(() => new Map<string, SeatOffer[]>(catalog.listings.map((listing) => [
    listing.id,
    listing.seats.map((seat) => ({ seat, action: shareSeatBuyerAction(listing, seat, authed) })),
  ])), [authed, catalog.listings]);
  const rentableSeats = React.useCallback((listing: ShareMarketListing) =>
    offersByListing.get(listing.id)?.filter(({ action }) => isImmediatelyRentable(action)).map(({ seat }) => seat) ?? [],
  [offersByListing]);
  const providerListings = React.useMemo(() => catalog.listings.filter((listing) =>
    !marketProviderId || listing.marketProviderId === marketProviderId), [catalog.listings, marketProviderId]);
  const matching = React.useMemo(() => filterMarketListings(providerListings, "all", query, owners).filter((listing) =>
    !rentableOnly || rentableSeats(listing).length > 0), [owners, providerListings, query, rentableOnly, rentableSeats]);
  const filtered = React.useMemo(() => sortCatalogListings(
    matching.filter((listing) => listingMatchesFamily(listing, family)), rentableSeats, sort, catalog.recommendationMode,
  ), [catalog.recommendationMode, family, matching, rentableSeats, sort]);
  const paged = paginateListings(filtered, page, MARKET_CATALOG_PAGE_SIZE);
  const focusedCatalogListing = catalog.listings.find((listing) => listing.shareId === focusedShareId);
  const rentalListing = focusedRental?.shareId === focusedShareId ? focusedRental?.listing : undefined;
  const detail = catalog.listings.find((listing) => listing.id === selected?.listingId)
    ?? (rentalListing?.id === selected?.listingId ? rentalListing : undefined);
  const detailOffers = detail ? offersByListing.get(detail.id) ?? detail.seats.map((seat) => ({ seat, action: shareSeatBuyerAction(detail, seat, authed) })) : [];
  const chosen = detailOffers.find(({ seat }) => seat.id === selected?.seatId);

  const openListing = React.useCallback((listing: ShareMarketListing) => {
    const choices = seatsToChoose(offersByListing.get(listing.id) ?? []);
    setError("");
    setShowDiagnostics(false);
    setSelected({ listingId: listing.id, seatId: choices.length === 1 ? choices[0].seat.id : undefined });
  }, [offersByListing, setError]);

  const missingFocusedListing = !!focusedShareId && !focusedCatalogListing;
  React.useEffect(() => {
    if (!authed || !focusedShareId || !missingFocusedListing) return;
    const controller = new AbortController();
    void getShareMarketRentedListings(controller.signal, focusedShareId).then(({ listings }) => {
      if (!controller.signal.aborted) setFocusedRental({ shareId: focusedShareId, listing: listings.find((listing) => listing.shareId === focusedShareId) });
    }).catch(() => {
      if (!controller.signal.aborted) setFocusedRental({ shareId: focusedShareId });
    });
    return () => controller.abort();
  }, [authed, focusedShareId, missingFocusedListing]);

  React.useEffect(() => {
    if (!focusedShareId) {
      focusOpened.current = undefined;
      return;
    }
    if (focusOpened.current === focusedShareId) return;
    const listing = focusedCatalogListing ?? rentalListing;
    if (!listing) return;
    focusOpened.current = focusedShareId;
    setPage(pageForShareId(filtered, focusedShareId));
    openListing(listing);
    const frame = window.requestAnimationFrame(() => document.getElementById(listingCardId("catalog", focusedShareId))?.scrollIntoView({ block: "start" }));
    return () => window.cancelAnimationFrame(frame);
  }, [filtered, focusedCatalogListing, focusedShareId, openListing, rentalListing]);

  React.useEffect(() => {
    setPage((current) => Math.min(current, paged.pageCount));
  }, [paged.pageCount]);

  const act = (listing: ShareMarketListing, offer: SeatOffer) => {
    setError("");
    switch (offer.action) {
      case "login":
        setSelected(null);
        window.dispatchEvent(new Event("router-open-login"));
        break;
      case "approval":
        setSelected(null);
        setAccessTarget({ listing, seat: offer.seat, eligibility: offer.seat.eligibility });
        break;
      case "rent":
        void checkout.open({ listing, seat: offer.seat });
        break;
    }
  };

  return (
    <div className="grid min-w-0 gap-4">
      {marketProviderId ? (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg bg-slate-100 px-3 py-1 text-sm">
          <span className="min-w-0 text-slate-700">{t("providers.marketFilter.share")}</span>
          <Button size="sm" variant="ghost" className="h-9" onPress={() => { setPage(1); onClearMarketProvider?.(); }}>{t("providers.marketFilter.clear")}</Button>
        </div>
      ) : null}
      <MarketListingFilters
        listings={providerListings}
        matchingListings={matching}
        family={family}
        query={query}
        owners={owners}
        ownerOptions={catalogOwnerOptions(providerListings)}
        onFamilyChange={(next) => { setFamily(next); setPage(1); }}
        onQueryChange={(next) => { setQuery(next); setPage(1); }}
        onOwnersChange={(next) => { setOwners(next); setPage(1); }}
        rentableOnly={rentableOnly}
        onRentableOnlyChange={(next) => { setRentableOnly(next); setPage(1); }}
        sort={sort}
        onSortChange={(next) => { setSort(next); setPage(1); }}
        providerRanking={catalog.recommendationMode === "on"}
      />

      {error && !detail && !checkout.interactionActive ? <Alert status="danger">{error}</Alert> : null}
      {missingFocusedListing && (!authed || (focusedRental?.shareId === focusedShareId && !rentalListing)) ? (
        <Alert status="warning">{t("shareMarket.catalog.focusUnavailable")}</Alert>
      ) : null}
      {paged.items.length ? (
        <>
          <p aria-live="polite" className="text-xs tabular-nums text-slate-600">{t("shareMarket.catalog.listingCount", { count: filtered.length })}</p>
          <div className={MARKET_SHARE_CARD_GRID_CLASS}>
            {paged.items.map((listing) => <ListingCard key={listing.id} listing={listing} offers={offersByListing.get(listing.id) ?? []}
              focused={focusedShareId === listing.shareId} busy={!!busySeatId}
              onOpen={() => openListing(listing)} onAction={(offer) => act(listing, offer)} onManage={onSwitchSelling} />)}
          </div>
          <MarketPagination page={paged.page} pageCount={paged.pageCount} onPageChange={setPage} />
        </>
      ) : (
        <div className="grid justify-items-center gap-2 rounded-md border border-dashed border-slate-200 px-4 py-10 text-center text-sm text-slate-600">
          <p>{t("shareMarket.catalog.empty")}</p>
          {rentableOnly ? <Button size="sm" variant="outline" className="h-9" onPress={() => { setRentableOnly(false); setPage(1); }}>{t("shareMarket.catalog.availability.all")}</Button> : null}
        </div>
      )}

      <Drawer.Backdrop isOpen={!!detail && !checkout.interactionActive && !accessTarget} onOpenChange={(open) => { if (!open) setSelected(null); }}>
        <Drawer.Content placement="right">
          <Drawer.Dialog className={drawerDialogClassName}>
            <Drawer.CloseTrigger />
            {detail ? (
              <>
                <Drawer.Header>
                  <Drawer.Heading className="min-w-0 break-words pr-10 text-base">{detail.shareName}</Drawer.Heading>
                </Drawer.Header>
                <Drawer.Body className="grid min-h-0 content-start gap-4 overflow-y-auto">
                  <section className="grid min-w-0 gap-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">{t("shareMarket.catalog.chooseSeat")}</h3>
                    {detailOffers.map((offer) => (
                      <SeatChoice key={offer.seat.id} offer={offer} selected={offer.seat.id === chosen?.seat.id}
                        onSelect={() => setSelected({ listingId: detail.id, seatId: offer.seat.id })} />
                    ))}
                  </section>
                  <section className="grid min-w-0 gap-2 border-t border-border pt-4">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">{t("dashboard.providers")}</h3>
                    <ShareProviderStatusPanel
                      view={marketProviderStatusView(detail, locale, {
                        unknown: t("shareMarket.catalog.providerUnknown"),
                        passthrough: t("shareMarket.modelPassthrough"),
                      })}
                    />
                  </section>
                  <details className="min-w-0 border-t border-border pt-3" onToggle={(event) => setShowDiagnostics(event.currentTarget.open)}>
                    <summary className="cursor-pointer rounded text-sm font-semibold focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">{t("shareMarket.catalog.serviceQuality")}</summary>
                    {showDiagnostics ? (
                      <div className="grid min-w-0 gap-3 pt-3">
                        <dl className="grid grid-cols-3 gap-2">
                          <MarketShareCardMetric label="TTFT" value={detail.performance.averageTtftMs == null ? "-" : `${(detail.performance.averageTtftMs / 1_000).toFixed(2)}s`} />
                          <MarketShareCardMetric label="TPS" value={detail.performance.averageTps == null ? "-" : detail.performance.averageTps.toFixed(1)} />
                          <MarketShareCardMetric label={t("shareMarket.catalog.uptime24h")} value={listingUptimeValue(detail)} />
                        </dl>
                        <p className={cn("text-xs", detail.reliability.sufficientCoverage ? "text-slate-600" : "text-amber-800")}>
                          {t(detail.reliability.sufficientCoverage ? "shareMarket.catalog.observedMinutesValue" : "shareMarket.catalog.coverageInsufficient", { count: detail.reliability.observedMinutes24h })}
                        </p>
                        <ShareModelHealthHeatmap shareId={detail.shareId} />
                        <ListingPricingCard listingId={detail.id} />
                      </div>
                    ) : null}
                  </details>
                  <section className="grid min-w-0 gap-2 border-t border-border pt-4">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">{t("shareMarket.catalog.seller")}</h3>
                    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="break-all text-sm text-slate-700">{detail.ownerEmail}</span>
                      <ViolationBadge count={detail.violations30d} />
                    </span>
                    <ProviderContactsList contacts={detail.contacts} />
                    <Button size="sm" variant="outline" className="h-9 w-fit" onPress={() => void chat.openClientChat(detail.installationId)}>
                      <MessageCircle className="size-4" aria-hidden />{t("marketApproval.openChat")}
                    </Button>
                  </section>
                  {error ? <Alert status="danger">{error}</Alert> : null}
                </Drawer.Body>
                <div className="grid shrink-0 gap-2 border-t border-border bg-white pt-3">
                  {detail.viewerSubscriptionId ? (
                    <Link href={shareMarketTenantHref(detail.viewerSubscriptionId)} className="button button--outline h-9 justify-self-start">{t("shareRent.receipt.open")}</Link>
                  ) : detail.isOwner && onSwitchSelling ? (
                    <Button variant="outline" className="h-9 justify-self-start" onPress={onSwitchSelling}>{t("shareMarket.workspace.selling")}</Button>
                  ) : chosen && chosen.action !== "unavailable" ? (
                    <Button variant="primary" className="h-9 justify-self-start" isDisabled={!!busySeatId} onPress={() => act(detail, chosen)}>
                      {seatActionLabel(chosen, t)}
                    </Button>
                  ) : (
                    <p className="text-xs text-slate-600">{chosen ? rentBlockReason(chosen.seat.rentBlockReason, t) : t("shareMarket.catalog.selectSeatFirst")}</p>
                  )}
                </div>
              </>
            ) : null}
          </Drawer.Dialog>
        </Drawer.Content>
      </Drawer.Backdrop>

      {checkout.dialog}
      <MarketAccessDialog
        open={!!accessTarget}
        product="share"
        ownerEmail={accessTarget?.listing.ownerEmail || ""}
        buyerEmail={session?.user?.email || ""}
        contacts={accessTarget?.listing.contacts}
        targetKind="share_seat"
        targetId={accessTarget?.seat.id || ""}
        currency={accessTarget?.seat.currency}
        eligibility={accessTarget?.eligibility || { allowed: false, status: "access_required" }}
        onOpenChange={(open) => { if (!open) setAccessTarget(null); }}
        onOpenChat={() => accessTarget ? chat.openClientChat(accessTarget.listing.installationId) : undefined}
        onRequestChanged={onChanged}
      />
    </div>
  );
}
