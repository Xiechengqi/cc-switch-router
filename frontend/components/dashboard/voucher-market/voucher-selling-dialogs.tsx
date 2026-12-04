"use client";
import * as React from "react";
import { Button, Modal } from "@heroui/react";
import { CircleDot } from "lucide-react";
import {
  faceLabel,
  money,
  multiplierText,
  parseMultiplierBps,
  rateText,
  voucherDefaultMultiplierBps,
  voucherFaces,
  voucherUnitPrice,
  type Listing,
  type VoucherAccess,
  type VoucherPayment,
  type VoucherPaymentProfile,
  type VoucherPricing,
  voucherMaxBatch,
} from "@/lib/market-vouchers";
import { cn } from "@/lib/utils";
import {
  actionButton,
  chip,
  errorLine,
  field,
  QuantityStepper,
  useClaimedError,
  useVText,
  type Actions,
} from "./voucher-controls";

/* The selling dialogs: issue (optionally listing the new cards in the same
 * step) and the payment setup, plus the shell, summary and multiplier field
 * the card dialogs (voucher-card-dialogs.tsx) reuse. Each runs one signed
 * command and shows its own failure; a success closes it and toasts. */

const label = "grid gap-1.5 text-sm font-medium text-slate-700";
const hint = "text-xs font-normal text-slate-500";

/** A multiplier field's value as the seller may submit it, or null. */
export function useMultiplier(pricing: VoucherPricing, initialBps: number) {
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
export function SellingDialog({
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
export function Summary({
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
export function MultiplierField({
  currency,
  face,
  pricing,
  value,
  onChange,
  bps,
  autoFocus,
}: {
  currency: string;
  /** One face shows its unit price; mixed faces leave that to the caller. */
  face?: number;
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
    bps !== null && face
      ? voucherUnitPrice(face, currency, bps, pricing)
      : null;
  const range = `${multiplierText(pricing.minMultiplierBps)}–${multiplierText(pricing.maxMultiplierBps)}`;
  const rate = pricing.usdCnyRateMicros;
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-slate-700">
        {face
          ? t(
              `Price multiplier for ${faceLabel(face)} cards`,
              `${faceLabel(face)} 卡片的售价倍率`,
            )
          : t("Price multiplier", "售价倍率")}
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
          ) : bps !== null && face ? (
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

/** The multiplier new cards of a face start at: the seller's busiest tier for it, else the face value. */
function defaultBps(listings: Listing[], face: number) {
  const tiers = listings.filter((l) => l.faceMinor === face);
  if (!tiers.length) return voucherDefaultMultiplierBps;
  return tiers.reduce((a, b) => (b.stock > a.stock ? b : a)).multiplierBps;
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
  /** The seller's price tiers: offered as one-tap multipliers. */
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
  const multiplier = useMultiplier(access.pricing, defaultBps(listings, face));
  const max = capacity.max(face);
  const n = Math.min(quantity, Math.max(1, max));
  const cost = n * face;
  // Listing needs the market open and a payment setup.
  const canList = access.outflowsOpen && !!profile;
  const selling = listAfter && canList;
  const valid = max >= 1 && (!selling || multiplier.bps !== null);
  const tiers = [
    ...new Set(
      listings.filter((l) => l.faceMinor === face).map((l) => l.multiplierBps),
    ),
  ].sort((a, b) => a - b);

  function pickFace(f: number) {
    setFace(f);
    // Each face starts at its own busiest tier.
    multiplier.setValue((defaultBps(listings, f) / 10_000).toFixed(2));
  }

  return (
    <SellingDialog
      title={t("Issue cards", "制卡")}
      work={work}
      onCancel={onCancel}
      onSubmit={() =>
        void work.run(
          {
            action: "issue",
            faceMinor: face,
            quantity: n,
            ...(selling ? { listMultiplierBps: multiplier.bps! } : {}),
          },
          onDone,
        )
      }
      canSubmit={valid}
      submit={
        selling
          ? t(
              `Issue and list · ${money(cost)}`,
              `制卡并挂售 · 扣 ${money(cost)}`,
            )
          : t(`Issue · ${money(cost)}`, `制卡 · 扣 ${money(cost)}`)
      }
    >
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
              disabled={capacity.max(f) < 1}
              className={cn(chip(face === f), "tabular-nums")}
              onClick={() => pickFace(f)}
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
          disabled={max < 1}
          onChange={setQuantity}
          label={t("Number of cards", "张数")}
        />
      </div>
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
      {access.remainingIssueMinor < capacity.available ? (
        <p className="text-xs text-slate-500">
          {t(
            `Your outstanding card limit leaves ${money(access.remainingIssueMinor)} to issue.`,
            `未兑面额上限还剩 ${money(access.remainingIssueMinor)} 可发行。`,
          )}
        </p>
      ) : null}
      <p className="text-xs text-slate-500">
        {t(
          "Each card gets its own 8-character code now. Unused cards show it when flipped.",
          "每张卡立即生成独立的 8 位卡密，未使用的卡片翻转即可查看。",
        )}
      </p>
      <div className="grid gap-2 border-t border-slate-200 pt-4">
        <button
          type="button"
          aria-pressed={selling}
          disabled={!canList}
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
              "钱包暂停转出期间不能挂售，卡片会留在未使用。",
            )}
          </p>
        ) : !profile ? (
          <p className="text-xs text-slate-500">
            {t(
              "Set up how buyers pay you to list cards.",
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
        ) : selling ? (
          <>
            <MultiplierField
              currency={profile.currency}
              face={face}
              pricing={access.pricing}
              value={multiplier.value}
              onChange={multiplier.setValue}
              bps={multiplier.bps}
            />
            {tiers.length ? (
              <div className="flex flex-wrap items-center gap-1">
                <span className="mr-1 text-xs text-slate-500">
                  {t("Your current prices", "现有挂售倍率")}
                </span>
                {tiers.map((bps) => (
                  <button
                    key={bps}
                    type="button"
                    aria-pressed={multiplier.bps === bps}
                    className={cn(chip(multiplier.bps === bps), "tabular-nums")}
                    onClick={() =>
                      multiplier.setValue((bps / 10_000).toFixed(2))
                    }
                  >
                    {multiplierText(bps)}
                  </button>
                ))}
              </div>
            ) : null}
          </>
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
  /** Hides a refusal and keeps the current image (if any). */
  const dismiss = () => setError("");
  return { qr, error, reading, input, pick, clear, dismiss };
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
  // A rejected image file is not saved; the previous one (if any) stays, and
  // saving waits until the refusal is read and dismissed (or a new image picked).
  const valid =
    !!method.trim() && !!instructions.trim() && !qr.reading && !qr.error;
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
            <Button
              size="sm"
              variant="outline"
              className={actionButton}
              isDisabled={work.busy || qr.reading}
              onPress={qr.clear}
            >
              {t("Remove", "移除收款码")}
            </Button>
          </div>
        ) : null}
        {qr.error ? (
          <div
            role="alert"
            className={cn(
              errorLine,
              "flex flex-wrap items-center justify-between gap-2",
            )}
          >
            <span className="min-w-0 break-words">{qr.error}</span>
            <Button
              size="sm"
              variant="outline"
              className={actionButton}
              onPress={qr.dismiss}
            >
              {qr.qr
                ? t("Keep current image", "保留当前收款码")
                : t("Dismiss", "知道了")}
            </Button>
          </div>
        ) : null}
      </div>
    </SellingDialog>
  );
}
