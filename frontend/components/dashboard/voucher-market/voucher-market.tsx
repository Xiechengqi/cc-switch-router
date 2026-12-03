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
import { VoucherOrders } from "./voucher-orders";
import { VoucherShop } from "./voucher-shop";

type Linked = { view: VoucherMarketView; order: string; cardOrder: string };
type Choose = (
  view: VoucherMarketView,
  link?: { order?: string; cardOrder?: string },
) => void;
type Tab = "shop" | "selling" | "audit";

function linkedFrom(params: URLSearchParams, fallback: Tab): Linked {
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
  const { remembered, remember, hydrated } = useMarketTabPreference("voucher");
  const actor = session?.authenticated ? session.user?.id || "" : "";
  const [selection, setSelection] = React.useState<{ query: string; linked: Linked } | null>(null);
  const fallback = actor && !query && (remembered === "selling" || remembered === "audit")
    ? remembered : "shop";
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
    choose(tab);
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

const OPEN_ORDER = ["awaiting_payment", "paid", "disputed"];
/**
 * Orders waiting on the caller, for the tab badges: unpaid orders they bought
 * and paid (or disputed) orders they sold. Counts the newest page only.
 * `open`: some order of theirs is still moving (either side may act next).
 */
function useWaitingOrders({ revision, pulse }: Actions) {
  const [waiting, setWaiting] = React.useState({
    buying: 0,
    selling: 0,
    buyingOpen: false,
    sellingOpen: false,
  });
  React.useEffect(() => {
    let live = true;
    const read = (role: "buyer" | "seller", states: string[]) =>
      voucherRead<VoucherPage<Order>>("orders", { role }).then((page) => ({
        waiting: page.items.filter((o) => states.includes(o.state)).length,
        open: page.items.some((o) => OPEN_ORDER.includes(o.state)),
      }));
    void Promise.allSettled([
      read("buyer", ["awaiting_payment"]),
      read("seller", ["paid", "disputed"]),
    ]).then(([buying, selling]) => {
      // A failed count keeps the last answer; it only drives a badge.
      if (!live) return;
      setWaiting((old) => ({
        ...old,
        ...(buying.status === "fulfilled"
          ? { buying: buying.value.waiting, buyingOpen: buying.value.open }
          : {}),
        ...(selling.status === "fulfilled"
          ? { selling: selling.value.waiting, sellingOpen: selling.value.open }
          : {}),
      }));
    });
    return () => {
      live = false;
    };
  }, [revision, pulse]);
  return { ...waiting, open: waiting.buyingOpen || waiting.sellingOpen };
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
  intro,
}: {
  actor: string;
  canManageFinance: boolean;
  isAdmin: boolean;
  linked: Linked;
  choose: Choose;
  chooseTab: (tab: Tab) => void;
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
  const waiting = useWaitingOrders(work);
  // Faster while an order waits on a payment or a delivery, so the other
  // side's step shows up without a manual refresh.
  useVoucherPulse(
    work,
    waiting.open ? VOUCHER_ACTIVE_POLL_MS : VOUCHER_POLL_MS,
  );
  const canAudit = useCanAudit(canManageFinance, isAdmin);
  // A link to the audit stays put until access is known, then falls back.
  const view: VoucherMarketView =
    linked.view === "audit" && canAudit === false ? "shop" : linked.view;
  const tab: Tab = view === "mine" ? "shop" : view;

  React.useEffect(() => {
    if (view === "selling") setVisitedSelling(true);
  }, [view]);
  React.useEffect(() => {
    if (view !== linked.view) choose(view);
  }, [view, linked.view, choose]);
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
    // A pulse picks up a wallet pause or resume while the page is open.
  }, [work.revision, work.pulse]);

  // The Selling tab stays mounted while hidden (a selection survives a tab switch);
  // a pulse of 0 stops its polling, and the next real pulse refreshes it on return.
  const sellingWork = view === "selling" ? work : { ...work, pulse: 0 };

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
        <RefreshButton busy={work.busy} onRefresh={work.refresh} />
      </div>

      {/* Open dialogs show their own errors (useClaimedError); the audit has its own feedback. */}
      {view === "audit" ? null : <Feedback work={work} />}

      {tab === "shop" ? (
        <VoucherShop
          authed
          work={work}
          onOrdered={(id) => choose("mine", { order: id })}
          onSell={() => chooseTab("selling")}
          mine={{
            selected: view === "mine",
            count: waiting.buying,
            onChange: (mine) => choose(mine ? "mine" : "shop"),
            view: (
              <VoucherMine
                work={work}
                order={linked.order}
                cardOrder={linked.cardOrder}
                onOrder={(id) =>
                  choose("mine", { order: id, cardOrder: linked.cardOrder })
                }
                onCards={(orderId) =>
                  choose("mine", { order: linked.order, cardOrder: orderId })
                }
                onSellerOrder={(id) => choose("selling", { order: id })}
              />
            ),
          }}
        />
      ) : null}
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
