"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Button, toast } from "@heroui/react";
import { RefreshCw } from "lucide-react";
import { useAuth } from "@/components/auth/auth-provider";
import { SegmentedControl } from "@/components/common/segmented-control";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { ClientTerminationDialog } from "@/components/market/client-termination-dialog";
import { useClientTerminationWorkspace } from "@/components/market/use-client-termination-workspace";
import { ApiError } from "@/lib/api";
import { getClientSellerSummary, getCurrentClientSellerItems, type ClientSellerSummary } from "@/lib/client-seller-summary";
import { clientMarketTenantHref } from "@/lib/dashboard-nav";
import {
  getOnlineListings,
  getOwnedOnlineListings,
  onlineMarketError,
  type OnlineListing,
  type OnlineSellerItem,
} from "@/lib/online-client-market";
import { replaceCurrentSearch } from "@/lib/url-search";
import { useMarketTabPreference } from "@/lib/use-market-tab-preference";
import { useClientCheckout } from "./client-checkout";
import { clientMarketWorkspaceFromQuery, type ClientMarketWorkspace } from "./host-utils";
import { ClientRentalAuditPanel } from "./rental-audit-panel";
import { SellerWorkspace } from "./seller-workspace";
import { ShopCatalog } from "./shop-catalog";

const LISTING_POLL_MS = 15_000;

type SellerInventory = { listings: OnlineListing[]; items: OnlineSellerItem[] };

export function OnlineClientMarket() {
  const { session, loading } = useAuth();
  const { remembered, remember, hydrated } = useMarketTabPreference("client");
  if (loading || !hydrated) return null;
  const actor = session?.authenticated ? session.user?.id : undefined;
  return (
    <OnlineMarketView
      key={actor || "guest"}
      actor={actor}
      canAudit={!!actor && session?.canAuditClientMarket === true}
      rememberedWorkspace={remembered}
      rememberWorkspace={remember}
    />
  );
}

function OnlineMarketView({
  actor,
  canAudit,
  rememberedWorkspace,
  rememberWorkspace,
}: {
  actor?: string;
  canAudit: boolean;
  rememberedWorkspace: ClientMarketWorkspace | null;
  rememberWorkspace: (next: ClientMarketWorkspace) => void;
}) {
  const { t } = useLocaleText();
  const router = useRouter();
  const incomingQuery = useSearchParams().toString();
  const [localQuery, setLocalQuery] = React.useState<{ source: string; value: string } | null>(null);
  const query = localQuery?.source === incomingQuery ? localQuery.value : incomingQuery;
  const params = new URLSearchParams(query);
  const authenticated = Boolean(actor);
  const [catalog, setCatalog] = React.useState<OnlineListing[] | null>(null);
  const [inventory, setInventory] = React.useState<SellerInventory | null>(null);
  const [sellerSummary, setSellerSummary] = React.useState<ClientSellerSummary | null>(null);
  const [summaryFailed, setSummaryFailed] = React.useState(false);
  const [reloadVersion, setReloadVersion] = React.useState(0);
  const [loadError, setLoadError] = React.useState<{ view: ClientMarketWorkspace; message: string } | null>(null);
  const [loadingView, setLoadingView] = React.useState<ClientMarketWorkspace | null>(null);
  const [auditRevision, setAuditRevision] = React.useState(0);
  const reload = React.useCallback(() => setReloadVersion((version) => version + 1), []);

  const explicitDestination = ["view", "tab", "provider", "focus", "add", "installation", "country", "continent", "q", "terminationId"].some((name) => params.has(name));
  const requested = explicitDestination
    ? clientMarketWorkspaceFromQuery(params.get("view"), params.get("tab"))
    : rememberedWorkspace ?? "catalog";
  const showSelling = authenticated && (sellerSummary?.canSell === true || sellerSummary === null && requested === "selling");
  const view = (requested === "selling" && showSelling) || (requested === "audit" && canAudit) ? requested : "catalog";
  const providerId = params.get("provider");
  const focusId = params.get("focus");
  const addOpen = params.get("add") === "1";
  const terminationId = authenticated ? params.get("terminationId") : null;
  const updateSearch = React.useCallback((update: (params: URLSearchParams) => void) => {
    replaceCurrentSearch((next) => {
      next.set("view", view);
      update(next);
      setLocalQuery({ source: incomingQuery, value: next.toString() });
    });
  }, [incomingQuery, view]);

  React.useEffect(() => {
    if (!authenticated) return;
    const controller = new AbortController();
    void getClientSellerSummary(controller.signal)
      .then((summary) => {
        if (controller.signal.aborted) return;
        setSellerSummary(summary);
        setSummaryFailed(false);
      })
      .catch((cause) => {
        if (controller.signal.aborted) return;
        if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) setSellerSummary(null);
        setSummaryFailed(true);
      });
    return () => controller.abort();
  }, [authenticated, reloadVersion]);

  React.useEffect(() => {
    if (view === "audit") return;
    const controller = new AbortController();
    let busy = false;
    let timer: number | undefined;

    async function read() {
      if (controller.signal.aborted || busy || document.visibilityState !== "visible") return;
      window.clearTimeout(timer);
      busy = true;
      setLoadingView(view);
      try {
        if (view === "catalog") {
          const { listings } = await getOnlineListings(controller.signal);
          if (!controller.signal.aborted) setCatalog(listings);
        } else {
          const [owned, items] = await Promise.all([
            getOwnedOnlineListings(controller.signal),
            getCurrentClientSellerItems({ signal: controller.signal }),
          ]);
          if (!controller.signal.aborted) setInventory({ listings: owned.listings, items });
        }
        if (!controller.signal.aborted) setLoadError(null);
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) {
          if (view === "selling") setInventory(null);
          else setCatalog(null);
        }
        setLoadError({ view, message: onlineMarketError(cause, t) });
      } finally {
        busy = false;
        if (!controller.signal.aborted) {
          setLoadingView(null);
          if (document.visibilityState === "visible") timer = window.setTimeout(read, LISTING_POLL_MS);
        }
      }
    }

    void read();
    document.addEventListener("visibilitychange", read);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", read);
    };
  }, [reloadVersion, t, view]);

  const terminationWork = useClientTerminationWorkspace(view === "audit" ? undefined : actor);
  const terminations = React.useMemo(
    () => new Map(terminationWork.workspace?.hosts.map((host) => [host.hostId, host])),
    [terminationWork.workspace],
  );
  const openTermination = React.useCallback((id: string) => updateSearch((next) => next.set("terminationId", id)), [updateSearch]);
  const closeTermination = () => updateSearch((next) => next.delete("terminationId"));

  const sellerFocus = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (view !== "selling" || !focusId) {
      sellerFocus.current = null;
      return;
    }
    if (focusId === sellerFocus.current) return;
    const card = document.getElementById(`market-client-${focusId}`);
    if (card) {
      sellerFocus.current = focusId;
      card.focus();
    }
  }, [focusId, inventory, view]);

  function selectWorkspace(next: ClientMarketWorkspace) {
    rememberWorkspace(next);
    updateSearch((search) => {
      search.set("view", next);
      for (const key of ["tab", "provider", "focus", "add", "installation"]) search.delete(key);
    });
  }

  const checkout = useClientCheckout({
    listings: catalog ?? [],
    authenticated,
    onReceipt: (id, state) => {
      toast.success(t(state === "starting" ? "clientMarket.mine.orderOpening" : "clientMarket.mine.ordered"));
      router.push(clientMarketTenantHref(id));
    },
  });
  const shopListings = React.useMemo(
    () => (catalog ?? []).filter((listing) => !providerId || listing.providerId === providerId),
    [catalog, providerId],
  );
  const workspaceItems = [
    { id: "catalog" as const, label: t("market.tab.catalog") },
    ...(showSelling ? [{ id: "selling" as const, label: t("market.tab.selling") }] : []),
    ...(canAudit ? [{ id: "audit" as const, label: t("market.tab.audit") }] : []),
  ];
  const viewError = loadError?.view === view ? loadError.message : "";

  return (
    <section className="grid min-w-0 gap-5" aria-label={t("online.supply")}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        {authenticated ? (
          <SegmentedControl value={view} onChange={selectWorkspace} ariaLabel={t("clientMarket.shop.workspaceLabel")} size="sm" items={workspaceItems} />
        ) : (
          <h2 className="text-sm font-semibold text-foreground">{t("clientMarket.shop.catalog")}</h2>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {authenticated ? (
            <Link href={clientMarketTenantHref()} className="inline-flex h-9 items-center rounded-lg px-2.5 text-xs font-medium text-accent hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
              {t("clientMarket.shop.myRentals")}
            </Link>
          ) : null}
          {view !== "audit" ? (
            <Button isIconOnly size="sm" variant="ghost" className="h-9" aria-label={t("common.reload")} isDisabled={loadingView === view} onPress={reload}>
              <RefreshCw className={loadingView === view ? "size-4 animate-spin motion-reduce:animate-none" : "size-4"} aria-hidden />
            </Button>
          ) : null}
        </div>
      </div>
      {view !== "audit" ? checkout.pendingBanner : null}
      {viewError || (view === "selling" && summaryFailed && sellerSummary === null) ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          {viewError || t("clientMarket.shop.sellerUnavailable")}
          <Button size="sm" variant="ghost" className="h-9" onPress={reload}>{t("common.retry")}</Button>
        </div>
      ) : null}
      {view === "audit" ? (
        <ClientRentalAuditPanel onTerminationOpen={openTermination} revision={auditRevision} />
      ) : view === "selling" ? (
        inventory || !viewError ? <SellerWorkspace
          listings={inventory?.listings ?? []}
          items={inventory?.items ?? []}
          loaded={inventory !== null}
          addOpen={addOpen}
          initialInstallation={params.get("installation")}
          onAddOpen={() => updateSearch((next) => next.set("add", "1"))}
          onAddClose={() => updateSearch((next) => {
            next.delete("add");
            next.delete("installation");
          })}
          onChanged={reload}
          revision={reloadVersion}
          terminations={terminations}
          onTerminationOpen={openTermination}
        /> : null
      ) : catalog || !viewError ? (
        <ShopCatalog
          listings={shopListings}
          loaded={catalog !== null}
          authenticated={authenticated}
          busy={checkout.busy}
          onRent={checkout.open}
          terminations={terminations}
          onTerminationOpen={openTermination}
          focusId={focusId}
          searchParams={params}
          updateSearch={updateSearch}
          providerNotice={providerId ? (
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg bg-muted px-3 py-1.5 text-sm">
              <span>{t("providers.marketFilter.client")}</span>
              <Button size="sm" variant="ghost" className="h-9" onPress={() => updateSearch((next) => next.delete("provider"))}>
                {t("providers.marketFilter.clear")}
              </Button>
            </div>
          ) : null}
        />
      ) : null}
      {view !== "audit" && terminationWork.error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-danger">
          {t("clientTermination.workspaceUnavailable")}
          <Button size="sm" variant="ghost" className="h-9" onPress={() => void terminationWork.refresh(true)}>{t("common.retry")}</Button>
        </div>
      ) : null}
      <ClientTerminationDialog terminationId={terminationId} onClose={closeTermination} onChanged={() => {
        setAuditRevision((version) => version + 1);
        if (view !== "audit") void terminationWork.refresh(true);
      }} />
      {checkout.dialog}
    </section>
  );
}
