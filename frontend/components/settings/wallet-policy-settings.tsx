"use client";
import * as React from "react";
import { Button } from "@heroui/react";
import { InfoHint } from "@/components/common/info-hint";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { WALLET_INPUT } from "@/components/market/wallet-primitives";
import { ApiError } from "@/lib/api";
import { formatMinorUsd, parseNonNegativeUsdMinor } from "@/lib/market-wallet-money";
import {
  getWalletPolicy,
  saveWalletPolicy,
  type WalletPolicy,
} from "@/lib/wallet-policy-api";

export function WalletPolicySettings({ canManageFinance }: { canManageFinance: boolean }) {
  const { t } = useLocaleText();
  const [policy, setPolicy] = React.useState<WalletPolicy | null>(null);
  const [fee, setFee] = React.useState("");
  const [single, setSingle] = React.useState("");
  const [daily, setDaily] = React.useState("");
  const [transferDraft, setTransferDraft] = React.useState<Pick<WalletPolicy, "transfersEnabled" | "transfersPaused"> | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [saved, setSaved] = React.useState(false);
  const [stale, setStale] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  const load = (value: WalletPolicy) => {
    setPolicy(value);
    setFee((value.maintenanceFeeBps / 100).toString());
    setSingle((value.transferMaxMinor / 100).toString());
    setDaily((value.transferDailyMaxMinor / 100).toString());
    setTransferDraft(null);
  };
  React.useEffect(() => {
    let active = true;
    getWalletPolicy(true)
      .then((value) => {
        if (active) {
          load(value);
          setStale(false); setSaved(false); setError("");
        }
      })
      .catch((cause) => {
        if (active)
          setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      active = false;
    };
  }, [attempt]);
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !canManageFinance || !policy?.canEdit || stale) return;
    const rate = parseNonNegativeUsdMinor(fee),
      per = parseNonNegativeUsdMinor(single),
      day = parseNonNegativeUsdMinor(daily);
    if (
      rate == null ||
      rate > 10000 ||
      per == null ||
      day == null ||
      per < 1 ||
      per > 10000000 ||
      day < per ||
      day > 10000000
    ) {
      setError(t("walletPolicy.invalid"));
      return;
    }
    setBusy(true);
    setError("");
    setSaved(false);
    setStale(false);
    try {
      load({
        ...(await saveWalletPolicy({
          ...policy,
          ...transferDraft,
          maintenanceFeeBps: rate,
          transferMaxMinor: per,
          transferDailyMaxMinor: day,
        })),
        canEdit: true,
      });
      setSaved(true);
    } catch (cause) {
      const changed = cause instanceof ApiError && cause.status === 409;
      setStale(changed);
      setError(
        changed
          ? t("walletPolicy.changed")
          : cause instanceof Error
            ? cause.message
            : String(cause),
      );
    } finally {
      setBusy(false);
    }
  };
  const rateBps = parseNonNegativeUsdMinor(fee);
  const canEdit = canManageFinance && policy?.canEdit === true;
  const disabled = busy || !canEdit || stale;
  const transfer = transferDraft ?? policy;
  const transferState = (state: typeof transfer) => !state?.transfersEnabled ? "off" : state.transfersPaused ? "paused" : "on";
  function setTransfers(enabled: boolean, paused: boolean) {
    if (!policy) return;
    setTransferDraft(enabled === policy.transfersEnabled && paused === policy.transfersPaused ? null : { transfersEnabled: enabled, transfersPaused: paused });
    setSaved(false);
  }
  return (
    <section aria-label={t("walletPolicy.title")} className="grid min-w-0 gap-4 rounded-lg border border-border p-4 sm:p-5">
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {saved && <p role="status" className="text-sm">{t("walletPolicy.saved")}</p>}
      {policy && !canEdit && <p className="text-xs text-muted-foreground">{t("walletPolicy.readOnly")}</p>}
      {(!policy || stale) && <Button variant="ghost" className="justify-self-start" isDisabled={busy} onPress={() => setAttempt(n => n + 1)}>{t(policy || error ? "common.reload" : "common.loading")}</Button>}
      {policy && <form onSubmit={save} className="grid gap-4">
        <label className="grid max-w-xs gap-1 text-sm font-medium">{t("walletPolicy.rate")}
          <input required inputMode="decimal" className={WALLET_INPUT} disabled={disabled} value={fee} onChange={e => { setFee(e.target.value); setSaved(false); }} />
        </label>
        {rateBps !== null && rateBps <= 10000 && <p className="text-sm text-muted-foreground">{t("settings.wallet.feeExample", { paid: formatMinorUsd(10000 + rateBps) })}</p>}
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
          <div className="mr-auto flex min-w-0 items-center gap-1">
            <h3 className="font-semibold">{t("settings.wallet.transfers")} · {t(`settings.wallet.${transferState(policy)}`)}</h3>
            <InfoHint>{t("walletPolicy.transferScope")}</InfoHint>
          </div>
          {canEdit && transfer && (transfer.transfersEnabled ? <>
            <Button type="button" size="sm" variant="outline" isDisabled={disabled} onPress={() => setTransfers(true, !transfer.transfersPaused)}>{t(transfer.transfersPaused ? "settings.marketFinance.resume" : "settings.marketFinance.pause")}</Button>
            <Button type="button" size="sm" variant="ghost" isDisabled={disabled} onPress={() => setTransfers(false, transfer.transfersPaused)}>{t("settings.marketFinance.disable")}</Button>
          </> : <Button type="button" size="sm" variant="outline" isDisabled={disabled} onPress={() => setTransfers(true, transfer.transfersPaused)}>{t("walletPolicy.enabled")}</Button>)}
        </div>
        {transferDraft && <p role="status" className="text-sm">{t("settings.wallet.pendingTransfer", { state: t(`settings.wallet.${transferState(transferDraft)}`) })}</p>}
        {transfer && !transfer.transfersEnabled && transfer.transfersPaused && <p className="text-sm text-amber-800">{t("settings.wallet.pauseRetained")}</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="grid gap-1 text-sm">{t("walletPolicy.singleLimit")}<input required inputMode="decimal" className={WALLET_INPUT} disabled={disabled} value={single} onChange={e => { setSingle(e.target.value); setSaved(false); }} /></label>
          <label className="grid gap-1 text-sm">{t("walletPolicy.dailyLimit")}<input required inputMode="decimal" className={WALLET_INPUT} disabled={disabled} value={daily} onChange={e => { setDaily(e.target.value); setSaved(false); }} /></label>
        </div>
        {canEdit && <Button type="submit" className="justify-self-start" isDisabled={disabled}>{t("common.save")}</Button>}
      </form>}
    </section>
  );
}
