"use client";
import * as React from "react";
import { Search } from "lucide-react";
import {
  downloadCodes,
  money,
  voucherFaces,
  voucherNow,
  voucherRead,
  type Card,
  type ExportBatch,
  type Listing,
  type Receipt,
  type Terms,
  type VoucherAccess,
} from "@/lib/market-vouchers";
import { parseNonNegativeUsdMinor } from "@/lib/market-wallet-money";
import { cn } from "@/lib/utils";
import {
  action,
  chip,
  Count,
  emptyState,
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
function ListingForm({
  initial,
  face,
  count,
  busy,
  onSave,
  onCancel,
}: {
  initial?: Terms;
  face: number;
  count: number;
  busy: boolean;
  onSave: (t: Terms) => void;
  onCancel: () => void;
}) {
  const t = useVText();
  const [terms, setTerms] = React.useState(initial || emptyTerms);
  const [price, setPrice] = React.useState(
    initial ? (initial.priceMinor / 100).toFixed(2) : "",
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
      className={panel}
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
    [quantity, setQuantity] = React.useState("1");
  const [search, setSearch] = React.useState(orderFilter),
    [ids, setIds] = React.useState<string[]>([]);
  const cards = useVoucherList<Card>("cards", work.revision, search);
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
  const [publishing, setPublishing] = React.useState(false),
    [editing, setEditing] = React.useState<(Terms & Listing) | null>(null);
  React.useEffect(() => {
    setSearch(orderFilter);
    setIds([]);
    setPublishing(false);
    setEditing(null);
  }, [orderFilter]);
  const selectable = cards.items.filter(
    (card) => card.state === "held" && !card.frozen,
  );
  const selected = selectable.filter((card) => ids.includes(card.id));
  const oneFace =
    selected.length > 0 &&
    selected.length <= 100 &&
    selected.every((c) => c.faceMinor === selected[0].faceMinor);
  const q = Number(quantity),
    cost = q * face;
  const valid =
    Number.isInteger(q) &&
    q >= 1 &&
    q <= 100 &&
    cost <= access.remainingIssueMinor &&
    BigInt(q * face) * 86400n <= BigInt(access.mintableUnits);
  const clear = () => {
    setIds([]);
    setPublishing(false);
    setEditing(null);
  };
  const loadedEdit = React.useRef(0);
  async function edit(l: Listing) {
    const n = ++loadedEdit.current;
    setEditing(null);
    setPublishing(false);
    try {
      const terms = await voucherRead<Terms & { version: number }>("listing", {
        id: l.id,
      });
      if (n === loadedEdit.current) setEditing({ ...l, ...terms });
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
          if (valid && access.policy.issuing)
            void work.run(
              { action: "issue", faceMinor: face, quantity: q },
              (receipt) => {
                clear();
                setSearch(receipt.id);
              },
            );
        }}
      >
        <div className="grid gap-1">
          <h2 className={heading}>{t("Issue cards", "发行卡密")}</h2>
          <p className="text-sm text-slate-500">
            {t(
              "Turn balance into cards you can list for sale, export, or redeem later.",
              "把余额制成卡密，可挂售、导出，或之后再兑回余额。",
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
        <div className="flex flex-wrap items-end gap-3">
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
            type="submit"
            className={primary}
            disabled={work.busy || !valid || !access.policy.issuing}
          >
            {t("Issue · debit", "制卡并扣除")}{" "}
            {Number.isFinite(cost) ? money(cost) : "—"}
          </button>
        </div>
        <p className="text-sm text-slate-500">
          {access.policy.issuing
            ? t("Available for issuance", "可制卡余额")
            : t("Issuance paused", "新制卡已暂停")}{" "}
          · {money(Number(BigInt(access.mintableUnits) / 86400n))}
        </p>
        {BigInt(access.remainingIssueMinor) * 86400n <
          BigInt(access.mintableUnits) && (
          <p className="text-sm text-slate-500">
            {t("Remaining issuance limit", "还可发行的未兑面额")} ·{" "}
            {money(access.remainingIssueMinor)}
          </p>
        )}
      </form>
      <section className={panel}>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 className={heading}>
            {t("My cards", "我的卡密")}
            <Count value={cards.next ? 0 : cards.items.length} />
          </h2>
          <label className="ml-auto flex h-9 w-56 min-w-0 shrink grow items-center gap-1.5 rounded-md border border-input bg-white px-2.5 text-sm shadow-sm hover:border-slate-400 focus-within:outline focus-within:outline-2 focus-within:outline-offset-[-2px] focus-within:outline-ring sm:grow-0">
            <Search className="size-3.5 shrink-0 text-slate-400" aria-hidden />
            <span className="sr-only">
              {t(
                "Find cards by card, batch or order ID",
                "按卡号、批次或订单编号查找",
              )}
            </span>
            <input
              className="min-w-0 flex-1 bg-transparent text-xs outline-none focus-visible:outline-none"
              value={search}
              maxLength={100}
              placeholder={t("Card, batch or order ID", "卡号、批次或订单号")}
              onChange={(e) => {
                setSearch(e.target.value);
                clear();
              }}
            />
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          {search && (
            <button
              type="button"
              className={action}
              onClick={() => {
                clear();
                setSearch("");
              }}
            >
              {t("Show all cards", "查看全部卡密")}
            </button>
          )}
          {selectable.length > 1 && (
            <button
              type="button"
              className={action}
              disabled={work.busy || publishing}
              onClick={() =>
                setIds(selectable.slice(0, 100).map((card) => card.id))
              }
            >
              {t("Select available cards on screen", "选中已显示的可用卡密")} (
              {Math.min(100, selectable.length)})
            </button>
          )}
          {selected.length > 0 && (
            <button
              type="button"
              className={action}
              disabled={work.busy || publishing}
              onClick={() => setIds([])}
            >
              {t("Clear selection", "清除选择")}
            </button>
          )}
        </div>
        <ul className="max-h-96 divide-y divide-slate-200 overflow-y-auto">
          {cards.items.map((c) => (
            <li
              key={c.id}
              className="flex min-w-0 flex-wrap items-center gap-3 py-3"
            >
              <label className="flex min-w-0 flex-1 items-center gap-3">
                <input
                  type="checkbox"
                  disabled={
                    c.state !== "held" ||
                    !!c.frozen ||
                    work.busy ||
                    publishing ||
                    (selected.length >= 100 && !ids.includes(c.id))
                  }
                  checked={selected.some((v) => v.id === c.id)}
                  onChange={(e) =>
                    setIds((old) =>
                      e.target.checked
                        ? [...old, c.id]
                        : old.filter((id) => id !== c.id),
                    )
                  }
                />
                <span className="min-w-0 text-sm text-slate-700">
                  <strong className="tabular-nums text-slate-900">
                    {money(c.faceMinor)}
                  </strong>{" "}
                  · {c.frozen ? t("Frozen", "已冻结") : status(c.state)}
                  <small className="block break-all text-xs text-slate-500">
                    {c.id}
                  </small>
                </span>
              </label>
              {c.state === "held" && !c.frozen ? (
                <button
                  type="button"
                  className={action}
                  disabled={work.busy}
                  onClick={() =>
                    void work.run({ action: "redeemCard", cardId: c.id }, clear)
                  }
                >
                  {t("Redeem", "兑入余额")}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
        {!cards.loading && !cards.items.length && !cards.error && (
          <div className={emptyState}>
            <p>
              {search
                ? t("No matching cards.", "没有符合条件的卡密。")
                : t(
                    "No cards yet. Issue some above, or buy them in the shop.",
                    "还没有卡密。可以在上方发行，或去选购页购买。",
                  )}
            </p>
          </div>
        )}
        <PageEnd list={cards} />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={action}
            disabled={
              !oneFace ||
              work.busy ||
              !access.policy.trading ||
              !access.outflowsOpen
            }
            onClick={() => {
              setEditing(null);
              setPublishing(true);
            }}
          >
            {t("List selected", "挂售所选卡密")} ({selected.length})
          </button>
          <button
            type="button"
            className={action}
            disabled={
              !selected.length ||
              selected.length > 100 ||
              !!draft?.codes ||
              work.busy ||
              !access.policy.exporting ||
              !access.outflowsOpen
            }
            onClick={() =>
              void work.run(
                { action: "prepareExport", cardIds: selected.map((c) => c.id) },
                (r) => {
                  clear();
                  setDraft(r);
                  setDownloaded([]);
                },
              )
            }
          >
            {t("Prepare TXT export", "准备 TXT 导出")}
          </button>
        </div>
        {publishing && oneFace && (
          <ListingForm
            face={selected[0].faceMinor}
            count={selected.length}
            busy={work.busy}
            onCancel={() => setPublishing(false)}
            onSave={(terms) =>
              void work.run(
                {
                  action: "publish",
                  cardIds: selected.map((c) => c.id),
                  terms,
                },
                clear,
              )
            }
          />
        )}
      </section>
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
      <section className={panel}>
        <h2 className={heading}>
          {t("My listings", "我的挂售")}
          <Count value={own.next ? 0 : own.items.length} />
        </h2>
        {own.items.map((l) => (
          <div
            key={l.id}
            className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3 last:border-b-0"
          >
            <span className="min-w-0 flex-1 text-sm text-slate-700">
              {money(l.faceMinor)} · {t("Selling at", "售价")}{" "}
              {money(l.priceMinor, l.currency)} · {t("Stock", "库存")} {l.stock}
            </span>
            <button
              type="button"
              className={action}
              disabled={work.busy}
              onClick={() => void edit(l)}
            >
              {t("Edit", "编辑")}
            </button>
            <button
              type="button"
              className={action}
              disabled={work.busy}
              onClick={() =>
                void work.run(
                  { action: "delist", listingId: l.id, version: l.version },
                  clear,
                )
              }
            >
              {t("Delist", "下架")}
            </button>
          </div>
        ))}
        {!own.loading && !own.items.length && !own.error && (
          <div className={emptyState}>
            <p>{t("No active listings.", "暂无挂售。")}</p>
            <p className="mt-1 text-xs text-slate-400">
              {t(
                "Select cards under My cards, then choose List selected.",
                "在「我的卡密」中勾选卡密，再点「挂售所选卡密」。",
              )}
            </p>
          </div>
        )}
        <PageEnd list={own} />
        {editing && (
          <ListingForm
            key={editing.id}
            initial={editing}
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
                clear,
              )
            }
          />
        )}
      </section>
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
