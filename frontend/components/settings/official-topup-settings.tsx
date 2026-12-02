"use client";

import * as React from "react";
import { Alert, Button } from "@heroui/react";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { financeDeskHref } from "@/lib/finance-navigation";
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
  const lock = React.useRef(false);

  async function perform(action: () => Promise<unknown>) {
    if (lock.current || !canEdit) return;
    lock.current = true;
    setBusy(true); setError("");
    try { await action(); }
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
  const open = readiness.mode === "enabled";
  const setMode = (mode: "disabled" | "shadow" | "enabled") => void perform(() => setMarketFinanceMode(mode, readiness.version));
  return <section className="grid gap-4 rounded-lg border border-border p-4 sm:p-5">
    <header className="flex flex-wrap items-start justify-between gap-2">
      <div><h3 className="font-semibold">{t("settings.marketFinance.mode")}</h3>
        <p className="mt-1 text-lg font-medium" role="status">{t(`settings.wallet.availability.${availability}`)}</p></div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => void refresh()}>{t("settings.marketFinance.refresh")}</Button>
        {canEdit && (open
          ? <Button size="sm" variant="outline" isDisabled={busy} onPress={() => setMode("disabled")}>{t("settings.marketFinance.disable")}</Button>
          : <Button size="sm" variant="primary" isDisabled={busy || !readiness.canEnable} onPress={() => setMode("enabled")}>{t("settings.marketFinance.enable")}</Button>)}
      </div>
    </header>
    {!open && !readiness.canEnable && <p className="text-sm text-muted-foreground">{t("settings.marketFinance.cutoverBlocked")}</p>}
    {channelBlockers.length > 0 && <ul className="grid gap-1 text-sm text-amber-800">
      {channelBlockers.map(blocker => <li key={blocker.code}>{codeLabel(t, "settings.marketFinance.blocker.", blocker.code)}</li>)}
    </ul>}
    {(channelBlockers.length > 0 || availability === "no_channel") && <Button size="sm" className="justify-self-start" variant="outline" onPress={() => onSection("payment_channels")}>{t("settings.section.payment_channels")}</Button>}
    {availability === "circuit_open" && canEdit && <Button className="justify-self-start" size="sm" variant="outline" onPress={() => onSection("wallet_risk")}>{t("settings.section.wallet_risk")}</Button>}
    {paused && <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <span>{t("settings.wallet.acceptancePause")}</span>{pauseButton}
    </div>}
    {(readiness.criticalCases > 0 || readiness.staleTopupReviews > 0 || missingEvidence) && <div className="grid gap-1 text-sm">
      {missingEvidence && <p>{codeLabel(t, "settings.marketFinance.blocker.", missingEvidence.code)} ({missingEvidence.count})</p>}
      {readiness.criticalCases > 0 && <p>{t("settings.marketFinance.criticalCases", { count: readiness.criticalCases })}</p>}
      {readiness.staleTopupReviews > 0 && <p>{t("settings.marketFinance.staleTopupReviews", { count: readiness.staleTopupReviews })}</p>}
      <a className="justify-self-start underline" href={financeDeskHref("cases")}>{t("settings.wallet.desk.cases")}</a>
    </div>}
    {canEdit && !open && <details className="border-t border-border pt-3 text-sm" open={readiness.mode === "shadow"}>
      <summary className="cursor-pointer text-muted-foreground">{t("settings.marketFinance.advanced")}</summary>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-muted-foreground">{t("settings.marketFinance.ownerTestNote")}</span>
        <Button size="sm" variant="outline" isDisabled={busy} onPress={() => setMode(readiness.mode === "shadow" ? "disabled" : "shadow")}>
          {t(readiness.mode === "shadow" ? "settings.marketFinance.ownerTestStop" : "settings.marketFinance.shadow")}
        </Button>
      </div>
    </details>}
    {error && <Alert status="danger">{error}</Alert>}
  </section>;
}
