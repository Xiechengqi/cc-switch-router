"use client";

import * as React from "react";
import { ShareControlProgressDetails } from "./control-progress-details";
import { ShareTerminationRowAction } from "@/components/market/share-termination-dialog";
import { ProviderCommissionPreview } from "@/components/market/provider-commission-preview";
import { Button, Modal } from "@heroui/react";
import {
  Copy,
  Loader2,
  MessageCircle,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { useClientChat } from "@/components/chat/client-chat";
import { CompactSelect } from "@/components/common/compact-select";
import { InfoHint } from "@/components/common/info-hint";
import { ConfirmAlertDialog } from "@/components/common/confirm-alert-dialog";
import { SegmentedControl } from "@/components/common/segmented-control";
import { SeatTerminationFields } from "@/components/dashboard/share-market/seat-termination-fields";
import { seatTerminationDraft, seatTerminationRateBps, type SeatTerminationDraft } from "@/lib/share-seat-terms";
import {
  PaidOfferReadinessNotice,
  usePaidOfferReadiness,
} from "@/components/dashboard/share-market/paid-offer-readiness";
import { expiryTitle } from "@/components/dashboard/share-dashboard-utils";
import { filterMarketListings } from "@/components/dashboard/share-market/buyer-catalog-utils";
import { MarketListingFilters } from "@/components/dashboard/share-market/market-listing-filters";
import { ShareSellerRentalHistory } from "@/components/dashboard/share-market/seller-rental-history";
import { MarketShareIdentity, OwnedShareOptionIdentity } from "@/components/dashboard/share-market/market-share-identity";
import {
  CatalogSeatPreviewList,
  MARKET_SHARE_CARD_GRID_CLASS,
  MarketShareCard,
  listingCardId,
} from "@/components/dashboard/share-market/market-share-card";
import { ValueResourceToggle, QuotaUnitSwitch, type QuotaUnit } from "@/components/dashboard/share-edit/value-quota-fields";
import {
  MarketValueReadinessLine,
  SellerDiscountPreview,
  SellerRealizedValue,
  UsdSeatTerms,
  useMarketValueQuotaReadiness,
  useQuotaActor,
} from "@/components/dashboard/share-market/seat-value-quota";
import { ViolationBadge } from "@/components/dashboard/violation-badge";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { getMarketTrialPolicy, type MarketTrialPolicy } from "@/lib/market-trial-policy";
import {
  formatQuotaPicos,
  formatUsdLimit,
  getValueQuotaStatus,
  microsToUsdInput,
  parseUsdLimit,
  usdAmountErrorKey,
  type ValueQuotaStatus,
} from "@/lib/share-value-quota";
import {
  addShareMarketSeat,
  closeShareMarketListing,
  getShareUserLimitStatus,
  createShareMarketListing,
  deleteShareMarketListing,
  deleteShareMarketSeat,
  forceRevokeShareMarketSubscription,
  getShareMarketOwnedShares,
  reopenShareMarketListing,
  retryShareMarketSubscriptionGrant,
  updateShareMarketSeat,
} from "@/lib/api";
import { MARKET_CURRENCY } from "@/lib/market-money";
import { valueReadinessActor } from "@/lib/use-value-quota-readiness";

import {
  formatTokenMillions,
  millionsInputToTokens,
  tokensToMillionsInput,
  validTokenMillionsInput,
} from "@/lib/token-units";
import type {
  ShareMarketListing,
  ShareMarketOwnedShare,
  ShareProviderCategory,
  ShareMarketSeat,
  ShareMarketSeatInput,
  ShareTokenPeriod,
  ShareUserLimitStatusRow,
} from "@/lib/types";
import { cn, compactTokens } from "@/lib/utils";
import {
  formatSeatPrice,
  formatSeatQuota,
  grantFailureMessageKey,
  integrityReasonText,
  integrityStatusKey,
  isSeatIdle,
  shareMarketMutationError,
  subscriptionStatusKey,
} from "@/components/dashboard/share-market/market-utils";
import {
  activeListingSeatCount,
  canCreateOwnedShareListing,
  isCompletedSeat,
  listingClosedRentalSeats,
  listingOccupancyCounts,
  needsOwnedSeatAttention,
  ownedListingSections,
  ownedSeatSections,
  ownedShareBlockedReasonKey,
  reopenableListingSeats,
  reopenBlockedReasonKey,
} from "@/components/dashboard/share-market/owner-workspace-utils";

type TFn = ReturnType<typeof useLocaleText>["t"];

type SeatDraft = {
  parallelLimit: string;
  quotaUnit: QuotaUnit;
  resourceMetering: boolean;
  tokenLimit: string;
  /** USD input as typed; used only while `quotaUnit` is `usdEquivalent`. */
  valueLimit: string;
  tokenPeriod: ShareTokenPeriod;
  paid: boolean;
  price: string;
  trialHours: string;
  trialTokenLimit: string;
  trialValueLimit: string;
  serviceDurationMode: "fixed" | "permanent";
  serviceDurationDays: string;
  serviceDurationTouched: boolean;
  /** Paid seats only: how a buyer may end a paid period early. */
  termination: SeatTerminationDraft;
};
type SeatDraftField = "parallelLimit" | "tokenLimit" | "valueLimit" | "price" | "trialHours" | "trialTokenLimit" | "trialValueLimit" | "serviceDurationDays" | "terminationRate";
type SeatDraftValidation = {
  message: string;
  field?: SeatDraftField;
};
type ConfirmAction = {
  title: string;
  description: string;
  label: string;
  tone: "warning" | "danger";
  run: () => Promise<unknown>;
};

const TOKEN_PERIODS: ShareTokenPeriod[] = [
  "lifetime",
  "day",
  "week",
  "sevenDays",
  "calendarMonth",
  "thirtyDays",
];
const MAX_PRICE_MINOR = 100_000_000;

class SeatDraftError extends Error {
  readonly field: SeatDraftField;

  constructor(field: SeatDraftField, message: string) {
    super(message);
    this.name = "SeatDraftError";
    this.field = field;
  }
}

function emptySeat(periods: ShareTokenPeriod[] = TOKEN_PERIODS): SeatDraft {
  return {
    parallelLimit: "",
    quotaUnit: "tokens",
    resourceMetering: false,
    tokenLimit: "",
    valueLimit: "",
    tokenPeriod: periods.includes("lifetime") ? "lifetime" : periods[0] || "lifetime",
    paid: false,
    price: "",
    trialHours: "",
    trialTokenLimit: "",
    trialValueLimit: "",
    serviceDurationMode: "fixed",
    serviceDurationDays: "1",
    serviceDurationTouched: false,
    termination: seatTerminationDraft(),
  };
}

function seatDraft(seat: ShareMarketSeat): SeatDraft {
  const hours = seat.trialHoursOverride === undefined ? seat.trialHours : seat.trialHoursOverride;
  const tokens = seat.trialTokenLimitOverride === undefined ? seat.trialTokenLimit : seat.trialTokenLimitOverride;
  const trialValue = seat.trialValueLimitUsdMicrosOverride === undefined ? seat.trialValueLimitUsdMicros : seat.trialValueLimitUsdMicrosOverride;
  return {
    parallelLimit: seat.parallelLimit == null ? "" : String(seat.parallelLimit),
    quotaUnit: seat.valueQuota ? "usdEquivalent" : "tokens",
    resourceMetering: seat.valueQuota?.tariffPolicyId === "api-equivalent-v2",
    tokenLimit: seat.tokenLimit == null ? "" : tokensToMillionsInput(seat.tokenLimit),
    valueLimit: seat.valueQuota ? microsToUsdInput(seat.valueQuota.limitUsdMicros) : "",
    tokenPeriod: seat.tokenPeriod,
    paid: !seat.isFree,
    price: seat.cyclePriceMinor != null
      ? (seat.cyclePriceMinor / 100).toFixed(2)
      : "",
    trialHours: hours == null ? "" : String(hours),
    trialTokenLimit: tokens == null ? "" : tokensToMillionsInput(tokens),
    trialValueLimit: trialValue == null ? "" : microsToUsdInput(trialValue),
    serviceDurationMode: !seat.isFree || seat.serviceDurationDays == null ? "permanent" : "fixed",
    serviceDurationDays: String(seat.serviceDurationDays ?? 1),
    serviceDurationTouched: true,
    termination: seatTerminationDraft(seat),
  };
}

function positiveOptional(
  value: string,
  label: string,
  field: "parallelLimit" | "serviceDurationDays",
  t: TFn,
) {
  if (!value.trim()) return undefined;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new SeatDraftError(
      field,
      t("shareMarket.error.positiveInteger", { field: label }),
    );
  }
  return parsed;
}

function positiveOptionalTokenMillions(value: string, label: string, t: TFn) {
  if (!value.trim()) return undefined;
  const parsed = millionsInputToTokens(value);
  if (parsed == null || parsed < 1) {
    throw new SeatDraftError(
      "tokenLimit",
      t("shareMarket.error.positiveMillions", { field: label }),
    );
  }
  return parsed;
}

/** A USD seat always has a positive amount; unlimited seats use Token mode. */
function optionalUsdQuota(value: string, t: TFn, resources: boolean): ShareMarketSeatInput["valueQuota"] {
  const parsed = parseUsdLimit(value);
  if (!parsed.ok) throw new SeatDraftError("valueLimit", t(usdAmountErrorKey(parsed.error)));
  return { limitUsdMicros: parsed.micros, tariffPolicyId: resources ? "api-equivalent-v2" : "api-equivalent-v1" };
}

/** The draft as a paid USD seat, once its amount and monthly price parse. */
function draftDiscountSeat(draft: SeatDraft) {
  if (draft.quotaUnit !== "usdEquivalent" || !draft.paid) return null;
  const limit = parseUsdLimit(draft.valueLimit);
  const price = draft.price.trim();
  if (!limit.ok || !/^\d+(?:\.\d{1,2})?$/.test(price) || Number(price) <= 0) return null;
  return {
    isFree: false,
    valueQuota: { limitUsdMicros: limit.micros, tariffPolicyId: draft.resourceMetering ? "api-equivalent-v2" as const : "api-equivalent-v1" as const },
    tokenPeriod: draft.tokenPeriod,
    cyclePriceMinor: Math.round(Number(price) * 100),
    dailyRateMinor: undefined,
  };
}

/** Whether the draft limits usage at all, in the unit it is set to. */
function draftHasQuota(draft: SeatDraft) {
  return (draft.quotaUnit === "usdEquivalent" ? draft.valueLimit : draft.tokenLimit).trim() !== "";
}

function normalizedSeat(draft: SeatDraft, t: TFn): ShareMarketSeatInput {
  const seat = normalizedSeatTerms(draft, t);
  if (!draft.paid) return seat;
  const forbidden = draft.termination.earlyTermination === "forbidden";
  const terminationRateBps = seatTerminationRateBps(draft.termination.terminationRate);
  if (terminationRateBps === undefined) {
    // The rate field is hidden while forbidden: keep the stored rate rather
    // than block saving on a value the seller cannot see.
    if (forbidden) return { ...seat, earlyTermination: "forbidden" };
    throw new SeatDraftError("terminationRate", t("shareSeatTerms.rateInvalid"));
  }
  // Forbidding keeps the custom rate, so allowing again restores it.
  return { ...seat, earlyTermination: draft.termination.earlyTermination, terminationRateBps };
}

function normalizedSeatTerms(draft: SeatDraft, t: TFn): ShareMarketSeatInput {
  const parallelLimit = positiveOptional(
    draft.parallelLimit,
    t("shareMarket.parallel"),
    "parallelLimit",
    t,
  );
  const usd = draft.quotaUnit === "usdEquivalent";
  const tokenLimit = usd ? undefined : positiveOptionalTokenMillions(draft.tokenLimit, t("shareMarket.tokens"), t);
  const valueQuota = usd ? optionalUsdQuota(draft.valueLimit, t, draft.resourceMetering) : undefined;
  const serviceDurationDays = draft.paid || draft.serviceDurationMode === "permanent"
    ? undefined
    : positiveOptional(
        draft.serviceDurationDays,
        t("shareMarket.serviceDuration.days"),
        "serviceDurationDays",
        t,
      );
  if (serviceDurationDays != null && serviceDurationDays > 365) {
    throw new SeatDraftError(
      "serviceDurationDays",
      t("shareMarket.error.serviceDuration"),
    );
  }
  const base: ShareMarketSeatInput = {
    parallelLimit,
    tokenLimit,
    valueQuota,
    tokenPeriod: tokenLimit == null && valueQuota == null ? "lifetime" : draft.tokenPeriod,
    serviceDurationDays,
  };
  if (!draft.paid) return base;
  const amount = Number(draft.price);
  const cyclePriceMinor = Math.round(amount * 100);
  if (!/^\d+(?:\.\d{1,2})?$/.test(draft.price.trim()) || amount <= 0 || !Number.isSafeInteger(cyclePriceMinor)) {
    throw new SeatDraftError("price", t("shareMarket.error.price"));
  }
  if (cyclePriceMinor > MAX_PRICE_MINOR) {
    throw new SeatDraftError("price", t("shareMarket.error.priceRange"));
  }
  const trialHours = draft.trialHours.trim() === "" ? undefined : Number(draft.trialHours);
  if (trialHours != null && (!/^\d+$/.test(draft.trialHours) || !Number.isSafeInteger(trialHours) || trialHours < 0 || trialHours > 720)) {
    throw new SeatDraftError("trialHours", t("shareMarket.error.nonNegativeInteger", { field: t("shareMarket.dialog.trialHours") }));
  }
  if (trialHours === 0) {
    return { ...base, serviceDurationDays: undefined, cyclePriceMinor, currency: MARKET_CURRENCY, trialHours, trialTokenLimit: undefined };
  }
  if (usd) {
    const trialValue = draft.trialValueLimit.trim() === "" ? undefined : parseUsdLimit(draft.trialValueLimit, { allowZero: true });
    if (trialValue && !trialValue.ok) throw new SeatDraftError("trialValueLimit", t(usdAmountErrorKey(trialValue.error)));
    return { ...base, serviceDurationDays: undefined, cyclePriceMinor, currency: MARKET_CURRENCY, trialHours,
      trialValueLimitUsdMicros: trialValue?.ok ? trialValue.micros : undefined };
  }
  if (draft.trialTokenLimit.trim() !== "" && !validTokenMillionsInput(draft.trialTokenLimit, { allowZero: true })) {
    throw new SeatDraftError("trialTokenLimit", t("shareMarket.error.nonNegativeMillions", { field: t("shareMarket.dialog.trialTokenLimit") }));
  }
  const trialTokenLimit = draft.trialTokenLimit.trim() === "" ? undefined : millionsInputToTokens(draft.trialTokenLimit);
  if (trialTokenLimit === null) {
    throw new SeatDraftError("trialTokenLimit", t("shareMarket.error.nonNegativeMillions", { field: t("shareMarket.dialog.trialTokenLimit") }));
  }
  return { ...base, serviceDurationDays: undefined, cyclePriceMinor, currency: MARKET_CURRENCY, trialHours, trialTokenLimit };
}

function seatDraftValidation(
  draft: SeatDraft,
  t: TFn,
  shareParallelLimit?: number,
): SeatDraftValidation {
  try {
    const seat = normalizedSeat(draft, t);
    if (
      shareParallelLimit != null &&
      shareParallelLimit >= 0 &&
      seat.parallelLimit != null &&
      seat.parallelLimit > shareParallelLimit
    ) {
      return {
        field: "parallelLimit",
        message: t("shareMarket.error.parallelExceedsShareValue", {
          limit: shareParallelLimit,
        }),
      };
    }
    return { message: "" };
  } catch (reason) {
    return {
      field: reason instanceof SeatDraftError ? reason.field : undefined,
      message: reason instanceof Error ? reason.message : String(reason),
    };
  }
}

function fieldClass(invalid = false) {
  return cn(
    "h-10 min-w-0 rounded-md border bg-white px-3 text-sm text-slate-900 outline-none focus:border-slate-400 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-500",
    invalid ? "border-rose-400" : "border-slate-200",
  );
}

function SeatFields({
  draft,
  shareId,
  supportedPeriods,
  disabled = false,
  validation = { message: "" },
  onChange,
}: {
  draft: SeatDraft;
  /** Enables the Token / USD-equivalent switch, gated on this Share's Server. */
  shareId?: string;
  supportedPeriods?: ShareTokenPeriod[];
  disabled?: boolean;
  validation?: SeatDraftValidation;
  onChange: (draft: SeatDraft) => void;
}) {
  const { locale, t } = useLocaleText();
  const [trialPolicy, setTrialPolicy] = React.useState<MarketTrialPolicy | null>(null);
  const [trialError, setTrialError] = React.useState("");
  React.useEffect(() => { let active = true; getMarketTrialPolicy().then((p) => { if (active) setTrialPolicy(p); }).catch((e) => { if (active) setTrialError(e instanceof Error ? e.message : String(e)); }); return () => { active = false; }; }, []);
  const errorId = React.useId();
  const readinessId = React.useId();
  const usdState = useMarketValueQuotaReadiness(shareId, draft.resourceMetering);
  const usdReady = usdState.readiness?.ready === true;
  const periods = supportedPeriods?.length ? supportedPeriods : TOKEN_PERIODS;
  const patch = (value: Partial<SeatDraft>) => onChange({ ...draft, ...value });
  const invalid = (field: SeatDraftField) => validation.field === field;
  const describedBy = (field: SeatDraftField) => invalid(field) ? errorId : undefined;
  const usd = draft.quotaUnit === "usdEquivalent";
  const trialAmountField = usd ? "trialValueLimit" : "trialTokenLimit";
  const amountField: SeatDraftField = usd ? "valueLimit" : "tokenLimit";
  const hasQuota = draftHasQuota(draft);
  const effectiveTrialHours = draft.trialHours.trim() === "" ? trialPolicy?.shareHours : Number(draft.trialHours);
  const effectiveTrialValue = draft.trialValueLimit.trim() === "" ? trialPolicy?.shareValueUsdMicros
    : (() => { const parsed = parseUsdLimit(draft.trialValueLimit, { allowZero: true }); return parsed.ok ? parsed.micros : undefined; })();
  const needsValueTrialUpgrade = usd && usdReady && usdState.readiness?.valueTrialReady !== true
    && effectiveTrialHours != null && effectiveTrialHours > 0 && effectiveTrialValue != null && effectiveTrialValue !== "0";
  return (
    <div className="grid min-w-0 gap-3">
      {shareId ? (
        <div className="grid gap-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-slate-500">{t("shareMarket.quota.unit")}</span>
            <div className="w-full sm:w-64">
              <QuotaUnitSwitch
                value={draft.quotaUnit}
                onChange={(quotaUnit) => patch({ quotaUnit })}
                usdDisabled={!usdReady}
                disabled={disabled}
                readinessId={readinessId}
                t={t}
              />
            </div>
          </div>
          {usd ? <ValueResourceToggle t={t} value={draft.resourceMetering} onChange={(resourceMetering) => patch({ resourceMetering })} disabled={disabled} /> : null}
          <MarketValueReadinessLine id={readinessId} state={usdState} quiet={!usd} />
        </div>
      ) : null}
      <div className={cn("grid min-w-0 gap-3", hasQuota ? "sm:grid-cols-3" : "sm:grid-cols-2")}>
        <label className="grid gap-1 text-xs text-slate-500">
          {t("shareMarket.parallel")}
          <input className={fieldClass(invalid("parallelLimit"))} inputMode="numeric" disabled={disabled} aria-invalid={invalid("parallelLimit")} aria-describedby={describedBy("parallelLimit")} value={draft.parallelLimit} placeholder={t("shareMarket.dialog.unlimited")} onChange={(event) => patch({ parallelLimit: event.target.value })} />
        </label>
        <label className="grid gap-1 text-xs text-slate-500">
          {usd ? t("shareMarket.quota.usdLimit") : t("shareMarket.tokensMillions")}
          <span className="relative block">
            {usd ? <span aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-slate-400">$</span> : null}
            <input
              className={cn(fieldClass(invalid(amountField)), "w-full", usd && "pl-6")}
              inputMode="decimal"
              autoComplete="off"
              disabled={disabled}
              aria-invalid={invalid(amountField)}
              aria-describedby={describedBy(amountField)}
              value={usd ? draft.valueLimit : draft.tokenLimit}
              placeholder={t("shareMarket.dialog.unlimited")}
              onChange={(event) => {
                const amount = event.target.value;
                patch({
                  ...(usd ? { valueLimit: amount } : { tokenLimit: amount }),
                  tokenPeriod: amount.trim() && !periods.includes(draft.tokenPeriod)
                    ? periods[0] || "lifetime"
                    : draft.tokenPeriod,
                });
              }}
            />
          </span>
        </label>
        {hasQuota ? (
          <label className="grid gap-1 text-xs text-slate-500">
            {t(usd ? "shareMarket.quota.period" : "shareMarket.tokenPeriod")}
            <CompactSelect
              value={draft.tokenPeriod}
              options={periods.map((period) => ({ value: period, label: t(`shareMarket.period.${period}`) }))}
              onChange={(value) => patch({ tokenPeriod: value as ShareTokenPeriod })}
              ariaLabel={t(usd ? "shareMarket.quota.period" : "shareMarket.tokenPeriod")}
              disabled={disabled}
              className="w-full"
              triggerClassName="h-10 w-full text-sm"
            />
          </label>
        ) : null}
      </div>
      {usd ? <UsdSeatTerms parallelLimit={draft.parallelLimit} /> : null}
      <SegmentedControl
        value={draft.paid ? "paid" : "free"}
        onChange={(value) => {
          const paid = value === "paid";
          patch({
            paid,
            ...(paid
              ? { serviceDurationMode: "permanent" as const }
              : !draft.serviceDurationTouched
                ? { serviceDurationMode: "fixed" as const, serviceDurationDays: "1" }
                : {}),
          });
        }}
        ariaLabel={t("shareMarket.dialog.amount")}
        size="md"
        fullWidth
        disabled={disabled}
        items={[
          { id: "free", label: t("shareMarket.dialog.freeMode") },
          { id: "paid", label: t("shareMarket.dialog.paidMode") },
        ]}
      />
      {draft.paid ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-xs text-slate-500">
              {t("shareMarket.dialog.monthlyAmount")}
              <input className={fieldClass(invalid("price"))} inputMode="decimal" disabled={disabled} aria-invalid={invalid("price")} aria-describedby={describedBy("price")} value={draft.price} onChange={(event) => patch({ price: event.target.value })} />
            </label>
            <div className="grid gap-1 text-xs text-slate-500">
              {t("shareMarket.dialog.currency")}
              <div className="flex h-10 items-center rounded-md border border-slate-200 bg-slate-50 px-3 text-sm font-medium">{MARKET_CURRENCY}</div>
            </div>
          </div>
          <ProviderCommissionPreview price={draft.price} />
          <SellerDiscountPreview seat={draftDiscountSeat(draft)} />
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-xs text-slate-500">
              {t("shareMarket.dialog.trialHours")}
              <input
                className={fieldClass(invalid("trialHours"))}
                placeholder={t("clientMarket.trialInherit")}
                type="number" min={0} max={720} step={1}
                inputMode="numeric"
                disabled={disabled}
                aria-invalid={invalid("trialHours")}
                aria-describedby={describedBy("trialHours")}
                value={draft.trialHours}
                onChange={(event) => {
                  const trialHours = event.target.value;
                  patch({ trialHours });
                }}
              />
            </label>
            <label className="grid gap-1 text-xs text-slate-500">
              {t(usd ? "shareMarket.dialog.trialValueLimit" : "shareMarket.dialog.trialTokenLimit")}
              <span className="relative block">
              {usd ? <span aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-slate-400">$</span> : null}
              <input
                className={cn(fieldClass(invalid(trialAmountField)), "w-full", usd && "pl-6")}
                placeholder={t("clientMarket.trialInherit")}
                inputMode="decimal"
                disabled={disabled || draft.trialHours === "0"}
                aria-invalid={invalid(trialAmountField)}
                aria-describedby={describedBy(trialAmountField)}
                value={usd ? draft.trialValueLimit : draft.trialTokenLimit}
                onChange={(event) => {
                  patch(usd ? { trialValueLimit: event.target.value } : { trialTokenLimit: event.target.value });
                }}
              />
              </span>
            </label>
          </div>
          <div className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
            {trialPolicy ? <span className="min-w-0">{t(usd ? "marketTrial.valueDefaults" : "marketTrial.defaults", { hours: trialPolicy.shareHours, tokens: trialPolicy.shareTokens > 0 ? formatTokenMillions(trialPolicy.shareTokens, locale) : t("marketTrial.timeOnly"), amount: trialPolicy.shareValueUsdMicros !== "0" ? formatUsdLimit(trialPolicy.shareValueUsdMicros) : t("marketTrial.timeOnly") })}</span> : null}
            <InfoHint label={t("shareMarket.dialog.trialHours")}>
              <span className="grid gap-1.5">
                <span>{t("marketTrial.overrideHelp")}</span>
                {usd && draft.valueLimit.trim() ? <span>{t("shareMarket.quota.usdTrial")}</span> : null}
              </span>
            </InfoHint>
          </div>
          {needsValueTrialUpgrade ? <p role="alert" className="text-xs text-danger">{t("shareMarket.quota.usdTrialUpgrade")}</p> : null}
          {trialError ? <p role="alert" className="text-xs text-danger">{trialError}</p> : null}
          <SeatTerminationFields
            value={draft.termination}
            disabled={disabled}
            invalid={invalid("terminationRate")}
            describedBy={describedBy("terminationRate")}
            fieldClassName={fieldClass(invalid("terminationRate"))}
            onChange={(termination) => patch({ termination })}
          />
        </>
      ) : null}
      {!draft.paid ? <div className="grid gap-2">
        <span className="text-xs text-slate-500">{t("shareMarket.serviceDuration.label")}</span>
        <SegmentedControl
          value={draft.serviceDurationMode}
          onChange={(value) => patch({ serviceDurationMode: value, serviceDurationTouched: true })}
          ariaLabel={t("shareMarket.serviceDuration.label")}
          size="md"
          fullWidth
          disabled={disabled}
          items={[
            { id: "fixed", label: t("shareMarket.serviceDuration.fixed") },
            { id: "permanent", label: t("shareMarket.serviceDuration.permanent") },
          ]}
        />
        {draft.serviceDurationMode === "fixed" ? (
          <label className="grid gap-1 text-xs text-slate-500">
            {t("shareMarket.serviceDuration.days")}
            <input type="number" min={1} max={365} className={fieldClass(invalid("serviceDurationDays"))} disabled={disabled} aria-invalid={invalid("serviceDurationDays")} aria-describedby={describedBy("serviceDurationDays")} value={draft.serviceDurationDays} onChange={(event) => patch({ serviceDurationDays: event.target.value, serviceDurationTouched: true })} />
          </label>
        ) : null}
      </div> : (
        <p className="text-xs leading-5 text-slate-500">{t("shareMarket.serviceDuration.monthlyManaged")}</p>
      )}
      {validation.message ? <p id={errorId} role="alert" className="text-xs leading-5 text-rose-700">{validation.message}</p> : null}
    </div>
  );
}

function ShareCapacitySummary({
  parallelLimit,
  tokenLimit,
  expiresAt,
}: {
  parallelLimit?: number;
  tokenLimit?: number;
  expiresAt?: string;
}) {
  const { locale, t } = useLocaleText();
  return (
    <div className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
      <strong className="text-slate-700">{t("shareMarket.dialog.shareCapacity")}</strong>
      <span>{t("shareMarket.dialog.capacityParallel", {
        value: parallelLimit == null ? t("common.unlimited") : parallelLimit,
      })}</span>
      <span>{t("shareMarket.dialog.capacityTokens", {
        value: tokenLimit == null ? t("common.unlimited") : formatTokenMillions(tokenLimit, locale),
      })}</span>
      {expiresAt ? (
        <span>{t("shareMarket.dialog.capacityExpires", {
          value: expiryTitle(expiresAt) === "∞" ? t("common.unlimited") : expiryTitle(expiresAt),
        })}</span>
      ) : null}
    </div>
  );
}

export function ShareMarketAddListingDialog({
  open,
  onOpenChange,
  onSaved,
  onReopenListing,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
  onReopenListing?: (listingId: string) => void;
}) {
  const { t } = useLocaleText();
  const [shares, setShares] = React.useState<ShareMarketOwnedShare[]>([]);
  const [shareId, setShareId] = React.useState("");
  const [seats, setSeats] = React.useState<SeatDraft[]>([emptySeat()]);
  const [loading, setLoading] = React.useState(false);
  const [loadRevision, setLoadRevision] = React.useState(0);
  const [loadError, setLoadError] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");

  React.useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let active = true;
    setShares([]);
    setShareId("");
    setSeats([emptySeat()]);
    setLoading(true);
    setLoadError("");
    setError("");
    getShareMarketOwnedShares(controller.signal)
      .then((items) => {
        if (!active) return;
        const eligible = items.filter(canCreateOwnedShareListing);
        setShares(items);
        setShareId(eligible[0]?.shareId || "");
        setSeats([emptySeat(eligible[0]?.supportedUserTokenPeriods)]);
      })
      .catch((reason) => {
        if (active && !controller.signal.aborted) {
          setLoadError(shareMarketMutationError(reason, t));
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [loadRevision, open, t]);

  const eligibleShares = shares.filter(canCreateOwnedShareListing);
  const blockedShares = shares.filter((item) => !eligibleShares.includes(item));
  const selected = eligibleShares.find((share) => share.shareId === shareId);
  const seatErrors = seats.map((seat) => seatDraftValidation(seat, t, selected?.parallelLimit));
  const hasPaidSeat = seats.some((seat) => seat.paid);
  const paidReadiness = usePaidOfferReadiness(open && hasPaidSeat);
  const formInvalid = seatErrors.some((validation) => !!validation.message) ||
    (hasPaidSeat && paidReadiness.blocked);
  const save = async () => {
    if (!shareId || busy || formInvalid) return;
    setBusy(true);
    setError("");
    try {
      await createShareMarketListing(shareId, seats.map((seat) => normalizedSeat(seat, t)));
      onOpenChange(false);
      onSaved();
    } catch (reason) {
      setError(shareMarketMutationError(reason, t));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal.Backdrop isOpen={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <Modal.Container placement="center">
        <Modal.Dialog className="light w-[min(720px,calc(100vw-2rem))] max-w-none !bg-white !text-slate-900">
          <Modal.Header><Modal.Heading>{t("shareMarket.dialog.title")}</Modal.Heading></Modal.Header>
          <Modal.Body className="grid max-h-[75vh] gap-4 overflow-y-auto">
            {loading ? <div className="flex items-center gap-2 py-6 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />{t("common.loading")}</div> : null}
            {!loading && !loadError && eligibleShares.length === 0 ? <p className="text-sm text-slate-500">{t("shareMarket.dialog.noShares")}</p> : null}
            {!loading && loadError ? (
              <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-rose-200 bg-rose-50 px-3 py-2.5 text-sm text-rose-800">
                <span className="min-w-[12rem] flex-1">{loadError}</span>
                <Button className="whitespace-nowrap" size="sm" variant="outline" onClick={() => setLoadRevision((current) => current + 1)}>
                  <RefreshCw className="h-4 w-4" />
                  {t("common.retry")}
                </Button>
              </div>
            ) : null}
            {!loading && eligibleShares.length ? (
              <>
                <label className="grid gap-1 text-xs text-slate-500">
                  {t("shareMarket.dialog.selectShare")}
                  <CompactSelect
                    value={shareId}
                    options={eligibleShares.map((share) => ({
                      value: share.shareId,
                      label: share.subdomain || share.shareName,
                      content: <OwnedShareOptionIdentity share={share} />,
                    }))}
                    onChange={(value) => {
                      const next = eligibleShares.find((share) => share.shareId === value);
                      setShareId(value);
                      setSeats([emptySeat(next?.supportedUserTokenPeriods)]);
                    }}
                    ariaLabel={t("shareMarket.dialog.selectShare")}
                    className="w-full"
                    triggerClassName="min-h-9 w-full py-1.5 text-xs"
                  />
                </label>
                {selected ? <ShareCapacitySummary parallelLimit={selected.parallelLimit} tokenLimit={selected.tokenLimit} expiresAt={selected.expiresAt} /> : null}
                <div className="grid gap-4">
                  {seats.map((seat, index) => (
                    <section key={index} className="grid gap-3 border-t border-slate-200 pt-4 first:border-0 first:pt-0">
                      <div className="flex items-center justify-between gap-2">
                        <strong className="text-sm">{t("shareMarket.seat", { position: index + 1 })}</strong>
                        <div className="flex gap-1">
                          <Button isIconOnly size="sm" variant="ghost" aria-label={t("shareMarket.copySeat")} isDisabled={busy || seats.length >= 20} onClick={() => setSeats((items) => [...items.slice(0, index + 1), { ...items[index] }, ...items.slice(index + 1)])}><Copy className="h-4 w-4" /></Button>
                          {seats.length > 1 ? <Button isIconOnly size="sm" variant="ghost" aria-label={t("common.delete")} isDisabled={busy} onClick={() => setSeats((items) => items.filter((_, itemIndex) => itemIndex !== index))}><X className="h-4 w-4" /></Button> : null}
                        </div>
                      </div>
                      <SeatFields draft={seat} shareId={selected?.shareId} supportedPeriods={selected?.supportedUserTokenPeriods} disabled={busy} validation={seatErrors[index]} onChange={(next) => setSeats((items) => items.map((item, itemIndex) => itemIndex === index ? next : item))} />
                    </section>
                  ))}
                  {seats.length < 20 ? <Button variant="outline" isDisabled={busy} onClick={() => setSeats((items) => [...items, emptySeat(selected?.supportedUserTokenPeriods)])}><Plus className="h-4 w-4" />{t("shareMarket.dialog.addSeat")}</Button> : null}
                </div>
                {hasPaidSeat ? <PaidOfferReadinessNotice readiness={paidReadiness} /> : null}
              </>
            ) : null}
            {!loading && blockedShares.length ? (
              <section className="grid gap-2 border-t border-slate-200 pt-4">
                <strong className="text-xs font-semibold text-slate-700">{t("shareMarket.dialog.blockedTitle")}</strong>
                <div className="grid gap-2">
                  {blockedShares.map((share) => (
                    <div key={share.shareId} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                      <span className="min-w-0 flex-1">
                        <MarketShareIdentity source={share} />
                      </span>
                      <span>{t(ownedShareBlockedReasonKey(share.createBlockedReason))}</span>
                      {share.reopenListingId && onReopenListing ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="whitespace-nowrap"
                          onClick={() => {
                            onOpenChange(false);
                            onReopenListing(share.reopenListingId!);
                          }}
                        >
                          <RotateCcw className="h-4 w-4" />
                          {t("shareMarket.reopen.action")}
                        </Button>
                      ) : null}
                    </div>
                  ))}
                </div>
              </section>
            ) : null}
            {error ? <p className="text-sm text-rose-700">{error}</p> : null}
          </Modal.Body>
          <Modal.Footer>
            <Button variant="ghost" isDisabled={busy} onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
            <Button variant="primary" isDisabled={busy || loading || !shareId || formInvalid} onClick={() => void save()}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}{t("shareMarket.dialog.create")}</Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

type ReopenExistingDraft = {
  seat: ShareMarketSeat;
  selected: boolean;
  draft: SeatDraft;
};

function ReopenListingDialog({
  listing,
  onOpenChange,
  onSaved,
}: {
  listing: ShareMarketListing | null;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const { t } = useLocaleText();
  const [existing, setExisting] = React.useState<ReopenExistingDraft[]>([]);
  const [newSeats, setNewSeats] = React.useState<SeatDraft[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");

  React.useEffect(() => {
    if (!listing) return;
    const reusable = reopenableListingSeats(listing);
    setExisting(reusable.map((seat) => ({ seat, selected: true, draft: seatDraft(seat) })));
    setNewSeats(reusable.length ? [] : [emptySeat(listing.supportedUserTokenPeriods)]);
    setBusy(false);
    setError("");
  }, [listing]);

  const selectedExisting = existing.filter((item) => item.selected);
  const activeSeatCount = listing ? activeListingSeatCount(listing) : 0;
  const requestedSeatCount = selectedExisting.length + newSeats.length;
  const existingErrors = existing.map((item) =>
    item.selected && listing
      ? seatDraftValidation(item.draft, t, listing.parallelLimit)
      : { message: "" },
  );
  const newSeatErrors = newSeats.map((seat) =>
    listing ? seatDraftValidation(seat, t, listing.parallelLimit) : { message: "" },
  );
  const hasPaidSeat = selectedExisting.some((item) => item.draft.paid)
    || newSeats.some((item) => item.paid);
  const paidReadiness = usePaidOfferReadiness(!!listing && hasPaidSeat);
  const atSeatLimit = activeSeatCount + requestedSeatCount >= 20;
  const formInvalid = requestedSeatCount === 0
    || !listing?.canReopen
    || activeSeatCount + requestedSeatCount > 20
    || existingErrors.some((validation) => !!validation.message)
    || newSeatErrors.some((validation) => !!validation.message)
    || (hasPaidSeat && paidReadiness.blocked);

  const save = async () => {
    if (!listing || busy || formInvalid) return;
    setBusy(true);
    setError("");
    try {
      await reopenShareMarketListing(listing.id, {
        existingSeats: selectedExisting.map((item) => ({
          seatId: item.seat.id,
          offerRevision: item.seat.offerRevision,
          seat: normalizedSeat(item.draft, t),
        })),
        newSeats: newSeats.map((seat) => normalizedSeat(seat, t)),
      });
      onOpenChange(false);
      onSaved();
    } catch (reason) {
      setError(shareMarketMutationError(reason, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal.Backdrop isOpen={!!listing} onOpenChange={(next) => !next && !busy && onOpenChange(false)}>
      <Modal.Container placement="center">
        <Modal.Dialog className="light w-[min(760px,calc(100vw-2rem))] max-w-none !bg-white !text-slate-900">
          <Modal.Header><Modal.Heading>{t("shareMarket.reopen.title")}</Modal.Heading></Modal.Header>
          <Modal.Body className="grid max-h-[75vh] gap-4 overflow-y-auto">
            {listing ? (
              <>
                <div className="grid gap-1 text-sm text-slate-600">
                  <strong className="text-slate-900">{listing.shareName}</strong>
                  <span>{t("shareMarket.reopen.hint")}</span>
                </div>
                <ShareCapacitySummary parallelLimit={listing.parallelLimit} tokenLimit={listing.tokenLimit} />
                {!listing.canReopen ? (
                  <p role="alert" className="border-l-2 border-amber-400 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800">
                    {t(reopenBlockedReasonKey(listing.reopenBlockedReason))}
                  </p>
                ) : null}
                {activeSeatCount ? (
                  <p className="border-l-2 border-emerald-400 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
                    {t("shareMarket.reopen.activeSeatsHint", { count: activeSeatCount })}
                  </p>
                ) : null}

                {existing.length ? (
                  <section className="grid gap-3">
                    <div className="flex min-w-0 items-center gap-1">
                      <strong className="text-sm text-slate-900">{t("shareMarket.reopen.existingSeats")}</strong>
                      <InfoHint>{t("shareMarket.reopen.existingSeatsHint")}</InfoHint>
                    </div>
                    {existing.map((item, index) => (
                      <section key={item.seat.id} className="grid gap-3 border-t border-slate-200 pt-4">
                        <div className="flex min-w-0 items-center justify-between gap-3">
                          <label className="flex min-w-0 items-center gap-2 text-sm font-medium text-slate-900">
                            <input
                              type="checkbox"
                              className="h-4 w-4 accent-emerald-600"
                              checked={item.selected}
                              disabled={busy}
                              onChange={(event) => setExisting((items) => items.map((current, itemIndex) =>
                                itemIndex === index ? { ...current, selected: event.target.checked } : current
                              ))}
                            />
                            {t("shareMarket.seat", { position: item.seat.position })}
                          </label>
                          <Button
                            isIconOnly
                            size="sm"
                            variant="ghost"
                            aria-label={t("shareMarket.copySeat")}
                            isDisabled={busy || atSeatLimit}
                            onClick={() => setNewSeats((items) => [...items, { ...item.draft }])}
                          >
                            <Copy className="h-4 w-4" />
                          </Button>
                        </div>
                        <SeatFields
                          draft={item.draft}
                          shareId={listing.shareId}
                          supportedPeriods={listing.supportedUserTokenPeriods}
                          disabled={busy || !item.selected}
                          validation={existingErrors[index]}
                          onChange={(next) => setExisting((items) => items.map((current, itemIndex) =>
                            itemIndex === index ? { ...current, draft: next } : current
                          ))}
                        />
                      </section>
                    ))}
                  </section>
                ) : (
                  <p className="text-sm text-slate-500">{t("shareMarket.reopen.noExistingSeats")}</p>
                )}

                {newSeats.length ? (
                  <section className="grid gap-3">
                    <strong className="text-sm text-slate-900">{t("shareMarket.reopen.newSeats")}</strong>
                    {newSeats.map((seat, index) => (
                      <section key={index} className="grid gap-3 border-t border-slate-200 pt-4">
                        <div className="flex items-center justify-between gap-2">
                          <strong className="text-sm">{t("shareMarket.reopen.newSeat", { position: index + 1 })}</strong>
                          <div className="flex gap-1">
                            <Button isIconOnly size="sm" variant="ghost" aria-label={t("shareMarket.copySeat")} isDisabled={busy || atSeatLimit} onClick={() => setNewSeats((items) => [...items.slice(0, index + 1), { ...items[index] }, ...items.slice(index + 1)])}><Copy className="h-4 w-4" /></Button>
                            <Button isIconOnly size="sm" variant="ghost" aria-label={t("common.delete")} isDisabled={busy} onClick={() => setNewSeats((items) => items.filter((_, itemIndex) => itemIndex !== index))}><X className="h-4 w-4" /></Button>
                          </div>
                        </div>
                        <SeatFields draft={seat} shareId={listing.shareId} supportedPeriods={listing.supportedUserTokenPeriods} disabled={busy} validation={newSeatErrors[index]} onChange={(next) => setNewSeats((items) => items.map((current, itemIndex) => itemIndex === index ? next : current))} />
                      </section>
                    ))}
                  </section>
                ) : null}
                {!atSeatLimit ? (
                  <Button variant="outline" isDisabled={busy} onClick={() => setNewSeats((items) => [...items, emptySeat(listing.supportedUserTokenPeriods)])}>
                    <Plus className="h-4 w-4" />{t("shareMarket.reopen.addNewSeat")}
                  </Button>
                ) : null}
                {requestedSeatCount === 0 ? <p role="alert" className="text-xs text-rose-700">{t("shareMarket.reopen.selectSeat")}</p> : null}
                {hasPaidSeat ? <PaidOfferReadinessNotice readiness={paidReadiness} /> : null}
              </>
            ) : null}
            {error ? <p role="alert" className="text-sm text-rose-700">{error}</p> : null}
          </Modal.Body>
          <Modal.Footer>
            <Button variant="ghost" isDisabled={busy} onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
            <Button variant="primary" isDisabled={busy || !listing || formInvalid} onClick={() => void save()}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
              {t("shareMarket.reopen.confirm")}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

function SeatDialog({
  listing,
  seat,
  template,
  onOpenChange,
  onSaved,
}: {
  listing: ShareMarketListing | null;
  seat?: ShareMarketSeat;
  template?: ShareMarketSeat;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const { t } = useLocaleText();
  const [draft, setDraft] = React.useState<SeatDraft>(() =>
    seat
      ? seatDraft(seat)
      : template
        ? seatDraft(template)
        : listing
          ? emptySeat(listing.supportedUserTokenPeriods)
          : emptySeat(),
  );
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  React.useEffect(() => {
    if (!listing) return;
    setDraft(seat ? seatDraft(seat) : template ? seatDraft(template) : emptySeat(listing.supportedUserTokenPeriods));
    setError("");
  }, [listing, seat, template]);
  const validation = listing
    ? seatDraftValidation(draft, t, listing.parallelLimit)
    : { message: "" };
  const paidReadiness = usePaidOfferReadiness(!!listing && draft.paid);
  const save = async () => {
    if (!listing || busy || validation.message || (draft.paid && paidReadiness.blocked)) return;
    setBusy(true);
    setError("");
    try {
      const input = normalizedSeat(draft, t);
      if (seat) await updateShareMarketSeat(seat.id, input, seat.offerRevision);
      else await addShareMarketSeat(listing.id, input);
      onOpenChange(false);
      onSaved();
    } catch (reason) {
      setError(shareMarketMutationError(reason, t));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal.Backdrop isOpen={!!listing} onOpenChange={(open) => !busy && onOpenChange(open)}>
      <Modal.Container placement="center">
        <Modal.Dialog className="light w-[min(620px,calc(100vw-2rem))] max-w-none !bg-white !text-slate-900">
          <Modal.Header><Modal.Heading>{seat ? t("shareMarket.manage") : template ? t("shareMarket.createFromSeat") : t("shareMarket.addSeat")}</Modal.Heading></Modal.Header>
          <Modal.Body className="grid max-h-[75vh] gap-4 overflow-y-auto">
            {listing ? <ShareCapacitySummary parallelLimit={listing.parallelLimit} tokenLimit={listing.tokenLimit} /> : null}
            <SeatFields draft={draft} shareId={listing?.shareId} supportedPeriods={listing?.supportedUserTokenPeriods} disabled={busy} validation={validation} onChange={setDraft} />
            {draft.paid ? <PaidOfferReadinessNotice readiness={paidReadiness} /> : null}
            {error ? <p className="text-sm text-rose-700">{error}</p> : null}
          </Modal.Body>
          <Modal.Footer>
            <Button variant="ghost" isDisabled={busy} onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
            <Button variant="primary" isDisabled={busy || !!validation.message || (draft.paid && paidReadiness.blocked)} onClick={() => void save()}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{t("common.save")}</Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

function seatQuotaLabel(seat: ShareMarketSeat, locale: string, t: TFn) {
  return [
    t("shareMarket.parallelShort", { value: seat.parallelLimit == null ? "∞" : seat.parallelLimit }),
    formatSeatQuota(seat, locale, t("common.unlimited"), (period) => t(`shareMarket.period.${period}`), (amount) => t("shareMarket.quota.usdAmount", { amount })),
  ].join(" · ");
}

function rentedSeatTokenUsage(
  seat: ShareMarketSeat,
  rows: ShareUserLimitStatusRow[],
  locale: string,
  t: TFn,
) {
  const email = seat.subscription?.renterEmail?.trim().toLowerCase();
  if (!email) return null;
  const row = rows.find((item) => item.email.trim().toLowerCase() === email);
  const used = row?.tokensUsed || 0;
  const limit = seat.tokenLimit ?? row?.tokenLimit;
  const period = seat.tokenPeriod || row?.tokenPeriod || "lifetime";
  const limited = limit != null && limit > 0;
  return [
    `${compactTokens(used, locale)} / ${limited ? compactTokens(limit, locale) : t("common.unlimited")}`,
    t(`shareMarket.period.${period}`),
  ].join(" · ");
}

/** A rented USD seat's API-value usage, or a note that it has not synced yet. */
function rentedSeatValueUsage(seat: ShareMarketSeat, rows: ValueQuotaStatus[], t: TFn) {
  const email = seat.subscription?.renterEmail?.trim().toLowerCase();
  if (!seat.valueQuota) return null;
  const row = email ? rows.find((item) => item.email.trim().toLowerCase() === email
    && item.limitUsdMicros === seat.valueQuota?.limitUsdMicros && item.tokenPeriod === seat.tokenPeriod) : undefined;
  const limit = formatUsdLimit(seat.valueQuota.limitUsdMicros);
  if (!row) return `${t("shareMarket.quota.syncing")} / ${limit}`;
  return [`${formatQuotaPicos(row.usedPicos)} / ${limit}`, t(`shareMarket.period.${seat.tokenPeriod}`)].join(" · ");
}

function seatStatusLabel(seat: ShareMarketSeat, t: TFn) {
  const statusKey = subscriptionStatusKey(seat.subscription?.status || "");
  return statusKey ? t(statusKey) : isSeatIdle(seat) ? t("shareMarket.available") : seat.status;
}

/** Shared by My listings and the Clients-page management entry. Business
 * actions and their confirmations must stay identical in both places. */
export function ShareMarketOwnerSeatManager({
  listings,
  selected,
  onClose,
  onChanged,
  onInteractionChange,
  children,
  selector,
  refreshing = false,
}: {
  listings: ShareMarketListing[];
  selected: ShareMarketListing | null;
  onClose: () => void;
  onChanged: () => Promise<void> | void;
  onInteractionChange?: (active: boolean) => void;
  children?: (controls: {
    renderListingActions: (listing: ShareMarketListing) => React.ReactNode;
    openReopenListing: (listingId: string) => void;
    error: string;
  }) => React.ReactNode;
  selector?: React.ReactNode;
  refreshing?: boolean;
}) {
  const { locale, t } = useLocaleText();
  const chat = useClientChat();
  const [reopenListing, setReopenListing] = React.useState<ShareMarketListing | null>(null);
  const [seatDialog, setSeatDialog] = React.useState<{ listing: ShareMarketListing; seat?: ShareMarketSeat; template?: ShareMarketSeat } | null>(null);

  const [confirm, setConfirm] = React.useState<ConfirmAction | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [historyExpanded, setHistoryExpanded] = React.useState(false);
  const actor = useQuotaActor();
  const [limitSnapshot, setLimitSnapshot] = React.useState<{ shareId: string; rows: ShareUserLimitStatusRow[] } | null>(null);
  const [valueSnapshot, setValueSnapshot] = React.useState<{ shareId: string; rows: ValueQuotaStatus[] } | null>(null);
  const interactionActive = !!reopenListing || !!seatDialog || !!confirm || busy;
  const usageKey = JSON.stringify([actor, selected?.shareId, selected?.updatedAt]);
  const limitRows = limitSnapshot && limitSnapshot.shareId === selected?.shareId && actor === valueReadinessActor() ? limitSnapshot.rows : [];
  const valueRows = valueSnapshot && valueSnapshot.shareId === selected?.shareId && actor === valueReadinessActor() ? valueSnapshot.rows : [];

  React.useEffect(() => {
    onInteractionChange?.(interactionActive);
    return () => onInteractionChange?.(false);
  }, [interactionActive, onInteractionChange]);

  React.useEffect(() => { setHistoryExpanded(false); setError(""); }, [selected?.id]);

  React.useEffect(() => {
    const shareId = selected?.shareId;
    if (!shareId) {
      setLimitSnapshot(null);
      return;
    }
    let cancelled = false;
    void getShareUserLimitStatus(shareId)
      .then((page) => {
        if (!cancelled && actor === valueReadinessActor()) setLimitSnapshot({ shareId, rows: page.rows || [] });
      })
      .catch(() => {
        if (!cancelled && actor === valueReadinessActor()) setLimitSnapshot(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selected, usageKey, actor]);

  const selectedSellsUsd = !!selected?.seats.some((seat) => seat.valueQuota && seat.subscription);
  React.useEffect(() => {
    const shareId = selected?.shareId;
    if (!shareId || !selectedSellsUsd) {
      setValueSnapshot(null);
      return;
    }
    const controller = new AbortController();
    void getValueQuotaStatus(shareId, controller.signal)
      .then((page) => {
        if (!controller.signal.aborted && actor === valueReadinessActor()) setValueSnapshot({ shareId, rows: page.items });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [selected, selectedSellsUsd, usageKey, actor]);

  const run = async (action: () => Promise<unknown>) => {
    if (busy || refreshing || actor !== valueReadinessActor()) return;
    setBusy(true);
    setError("");
    try {
      await action();
      setConfirm(null);
      await onChanged();
    } catch (reason) {
      setError(shareMarketMutationError(reason, t));
    } finally {
      setBusy(false);
    }
  };

  const openReopenListing = (listingId: string) => {
    const listing = listings.find((item) => item.id === listingId);
    if (listing) setReopenListing(listing);
  };

const renderSeatStatusDetails = (seat: ShareMarketSeat, tone: "rose" | "amber" | "plain" = "rose") => {
    const subscription = seat.subscription;
    const grantFailed = subscription?.status === "grant_failed";
    const grantContractViolation = subscription?.failureCode === "share_market_grant_contract_violation";
    const hasStatusDetail = !!subscription && (
      grantFailed
      || !!subscription.controlProgress
      || !!subscription.releaseReason
      || !!subscription.failureCode
      || subscription.grantAttempts != null
      || subscription.integrityState !== "compatible"
    );
    if (!subscription || !hasStatusDetail) return null;

    return (
      <div className={cn(
        "grid gap-0.5 px-3 py-2 text-xs leading-5",
        tone === "amber"
          ? "border-l-2 border-amber-400 bg-amber-50 text-amber-950"
          : tone === "rose"
            ? "border-l-2 border-rose-400 bg-rose-50 text-rose-900"
            : "text-slate-600",
      )}>
        {grantFailed || grantContractViolation ? <p className="font-medium">{t(grantFailureMessageKey(subscription.failureCode))}</p> : null}
        <ShareControlProgressDetails progress={subscription.controlProgress} />
        {subscription.failureCode ? <p className="break-all font-mono text-[10px] opacity-70">{t("shareMarket.authorizationFailure.code", { code: subscription.failureCode })}</p> : null}
        {!subscription.controlProgress && subscription.grantAttempts != null ? <p>{t("shareMarket.authorizationFailure.attempts", { count: subscription.grantAttempts })}</p> : null}
        {subscription.releaseReason ? <p className="break-words opacity-80">{t(grantFailed ? "shareMarket.authorizationFailure.reason" : "shareMarket.subscription.statusDetail", { reason: subscription.releaseReason })}</p> : null}
        {subscription.integrityState !== "compatible" ? <p>{t(integrityStatusKey(subscription.integrityState))}{subscription.integrityReason ? ` · ${integrityReasonText(subscription.integrityReason, t)}` : ""}</p> : null}

      </div>
    );
  };
const renderActionButton = (action: {
    key: string;
    label: string;
    icon?: React.ReactNode;
    iconOnly?: boolean;
    onClick: () => void;
  }) => (
    <span key={action.key} className="min-w-0 max-w-full" title={action.label}>
      <Button
        isIconOnly={action.iconOnly}
        size="sm"
        variant="ghost"
        className={cn("min-w-0 max-w-full", action.iconOnly ? "h-7 w-7 px-0" : "h-auto min-h-7 whitespace-normal break-words px-2 py-1 text-xs leading-4")}
        aria-label={action.label}
        isDisabled={busy || actor !== valueReadinessActor()}
        onClick={action.onClick}
      >
        {action.icon}
        {action.iconOnly ? null : action.label}
      </Button>
    </span>
  );
const renderActionGroup = (
    compact: Array<{ key: string; label: string; icon?: React.ReactNode; iconOnly?: boolean; onClick: () => void }>,
    destructive: Array<{ key: string; label: string; icon?: React.ReactNode; iconOnly?: boolean; onClick: () => void }>,
  ) => {
    if (!compact.length && !destructive.length) return null;
    return (
      <div data-no-card-open data-no-row-toggle className="flex w-full min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
        {compact.length ? (
          <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1">
            {compact.map(renderActionButton)}
          </div>
        ) : null}
        {destructive.length ? (
          <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1">
            {destructive.map(renderActionButton)}
          </div>
        ) : null}
      </div>
    );
  };
const renderSeatActions = (listing: ShareMarketListing, seat: ShareMarketSeat) => {
    const subscription = seat.subscription;
    const grantFailed = subscription?.status === "grant_failed";
    const compact: Array<{
      key: string;
      label: string;
      icon?: React.ReactNode;
      iconOnly?: boolean;
      onClick: () => void;
    }> = [];
    const destructive: typeof compact = [];

    if (!subscription && seat.status === "available" && !seat.readOnly) {
      compact.push(
        {
          key: "edit",
          label: t("shareMarket.manage"),
          icon: <Pencil className="h-3.5 w-3.5" />,
          iconOnly: true,
          onClick: () => setSeatDialog({ listing, seat }),
        },
        {
          key: "copy",
          label: t("shareMarket.copySeat"),
          icon: <Copy className="h-3.5 w-3.5" />,
          iconOnly: true,
          onClick: () => setSeatDialog({ listing, template: seat }),
        },
      );
    }
    if (seat.canDelete) {
      destructive.push({
        key: "delete",
        label: t("shareMarket.deleteSeat"),
        onClick: () => setConfirm({
          title: t(grantFailed ? "shareMarket.confirm.deleteFailedTitle" : "shareMarket.confirm.deleteTitle"),
          description: grantFailed
            ? t("shareMarket.confirm.deleteFailedDescription")
            : t("shareMarket.confirm.deleteDescription", { position: seat.position }),
          label: t("shareMarket.deleteSeat"),
          tone: "danger",
          run: () => deleteShareMarketSeat(seat.id),
        }),
      });
    }
    if (subscription?.canRetryGrant) {
      compact.push({
        key: "retry-grant",
        label: t("shareMarket.authorizationFailure.retry"),
        icon: <RefreshCw className="h-3.5 w-3.5" />,
        onClick: () => setConfirm({
          title: t("shareMarket.authorizationFailure.retryTitle"),
          description: t("shareMarket.authorizationFailure.retryDescription", {
            email: subscription.renterEmail || "-",
          }),
          label: t("shareMarket.authorizationFailure.retry"),
          tone: "warning",
          run: () => retryShareMarketSubscriptionGrant(subscription.id),
        }),
      });
    }

    if (subscription?.canForceRevoke) {

      destructive.push(
        {
          key: "revoke",
          label: t("shareMarket.forceRevoke"),
          onClick: () => setConfirm({
            title: t("shareMarket.confirm.revokeTitle"),
            description: t("shareMarket.confirm.revokeDescription", { email: subscription.renterEmail || "-" }),
            label: t("shareMarket.forceRevoke"),
            tone: "warning",
            run: () => forceRevokeShareMarketSubscription(subscription.id, { denyFutureAccess: false }),
            }),
        },
        {
          key: "deny",
          label: t("shareMarket.denyAndRevoke"),
          onClick: () => setConfirm({
            title: t("shareMarket.confirm.denyTitle"),
            description: t("shareMarket.confirm.denyDescription", { email: subscription.renterEmail || "-" }),
            label: t("shareMarket.denyAndRevoke"),
            tone: "danger",
            run: () => forceRevokeShareMarketSubscription(subscription.id, { denyFutureAccess: true }),
            }),
        },
      );
    }

    return renderActionGroup(compact, destructive);
  };

  const renderListingActions = (listing: ShareMarketListing) => {
    const compact: Array<{
      key: string;
      label: string;
      icon?: React.ReactNode;
      iconOnly?: boolean;
      onClick: () => void;
    }> = [{
      key: "chat",
      label: t("shareMarket.groupChat"),
      icon: <MessageCircle className="h-3.5 w-3.5" />,
      iconOnly: true,
      onClick: () => void chat.openClientChat(listing.installationId),
    }];
    const destructive: typeof compact = [];

    if (listing.status === "active") {
      compact.push({
        key: "add",
        label: t("shareMarket.addSeat"),
        icon: <Plus className="h-3.5 w-3.5" />,
        iconOnly: true,
        onClick: () => setSeatDialog({ listing }),
      });
      destructive.push({
        key: "close",
        label: t("shareMarket.closeListing"),
        onClick: () => setConfirm({
          title: t("shareMarket.confirm.closeTitle"),
          description: t("shareMarket.confirm.closeDescription", { share: listing.shareName }),
          label: t("shareMarket.closeListing"),
          tone: "warning",
          run: () => closeShareMarketListing(listing.id),
        }),
      });
    } else {
      destructive.push({
        key: "reopen",
        label: t("shareMarket.reopen.action"),
        icon: <RotateCcw className="h-3.5 w-3.5" />,
        onClick: () => setReopenListing(listing),
      });
      if (listing.canDelete) {
        compact.push({
          key: "delete",
          label: t("shareMarket.deleteListing"),
          icon: <Trash2 className="h-3.5 w-3.5" />,
          iconOnly: true,
          onClick: () => setConfirm({
            title: t("shareMarket.confirm.deleteListingTitle"),
            description: t("shareMarket.confirm.deleteListingDescription", { share: listing.shareName }),
            label: t("shareMarket.deleteListing"),
            tone: "danger",
            run: () => deleteShareMarketListing(listing.id),
          }),
        });
      }
    }

    const reopenDisabled = listing.status !== "active" && !listing.canReopen;
    return (
      <div data-no-card-open className="flex shrink-0 flex-wrap items-center justify-end gap-2">
        {compact.length ? (
          <div className="flex flex-wrap items-center justify-end gap-1">
            {compact.map(renderActionButton)}
          </div>
        ) : null}
        {destructive.length ? (
          <div className="flex flex-wrap items-center justify-end gap-1">
            {destructive.map((action) => (
              <span key={action.key} title={action.label}>
                <Button
                  isIconOnly={action.iconOnly}
                  size="sm"
                  variant="ghost"
                  className={cn("h-7 min-w-0", action.iconOnly ? "w-7 px-0" : "px-2 text-xs")}
                  aria-label={action.label}
                  isDisabled={busy || (action.key === "reopen" && reopenDisabled)}
                  onClick={action.onClick}
                >
                  {action.icon}
                  {action.iconOnly ? null : action.label}
                </Button>
              </span>
            ))}
          </div>
        ) : null}
      </div>
    );
  };

  const { current: selectedSeats, history: historicalSeats } = selected
    ? ownedSeatSections(selected)
    : { current: [], history: [] };
  const renderSeatTable = (seats: ShareMarketSeat[]) => !selected ? null : (
    <div className="overflow-x-auto rounded-md border border-slate-200">
      <table className="w-full min-w-[36rem] table-fixed border-collapse text-left text-xs">
        <thead className="bg-slate-50 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">
          <tr>
            <th className="w-16 px-3 py-2">{t("shareMarket.col.seat")}</th>
            <th className="w-28 px-2 py-2">{t("shareMarket.col.status")}</th>
            <th className="w-28 px-2 py-2">{t("shareMarket.col.amount")}</th>
            <th className="px-2 py-2">{t("shareMarket.col.limits")}</th>
            <th className="w-40 px-2 py-2 text-right">{t("shareMarket.col.actions")}</th>
          </tr>
        </thead>
        <tbody>
          {seats.map((seat) => {
            const attention = needsOwnedSeatAttention(seat);

            return (
              <tr
                key={seat.id}
                className={cn(
                  "border-t border-slate-100 align-top text-slate-700",
                  attention && "bg-rose-50/60",
                )}
              >
                <td className="px-3 py-2 font-semibold tabular-nums">#{seat.position}</td>
                <td className="px-2 py-2 text-slate-500">
                  <div className="grid gap-1">
                    <span>{seatStatusLabel(seat, t)}</span>
                    {seat.subscription?.renterEmail ? (
                      <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
                        <span className="break-all text-[11px]">{seat.subscription.renterEmail}</span>
                        <ViolationBadge count={seat.subscription.violations30d} />
                      </span>
                    ) : null}
                    {attention ? renderSeatStatusDetails(seat, "rose") : null}
                  </div>
                </td>
                <td className="px-2 py-2 tabular-nums">{formatSeatPrice(seat, locale, t("shareMarket.free"), t("market.day"))}</td>
                <td className="px-2 py-2 text-slate-500">
                  <div className="grid min-w-0 gap-0.5 break-words">
                    <span>{seatQuotaLabel(seat, locale, t)}</span>
                    {seat.subscription && !isSeatIdle(seat) && !isCompletedSeat(seat) ? (
                      seat.valueQuota ? (
                        <span className="font-mono text-[11px] text-slate-600">
                          {t("shareMarket.quota.usdShort")}: {rentedSeatValueUsage(seat, valueRows, t)}
                        </span>
                      ) : (
                        <span className="font-mono text-[11px] text-slate-600">
                          {t("dashboard.userLimit.token")}: {rentedSeatTokenUsage(seat, limitRows, locale, t) || `${compactTokens(0, locale)} / ${seat.tokenLimit == null ? t("common.unlimited") : compactTokens(seat.tokenLimit, locale)}`}
                        </span>
                      )
                    ) : null}
                    {seat.subscription && !isSeatIdle(seat) && !seat.isFree ? (
                      <SellerRealizedValue subscriptionId={seat.subscription.id} refreshKey={seat.subscription.updatedAt} />
                    ) : null}
                  </div>
                </td>
                <td className="px-2 py-2">
                  <div className="flex min-w-0 justify-end">{renderSeatActions(selected, seat)}</div>
                  <ShareTerminationRowAction shareId={selected.shareId} seatId={seat.id} onChanged={onChanged} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  return (
    <>
      {children?.({ renderListingActions, openReopenListing, error })}

      <Modal.Backdrop isOpen={!!selected && !seatDialog && !reopenListing && !confirm} onOpenChange={(open) => !open && !busy && onClose()}>
        <Modal.Container placement="center">
          <Modal.Dialog className="light max-h-[calc(100dvh-1rem)] w-[min(760px,calc(100vw-2rem))] max-w-none overflow-hidden !bg-white !text-slate-900">
            <Modal.Header>
              <Modal.Heading>{t("clientShares.manage")}</Modal.Heading>
              <p className="mt-1 break-all text-xs text-slate-500">{selected?.subdomain || selected?.shareName}</p>
            </Modal.Header>
            <Modal.Body className="grid min-h-0 max-h-[75vh] content-start gap-3 overflow-y-auto">
              {selector}
              {refreshing && !selected ? <p role="status" className="text-xs text-slate-500">{t("common.loading")}</p> : null}
              {error ? <p role="alert" className="text-sm text-rose-700">{error}</p> : null}
              {selected ? (
                <>
                  {selected.status === "closed" && !selected.canReopen ? (
                    <p className="border-l-2 border-amber-400 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800">
                      {t(reopenBlockedReasonKey(selected.reopenBlockedReason))}
                    </p>
                  ) : null}
                  {selectedSeats.length ? (
                    renderSeatTable(selectedSeats)
                  ) : (
                    <p className="text-sm text-slate-500">{t("shareMarket.catalog.noRiders")}</p>
                  )}
                  {historicalSeats.length ? <details key={selected.id} open={historyExpanded} onToggle={event => setHistoryExpanded(event.currentTarget.open)} className="grid gap-2 text-xs text-slate-500">
                    <summary className="cursor-pointer py-2 font-medium">{t("clientShares.seatHistory", { count: historicalSeats.length })}</summary>
                    {historyExpanded ? renderSeatTable(historicalSeats) : null}
                  </details> : null}
                </>
              ) : null}
            </Modal.Body>
            {selected ? (
              <Modal.Footer className="flex-wrap">
                {renderListingActions(selected)}
                <Button variant="outline" isDisabled={busy} onClick={() => void onChanged()}>{t("common.reload")}</Button>
                <Button variant="ghost" isDisabled={busy} onClick={onClose}>{t("common.close")}</Button>
              </Modal.Footer>
            ) : null}
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>

      <ReopenListingDialog listing={reopenListing} onOpenChange={(open) => !open && setReopenListing(null)} onSaved={() => void onChanged()} />
      <SeatDialog key={seatDialog ? `${seatDialog.listing.id}:${seatDialog.seat?.id || `copy:${seatDialog.template?.id || "new"}`}` : "closed"} listing={seatDialog?.listing || null} seat={seatDialog?.seat} template={seatDialog?.template} onOpenChange={(open) => !open && setSeatDialog(null)} onSaved={() => void onChanged()} />

      <ConfirmAlertDialog
        open={!!confirm}
        title={confirm?.title || ""}
        description={confirm?.description || ""}
        confirmLabel={confirm?.label || ""}
        cancelLabel={t("common.cancel")}
        tone={confirm?.tone || "warning"}
        busy={busy}
        confirmDisabled={refreshing}
        extra={error ? <p role="alert" className="text-sm text-rose-700">{error}</p> : null}
        onConfirm={() => confirm && void run(confirm.run)}
        onOpenChange={(open) => !open && !busy && setConfirm(null)}
      />
    </>
  );
}

export function ShareMarketOwnerWorkspace({
  listings, loading, focusedShareId, onChanged, onInteractionChange, showHeading = true,
}: {
  listings: ShareMarketListing[];
  loading: boolean;
  focusedShareId?: string;
  onChanged: () => Promise<void> | void;
  onInteractionChange?: (active: boolean) => void;
  showHeading?: boolean;
}) {
  const { t } = useLocaleText();
  const actor = useQuotaActor();
  const [addOpen, setAddOpen] = React.useState(false);
  const [family, setFamily] = React.useState<ShareProviderCategory | "all">("all");
  const [query, setQuery] = React.useState("");
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [managementActive, setManagementActive] = React.useState(false);
  const focusedRef = React.useRef("");
  const filteredListings = React.useMemo(() => filterMarketListings(listings, family, query), [family, listings, query]);
  const { attention, attentionIds: attentionShareIds, active, closed } = React.useMemo(() => ownedListingSections(filteredListings), [filteredListings]);
  const hasListings = listings.length > 0;
  const selected = listings.find(listing => listing.id === selectedId) || null;
  React.useEffect(() => {
    onInteractionChange?.(addOpen || managementActive);
    return () => onInteractionChange?.(false);
  }, [addOpen, managementActive, onInteractionChange]);
  React.useEffect(() => {
    if (selectedId && !listings.some(listing => listing.id === selectedId)) setSelectedId(null);
  }, [listings, selectedId]);
  React.useEffect(() => {
    if (!focusedShareId || loading || focusedRef.current === focusedShareId) return;
    const listing = listings.find(item => item.shareId === focusedShareId);
    const target = listing && document.getElementById(listingCardId("listing", listing.shareId));
    if (!listing || !target) return;
    focusedRef.current = focusedShareId;
    target.scrollIntoView({ block: "start" });
  }, [focusedShareId, listings, loading]);
  return <ShareMarketOwnerSeatManager key={actor} listings={listings} selected={selected} onClose={() => setSelectedId(null)} onChanged={onChanged} onInteractionChange={setManagementActive}>
    {({ renderListingActions, openReopenListing, error }) => {
      const listingOccupancyLabel = (listing: ShareMarketListing) => {
        if (listing.status === "closed") return t("shareMarket.closed");
        if (listing.shareOnline && listing.serviceState === "unavailable") return t("shareMarket.blockReason.service_unavailable");
        const counts = listingOccupancyCounts(listing);
        return t("shareMarket.catalog.occupancy", { idle: counts.idle, total: counts.total || listing.seats.length });
      };

      const renderListingCard = (listing: ShareMarketListing, muted = false) => {
        const counts = listingOccupancyCounts(listing);
        const reopenable = reopenableListingSeats(listing).length;
        const remaining = listingClosedRentalSeats(listing).length;
        const attention = attentionShareIds.has(listing.id);
        return (
          <MarketShareCard
            key={listing.id}
            listing={listing}
            focused={focusedShareId === listing.shareId}
            muted={muted || listing.status !== "active"}
            attention={attention}
            cardId={listingCardId("listing", listing.shareId)}
            occupancy={listingOccupancyLabel(listing)}
            onOpen={() => setSelectedId(listing.id)}
            footer={(
              <div className="grid content-start">
                <CatalogSeatPreviewList
                  listing={listing}
                  seats={listing.seats}
                  onOpen={() => setSelectedId(listing.id)}
                />
                {listing.status !== "active" && (reopenable || remaining || counts.attention) ? (
                  <p className="flex min-w-0 flex-wrap gap-x-2 gap-y-0.5 px-1.5 pt-1 text-[10px] text-slate-500">
                    {reopenable ? <span>{t("shareMarket.listings.reopenableSeats", { count: reopenable })}</span> : null}
                    {remaining ? <span>{t("shareMarket.listings.activeRentals", { count: remaining })}</span> : null}
                    {counts.attention ? <span className="font-medium text-rose-700">{t("account.share.seatsAttention")} · {counts.attention}</span> : null}
                  </p>
                ) : null}
                {renderListingActions(listing)}
              </div>
            )}
          />
        );
      };

      const addShareButton = (variant: "primary" | "outline") => (
        <Button size="sm" variant={variant} className="h-9 shrink-0" onClick={() => setAddOpen(true)}>
          <Plus className="h-4 w-4" />
          {t("shareMarket.addShare")}
        </Button>
      );
      return (
        <div className="grid min-w-0 gap-5">
          {showHeading ? (
            <div className="flex min-w-0 items-center gap-1">
              <h2 className="text-sm font-semibold text-slate-900">{t("shareMarket.workspace.selling")}</h2>
              <InfoHint>{t("shareMarket.workspace.sellingHint")}</InfoHint>
            </div>
          ) : null}
          {error ? <p className="border-l-2 border-rose-400 bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p> : null}

          {loading && !listings.length ? (
            <div className="flex min-h-48 items-center justify-center gap-2 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t("shareMarket.loading")}
            </div>
          ) : (
            <>
              <MarketListingFilters
                listings={listings}
                family={family}
                query={query}
                onFamilyChange={setFamily}
                onQueryChange={setQuery}
                leading={(
                  <h3 id="share-listings-active" className="shrink-0 whitespace-nowrap text-xs font-semibold uppercase tracking-wide text-slate-500">
                    {t("shareMarket.listings.active")}
                    {active.length ? <span className="ml-1.5 tabular-nums text-slate-400">{active.length}</span> : null}
                  </h3>
                )}
                trailing={addShareButton(hasListings ? "outline" : "primary")}
              />
              {attention.length ? (
                // Owner to-dos used to sit inside "Closed", which owners read as an archive.
                // Their own lane, above the healthy listings, is the whole point of a triage view.
                <section className="grid gap-2" aria-labelledby="share-listings-attention">
                  <h3 id="share-listings-attention" className="text-xs font-semibold uppercase tracking-wide text-amber-700">
                    {t("shareMarket.rentals.attention")}
                    <span className="ml-1.5 tabular-nums text-amber-600">{attention.length}</span>
                  </h3>
                  <div className={MARKET_SHARE_CARD_GRID_CLASS}>
                    {attention.map((listing) => renderListingCard(listing, listing.status !== "active"))}
                  </div>
                </section>
              ) : null}

              <section className="grid gap-2" aria-labelledby="share-listings-active">
                {active.length ? (
                  <div className={MARKET_SHARE_CARD_GRID_CLASS}>
                    {active.map((listing) => renderListingCard(listing))}
                  </div>
                ) : (
                  <div className="grid justify-items-center gap-2 rounded-md border border-dashed border-slate-200 px-4 py-10 text-center text-sm text-slate-500">
                    <span>{t("shareMarket.workspace.noListings")}</span>
                    {!hasListings ? (
                      <p className="text-xs text-slate-400">{t("shareMarket.workspace.sellingHint")}</p>
                    ) : null}
                  </div>
                )}
              </section>

              {closed.length ? (
                <section className="grid gap-2 border-t border-slate-200 pt-5" aria-labelledby="share-listings-closed">
                  <h3 id="share-listings-closed" className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    {t("shareMarket.listings.closed")}
                    <span className="ml-1.5 tabular-nums text-slate-400">{closed.length}</span>
                  </h3>
                  <div className={MARKET_SHARE_CARD_GRID_CLASS}>
                    {closed.map((listing) => renderListingCard(listing, true))}
                  </div>
                </section>
              ) : null}

              <ShareSellerRentalHistory
                revision={listings.map((listing) => listing.seats.map((seat) => seat.subscription?.id ?? "").join(",")).join("|")}
              />
            </>
          )}

          <ShareMarketAddListingDialog open={addOpen} onOpenChange={setAddOpen} onSaved={() => void onChanged()} onReopenListing={openReopenListing} />
        </div>
      );
    }}
  </ShareMarketOwnerSeatManager>;
}
