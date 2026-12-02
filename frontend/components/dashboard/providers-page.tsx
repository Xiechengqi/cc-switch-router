"use client";

/* Hallmark · genre: modern-minimal · macrostructure: Workbench · theme: existing router system · enrichment: none · nav: existing app shell · footer: none
 * audience: Router market users · task: compare Provider trust, then open a market · tone: technical
 * The list is a published ranking, so every row says where its number comes
 * from: a formal rank with its score, or how far a collecting Provider is
 * from earning one. Market and the open Provider live in the URL; the
 * search text does not, like every other market search. Each Provider is one
 * row; clicking it opens the detail dialog, and the ranking rules open the same way.
 */

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Button, Modal } from "@heroui/react";
import {
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  ChevronRight,
  Clock,
  Gauge,
  Loader2,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { CountryFlag } from "@/components/common/country-flag";
import { ShareProviderLogo } from "@/components/dashboard/share-provider-logo";
import { InfoHint } from "@/components/common/info-hint";
import { SegmentedControl } from "@/components/common/segmented-control";
import {
  ProviderBadges,
  RankMark,
  RankProgressChips,
  useProviderName,
} from "@/components/dashboard/provider-rank-parts";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { getMarketProvider, getMarketProviders } from "@/lib/api";
import { rememberedView, rememberView } from "@/lib/cached-resource";
import { clientMarketHref, shareMarketHref } from "@/lib/dashboard-nav";
import { providerCategoryIdentity, providerCategoryLabel } from "@/lib/provider-presentation";
import type {
  MarketProvider,
  MarketProviderDetail,
  MarketProviderList,
  MarketProviderRankGeneration,
} from "@/lib/types";
import { replaceCurrentSearch } from "@/lib/url-search";
import { cn, formatRelativeTime } from "@/lib/utils";
import {
  actorBoundValue,
  filterMarketProviders,
  formatBasisPointScore,
  isFormallyRanked,
  providerLoadError,
  providerMarketFilter,
  shareSupplyGroups,
  type ProviderLoadError,
  type ProviderMarketFilter,
} from "@/components/dashboard/providers-page-utils";

function formatDate(value: string | undefined, locale: string) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "—";
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(date);
}

function formatDateTime(value: string | undefined, locale: string) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "—";
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

/** Re-renders once a minute so relative times stay true while the page is open. */
function useMinuteTick() {
  const [, setTick] = React.useState(0);
  React.useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);
}

function ScoreComponents({ provider }: { provider: MarketProvider }) {
  const { locale, t } = useLocaleText();
  const values = [
    [t("providers.component.serviceQuality"), provider.components.serviceQualityBps],
    [t("providers.component.effectiveChoice"), provider.components.effectiveChoiceBps],
    [t("providers.component.fulfillment"), provider.components.fulfillmentBps],
    [t("providers.component.supplyBreadth"), provider.components.supplyBreadthBps],
  ] as const;
  return (
    <dl className="grid min-w-0 grid-cols-2 gap-x-5 gap-y-3 sm:grid-cols-4">
      {values.map(([label, value]) => (
        <div key={label} className="grid min-w-0 gap-1">
          <dt className="truncate text-[11px] leading-4 text-muted-foreground" title={label}>{label}</dt>
          <dd className="font-mono text-xs font-semibold tabular-nums text-foreground">
            {formatBasisPointScore(value, locale)}
          </dd>
          <span className="h-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
            <span
              className="block h-full rounded-full bg-gradient-to-r from-accent to-accent-secondary"
              style={{ width: `${Math.max(0, Math.min(10_000, value)) / 100}%` }}
            />
          </span>
        </div>
      ))}
    </dl>
  );
}

function SupplySummary({ provider }: { provider: MarketProvider }) {
  const { t } = useLocaleText();
  const supply = [
    provider.inventory.hasShareMarket
      ? { key: "share", available: provider.inventory.availableShareSeats, label: t("providers.supply.shareAvailable", { count: provider.inventory.availableShareSeats }) }
      : null,
    provider.inventory.hasClientMarket
      ? { key: "client", available: provider.inventory.idleHostTotal, label: t("providers.supply.clientAvailable", { count: provider.inventory.idleHostTotal }) }
      : null,
  ].filter((item): item is { key: string; available: number; label: string } => !!item);
  return (
    <span className="flex min-w-0 items-center gap-3 overflow-hidden text-xs text-muted-foreground">
      {supply.length ? supply.map((item) => (
        <span key={item.key} className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <span
            className={cn("h-1.5 w-1.5 rounded-full", item.available > 0 ? "bg-emerald-500" : "bg-slate-300")}
            aria-hidden="true"
          />
          {item.label}
        </span>
      )) : (
        <span className="whitespace-nowrap">{t("providers.supply.noneAvailable")}</span>
      )}
    </span>
  );
}

/**
 * One line per Provider: rank, name, then what it offers and its score. The
 * middle facts drop out as the screen narrows; the whole row opens the details.
 */
function ProviderRankRow({
  provider,
  generation,
  onOpen,
}: {
  provider: MarketProvider;
  generation: MarketProviderRankGeneration;
  onOpen: (providerId: string) => void;
}) {
  const { locale, t } = useLocaleText();
  const nameOf = useProviderName();
  const ranked = isFormallyRanked(provider);
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      className={cn(
        "flex min-h-12 w-full min-w-0 items-center gap-3 px-4 py-2 text-left outline-none transition-colors hover:bg-muted/60 active:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:gap-4 sm:px-5",
        provider.status === "paused" && "opacity-75",
      )}
      onClick={() => onOpen(provider.id)}
    >
      <span className="flex w-16 shrink-0 items-center sm:w-20">
        <RankMark provider={provider} inline />
      </span>
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <strong className="min-w-0 truncate text-sm font-semibold text-foreground" title={nameOf(provider)}>
          {nameOf(provider)}
        </strong>
        <span className="hidden shrink-0 sm:inline-flex">
          <ProviderBadges provider={provider} />
        </span>
      </span>
      <span className="hidden min-w-0 shrink items-center overflow-hidden lg:flex">
        {ranked ? (
          <span className="flex items-center gap-3 whitespace-nowrap text-xs text-muted-foreground">
            <span>
              {t("providers.component.serviceQuality")}{" "}
              <strong className="font-mono font-semibold tabular-nums text-foreground">
                {formatBasisPointScore(provider.components.serviceQualityBps, locale)}
              </strong>
            </span>
            <span>
              {t("providers.fulfillmentValue", {
                successes: provider.quality.fulfillmentSuccesses,
                total: provider.quality.fulfillmentTotal,
              })}
            </span>
          </span>
        ) : (
          <RankProgressChips provider={provider} generation={generation} />
        )}
      </span>
      <span className="hidden min-w-0 shrink md:flex">
        <SupplySummary provider={provider} />
      </span>
      {ranked ? (
        <span className="flex shrink-0 items-baseline gap-1.5" title={t("providers.score")}>
          <span className="hidden text-[11px] text-muted-foreground sm:inline">{t("providers.score")}</span>
          <strong className="font-mono text-base font-semibold tabular-nums text-foreground">
            <span className="sr-only sm:hidden">{t("providers.score")} </span>
            {formatBasisPointScore(provider.scoreBps, locale)}
          </strong>
        </span>
      ) : null}
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </button>
  );
}

function LoadingRows() {
  return (
    <div className="grid" aria-hidden="true">
      {[0, 1, 2].map((index) => (
        <div key={index} className="grid gap-3 border-t border-border/60 px-4 py-5 first:border-t-0">
          <div className="h-4 w-40 animate-pulse rounded bg-muted" />
          <div className="h-3 w-full max-w-xl animate-pulse rounded bg-muted" />
        </div>
      ))}
    </div>
  );
}

function StatePanel({
  icon: Icon,
  title,
  body,
  tone = "neutral",
  action,
}: {
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" }>;
  title: string;
  body?: string;
  tone?: "neutral" | "danger";
  action?: React.ReactNode;
}) {
  return (
    <div className="grid min-h-40 place-items-center px-4 py-10 text-center" role={tone === "danger" ? "alert" : "status"}>
      <div className="grid max-w-md justify-items-center gap-2">
        <span className={cn("grid h-10 w-10 place-items-center rounded-full", tone === "danger" ? "bg-rose-50 text-rose-700" : "bg-primary/10 text-primary")}>
          <Icon className="h-5 w-5" aria-hidden="true" />
        </span>
        <p className="text-sm font-semibold text-foreground">{title}</p>
        {body ? <p className="text-sm leading-6 text-muted-foreground">{body}</p> : null}
        {action}
      </div>
    </div>
  );
}

function DialogShell({
  open,
  width,
  onClose,
  children,
}: {
  open: boolean;
  width: "wide" | "narrow";
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <Modal.Backdrop isOpen={open} onOpenChange={(next) => !next && onClose()}>
      <Modal.Container placement="center">
        <Modal.Dialog
          className={cn(
            "light flex max-h-[min(90vh,calc(100vh-1.5rem))] max-w-none flex-col overflow-hidden !bg-white !text-slate-900",
            width === "wide" ? "w-[min(640px,calc(100vw-1.5rem))]" : "w-[min(560px,calc(100vw-1.5rem))]",
          )}
        >
          <Modal.CloseTrigger />
          {children}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

function RentLink({ href }: { href: string }) {
  const { t } = useLocaleText();
  return (
    <Link
      href={href}
      className="inline-flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1 text-xs font-semibold text-primary outline-none hover:underline active:text-primary/70 focus-visible:ring-2 focus-visible:ring-ring"
    >
      {t("providers.detail.rent")}
      <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
    </Link>
  );
}

/** One market's supply: a titled block with its chips and the way into that market. */
function SupplyBlock({
  title,
  href,
  empty,
  children,
}: {
  title: string;
  href?: string;
  empty?: string;
  children?: React.ReactNode;
}) {
  const { t } = useLocaleText();
  return (
    <section className="grid min-w-0 content-start gap-2 rounded-lg border border-border px-3 py-2.5">
      <div className="flex min-h-9 min-w-0 items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
          {title}
          <span
            className="h-1.5 w-1.5 rounded-full bg-emerald-500 motion-safe:animate-pulse"
            title={t("providers.detail.live")}
            aria-hidden="true"
          />
          <span className="sr-only">{t("providers.detail.live")}</span>
        </h3>
        {href ? <RentLink href={href} /> : null}
      </div>
      {empty ? <p className="text-xs text-muted-foreground">{empty}</p> : children}
    </section>
  );
}

const SUPPLY_CHIP = "inline-flex h-8 min-w-0 items-center gap-1.5 rounded-md bg-slate-100 px-2 text-xs";

function ProviderDetailDialog({
  providerId,
  summary,
  generation,
  detail,
  loading,
  error,
  onClose,
}: {
  providerId: string;
  summary?: MarketProvider;
  generation: MarketProviderRankGeneration | null;
  detail: MarketProviderDetail | null;
  loading: boolean;
  error: ProviderLoadError | "";
  onClose: () => void;
}) {
  const { locale, t } = useLocaleText();
  const nameOf = useProviderName();
  const provider = detail ?? summary;
  const ranked = provider ? isFormallyRanked(provider) : false;
  const regionNames = React.useMemo(() => {
    try {
      return new Intl.DisplayNames([locale], { type: "region" });
    } catch {
      return null;
    }
  }, [locale]);
  const shareGroups = React.useMemo(() => shareSupplyGroups(detail?.shareSupply ?? []), [detail]);
  const performance = provider?.performance;
  const hasPerformance = performance?.averageTtftMs != null || performance?.averageTps != null;
  const facts = provider ? [
    [t("providers.independentBuyers"), String(provider.independentBuyerCount)],
    [t("providers.observationDays"), String(provider.observationDays)],
    [t("providers.quality"), `${provider.quality.fulfillmentSuccesses}/${provider.quality.fulfillmentTotal}`],
    [t("providers.joinedAt"), formatDate(provider.joinedAt, locale)],
  ] as const : [];
  return (
    <DialogShell open={!!providerId} width="wide" onClose={onClose}>
      <Modal.Header className="border-0 pb-2 shadow-none">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 pr-10">
          {provider ? <RankMark provider={provider} inline /> : null}
          <Modal.Heading className="min-w-0 text-lg [overflow-wrap:anywhere]">
            {provider ? nameOf(provider) : t("providers.detail.title")}
          </Modal.Heading>
          {provider ? <ProviderBadges provider={provider} /> : null}
        </div>
      </Modal.Header>
      <Modal.Body className="grid min-h-0 flex-1 content-start gap-3 overflow-y-auto pb-6">
        {loading && !provider ? (
          <div className="flex min-h-32 items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            {t("common.loading")}
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">
            {t(error === "notFound" ? "providers.error.notFound" : "providers.error.detail")}
          </p>
        ) : null}
        {provider ? (
          <>
            <section className="grid gap-3 rounded-lg bg-muted/60 px-3 py-3" aria-label={ranked ? t("providers.score") : t("providers.progress.label")}>
              {ranked ? (
                <div className="grid min-w-0 gap-3 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center sm:gap-5">
                  <div>
                    <span className="block text-[11px] text-muted-foreground">{t("providers.score")}</span>
                    <strong className="block font-mono text-2xl font-semibold leading-tight tabular-nums">
                      {formatBasisPointScore(provider.scoreBps, locale)}
                    </strong>
                  </div>
                  <ScoreComponents provider={provider} />
                </div>
              ) : (
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600">
                    {t("providers.progress.label")}
                    <InfoHint>{t("providers.component.unranked")}</InfoHint>
                  </span>
                  {generation ? <RankProgressChips provider={provider} generation={generation} /> : null}
                </div>
              )}
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-border/70 pt-2.5 sm:grid-cols-4">
                {facts.map(([label, value]) => (
                  <div key={label} className="flex min-w-0 items-baseline justify-between gap-2 sm:grid sm:justify-start sm:gap-0.5">
                    <dt className="truncate text-[11px] text-muted-foreground">{label}</dt>
                    <dd className="font-mono text-sm font-semibold tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
              {hasPerformance && performance ? (
                <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-border/70 pt-2.5 text-xs">
                  <span className="inline-flex items-center gap-1 font-semibold text-slate-600">
                    <Gauge className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                    {t("providers.performance.title")}
                    <InfoHint>
                      {performance.sampleCount && generation?.windows
                        ? `${t("providers.performance.samples", { count: performance.sampleCount, days: generation.windows.performanceDays })} `
                        : ""}
                      {t("providers.performance.displayOnly")}
                    </InfoHint>
                  </span>
                  <span className="text-muted-foreground">
                    TTFT{" "}
                    <strong className="font-mono font-semibold tabular-nums text-foreground">
                      {performance.averageTtftMs == null ? "—" : `${Math.round(performance.averageTtftMs)} ms`}
                    </strong>
                  </span>
                  <span className="text-muted-foreground">
                    TPS{" "}
                    <strong className="font-mono font-semibold tabular-nums text-foreground">
                      {performance.averageTps == null ? "—" : performance.averageTps.toFixed(1)}
                    </strong>
                  </span>
                </div>
              ) : null}
            </section>

            {detail ? (
              <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                <SupplyBlock
                  title={t("providers.detail.shareSupply")}
                  href={detail.inventory.hasShareMarket ? shareMarketHref({ providerId: detail.id }) : undefined}
                  empty={shareGroups.length ? undefined : t("providers.detail.noShareSupply")}
                >
                  <ul className="flex min-w-0 flex-wrap gap-1.5">
                    {shareGroups.map((group) => {
                      const label = t("providers.detail.shareGroup", {
                        family: providerCategoryLabel(group.category, locale),
                        count: group.shares,
                        available: group.availableSeats,
                      });
                      return (
                        <li key={group.category} className={SUPPLY_CHIP} title={label}>
                          <ShareProviderLogo provider={{ providerIdentity: providerCategoryIdentity(group.category, locale) }} size={16} />
                          <span className="font-mono font-semibold tabular-nums text-slate-700" aria-hidden="true">{group.shares}</span>
                          <span className="sr-only">{label}</span>
                        </li>
                      );
                    })}
                  </ul>
                </SupplyBlock>
                <SupplyBlock
                  title={t("providers.detail.clientSupply")}
                  href={detail.inventory.hasClientMarket ? clientMarketHref({ providerId: detail.id }) : undefined}
                  empty={detail.clientSupply.length ? undefined : t("providers.detail.noClientSupply")}
                >
                  <ul className="flex min-w-0 flex-wrap gap-1.5">
                    {detail.clientSupply.map((supply) => {
                      const known = supply.countryCode.length === 2;
                      const name = known ? regionNames?.of(supply.countryCode) || supply.countryCode : supply.countryCode;
                      const label = `${name} · ${t("providers.detail.hostsValue", { idle: supply.idleHosts, total: supply.totalHosts })}`;
                      return (
                        <li key={supply.countryCode} className={SUPPLY_CHIP} title={label}>
                          {known ? <CountryFlag code={supply.countryCode} title={name} /> : <span className="text-slate-500">{name}</span>}
                          <span className="font-mono tabular-nums text-slate-700" aria-hidden="true">
                            <strong className="font-semibold">{supply.idleHosts}</strong>
                            <span className="text-slate-400">/{supply.totalHosts}</span>
                          </span>
                          <span className="sr-only">{label}</span>
                        </li>
                      );
                    })}
                  </ul>
                </SupplyBlock>
              </div>
            ) : null}
          </>
        ) : null}
      </Modal.Body>
    </DialogShell>
  );
}

function RankingMethodDialog({
  open,
  generation,
  onClose,
}: {
  open: boolean;
  generation: MarketProviderRankGeneration | null;
  onClose: () => void;
}) {
  const { locale, t } = useLocaleText();
  const components = generation ? [
    [t("providers.component.serviceQuality"), generation.weights.serviceQuality],
    [t("providers.component.effectiveChoice"), generation.weights.effectiveChoice],
    [t("providers.component.fulfillment"), generation.weights.fulfillment],
    [t("providers.component.supplyBreadth"), generation.weights.supplyBreadth],
  ] as const : [];
  const windows = generation?.windows;
  return (
    <DialogShell open={open} width="narrow" onClose={onClose}>
      <Modal.Header className="border-0 shadow-none">
        <Modal.Heading className="pr-10 text-lg">
          {t("providers.method.title")}
        </Modal.Heading>
      </Modal.Header>
      <Modal.Body className="grid min-h-0 flex-1 content-start gap-6 overflow-y-auto pb-8">
        {!generation ? (
          <div className="flex min-h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            {t("common.loading")}
          </div>
        ) : (
          <>
            <p className="text-sm leading-6 text-muted-foreground">
              {t("providers.method.summary")}
            </p>

            <section className="grid gap-3" aria-labelledby="provider-method-weights">
              <h3 id="provider-method-weights" className="text-sm font-semibold text-foreground">
                {t("providers.method.weights")}
              </h3>
              <dl className="grid grid-cols-2 gap-2">
                {components.map(([label, weight]) => (
                  <div key={label} className="grid gap-2 rounded-lg bg-muted/60 px-3 py-3">
                    <dt className="text-xs text-muted-foreground">{label}</dt>
                    <dd className="font-mono text-lg font-semibold tabular-nums text-foreground">
                      {t("providers.method.weightValue", { weight })}
                    </dd>
                    <span className="h-1 overflow-hidden rounded-full bg-background" aria-hidden="true">
                      <span className="block h-full rounded-full bg-gradient-to-r from-accent to-accent-secondary" style={{ width: `${weight}%` }} />
                    </span>
                  </div>
                ))}
              </dl>
            </section>

            <section className="grid gap-2" aria-labelledby="provider-method-eligibility">
              <h3 id="provider-method-eligibility" className="text-sm font-semibold text-foreground">
                {t("providers.method.eligibility")}
              </h3>
              <p className="text-sm leading-6 text-muted-foreground">
                {t("providers.method.eligibilityText", {
                  buyers: generation.minimumIndependentBuyers,
                  days: generation.minimumObservationDays,
                })}
              </p>
            </section>

            {windows ? (
              <section className="grid gap-2" aria-labelledby="provider-method-windows">
                <h3 id="provider-method-windows" className="text-sm font-semibold text-foreground">
                  {t("providers.method.windows")}
                </h3>
                <ul className="grid list-disc gap-1.5 pl-5 text-sm leading-6 text-muted-foreground">
                  <li>{t("providers.method.window.serviceQuality", { shareDays: windows.shareQualityDays, hostDays: windows.hostQualityDays })}</li>
                  <li>{t("providers.method.window.effectiveChoice", { days: windows.effectiveChoiceDays })}</li>
                  <li>{t("providers.method.window.fulfillment", { days: windows.fulfillmentDays })}</li>
                  <li>{t("providers.method.window.performance", { days: windows.performanceDays })}</li>
                  {generation.refreshIntervalSecs ? (
                    <li>{t("providers.method.refresh", { minutes: Math.round(generation.refreshIntervalSecs / 60) })}</li>
                  ) : null}
                </ul>
              </section>
            ) : null}

            <section className="grid gap-2 rounded-lg bg-muted/60 px-3 py-3" aria-labelledby="provider-method-notes">
              <h3 id="provider-method-notes" className="text-sm font-semibold text-foreground">
                {t("providers.method.notes")}
              </h3>
              <ul className="grid list-disc gap-2 pl-5 text-sm leading-6 text-muted-foreground">
                <li>{t("providers.method.officialNote")}</li>
                <li>{t("providers.method.explorationNote")}</li>
                <li>{t("providers.method.filterNote")}</li>
                <li>{t("providers.method.performanceNote")}</li>
              </ul>
            </section>

            <dl className="grid gap-2 text-xs text-muted-foreground">
              <div className="flex min-w-0 items-baseline justify-between gap-4">
                <dt>{t("providers.method.published")}</dt>
                <dd className="text-right text-foreground">
                  {formatDateTime(generation.publishedAt, locale)}
                </dd>
              </div>
              <div className="flex min-w-0 items-baseline justify-between gap-4">
                <dt>{t("providers.method.version")}</dt>
                <dd className="min-w-0 break-all text-right font-mono text-foreground">
                  {generation.algorithmVersion}
                </dd>
              </div>
            </dl>
          </>
        )}
      </Modal.Body>
    </DialogShell>
  );
}

const PROVIDER_LIST_VIEW_KEY = "market-providers";

export function ProvidersPage() {
  const { locale, t } = useLocaleText();
  const nameOf = useProviderName();
  useMinuteTick();
  const searchParams = useSearchParams();
  const [providerId, setProviderId] = React.useState(() => searchParams.get("provider") || "");
  const [marketFilter, setMarketFilterState] = React.useState(() => providerMarketFilter(searchParams.get("market")));

  // The public ranking needs no account scope; a remembered list renders at
  // once while it is re-read.
  const [providerList, setProviderList] = React.useState<MarketProviderList | null>(
    () => rememberedView<MarketProviderList>(PROVIDER_LIST_VIEW_KEY) ?? null,
  );
  const [providerLoading, setProviderLoading] = React.useState(true);
  const [providerError, setProviderError] = React.useState<ProviderLoadError | null>(null);
  const [detailSnapshot, setDetailSnapshot] = React.useState<{
    actorKey: string;
    value: MarketProviderDetail;
  } | null>(null);
  const [detailLoadingFor, setDetailLoadingFor] = React.useState<string | null>(null);
  const [detailErrorSnapshot, setDetailErrorSnapshot] = React.useState<{
    actorKey: string;
    value: ProviderLoadError;
  } | null>(null);
  const [methodOpen, setMethodOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const listAbortRef = React.useRef<AbortController | null>(null);
  const detail = actorBoundValue(detailSnapshot, providerId);
  const detailError = actorBoundValue(detailErrorSnapshot, providerId) || "";
  const detailLoading = detailLoadingFor === providerId;

  const loadProviders = React.useCallback(async () => {
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    setProviderLoading(true);
    setProviderError(null);
    try {
      const next = await getMarketProviders(controller.signal);
      if (!controller.signal.aborted) {
        setProviderList(next);
        rememberView(PROVIDER_LIST_VIEW_KEY, next);
      }
    } catch (reason) {
      if (!controller.signal.aborted) setProviderError(providerLoadError(reason));
    } finally {
      if (listAbortRef.current === controller) {
        listAbortRef.current = null;
        setProviderLoading(false);
      }
    }
  }, []);

  React.useEffect(() => {
    void loadProviders();
    return () => listAbortRef.current?.abort();
  }, [loadProviders]);

  React.useEffect(() => {
    if (!providerId) {
      setDetailSnapshot(null);
      setDetailErrorSnapshot(null);
      setDetailLoadingFor(null);
      return;
    }
    const controller = new AbortController();
    setDetailSnapshot(null);
    setDetailErrorSnapshot(null);
    setDetailLoadingFor(providerId);
    void getMarketProvider(providerId, controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) {
          setDetailSnapshot({ actorKey: providerId, value: next });
        }
      })
      .catch((reason) => {
        if (!controller.signal.aborted) {
          setDetailErrorSnapshot({ actorKey: providerId, value: providerLoadError(reason) });
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoadingFor(null);
      });
    return () => controller.abort();
  }, [providerId]);

  const updateProviderQuery = React.useCallback((nextProviderId?: string) => {
    setProviderId(nextProviderId || "");
    replaceCurrentSearch((params) => {
      if (nextProviderId) params.set("provider", nextProviderId);
      else params.delete("provider");
    });
  }, []);
  const setMarketFilter = React.useCallback((next: ProviderMarketFilter) => {
    setMarketFilterState(next);
    replaceCurrentSearch((params) => {
      if (next === "all") params.delete("market");
      else params.set("market", next);
    });
  }, []);

  const generation = providerList?.generation ?? null;
  const providers = providerList?.providers;
  const visibleProviders = React.useMemo(
    () => filterMarketProviders(providers ?? [], {
      query,
      market: marketFilter,
      nameOf,
    }),
    [marketFilter, nameOf, providers, query],
  );
  const selectedSummary = providers?.find((provider) => provider.id === providerId);
  const filtersActive = !!query || marketFilter !== "all";
  const noneRanked = !!providers?.length && !providers.some(isFormallyRanked);
  const waiting = providerLoading && !providerList;

  const resetFilters = () => {
    setQuery("");
    setMarketFilterState("all");
    replaceCurrentSearch((params) => {
      params.delete("market");
    });
  };

  return (
    <main className="mx-auto grid w-[calc(100%-2rem)] min-w-0 max-w-7xl gap-4 pb-12">
      <h1 className="sr-only">{t("providers.title")}</h1>

      {generation?.stale ? (
        <div className="flex min-w-0 items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" role="status">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t("providers.generation.stale", { time: formatDateTime(generation.publishedAt, locale) })}</span>
        </div>
      ) : null}
      {providerError && providerList ? (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800" role="alert">
          <span>{t("providers.error.load")}</span>
          <Button variant="ghost" size="sm" className="h-9 whitespace-nowrap" onClick={() => void loadProviders()}>
            {t("common.retry")}
          </Button>
        </div>
      ) : null}

      <section className="grid min-w-0 gap-3" aria-label={t("providers.title")}>
        {/* One toolbar row: search and market on the left, list facts and page actions on the right. */}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <label className="flex h-9 w-48 shrink-0 grow items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 text-sm shadow-sm hover:border-slate-300 focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-[0.55] sm:grow-0">
            <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label={t("providers.search.label")}
              placeholder={t("providers.search.placeholder")}
              disabled={waiting}
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-slate-400 disabled:cursor-not-allowed"
            />
            {query ? (
              <button
                type="button"
                aria-label={t("common.reset")}
                className="rounded active:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                onClick={() => setQuery("")}
              >
                <X className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
              </button>
            ) : null}
          </label>
          <SegmentedControl
            value={marketFilter}
            onChange={setMarketFilter}
            ariaLabel={t("providers.market.label")}
            size="md"
            disabled={waiting}
            items={[
              { id: "all", label: t("providers.market.all") },
              { id: "share", label: t("providers.market.share") },
              { id: "client", label: t("providers.market.client") },
            ]}
          />
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1">
            <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-slate-500">
              {providerList ? (
                <span className="inline-flex items-center gap-1">
                  {t("providers.results", { count: visibleProviders.length })}
                  {noneRanked && generation ? (
                    <InfoHint label={t("providers.noRanked.label")}>
                      {t("providers.noRanked.hint", {
                        buyers: generation.minimumIndependentBuyers,
                        days: generation.minimumObservationDays,
                      })}
                    </InfoHint>
                  ) : null}
                </span>
              ) : null}
              {generation ? (
                <span className="inline-flex items-center gap-1 whitespace-nowrap" title={formatDateTime(generation.publishedAt, locale)}>
                  <Clock className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                  {t("providers.updatedAt", { time: formatRelativeTime(generation.publishedAt, locale) })}
                </span>
              ) : null}
            </span>
            <span className="flex shrink-0 items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                className="h-9 gap-1.5 whitespace-nowrap px-2.5 text-xs"
                isDisabled={!providerList}
                onClick={() => setMethodOpen(true)}
              >
                <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
                {t("providers.method.open")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-9 gap-1.5 whitespace-nowrap px-2.5 text-xs"
                isDisabled={providerLoading}
                onClick={() => void loadProviders()}
              >
                {providerLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
                {t("common.reload")}
              </Button>
            </span>
          </div>
        </div>

        <div className="min-w-0 overflow-hidden rounded-xl border border-border bg-card shadow-[0_1px_3px_rgba(0,0,0,0.06)]" aria-busy={providerLoading}>
          {waiting ? <LoadingRows /> : null}
          {providerError && !providerList ? (
            providerError === "notReady" ? (
              <StatePanel
                icon={Clock}
                title={t("providers.notReady.title")}
                body={t("providers.notReady.body")}
                action={(
                  <Button variant="outline" size="sm" className="mt-2 min-h-11 whitespace-nowrap" onClick={() => void loadProviders()}>
                    {t("common.reload")}
                  </Button>
                )}
              />
            ) : (
              <StatePanel
                icon={AlertTriangle}
                tone="danger"
                title={t("providers.error.load")}
                action={(
                  <Button variant="outline" size="sm" className="mt-2 min-h-11 whitespace-nowrap" onClick={() => void loadProviders()}>
                    {t("common.retry")}
                  </Button>
                )}
              />
            )
          ) : null}
          {providerList && generation && visibleProviders.length === 0 ? (
            <StatePanel
              icon={Search}
              title={filtersActive ? t("providers.empty.filtered") : t("providers.empty.all")}
              action={filtersActive ? (
                <Button variant="ghost" size="sm" className="mt-2 min-h-11 whitespace-nowrap" onClick={resetFilters}>
                  {t("providers.filters.clear")}
                </Button>
              ) : undefined}
            />
          ) : null}
          {generation ? visibleProviders.map((provider, index) => (
            <div key={provider.id} className={index ? "border-t border-border/60" : undefined}>
              <ProviderRankRow provider={provider} generation={generation} onOpen={updateProviderQuery} />
            </div>
          )) : null}
        </div>
      </section>

      <ProviderDetailDialog
        providerId={providerId}
        summary={selectedSummary}
        generation={generation}
        detail={detail}
        loading={detailLoading}
        error={detailError}
        onClose={() => updateProviderQuery()}
      />

      <RankingMethodDialog
        open={methodOpen}
        generation={generation}
        onClose={() => setMethodOpen(false)}
      />
    </main>
  );
}
