"use client";

import * as React from "react";
import { Alert, Button } from "@heroui/react";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { financeDeskHref } from "@/lib/finance-navigation";
import { MarketFinanceEnableDialog } from "./market-finance-enable-dialog";
import { codeLabel, ownerErrorText } from "./market-finance-shared";
import { getMarketFinanceReadiness, setMarketFinanceMode, setMarketFinancePause, type MarketFinanceReadiness } from "@/lib/market-wallet-api";

export function useFinanceReadiness(section: string | undefined) {
  const [readiness, setReadiness] = React.useState<MarketFinanceReadiness | null>(null);
  const [error, setError] = React.useState("");
  const sequence = React.useRef(0);
  const refresh = React.useCallback(async () => {
    const request = ++sequence.current;
    try {
      const next = await getMarketFinanceReadiness();
      if (sequence.current === request) { setReadiness(next); setError(""); }
    } catch (cause) {
      if (sequence.current === request) { setReadiness(null); setError(cause instanceof Error ? cause.message : String(cause)); }
    }
  }, []);
  React.useEffect(() => {
    if (section) void refresh();
    return () => { sequence.current++; };
  }, [refresh, section]);
  return { readiness, error, refresh };
}

export function OfficialTopupSettings({ source, canEdit, marketOrders = false, onSection }: {
  source: ReturnType<typeof useFinanceReadiness>;
  canEdit: boolean;
  marketOrders?: boolean;
  onSection: (id: string) => void;
}) {
  const { t } = useLocaleText();
  const { readiness, refresh, error: readError } = source;
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [confirm, setConfirm] = React.useState(false);
  const lock = React.useRef(false);

  async function perform(action: () => Promise<unknown>) {
    if (lock.current || !canEdit) return;
    lock.current = true;
    setBusy(true); setError("");
    try { await action(); setConfirm(false); }
    catch (cause) { setError(ownerErrorText(t, cause)); }
    finally { await refresh(); lock.current = false; setBusy(false); }
  }

  if (!readiness) return <div role="status" className="text-sm">{readError ? <>{readError} <Button size="sm" variant="ghost" onPress={() => void refresh()}>{t("common.retry")}</Button></> : t("common.loading")}</div>;
  const paused = marketOrders ? readiness.newOrdersPaused : readiness.newTopupsPaused;
  const pauseButton = canEdit && <Button size="sm" variant="outline" isDisabled={busy} onPress={() => void perform(() =>
    setMarketFinancePause(marketOrders ? { newOrdersPaused: !paused } : { newTopupsPaused: !paused }, readiness.version))}>
    {t(paused ? "settings.marketFinance.resume" : "settings.marketFinance.pause")}
  </Button>;
  if (marketOrders) return <section className="grid gap-2 rounded-lg border border-border p-4">
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">{t("settings.wallet.marketRentals")}</h3>
      <div className="flex items-center gap-2 text-sm">{t(paused ? "settings.marketFinance.statusPaused" : "settings.marketFinance.statusOpen")}{pauseButton}</div></div>
    <p className="text-sm text-muted-foreground">{t("settings.marketFinance.pauseNote")}</p>
    {error && <Alert status="danger">{error}</Alert>}
  </section>;

  const availability = readiness.topupAvailability ?? "unknown";
  const channelBlockers = readiness.paymentChannelBlockers.filter(item => item.code !== "credited_topup_missing_evidence");
  const missingEvidence = readiness.paymentChannelBlockers.find(item => item.code === "credited_topup_missing_evidence");
  return <section className="grid gap-4 rounded-lg border border-border p-4 sm:p-5">
    <header className="flex flex-wrap items-start justify-between gap-2">
      <div><h3 className="font-semibold">{t("settings.marketFinance.mode")}</h3>
        <p className="mt-1 text-lg font-medium" role="status">{t(`settings.wallet.availability.${availability}`)}</p></div>
      <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => void refresh()}>{t("settings.marketFinance.refresh")}</Button>
    </header>
    <div className="flex flex-wrap items-center gap-2">
      <span className="mr-auto text-sm">{t(`settings.marketFinance.mode.${readiness.mode}`)}</span>
      {canEdit && <>
        {readiness.mode !== "disabled" && <Button size="sm" variant="outline" isDisabled={busy} onPress={() => void perform(() => setMarketFinanceMode("disabled", readiness.version))}>{t("settings.marketFinance.disable")}</Button>}
        {readiness.mode !== "shadow" && <Button size="sm" variant="outline" isDisabled={busy} onPress={() => void perform(() => setMarketFinanceMode("shadow", readiness.version))}>{t("settings.marketFinance.shadow")}</Button>}
        {readiness.mode === "shadow" && <Button size="sm" isDisabled={busy || !readiness.canEnable} onPress={() => { setError(""); setConfirm(true); }}>{t("settings.marketFinance.enable")}</Button>}
      </>}
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-sm">
      <span>{t("settings.wallet.acceptancePause")} · {t(paused ? "settings.wallet.pauseApplied" : "settings.wallet.pauseClear")}</span>{pauseButton}
    </div>
    {availability === "circuit_open" && canEdit && <Button className="justify-self-start" size="sm" variant="outline" onPress={() => onSection("wallet_risk")}>{t("settings.section.wallet_risk")}</Button>}
    {(channelBlockers.length > 0 || availability === "no_channel" || (availability === "owner_only" && readiness.mode === "enabled")) && <div className="grid gap-1">
      {channelBlockers.length > 0 && <details className="text-sm">
        <summary className="cursor-pointer py-2">{t("settings.marketFinance.channelBlockers", { count: channelBlockers.length })}</summary>
        <ul className="grid gap-1 text-muted-foreground">{channelBlockers.map(blocker => <li key={blocker.code}>{codeLabel(t, "settings.marketFinance.blocker.", blocker.code)} ({blocker.count})</li>)}</ul>
      </details>}
      <Button size="sm" className="justify-self-start" variant="outline" onPress={() => onSection("payment_channels")}>{t("settings.section.payment_channels")}</Button>
    </div>}
    {readiness.mode === "shadow" && !readiness.verifiedLiveTopups && <p className="text-sm text-muted-foreground">{t("settings.marketFinance.liveTopupMissing")}</p>}
    {(readiness.criticalCases > 0 || readiness.staleTopupReviews > 0 || missingEvidence) && <div className="grid gap-1 text-sm">
      {missingEvidence && <p>{codeLabel(t, "settings.marketFinance.blocker.", missingEvidence.code)} ({missingEvidence.count})</p>}
      {readiness.criticalCases > 0 && <p>{t("settings.marketFinance.criticalCases", { count: readiness.criticalCases })}</p>}
      {readiness.staleTopupReviews > 0 && <p>{t("settings.marketFinance.staleTopupReviews", { count: readiness.staleTopupReviews })}</p>}
      <a className="justify-self-start underline" href={financeDeskHref("cases")}>{t("settings.wallet.desk.cases")}</a>
    </div>}
    {error && !confirm && <Alert status="danger">{error}</Alert>}
    {canEdit && <MarketFinanceEnableDialog open={confirm} readiness={readiness} busy={busy} error={error}
      onClose={() => setConfirm(false)} onConfirm={() => void perform(() => setMarketFinanceMode("enabled", readiness.version))} />}
  </section>;
}
