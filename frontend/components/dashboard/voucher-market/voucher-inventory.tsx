"use client";
import * as React from "react";
import { Button } from "@heroui/react";
import { ChevronRight, Plus, Wallet } from "lucide-react";
import {
  faceLabel,
  money,
  multiplierText,
  type ExportBatch,
  type Listing,
  type ListingHiddenReason,
  type VoucherAccess,
  type VoucherPaymentProfile,
} from "@/lib/market-vouchers";
import { cn } from "@/lib/utils";
import {
  action,
  Count,
  errorLine,
  heading,
  PageEnd,
  ShortId,
  useVoucherList,
  useVoucherView,
  useVText,
  type Actions,
} from "./voucher-controls";
import { VoucherCardGrid } from "./voucher-cards";
import {
  IssueDialog,
  issueCapacity,
  PaymentDialog,
} from "./voucher-selling-dialogs";

/** Why buyers cannot see a price tier; null means it is on sale. */
const hiddenText: Record<ListingHiddenReason, [string, string]> = {
  empty: ["No stock left", "库存为 0"],
  closed: ["Market paused", "市场暂停新交易"],
  unverified: ["Email not verified", "账户邮箱未验证"],
  suspended: ["Selling suspended", "出售资格已暂停"],
  overdue: ["A paid order is overdue", "有逾期未处理的已付款订单"],
  rate: ["Exchange rate unavailable", "汇率暂不可用"],
};
const amberNote =
  "rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800";

type Dialog =
  | { kind: "issue"; face?: number; quantity?: number }
  | { kind: "payment"; then?: Dialog };

/**
 * Selling, card by card: issue from the balance (optionally listing at once),
 * then select cards to list, reprice, withdraw, export or redeem. Cards at
 * the same face and multiplier make one offer in the shop. Payment details
 * live in one seller-wide setup.
 */
export function VoucherInventory({
  access,
  work,
  orderFilter,
  onClearFilter,
}: {
  access: VoucherAccess;
  work: Actions;
  orderFilter: string;
  onClearFilter: () => void;
}) {
  const t = useVText();
  const payment = useVoucherView<{ payment: VoucherPaymentProfile | null }>(
    "paymentProfile",
    work,
  );
  const own = useVoucherList<Listing>("myListings", work);
  const exports = useVoucherList<ExportBatch>("exports", work);
  const profile = payment.data?.payment ?? null;
  const [dialog, setDialog] = React.useState<Dialog | null>(null);
  const capacity = issueCapacity(access);
  const listings = own.items;
  // Tiers buyers cannot see though they hold stock (an empty one is just sold out).
  const hidden = listings.filter(
    (l) => l.hiddenReason && l.hiddenReason !== "empty",
  );

  // A link to a card's order lands here; close whatever was open.
  React.useEffect(() => setDialog(null), [orderFilter]);

  const open = (next: Dialog) => {
    work.setError("");
    setDialog(next);
  };
  const cancel = () => {
    work.setError("");
    setDialog(null);
  };
  const ready = !!payment.data && !payment.loading && !own.loading;

  return (
    <section aria-labelledby="voucher-stock" className="grid min-w-0 gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h2 id="voucher-stock" className={heading}>
          {t("Inventory", "库存")}
        </h2>
        <span className="whitespace-nowrap text-xs text-slate-500">
          {t("Available to issue", "可制卡余额")}{" "}
          <span className="font-medium tabular-nums text-slate-700">
            {money(capacity.budget)}
          </span>
        </span>
        <div className="ml-auto flex min-w-0 flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            className="h-9 min-w-0 max-w-full shrink"
            isDisabled={!payment.data || work.busy}
            onPress={() => open({ kind: "payment" })}
          >
            <Wallet className="h-4 w-4 shrink-0" aria-hidden />
            {t("Payment setup", "收款设置")}
            {profile ? (
              <span className="min-w-0 max-w-[9rem] truncate font-normal text-slate-500">
                · {profile.method} {profile.currency}
              </span>
            ) : payment.data ? (
              <span className="font-normal text-amber-700">
                · {t("not set", "未设置")}
              </span>
            ) : null}
          </Button>
          <Button
            size="sm"
            variant={listings.length ? "outline" : "primary"}
            className="h-9 shrink-0"
            isDisabled={!ready || work.busy || capacity.budget < 100}
            onPress={() => open({ kind: "issue" })}
          >
            <Plus className="h-4 w-4" aria-hidden />
            {t("Issue cards", "制卡")}
          </Button>
        </div>
      </div>

      {!access.outflowsOpen ? (
        <p role="status" className={amberNote}>
          {t(
            "Wallet transfers are paused: listing and repricing wait until they resume. You can still issue, withdraw, view or redeem unused cards.",
            "钱包暂停转出：挂售和改价需等恢复后进行；仍可制卡、撤回、查看或兑回未使用的卡片。",
          )}
        </p>
      ) : null}

      {payment.error || own.error ? (
        <div
          role="alert"
          className={cn(
            errorLine,
            "flex flex-wrap items-center justify-between gap-2",
          )}
        >
          <span className="min-w-0 break-words">
            {payment.error || own.error}
          </span>
          <button
            type="button"
            className={action}
            onClick={() => {
              payment.retry();
              void own.load();
            }}
          >
            {t("Retry", "重试")}
          </button>
        </div>
      ) : null}

      {hidden.length ? (
        <div role="status" className={cn(amberNote, "grid gap-1")}>
          <span className="font-medium">
            {t(
              "Some cards on sale are hidden from buyers:",
              "以下挂售暂时对买家不可见：",
            )}
          </span>
          <ul className="grid gap-0.5 text-xs">
            {hidden.map((l) => (
              <li key={l.id} className="tabular-nums">
                {faceLabel(l.faceMinor)} · {multiplierText(l.effectiveBps)} ·{" "}
                {t(`${l.stock} card(s)`, `${l.stock} 张`)} —{" "}
                {t(...hiddenText[l.hiddenReason!])}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <VoucherCardGrid
        mode="selling"
        work={work}
        orderFilter={orderFilter}
        onClearFilter={onClearFilter}
        access={access}
        profile={profile}
        listings={listings}
        onNeedPayment={() => open({ kind: "payment" })}
      />

      <ExportHistory exports={exports} />

      {dialog?.kind === "issue" ? (
        <IssueDialog
          access={access}
          work={work}
          listings={listings}
          profile={profile}
          initialFace={dialog.face}
          initialQuantity={dialog.quantity}
          onSetUpPayment={(choice) =>
            open({ kind: "payment", then: { kind: "issue", ...choice } })
          }
          onCancel={cancel}
          onDone={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === "payment" ? (
        <PaymentDialog
          work={work}
          profile={profile}
          listings={listings}
          onCancel={() => (dialog.then ? open(dialog.then) : cancel())}
          onDone={() => setDialog(dialog.then ?? null)}
        />
      ) : null}
    </section>
  );
}

/**
 * Codes exported before cards had on-site codes: read-only now. Those codes
 * stay redeemable; they can no longer be shown.
 */
function ExportHistory({
  exports,
}: {
  exports: ReturnType<typeof useVoucherList<ExportBatch>>;
}) {
  const t = useVText();
  if (!exports.items.length && !exports.error) return null;
  const states = {
    draft: ["bg-slate-300", "text-slate-400", t("Not finished", "未完成")],
    active: ["bg-emerald-500", "text-emerald-700", t("Exported", "已导出")],
    void: ["bg-slate-300", "text-slate-400", t("Voided", "已作废")],
  } as const;
  return (
    <section
      aria-labelledby="voucher-exports"
      className="grid min-w-0 gap-2 border-t border-slate-200 pt-5"
    >
      <details className="group min-w-0">
        <summary className="flex h-9 w-fit cursor-pointer list-none items-center gap-1 rounded-md px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <ChevronRight
            className="h-3.5 w-3.5 text-slate-400 transition-transform duration-200 group-open:rotate-90 motion-reduce:transition-none"
            aria-hidden
          />
          <h3 id="voucher-exports" className={heading}>
            {t("Earlier exports", "历史导出")}
            <Count value={exports.next ? 0 : exports.items.length} />
          </h3>
        </summary>
        <div className="mt-2 grid gap-2">
          <p className="text-xs text-slate-500">
            {t(
              "Codes from these exports still redeem, but they cannot be shown again.",
              "这些批次导出的旧格式卡密仍可兑换，但无法再次查看。",
            )}
          </p>
          <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white shadow-sm">
            {exports.items.map((x) => {
              const [dot, ink, label] = states[x.state];
              const voided = x.state !== "active";
              return (
                <li
                  key={x.id}
                  className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-1.5 pl-4 pr-2 text-sm"
                >
                  <span
                    className={cn(
                      "min-w-0 font-medium tabular-nums",
                      voided ? "text-slate-400" : "text-slate-900",
                    )}
                  >
                    {x.faces.length
                      ? x.faces
                          .map(
                            (f) => `${faceLabel(f.faceMinor)} × ${f.quantity}`,
                          )
                          .join(" · ")
                      : money(x.totalMinor)}
                  </span>
                  <span
                    className={cn(
                      "inline-flex items-center gap-1.5 text-xs",
                      ink,
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn("size-1.5 rounded-full", dot)}
                    />
                    {label}
                  </span>
                  <span className="text-xs tabular-nums text-slate-400">
                    {new Date(x.activatedAt ?? x.createdAt).toLocaleString()}
                  </span>
                  <span className="ml-auto">
                    <ShortId id={x.id} label={["batch number", "批次号"]} />
                  </span>
                </li>
              );
            })}
          </ul>
          <PageEnd list={exports} />
        </div>
      </details>
    </section>
  );
}
