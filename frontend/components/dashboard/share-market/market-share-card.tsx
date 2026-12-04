"use client";

import * as React from "react";
import { ShareTerminationRowAction } from "@/components/market/share-termination-dialog";
import { ShareProviderStatusPanel } from "@/components/dashboard/share-provider-status-panel";
import { MarketProviderLogos } from "@/components/dashboard/share-market/market-share-identity";
import { SubdomainCopyButton } from "@/components/dashboard/subdomain-copy-button";
import { ViolationBadge } from "@/components/dashboard/violation-badge";
import { useLocaleText } from "@/components/i18n/locale-provider";
import type { ShareMarketListing, ShareMarketSeat } from "@/lib/types";
import { formatTokenMillions } from "@/lib/token-units";
import { formatUsdLimit } from "@/lib/share-value-quota";
import { cn } from "@/lib/utils";
import {
  formatSeatPrice,
  formatSeatValueDiscount,
  isSeatIdle,
  listingIdleCount,
  listingPriceSummary,
  marketProviderStatusView,
  seatValueDiscount,
} from "@/components/dashboard/share-market/market-utils";
import { marketShareCardSeatPreview } from "@/components/dashboard/share-market/buyer-catalog-utils";
import { USD_SEAT_PARALLEL_CAP } from "@/components/dashboard/share-market/seat-value-quota";

// One column on phones: two columns at ~180px each turn the provider line, the price and
// the seat rows into unreadable stubs, and the market's whole job is comparing those.
export const MARKET_SHARE_CARD_GRID_CLASS =
  "grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4";

export function listingUptimeValue(listing: Pick<ShareMarketListing, "reliability">) {
  return listing.reliability.onlineRate24h == null
    ? "-"
    : `${listing.reliability.onlineRate24h.toFixed(1)}%`;
}

export function listingPerformanceValue(listing: Pick<ShareMarketListing, "performance">) {
  const ttft = listing.performance.averageTtftMs == null
    ? "-"
    : `${(listing.performance.averageTtftMs / 1_000).toFixed(2)}s`;
  const tps = listing.performance.averageTps == null
    ? "-"
    : listing.performance.averageTps.toFixed(1);
  return { ttft, tps, label: `${ttft} / ${tps === "-" ? "-" : `${tps} tok/s`}` };
}

export function listingCardId(prefix: string, shareId: string) {
  return `share-market-${prefix}-${shareId}`;
}

export function shouldOpenMarketShareCard(
  event: React.MouseEvent<HTMLElement>,
  pointerDown: { x: number; y: number } | null,
) {
  if (pointerDown) {
    const deltaX = Math.abs(event.clientX - pointerDown.x);
    const deltaY = Math.abs(event.clientY - pointerDown.y);
    if (deltaX > 4 || deltaY > 4) return false;
  }
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && selection.toString().trim()) return false;
  const target = event.target as HTMLElement | null;
  if (target?.closest("button,a,input,textarea,label,[data-no-card-open],[data-no-row-drawer],[data-no-row-toggle]")) return false;
  return true;
}

export function MarketShareCardMetric({
  label,
  value,
  title,
  warning,
}: {
  label: string;
  value: string;
  title?: string;
  /** Shown under the number when the sample behind it is too thin to trust. */
  warning?: string;
}) {
  return (
    <div className="min-w-0">
      <dt className="truncate text-[11px] text-muted-foreground">{label}</dt>
      <dd className="truncate text-[11px] font-semibold tabular-nums text-foreground" title={title}>{value}</dd>
      {warning ? (
        <p className="truncate text-[10px] leading-4 text-amber-700" title={warning}>{warning}</p>
      ) : null}
    </div>
  );
}

type Translate = ReturnType<typeof useLocaleText>["t"];

/** "US$10 API value/month · 4 parallel · 12h trial", in the seat's own units. */
function compactSeatTerms(
  seat: Pick<ShareMarketSeat, "parallelLimit" | "tokenLimit" | "valueQuota" | "tokenPeriod" | "isFree" | "trialHours">,
  locale: string,
  t: Translate,
  discountLabel?: string | null,
) {
  const period = t(`shareMarket.period.${seat.tokenPeriod}`);
  const quota = seat.valueQuota
    ? `${t("shareMarket.quota.usdAmount", { amount: formatUsdLimit(seat.valueQuota.limitUsdMicros) })}/${period}`
    : seat.tokenLimit == null
      ? t("shareSeatTerms.unlimitedQuota")
      : `${formatTokenMillions(seat.tokenLimit, locale)}/${period}`;
  // A USD-equivalent seat never runs more than USD_SEAT_PARALLEL_CAP requests at once.
  const limit = seat.valueQuota
    ? Math.min(seat.parallelLimit ?? USD_SEAT_PARALLEL_CAP, USD_SEAT_PARALLEL_CAP)
    : seat.parallelLimit;
  const parallel = limit == null ? t("shareSeatTerms.unlimitedParallel") : t("shareSeatTerms.parallel", { value: limit });
  const trial = !seat.isFree && seat.trialHours ? t("shareSeatTerms.trial", { hours: seat.trialHours }) : "";
  return [quota, parallel, discountLabel, trial].filter(Boolean).join(" · ");
}

export function CatalogSeatPreview({
  seat,
  onSelect,
  onRent,
  interactive = true,
  mine = false,
  attention = false,
}: {
  seat: ShareMarketSeat;
  onSelect?: () => void;
  onRent?: () => void;
  interactive?: boolean;
  mine?: boolean;
  attention?: boolean;
}) {
  const { locale, t } = useLocaleText();
  const idle = isSeatIdle(seat);
  const discount = seatValueDiscount(seat);
  const showRent = idle && !!onRent && !mine && seat.canRent !== false;
  const terms = compactSeatTerms(seat, locale, t, discount ? formatSeatValueDiscount(discount, locale) : null);
  const className = cn(
    "grid min-w-0 items-center gap-2 rounded px-1.5 py-1 text-left text-[11px]",
    mine
      ? "grid-cols-[auto_auto_minmax(0,1fr)_auto] bg-sky-50"
      : showRent
        ? "grid-cols-[auto_minmax(0,1fr)_auto_auto]"
        : "grid-cols-[auto_minmax(0,1fr)_auto]",
  );
  const body = (
    <>
      <span className="font-semibold text-slate-700">#{seat.position}</span>
      {mine ? (
        <span className={cn("shrink-0 text-[10px] font-semibold", attention ? "text-amber-800" : "text-sky-800")}>
          {t("shareMarket.catalog.mineSeat")}
        </span>
      ) : null}
      <span className="flex min-w-0 items-center gap-1">
        <span className="truncate text-slate-500" title={terms}>{terms}</span>
        {!seat.isFree && seat.terminationTerms?.earlyTermination === "forbidden" ? (
          <span className="shrink-0 rounded bg-amber-50 px-1 text-[10px] font-medium leading-4 text-amber-800" title={t("shareSeatTerms.noEarlyEndHint")}>
            {t("shareSeatTerms.noEarlyEndTag")}
          </span>
        ) : null}
      </span>
      <strong className="shrink-0 tabular-nums text-slate-800">
        {formatSeatPrice(seat, locale, t("shareMarket.free"), t("market.day"), t("market.month"))}
      </strong>
      {showRent ? (
        <button
          type="button"
          data-no-card-open
          className="shrink-0 rounded-md border border-slate-300 bg-white text-slate-900 shadow-sm hover:border-slate-400 hover:bg-slate-50 active:bg-slate-100 px-2 py-0.5 text-[10px] font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          onClick={(event) => {
            event.stopPropagation();
            onRent();
          }}
        >
          {t("shareMarket.rent")}
        </button>
      ) : null}
    </>
  );
  return (
    <div
      role={interactive ? "button" : undefined}
      tabIndex={interactive ? 0 : undefined}
      aria-haspopup={interactive ? "dialog" : undefined}
      data-no-card-open={interactive || undefined}
      data-catalog-seat={seat.id}
      className={cn(
        className,
        interactive
          ? "cursor-pointer hover:bg-slate-50 active:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          : null,
      )}
      onClick={interactive ? (event) => {
        event.stopPropagation();
        onSelect?.();
      } : undefined}
      onKeyDown={interactive ? (event) => {
        // A nested Rent button owns its keyboard activation, not the seat row.
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) onSelect?.();
        }
      } : undefined}
    >
      {body}
    </div>
  );
}

export function CatalogSeatPreviewList({
  listing,
  onOpen,
  onRent,
  preferredSeatIds,
  seats,
  showHint = true,
  mineSeatIds,
  attentionSeatIds,
}: {
  listing: ShareMarketListing;
  onOpen?: (seat?: ShareMarketSeat) => void;
  onRent?: (seat: ShareMarketSeat) => void;
  preferredSeatIds?: string[];
  seats?: ShareMarketSeat[];
  showHint?: boolean;
  mineSeatIds?: string[];
  attentionSeatIds?: string[];
}) {
  const { t } = useLocaleText();
  const mineIds = new Set(mineSeatIds ?? preferredSeatIds ?? []);
  const attentionIds = new Set(attentionSeatIds ?? []);
  const source = seats ?? listing.seats.filter(isSeatIdle);
  const { preview, hiddenCount, idleHiddenCount, idleCount } = marketShareCardSeatPreview(
    source,
    preferredSeatIds,
  );
  const catalogIdleCount = listing.seats.filter(isSeatIdle).length;
  const hint = !showHint
    ? null
    : idleHiddenCount > 0
      ? t("shareMarket.catalog.moreSeats", { count: idleHiddenCount })
      : hiddenCount > 0
        ? t("shareMarket.catalog.moreSeatsTotal", { count: hiddenCount })
        : !catalogIdleCount
          ? t("shareMarket.catalog.full")
          : null;
  return (
    <div className="grid content-start gap-0.5 border-t border-slate-100 pt-1.5">
      {preview.map((seat) => (
        <CatalogSeatPreview
          key={seat.id}
          seat={seat}
          onSelect={() => onOpen?.(seat)}
          onRent={onRent ? () => onRent(seat) : undefined}
          interactive={!!onOpen}
          mine={mineIds.has(seat.id)}
          attention={attentionIds.has(seat.id)}
        />
      ))}
      {hint ? (
        onOpen ? (
          <button
            type="button"
            className={cn(
              "rounded px-1.5 text-left active:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
              idleCount
                ? "pt-1 text-[10px] font-medium text-accent hover:underline"
                : "py-2 text-xs text-slate-500",
            )}
            onClick={() => onOpen()}
          >
            {hint}
          </button>
        ) : (
          <p className={cn("px-1.5", idleCount ? "pt-1 text-[10px] font-medium text-slate-500" : "py-2 text-xs text-slate-500")}>
            {hint}
          </p>
        )
      ) : null}
    </div>
  );
}

export function MarketShareCard({
  listing,
  focused = false,
  muted = false,
  attention = false,
  rented = false,
  cardId,
  occupancy,
  footer,
  onOpen,
}: {
  listing: ShareMarketListing;
  focused?: boolean;
  muted?: boolean;
  attention?: boolean;
  rented?: boolean;
  cardId?: string;
  occupancy?: React.ReactNode;
  footer?: React.ReactNode;
  onOpen?: () => void;
}) {
  const { locale, t } = useLocaleText();
  const pointerDownRef = React.useRef<{ x: number; y: number } | null>(null);
  const idleCount = listingIdleCount(listing);
  const performance = listingPerformanceValue(listing);
  const providerView = marketProviderStatusView(listing, locale, {
    unknown: t("shareMarket.catalog.providerUnknown"),
    passthrough: t("shareMarket.modelPassthrough"),
  });
  const subdomain = listing.subdomain?.trim() || listing.shareName;
  const interactive = !!onOpen;
  const price = listingPriceSummary(listing, locale, t("shareMarket.free"), t("market.day"), t("market.month"));
  const priceLabel = price.isFrom
    ? t("shareMarket.catalog.fromPrice", { price: price.price })
    : price.price;
  const reliability = listing.reliability;
  // Only warn. A healthy signal keeps its detail in the tooltip, as before; a thin one has
  // to say so on the card, because "0.0%" and "-" otherwise read as measured facts.
  const uptimeWarning = reliability.onlineRate24h == null
    ? t("shareMarket.catalog.noObservations")
    : reliability.sufficientCoverage
      ? undefined
      : t("shareMarket.catalog.coverageInsufficient", { count: reliability.observedMinutes24h });
  const performanceWarning = listing.performance.ttftSampleCount + listing.performance.tpsSampleCount
    ? undefined
    : t("shareMarket.catalog.thinSamples");
  const occupancyLabel = occupancy
    ?? t("shareMarket.catalog.occupancy", { idle: idleCount, total: listing.seats.length });
  return (
    <article
      id={cardId}
      className={cn(
        "grid min-h-[15rem] min-w-0 scroll-mt-20 select-text grid-rows-[auto_auto_auto_auto_1fr] gap-2.5 rounded-xl border p-3 shadow-sm",
        interactive
          ? "cursor-pointer transition-[border-color,box-shadow,background-color] hover:border-primary/35"
          : "cursor-default",
        muted || (!idleCount && !attention && !rented) ? "bg-slate-50" : "bg-white",
        focused
          ? "border-primary ring-2 ring-primary/20"
          : attention
            ? "border-amber-300 ring-1 ring-amber-200"
            : listing.shareOnline
              ? "border-slate-200"
              : "border-rose-200",
      )}
      onMouseDown={interactive ? (event) => {
        pointerDownRef.current = { x: event.clientX, y: event.clientY };
      } : undefined}
      onClick={interactive ? (event) => {
        if (!shouldOpenMarketShareCard(event, pointerDownRef.current)) return;
        pointerDownRef.current = null;
        onOpen();
      } : undefined}
    >
      <header className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={cn("h-2 w-2 shrink-0 rounded-full", listing.shareOnline ? "bg-emerald-500" : "bg-rose-500")}
            title={listing.shareOnline ? listing.shareStatus : t("shareMarket.blockReason.share_offline")}
          />
          <MarketProviderLogos source={listing} />
          {interactive ? (
            // The whole card opens on click, but a mouse-only affordance strands keyboard
            // and screen-reader users. The name is the natural handle, so it carries the
            // real button; the card keeps its click shortcut for everyone else.
            <button
              type="button"
              className="min-w-0 truncate rounded font-mono text-xs font-semibold text-foreground hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              title={subdomain}
              aria-label={`${subdomain} · ${t("shareMarket.catalog.details")}`}
              onClick={onOpen}
            >
              {subdomain}
            </button>
          ) : (
            <strong className="min-w-0 truncate font-mono text-xs font-semibold text-foreground" title={subdomain}>
              {subdomain}
            </strong>
          )}
          {listing.subdomain ? <SubdomainCopyButton subdomain={listing.subdomain} /> : null}
          {/* The seller's public label: the card stands for the seller's account. */}
          <ViolationBadge count={listing.violations30d} />
        </div>
        {/* Price sits where the eye lands first: it is the one number every rider compares. */}
        <strong
          className="shrink-0 whitespace-nowrap text-[13px] font-semibold tabular-nums text-slate-900"
          title={priceLabel}
        >
          {priceLabel}
        </strong>
      </header>
      <ShareProviderStatusPanel view={providerView} wrapPrimaryLine />
      <p className="flex min-w-0 items-center gap-2 text-[11px]">
        <strong className={cn(
          "shrink-0 whitespace-nowrap font-semibold tabular-nums",
          idleCount ? "text-slate-700" : "text-slate-400",
        )}>
          {occupancyLabel}
        </strong>
        {!listing.shareOnline ? (
          <span className="min-w-0 truncate text-rose-700" title={t("shareMarket.catalog.offlineHint")}>
            {t("shareMarket.catalog.offlineHint")}
          </span>
        ) : null}
      </p>
      <div className="min-w-0">
        <dl className="grid grid-cols-2 gap-2">
          <MarketShareCardMetric
            label={t("shareMarket.catalog.uptime24h")}
            value={listingUptimeValue(listing)}
            title={`${t("shareMarket.catalog.coverage24hValue", { value: reliability.observationCoverage24h.toFixed(1) })} · ${t("shareMarket.catalog.observedMinutesValue", { count: reliability.observedMinutes24h })}`}
            warning={uptimeWarning}
          />
          <MarketShareCardMetric
            label={t("shareSeatTerms.performanceLabel")}
            value={performance.label}
            title={t("shareMarket.catalog.performanceSamples", { ttft: listing.performance.ttftSampleCount, tps: listing.performance.tpsSampleCount })}
            warning={performanceWarning}
          />
        </dl>
      </div>
      {footer}
      <ShareTerminationRowAction shareId={listing.shareId} />
    </article>
  );
}
