"use client";
/*
 * The seller's side of the Client market: Clients listed for rent, Clients
 * rented out now, and past rentals. From here a seller changes terms, pauses
 * new orders, unlists, or reclaims a rented Client.
 *
 * With `installationId` it shows only that Client's listing and current
 * rental, without the toolbar or history: the Client card's "Manage rental"
 * dialog on the home board.
 */
import * as React from "react";
import { Alert, Button, Modal, toast } from "@heroui/react";
import { ClockAlert, Pause, PencilLine, Play, RotateCcw, Undo2 } from "lucide-react";
import { ExpandableRecordTable, RecordDetailList, type RecordTableColumn } from "@/components/common/expandable-record-table";
import { MarketPagination } from "@/components/dashboard/share-market/market-pagination";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { ViolationBadge } from "@/components/dashboard/violation-badge";
import { ClientOnlineHeatmap } from "@/components/dashboard/client-online-heatmap";
import { ClientTerminationHostAction } from "@/components/market/client-termination-host-action";
import type { ClientTerminationHostSummary } from "@/lib/client-termination";
import type { MessageKey } from "@/lib/i18n";
import { getClientSellerHistory, matchesClientSellerItem, type ClientSellerHistoryPage } from "@/lib/client-seller-summary";
import { formatUsdMoney } from "@/lib/market-money";
import {
  cancelOnlineReclaim,
  clientDisplayName,
  onlineMarketError,
  onlineRequest,
  setOnlineListingPaused,
  type OnlineListing,
  type OnlineListingSyncStatus,
  type OnlineSellerItem,
} from "@/lib/online-client-market";
import { ClientListingAddDialog } from "./client-listing-add-dialog";
import { ClientListingEditDialog } from "./client-listing-terms";
import { ClientReclaimDialog, type ClientReclaimTarget } from "./client-reclaim-dialog";
import { endReasonKey, onlineStatusKey } from "./host-utils";
import { ONLINE_CLIENT_CARD_GRID_CLASS, OnlineClientCard, OnlineSellingToolbar, useBilledTime } from "./online-shop";
import { formatWalletUnits } from "@/lib/market-wallet-money";

const NO_TERMINATIONS: ReadonlyMap<string, ClientTerminationHostSummary> = new Map();
const ATTENTION_STATES = new Set(["offline", "locking", "unlocking", "starting", "ending", "cleaning", "upgrade_required", "unavailable"]);

function probeKey(code: string): MessageKey {
  switch (code) {
    case "tunnel_offline":
      return "online.routerDisconnected";
    case "upgrading":
      return "online.upgrading";
    case "switching":
      return "lease.switching";
    case "awaiting_receipt":
      return "lease.awaiting";
    case "status_mismatch":
      return "lease.mismatch";
    default:
      return "lease.controlUnavailable";
  }
}

const sellerItemRented = (item: OnlineSellerItem) =>
  item.state !== "released" && (item.startedAt != null || !!item.tenantEmail);

function ListingSyncDetail({ installationId, revision }: { installationId: string; revision?: number }) {
  const { t } = useLocaleText();
  const [status, setStatus] = React.useState<OnlineListingSyncStatus | null>(null);
  React.useEffect(() => {
    const abort = new AbortController();
    const load = async () => {
      try {
        const next = await onlineRequest<OnlineListingSyncStatus>(`installations/${encodeURIComponent(installationId)}/listing`, "GET", undefined, abort.signal);
        if (!abort.signal.aborted) setStatus(next);
      } catch {
        if (!abort.signal.aborted) setStatus(null);
      }
    };
    void load();
    return () => abort.abort();
  }, [installationId, revision]);
  if (!status || status.state !== "unlisted" || status.hostSyncState === "confirmed") return null;
  return <p role="status" className="text-xs text-muted-foreground">{t(status.hostSyncState === "after_rental" ? "online.hostSyncAfterRental" : status.hostSyncState === "waiting_reconnect" ? "online.hostSyncWaiting" : "online.hostSyncPending")}</p>;
}

function SellerOnlineCalendar({ installationId }: { installationId: string }) {
  const { t } = useLocaleText();
  const [open, setOpen] = React.useState(false);
  return (
    <details className="min-w-0" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="flex min-h-9 cursor-pointer items-center rounded-md text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        {t("dashboard.clientOnlineCalendar.title")}
      </summary>
      {open ? <ClientOnlineHeatmap installationId={installationId} /> : null}
    </details>
  );
}

export function SellerWorkspace({
  listings,
  items,
  loaded,
  addOpen,
  initialInstallation,
  onAddOpen,
  onAddClose,
  onChanged,
  revision = 0,
  terminations = NO_TERMINATIONS,
  onTerminationOpen,
  installationId,
}: {
  listings: OnlineListing[];
  items: OnlineSellerItem[];
  loaded: boolean;
  addOpen: boolean;
  initialInstallation: string | null;
  onAddOpen: () => void;
  onAddClose: () => void;
  onChanged: () => void;
  revision?: number;
  terminations?: ReadonlyMap<string, ClientTerminationHostSummary>;
  onTerminationOpen: (id: string) => void;
  /** Show only this Client, for the board's "Manage rental" dialog. */
  installationId?: string;
}) {
  const { locale, t } = useLocaleText();
  const [query, setQuery] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [unlisting, setUnlisting] = React.useState<{ installationId: string; name: string } | null>(null);
  const [editing, setEditing] = React.useState<OnlineListing | null>(null);
  const [reclaiming, setReclaiming] = React.useState<ClientReclaimTarget | null>(null);
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [historyPage, setHistoryPage] = React.useState(1);
  const [historyRetry, setHistoryRetry] = React.useState(0);
  const [historyRead, setHistoryRead] = React.useState<{ key: string; page?: ClientSellerHistoryPage } | null>(null);
  const listingById = React.useMemo(() => new Map(listings.map((item) => [item.installationId, item])), [listings]);
  const search = query.trim();
  const historyKey = JSON.stringify([search, historyPage, revision, historyRetry]);
  const history = historyRead?.key === historyKey ? historyRead : null;
  React.useEffect(() => {
    if (installationId || !historyOpen) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void getClientSellerHistory(historyPage, search, controller.signal)
        .then((page) => {
          if (!controller.signal.aborted) setHistoryRead({ key: historyKey, page });
        })
        .catch(() => {
          if (!controller.signal.aborted) setHistoryRead({ key: historyKey });
        });
    }, search ? 250 : 0);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [historyKey, historyOpen, historyPage, installationId, search]);

  const cardGrid = installationId ? "grid min-w-0 grid-cols-1 gap-3" : ONLINE_CLIENT_CARD_GRID_CLASS;
  const scoped = items.filter((item) => item.state !== "released" && (!installationId || item.listingId === installationId));
  const attention = (item: OnlineSellerItem) => item.hostSyncPending || item.reclaimEffectiveAt != null || ATTENTION_STATES.has(item.state);
  const shown = scoped.filter((item) => matchesClientSellerItem(item, search));
  const visibleAttention = shown.filter(attention);
  const visibleListed = shown.filter((item) => !attention(item) && !sellerItemRented(item));
  const visibleRented = shown.filter((item) => !attention(item) && sellerItemRented(item));
  const price = (minor: number) => (minor ? formatUsdMoney(minor, locale) + t("online.perMonth") : t("online.free"));
  const date = (sec: number | null | undefined) =>
    sec ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(sec * 1000)) : "—";
  const nameOf = (item: OnlineSellerItem) => clientDisplayName(item);

  async function action(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
      onChanged();
    } catch (cause) {
      setError(onlineMarketError(cause, t));
    } finally {
      setBusy(false);
    }
  }
  const billedTime = useBilledTime();
  const billed = (item: OnlineSellerItem) => {
    const line = billedTime(item);
    return line ? <span>{line}</span> : null;
  };
  const income = (item: OnlineSellerItem) =>
    item.incomeUnits != null ? formatWalletUnits(item.incomeUnits, "$", locale) : item.cyclePriceMinor ? "—" : formatUsdMoney(0, locale);
  const editButton = (listing: OnlineListing | undefined) =>
    listing?.state === "listed" ? (
      <Button size="sm" variant="outline" className="h-9" isDisabled={busy} onPress={() => setEditing(listing)}>
        <PencilLine className="size-3.5" aria-hidden />
        {t("clientMarket.edit.action")}
      </Button>
    ) : null;
  const pauseButton = (item: OnlineSellerItem, listing: OnlineListing | undefined) =>
    listing?.state === "listed" && item.listingId ? (
      <Button
        size="sm"
        variant="outline"
        className="h-9"
        isDisabled={busy}
        onPress={() =>
          void action(async () => {
            await setOnlineListingPaused(listing.installationId, !item.paused);
            toast.success(t(item.paused ? "clientMarket.pause.resumed" : "clientMarket.pause.paused"));
          })
        }
      >
        {item.paused ? <Play className="size-3.5" aria-hidden /> : <Pause className="size-3.5" aria-hidden />}
        {t(item.paused ? "clientMarket.pause.resume" : "clientMarket.pause.pause")}
      </Button>
    ) : null;

  const historyColumns: RecordTableColumn<OnlineSellerItem>[] = [
    {
      id: "client",
      header: t("online.clientColumn"),
      cell: (row) => (
        <div className="grid min-w-0 gap-0.5">
          <span className="truncate font-medium" title={nameOf(row)}>{nameOf(row)}</span>
          <span className="flex min-w-0 items-center gap-1.5 md:hidden">
            <span className="truncate text-xs text-muted-foreground">{row.tenantEmail || "—"}</span>
            <ViolationBadge count={row.violations30d} />
          </span>
        </div>
      ),
    },
    {
      id: "tenant",
      header: t("clientMarket.seller.tenant"),
      minWidth: "md",
      cell: (row) => (
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-muted-foreground" title={row.tenantEmail || undefined}>{row.tenantEmail || "—"}</span>
          <ViolationBadge count={row.violations30d} />
        </span>
      ),
    },
    {
      id: "ended",
      header: t("rentalAudit.ended"),
      minWidth: "lg",
      className: "w-40",
      cell: (row) => <span className="text-muted-foreground">{date(row.endedAt)}</span>,
    },
    {
      id: "reason",
      header: t("clientRentals.reason"),
      minWidth: "md",
      className: "w-40",
      cell: (row) => <span className="block truncate">{row.endReason ? t(endReasonKey(row.endReason)) : "—"}</span>,
    },
    {
      id: "income",
      header: t("clientMarket.seller.income"),
      className: "w-24 sm:w-28",
      cell: (row) => <span className="block truncate tabular-nums">{income(row)}</span>,
    },
  ];

  const renderCard = (item: OnlineSellerItem) => {
    const listing = item.listingId ? listingById.get(item.listingId) : undefined;
    const rented = sellerItemRented(item);
    const pendingReclaim = item.reclaimEffectiveAt != null && ["starting", "active"].includes(item.state);
    const cancellable = pendingReclaim && (item.reclaimEffectiveAt ?? 0) * 1000 > Date.now();
    const retrying = !rented && (item.syncRetryAvailable ?? (item.state === "locking" || item.state === "unlocking"));
    const status = pendingReclaim
      ? t("clientMarket.reclaim.scheduledShort", { date: date(item.reclaimEffectiveAt) })
      : !rented && item.hostSyncPending
        ? t("online.hostSyncPending")
        : t(!rented && item.paused ? "online.paused" : onlineStatusKey(item.state));
    const unlist = item.listingId && item.state !== "unlisted" && listing?.state !== "unlisted" && !item.hostSyncPending ? (
      <Button size="sm" variant={item.state === "offline" ? "outline" : "ghost"} className="h-9"
        isDisabled={busy} onPress={() => setUnlisting({ installationId: item.listingId!, name: nameOf(item) })}>{t("online.unlist")}</Button>
    ) : null;
    return (
      <OnlineClientCard
        key={item.id}
        cardId={`market-client-${item.listingId || item.id}`}
        name={nameOf(item)}
        price={price(item.cyclePriceMinor)}
        status={status}
        tone={attention(item) || item.paused ? "attention" : rented ? "good" : "neutral"}
        detail={rented ? (
          <>
            <span>{item.tenantEmail ? t("clientMarket.shop.tenantLine", { email: item.tenantEmail }) : t("clientMarket.shop.rentedOut")}</span>
            <ViolationBadge count={item.violations30d} />
            {item.expiresAt ? <span>{t("clientMarket.shop.expires", { date: date(item.expiresAt) })}</span> : null}
            {billed(item)}
            {item.incomeUnits != null ? <span>{t("clientMarket.seller.incomeLine", { amount: income(item) })}</span> : null}
          </>
        ) : item.title ? <span>{item.label}</span> : null}
        listing={listing}
        actions={(
          <>
            {retrying && item.listingId ? (
              <Button size="sm" variant="outline" className="h-9" isDisabled={busy} onPress={() =>
                void action(async () => {
                  await onlineRequest(`installations/${encodeURIComponent(item.listingId!)}/retry`, "POST");
                })
              }><RotateCcw className="size-3.5" aria-hidden />{t("common.retry")}</Button>
            ) : null}
            {item.terminationId ? (
              <Button size="sm" variant="outline" className="h-9" onPress={() => onTerminationOpen(item.terminationId!)}>
                {t("online.exitRecord")}
              </Button>
            ) : null}
            {cancellable ? (
              <Button size="sm" variant="outline" className="h-9" isDisabled={busy} onPress={() =>
                void action(async () => {
                  const result = await cancelOnlineReclaim(item.id);
                  toast.success(t(result?.renewalRestored ? "clientMarket.reclaim.cancelledRenewal" : "clientMarket.reclaim.cancelled"));
                })
              }><Undo2 className="size-3.5" aria-hidden />{t("clientMarket.reclaim.cancel")}</Button>
            ) : null}
            {item.reclaimable && item.reclaimMode !== "immediate" ? (
              <Button size="sm" variant={cancellable ? "ghost" : "outline"} className="h-9" isDisabled={busy}
                onPress={() => setReclaiming({ leaseId: item.id, name: nameOf(item), escalate: pendingReclaim, starting: item.state === "starting" })}>
                <ClockAlert className="size-3.5" aria-hidden />
                {t(pendingReclaim ? "clientMarket.reclaim.escalate" : "clientMarket.reclaim.action")}
              </Button>
            ) : null}
            {!attention(item) ? editButton(listing) : null}
            {!attention(item) && !rented ? pauseButton(item, listing) : null}
            {unlist}
          </>
        )}
        extra={(
          <>
            {attention(item) && listing?.lastError && listing.observedAt != null ? (
              <p className="text-xs text-muted-foreground">
                {t("online.probe")} · {date(listing.observedAt)} · {t(probeKey(listing.lastError))}
                {listing.attempts != null && ` · ${t("metrics.shareControl.attempts", { count: listing.attempts })}`}
              </p>
            ) : null}
            {rented && item.hostSyncPending ? (
              <p className="text-xs text-muted-foreground">{t("online.hostSyncAfterRental")}</p>
            ) : null}
            {attention(item) && listing?.state === "listed" ? (
              <details className="min-w-0">
                <summary className="min-h-9 cursor-pointer content-center rounded-md text-xs text-muted-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                  {t("clientMarket.shop.sellerActions")}
                </summary>
                <div className="flex flex-wrap gap-2">
                  {editButton(listing)}
                  {!rented ? pauseButton(item, listing) : null}
                </div>
              </details>
            ) : null}
            {!rented && listing?.state === "listed" ? <SellerOnlineCalendar installationId={listing.installationId} /> : null}
            {!item.terminationId && item.listingId ? <ClientTerminationHostAction summary={terminations.get(item.listingId)} onOpen={onTerminationOpen} /> : null}
          </>
        )}
      />
    );
  };

  if (!loaded) return <p role="status" className="py-10 text-center text-sm text-muted-foreground">{t("common.loading")}</p>;
  return (
    <div className="grid min-w-0 gap-4">
      {addOpen && !installationId ? <ClientListingAddDialog initialId={initialInstallation} onClose={onAddClose} onListed={onChanged} /> : null}
      {!installationId ? (
        <OnlineSellingToolbar listedCount={scoped.length} query={query} onQuery={(next) => {
          setQuery(next);
          setHistoryPage(1);
        }} onAdd={onAddOpen} />
      ) : null}
      {error ? <Alert status="danger">{error}</Alert> : null}
      {!shown.length ? (
        <p className="rounded-md border border-dashed border-slate-200 px-4 py-10 text-center text-sm text-slate-500">
          {t(installationId ? "clientRentals.manageEmpty" : search ? "clientMarket.shop.sellingSearchEmpty" : "clientMarket.shop.sellingEmpty")}
        </p>
      ) : null}
      {visibleAttention.length ? (
        <section className="grid gap-2" aria-labelledby="client-seller-attention">
          <h3 id="client-seller-attention" className="text-xs font-semibold uppercase tracking-wide text-amber-700">
            {t("clientMarket.shop.sellerAttention")}
            <span className="ml-1.5 tabular-nums text-amber-700">{visibleAttention.length}</span>
          </h3>
          <div className={cardGrid}>{visibleAttention.map(renderCard)}</div>
        </section>
      ) : null}
      {visibleListed.length ? (
        <div className={cardGrid} aria-label={t("clientMarket.shop.cardGrid")}>{visibleListed.map(renderCard)}</div>
      ) : null}
      {visibleRented.length ? (
        <section className="grid gap-2 border-t border-border pt-4" aria-labelledby="client-seller-rented">
          <h3 id="client-seller-rented" className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            {t("clientMarket.shop.filter.rented")}
            <span className="ml-1.5 tabular-nums text-slate-400">{visibleRented.length}</span>
          </h3>
          <div className={cardGrid}>{visibleRented.map(renderCard)}</div>
        </section>
      ) : null}

      {!installationId ? (
        <details className="min-w-0 border-t border-border pt-2" onToggle={(event) => {
          setHistoryOpen(event.currentTarget.open);
          if (!event.currentTarget.open) setHistoryRead(null);
        }}>
          <summary className="min-h-9 cursor-pointer content-center rounded-md text-sm font-medium text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            {t("lease.history")}{history?.page ? <span className="ml-1.5 tabular-nums text-muted-foreground">{history.page.total}</span> : null}
          </summary>
          {historyOpen ? <div className="mt-2 grid gap-3">
            {!history ? <p role="status" className="text-sm text-muted-foreground">{t("common.loading")}</p>
              : !history.page ? <Alert status="danger">
                {t("clientMarket.shop.historyUnavailable")}
                <Button size="sm" variant="ghost" className="h-9" onPress={() => setHistoryRetry((attempt) => attempt + 1)}>{t("common.retry")}</Button>
              </Alert> : (
                <>
                  <ExpandableRecordTable
                    rows={history.page.items}
                    rowKey={(row) => row.id}
                    rowLabel={nameOf}
                    columns={historyColumns}
                    ariaLabel={t("lease.history")}
                    empty={<p className="text-sm text-muted-foreground">{t("clientRentals.historyEmpty")}</p>}
                    renderDetail={(row) => (
                      <div className="grid gap-3">
                        <RecordDetailList items={[
                          { label: t("online.clientColumn"), value: <span className="break-all">{row.label}</span> },
                          { label: t("clientMarket.seller.tenant"), value: <span className="inline-flex flex-wrap items-center gap-x-1.5">{row.tenantEmail || "—"}<ViolationBadge count={row.violations30d} /></span> },
                          { label: t("rentalAudit.price"), value: price(row.cyclePriceMinor) },
                          { label: t("rentalAudit.activated"), value: date(row.startedAt) },
                          { label: t("rentalAudit.ended"), value: date(row.endedAt) },
                          { label: t("clientRentals.reason"), value: row.endReason ? t(endReasonKey(row.endReason)) : "—" },
                          { label: t("clientMarket.seller.income"), value: income(row) },
                        ]} />
                        {row.listingId ? <ListingSyncDetail installationId={row.listingId} revision={listingById.get(row.listingId)?.revision} /> : null}
                        {row.terminationId ? (
                          <Button size="sm" variant="outline" className="h-9 justify-self-start" onPress={() => onTerminationOpen(row.terminationId!)}>
                            {t("online.exitRecord")}
                          </Button>
                        ) : null}
                      </div>
                    )}
                  />
                  <MarketPagination page={history.page.page} pageCount={Math.max(1, Math.ceil(history.page.total / history.page.pageSize))} onPageChange={setHistoryPage} />
                </>
              )}
          </div> : null}
        </details>
      ) : null}

      <Modal.Backdrop isOpen={!!unlisting} onOpenChange={(open) => !open && !busy && setUnlisting(null)}>
        <Modal.Container placement="center">
          <Modal.Dialog className="w-[min(420px,calc(100vw-2rem))]">
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading>
                {t("online.unlist")} · {unlisting?.name}
              </Modal.Heading>
            </Modal.Header>
            <Modal.Body className="grid gap-2 text-sm">
              <p>{t("online.unlistNotice")}</p>
              <p className="text-xs text-muted-foreground">{t("clientMarket.pause.instead")}</p>
              {error ? <p role="alert" className="text-destructive">{error}</p> : null}
            </Modal.Body>
            <Modal.Footer>
              <Button variant="ghost" isDisabled={busy} onPress={() => setUnlisting(null)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="danger"
                isDisabled={busy}
                onPress={() =>
                  void action(async () => {
                    if (!unlisting) return;
                    await onlineRequest(`installations/${encodeURIComponent(unlisting.installationId)}/listing`, "DELETE");
                    toast.success(t("online.unlisted"));
                    setUnlisting(null);
                  })
                }
              >
                {t("online.unlist")}
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
      <ClientListingEditDialog listing={editing} onClose={() => setEditing(null)} onSaved={onChanged} />
      <ClientReclaimDialog
        target={reclaiming}
        onClose={() => setReclaiming(null)}
        onDone={() => {
          toast.success(t("clientMarket.reclaim.done"));
          onChanged();
        }}
      />
    </div>
  );
}
