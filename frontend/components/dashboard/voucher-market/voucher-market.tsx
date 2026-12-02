"use client";
/* Voucher market page: the main way Router balance changes hands.
 * Buyers pay a seller directly for prepaid balance cards; sellers turn spare
 * balance (and Provider earnings, which cannot be withdrawn) into cash.
 * Views: shop (public), orders, my cards, redeem. The view lives in `?view=`;
 * `?order=` opens one order and `?cardOrder=` filters cards to one order. */
import * as React from "react";
import { Button } from "@heroui/react";
import { Loader2, RefreshCw } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useAuth } from "@/components/auth/auth-provider";
import { ROUTER_OPEN_LOGIN_EVENT } from "@/components/dashboard/client-market/host-utils";
import { InfoHint } from "@/components/common/info-hint";
import { SegmentedControl } from "@/components/common/segmented-control";
import { voucherMarketView, type VoucherMarketView } from "@/lib/dashboard-nav";
import { voucherRead, type VoucherAccess } from "@/lib/market-vouchers";
import { replaceCurrentSearch } from "@/lib/url-search";
import { cn } from "@/lib/utils";
import {
  Feedback,
  errorLine,
  field,
  panel,
  useVText,
  useVoucherActions,
} from "./voucher-controls";
import { VoucherInventory } from "./voucher-inventory";
import { VoucherOrders } from "./voucher-orders";
import { VoucherShop } from "./voucher-shop";

type Linked = { view: VoucherMarketView; order: string; cardOrder: string };

export function VoucherMarketPage() {
  const t = useVText();
  const { session, loading: authLoading } = useAuth();
  const searchParams = useSearchParams();
  const actor = session?.authenticated ? session.user?.id || "" : "";
  const [linked, setLinked] = React.useState<Linked>(() => ({
    view: voucherMarketView(searchParams.get("view")),
    order: searchParams.get("order") || "",
    cardOrder: searchParams.get("cardOrder") || "",
  }));
  const choose = React.useCallback((view: VoucherMarketView, id = "") => {
    const next: Linked = {
      view,
      order: view === "orders" ? id : "",
      cardOrder: view === "cards" ? id : "",
    };
    setLinked(next);
    replaceCurrentSearch((params) => {
      if (view === "shop") params.delete("view");
      else params.set("view", view);
      if (next.order) params.set("order", next.order);
      else params.delete("order");
      if (next.cardOrder) params.set("cardOrder", next.cardOrder);
      else params.delete("cardOrder");
    });
  }, []);
  // Links to this page with another query (notifications, the navbar tab, the
  // wallet's redeem link) arrive as router navigations; follow them.
  // Writes from `choose` use replaceCurrentSearch, which this hook never sees.
  const query = searchParams.toString();
  const lastQuery = React.useRef(query);
  React.useEffect(() => {
    if (query === lastQuery.current) return;
    lastQuery.current = query;
    const params = new URLSearchParams(query);
    setLinked({
      view: voucherMarketView(params.get("view")),
      order: params.get("order") || "",
      cardOrder: params.get("cardOrder") || "",
    });
  }, [query]);

  const intro = t(
    "Prepaid Router balance sold by other users. Pay the seller directly; once they confirm, the cards redeem into your balance at once. Selling turns spare balance or Provider earnings into cash.",
    "由其他用户出售的平台余额预付卡。直接向卖家付款，卖家确认收款后交卡，兑换后余额立即到账。也可以把闲置余额或供应商收益发行成卡密卖出。",
  );

  return (
    <main className="mx-auto grid w-full max-w-7xl gap-5 px-1 pb-10">
      <h1 className="sr-only">{t("Voucher market", "卡密市场")}</h1>
      {authLoading ? (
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
          linked={linked}
          choose={choose}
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
            {wanted === "redeem"
              ? t("Sign in to redeem a voucher.", "登录后即可兑换卡密。")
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

function SignedInMarket({
  actor,
  linked,
  choose,
  intro,
}: {
  actor: string;
  linked: Linked;
  choose: (view: VoucherMarketView, id?: string) => void;
  intro: string;
}) {
  const t = useVText();
  const work = useVoucherActions(actor);
  const [access, setAccess] = React.useState<VoucherAccess | null>(null);
  const [accessError, setAccessError] = React.useState("");
  const [visitedCards, setVisitedCards] = React.useState(
    linked.view === "cards",
  );
  const view = linked.view;

  React.useEffect(() => {
    if (view === "cards") setVisitedCards(true);
  }, [view]);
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
  }, [work.revision]);

  const items: { id: VoucherMarketView; label: string }[] = [
    { id: "shop", label: t("Buy", "选购") },
    { id: "orders", label: t("Orders", "订单") },
    { id: "cards", label: t("My cards", "我的卡密") },
    { id: "redeem", label: t("Redeem", "兑换") },
  ];

  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div className="flex min-w-0 items-center gap-1">
          <SegmentedControl
            value={view}
            onChange={(next) => {
              work.setError("");
              choose(next);
            }}
            ariaLabel={t("Voucher market", "卡密市场")}
            size="sm"
            items={items}
          />
          <InfoHint>{intro}</InfoHint>
        </div>
        <RefreshButton busy={work.busy} onRefresh={work.refresh} />
      </div>

      {/* On the shop, a failed buy shows inside its dialog. */}
      {view !== "shop" || !work.error ? <Feedback work={work} /> : null}

      {view === "shop" ? (
        <VoucherShop
          authed
          work={work}
          onOrdered={(id) => choose("orders", id)}
          onSell={() => choose("cards")}
        />
      ) : null}
      {view === "orders" ? (
        <VoucherOrders
          work={work}
          initialId={linked.order}
          onSelect={(id) => choose("orders", id)}
          onInventory={(orderId) => choose("cards", orderId)}
        />
      ) : null}
      {/* Kept mounted once opened so an unsaved export draft survives a tab switch. */}
      {visitedCards ? (
        <div hidden={view !== "cards"}>
          {access ? (
            <VoucherInventory
              access={access}
              work={work}
              orderFilter={linked.cardOrder}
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
        </div>
      ) : null}
      {view === "redeem" ? <RedeemForm work={work} /> : null}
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

function RedeemForm({ work }: { work: ReturnType<typeof useVoucherActions> }) {
  const t = useVText();
  const [code, setCode] = React.useState("");
  return (
    <section
      aria-labelledby="voucher-redeem-heading"
      className="grid min-w-0 gap-3"
    >
      <form
        className={cn(panel, "max-w-xl")}
        onSubmit={(e) => {
          e.preventDefault();
          if (code.trim())
            void work.run(
              { action: "redeemCode", code: code.trim().toUpperCase() },
              () => setCode(""),
            );
        }}
      >
        <div className="grid gap-1">
          <h2
            id="voucher-redeem-heading"
            className="text-base font-semibold tracking-tight text-slate-900"
          >
            {t("Redeem a voucher code", "兑换卡密")}
          </h2>
          <p className="text-sm text-slate-500">
            {t(
              "Paste a code from an exported TXT file. Its value goes into your balance at once; each code works once.",
              "粘贴导出的 TXT 文件里的卡密，面额立即兑入你的余额；每个卡密只能兑换一次。",
            )}
          </p>
        </div>
        <label className="grid gap-1.5 text-sm font-medium text-slate-700">
          {t("Voucher code", "卡密")}
          <input
            className={cn(field, "font-mono")}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={64}
            required
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="VC-…"
          />
        </label>
        <Button
          type="submit"
          variant="primary"
          className="h-9 justify-self-start"
          isDisabled={!code.trim() || work.busy}
        >
          {t("Redeem to my balance", "兑换到我的余额")}
        </Button>
      </form>
      <p className="max-w-xl text-xs leading-5 text-slate-500">
        {t(
          "Cards bought here arrive in My cards; redeem them there with one click.",
          "在本市场买到的卡密会出现在「我的卡密」，在那里一键兑换即可。",
        )}
      </p>
    </section>
  );
}
