"use client";
/*
 * The rental button on a home-board Client card. One button, three faces:
 *   - "Manage rental": the owner of a listed or rented Client. Opens the seller
 *     tools for this one Client (terms, pause, unlist, reclaim).
 *   - "My rental": the tenant. Opens the rental card (console, end, after trial).
 *   - "Rent": any other signed-in user while the Client is listed and free.
 *     Opens checkout.
 * Everyone else sees no button. Every face works in a dialog on the board; none
 * of them leaves for the Client market.
 */
import * as React from "react";
import { Modal, toast } from "@heroui/react";
import { KeyRound, Loader2 } from "lucide-react";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { ClientTerminationDialog } from "@/components/market/client-termination-dialog";
import type { MessageKey } from "@/lib/i18n";
import {
  getOnlineListings,
  onlineMarketError,
  onlineRequest,
  type OnlineListing,
  type OnlineSellerItem,
} from "@/lib/online-client-market";
import type { ClientRentalMode } from "@/lib/client-rental-mode";
import type { DashboardClient } from "@/lib/types";
import { useClientCheckout } from "./client-market/client-checkout";
import { onlineListingRentable } from "./client-market/host-utils";
import { MyClientRentals } from "./client-market/my-rentals";
import { SellerWorkspace } from "./client-market/seller-workspace";

const LABEL: Record<ClientRentalMode, MessageKey> = {
  manage: "clientRentals.manage",
  mine: "clientRentals.mine",
  rent: "clientRentals.rent",
};

export function ClientRentalButton({
  client,
  mode,
  name,
  className,
}: {
  client: DashboardClient;
  mode: ClientRentalMode;
  /** The card's identity, shown under the dialog title. */
  name: string;
  className?: string;
}) {
  const { t } = useLocaleText();
  const installationId = client.installation.id;
  const [open, setOpen] = React.useState<{ mode: "manage" | "mine"; highlightId: string | null } | null>(null);
  const [rent, setRent] = React.useState<{ listing: OnlineListing; request: number } | null>(null);
  const [loading, setLoading] = React.useState(false);
  const selfRental = mode === "manage" && !!client.rental?.selfRental;

  async function press() {
    if (mode !== "rent") {
      setOpen({ mode, highlightId: null });
      return;
    }
    if (loading) return;
    setLoading(true);
    try {
      // The board does not carry the listing; checkout needs its current revision.
      const listing = (await getOnlineListings()).listings.find((item) => item.installationId === installationId);
      if (!listing || !onlineListingRentable(listing)) toast.danger(t("clientRentals.rentUnavailable"));
      else setRent((current) => ({ listing, request: (current?.request ?? 0) + 1 }));
    } catch (cause) {
      toast.danger(onlineMarketError(cause, t));
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <button
        type="button"
        data-no-row-drawer
        aria-label={t(LABEL[mode])}
        aria-haspopup="dialog"
        disabled={loading}
        onClick={(event) => {
          event.stopPropagation();
          void press();
        }}
        className={className}
      >
        {loading ? (
          <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" aria-hidden />
        ) : (
          <KeyRound className="h-3 w-3" aria-hidden />
        )}
        <span>{t(LABEL[mode])}</span>
      </button>
      {rent ? (
        <RentCheckout
          listing={rent.listing}
          request={rent.request}
          onReceipt={(leaseId) => {
            toast.success(t("clientRentals.rented"));
            setOpen({ mode: "mine", highlightId: leaseId });
          }}
        />
      ) : null}
      {open ? (
        <ClientRentalDialog
          mode={open.mode}
          installationId={installationId}
          name={name}
          highlightId={open.highlightId}
          withTenantCard={selfRental}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </>
  );
}

/** Checkout for one listing, opened again for every press. */
function RentCheckout({
  listing,
  request,
  onReceipt,
}: {
  listing: OnlineListing;
  request: number;
  onReceipt: (leaseId: string) => void;
}) {
  const listings = React.useMemo(() => [listing], [listing]);
  const checkout = useClientCheckout({ listings, authenticated: true, onReceipt });
  const openRef = React.useRef(checkout.open);
  openRef.current = checkout.open;
  React.useEffect(() => {
    openRef.current(listing);
  }, [listing, request]);
  return checkout.dialog;
}

function ClientRentalDialog({
  mode,
  installationId,
  name,
  highlightId,
  withTenantCard,
  onClose,
}: {
  mode: "manage" | "mine";
  installationId: string;
  name: string;
  highlightId: string | null;
  /** The owner rents their own Client: show its rental card below the seller tools. */
  withTenantCard: boolean;
  onClose: () => void;
}) {
  const { t } = useLocaleText();
  const [termination, setTermination] = React.useState<string | null>(null);
  return (
    <>
      <Modal.Backdrop isOpen onOpenChange={(next) => !next && onClose()}>
        <Modal.Container placement="center" className="p-0 sm:p-4">
          <Modal.Dialog className="light flex h-dvh w-full max-w-none flex-col overflow-hidden rounded-none bg-card text-card-foreground sm:h-auto sm:max-h-[calc(100dvh-2rem)] sm:max-w-[30rem] sm:rounded-2xl">
            <Modal.CloseTrigger className="!bg-slate-100 !text-slate-700 hover:!bg-slate-200" />
            <Modal.Header>
              <div className="min-w-0 pr-8">
                <Modal.Heading>{t(LABEL[mode])}</Modal.Heading>
                <p className="mt-1 truncate text-xs text-muted-foreground" title={name}>{name}</p>
              </div>
            </Modal.Header>
            <Modal.Body className="grid min-h-0 min-w-0 flex-1 content-start gap-4 overflow-y-auto overscroll-contain">
              {mode === "manage" ? (
                <>
                  <SellerTools installationId={installationId} onTerminationOpen={setTermination} />
                  {withTenantCard ? (
                    <MyClientRentals revision={0} highlightId={null} installationId={installationId} onTerminationOpen={setTermination} />
                  ) : null}
                </>
              ) : (
                <TenantRental installationId={installationId} highlightId={highlightId} onTerminationOpen={setTermination} />
              )}
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
      <ClientTerminationDialog terminationId={termination} onClose={() => setTermination(null)} />
    </>
  );
}

function SellerTools({ installationId, onTerminationOpen }: { installationId: string; onTerminationOpen: (id: string) => void }) {
  const { t } = useLocaleText();
  const [listings, setListings] = React.useState<OnlineListing[]>([]);
  const [items, setItems] = React.useState<OnlineSellerItem[]>([]);
  const [loaded, setLoaded] = React.useState(false);
  const [error, setError] = React.useState("");
  const [version, reload] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    const control = new AbortController();
    void Promise.all([
      getOnlineListings(control.signal),
      onlineRequest<{ items: OnlineSellerItem[] }>("seller-inventory", "GET", undefined, control.signal),
    ])
      .then(([shop, seller]) => {
        if (control.signal.aborted) return;
        setListings(shop.listings.filter((listing) => listing.installationId === installationId));
        setItems(seller.items);
        setError("");
        setLoaded(true);
      })
      .catch((cause) => {
        if (control.signal.aborted) return;
        setError(onlineMarketError(cause, t));
        setLoaded(true);
      });
    return () => control.abort();
  }, [installationId, version]);
  if (error) return <p role="alert" className="text-sm text-destructive">{error}</p>;
  return (
    <SellerWorkspace
      listings={listings}
      items={items}
      loaded={loaded}
      addOpen={false}
      initialInstallation={null}
      onAddOpen={() => undefined}
      onAddClose={() => undefined}
      onChanged={reload}
      onTerminationOpen={onTerminationOpen}
      installationId={installationId}
    />
  );
}

function TenantRental({
  installationId,
  highlightId,
  onTerminationOpen,
}: {
  installationId: string;
  highlightId: string | null;
  onTerminationOpen: (id: string) => void;
}) {
  const { t } = useLocaleText();
  const [count, setCount] = React.useState<number | null>(null);
  return (
    <>
      <MyClientRentals
        revision={0}
        highlightId={highlightId}
        installationId={installationId}
        onTerminationOpen={onTerminationOpen}
        onLoaded={setCount}
      />
      {count === null ? (
        <p role="status" className="py-10 text-center text-sm text-muted-foreground">{t("common.loading")}</p>
      ) : count === 0 ? (
        <p className="rounded-md border border-dashed border-slate-200 px-4 py-10 text-center text-sm text-slate-500">
          {t("clientRentals.mineEmpty")}
        </p>
      ) : null}
    </>
  );
}
