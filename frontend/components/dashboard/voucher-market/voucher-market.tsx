"use client";
/* Voucher market page: the main way Router balance changes hands.
 * Buyers pay a seller directly for prepaid balance cards; sellers turn spare
 * balance (and Provider earnings, which cannot be withdrawn) into cash.
 * Tabs match the Share and Client markets:
 *   - Shop (public): the listings. Its "Mine" filter shows the buyer's orders,
 *     their cards and the code redeem form (`?view=mine`);
 *   - Selling (`?view=selling`): sales orders and every card, one per tile:
 *     issue, list, reprice, withdraw, export or redeem;
 *   - Audit (`?view=audit`): voucher orders and cases for the finance owner
 *     and dispute handlers.
 * `?order=` opens one order and `?cardOrder=` narrows the cards to one order.
 * Old links (`orders`, `cards`, `redeem`) map onto these in voucherMarketView. */
import * as React from "react";
import { Button } from "@heroui/react";
import { Loader2, RefreshCw } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useAuth } from "@/components/auth/auth-provider";
import { ROUTER_OPEN_LOGIN_EVENT } from "@/components/dashboard/client-market/host-utils";
import { InfoHint } from "@/components/common/info-hint";
import { SegmentedControl } from "@/components/common/segmented-control";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { VoucherOperations } from "@/components/settings/voucher-finance";
import { voucherMarketView, type VoucherMarketView } from "@/lib/dashboard-nav";
import {
  voucherRead,
  type Order,
  type VoucherAccess,
  type VoucherPage,
} from "@/lib/market-vouchers";
import { replaceCurrentSearch } from "@/lib/url-search";
import { useMarketTabPreference } from "@/lib/use-market-tab-preference";
import { usePersistentState } from "@/lib/use-persistent-state";
import { cn } from "@/lib/utils";
import {
  Feedback,
  VOUCHER_ACTIVE_POLL_MS,
  VOUCHER_POLL_MS,
  errorLine,
  useVText,
  useVoucherActions,
  useVoucherPulse,
  type Actions,
} from "./voucher-controls";
import { VoucherInventory } from "./voucher-inventory";
import { VoucherMine } from "./voucher-mine";
import {
  VoucherOrders,
  voucherWaiting,
  type VoucherWaiting,
} from "./voucher-orders";
import { VoucherShop } from "./voucher-shop";

type Linked = { view: VoucherMarketView; order: string; cardOrder: string };
type Choose = (
  view: VoucherMarketView,
  link?: { order?: string; cardOrder?: string },
) => void;
type Tab = "shop" | "selling" | "audit";

function linkedFrom(
  params: URLSearchParams,
  fallback: VoucherMarketView,
): Linked {
  return {
    view: voucherMarketView(params.get("view") ?? fallback),
    order: params.get("order") || "",
    cardOrder: params.get("cardOrder") || "",
  };
}

export function VoucherMarketPage() {
  const t = useVText();
  const { session, loading: authLoading } = useAuth();
  const searchParams = useSearchParams();
  const query = searchParams.toString();
  const { remembered, remember, hydrated: tabHydrated } =
    useMarketTabPreference("voucher");
  // Under Shop, "All" or "Mine": remembered apart from the top-level tab, so
  // a reload or a trip to Selling comes back to the same one.
  const [shopMine, rememberShopMine, mineHydrated] = usePersistentState(
    "tokenswitch_router_voucher_shop_mine_v1",
    false,
  );
  const hydrated = tabHydrated && mineHydrated;
  const actor = session?.authenticated ? session.user?.id || "" : "";
  const [selection, setSelection] = React.useState<{ query: string; linked: Linked } | null>(null);
  const shopView: VoucherMarketView = actor && shopMine === true ? "mine" : "shop";
  const fallback = actor && !query && (remembered === "selling" || remembered === "audit")
    ? remembered : shopView;
  const linked = selection?.query === query ? selection.linked : linkedFrom(searchParams, fallback);
  const choose = React.useCallback<Choose>((view, link = {}) => {
    const next: Linked = {
      view,
      order: link.order || "",
      cardOrder: link.cardOrder || "",
    };
    setSelection({ query, linked: next });
    replaceCurrentSearch((params) => {
      if (view === "shop") params.delete("view");
      else params.set("view", view);
      if (next.order) params.set("order", next.order);
      else params.delete("order");
      if (next.cardOrder) params.set("cardOrder", next.cardOrder);
      else params.delete("cardOrder");
    });
  }, [query]);
  // Links to this page with another query (notifications, the navbar tab, the
  // wallet's redeem link) override the page's own query edits.
  React.useEffect(() => {
    setSelection((current) => current?.query === query ? current : null);
  }, [query]);
  const chooseTab = (tab: Tab) => {
    remember(tab === "shop" ? "catalog" : tab);
    choose(tab === "shop" ? shopView : tab);
  };
  // Only the switch itself is remembered; an order link opening Mine is a
  // visit, not a preference.
  const chooseShopMine = (mine: boolean) => {
    rememberShopMine(mine);
    remember("catalog");
    choose(mine ? "mine" : "shop");
  };

  const intro = t(
    "Prepaid Router balance sold by other users. Pay the seller directly; once they confirm, the cards redeem into your balance at once. Selling turns spare balance or Provider earnings into cash.",
    "由其他用户出售的平台余额预付卡。直接向卖家付款，卖家确认收款后交卡，兑换后余额立即到账。也可以把闲置余额或供应商收益发行成卡密卖出。",
  );

  return (
    <main className="mx-auto grid w-full max-w-7xl gap-5 px-1 pb-10">
      <h1 className="sr-only">{t("Voucher market", "卡密市场")}</h1>
      {authLoading || (actor && !hydrated) ? (
        <div className="flex min-h-48 items-center justify-center gap-2 text-sm text-slate-500">
          <Loader2
            className="size-4 animate-spin motion-reduce:animate-none"
            aria-hidden
          />
          {t("Loading…", "加载中…")}
        </div>
      ) : actor ? (
        <SignedInMarket
          key={actor}
          actor={actor}
          canManageFinance={session?.canManageFinance === true}
          isAdmin={session?.isAdmin === true}
          linked={linked}
          choose={choose}
          chooseTab={chooseTab}
          chooseShopMine={chooseShopMine}
          intro={intro}
        />
      ) : (
        <SignedOutMarket wanted={linked.view} intro={intro} />
      )}
    </main>
  );
}

function SignedOutMarket({
  wanted,
  intro,
}: {
  wanted: VoucherMarketView;
  intro: string;
}) {
  const t = useVText();
  const work = useVoucherActions("");
  // Guests see stock and prices move too.
  useVoucherPulse(work);
  const signIn = () =>
    window.dispatchEvent(new CustomEvent(ROUTER_OPEN_LOGIN_EVENT));
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div className="flex min-w-0 items-center gap-1">
          <h2 className="text-sm font-semibold text-slate-900">
            {t("Voucher market", "卡密市场")}
          </h2>
          <InfoHint>{intro}</InfoHint>
        </div>
        <RefreshButton busy={false} onRefresh={work.refresh} />
      </div>
      {/* Order and card links from emails land here before sign-in. */}
      {wanted !== "shop" ? (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-300 bg-slate-50 px-4 py-3 text-sm text-slate-700">
          <span>
            {wanted === "selling"
              ? t(
                  "Sign in to issue and sell cards.",
                  "登录后即可发行和挂售卡密。",
                )
              : t(
                  "Sign in to see your orders and cards.",
                  "登录后即可查看你的订单和卡密。",
                )}
          </span>
          <Button size="sm" variant="primary" className="h-9" onPress={signIn}>
            {t("Sign in", "登录")}
          </Button>
        </div>
      ) : null}
      <VoucherShop authed={false} work={work} onOrdered={() => {}} />
    </>
  );
}

type Role = "buyer" | "seller";
/**
 * Orders waiting on the caller, for the tab badges: unpaid orders they bought
 * and paid (or disputed) orders they sold. Counts the newest page only.
 * `open`: some order of theirs is still moving (either side may act next).
 * A side whose order list is on screen (`shown`) reports through `report`
 * from that list's own reads; only the other side is read here.
 */
function useWaitingOrders(
  { revision, pulse }: Actions,
  shown: Record<Role, boolean>,
) {
  const [waiting, setWaiting] = React.useState<Record<Role, VoucherWaiting>>({
    buyer: { waiting: 0, open: false },
    seller: { waiting: 0, open: false },
  });
  const set = React.useCallback(
    (role: Role, value: VoucherWaiting) =>
      setWaiting((old) =>
        old[role].waiting === value.waiting && old[role].open === value.open
          ? old
          : { ...old, [role]: value },
      ),
    [],
  );
  /** Roles whose on-screen list shows its unsearched first page, kept fresh by the pulse. */
  const covered = React.useRef<Record<Role, boolean>>({
    buyer: false,
    seller: false,
  });
  const report = React.useCallback(
    (role: Role) => (value: VoucherWaiting | null) => {
      covered.current[role] = value !== null;
      if (value) set(role, value);
    },
    [set],
  );
  // An on-screen list reports for its role, unless it is searched or paged
  // (`null`); a hidden one rereads on writes alone.
  const reportBuyer = React.useMemo(() => report("buyer"), [report]);
  const reportSeller = React.useMemo(() => report("seller"), [report]);
  const visible = React.useRef(shown);
  visible.current = shown;
  React.useEffect(() => {
    let live = true;
    const roles = (["buyer", "seller"] as const).filter(
      (role) => !visible.current[role] || !covered.current[role],
    );
    void Promise.allSettled(
      roles.map((role) =>
        voucherRead<VoucherPage<Order>>("orders", { role }).then((page) => ({
          role,
          value: voucherWaiting(page.items, role),
        })),
      ),
    ).then((results) => {
      // A failed count keeps the last answer; it only drives a badge.
      if (!live) return;
      for (const result of results)
        if (result.status === "fulfilled")
          set(result.value.role, result.value.value);
    });
    return () => {
      live = false;
    };
  }, [revision, pulse, set]);
  return {
    buying: waiting.buyer.waiting,
    selling: waiting.seller.waiting,
    open: waiting.buyer.open || waiting.seller.open,
    reportBuyer,
    reportSeller,
  };
}

/**
 * The audit tab: always for the finance owner; for another administrator only
 * once the cases read shows they handle voucher disputes. null while unknown.
 */
function useCanAudit(owner: boolean, admin: boolean) {
  const [handler, setHandler] = React.useState<boolean | null>(null);
  React.useEffect(() => {
    if (owner || !admin) return;
    let live = true;
    voucherRead<VoucherPage<Order>>("cases", {}, true)
      .then(() => live && setHandler(true))
      .catch(() => live && setHandler(false));
    return () => {
      live = false;
    };
  }, [owner, admin]);
  return owner ? true : admin ? handler : false;
}

function SignedInMarket({
  actor,
  canManageFinance,
  isAdmin,
  linked,
  choose,
  chooseTab,
  chooseShopMine,
  intro,
}: {
  actor: string;
  canManageFinance: boolean;
  isAdmin: boolean;
  linked: Linked;
  choose: Choose;
  chooseTab: (tab: Tab) => void;
  /** Shop's "All" / "Mine" switch, remembered in the browser. */
  chooseShopMine: (mine: boolean) => void;
  intro: string;
}) {
  const t = useVText();
  const { t: translate } = useLocaleText();
  const work = useVoucherActions(actor);
  const [access, setAccess] = React.useState<VoucherAccess | null>(null);
  const [accessError, setAccessError] = React.useState("");
  const [visitedSelling, setVisitedSelling] = React.useState(
    linked.view === "selling",
  );
  const canAudit = useCanAudit(canManageFinance, isAdmin);
  // A link to the audit stays put until access is known, then falls back.
  const view: VoucherMarketView =
    linked.view === "audit" && canAudit === false ? "shop" : linked.view;
  const tab: Tab = view === "mine" ? "shop" : view;
  const waiting = useWaitingOrders(work, {
    buyer: view === "mine",
    seller: view === "selling",
  });
  // Faster while an order waits on a payment or a delivery, so the other
  // side's step shows up without a manual refresh.
  useVoucherPulse(
    work,
    waiting.open ? VOUCHER_ACTIVE_POLL_MS : VOUCHER_POLL_MS,
  );

  React.useEffect(() => {
    if (view === "selling") setVisitedSelling(true);
  }, [view]);
  React.useEffect(() => {
    if (view !== linked.view) choose(view);
  }, [view, linked.view, choose]);
  // The policy (wallet pause, pricing) only matters under Selling: a pulse
  // rereads it there; a write rereads it wherever the page is.
  const [policyNonce, setPolicyNonce] = React.useState(0);
  const policyPulse = view === "selling" ? work.pulse : 0;
  React.useEffect(() => {
    if (policyPulse) setPolicyNonce((n) => n + 1);
  }, [policyPulse]);
  React.useEffect(() => {
    let live = true;
    voucherRead<VoucherAccess>("policy")
      .then((value) => {
        if (!live) return;
        setAccess(value);
        setAccessError("");
      })
      .catch((e) => {
        if (live) setAccessError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      live = false;
    };
    // A pulse picks up a wallet pause or resume while Selling is open.
  }, [work.revision, policyNonce]);

  // Tabs stay mounted while hidden (a selection, a filter or loaded pages
  // survive a tab switch); a pulse of 0 stops a hidden view's polling, and
  // the next real pulse refreshes it on return.
  const hush = (on: boolean) => (on ? work : { ...work, pulse: 0 });
  const shopWork = hush(tab === "shop");
  const mineWork = hush(view === "mine");
  const sellingWork = hush(view === "selling");

  const sellingLabel = translate("market.tab.selling");
  const items: {
    id: Tab;
    label: React.ReactNode;
    ariaLabel?: string;
  }[] = [
    { id: "shop", label: translate("market.tab.catalog") },
    {
      id: "selling",
      label: (
        <>
          {sellingLabel}
          {waiting.selling ? (
            <span className="ml-1.5 tabular-nums text-amber-600">
              {waiting.selling}
            </span>
          ) : null}
        </>
      ),
      ariaLabel: waiting.selling
        ? t(
            `${sellingLabel}, ${waiting.selling} payments to check`,
            `${sellingLabel}，${waiting.selling} 笔待确认收款`,
          )
        : undefined,
    },
    ...(canAudit
      ? [{ id: "audit" as const, label: translate("market.tab.audit") }]
      : []),
  ];

  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div className="flex min-w-0 items-center gap-1">
          <SegmentedControl
            value={tab}
            onChange={(next) => {
              work.setError("");
              chooseTab(next);
            }}
            ariaLabel={t("Voucher market", "卡密市场")}
            size="sm"
            items={items}
          />
          <InfoHint>{intro}</InfoHint>
        </div>
        {/* The audit desk reads on its own; this button would not reach it. */}
        {view === "audit" ? null : (
          <RefreshButton busy={work.busy} onRefresh={work.refresh} />
        )}
      </div>

      {/* Open dialogs show their own errors (useClaimedError); the audit has its own feedback. */}
      {view === "audit" ? null : <Feedback work={work} />}

      <div hidden={tab !== "shop"} className="grid min-w-0">
        <VoucherShop
          authed
          work={shopWork}
          onOrdered={(id) => choose("mine", { order: id })}
          onSell={() => chooseTab("selling")}
          mine={{
            selected: view === "mine",
            count: waiting.buying,
            onChange: chooseShopMine,
            view: (
              <VoucherMine
                work={mineWork}
                order={view === "mine" ? linked.order : ""}
                cardOrder={view === "mine" ? linked.cardOrder : ""}
                onOrder={(id) =>
                  choose("mine", { order: id, cardOrder: linked.cardOrder })
                }
                onCards={(orderId) =>
                  choose("mine", { order: linked.order, cardOrder: orderId })
                }
                onSellerOrder={(id) => choose("selling", { order: id })}
                onWaiting={view === "mine" ? waiting.reportBuyer : undefined}
              />
            ),
          }}
        />
      </div>
      {/* Kept mounted once opened so a card selection survives a tab switch. */}
      {visitedSelling ? (
        <div hidden={view !== "selling"} className="grid min-w-0 gap-5">
          <VoucherOrders
            work={sellingWork}
            role="seller"
            hideEmpty
            initialId={view === "selling" ? linked.order : ""}
            onSelect={(id) =>
              choose("selling", { order: id, cardOrder: linked.cardOrder })
            }
            onOtherRole={(role, id) => {
              if (role === "buyer") choose("mine", { order: id });
            }}
            onWaiting={view === "selling" ? waiting.reportSeller : undefined}
          >
            {access ? (
              <VoucherInventory
                access={access}
                work={sellingWork}
                orderFilter={view === "selling" ? linked.cardOrder : ""}
                onClearFilter={() => choose("selling", { order: linked.order })}
              />
            ) : accessError ? (
              <p role="alert" className={errorLine}>
                {accessError}
              </p>
            ) : (
              <p
                role="status"
                className="py-6 text-center text-sm text-slate-500"
              >
                {t("Loading…", "加载中…")}
              </p>
            )}
          </VoucherOrders>
        </div>
      ) : null}
      {view === "audit" && canAudit ? (
        <VoucherOperations
          actor={actor}
          owner={canManageFinance}
          initialId={linked.order}
          onSelect={(id) => choose("audit", { order: id })}
          refreshKey={work.revision}
        />
      ) : null}
    </>
  );
}

function RefreshButton({
  busy,
  onRefresh,
}: {
  busy: boolean;
  onRefresh: () => void;
}) {
  const t = useVText();
  return (
    <Button
      isIconOnly
      variant="ghost"
      aria-label={t("Refresh", "刷新")}
      isDisabled={busy}
      onPress={onRefresh}
    >
      <RefreshCw
        className={cn(
          "size-4",
          busy && "animate-spin motion-reduce:animate-none",
        )}
        aria-hidden
      />
    </Button>
  );
}
