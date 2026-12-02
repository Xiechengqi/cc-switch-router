"use client";
/* Voucher shop: anyone can browse; buying needs a signed-in account.
 * States: loading · error · market closed · empty · listings · more pages.
 * Seller payment accounts are never listed. They appear on the order once the
 * buyer has reserved cards. */
import * as React from "react";
import { Button, Modal } from "@heroui/react";
import { Ticket } from "lucide-react";
import { ROUTER_OPEN_LOGIN_EVENT } from "@/components/dashboard/client-market/host-utils";
import {
  faceLabel,
  money,
  voucherFaces,
  voucherMaxBatch,
  voucherPublicListings,
  type Listing,
  type PublicVoucherMarket,
} from "@/lib/market-vouchers";
import { cn } from "@/lib/utils";
import {
  chip,
  emptyState,
  errorLine,
  QuantityStepper,
  useClaimedError,
  useVText,
  type Actions,
} from "./voucher-controls";

export const VOUCHER_CARD_GRID =
  "grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4";

/** What one dollar of balance costs on this listing, to compare sellers. */
function unitPrice(listing: Listing) {
  return money(
    Math.round((listing.priceMinor * 100) / listing.faceMinor),
    listing.currency,
  );
}

function useShopListings(face: number, revision: number) {
  const [market, setMarket] = React.useState<PublicVoucherMarket | null>(null);
  const [error, setError] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const generation = React.useRef(0);
  const load = React.useCallback(
    async (before = "") => {
      const request = ++generation.current;
      setLoading(true);
      setError("");
      try {
        const page = await voucherPublicListings(face, before);
        if (request !== generation.current) return;
        setMarket((old) =>
          before && old
            ? { ...page, items: [...old.items, ...page.items] }
            : page,
        );
      } catch (e) {
        if (request === generation.current)
          setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (request === generation.current) setLoading(false);
      }
    },
    [face],
  );
  React.useEffect(() => {
    setMarket(null);
    void load();
    return () => {
      generation.current++;
    };
  }, [load, revision]);
  return { market, error, loading, load };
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
  const [buying, setBuying] = React.useState<Listing | null>(null);
  const { market, error, loading, load } = useShopListings(face, work.revision);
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

      {showMine ? mine?.view : null}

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
            className="h-9"
            onPress={() => void load()}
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
            <li
              key={listing.id}
              className="flex min-w-0 flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition-shadow duration-200 hover:border-slate-300 hover:shadow-md"
            >
              <div className="flex min-w-0 items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs text-slate-500">
                    {t("Balance per card", "每张到账余额")}
                  </p>
                  <p className="text-2xl font-semibold tabular-nums tracking-tight text-slate-900">
                    {faceLabel(listing.faceMinor)}
                  </p>
                </div>
                <span className="flex shrink-0 items-center gap-1">
                  {listing.mine ? (
                    <span className="rounded-md bg-sky-100 px-2 py-0.5 text-xs font-semibold text-sky-800">
                      {t("Mine", "我的")}
                    </span>
                  ) : null}
                  <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs tabular-nums text-slate-600">
                    {t("Stock", "库存")} {listing.stock}
                  </span>
                </span>
              </div>
              <dl className="grid gap-1 text-sm">
                <div className="flex min-w-0 items-baseline justify-between gap-2">
                  <dt className="text-slate-500">{t("Price", "售价")}</dt>
                  <dd className="font-semibold tabular-nums text-slate-900">
                    {money(listing.priceMinor, listing.currency)}
                  </dd>
                </div>
                <div className="flex min-w-0 items-baseline justify-between gap-2 text-xs">
                  <dt className="text-slate-500">
                    {t("Per $1 of balance", "每 $1 余额")}
                  </dt>
                  <dd className="tabular-nums text-slate-600">
                    {unitPrice(listing)}
                  </dd>
                </div>
                <div className="flex min-w-0 items-baseline justify-between gap-2 text-xs">
                  <dt className="shrink-0 text-slate-500">
                    {t("Pay by", "付款方式")}
                  </dt>
                  <dd
                    className="min-w-0 truncate text-slate-600"
                    title={listing.method}
                  >
                    {listing.method}
                  </dd>
                </div>
                {listing.sellerTag && !listing.mine ? (
                  <div className="flex min-w-0 items-baseline justify-between gap-2 text-xs">
                    <dt className="shrink-0 text-slate-500">
                      {t("Seller", "卖家")}
                    </dt>
                    <dd className="truncate tabular-nums text-slate-600">
                      #{listing.sellerTag}
                    </dd>
                  </div>
                ) : null}
              </dl>
              {listing.mine ? (
                // Buyers see this card as it is; the seller manages it under Selling.
                <Button
                  size="sm"
                  variant="ghost"
                  className="mt-auto h-9 w-full"
                  isDisabled={!onSell}
                  onPress={onSell}
                >
                  {t("Your listing · manage", "你的挂售 · 去管理")}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-auto h-9 w-full"
                  isDisabled={work.busy}
                  onPress={() => buy(listing)}
                >
                  <Ticket className="size-4" aria-hidden />
                  {authed
                    ? t("Buy", "购买")
                    : t("Sign in to buy", "登录后购买")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : null}

      {showMine ? null : loading ? (
        <p role="status" className="py-6 text-center text-sm text-slate-500">
          {t("Loading…", "加载中…")}
        </p>
      ) : market?.next ? (
        <Button
          size="sm"
          variant="outline"
          className="h-9 justify-self-center"
          onPress={() => void load(market.next!)}
        >
          {t("Load more", "加载更多")}
        </Button>
      ) : null}

      {buying && market ? (
        <VoucherBuyDialog
          listing={buying}
          paymentMinutes={market.paymentMinutes}
          work={work}
          onClose={() => setBuying(null)}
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
  listing,
  paymentMinutes,
  work,
  onClose,
  onOrdered,
}: {
  listing: Listing;
  paymentMinutes: number;
  work: Actions;
  onClose: () => void;
  onOrdered: (orderId: string) => void;
}) {
  const t = useVText();
  // A failed buy shows here, not again on the page behind.
  useClaimedError(work);
  const max = Math.min(voucherMaxBatch, listing.stock);
  const [n, setN] = React.useState(1);
  const valid = n >= 1 && n <= max;
  const close = () => {
    if (!work.busy) onClose();
  };
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!valid || work.busy) return;
    void work.run(
      {
        action: "buy",
        listingId: listing.id,
        version: listing.version,
        quantity: n,
      },
      (receipt) => onOrdered(receipt.id),
    );
  };
  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(open) => (open ? undefined : close())}
    >
      <Modal.Container placement="center" className="p-0 sm:p-4">
        <Modal.Dialog className="light flex max-h-dvh w-full max-w-none flex-col overflow-hidden rounded-none bg-card text-card-foreground sm:max-h-[calc(100dvh-2rem)] sm:max-w-md sm:rounded-xl">
          <form className="flex min-h-0 flex-1 flex-col" onSubmit={submit}>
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
                  disabled={work.busy}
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
                    {valid
                      ? money(listing.priceMinor * n, listing.currency)
                      : "—"}
                  </dd>
                </div>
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
                    "Reserving shows the seller’s payment details on the order.",
                    "锁卡后，订单里会显示卖家的收款资料。",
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
                {t("Cancel", "取消")}
              </Button>
              <Button
                type="submit"
                variant="primary"
                className="min-h-11"
                isDisabled={!valid || work.busy}
              >
                {work.busy
                  ? t("Reserving…", "正在锁卡…")
                  : t("Reserve cards", "确认锁卡")}
              </Button>
            </Modal.Footer>
          </form>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
