"use client";
import * as React from "react";
import { Button } from "@heroui/react";
import { Plus, Wallet } from "lucide-react";
import {
  faceLabel,
  money,
  multiplierText,
  type Listing,
  type ListingHiddenReason,
  type VoucherAccess,
  type VoucherPaymentProfile,
} from "@/lib/market-vouchers";
import { cn } from "@/lib/utils";
import {
  actionButton,
  errorLine,
  heading,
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
  const profile = payment.data?.payment ?? null;
  const [dialog, setDialog] = React.useState<Dialog | null>(null);
  /** The dialog to reopen once a just-saved payment setup has been read back:
   * opening it sooner would show it without one. */
  const [after, setAfter] = React.useState<Dialog | null>(null);
  const capacity = issueCapacity(access);
  const listings = own.items;
  // Tiers buyers cannot see though they hold stock (an empty one is just sold out).
  const hidden = listings.filter(
    (l) => l.hiddenReason && l.hiddenReason !== "empty",
  );

  // A link to a card's order lands here; close whatever was open.
  React.useEffect(() => {
    setDialog(null);
    setAfter(null);
  }, [orderFilter]);

  React.useEffect(() => {
    if (!after || !profile || payment.loading) return;
    setDialog(after);
    setAfter(null);
  }, [after, profile, payment.loading]);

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
          <Button
            size="sm"
            variant="outline"
            className={actionButton}
            onPress={() => {
              payment.retry();
              void own.load();
            }}
          >
            {t("Retry", "重试")}
          </Button>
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
          onDone={() => {
            setDialog(null);
            setAfter(dialog.then ?? null);
          }}
        />
      ) : null}
    </section>
  );
}
