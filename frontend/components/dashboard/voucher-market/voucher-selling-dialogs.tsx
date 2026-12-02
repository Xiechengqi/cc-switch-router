"use client";
import * as React from "react";
import { Button, Modal } from "@heroui/react";
import { CircleDot, Download } from "lucide-react";
import {
  downloadCodes,
  faceLabel,
  money,
  multiplierText,
  parseMultiplierBps,
  rateText,
  voucherDefaultMultiplierBps,
  voucherFaces,
  voucherUnitPrice,
  type Listing,
  type Receipt,
  type VoucherAccess,
  type VoucherPayment,
  type VoucherPaymentProfile,
  type VoucherPricing,
  voucherMaxBatch,
} from "@/lib/market-vouchers";
import { cn } from "@/lib/utils";
import {
  action,
  chip,
  errorLine,
  field,
  QuantityStepper,
  useClaimedError,
  useVText,
  type Actions,
} from "./voucher-controls";

/* The selling dialogs: issue, payment setup, moving cards between "unused"
 * and "on sale", repricing and the two-step export. Each one runs a single
 * signed command (issue may chain a listing) and shows its own failure; a
 * success closes it and toasts. */

const label = "grid gap-1.5 text-sm font-medium text-slate-700";
const hint = "text-xs font-normal text-slate-500";
const amberNote =
  "rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800";

/** A multiplier field's value as the seller may submit it, or null. */
function useMultiplier(pricing: VoucherPricing, initialBps: number) {
  const [value, setValue] = React.useState((initialBps / 10_000).toFixed(2));
  const parsed = parseMultiplierBps(value);
  const bps =
    parsed !== null &&
    parsed >= pricing.minMultiplierBps &&
    parsed <= pricing.maxMultiplierBps
      ? parsed
      : null;
  return { value, setValue, bps };
}

/** The shell every selling dialog shares (the shop's buy dialog, one for one). */
function SellingDialog({
  title,
  work,
  onCancel,
  onSubmit,
  canSubmit,
  submit,
  footer,
  cancelLabel,
  children,
}: {
  title: React.ReactNode;
  work: Actions;
  onCancel: () => void;
  onSubmit?: () => void;
  canSubmit?: boolean;
  /** The primary footer button's label; omitted when `footer` replaces it. */
  submit?: React.ReactNode;
  footer?: React.ReactNode;
  cancelLabel?: string;
  children: React.ReactNode;
}) {
  const t = useVText();
  useClaimedError(work);
  const { busy, error } = work;
  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(open) => (open || busy ? undefined : onCancel())}
    >
      <Modal.Container placement="center" className="p-0 sm:p-4">
        <Modal.Dialog className="light flex max-h-dvh w-full max-w-none flex-col overflow-hidden rounded-none bg-card text-card-foreground sm:max-h-[calc(100dvh-2rem)] sm:max-w-md sm:rounded-xl">
          <form
            className="flex min-h-0 flex-1 flex-col"
            onSubmit={(e) => {
              e.preventDefault();
              if (canSubmit && !busy) onSubmit?.();
            }}
          >
            <Modal.CloseTrigger isDisabled={busy} />
            <Modal.Header>
              <Modal.Heading>{title}</Modal.Heading>
            </Modal.Header>
            <Modal.Body className="grid min-h-0 content-start gap-4 overflow-y-auto">
              {children}
              {error ? (
                <p role="alert" className={cn(errorLine, "break-words")}>
                  {error}
                </p>
              ) : null}
            </Modal.Body>
            <Modal.Footer className="flex-wrap justify-end gap-2">
              <Button
                variant="ghost"
                className="min-h-11"
                isDisabled={busy}
                onPress={onCancel}
              >
                {cancelLabel ?? t("Cancel", "取消")}
              </Button>
              {footer}
              {submit ? (
                <Button
                  type="submit"
                  variant="primary"
                  className="min-h-11"
                  isDisabled={!canSubmit || busy}
                >
                  {submit}
                </Button>
              ) : null}
            </Modal.Footer>
          </form>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

/** Label / value lines in a tinted box, the shop's order summary style. */
function Summary({
  rows,
}: {
  rows: [React.ReactNode, React.ReactNode, boolean?][];
}) {
  return (
    <dl className="grid gap-2 rounded-lg border border-slate-300 bg-slate-50 p-3 text-sm">
      {rows.map(([term, value, strong], i) => (
        <div key={i} className="flex items-baseline justify-between gap-3">
          <dt className="shrink-0 text-slate-600">{term}</dt>
          <dd
            className={cn(
              "min-w-0 break-words text-right tabular-nums",
              strong ? "font-semibold text-slate-900" : "text-slate-700",
            )}
          >
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The seller's multiplier on the face value. The price follows the live
 * USD/CNY rate, so the field shows what one card costs at today's rate.
 */
function MultiplierField({
  currency,
  face,
  pricing,
  value,
  onChange,
  bps,
  autoFocus,
}: {
  currency: string;
  face: number;
  pricing: VoucherPricing;
  value: string;
  onChange: (value: string) => void;
  /** The parsed, in-range multiplier; null while the field is not one. */
  bps: number | null;
  autoFocus?: boolean;
}) {
  const t = useVText();
  const id = React.useId();
  const unit =
    bps !== null ? voucherUnitPrice(face, currency, bps, pricing) : null;
  const range = `${multiplierText(pricing.minMultiplierBps)}–${multiplierText(pricing.maxMultiplierBps)}`;
  const rate = pricing.usdCnyRateMicros;
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-slate-700">
        {t(
          `Price multiplier for ${faceLabel(face)} cards`,
          `${faceLabel(face)} 卡密的售价倍率`,
        )}
      </label>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <span className="relative flex w-28 items-center">
          <input
            id={id}
            required
            autoFocus={autoFocus}
            inputMode="decimal"
            autoComplete="off"
            placeholder="1.00"
            aria-invalid={bps === null}
            aria-describedby={`${id}-hint`}
            className={cn(
              field,
              "pr-7 tabular-nums aria-invalid:border-rose-400",
            )}
            value={value}
            onChange={(e) => onChange(e.target.value)}
          />
          <span
            aria-hidden
            className="pointer-events-none absolute right-2.5 text-sm text-slate-400"
          >
            ×
          </span>
        </span>
        <span
          className="min-w-0 text-sm tabular-nums text-slate-600"
          aria-live="polite"
        >
          {unit !== null ? (
            <>
              ={" "}
              <strong className="font-semibold text-slate-900">
                {money(unit, currency)}
              </strong>
              {t(" per card now", " / 张（当前）")}
            </>
          ) : bps !== null ? (
            t("Priced once the rate updates", "汇率恢复后显示售价")
          ) : null}
        </span>
        {bps !== voucherDefaultMultiplierBps ? (
          <button
            type="button"
            className="h-9 rounded-md px-1 text-xs font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => onChange("1.00")}
          >
            {t("Back to face value", "恢复原价")}
          </button>
        ) : null}
      </div>
      <span
        id={`${id}-hint`}
        className={cn(hint, bps === null && value.trim() && "text-rose-700")}
      >
        {currency === "CNY"
          ? t(
              `Face value at the live rate${rate !== null ? ` (${rateText(rate)})` : ""} times the multiplier, ${range}. Buyers pay you in CNY, off the platform.`,
              `售价 = 面额按实时汇率${rate !== null ? `（${rateText(rate)}）` : ""}折成人民币 × 倍率，可设 ${range}。买家线下以人民币向你付款。`,
            )
          : t(
              `Face value times the multiplier, ${range}. Buyers pay you in USD, off the platform.`,
              `售价 = 面额 × 倍率，可设 ${range}。买家线下以美元向你付款。`,
            )}
      </span>
    </div>
  );
}

/** How much of the wallet one face can turn into cards. */
export function issueCapacity(access: VoucherAccess) {
  const available = Number(BigInt(access.mintableUnits) / 86400n);
  const budget = Math.min(available, access.remainingIssueMinor);
  return {
    available,
    /** What can be issued now: the wallet or the outstanding card limit. */
    budget,
    max: (face: number) => Math.min(voucherMaxBatch, Math.floor(budget / face)),
  };
}

export function IssueDialog({
  access,
  work,
  listings,
  profile,
  initialFace,
  initialQuantity = 1,
  onSetUpPayment,
  onCancel,
  onDone,
}: {
  access: VoucherAccess;
  work: Actions;
  listings: Listing[];
  profile: VoucherPaymentProfile | null;
  initialFace?: number;
  initialQuantity?: number;
  /** Leaves for the payment setup; the choice so far comes back afterwards. */
  onSetUpPayment: (choice: { face: number; quantity: number }) => void;
  onCancel: () => void;
  onDone: () => void;
}) {
  const t = useVText();
  const capacity = issueCapacity(access);
  const [face, setFace] = React.useState<number>(
    () =>
      initialFace ??
      voucherFaces.find((f) => capacity.max(f) > 0) ??
      voucherFaces[0],
  );
  const [quantity, setQuantity] = React.useState(initialQuantity);
  const [listAfter, setListAfter] = React.useState(true);
  const multiplier = useMultiplier(access.pricing, voucherDefaultMultiplierBps);
  /** Cards already issued here whose listing step failed: retry only that. */
  const [issued, setIssued] = React.useState(0);
  const max = capacity.max(face);
  const n = issued || Math.min(quantity, Math.max(1, max));
  const cost = n * face;
  const listing = listings.find((l) => l.faceMinor === face);
  // Listing needs the market open and, for a new face, a payment setup.
  const canList = access.outflowsOpen && (!!listing || !!profile);
  const selling = listAfter && canList;
  const valid =
    (issued ? selling : max >= 1) &&
    (!selling || !!listing || multiplier.bps !== null);
  const both = t(
    `Issued and listed ${faceLabel(face)} × ${n}`,
    `已制卡并挂售 ${faceLabel(face)} × ${n} 张`,
  );

  async function list() {
    const done = await work.run(
      listing
        ? {
            action: "restock",
            listingId: listing.id,
            version: listing.version,
            quantity: n,
          }
        : {
            action: "publish",
            faceMinor: face,
            quantity: n,
            multiplierBps: multiplier.bps!,
          },
      onDone,
      { success: issued ? undefined : both },
    );
    // The cards exist; the dialog stays open on the failure to retry listing.
    if (!done) setIssued(n);
  }

  async function submit() {
    if (issued) return void list();
    const receipt = await work.run(
      { action: "issue", faceMinor: face, quantity: n },
      undefined,
      // One toast for the pair, once the listing step is through.
      selling ? { success: "" } : undefined,
    );
    if (!receipt) return;
    if (selling) await list();
    else onDone();
  }

  return (
    <SellingDialog
      title={t("Issue cards", "制卡")}
      work={work}
      onCancel={issued ? onDone : onCancel}
      cancelLabel={issued ? t("Close", "关闭") : undefined}
      onSubmit={() => void submit()}
      canSubmit={valid}
      submit={
        issued
          ? t("Retry listing", "重试挂售")
          : selling
            ? t(
                `Issue and list · ${money(cost)}`,
                `制卡并挂售 · 扣 ${money(cost)}`,
              )
            : t(`Issue · ${money(cost)}`, `制卡 · 扣 ${money(cost)}`)
      }
    >
      {issued ? (
        <p
          role="status"
          className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800"
        >
          {t(
            `Issued ${faceLabel(face)} × ${n}, but they are not on sale yet. Retry listing, or close and list them from the ledger later.`,
            `已制卡 ${faceLabel(face)} × ${n} 张，但尚未挂售。可重试挂售，或关闭后稍后在台账中挂售。`,
          )}
        </p>
      ) : null}
      <div className="grid gap-1.5">
        <span className="text-sm font-medium text-slate-700">
          {t("Face value", "面额")}
        </span>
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
              disabled={!!issued || capacity.max(f) < 1}
              className={cn(chip(face === f), "tabular-nums")}
              onClick={() => setFace(f)}
            >
              {faceLabel(f)}
            </button>
          ))}
        </div>
      </div>
      <div className="grid gap-1.5">
        <span className="text-sm font-medium text-slate-700">
          {t("Number of cards", "张数")}
        </span>
        <QuantityStepper
          value={n}
          max={max}
          disabled={!!issued || max < 1}
          onChange={setQuantity}
          label={t("Number of cards", "张数")}
        />
      </div>
      {issued ? null : (
        <Summary
          rows={[
            [t("Debited from your balance", "扣除余额"), money(cost), true],
            [
              t("Left to issue afterwards", "制卡后可制卡余额"),
              money(Math.max(0, capacity.budget - cost)),
            ],
            [
              t(`Most ${faceLabel(face)} cards now`, `本面额最多`),
              t(`${max}`, `${max} 张`),
            ],
          ]}
        />
      )}
      {!issued && access.remainingIssueMinor < capacity.available ? (
        <p className="text-xs text-slate-500">
          {t(
            `Your outstanding card limit leaves ${money(access.remainingIssueMinor)} to issue.`,
            `未兑面额上限还剩 ${money(access.remainingIssueMinor)} 可发行。`,
          )}
        </p>
      ) : null}
      <div className="grid gap-2 border-t border-slate-200 pt-4">
        <button
          type="button"
          aria-pressed={selling}
          disabled={!!issued || !canList}
          className={cn(chip(selling), "justify-self-start")}
          onClick={() => setListAfter((on) => !on)}
        >
          <CircleDot
            className={cn(
              "h-3.5 w-3.5",
              selling ? "text-sky-600" : "text-slate-400",
            )}
            aria-hidden
          />
          {t("List right after issuing", "制卡后直接挂售")}
        </button>
        {!access.outflowsOpen ? (
          <p className="text-xs text-slate-500">
            {t(
              "Listing is paused while wallet transfers are paused; the cards stay unused.",
              "钱包暂停转出期间不能挂售，卡密会留在未使用。",
            )}
          </p>
        ) : !canList ? (
          <p className="text-xs text-slate-500">
            {t(
              "Set up how buyers pay you to list new face values.",
              "完成收款设置后，即可制卡并直接挂售。",
            )}{" "}
            <button
              type="button"
              className="rounded font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => onSetUpPayment({ face, quantity: n })}
            >
              {t("Payment setup", "去收款设置")}
            </button>
          </p>
        ) : selling && listing ? (
          <p className="text-xs text-slate-500">
            {t(
              `The new cards join your ${faceLabel(face)} listing at ${multiplierText(listing.effectiveBps)}${listing.priceMinor !== null ? ` (${money(listing.priceMinor, listing.currency)} each now)` : ""}.`,
              `新卡补进现有 ${faceLabel(face)} 挂售，按 ${multiplierText(listing.effectiveBps)} 出售${listing.priceMinor !== null ? `（当前每张 ${money(listing.priceMinor, listing.currency)}）` : ""}。`,
            )}
          </p>
        ) : selling && profile ? (
          <MultiplierField
            currency={profile.currency}
            face={face}
            pricing={access.pricing}
            value={multiplier.value}
            onChange={multiplier.setValue}
            bps={multiplier.bps}
          />
        ) : null}
      </div>
    </SellingDialog>
  );
}

/** QR image as a data URL: PNG or JPEG up to 64 KiB, the backend's limit. */
function useQrReader(initial: string | null) {
  const t = useVText();
  const [qr, setQr] = React.useState(initial);
  const [error, setError] = React.useState("");
  const [reading, setReading] = React.useState(false);
  const input = React.useRef<HTMLInputElement>(null);
  const clear = () => {
    if (input.current) input.current.value = "";
    setError("");
    setQr(null);
  };
  const pick = (file?: File) => {
    // A cancelled picker keeps the current image; only "Remove" removes it.
    if (!file) return;
    if (file.size > 65536 || !["image/png", "image/jpeg"].includes(file.type)) {
      if (input.current) input.current.value = "";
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
      setQr(String(reader.result));
      setReading(false);
    };
    reader.onerror = () => {
      setError(t("Unable to read image", "图片读取失败"));
      setReading(false);
    };
    reader.readAsDataURL(file);
  };
  return { qr, error, reading, input, pick, clear };
}

export function PaymentDialog({
  work,
  profile,
  listings,
  onCancel,
  onDone,
}: {
  work: Actions;
  profile: VoucherPaymentProfile | null;
  listings: Listing[];
  onCancel: () => void;
  onDone: () => void;
}) {
  const t = useVText();
  const [currency, setCurrency] = React.useState<VoucherPayment["currency"]>(
    profile?.currency ?? "CNY",
  );
  const [method, setMethod] = React.useState(profile?.method ?? "");
  const [instructions, setInstructions] = React.useState(
    profile?.instructions ?? "",
  );
  const qr = useQrReader(profile?.qr ?? null);
  const switching =
    !!profile && currency !== profile.currency && listings.length > 0;
  // A rejected image file is not saved; the previous one (if any) stays.
  const valid = !!method.trim() && !!instructions.trim() && !qr.reading;
  return (
    <SellingDialog
      title={t("How buyers pay you", "收款设置")}
      work={work}
      onCancel={onCancel}
      canSubmit={valid}
      onSubmit={() =>
        void work.run(
          {
            action: "savePayment",
            version: profile?.version ?? 0,
            payment: {
              currency,
              method: method.trim(),
              instructions: instructions.trim(),
              qr: qr.qr,
            },
          },
          onDone,
        )
      }
      submit={t("Save", "保存")}
    >
      <p className="text-sm text-slate-500">
        {t(
          "Every listing shows this account. Orders already placed keep the details they were placed with.",
          "所有挂售共用这份收款信息；已下单的订单沿用下单时的信息。",
        )}
      </p>
      <div className="grid gap-1.5">
        <span className="text-sm font-medium text-slate-700">
          {t("Currency buyers pay in", "收款币种")}
        </span>
        <div
          className="flex flex-wrap gap-1"
          role="group"
          aria-label={t("Currency buyers pay in", "收款币种")}
        >
          {(["CNY", "USD"] as const).map((c) => (
            <button
              key={c}
              type="button"
              aria-pressed={currency === c}
              className={chip(currency === c)}
              onClick={() => setCurrency(c)}
            >
              {c === "CNY" ? t("CNY ¥", "人民币 ¥") : t("USD $", "美元 $")}
            </button>
          ))}
        </div>
      </div>
      {switching ? (
        <p
          role="status"
          className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800"
        >
          {t(
            `Your ${listings.length} listing(s) stay on sale and are repriced in ${currency} at the live rate, keeping their multipliers.`,
            `现有 ${listings.length} 个挂售不会下架，倍率不变，售价按实时汇率改以${currency === "CNY" ? "人民币" : "美元"}计。`,
          )}
        </p>
      ) : null}
      <label className={label}>
        {t("Payment method", "收款方式")}
        <input
          required
          maxLength={80}
          className={field}
          placeholder={t("e.g. Alipay", "例如：支付宝")}
          value={method}
          onChange={(e) => setMethod(e.target.value)}
        />
        <span className={hint}>
          {t("Shown on every listing.", "在每个挂售上展示。")}
        </span>
      </label>
      <label className={label}>
        {t("Account or payment instructions", "收款账号或转账说明")}
        <textarea
          required
          maxLength={1000}
          rows={3}
          className={cn(field, "py-2 font-normal")}
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
        />
        <span className={hint}>
          {t(
            "Only the buyer of an order and authorized reviewers see it.",
            "仅订单买家和授权审核人可见。",
          )}
        </span>
      </label>
      <div className="grid gap-1.5">
        <label className={label}>
          {t("Payment QR (optional)", "收款码（可选）")}
          <input
            ref={qr.input}
            type="file"
            disabled={work.busy || qr.reading}
            accept="image/png,image/jpeg"
            className={cn(
              field,
              "py-1.5 font-normal focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring",
            )}
            onChange={(e) => qr.pick(e.target.files?.[0])}
          />
          <span className={hint}>PNG / JPEG ≤ 64 KiB</span>
        </label>
        {qr.qr ? (
          <div className="flex flex-wrap items-end gap-3">
            <img
              alt={t("Payment QR", "收款码")}
              src={qr.qr}
              className="max-h-32 max-w-[8rem] rounded-md border border-slate-300 object-contain"
            />
            <button
              type="button"
              className={action}
              disabled={work.busy || qr.reading}
              onClick={qr.clear}
            >
              {t("Remove", "移除收款码")}
            </button>
          </div>
        ) : null}
        {qr.error ? (
          <p role="alert" className={errorLine}>
            {qr.error}
          </p>
        ) : null}
      </div>
    </SellingDialog>
  );
}

/**
 * Put unused cards of one face on sale: restock its listing, or price a new
 * one (the payment setup must exist; the caller checks).
 */
export function ListDialog({
  work,
  face,
  unused,
  listing,
  profile,
  pricing,
  onCancel,
  onDone,
}: {
  work: Actions;
  face: number;
  unused: number;
  listing: Listing | undefined;
  pricing: VoucherPricing;
  /** Required when `listing` is missing: a new listing takes its terms. */
  profile: VoucherPaymentProfile | null;
  onCancel: () => void;
  onDone: () => void;
}) {
  const t = useVText();
  const max = Math.min(voucherMaxBatch, unused);
  const [quantity, setN] = React.useState(max);
  // The count may drop while the dialog is open (another device sold some).
  const n = Math.min(quantity, Math.max(1, max));
  const multiplier = useMultiplier(pricing, voucherDefaultMultiplierBps);
  const currency = listing?.currency ?? profile?.currency ?? "USD";
  const each = listing
    ? listing.priceMinor
    : multiplier.bps !== null
      ? voucherUnitPrice(face, currency, multiplier.bps, pricing)
      : null;
  return (
    <SellingDialog
      title={
        listing
          ? t(
              `Add ${faceLabel(face)} cards to sale`,
              `追加挂售 ${faceLabel(face)}`,
            )
          : t(`List ${faceLabel(face)} cards`, `挂售 ${faceLabel(face)}`)
      }
      work={work}
      onCancel={onCancel}
      canSubmit={
        max >= 1 && (!!listing || (!!profile && multiplier.bps !== null))
      }
      onSubmit={() =>
        void work.run(
          listing
            ? {
                action: "restock",
                listingId: listing.id,
                version: listing.version,
                quantity: n,
              }
            : {
                action: "publish",
                faceMinor: face,
                quantity: n,
                multiplierBps: multiplier.bps!,
              },
          onDone,
        )
      }
      submit={listing ? t("Add to sale", "追加挂售") : t("List", "挂售")}
    >
      <div className="grid gap-1.5">
        <span className="text-sm font-medium text-slate-700">
          {t("Cards to list", "挂售张数")}
        </span>
        <QuantityStepper
          value={n}
          max={max}
          total={unused}
          onChange={setN}
          label={t("Cards to list", "挂售张数")}
        />
        <span className={hint}>
          {t(`${unused} unused`, `未使用 ${unused} 张`)}
          {unused > voucherMaxBatch
            ? t(
                `, ${voucherMaxBatch} at a time`,
                `，每次最多 ${voucherMaxBatch} 张`,
              )
            : ""}
        </span>
      </div>
      {listing ? null : (
        <MultiplierField
          autoFocus
          currency={currency}
          face={face}
          pricing={pricing}
          value={multiplier.value}
          onChange={multiplier.setValue}
          bps={multiplier.bps}
        />
      )}
      <Summary
        rows={[
          [
            t("Price per card now", "当前每张售价"),
            each !== null ? money(each, currency) : "—",
          ],
          [
            t("At today's price, in total", "按当前价全部售出可收"),
            each !== null ? money(each * n, currency) : "—",
            true,
          ],
          [
            t("Payment method", "收款方式"),
            listing?.method ?? profile?.method ?? "—",
          ],
        ]}
      />
    </SellingDialog>
  );
}

/** A count of one face for one command: take back, redeem, export. */
export function QuantityDialog({
  work,
  title,
  available,
  quantityLabel,
  note,
  summary,
  submit,
  onSubmit,
  onCancel,
}: {
  work: Actions;
  title: string;
  available: number;
  quantityLabel: string;
  note?: React.ReactNode;
  summary: (n: number) => [React.ReactNode, React.ReactNode, boolean?][];
  submit: (n: number) => string;
  onSubmit: (n: number) => void;
  onCancel: () => void;
}) {
  const t = useVText();
  const max = Math.min(voucherMaxBatch, available);
  const [quantity, setN] = React.useState(max);
  const n = Math.min(quantity, Math.max(1, max));
  return (
    <SellingDialog
      title={title}
      work={work}
      onCancel={onCancel}
      canSubmit={max >= 1}
      onSubmit={() => onSubmit(n)}
      submit={submit(n)}
    >
      <div className="grid gap-1.5">
        <span className="text-sm font-medium text-slate-700">
          {quantityLabel}
        </span>
        <QuantityStepper
          value={n}
          max={max}
          total={available}
          onChange={setN}
          label={quantityLabel}
        />
        {available > voucherMaxBatch ? (
          <span className={hint}>
            {t(
              `${voucherMaxBatch} at a time`,
              `每次最多 ${voucherMaxBatch} 张`,
            )}
          </span>
        ) : null}
      </div>
      {note}
      <Summary rows={summary(n)} />
    </SellingDialog>
  );
}

/** A new multiplier for a listing; the price keeps following the rate. */
export function PriceDialog({
  work,
  listing,
  pricing,
  onCancel,
  onDone,
}: {
  work: Actions;
  listing: Listing;
  pricing: VoucherPricing;
  onCancel: () => void;
  onDone: () => void;
}) {
  const t = useVText();
  const multiplier = useMultiplier(pricing, listing.effectiveBps);
  const now =
    listing.priceMinor !== null
      ? t(
          ` (${money(listing.priceMinor, listing.currency)} each now)`,
          `（当前每张 ${money(listing.priceMinor, listing.currency)}）`,
        )
      : "";
  return (
    <SellingDialog
      title={t(
        `Price of ${faceLabel(listing.faceMinor)} cards`,
        `修改 ${faceLabel(listing.faceMinor)} 售价倍率`,
      )}
      work={work}
      onCancel={onCancel}
      canSubmit={
        multiplier.bps !== null && multiplier.bps !== listing.multiplierBps
      }
      onSubmit={() =>
        void work.run(
          {
            action: "reprice",
            listingId: listing.id,
            version: listing.version,
            multiplierBps: multiplier.bps!,
          },
          onDone,
        )
      }
      submit={t("Save multiplier", "保存倍率")}
    >
      {listing.effectiveBps !== listing.multiplierBps ? (
        <p role="status" className={amberNote}>
          {t(
            `The allowed range changed: this listing was set to ${multiplierText(listing.multiplierBps)} and now sells at ${multiplierText(listing.effectiveBps)}.`,
            `倍率范围已调整：该挂售原设 ${multiplierText(listing.multiplierBps)}，目前按 ${multiplierText(listing.effectiveBps)} 出售。`,
          )}
        </p>
      ) : null}
      <MultiplierField
        autoFocus
        currency={listing.currency}
        face={listing.faceMinor}
        pricing={pricing}
        value={multiplier.value}
        onChange={multiplier.setValue}
        bps={multiplier.bps}
      />
      <p className="text-xs text-slate-500">
        {t(
          `Now ${multiplierText(listing.effectiveBps)}${now}. Orders already placed keep their price.`,
          `现为 ${multiplierText(listing.effectiveBps)}${now}；已下单的订单按下单时的价格成交。`,
        )}
      </p>
    </SellingDialog>
  );
}

/** Step 2 of an export: download every file, then activate the codes. */
export function ExportDraftDialog({
  work,
  draft,
  expiresAt,
  paused,
  onClose,
  onActivated,
}: {
  work: Actions;
  draft: Receipt;
  expiresAt: string | undefined;
  /** Wallet transfers are paused: activating waits until they resume. */
  paused: boolean;
  onClose: () => void;
  onActivated: () => void;
}) {
  const t = useVText();
  const [downloaded, setDownloaded] = React.useState<number[]>([]);
  const files = React.useMemo(() => {
    const groups = new Map<number, string[]>();
    for (const { faceMinor, code } of draft.codes ?? []) {
      const group = groups.get(faceMinor);
      if (group) group.push(code);
      else groups.set(faceMinor, [code]);
    }
    return [...groups.entries()].sort(([a], [b]) => a - b);
  }, [draft]);
  const saved =
    files.length > 0 && files.every(([f]) => downloaded.includes(f));
  const step = (n: number, on: boolean, text: string) => (
    <li className="flex items-center gap-2">
      <span
        aria-hidden
        className={cn(
          "grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold tabular-nums",
          on ? "bg-sky-100 text-sky-800" : "bg-slate-100 text-slate-500",
        )}
      >
        {n}
      </span>
      <span className={on ? "font-medium text-slate-900" : "text-slate-500"}>
        {text}
      </span>
    </li>
  );
  return (
    <SellingDialog
      title={t("Export cards as TXT", "导出 TXT")}
      work={work}
      onCancel={onClose}
      cancelLabel={t("Later", "稍后")}
      canSubmit={saved && !paused}
      onSubmit={() =>
        void work.run(
          {
            action: "activateExport",
            exportId: draft.id,
            token: draft.token!,
          },
          onActivated,
        )
      }
      submit={t("Activate codes", "启用卡密")}
    >
      <ol className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        {step(1, !saved, t("Download the file", "下载文件"))}
        {step(2, saved, t("Activate the codes", "启用卡密"))}
      </ol>
      <div className="grid gap-2">
        {files.map(([face, codes]) => (
          <button
            key={face}
            type="button"
            className={cn(action, "justify-between")}
            onClick={() => {
              downloadCodes(codes, `${draft.id}-USD-${face / 100}`);
              setDownloaded((old) =>
                old.includes(face) ? old : [...old, face],
              );
            }}
          >
            <span className="inline-flex items-center gap-1.5">
              <Download className="h-4 w-4" aria-hidden />
              {faceLabel(face)} × {codes.length}
            </span>
            <span
              className={
                downloaded.includes(face)
                  ? "text-emerald-700"
                  : "text-slate-400"
              }
            >
              {downloaded.includes(face)
                ? t("Downloaded", "已下载")
                : t("Download TXT", "下载 TXT")}
            </span>
          </button>
        ))}
      </div>
      <p className="text-sm text-slate-600">
        {t(
          "Once active, whoever holds a code can redeem it. Keep the file safe; this page cannot show the codes again.",
          "启用后，持有卡密的人即可兑换。请妥善保存文件，页面不会再次显示卡密。",
        )}
      </p>
      {paused ? (
        <p
          role="status"
          className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800"
        >
          {t(
            "Wallet transfers are paused, so the codes cannot be activated now. Keep the files; activate once transfers resume, before the deadline.",
            "钱包暂停转出期间不能启用卡密。请保存好文件，恢复后在截止前启用。",
          )}
        </p>
      ) : null}
      {expiresAt ? (
        <p className="text-xs text-slate-500">
          {t("Activate by", "启用截止")} {new Date(expiresAt).toLocaleString()}
          {t(
            "; an unactivated draft is voided and the cards return to unused.",
            "，逾期未启用自动作废，卡密回到未使用。",
          )}
        </p>
      ) : null}
    </SellingDialog>
  );
}
