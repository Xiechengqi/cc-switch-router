"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Alert, Button } from "@heroui/react";
import { Loader2, RefreshCw } from "lucide-react";
import { useAuth } from "@/components/auth/auth-provider";
import { SegmentedControl } from "@/components/common/segmented-control";
import { ShareMarketBuyerCatalog } from "@/components/dashboard/share-market/buyer-catalog";
import { shareMarketMutationError } from "@/components/dashboard/share-market/market-utils";
import { ShareMarketOwnerWorkspace } from "@/components/dashboard/share-market/owner-workspace";
import { ShareRentalAuditPanel } from "@/components/dashboard/share-market/rental-audit-panel";
import { ShareTerminationDialog } from "@/components/market/share-termination-dialog";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { ApiError, getShareMarketCatalog, getShareMarketOwnedListings, getShareMarketSellerSummary, getShareRentalOrderStatus } from "@/lib/api";
import { rememberView, useRememberedView } from "@/lib/cached-resource";
import { shareMarketTenantHref } from "@/lib/dashboard-nav";
import type { ShareMarketCatalog, ShareMarketListing } from "@/lib/types";
import { replaceCurrentSearch } from "@/lib/url-search";
import { useLoginContextKey } from "@/lib/use-login-context";
import { useMarketTabPreference } from "@/lib/use-market-tab-preference";

type Workspace = "catalog" | "selling" | "audit";
const SHARE_MARKET_POLL_MS = 15_000;

export function ShareMarketWorkspace() {
  const { session, loading } = useAuth();
  const loginContext = useLoginContextKey();
  const { remembered, remember, hydrated } = useMarketTabPreference("share");
  const authed = !!session?.authenticated;
  const actor = JSON.stringify([authed, session?.user?.id ?? session?.user?.email, loginContext]);
  if (loading || !hydrated) return <MarketLoading />;
  return (
    <ShareMarketView
      key={actor}
      actor={actor}
      authed={authed}
      canAudit={authed && session?.canAuditClientMarket === true}
      remembered={remembered}
      remember={remember}
    />
  );
}

function MarketLoading() {
  const { t } = useLocaleText();
  return (
    <div role="status" className="flex min-h-48 items-center justify-center gap-2 text-sm text-slate-500">
      <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
      {t("shareMarket.loading")}
    </div>
  );
}

function ShareMarketView({ actor, authed, canAudit, remembered, remember }: {
  actor: string;
  authed: boolean;
  canAudit: boolean;
  remembered: Workspace | null;
  remember: (workspace: Workspace) => void;
}) {
  const { t } = useLocaleText();
  const router = useRouter();
  const search = useSearchParams();
  const query = search.toString();
  const explicitView = search.get("view") || search.get("tab");
  const [selection, setSelection] = React.useState<{ query: string; workspace: Workspace } | null>(null);
  const [clearedProviderQuery, setClearedProviderQuery] = React.useState<string | null>(null);
  const localSelection = selection?.query === query ? selection.workspace : undefined;
  const focus = localSelection ? undefined : search.get("focus") || undefined;
  const provider = localSelection || clearedProviderQuery === query ? undefined : search.get("provider") || undefined;
  const legacyRentals = !localSelection && (explicitView === "rentals" || explicitView === "rented");
  const requested = localSelection ?? (explicitView === "selling" || explicitView === "mine"
    ? "selling"
    : explicitView === "audit" ? "audit"
      : explicitView || focus || provider || search.has("terminationId") ? "catalog" : remembered ?? "catalog");

  const catalogKey = `share-market:catalog:${actor}`;
  const sellingKey = `share-market:selling:${actor}`;
  const { remembered: cachedCatalog } = useRememberedView<ShareMarketCatalog>(catalogKey);
  const { remembered: cachedListings } = useRememberedView<ShareMarketListing[]>(sellingKey);
  const [catalog, setCatalog] = React.useState(cachedCatalog);
  const [ownedListings, setOwnedListings] = React.useState(cachedListings);
  const [canSell, setCanSell] = React.useState<boolean | null>(null);
  const showSelling = authed && (canSell ?? requested === "selling");
  const workspace: Workspace = !authed || (requested === "audit" && !canAudit) || (requested === "selling" && !showSelling)
    ? "catalog"
    : requested;

  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [pausePolling, setPausePolling] = React.useState(false);
  const [openedTermination, setOpenedTermination] = React.useState<string | null>(null);
  const [closedTermination, setClosedTermination] = React.useState<string | null>(null);
  const [auditRevision, setAuditRevision] = React.useState(0);
  const [summaryRefresh, refreshSummary] = React.useReducer((value: number) => value + 1, 0);
  const [legacyRetry, retryLegacy] = React.useReducer((value: number) => value + 1, 0);
  const [legacyError, setLegacyError] = React.useState("");
  const request = React.useRef<AbortController | null>(null);
  const terminationId = search.get("terminationId");
  const linkedTermination = openedTermination ?? (terminationId !== closedTermination ? terminationId : null);

  React.useEffect(() => {
    if (!legacyRentals || !authed) return;
    const controller = new AbortController();
    setLegacyError("");
    const lookup = focus ? getShareRentalOrderStatus(focus, controller.signal, true) : Promise.resolve(undefined);
    void lookup.then((receipt) => {
      if (!controller.signal.aborted) router.replace(shareMarketTenantHref(receipt?.subscriptionId));
    }).catch((reason) => {
      if (!controller.signal.aborted) {
        if (reason instanceof ApiError && reason.status === 404) router.replace(shareMarketTenantHref());
        else setLegacyError(shareMarketMutationError(reason, t));
      }
    });
    return () => controller.abort();
  }, [authed, focus, legacyRentals, legacyRetry, router, t]);

  const needsSummary = authed && workspace !== "audit" && !legacyRentals;
  React.useEffect(() => {
    if (!needsSummary) return;
    const controller = new AbortController();
    void getShareMarketSellerSummary(controller.signal).then((summary) => {
      if (!controller.signal.aborted) setCanSell(summary.canSell);
    }).catch(() => undefined);
    return () => controller.abort();
  }, [needsSummary, summaryRefresh]);

  const load = React.useCallback(async (background = false) => {
    if (workspace === "audit" || legacyRentals) return;
    if (background && request.current) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    if (!background) setError("");
    try {
      if (workspace === "selling") {
        const { listings } = await getShareMarketOwnedListings(controller.signal);
        if (controller.signal.aborted) return;
        setOwnedListings(listings);
        rememberView(sellingKey, listings);
      } else {
        const next = await getShareMarketCatalog(controller.signal);
        if (controller.signal.aborted) return;
        setCatalog(next);
        rememberView(catalogKey, next);
      }
      setError("");
    } catch (reason) {
      if (!controller.signal.aborted && !background) setError(shareMarketMutationError(reason, t));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }, [catalogKey, legacyRentals, sellingKey, t, workspace]);

  React.useEffect(() => {
    void load();
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [load]);

  React.useEffect(() => {
    if (workspace === "audit" || legacyRentals || pausePolling) return;
    const refresh = () => {
      if (document.visibilityState === "visible") void load(true);
    };
    const timer = window.setInterval(refresh, SHARE_MARKET_POLL_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [legacyRentals, load, pausePolling, workspace]);

  const setWorkspace = (next: Workspace) => {
    if (next === workspace) return;
    remember(next);
    setSelection({ query, workspace: next });
    replaceCurrentSearch((params) => {
      params.set("view", next);
      params.delete("tab");
      params.delete("focus");
      params.delete("provider");
    });
  };
  const onChanged = React.useCallback(() => load(), [load]);
  const items = [
    { id: "catalog" as const, label: t("market.tab.catalog") },
    ...(showSelling ? [{ id: "selling" as const, label: t("market.tab.selling") }] : []),
    ...(canAudit ? [{ id: "audit" as const, label: t("market.tab.audit") }] : []),
  ];

  if (legacyRentals) {
    if (!authed) {
      return (
        <div className="mx-auto grid max-w-sm justify-items-center gap-3 py-12">
          <Button variant="primary" onPress={() => window.dispatchEvent(new Event("router-open-login"))}>{t("nav.login")}</Button>
        </div>
      );
    }
    if (legacyError) {
      return (
        <div className="mx-auto grid max-w-xl gap-3 py-12">
          <Alert status="danger">{legacyError}</Alert>
          <Button variant="outline" className="h-9 justify-self-start" onPress={retryLegacy}>{t("common.reload")}</Button>
        </div>
      );
    }
    return <MarketLoading />;
  }

  return (
    <main className="mx-auto grid w-full max-w-7xl gap-5 px-1 pb-10">
      <h1 className="sr-only">{t("shareMarket.title")}</h1>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        {authed ? (
          <SegmentedControl value={workspace} onChange={setWorkspace} ariaLabel={t("shareMarket.workspace.label")} size="sm" items={items} />
        ) : (
          <h2 className="text-sm font-semibold text-slate-900">{t("shareMarket.workspace.catalog")}</h2>
        )}
        {workspace !== "audit" ? (
          <div className="ml-auto flex items-center gap-2">
            {authed ? <Link href={shareMarketTenantHref()} className="button button--outline h-9 whitespace-nowrap">{t("shareMarket.catalog.rentalsLink")}</Link> : null}
            <Button isIconOnly variant="ghost" className="h-9" aria-label={t("common.reload")} isDisabled={busy} onPress={() => {
              refreshSummary();
              void load();
            }}>
              <RefreshCw className={busy ? "size-4 animate-spin motion-reduce:animate-none" : "size-4"} aria-hidden />
            </Button>
          </div>
        ) : null}
      </div>

      {error && workspace !== "audit" ? <Alert status="danger">{error}</Alert> : null}
      {workspace === "catalog" && !catalog && !error ? <MarketLoading /> : null}
      {workspace === "catalog" && catalog ? (
        <ShareMarketBuyerCatalog
          key={provider ?? "all"}
          catalog={catalog}
          authed={authed}
          focusedShareId={focus}
          marketProviderId={provider}
          onClearMarketProvider={() => {
            setClearedProviderQuery(query);
            replaceCurrentSearch((params) => {
              params.set("view", "catalog");
              params.delete("provider");
            });
          }}
          onChanged={onChanged}
          onInteractionChange={setPausePolling}
          onSwitchSelling={showSelling ? () => setWorkspace("selling") : undefined}
        />
      ) : null}
      {workspace === "selling" ? (
        <ShareMarketOwnerWorkspace
          listings={ownedListings ?? []}
          loading={!ownedListings && !error}
          focusedShareId={focus}
          onChanged={onChanged}
          onInteractionChange={setPausePolling}
          showHeading={false}
        />
      ) : null}
      {workspace === "audit" ? <ShareRentalAuditPanel onTerminationOpen={setOpenedTermination} revision={auditRevision} /> : null}
      <ShareTerminationDialog
        selection={authed && linkedTermination ? { id: linkedTermination } : null}
        onClose={() => {
          setOpenedTermination(null);
          setClosedTermination(terminationId);
          replaceCurrentSearch((params) => params.delete("terminationId"));
        }}
        onChanged={() => {
          setAuditRevision((value) => value + 1);
          void load();
        }}
      />
    </main>
  );
}
