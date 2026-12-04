"use client";
/* Voucher shop: anyone can browse; buying needs a signed-in account.
 * States: loading · error · market closed · empty · listings · more pages.
 * Seller payment accounts are never listed. They appear on the order once the
 * buyer has reserved cards. */
import * as React from "react";
import { Button, Modal } from "@heroui/react";
import { ROUTER_OPEN_LOGIN_EVENT } from "@/components/dashboard/client-market/host-utils";
import {
  faceLabel,
  money,
  multiplierText,
  rateText,
  voucherFaces,
  voucherMaxBatch,
  voucherPublicListings,
  type Listing,
  type PublicVoucherMarket,
  type VoucherPricing,
} from "@/lib/market-vouchers";
import { cn } from "@/lib/utils";
import {
  actionButton,
  chip,
  emptyState,
  errorLine,
  LoadMore,
  QuantityStepper,
  useClaimedError,
  useVText,
  type Actions,
} from "./voucher-controls";
import { VoucherListingCard } from "./voucher-card";

export const VOUCHER_CARD_GRID =
  "grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4";

/**
 * The listing as it is now, looked up by id, with the pricing it was read at.
 * `now` is null when it is sold out or taken down, "rate" when it is a CNY
 * listing off sale while the exchange rate is stale, and "unavailable" when it
 * is still listed but not open to buyers.
 */
async function currentListing(listing: Listing): Promise<{
  now: Listing | "rate" | "unavailable" | null;
  pricing: VoucherPricing;
}> {
  const market = await voucherPublicListings(0, "", listing.id);
  const { pricing } = market;
  const found = market.items.find((l) => l.id === listing.id);
  const staleRate =
    listing.currency === "CNY" && pricing.usdCnyRateMicros === null;
  if (found && found.stock > 0 && found.purchasable !== false)
    return { now: found, pricing };
  if (staleRate) return { now: "rate", pricing };
  return { now: found && found.stock > 0 ? "unavailable" : null, pricing };
}

/**
 * The listings for one face filter. A write reloads with "Loading…"; a pulse
 * (0 while hidden) reloads the first page silently, so stock, prices and new
 * listings show up without blanking the cards. After "Load more" the pulse
 * stops replacing the longer list.
 */
function useShopListings(face: number, revision: number, pulse: number) {
  const [market, setMarket] = React.useState<PublicVoucherMarket | null>(null);
  const [error, setError] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  /** "Load more" is reading the next page: the button stays, busy. */
  const [loadingMore, setLoadingMore] = React.useState(false);
  /** The cursor of the read that failed, so "Retry" continues from it. */
  const [failed, setFailed] = React.useState("");
  const generation = React.useRef(0);
  const inFlight = React.useRef(false);
  const pages = React.useRef(0);
  const shown = React.useRef(face);
  const load = React.useCallback(
    async (before = "", silent = false) => {
      if (silent && (inFlight.current || pages.current > 1)) return;
      const request = ++generation.current;
      inFlight.current = true;
      if (!silent) {
        if (before) setLoadingMore(true);
        else setLoading(true);
        setError("");
      }
      try {
        const page = await voucherPublicListings(face, before);
        if (request !== generation.current) return;
        setMarket((old) =>
          before && old
            ? { ...page, items: [...old.items, ...page.items] }
            : page,
        );
        pages.current = before ? pages.current + 1 : 1;
        if (silent) setError("");
      } catch (e) {
        if (request === generation.current && !silent) {
          setError(e instanceof Error ? e.message : String(e));
          setFailed(before);
        }
      } finally {
        if (request === generation.current) {
          inFlight.current = false;
          if (!silent) {
            setLoading(false);
            setLoadingMore(false);
          }
        }
      }
    },
    [face],
  );
  React.useEffect(() => {
    // Only a new face filter blanks the cards; a write keeps them until the reload.
    if (shown.current !== face) {
      shown.current = face;
      setMarket(null);
    }
    pages.current = 0;
    void load();
    return () => {
      generation.current++;
      inFlight.current = false;
      setLoadingMore(false);
    };
  }, [face, load, revision]);
  const latest = React.useRef(load);
  latest.current = load;
  React.useEffect(() => {
    if (pulse) void latest.current("", true);
  }, [pulse]);
  return {
    market,
    error,
    loading,
    loadingMore,
    load,
    retry: () => void load(failed),
  };
}

export function VoucherShop({
  authed,
  work,
  onOrdered,
  onSell,
  mine,
}: {
  authed: boolean;
  work: Actions;
  onOrdered: (orderId: string) => void;
  /** Opens the Selling tab; absent when signed out. */
  onSell?: () => void;
  /**
   * The "Mine" tab, first in the value filter as in the Share and Client
   * shops: while selected, `view` (the buyer's orders and cards) replaces the
   * listings. `count` is the orders waiting for the buyer's payment.
   */
  mine?: {
    selected: boolean;
    count: number;
    onChange: (mine: boolean) => void;
    view: React.ReactNode;
  };
}) {
  const t = useVText();
  const [face, setFace] = React.useState(0);
  const showMine = !!mine?.selected;
  // "Mine" stays mounted once opened, so its pages and filters survive a switch.
  const [visitedMine, setVisitedMine] = React.useState(showMine);
  React.useEffect(() => {
    if (showMine) setVisitedMine(true);
  }, [showMine]);
  const [buying, setBuying] = React.useState<Listing | null>(null);
  // The listings do not poll while "Mine" replaces them.
  const { market, error, loading, loadingMore, load, retry } = useShopListings(
    face,
    work.revision,
    showMine ? 0 : work.pulse,
  );
  const items = market?.items ?? [];
  const faces = [0, ...voucherFaces];

  const buy = (listing: Listing) => {
    if (!authed) {
      window.dispatchEvent(new CustomEvent(ROUTER_OPEN_LOGIN_EVENT));
      return;
    }
    work.setError("");
    setBuying(listing);
  };

  return (
    <section
      aria-label={t("Voucher shop", "卡密选购")}
      className="grid min-w-0 gap-3"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div
          role="tablist"
          aria-label={t("Card value", "面额")}
          className="-m-1 flex min-w-0 flex-1 basis-full items-center gap-1 overflow-x-auto p-1 sm:basis-auto"
        >
          {mine ? (
            <button
              type="button"
              role="tab"
              aria-selected={showMine}
              title={t(
                "Your orders, your cards and redeeming a code",
                "你的买入订单、持有的卡密和卡密兑换",
              )}
              className={chip(showMine)}
              onClick={() => mine.onChange(true)}
            >
              {t("Mine", "我的")}
              {mine.count ? (
                <span
                  className={cn(
                    "tabular-nums",
                    showMine ? "text-sky-600" : "text-amber-600",
                  )}
                >
                  {mine.count}
                </span>
              ) : null}
            </button>
          ) : null}
          {faces.map((value) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={!showMine && face === value}
              className={chip(!showMine && face === value)}
              onClick={() => {
                setFace(value);
                if (showMine) mine?.onChange(false);
              }}
            >
              {value ? faceLabel(value) : t("All", "全部")}
            </button>
          ))}
        </div>
      </div>

      {mine && visitedMine ? (
        <div hidden={!showMine} className="grid min-w-0">
          {mine.view}
        </div>
      ) : null}

      {!showMine && error ? (
        <div
          role="alert"
          className={cn(
            errorLine,
            "flex flex-wrap items-center justify-between gap-2",
          )}
        >
          <span className="min-w-0 break-words">{error}</span>
          <Button
            size="sm"
            variant="outline"
            className={actionButton}
            onPress={retry}
          >
            {t("Retry", "重试")}
          </Button>
        </div>
      ) : null}

      {showMine ? null : market && !market.trading ? (
        <div className={emptyState}>
          <p>
            {t(
              "The voucher market is not taking new orders yet.",
              "卡密市场暂未开放新交易。",
            )}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            {t(
              "Open orders, your cards and redeeming are not affected.",
              "进行中的订单、已持有的卡密和兑换不受影响。",
            )}
          </p>
        </div>
      ) : market && !items.length && !loading ? (
        <div className={emptyState}>
          <p>
            {face
              ? t(
                  `No ${faceLabel(face)} cards for sale right now.`,
                  `暂无 ${faceLabel(face)} 面额的在售卡密。`,
                )
              : t("No cards for sale right now.", "暂无在售卡密。")}
          </p>
          {onSell ? (
            <p className="mt-1 text-xs text-slate-400">
              {t("Have spare balance? ", "有闲置余额？")}
              <button
                type="button"
                className="font-medium text-accent underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={onSell}
              >
                {t("Sell cards under Selling", "去「挂售」发行并出售卡密")}
              </button>
            </p>
          ) : null}
        </div>
      ) : null}

      {!showMine && items.length ? (
        <ul className={VOUCHER_CARD_GRID}>
          {items.map((listing) => (
            <VoucherListingCard
              key={listing.id}
              listing={listing}
              authed={authed}
              busy={work.busy}
              onBuy={() => buy(listing)}
            />
          ))}
        </ul>
      ) : null}

      {/* "Load more" stays in place while its page loads, so focus is not lost. */}
      {showMine ? null : loading ? (
        <p role="status" className="py-6 text-center text-sm text-slate-500">
          {t("Loading…", "加载中…")}
        </p>
      ) : market?.next ? (
        <LoadMore list={{ next: market.next, loadingMore, load }} />
      ) : null}

      {buying && market ? (
        <VoucherBuyDialog
          listing={buying}
          paymentMinutes={market.paymentMinutes}
          pricing={market.pricing}
          work={work}
          onClose={() => setBuying(null)}
          onChanged={() => void load("", true)}
          onOrdered={(id) => {
            setBuying(null);
            onOrdered(id);
          }}
        />
      ) : null}
    </section>
  );
}

function VoucherBuyDialog({
  listing: opened,
  paymentMinutes,
  pricing: openedPricing,
  work,
  onClose,
  onChanged,
  onOrdered,
}: {
  listing: Listing;
  paymentMinutes: number;
  pricing: VoucherPricing;
  work: Actions;
  onClose: () => void;
  /** The listing changed under the buyer; the shop rereads its cards. */
  onChanged: () => void;
  onOrdered: (orderId: string) => void;
}) {
  const t = useVText();
  // A failed buy shows here, not again on the page behind.
  useClaimedError(work);
  /** The terms on screen; replaced by the current ones after a refused buy. */
  const [listing, setListing] = React.useState(opened);
  /**
   * What changed since the buyer last looked; null when nothing did. "price"
   * is a rate move alone; "rate" means the rate went stale and CNY is off sale.
   */
  const [changed, setChanged] = React.useState<
    "terms" | "price" | "gone" | "rate" | "unavailable" | null
  >(null);
  /** The pricing behind the price on screen; a recheck brings the current one. */
  const [pricing, setPricing] = React.useState(openedPricing);
  const [checking, setChecking] = React.useState(false);
  const max = Math.min(voucherMaxBatch, listing.stock);
  const [quantity, setN] = React.useState(1);
  const n = Math.min(quantity, Math.max(1, max));
  const gone =
    changed === "gone" || changed === "rate" || changed === "unavailable";
  const price = listing.priceMinor;
  const valid = !gone && !checking && price !== null && n >= 1 && n <= max;
  const rate = listing.currency === "CNY" ? pricing.usdCnyRateMicros : null;
  const close = () => {
    if (!work.busy) onClose();
  };
  /** A refused buy may mean the stock or price moved: show the current terms. */
  const recheck = async () => {
    setChecking(true);
    try {
      const { now, pricing: current } = await currentListing(listing);
      setPricing(current);
      if (typeof now !== "object" || !now) {
        // Off sale: the notice below explains it in place of the refusal.
        work.setError("");
        onChanged();
        setChanged(now ?? "gone");
        return;
      }
      const terms =
        now.version !== listing.version ||
        now.priceMinor !== listing.priceMinor;
      if (now.stock !== listing.stock || terms) {
        onChanged();
        setListing(now);
      }
      // Stock alone, or nothing, moved: the refusal had another reason
      // (its coded error stays).
      if (!terms) return;
      work.setError("");
      setChanged(
        now.version === listing.version && now.stock === listing.stock
          ? "price"
          : "terms",
      );
    } catch {
      // Could not reread: the error from the buy stays as it is.
    } finally {
      setChecking(false);
    }
  };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!valid || work.busy) return;
    setChanged(null);
    const receipt = await work.run(
      {
        action: "buy",
        listingId: listing.id,
        version: listing.version,
        quantity: n,
        priceMinor: price,
      },
      (r) => onOrdered(r.id),
    );
    if (!receipt) await recheck();
  };
  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(open) => (open ? undefined : close())}
    >
      <Modal.Container placement="center" className="p-0 sm:p-4">
        <Modal.Dialog className="light flex max-h-dvh w-full max-w-none flex-col overflow-hidden rounded-none bg-card text-card-foreground sm:max-h-[calc(100dvh-2rem)] sm:max-w-md sm:rounded-xl">
          <form
            className="flex min-h-0 flex-1 flex-col"
            onSubmit={(e) => void submit(e)}
          >
            <Modal.CloseTrigger isDisabled={work.busy} />
            <Modal.Header>
              <Modal.Heading>
                {t(
                  `Buy ${faceLabel(listing.faceMinor)} cards`,
                  `购买 ${faceLabel(listing.faceMinor)} 卡密`,
                )}
              </Modal.Heading>
            </Modal.Header>
            <Modal.Body className="grid min-h-0 content-start gap-4 overflow-y-auto">
              <div className="grid gap-1.5">
                <span className="text-sm font-medium text-slate-700">
                  {t("Number of cards", "购买张数")}
                </span>
                <QuantityStepper
                  value={n}
                  max={max}
                  total={listing.stock}
                  onChange={setN}
                  label={t("Number of cards", "购买张数")}
                  disabled={work.busy || gone}
                />
                {listing.stock > voucherMaxBatch ? (
                  <span className="text-xs text-slate-500">
                    {t(
                      `${voucherMaxBatch} per order`,
                      `每单最多 ${voucherMaxBatch} 张`,
                    )}
                  </span>
                ) : null}
              </div>
              <dl className="grid gap-2 rounded-lg border border-slate-300 bg-slate-50 p-3 text-sm">
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-slate-600">
                    {t("Balance you get", "到账余额")}
                  </dt>
                  <dd className="font-semibold tabular-nums text-slate-900">
                    {valid ? money(listing.faceMinor * n) : "—"}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-slate-600">
                    {t("You pay the seller", "向卖家支付")}
                  </dt>
                  <dd className="font-semibold tabular-nums text-slate-900">
                    {valid ? money(price * n, listing.currency) : "—"}
                  </dd>
                </div>
                {rate !== null && valid ? (
                  <div className="flex items-baseline justify-between gap-3 text-xs">
                    <dt className="shrink-0 text-slate-500">
                      {t("Priced at", "计价")}
                    </dt>
                    <dd className="min-w-0 break-words text-right tabular-nums text-slate-600">
                      {t(
                        `USD/CNY ${rateText(rate)} × ${multiplierText(listing.effectiveBps)}`,
                        `汇率 ${rateText(rate)} × 倍率 ${multiplierText(listing.effectiveBps)}`,
                      )}
                    </dd>
                  </div>
                ) : null}
                <div className="flex items-baseline justify-between gap-3 text-xs">
                  <dt className="shrink-0 text-slate-500">
                    {t("Pay by", "付款方式")}
                  </dt>
                  <dd className="min-w-0 break-words text-right text-slate-600">
                    {listing.method}
                  </dd>
                </div>
              </dl>
              <ol className="grid list-decimal gap-1 pl-5 text-xs leading-5 text-slate-500">
                <li>
                  {t(
                    "Reserving locks this price and shows the seller’s payment details on the order.",
                    "锁卡即锁定当前售价，订单里会显示卖家的收款资料。",
                  )}
                </li>
                <li>
                  {t(
                    `Pay within ${paymentMinutes} minutes, then mark the order as paid.`,
                    `请在 ${paymentMinutes} 分钟内付款，并在订单中点击「我已付款」。`,
                  )}
                </li>
                <li>
                  {t(
                    "Once the seller confirms the payment, the cards are yours to redeem.",
                    "卖家确认收款后交卡，兑换后余额立即到账。",
                  )}
                </li>
              </ol>
              {changed ? (
                <p
                  role="alert"
                  className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800"
                >
                  {changed === "rate"
                    ? t(
                        "The exchange rate could not be updated, so CNY listings are paused. Nothing was reserved; try again later.",
                        "人民币汇率暂时无法更新，人民币挂售暂停出售，未锁定任何卡密，请稍后再试。",
                      )
                    : changed === "price"
                      ? t(
                          "The exchange rate just updated. The price above is current; check it and reserve again.",
                          "汇率刚刚更新，上方已是最新售价，请核对后重新锁卡。",
                        )
                      : changed === "unavailable"
                        ? t(
                            "This listing is not open to buyers right now. Nothing was reserved; try again later.",
                            "该挂售暂不可购，未锁定任何卡密，请稍后再试。",
                          )
                        : gone
                          ? t(
                              "This listing has just sold out or been taken down. Nothing was reserved.",
                              "该挂售刚刚售罄或已下架，未锁定任何卡密。",
                            )
                          : t(
                              "Another buyer or the seller just changed this listing. The stock and price above are current; check them and reserve again.",
                              "该挂售刚被其他买家或卖家更新，上方已是最新库存和售价，请核对后重新锁卡。",
                            )}
                </p>
              ) : null}
              {work.error ? (
                <p role="alert" className={cn(errorLine, "break-words")}>
                  {work.error}
                </p>
              ) : null}
            </Modal.Body>
            <Modal.Footer className="flex-wrap justify-end gap-2">
              <Button
                variant="ghost"
                className="min-h-11"
                isDisabled={work.busy}
                onPress={close}
              >
                {gone ? t("Close", "关闭") : t("Cancel", "取消")}
              </Button>
              {gone ? null : (
                <Button
                  type="submit"
                  variant="primary"
                  className="min-h-11"
                  isDisabled={!valid || work.busy}
                >
                  {work.busy
                    ? t("Reserving…", "正在锁卡…")
                    : checking
                      ? t("Checking the listing…", "正在核对挂售…")
                      : t("Reserve cards", "确认锁卡")}
                </Button>
              )}
            </Modal.Footer>
          </form>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
