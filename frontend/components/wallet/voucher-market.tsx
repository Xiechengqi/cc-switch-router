"use client";
/* Hallmark · component: wallet voucher market · Router wallet tokens
 * States: no stock, ready, reserved, payment declared, delivered, redeemed. */
import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { UnderlineTabs } from "@/components/common/underline-tabs";
import { voucherRead, type VoucherAccess } from "@/lib/market-vouchers";
import { action, primary, field, panel, Feedback, useVText, useVoucherActions } from "./voucher-controls";
import { VoucherInventory } from "./voucher-inventory";
import { VoucherOffers, VoucherOrders } from "./voucher-orders";

type View = "shop" | "cards" | "orders" | "redeem";
export function VoucherMarket({
  actor,
  onWalletChanged,
}: {
  actor: string;
  onWalletChanged: () => Promise<unknown>;
}) {
  const t = useVText(),
    params = useSearchParams(),
    work = useVoucherActions(actor);
  const linkOrder = params.get("voucherOrder") || "";
  const cardOrder = params.get("cardOrder") || "";
  const linkedView = params.get("view");
  const view: View = linkOrder
    ? "orders"
    : params.get("task") === "redeem-voucher"
      ? "redeem"
      : linkedView === "cards" || linkedView === "orders"
        ? linkedView
        : params.get("c2cSell") === "1" || params.get("c2c") === "sell"
          ? "cards"
          : "shop";
  const [visitedCards, setVisitedCards] = React.useState(view === "cards");
  const [access, setAccess] = React.useState<VoucherAccess | null>(null),
    [error, setError] = React.useState("");
  const [code, setCode] = React.useState("");
  React.useEffect(() => {
    if (view === "cards") setVisitedCards(true);
  }, [view]);
  React.useEffect(() => {
    let live = true;
    voucherRead<VoucherAccess>("policy")
      .then((v) => {
        if (live) {
          setAccess(v);
          setError("");
        }
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [work.revision]);
  React.useEffect(() => {
    if (work.revision) void onWalletChanged().catch(() => {});
  }, [work.revision, onWalletChanged]);
  const choose = (next: View, id = "") => {
    const url = new URL(window.location.href);
    url.searchParams.delete("c2c");
    url.searchParams.delete("c2cSell");
    url.searchParams.set("task", next === "redeem" ? "redeem-voucher" : "vouchers");
    url.searchParams.set("view", next);
    url.searchParams.delete("voucherOrder");
    url.searchParams.delete("cardOrder");
    if (next === "orders" && id) url.searchParams.set("voucherOrder", id);
    if (next === "cards" && id) url.searchParams.set("cardOrder", id);
    window.history.replaceState(null, "", url);
  };
  return (
    <section className="mx-auto grid w-full min-w-0 max-w-4xl gap-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href="/account/wallet/" className="text-sm text-muted-foreground hover:underline">
            {t("Platform wallet", "平台余额")}
          </Link>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">{t("Voucher market", "卡密市场")}</h1>
        </div>
        <button type="button" className={action} disabled={work.busy} onClick={work.refresh}>
          {t("Refresh", "刷新")}
        </button>
      </header>
      {access?.policy.cutover === false ? (
        <p role="status" className={panel}>
          {t("The voucher market has not opened yet.", "卡密市场尚未启用。")}
        </p>
      ) : (
        access && (
          <>
            <UnderlineTabs
              value={view}
              disabled={work.busy}
              onChange={(v) => choose(v as View)}
              ariaLabel={t("Voucher market", "卡密市场")}
              items={[
                { id: "shop", label: t("Market", "选购卡密") },
                { id: "cards", label: t("My cards", "我的卡密") },
                { id: "orders", label: t("Orders", "交易订单") },
                { id: "redeem", label: t("Redeem", "兑换卡密") },
              ].map((x) => ({ ...x, ariaLabel: x.label }))}
            />
            <Feedback work={work} />
            {view === "shop" && (
              <VoucherOffers access={access} work={work} onOrder={(id) => choose("orders", id)} />
            )}
            {(visitedCards || view === "cards") && (
              <div hidden={view !== "cards"}>
                <VoucherInventory access={access} work={work} orderFilter={cardOrder} />
              </div>
            )}
            {view === "orders" && (
              <VoucherOrders
                work={work}
                initialId={linkOrder}
                onSelect={(id) => choose("orders", id)}
                onInventory={(orderId) => choose("cards", orderId)}
              />
            )}
            {view === "redeem" && (
              <form
                className={panel}
                onSubmit={(e) => {
                  e.preventDefault();
                  if (code.trim())
                    void work.run({ action: "redeemCode", code: code.trim().toUpperCase() }, () => setCode(""));
                }}
              >
                <label className="grid gap-2 font-medium">
                  {t("Voucher code", "充值卡密")}
                  <input
                    className={field}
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
                <button className={primary} disabled={!code.trim() || work.busy}>
                  {t("Redeem to my wallet", "兑换到我的余额")}
                </button>
              </form>
            )}
          </>
        )
      )}
      {error && <p role="alert">{error}</p>}
      {!access && !error && <p role="status">{t("Loading wallet…", "正在加载钱包…")}</p>}
    </section>
  );
}
