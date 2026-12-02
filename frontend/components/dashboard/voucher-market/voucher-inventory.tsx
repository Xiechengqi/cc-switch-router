"use client";
import * as React from "react";
import { Button, Dropdown } from "@heroui/react";
import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  Ellipsis,
  Plus,
  Wallet,
} from "lucide-react";
import {
  faceLabel,
  money,
  multiplierText,
  voucherFaces,
  voucherNow,
  type ExportBatch,
  type Listing,
  type ListingHiddenReason,
  type Receipt,
  type VoucherAccess,
  type VoucherInventoryRow,
  type VoucherPaymentProfile,
} from "@/lib/market-vouchers";
import { cn } from "@/lib/utils";
import {
  action,
  Count,
  errorLine,
  heading,
  PageEnd,
  useVText,
  ShortId,
  useVoucherList,
  useVoucherView,
  type Actions,
} from "./voucher-controls";
import {
  ExportDraftDialog,
  IssueDialog,
  issueCapacity,
  ListDialog,
  PaymentDialog,
  PriceDialog,
  QuantityDialog,
} from "./voucher-selling-dialogs";

/** Why buyers cannot see a listing; null means it is on sale. */
const hiddenText: Record<ListingHiddenReason, [string, string]> = {
  empty: ["No stock left", "库存为 0"],
  closed: ["Market paused", "市场暂停新交易"],
  unverified: ["Email not verified", "账户邮箱未验证"],
  suspended: ["Selling suspended", "出售资格已暂停"],
  overdue: ["A paid order is overdue", "有逾期未处理的已付款订单"],
  rate: ["Exchange rate unavailable", "汇率暂不可用"],
};
const iconButton = cn(action, "w-9 px-0 text-slate-600");
const amberNote =
  "rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800";

/** One read-only view, reloaded on every revision. */
type Row = VoucherInventoryRow & { listing: Listing | undefined };
type Dialog =
  | { kind: "issue"; face?: number; quantity?: number }
  | { kind: "payment"; then?: Dialog }
  | {
      kind: "list" | "withdraw" | "redeem" | "export" | "price";
      face: number;
    };
type LedgerActions = {
  ready: boolean;
  canSell: boolean;
  openDraft: boolean;
  canIssue: (face: number) => boolean;
  list: (face: number) => void;
  open: (dialog: Dialog) => void;
  delist: (listing: Listing) => void;
};

/**
 * Selling as a ledger: one fixed row per face value, unused cards on the
 * left, the listing on the right, an arrow each way. A face is listed once;
 * later cards restock it, so buyers keep the terms they reviewed. Payment
 * details live in one seller-wide setup.
 */
export function VoucherInventory({
  access,
  work,
  orderFilter,
}: {
  access: VoucherAccess;
  work: Actions;
  orderFilter: string;
}) {
  const t = useVText();
  const inventory = useVoucherView<{ items: VoucherInventoryRow[] }>(
    "inventory",
    work,
  );
  const payment = useVoucherView<{ payment: VoucherPaymentProfile | null }>(
    "paymentProfile",
    work,
  );
  const own = useVoucherList<Listing>("myListings", work);
  const exports = useVoucherList<ExportBatch>("exports", work);
  const profile = payment.data?.payment ?? null;
  const [dialog, setDialog] = React.useState<Dialog | null>(null);
  const [draft, setDraft] = React.useState<Receipt | null>(null),
    [draftOpen, setDraftOpen] = React.useState(false);
  const canSell = access.outflowsOpen;
  const capacity = issueCapacity(access);

  // A link to a card's order lands here; close whatever was open.
  React.useEffect(() => setDialog(null), [orderFilter]);

  // The export draft: forget it once it is activated, voided or expired.
  const batch = exports.items.find((item) => item.id === draft?.id);
  const draftId = draft?.id,
    draftState = batch?.state,
    expiresAt = draft?.expiresAt ?? batch?.expiresAt;
  const reloadExports = exports.load;
  React.useEffect(() => {
    if (!draftId) return;
    if (draftState && draftState !== "draft") {
      setDraft(null);
      return;
    }
    const timer = expiresAt
      ? window.setTimeout(
          () => setDraft(null),
          Math.max(0, Date.parse(expiresAt) - voucherNow()),
        )
      : undefined;
    const sync = () => {
      if (document.visibilityState === "visible") void reloadExports();
    };
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("focus", sync);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("focus", sync);
    };
  }, [draftId, draftState, expiresAt, reloadExports]);

  const listings = own.items;
  const rows: Row[] = voucherFaces.map((face) => {
    const counts = inventory.data?.items.find((r) => r.faceMinor === face);
    return {
      faceMinor: face,
      held: counts?.held ?? 0,
      listed: counts?.listed ?? 0,
      locked: counts?.locked ?? 0,
      draft: counts?.draft ?? 0,
      frozen: counts?.frozen ?? 0,
      listing: listings.find((l) => l.faceMinor === face),
    };
  });
  const rowOf = (face: number) => rows.find((r) => r.faceMinor === face)!;
  const total = rows.reduce((sum, r) => sum + r.held + r.listed, 0);
  const anything = rows.some((r) => !quiet(r));
  // Counts, listings and the payment setup must all be in before a move.
  // A refetch after a write keeps the old figures on screen, so wait for it.
  const ready =
    !!inventory.data &&
    !!payment.data &&
    !inventory.loading &&
    !payment.loading &&
    !own.loading;
  const openDraft = !!draft?.codes && !!draft.token;

  const open = (next: Dialog) => {
    work.setError("");
    setDialog(next);
  };
  const cancel = () => {
    work.setError("");
    setDialog(null);
  };
  const done = () => setDialog(null);
  const actions: LedgerActions = {
    ready: ready && !work.busy,
    canSell,
    openDraft,
    canIssue: (face) => capacity.max(face) >= 1,
    // A first listing needs the payment setup; ask for it, then come back.
    list: (face) =>
      open(
        rowOf(face).listing || profile
          ? { kind: "list", face }
          : { kind: "payment", then: { kind: "list", face } },
      ),
    open,
    delist: (l) =>
      void work.run({ action: "delist", listingId: l.id, version: l.version }),
  };
  const withdrawRow = dialog?.kind === "withdraw" ? rowOf(dialog.face) : null;

  return (
    <section aria-labelledby="voucher-stock" className="grid min-w-0 gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h2 id="voucher-stock" className={heading}>
          {t("Inventory", "库存")}
          <Count value={total} />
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
            variant={anything ? "outline" : "primary"}
            className="h-9 shrink-0"
            isDisabled={!actions.ready}
            onPress={() => open({ kind: "issue" })}
          >
            <Plus className="h-4 w-4" aria-hidden />
            {t("Issue cards", "制卡")}
          </Button>
        </div>
      </div>

      {!canSell ? (
        <p role="status" className={amberNote}>
          {t(
            "Wallet transfers are paused: listing, restocking, repricing, export and activation wait until they resume. You can still issue, take cards back, delist or redeem.",
            "钱包暂停转出：挂售、补货、改价、导出和启用需等恢复后进行；仍可制卡、撤回、下架或兑回余额。",
          )}
        </p>
      ) : null}

      {inventory.error || own.error || payment.error ? (
        <div
          role="alert"
          className={cn(
            errorLine,
            "flex flex-wrap items-center justify-between gap-2",
          )}
        >
          <span className="min-w-0 break-words">
            {inventory.error || own.error || payment.error}
          </span>
          <button
            type="button"
            className={action}
            onClick={() => {
              inventory.retry();
              payment.retry();
              void own.load();
            }}
          >
            {t("Retry", "重试")}
          </button>
        </div>
      ) : !inventory.data ? (
        <p role="status" className="py-6 text-center text-sm text-slate-500">
          {t("Loading…", "加载中…")}
        </p>
      ) : (
        <>
          <LedgerTable rows={rows} actions={actions} />
          <LedgerCards rows={rows} actions={actions} />
          {!anything ? (
            <p className="text-xs text-slate-500">
              {t(
                "Issue cards from your balance, then list them here or export them as TXT.",
                "先用余额制卡，再在这里挂售，或导出 TXT 自行分发。",
              )}
            </p>
          ) : null}
        </>
      )}

      {openDraft && !draftOpen ? (
        <div
          role="status"
          className={cn(
            amberNote,
            "flex flex-wrap items-center justify-between gap-2",
          )}
        >
          <span>
            {t(
              "An export is waiting: download its file, then activate the codes.",
              "有一个导出待完成：下载文件后启用卡密。",
            )}
          </span>
          <button
            type="button"
            className={action}
            onClick={() => {
              work.setError("");
              setDraftOpen(true);
            }}
          >
            {t("Continue", "继续")}
          </button>
        </div>
      ) : null}
      {draft?.replayed ? (
        <p role="status" className={amberNote}>
          {t(
            "That export draft already exists and its codes cannot be shown again. If you did not save the file, void the draft in the export history and export again.",
            "该导出草稿已存在，卡密无法再次显示。如未保存文件，请在导出记录中作废后重新导出。",
          )}
        </p>
      ) : null}

      <ExportHistory
        exports={exports}
        work={work}
        onVoided={(id) => {
          if (draft?.id === id) setDraft(null);
        }}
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
          onDone={done}
        />
      ) : null}
      {dialog?.kind === "payment" ? (
        <PaymentDialog
          work={work}
          profile={profile}
          listings={listings}
          onCancel={cancel}
          onDone={() => setDialog(dialog.then ?? null)}
        />
      ) : null}
      {/* After a first payment setup, this waits for the profile to reload. */}
      {dialog?.kind === "list" && (rowOf(dialog.face).listing || profile) ? (
        <ListDialog
          work={work}
          face={dialog.face}
          unused={rowOf(dialog.face).held}
          listing={rowOf(dialog.face).listing}
          profile={profile}
          pricing={access.pricing}
          onCancel={cancel}
          onDone={done}
        />
      ) : null}
      {dialog?.kind === "price" && rowOf(dialog.face).listing ? (
        <PriceDialog
          work={work}
          listing={rowOf(dialog.face).listing!}
          pricing={access.pricing}
          onCancel={cancel}
          onDone={done}
        />
      ) : null}
      {withdrawRow?.listing ? (
        <QuantityDialog
          work={work}
          title={t(
            `Take ${faceLabel(withdrawRow.faceMinor)} cards off sale`,
            `撤回 ${faceLabel(withdrawRow.faceMinor)} 到未使用`,
          )}
          available={withdrawRow.listing.stock}
          quantityLabel={t("Cards to take back", "撤回张数")}
          note={
            <p className="text-xs text-slate-500">
              {t(
                "The listing stays up with the rest; cards reserved by orders are not affected.",
                "挂售保留剩余库存；已被订单锁定的卡密不受影响。",
              )}
            </p>
          }
          summary={(n) => [
            [
              t("On sale afterwards", "撤回后挂售中"),
              withdrawRow.listing!.stock - n,
            ],
            [
              t("Unused afterwards", "撤回后未使用"),
              withdrawRow.held + n,
              true,
            ],
          ]}
          submit={(n) => t(`Take back ${n}`, `撤回 ${n} 张`)}
          onSubmit={(n) =>
            void work.run(
              {
                action: "withdraw",
                listingId: withdrawRow.listing!.id,
                version: withdrawRow.listing!.version,
                quantity: n,
              },
              done,
            )
          }
          onCancel={cancel}
        />
      ) : null}
      {dialog?.kind === "redeem" ? (
        <QuantityDialog
          work={work}
          title={t(
            `Redeem ${faceLabel(dialog.face)} cards to your balance`,
            `兑回 ${faceLabel(dialog.face)} 到余额`,
          )}
          available={rowOf(dialog.face).held}
          quantityLabel={t("Cards to redeem", "兑回张数")}
          summary={(n) => [
            [
              t("Credited to your balance", "到账余额"),
              money(dialog.face * n),
              true,
            ],
          ]}
          submit={(n) =>
            t(
              `Redeem ${money(dialog.face * n)}`,
              `兑回 ${money(dialog.face * n)}`,
            )
          }
          onSubmit={(n) =>
            void work.run(
              { action: "redeemHeld", faceMinor: dialog.face, quantity: n },
              done,
            )
          }
          onCancel={cancel}
        />
      ) : null}
      {dialog?.kind === "export" ? (
        <QuantityDialog
          work={work}
          title={t(
            `Export ${faceLabel(dialog.face)} cards as TXT`,
            `导出 ${faceLabel(dialog.face)} 为 TXT`,
          )}
          available={rowOf(dialog.face).held}
          quantityLabel={t("Cards to export", "导出张数")}
          note={
            <p className="text-xs text-slate-500">
              {t(
                "Next you download the codes, then activate them. Until then they cannot be redeemed, and an unactivated draft returns to unused.",
                "下一步先下载卡密文件，再启用。启用前卡密不可兑换，逾期未启用会回到未使用。",
              )}
            </p>
          }
          summary={(n) => [
            [
              t("Face value in the file", "文件内面额合计"),
              money(dialog.face * n),
              true,
            ],
          ]}
          submit={(n) => t(`Prepare ${n} codes`, `生成 ${n} 张卡密`)}
          onSubmit={(n) =>
            void work.run(
              { action: "prepareExport", faceMinor: dialog.face, quantity: n },
              (r) => {
                setDialog(null);
                setDraft(r);
                setDraftOpen(!!r.codes);
              },
            )
          }
          onCancel={cancel}
        />
      ) : null}
      {openDraft && draftOpen ? (
        <ExportDraftDialog
          work={work}
          draft={draft!}
          expiresAt={expiresAt}
          paused={!canSell}
          onClose={() => {
            work.setError("");
            setDraftOpen(false);
          }}
          onActivated={() => {
            setDraft(null);
            setDraftOpen(false);
          }}
        />
      ) : null}
    </section>
  );
}

function quiet(row: Row) {
  return (
    !row.held &&
    !row.listed &&
    !row.locked &&
    !row.draft &&
    !row.frozen &&
    !row.listing
  );
}

function Visibility({ row }: { row: Row }) {
  const t = useVText();
  if (!row.listing)
    return <span className="text-slate-400">{t("Not listed", "未挂售")}</span>;
  const reason = row.listing.hiddenReason ?? null;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <span
        aria-hidden
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          reason ? "bg-amber-500" : "pulse-dot bg-emerald-500",
        )}
      />
      <span className={reason ? "text-amber-700" : "text-emerald-700"}>
        {reason ? t(...hiddenText[reason]) : t("Visible", "买家可见")}
      </span>
    </span>
  );
}

/** Cards outside both columns: pending exports and frozen ones. */
function Aside({ row }: { row: Row }) {
  const t = useVText();
  if (!row.draft && !row.frozen) return null;
  return (
    <span className="block text-xs font-normal text-slate-500">
      {row.draft
        ? t(`${row.draft} awaiting export`, `待启用导出 ${row.draft}`)
        : null}
      {row.draft && row.frozen ? " · " : null}
      {row.frozen ? (
        <span className="text-amber-700">
          {t(`${row.frozen} frozen`, `已冻结 ${row.frozen}`)}
        </span>
      ) : null}
    </span>
  );
}

function ListButton({ row, actions }: { row: Row; actions: LedgerActions }) {
  const t = useVText();
  const face = faceLabel(row.faceMinor);
  const name = row.listing
    ? t(`Add ${face} cards to sale`, `追加挂售 ${face}`)
    : t(`List ${face} cards`, `挂售 ${face}`);
  return (
    <button
      type="button"
      className={iconButton}
      aria-label={name}
      title={name}
      disabled={!actions.ready || !actions.canSell || row.held < 1}
      onClick={() => actions.list(row.faceMinor)}
    >
      <ArrowRight className="h-4 w-4" aria-hidden />
    </button>
  );
}

function BackButton({ row, actions }: { row: Row; actions: LedgerActions }) {
  const t = useVText();
  const face = faceLabel(row.faceMinor);
  const name = t(`Take ${face} cards back to unused`, `撤回 ${face} 到未使用`);
  return (
    <button
      type="button"
      className={iconButton}
      aria-label={name}
      title={name}
      disabled={!actions.ready || !row.listing || row.listing.stock < 1}
      onClick={() => actions.open({ kind: "withdraw", face: row.faceMinor })}
    >
      <ArrowLeft className="h-4 w-4" aria-hidden />
    </button>
  );
}

function Price({ listing }: { listing: Listing }) {
  const t = useVText();
  return (
    <span className="whitespace-nowrap text-slate-500">
      {listing.priceMinor !== null ? (
        <>
          <span className="tabular-nums">
            {money(listing.priceMinor, listing.currency)}
          </span>
          {t(" each", " / 张")}
          {" · "}
        </>
      ) : null}
      <span className="tabular-nums">
        {multiplierText(listing.effectiveBps)}
      </span>
    </span>
  );
}

function RowMenu({ row, actions }: { row: Row; actions: LedgerActions }) {
  const t = useVText();
  const face = row.faceMinor;
  const listing = row.listing;
  return (
    <Dropdown>
      <Dropdown.Trigger
        aria-label={t(
          `More for ${faceLabel(face)}`,
          `${faceLabel(face)} 更多操作`,
        )}
        className={iconButton}
      >
        <Ellipsis className="h-4 w-4" aria-hidden />
      </Dropdown.Trigger>
      <Dropdown.Popover placement="bottom end" className="min-w-[12rem]">
        <Dropdown.Menu
          aria-label={t(
            `${faceLabel(face)} actions`,
            `${faceLabel(face)} 操作`,
          )}
        >
          <Dropdown.Section>
            <Dropdown.Item
              id="issue"
              textValue={t("Issue cards", "制卡")}
              isDisabled={!actions.ready || !actions.canIssue(face)}
              onAction={() => actions.open({ kind: "issue", face })}
            >
              {t("Issue cards", "制卡")}
            </Dropdown.Item>
            <Dropdown.Item
              id="price"
              textValue={t("Change multiplier", "改倍率")}
              isDisabled={!actions.ready || !actions.canSell || !listing}
              onAction={() => actions.open({ kind: "price", face })}
            >
              {t("Change multiplier", "改倍率")}
            </Dropdown.Item>
            <Dropdown.Item
              id="export"
              textValue={t("Export as TXT", "导出 TXT")}
              isDisabled={
                !actions.ready ||
                !actions.canSell ||
                actions.openDraft ||
                row.held < 1
              }
              onAction={() => actions.open({ kind: "export", face })}
            >
              {t("Export as TXT", "导出 TXT")}
            </Dropdown.Item>
            <Dropdown.Item
              id="redeem"
              textValue={t("Redeem to balance", "兑回余额")}
              isDisabled={!actions.ready || row.held < 1}
              onAction={() => actions.open({ kind: "redeem", face })}
            >
              {t("Redeem to balance", "兑回余额")}
            </Dropdown.Item>
          </Dropdown.Section>
          <Dropdown.Section>
            <Dropdown.Item
              id="delist"
              textValue={t("Delist", "下架")}
              isDisabled={!actions.ready || !listing}
              onAction={() => {
                if (listing) actions.delist(listing);
              }}
            >
              <span className="flex-1">{t("Delist", "下架")}</span>
              <span className="text-xs text-slate-400">
                {t("cards to unused", "卡密回到未使用")}
              </span>
            </Dropdown.Item>
          </Dropdown.Section>
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}

/** md and up: the ledger as a table. */
function LedgerTable({
  rows,
  actions,
}: {
  rows: Row[];
  actions: LedgerActions;
}) {
  const t = useVText();
  const th =
    "px-3 py-2.5 text-left text-xs font-medium text-slate-500 first:pl-4";
  return (
    <div className="hidden overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm md:block">
      <table className="w-full text-sm">
        <caption className="sr-only">
          {t("Cards by face value", "按面额统计的卡密")}
        </caption>
        <thead className="border-b border-slate-200 bg-slate-50">
          <tr>
            <th scope="col" className={th}>
              {t("Face value", "面额")}
            </th>
            <th scope="col" className={th}>
              {t("Unused", "未使用")}
            </th>
            <th scope="col" className={th}>
              {t("On sale", "挂售中")}
            </th>
            <th scope="col" className={th}>
              {t("In orders", "订单锁定")}
            </th>
            <th scope="col" className={th}>
              {t("Buyers", "买家")}
            </th>
            <th scope="col" className={cn(th, "w-14")}>
              <span className="sr-only">{t("More", "更多")}</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-200">
          {rows.map((row) => (
            <tr
              key={row.faceMinor}
              className="transition-colors duration-200 hover:bg-slate-50/70"
            >
              <th
                scope="row"
                className={cn(
                  "py-2.5 pl-4 pr-3 text-left text-base font-semibold tabular-nums",
                  quiet(row) ? "text-slate-400" : "text-slate-900",
                )}
              >
                {faceLabel(row.faceMinor)}
                <Aside row={row} />
              </th>
              <td className="px-3 py-2.5">
                <span className="flex items-center gap-2">
                  <span
                    className={cn(
                      "min-w-8 font-semibold tabular-nums",
                      row.held ? "text-slate-900" : "text-slate-400",
                    )}
                  >
                    {row.held}
                  </span>
                  <ListButton row={row} actions={actions} />
                </span>
              </td>
              <td className="px-3 py-2.5">
                {row.listing ? (
                  <span className="flex items-center gap-2">
                    <BackButton row={row} actions={actions} />
                    <span className="min-w-8 font-semibold tabular-nums text-slate-900">
                      {row.listing.stock}
                    </span>
                    <Price listing={row.listing} />
                  </span>
                ) : (
                  <span className="text-slate-400">—</span>
                )}
              </td>
              <td
                className={cn(
                  "px-3 py-2.5 tabular-nums",
                  row.locked ? "font-medium text-slate-700" : "text-slate-400",
                )}
              >
                {row.locked || "—"}
              </td>
              <td className="px-3 py-2.5">
                <Visibility row={row} />
              </td>
              <td className="py-2.5 pl-3 pr-4 text-right">
                <RowMenu row={row} actions={actions} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Below md: a card per face; a face with nothing collapses to one line. */
function LedgerCards({
  rows,
  actions,
}: {
  rows: Row[];
  actions: LedgerActions;
}) {
  const t = useVText();
  const cell = "grid min-w-0 content-start gap-1 rounded-lg bg-slate-50 p-2.5";
  return (
    <ul
      className="grid gap-2 md:hidden"
      aria-label={t("Cards by face value", "按面额统计的卡密")}
    >
      {rows.map((row) =>
        quiet(row) ? (
          <li
            key={row.faceMinor}
            className="flex min-w-0 items-center gap-2 rounded-xl border border-slate-200 bg-white py-1 pl-3 pr-1"
          >
            <span className="text-sm font-semibold tabular-nums text-slate-400">
              {faceLabel(row.faceMinor)}
            </span>
            <span className="text-xs text-slate-400">
              {t("No cards", "暂无卡密")}
            </span>
            <span className="ml-auto">
              <RowMenu row={row} actions={actions} />
            </span>
          </li>
        ) : (
          <li
            key={row.faceMinor}
            className="grid min-w-0 gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-sm"
          >
            <div className="flex min-w-0 items-center gap-2">
              <span className="text-base font-semibold tabular-nums text-slate-900">
                {faceLabel(row.faceMinor)}
              </span>
              <span className="min-w-0 truncate text-xs">
                <Visibility row={row} />
              </span>
              <span className="ml-auto">
                <RowMenu row={row} actions={actions} />
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className={cell}>
                <span className="text-xs text-slate-500">
                  {t("Unused", "未使用")}
                </span>
                <span className="flex items-center justify-between gap-2">
                  <span className="text-base font-semibold tabular-nums text-slate-900">
                    {row.held}
                  </span>
                  <ListButton row={row} actions={actions} />
                </span>
              </div>
              <div className={cell}>
                <span className="text-xs text-slate-500">
                  {t("On sale", "挂售中")}
                </span>
                {row.listing ? (
                  <>
                    <span className="flex items-center justify-between gap-2">
                      <BackButton row={row} actions={actions} />
                      <span className="text-base font-semibold tabular-nums text-slate-900">
                        {row.listing.stock}
                      </span>
                    </span>
                    <span className="text-right text-xs">
                      <Price listing={row.listing} />
                    </span>
                  </>
                ) : (
                  <span className="text-sm leading-9 text-slate-400">
                    {t("Not listed", "未挂售")}
                  </span>
                )}
              </div>
            </div>
            {row.locked || row.draft || row.frozen ? (
              <div className="text-xs text-slate-500">
                {row.locked
                  ? t(`${row.locked} in orders`, `订单锁定 ${row.locked}`)
                  : null}
                <Aside row={row} />
              </div>
            ) : null}
          </li>
        ),
      )}
    </ul>
  );
}

const exportRank = { draft: 0, active: 1, void: 2 } as const;

/** Export batches, collapsed: waiting drafts first, voided ones last and muted. */
function ExportHistory({
  exports,
  work,
  onVoided,
}: {
  exports: ReturnType<typeof useVoucherList<ExportBatch>>;
  work: Actions;
  onVoided: (id: string) => void;
}) {
  const t = useVText();
  if (!exports.items.length && !exports.error) return null;
  const items = [...exports.items].sort(
    (a, b) => exportRank[a.state] - exportRank[b.state],
  );
  const waiting = items.filter((x) => x.state === "draft").length;
  const states = {
    draft: [
      "bg-amber-500",
      "text-amber-700",
      t("Awaiting activation", "待启用"),
    ],
    active: ["bg-emerald-500", "text-emerald-700", t("Active", "已启用")],
    void: ["bg-slate-300", "text-slate-400", t("Voided", "已作废")],
  } as const;
  return (
    <section
      aria-labelledby="voucher-exports"
      className="grid min-w-0 gap-2 pt-5"
    >
      <details className="group min-w-0" open={waiting > 0 || undefined}>
        <summary className="flex h-9 w-fit cursor-pointer list-none items-center gap-1 rounded-md px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <ChevronRight
            className="h-3.5 w-3.5 text-slate-400 transition-transform duration-200 group-open:rotate-90 motion-reduce:transition-none"
            aria-hidden
          />
          <h3 id="voucher-exports" className={heading}>
            {t("Export history", "导出记录")}
            <Count value={exports.next ? 0 : items.length} />
          </h3>
          {waiting ? (
            <span className="ml-1.5 text-xs text-amber-700">
              {t(`${waiting} awaiting activation`, `${waiting} 个待启用`)}
            </span>
          ) : null}
        </summary>
        <div className="mt-2 grid gap-2">
          <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
            {items.map((x) => {
              const [dot, ink, label] = states[x.state];
              const voided = x.state === "void";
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
                  <span className="ml-auto flex items-center gap-1">
                    <ShortId id={x.id} label={["batch number", "批次号"]} />
                    {x.state === "draft" ? (
                      <button
                        type="button"
                        className={cn(action, "px-2.5 text-xs")}
                        disabled={work.busy}
                        onClick={() =>
                          void work.run(
                            { action: "cancelExport", exportId: x.id },
                            () => onVoided(x.id),
                          )
                        }
                      >
                        {t("Void draft", "作废草稿")}
                      </button>
                    ) : null}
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
