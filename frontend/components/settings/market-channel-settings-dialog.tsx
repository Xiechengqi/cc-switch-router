"use client";

/* Owner editor for a channel's payment settings: order mode, allowed rails,
 * per-order limits and the fee used for gateway cost estimates. */

import * as React from "react";
import { Alert, Button, Modal } from "@heroui/react";
import { Loader2 } from "lucide-react";
import { CompactSelect } from "@/components/common/compact-select";
import { ApiError } from "@/lib/api";
import { useLocaleText } from "@/components/i18n/locale-provider";
import {
  MARKET_PAYMENT_TOKEN_IDS,
  updateMarketPaymentChannelSettings,
  type MarketPaymentChannel,
  type MarketPaymentChannelSettings,
  type MarketTopupOrderMode,
} from "@/lib/market-wallet-api";
import { formatMinorUsd, parseNonNegativeUsdMinor, MIN_TOPUP_MINOR, MAX_TOPUP_MINOR } from "@/lib/market-wallet-money";
import { paymentTokenLabel } from "@/lib/market-payment-tokens";
import { OWNER_DIALOG_CLASS, OwnerField, ownerErrorText } from "@/components/settings/market-finance-shared";

function minorToInput(minor: number | null | undefined) {
  return minor == null ? "" : (minor / 100).toFixed(2);
}

/** One-line summary used on the channel card. */
export function channelSettingsSummary(channel: MarketPaymentChannel, t: ReturnType<typeof useLocaleText>["t"]) {
  const settings = channel.settings;
  if (!settings) return null;
  // Binance Pay has one fixed mode (its own cashier) and two coins.
  if (channel.gatewayKind === "binance_pay") return [t("marketWallet.topupMethod.binance_pay"), "USDT · USDC"].join(" · ");
  const methods = settings.allowedMethods.length
    ? t("settings.marketFinance.channel.methodsCount", { count: settings.allowedMethods.length })
    : t("settings.marketFinance.channel.methodsAll");
  return [t(`settings.marketFinance.channel.orderMode.${settings.orderMode}`), methods].join(" · ");
}

export function channelCreditRange(settings: MarketPaymentChannelSettings | undefined, t: ReturnType<typeof useLocaleText>["t"]) {
  const lower = Math.max(settings?.minTopupMinor ?? MIN_TOPUP_MINOR, MIN_TOPUP_MINOR);
  const upper = Math.min(settings?.maxTopupMinor ?? MAX_TOPUP_MINOR, MAX_TOPUP_MINOR);
  return {
    text: lower > upper ? t("settings.wallet.emptyRange") : [formatMinorUsd(lower), formatMinorUsd(upper)].join(" – "),
    standard: lower === MIN_TOPUP_MINOR && upper === MAX_TOPUP_MINOR,
  };
}

export function MarketChannelSettingsDialog({ channel, onClose, onSaved, onConflict }: {
  channel: MarketPaymentChannel | null;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
  onConflict: () => Promise<unknown>;
}) {
  const { t } = useLocaleText();
  const [orderMode, setOrderMode] = React.useState<MarketTopupOrderMode>("cashier");
  const [methods, setMethods] = React.useState<string[]>([]);
  const [restoreRange, setRestoreRange] = React.useState(false);
  const [feePercent, setFeePercent] = React.useState("0");
  const [fixedFee, setFixedFee] = React.useState("0.00");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");

  React.useEffect(() => {
    const settings = channel?.settings;
    if (!channel) return;
    setOrderMode(settings?.orderMode ?? "cashier");
    setMethods(settings?.allowedMethods ?? []);
    setRestoreRange(false);
    setFeePercent(String((settings?.feeRateBps ?? 0) / 100));
    setFixedFee(minorToInput(settings?.fixedFeeMinor ?? 0));
    setError("");
  }, [channel]);

  const settings = channel?.settings;
  const range = channelCreditRange(settings, t);
  const standard = channelCreditRange(undefined, t);
  const bps = parseNonNegativeUsdMinor(feePercent);
  const fixedMinor = parseNonNegativeUsdMinor(fixedFee);
  const feeInvalid = bps == null || bps > 10_000 || fixedMinor == null || fixedMinor > 1_000_000;
  const methodsInvalid = orderMode === "direct" && methods.length === 0;
  const valid = !!channel?.settings && !feeInvalid && !methodsInvalid;

  const toggle = (tokenId: string, checked: boolean) =>
    setMethods((current) => checked ? [...current, tokenId] : current.filter((item) => item !== tokenId));

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!channel?.settings || !valid || busy || bps == null || fixedMinor == null) return;
    setBusy(true);
    setError("");
    try {
      await updateMarketPaymentChannelSettings(channel.id, {
        orderMode,
        allowedMethods: MARKET_PAYMENT_TOKEN_IDS.filter((id) => methods.includes(id)),
        minTopupMinor: restoreRange ? null : channel.settings.minTopupMinor,
        maxTopupMinor: restoreRange ? null : channel.settings.maxTopupMinor,
        feeRateBps: bps,
        fixedFeeMinor: fixedMinor,
        expectedVersion: channel.settings.version,
      });
      await onSaved();
      onClose();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409 && cause.message.includes("payment channel settings changed")) await onConflict();
      else setError(ownerErrorText(t, cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal.Backdrop isOpen={!!channel} onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <Modal.Container placement="center">
        <Modal.Dialog className={OWNER_DIALOG_CLASS}>
          <Modal.CloseTrigger />
          <Modal.Header><Modal.Heading>{t("settings.marketFinance.channel.settingsTitle")}</Modal.Heading></Modal.Header>
          <form onSubmit={(event) => void submit(event)}>
            <Modal.Body className="grid max-h-[65vh] gap-4 overflow-y-auto text-sm">
              {channel ? <p className="font-medium">{channel.displayName}</p> : null}
              {channel?.gatewayKind !== "binance_pay" ? <>
              <div className="grid gap-1">
                <span className="font-medium">{t("settings.marketFinance.channel.orderMode")}</span>
                <CompactSelect autoFocus ariaLabel={t("settings.marketFinance.channel.orderMode")} className="w-full" triggerClassName="h-11" value={orderMode} onChange={value => setOrderMode(value as MarketTopupOrderMode)}
                  options={[{ value: "direct", label: t("settings.marketFinance.channel.orderMode.direct") }, { value: "cashier", label: t("settings.marketFinance.channel.orderMode.cashier") }]} />
              </div>
              <fieldset className="grid gap-2" aria-describedby={methodsInvalid ? "channel-methods-error" : undefined}>
                <legend className="mb-1 font-medium">{t("settings.marketFinance.channel.methods")}</legend>
                <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                  {MARKET_PAYMENT_TOKEN_IDS.map((tokenId) => (
                    <label key={tokenId} className="flex min-h-11 items-center gap-2 rounded-lg border border-border px-3 has-[:checked]:border-accent/40 has-[:checked]:bg-accent/5">
                      <input type="checkbox" checked={methods.includes(tokenId)} onChange={(event) => toggle(tokenId, event.target.checked)} />
                      <span>{paymentTokenLabel(tokenId).label}</span>
                    </label>
                  ))}
                </div>
                {methodsInvalid ? <p id="channel-methods-error" className="text-xs text-destructive">{t("settings.marketFinance.channel.methodsRequired")}</p> : null}
              </fieldset>
              </> : null}
              <div className="grid gap-2">
                <p>{t("settings.wallet.creditRange", { range: restoreRange ? standard.text : range.text })}</p>
                {!range.standard && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={restoreRange} onChange={event => setRestoreRange(event.target.checked)} />{t("settings.wallet.restoreRange", { range: standard.text })}</label>}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <OwnerField label={t("settings.wallet.gatewayPercent")} inputMode="decimal" value={feePercent} onChange={event => setFeePercent(event.target.value)} invalid={bps == null || bps > 10_000} />
                <OwnerField label={t("settings.marketFinance.channel.fixedFee")} inputMode="decimal" value={fixedFee} onChange={event => setFixedFee(event.target.value)} invalid={fixedMinor == null || fixedMinor > 1_000_000} />
              </div>
              <p className={feeInvalid ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                {t(feeInvalid ? "settings.wallet.invalidGatewayFee" : "settings.marketFinance.channel.feeHelp")}
              </p>
              {error ? <Alert status="danger" role="alert">{error}</Alert> : null}
            </Modal.Body>
            <Modal.Footer>
              <Button type="button" variant="outline" isDisabled={busy} onPress={onClose}>{t("common.cancel")}</Button>
              <Button type="submit" isDisabled={busy || !valid}>
                {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                {t("common.save")}
              </Button>
            </Modal.Footer>
          </form>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
