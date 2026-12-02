"use client";
import * as React from "react";
import { CircleDot } from "lucide-react";
import { LayoutGroup, MotionConfig, motion } from "motion/react";
import {
  TRANSFER_EMPTY,
  TRANSFER_LAYOUT_TRANSITION,
  TransferDirectionIcon,
  TransferPane,
  TransferPanes,
  transferInButton,
  transferOutButton,
} from "@/components/common/transfer-panes";
import {
  downloadCodes,
  money,
  voucherFaces,
  voucherNow,
  voucherRead,
  type Card,
  type ExportBatch,
  type Listing,
  type ListingHiddenReason,
  type Receipt,
  type Terms,
  type VoucherAccess,
  type VoucherPage,
} from "@/lib/market-vouchers";
import { parseNonNegativeUsdMinor } from "@/lib/market-wallet-money";
import { cn } from "@/lib/utils";
import {
  action,
  chip,
  Count,
  errorLine,
  field,
  heading,
  panel,
  primary,
  PageEnd,
  useStatus,
  useVText,
  useVoucherList,
  type Actions,
} from "./voucher-controls";

const emptyTerms: Terms = {
  currency: "USD",
  priceMinor: 0,
  method: "",
  instructions: "",
  qr: null,
};
/** Only the five terms fields: `editListing` and `publish` reject anything else. */
function termsOf(source: Terms): Terms {
  return {
    currency: source.currency,
    priceMinor: source.priceMinor,
    method: source.method,
    instructions: source.instructions,
    qr: source.qr,
  };
}
function ListingForm({
  initial,
  face,
  count,
  busy,
  onSave,
  onCancel,
  className,
}: {
  initial?: Terms;
  face: number;
  count: number;
  busy: boolean;
  onSave: (t: Terms) => void;
  onCancel: () => void;
  className?: string;
}) {
  const t = useVText();
  const [terms, setTerms] = React.useState(initial || emptyTerms);
  // A new listing borrows the payment details of the last one, never its price.
  const [price, setPrice] = React.useState(
    initial?.priceMinor ? (initial.priceMinor / 100).toFixed(2) : "",
  );
  const [error, setError] = React.useState(""),
    [reading, setReading] = React.useState(false);
  const minor = parseNonNegativeUsdMinor(price);
  const fileInput = React.useRef<HTMLInputElement>(null);
  const canSave =
    !busy &&
    !reading &&
    !error &&
    minor !== null &&
    minor > 0 &&
    minor <= 90_000_000_000_000 &&
    !!terms.method.trim() &&
    !!terms.instructions.trim();
  function removeQr() {
    if (fileInput.current) fileInput.current.value = "";
    setError("");
    setTerms((prev) => ({ ...prev, qr: null }));
  }
  function pick(file?: File) {
    if (!file) {
      removeQr();
      return;
    }
    if (file.size > 65536 || !["image/png", "image/jpeg"].includes(file.type)) {
      setError(
        t(
          "Choose a PNG or JPEG up to 64 KiB.",
          "请选择不超过 64 KiB 的 PNG 或 JPEG。",
        ),
      );
      return;
    }
    setReading(true);
    setError("");
    const reader = new FileReader();
    reader.onload = () => {
      setTerms((v) => ({ ...v, qr: String(reader.result) }));
      setReading(false);
    };
    reader.onerror = () => {
      setError(t("Unable to read image", "图片读取失败"));
      setReading(false);
    };
    reader.readAsDataURL(file);
  }
  return (
    <form
      className={cn(panel, className)}
      onSubmit={(e) => {
        e.preventDefault();
        if (canSave && minor !== null) onSave({ ...terms, priceMinor: minor });
      }}
    >
      <h3 className="text-sm font-semibold text-slate-900">
        {t("Listing terms", "挂售条款")} · {money(face)} × {count}
      </h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1.5 text-sm font-medium text-slate-700">
          {t("Sale price per card", "每张线下售价")}
          <input
            required
            className={field}
            inputMode="decimal"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
          />
        </label>
        <label className="grid gap-1.5 text-sm font-medium text-slate-700">
          {t("Payment currency", "收款币种")}
          <select
            className={field}
            value={terms.currency}
            onChange={(e) => setTerms({ ...terms, currency: e.target.value })}
          >
            <option>USD</option>
            <option>CNY</option>
          </select>
        </label>
      </div>
      <label className="grid gap-1.5 text-sm font-medium text-slate-700">
        {t("Payment method shown on the listing", "商品页展示的收款方式")}
        <input
          required
          maxLength={80}
          className={field}
          value={terms.method}
          onChange={(e) => setTerms({ ...terms, method: e.target.value })}
        />
      </label>
      <label className="grid gap-1.5 text-sm font-medium text-slate-700">
        {t(
          "Account or payment instructions · order participants and authorized reviewers",
          "收款账号或转账说明 · 订单双方及授权审核人可见",
        )}
        <textarea
          required
          maxLength={1000}
          rows={3}
          className={cn(field, "py-2 font-normal")}
          value={terms.instructions}
          onChange={(e) => setTerms({ ...terms, instructions: e.target.value })}
        />
      </label>
      <label className="grid gap-1.5 text-sm font-medium text-slate-700">
        {t(
          "Payment QR (optional, PNG/JPEG ≤ 64 KiB)",
          "收款码（可选，PNG/JPEG ≤ 64 KiB）",
        )}
        <input
          ref={fileInput}
          type="file"
          disabled={busy || reading}
          accept="image/png,image/jpeg"
          className={cn(field, "py-1.5 font-normal")}
          onChange={(e) => void pick(e.target.files?.[0])}
        />
      </label>
      {terms.qr && (
        <img
          alt={t("Payment QR for new orders", "新订单使用的收款码")}
          src={terms.qr}
          className="max-h-40 max-w-full object-contain object-left"
        />
      )}
      {(terms.qr || error) && (
        <button
          type="button"
          className={cn(action, "justify-self-start")}
          disabled={busy || reading}
          onClick={removeQr}
        >
          {t("Remove QR image", "移除收款码")}
        </button>
      )}
      {error && (
        <p role="alert" className={errorLine}>
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={!canSave} className={primary}>
          {t("Confirm price", "确认售价")}{" "}
          {minor ? money(minor, terms.currency) : "—"}
        </button>
        <button type="button" className={action} onClick={onCancel}>
          {t("Cancel", "取消")}
        </button>
      </div>
    </form>
  );
}

/** Why buyers cannot see a listing; null means it is on sale. */
const hiddenText: Record<ListingHiddenReason, [string, string]> = {
  empty: ["No stock left", "库存为 0"],
  closed: ["Market paused for new trades", "市场暂停新交易"],
  unverified: ["Account email not verified", "账户邮箱未验证"],
  suspended: ["Selling suspended", "出售资格已暂停"],
  overdue: ["A paid order is overdue", "有逾期未处理的已付款订单"],
};
/** Quantity for one row: 1..min(100, available), or null while typing. */
function quantityOf(value: string, available: number) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= Math.min(100, available)
    ? n
    : null;
}
const quantityField = cn(
  field,
  "h-9 w-16 shrink-0 px-2 text-center tabular-nums",
);
const rowClass =
  "group/row grid min-w-0 gap-2 rounded-lg border border-transparent px-2.5 py-2 transition-colors duration-200 hover:border-slate-200 hover:bg-slate-50";
/** Keep the last fully loaded rows on screen while a reload runs, so rows never blink out. */
function useSettled<T>(items: T[], settled: boolean) {
  const [shown, setShown] = React.useState(items);
  React.useEffect(() => {
    if (settled) setShown(items);
  }, [items, settled]);
  return settled ? items : shown;
}
const rowMotion = {
  layout: "position" as const,
  initial: { opacity: 0, y: 6 },
  animate: { opacity: 1, y: 0 },
  transition: {
    ...TRANSFER_LAYOUT_TRANSITION,
    opacity: { duration: 0.25 },
    y: { duration: 0.35, ease: [0.16, 1, 0.3, 1] as const },
  },
};

/**
 * The selling flow as one queue: issue cards, then move them between
 * "unused" and "on sale" with each row's arrow. A face that already has a
 * listing is restocked in place, so buyers keep the terms they reviewed;
 * a new face opens the terms form once.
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
  const t = useVText(),
    status = useStatus();
  const [face, setFace] = React.useState<number>(100),
    [quantity, setQuantity] = React.useState("1"),
    [listAfter, setListAfter] = React.useState(true);
  /** Per-row quantity overrides, keyed `held:<face>` or `listing:<id>`. */
  const [amounts, setAmounts] = React.useState<Record<string, string>>({});
  const cards = useVoucherList<Card>("cards", work.revision);
  // Rows group cards by face value, so read every page.
  // A failed page waits for Retry instead of looping.
  const {
    next: moreCards,
    loading: cardsLoading,
    error: cardsError,
    load: loadCards,
  } = cards;
  React.useEffect(() => {
    if (moreCards && !cardsLoading && !cardsError) void loadCards(moreCards);
  }, [moreCards, cardsLoading, cardsError, loadCards]);
  const own = useVoucherList<Listing>("myListings", work.revision);
  const exports = useVoucherList<ExportBatch>("exports", work.revision);
  const [draft, setDraft] = React.useState<Receipt | null>(null),
    [downloaded, setDownloaded] = React.useState<number[]>([]);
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
  const files = React.useMemo(() => {
    const groups = new Map<number, string[]>();
    for (const { faceMinor, code } of draft?.codes ?? []) {
      const group = groups.get(faceMinor);
      if (group) group.push(code);
      else groups.set(faceMinor, [code]);
    }
    return [...groups.entries()].sort(([a], [b]) => a - b);
  }, [draft]);
  /** The terms form for a face with no listing yet. */
  const [composer, setComposer] = React.useState<{
    face: number;
    quantity: number;
    initial?: Terms;
  } | null>(null);
  const [editing, setEditing] = React.useState<(Terms & Listing) | null>(null);
  /** Bumped on reset, so a slow terms read never opens a stale form. */
  const request = React.useRef(0);
  const reset = React.useCallback(() => {
    request.current++;
    setAmounts({});
    setComposer(null);
    setEditing(null);
  }, []);
  React.useEffect(reset, [orderFilter, reset]);

  const cardItems = useSettled(cards.items, !cards.loading && !cards.next);
  const ownItems = useSettled(own.items, !own.loading);
  // Rows shown during a reload may be stale; moving them waits for fresh data.
  const syncing = cards.loading || !!cards.next || own.loading;
  const held = cardItems.filter(
    (card) => card.state === "held" && !card.frozen,
  );
  const heldFaces = voucherFaces
    .map((f) => ({ face: f, cards: held.filter((c) => c.faceMinor === f) }))
    .filter((group) => group.cards.length > 0);
  const listings = [...ownItems].sort((a, b) => a.faceMinor - b.faceMinor);
  // `own` is newest first, so this is the listing a face restocks into.
  const listingFor = (f: number) => ownItems.find((l) => l.faceMinor === f);
  const amount = (key: string, fallback: number) =>
    amounts[key] ?? String(Math.min(100, fallback));
  const setAmount = (key: string, value: string) =>
    setAmounts((old) => ({ ...old, [key]: value }));
  const canSell = access.outflowsOpen;

  const q = Number(quantity),
    cost = q * face;
  const valid =
    Number.isInteger(q) &&
    q >= 1 &&
    q <= 100 &&
    cost <= access.remainingIssueMinor &&
    BigInt(q * face) * 86400n <= BigInt(access.mintableUnits);
  const issueListing = listingFor(face);
  const issueThenList = listAfter && canSell;

  async function compose(f: number, n: number) {
    const seq = ++request.current;
    setEditing(null);
    // Reuse the payment details of the newest listing; the price stays blank.
    const latest = ownItems[0];
    let initial: Terms | undefined;
    if (latest) {
      try {
        const terms = await voucherRead<Terms>("listing", { id: latest.id });
        initial = { ...termsOf(terms), priceMinor: 0 };
      } catch {
        initial = undefined;
      }
    }
    if (seq === request.current) setComposer({ face: f, quantity: n, initial });
  }
  async function edit(l: Listing) {
    const seq = ++request.current;
    setEditing(null);
    setComposer(null);
    try {
      const terms = await voucherRead<Terms & { version: number }>("listing", {
        id: l.id,
      });
      if (seq === request.current) setEditing({ ...l, ...termsOf(terms) });
    } catch (e) {
      work.setError(e instanceof Error ? e.message : String(e));
    }
  }
  /** Move `ids` (all one face) onto sale: restock that face's listing, or ask for terms. */
  async function sell(f: number, ids: string[]) {
    const listing = listingFor(f);
    if (listing)
      await work.run(
        {
          action: "restock",
          listingId: listing.id,
          version: listing.version,
          cardIds: ids,
        },
        reset,
      );
    else await compose(f, ids.length);
  }
  /** The held cards of a fresh batch; at most 100, so two pages. */
  async function batchCards(batchId: string, f: number) {
    const ids: string[] = [];
    let before = "";
    for (let pageNo = 0; pageNo < 3; pageNo++) {
      const page = await voucherRead<VoucherPage<Card>>("cards", {
        search: batchId,
        before,
      });
      for (const card of page.items)
        if (
          card.batchId === batchId &&
          card.state === "held" &&
          !card.frozen &&
          card.faceMinor === f
        )
          ids.push(card.id);
      if (!page.next) break;
      before = page.next;
    }
    return ids.slice(0, 100);
  }
  async function issue() {
    let issued = "";
    const f = face;
    await work.run({ action: "issue", faceMinor: f, quantity: q }, (r) => {
      issued = r.id;
      setAmounts({});
    });
    if (!issued || !issueThenList) return;
    try {
      const ids = await batchCards(issued, f);
      if (ids.length) await sell(f, ids);
    } catch (e) {
      work.setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="grid min-w-0 gap-5">
      <form
        className={panel}
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) void issue();
        }}
      >
        <div className="grid gap-1">
          <h2 className={heading}>{t("Issue cards", "发行卡密")}</h2>
          <p className="text-sm text-slate-500">
            {t(
              "Turn balance into cards, then sell them below or export them as TXT.",
              "把余额制成卡密，再在下方上架出售或导出 TXT。",
            )}
          </p>
        </div>
        <div
          className="flex flex-wrap gap-1"
          role="group"
          aria-label={t("Face value", "面额")}
        >
          {voucherFaces.map((f) => (
            <button
              type="button"
              key={f}
              aria-pressed={face === f}
              className={cn(chip(face === f), "tabular-nums")}
              onClick={() => setFace(f)}
            >
              ${f / 100}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid w-28 gap-1.5 text-sm font-medium text-slate-700">
            {t("Quantity", "张数")}
            <input
              required
              className={field}
              type="number"
              min={1}
              max={100}
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
            />
          </label>
          <button
            type="button"
            aria-pressed={issueThenList}
            disabled={!canSell}
            className={chip(issueThenList)}
            onClick={() => setListAfter((on) => !on)}
          >
            <CircleDot
              className={cn(
                "h-3.5 w-3.5",
                issueThenList ? "text-sky-600" : "text-slate-400",
              )}
              aria-hidden
            />
            {t("List after issuing", "制卡后挂售")}
          </button>
          <button
            type="submit"
            className={primary}
            disabled={work.busy || !valid}
          >
            {issueThenList
              ? t("Issue and list · debit", "制卡并挂售 · 扣")
              : t("Issue · debit", "制卡 · 扣")}{" "}
            {Number.isFinite(cost) ? money(cost) : "—"}
          </button>
        </div>
        {issueThenList && (
          <p className="text-xs text-slate-500">
            {issueListing
              ? t(
                  `New cards join your ${money(face)} listing at ${money(issueListing.priceMinor, issueListing.currency)} each.`,
                  `新卡将补进现有 ${money(face)} 挂售，每张 ${money(issueListing.priceMinor, issueListing.currency)}。`,
                )
              : t(
                  `No ${money(face)} listing yet: set the price once after issuing.`,
                  `还没有 ${money(face)} 挂售，制卡后填写一次售价即可上架。`,
                )}
          </p>
        )}
        <p className="text-sm text-slate-500">
          {t("Available for issuance", "可制卡余额")} ·{" "}
          {money(Number(BigInt(access.mintableUnits) / 86400n))}
        </p>
        {BigInt(access.remainingIssueMinor) * 86400n <
          BigInt(access.mintableUnits) && (
          <p className="text-sm text-slate-500">
            {t("Remaining issuance limit", "还可发行的未兑面额")} ·{" "}
            {money(access.remainingIssueMinor)}
          </p>
        )}
      </form>

      <MotionConfig reducedMotion="user">
        <LayoutGroup id="voucher-selling">
          <TransferPanes
            after={
              !canSell ? (
                <p className="text-xs text-slate-500">
                  {t(
                    "New listings, restocks and exports are paused while wallet transfers are paused. You can still take cards back or delist.",
                    "钱包暂停转出期间不能上架、补货或导出；仍可退回卡密或下架。",
                  )}
                </p>
              ) : null
            }
          >
            <TransferPane
              header={
                <h3 className={heading}>
                  {t("Unused cards", "未使用卡密")}
                  <Count value={held.length} />
                </h3>
              }
            >
              <ul
                className="transfer-panes-list"
                aria-label={t("Unused cards", "未使用卡密")}
              >
                {heldFaces.map(({ face: f, cards: group }) => {
                  const key = `held:${f}`;
                  const n = quantityOf(amount(key, group.length), group.length);
                  const ids = n ? group.slice(0, n).map((c) => c.id) : [];
                  const target = listingFor(f);
                  const label = target
                    ? t(
                        `Add to the ${money(f)} listing`,
                        `补进 ${money(f)} 挂售`,
                      )
                    : t(`List ${money(f)} cards`, `上架 ${money(f)} 卡密`);
                  return (
                    <motion.li key={key} {...rowMotion} className={rowClass}>
                      <div className="flex min-w-0 items-center gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold tabular-nums text-slate-900">
                            {money(f)}
                          </p>
                          <p className="text-xs text-slate-500">
                            <span className="tabular-nums">{group.length}</span>{" "}
                            {t("unused", "张未使用")}
                            {target ? (
                              <span className="text-slate-400">
                                {" "}
                                · {t("has a listing", "已有挂售")}
                              </span>
                            ) : null}
                          </p>
                        </div>
                        <input
                          className={quantityField}
                          type="number"
                          min={1}
                          max={Math.min(100, group.length)}
                          value={amount(key, group.length)}
                          aria-label={t(
                            `How many ${money(f)} cards`,
                            `${money(f)} 卡密张数`,
                          )}
                          onChange={(e) => setAmount(key, e.target.value)}
                        />
                        <button
                          type="button"
                          className={transferInButton}
                          disabled={
                            !ids.length || work.busy || syncing || !canSell
                          }
                          aria-label={label}
                          title={label}
                          onClick={() => void sell(f, ids)}
                        >
                          <TransferDirectionIcon toward="in" />
                        </button>
                      </div>
                      <button
                        type="button"
                        className={cn(
                          action,
                          "justify-self-start border-transparent bg-transparent px-2 text-xs text-slate-500 shadow-none hover:border-slate-200",
                        )}
                        disabled={
                          !ids.length ||
                          !!draft?.codes ||
                          work.busy ||
                          syncing ||
                          !canSell
                        }
                        onClick={() =>
                          void work.run(
                            { action: "prepareExport", cardIds: ids },
                            (r) => {
                              reset();
                              setDraft(r);
                              setDownloaded([]);
                            },
                          )
                        }
                      >
                        {t("Export as TXT", "导出 TXT")}
                        {n ? ` · ${n}` : ""}
                      </button>
                    </motion.li>
                  );
                })}
                {!heldFaces.length && !syncing && !cards.error ? (
                  <li className={TRANSFER_EMPTY}>
                    {t(
                      "No unused cards. Issue some above, or buy them in the shop.",
                      "没有未使用的卡密。可以在上方制卡，或去选购页购买。",
                    )}
                  </li>
                ) : null}
              </ul>
              {(syncing && !heldFaces.length) || cards.error ? (
                <div className="grid px-2 pb-2">
                  <PageEnd list={cards} />
                </div>
              ) : null}
            </TransferPane>

            <TransferPane
              header={
                <h3 className={heading}>
                  {t("On sale", "挂售中")}
                  <Count value={own.next ? 0 : ownItems.length} />
                </h3>
              }
            >
              {composer && (
                <ListingForm
                  key={`new:${composer.face}:${composer.quantity}`}
                  className="m-2 border-slate-300 shadow-none"
                  initial={composer.initial}
                  face={composer.face}
                  count={composer.quantity}
                  busy={work.busy || syncing}
                  onCancel={() => setComposer(null)}
                  onSave={(terms) => {
                    const ids = held
                      .filter((c) => c.faceMinor === composer.face)
                      .slice(0, composer.quantity)
                      .map((c) => c.id);
                    if (!ids.length) {
                      setComposer(null);
                      return;
                    }
                    void work.run(
                      { action: "publish", cardIds: ids, terms },
                      reset,
                    );
                  }}
                />
              )}
              {editing && (
                <ListingForm
                  key={editing.id}
                  className="m-2 border-slate-300 shadow-none"
                  initial={termsOf(editing)}
                  face={editing.faceMinor}
                  count={editing.stock}
                  busy={work.busy}
                  onCancel={() => setEditing(null)}
                  onSave={(terms) =>
                    void work.run(
                      {
                        action: "editListing",
                        listingId: editing.id,
                        version: editing.version,
                        terms,
                      },
                      reset,
                    )
                  }
                />
              )}
              <ul
                className="transfer-panes-list"
                aria-label={t("On sale", "挂售中")}
              >
                {listings.map((l) => {
                  const key = `listing:${l.id}`;
                  const n = quantityOf(amount(key, l.stock), l.stock);
                  const reason = l.hiddenReason ?? null;
                  const back = t(
                    `Take ${money(l.faceMinor)} cards back`,
                    `退回 ${money(l.faceMinor)} 卡密`,
                  );
                  return (
                    <motion.li key={key} {...rowMotion} className={rowClass}>
                      <div className="flex min-w-0 items-start gap-2">
                        <button
                          type="button"
                          className={transferOutButton}
                          disabled={!n || work.busy || syncing}
                          aria-label={back}
                          title={back}
                          onClick={() =>
                            n &&
                            void work.run(
                              {
                                action: "withdraw",
                                listingId: l.id,
                                version: l.version,
                                quantity: n,
                              },
                              reset,
                            )
                          }
                        >
                          <TransferDirectionIcon toward="out" />
                        </button>
                        <div className="grid min-w-0 flex-1 gap-0.5">
                          <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
                            <span className="font-semibold tabular-nums text-slate-900">
                              {money(l.faceMinor)}
                            </span>
                            <span className="min-w-0 truncate text-slate-600">
                              {t("at", "售价")}{" "}
                              <span className="tabular-nums">
                                {money(l.priceMinor, l.currency)}
                              </span>{" "}
                              · {l.method}
                            </span>
                          </p>
                          <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs">
                            <span
                              aria-hidden
                              className={cn(
                                "size-1.5 shrink-0 rounded-full",
                                reason
                                  ? "bg-amber-500"
                                  : "pulse-dot bg-emerald-500",
                              )}
                            />
                            <span
                              className={
                                reason ? "text-amber-700" : "text-emerald-700"
                              }
                            >
                              {reason
                                ? t(...hiddenText[reason])
                                : t("Visible to buyers", "买家可见")}
                            </span>
                            <span className="text-slate-400">
                              · {t("stock", "库存")}{" "}
                              <span className="tabular-nums">{l.stock}</span>
                            </span>
                          </p>
                        </div>
                        {l.stock > 0 && (
                          <input
                            className={quantityField}
                            type="number"
                            min={1}
                            max={Math.min(100, l.stock)}
                            value={amount(key, l.stock)}
                            aria-label={t(
                              `How many ${money(l.faceMinor)} cards to take back`,
                              `退回 ${money(l.faceMinor)} 卡密张数`,
                            )}
                            onChange={(e) => setAmount(key, e.target.value)}
                          />
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1 pl-11 pointer-coarse:pl-[3.25rem]">
                        <button
                          type="button"
                          className={cn(action, "px-2.5 text-xs")}
                          disabled={work.busy}
                          onClick={() => void edit(l)}
                        >
                          {t("Edit terms", "编辑条款")}
                        </button>
                        <button
                          type="button"
                          className={cn(action, "px-2.5 text-xs")}
                          disabled={work.busy}
                          onClick={() =>
                            void work.run(
                              {
                                action: "delist",
                                listingId: l.id,
                                version: l.version,
                              },
                              reset,
                            )
                          }
                        >
                          {t("Delist", "下架")}
                        </button>
                      </div>
                    </motion.li>
                  );
                })}
                {!ownItems.length && !own.loading && !own.error && !composer ? (
                  <li className={TRANSFER_EMPTY}>
                    {t(
                      "Nothing on sale. Use the arrow beside a face value to list it.",
                      "还没有挂售。点左侧面额旁的箭头即可上架。",
                    )}
                  </li>
                ) : null}
              </ul>
              {(own.loading && !ownItems.length) ||
              own.error ||
              (own.next && !own.loading) ? (
                <div className="grid px-2 pb-2">
                  <PageEnd list={own} />
                </div>
              ) : null}
            </TransferPane>
          </TransferPanes>
        </LayoutGroup>
      </MotionConfig>

      {draft?.replayed && (
        <p
          role="status"
          className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800"
        >
          {t(
            "The draft exists. Discard it in export batches and prepare a new file if you lost the download.",
            "草稿已建立。如果未保存文件，请在导出批次中作废草稿并重新导出。",
          )}
        </p>
      )}
      {draft?.codes && draft.token && (
        <section className={panel}>
          <h2 className="text-base font-semibold tracking-tight text-slate-900">
            {t("Save before activating", "保存卡密后再启用")}
          </h2>
          {expiresAt && (
            <span className="text-sm text-slate-500">
              {t("Activate by", "启用截止")}{" "}
              {new Date(expiresAt).toLocaleString()}
            </span>
          )}
          <p className="text-sm text-slate-700">
            {t(
              "After activation, the first person with each code can redeem it. Keep the downloaded file.",
              "启用后，持有完整码的人可以先行兑换。请保存下载文件。",
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            {files.map(([face, codes]) => (
              <button
                key={face}
                type="button"
                className={action}
                onClick={() => {
                  downloadCodes(codes, `${draft.id}-USD-${face / 100}`);
                  setDownloaded((old) =>
                    old.includes(face) ? old : [...old, face],
                  );
                }}
              >
                {t("Download TXT", "下载 TXT")} · ${face / 100} × {codes.length}
                {downloaded.includes(face) ? " ✓" : ""}
              </button>
            ))}
            <button
              type="button"
              className={primary}
              disabled={
                !files.length ||
                !files.every(([face]) => downloaded.includes(face)) ||
                work.busy
              }
              onClick={() =>
                void work.run(
                  {
                    action: "activateExport",
                    exportId: draft.id,
                    token: draft.token!,
                  },
                  () => setDraft(null),
                )
              }
            >
              {t("File saved · activate codes", "已保存文件，启用卡密")}
            </button>
          </div>
        </section>
      )}
      {(exports.items.length > 0 || !!exports.error) && (
        <details className={panel} open={draft?.replayed || undefined}>
          <summary className="cursor-pointer rounded text-xs font-semibold uppercase tracking-wide text-slate-500 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            {t("Export batches", "导出批次")}
          </summary>
          {exports.items.map((x) => (
            <div
              key={x.id}
              className="grid gap-1 border-b border-slate-200 py-2 text-sm text-slate-700 last:border-b-0"
            >
              <span>
                {status(x.state)} · {money(x.totalMinor)} · {x.quantity}
              </span>
              <small className="break-all text-xs text-slate-500">{x.id}</small>
              {x.state === "draft" && (
                <p className="text-sm text-slate-500">
                  {t(
                    "Inactive until confirmed. Discard and export again if the file was lost. Expires",
                    "待确认启用。文件丢失可作废重导。草稿到期",
                  )}{" "}
                  {new Date(x.expiresAt).toLocaleString()}
                </p>
              )}
              {x.state === "draft" && (
                <button
                  type="button"
                  className={cn(action, "justify-self-start")}
                  disabled={work.busy}
                  onClick={() =>
                    void work.run(
                      { action: "cancelExport", exportId: x.id },
                      () => {
                        if (draft?.id === x.id) setDraft(null);
                      },
                    )
                  }
                >
                  {t("Discard inactive draft", "作废未启用草稿")}
                </button>
              )}
            </div>
          ))}
          <PageEnd list={exports} />
        </details>
      )}
    </div>
  );
}
