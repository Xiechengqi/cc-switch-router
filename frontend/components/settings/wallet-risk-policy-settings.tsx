"use client";

import * as React from "react";
import { Button } from "@heroui/react";
import { ConfirmAlertDialog } from "@/components/common/confirm-alert-dialog";
import { InfoHint } from "@/components/common/info-hint";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { WALLET_INPUT } from "@/components/market/wallet-primitives";
import { ApiError } from "@/lib/api";
import { parseNonNegativeUsdMinor } from "@/lib/market-wallet-money";
import { walletErrorText } from "@/lib/wallet-errors";
import { getFinancialRiskPolicy, saveFinancialRiskPolicy, setTopupCircuit, type FinancialRiskPolicy, type RiskSettingsChanges } from "@/lib/wallet-security-api";

const amounts = ["topupUserDayMinor", "topupChannelDayMinor", "topupGlobalDayMinor", "topupGlobalHourMinor", "incomingUserDayMinor"] as const;
type Field = typeof amounts[number] | "chainVerificationRequired";
type Draft = Partial<Record<Field, string | boolean>>;
type Form = { policy: FinancialRiskPolicy | null; draft: Draft; conflicts: Field[] };
type CircuitAction = { open: boolean; version: number };
const fields: readonly Field[] = [...amounts, "chainVerificationRequired"];

function displayValue(policy: FinancialRiskPolicy, field: Field) {
  return field === "chainVerificationRequired" ? policy[field] : (policy[field] / 100).toFixed(2);
}

function matches(value: string | boolean | undefined, server: number | boolean) {
  return typeof value === "string" ? parseNonNegativeUsdMinor(value) === server : value === server;
}

function reconcile(current: Form, latest: FinancialRiskPolicy): Form {
  if (current.policy && current.policy.version >= latest.version) return current;
  const draft = { ...current.draft };
  for (const field of fields) if (matches(draft[field], latest[field])) delete draft[field];
  const conflicts = fields.filter(field => draft[field] !== undefined
    && (current.conflicts.includes(field) || current.policy?.[field] !== latest[field]));
  return { policy: latest, draft, conflicts };
}

export function WalletRiskPolicySettings({ active }: { active: boolean }) {
  const { t, locale } = useLocaleText();
  const [{ policy, draft, conflicts }, setForm] = React.useState<Form>({ policy: null, draft: {}, conflicts: [] });
  const [error, setError] = React.useState("");
  const [saved, setSaved] = React.useState<"limits" | "circuit" | null>(null);
  const [confirmCircuit, setConfirmCircuit] = React.useState<CircuitAction | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [retry, setRetry] = React.useState(0);
  const [loadError, setLoadError] = React.useState<unknown>(null);
  const lock = React.useRef(false);

  React.useEffect(() => {
    if (!active) { setConfirmCircuit(null); return; }
    let current = true;
    setLoadError(null);
    getFinancialRiskPolicy().then(next => {
      if (current) setForm(previous => reconcile(previous, next));
    }).catch(cause => { if (current) setLoadError(cause); });
    return () => { current = false; };
  }, [active, retry]);

  function edit(field: Field, value: string | boolean) {
    setForm(current => {
      if (!current.policy) return current;
      const next = { ...current.draft, [field]: value };
      const same = matches(value, current.policy[field]);
      if (same) delete next[field];
      return { ...current, draft: next, conflicts: same ? current.conflicts.filter(f => f !== field) : current.conflicts };
    });
    setSaved(null);
  }

  async function submit(circuit?: CircuitAction) {
    if (!policy || lock.current || (circuit === undefined && conflicts.length)) return;
    lock.current = true;
    setBusy(true); setError(""); setSaved(null);
    try {
      let next: FinancialRiskPolicy;
      if (circuit === undefined) {
        const changes: RiskSettingsChanges = {};
        for (const field of amounts) {
          if (draft[field] === undefined) continue;
          const amount = parseNonNegativeUsdMinor(String(draft[field]));
          if (amount === null || amount < 100 || amount > 1_000_000_000) throw new Error(t("settings.wallet.invalidLimit", { field: t(`walletSecurity.${field}`) }));
          changes[field] = amount;
        }
        if (typeof draft.chainVerificationRequired === "boolean") changes.chainVerificationRequired = draft.chainVerificationRequired;
        if (!Object.keys(changes).length) return;
        next = await saveFinancialRiskPolicy(policy.version, changes);
        setForm(current => ({
          policy: current.policy && current.policy.version > next.version ? current.policy : next,
          draft: {}, conflicts: [],
        }));
        setSaved("limits");
      } else {
        next = await setTopupCircuit(circuit.version, circuit.open);
        setForm(current => reconcile(current, next));
        setSaved("circuit");
      }
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "WALLET_RISK_POLICY_CHANGED") {
        try {
          const latest = await getFinancialRiskPolicy();
          setForm(current => reconcile(current, latest));
          setError(t("settings.wallet.riskChanged"));
        } catch (readError) { setError(walletErrorText(readError, t, locale)); }
      } else {
        setError(walletErrorText(cause, t, locale));
      }
    } finally {
      lock.current = false;
      setBusy(false); setConfirmCircuit(null);
    }
  }

  if (!policy) return <div role="status">{loadError != null ? <>{walletErrorText(loadError, t, locale)} <Button variant="ghost" onPress={() => setRetry(n => n + 1)}>{t("common.retry")}</Button></> : t("common.loading")}</div>;
  return (
    <div className="grid min-w-0 gap-5">
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-4">
        <div><h3 className="font-semibold">{t("settings.wallet.circuit")}</h3><p className="text-sm text-muted-foreground">{t(policy.topupCircuitOpen ? "settings.wallet.circuitOn" : "settings.wallet.circuitOff")}</p></div>
        <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => { setSaved(null); setRetry(n => n + 1); }}>{t("settings.marketFinance.refresh")}</Button>
        <Button variant="outline" isDisabled={busy} onPress={() => setConfirmCircuit({ open: !policy.topupCircuitOpen, version: policy.version })}>{t(policy.topupCircuitOpen ? "settings.wallet.releaseCircuit" : "settings.wallet.tripCircuit")}</Button>
        </div>
        {saved === "circuit" && <p role="status" className="basis-full text-sm">{t("walletSecurity.saved")}</p>}
        {loadError != null && <p role="alert" className="basis-full text-sm text-destructive">{walletErrorText(loadError, t, locale)}</p>}
      </section>
      <form aria-label={t("walletSecurity.riskTitle")} className="grid gap-4 rounded-lg border border-border p-4 sm:p-5" onSubmit={e => { e.preventDefault(); void submit(); }}>
        <div className="flex min-w-0 items-center gap-1">
          <h3 className="font-semibold">{t("walletSecurity.riskTitle")}</h3>
          <InfoHint>{t("walletSecurity.riskHelp")}</InfoHint>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {amounts.map(field => <label key={field} className="grid gap-1 text-sm">{t(`walletSecurity.${field}`)}
            <input inputMode="decimal" className={WALLET_INPUT} value={String(draft[field] ?? displayValue(policy, field))} disabled={busy} required onChange={e => edit(field, e.target.value)} />
          </label>)}
        </div>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" disabled={busy} checked={Boolean(draft.chainVerificationRequired ?? policy.chainVerificationRequired)} onChange={e => edit("chainVerificationRequired", e.target.checked)} />
          <span>{t("walletSecurity.chainRequired")}<span className="block text-xs text-muted-foreground">{t("walletSecurity.chainHelp")}</span></span>
        </label>
        {conflicts.map(field => {
          const value = displayValue(policy, field);
          return <div key={field} className="flex flex-wrap items-center gap-2 text-sm">
            <span>{t("settings.wallet.conflictingField", { field: t(field === "chainVerificationRequired" ? "walletSecurity.chainRequired" : `walletSecurity.${field}`), value: typeof value === "boolean" ? t(value ? "settings.wallet.on" : "settings.wallet.off") : value })}</span>
            <Button type="button" size="sm" variant="outline" isDisabled={busy} onPress={() => edit(field, value)}>{t("settings.wallet.useCurrent")}</Button>
            <Button type="button" size="sm" variant="ghost" isDisabled={busy} onPress={() => setForm(current => ({ ...current, conflicts: current.conflicts.filter(f => f !== field) }))}>{t("settings.wallet.keepDraft")}</Button>
          </div>;
        })}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {saved === "limits" && <p role="status" className="text-sm">{t("walletSecurity.saved")}</p>}
        <Button type="submit" className="justify-self-start" isDisabled={busy || !!conflicts.length || !Object.keys(draft).length}>{t("walletSecurity.save")}</Button>
      </form>
      <ConfirmAlertDialog open={confirmCircuit !== null} title={t(confirmCircuit?.open ? "settings.wallet.tripCircuit" : "settings.wallet.releaseCircuit")}
        description={t(confirmCircuit?.open ? "settings.wallet.circuitOn" : "settings.wallet.releaseHelp")} confirmLabel={t(confirmCircuit?.open ? "settings.wallet.tripCircuit" : "settings.wallet.releaseCircuit")}
        cancelLabel={t("common.cancel")} busy={busy} onConfirm={() => { if (confirmCircuit !== null) void submit(confirmCircuit); }} onOpenChange={open => { if (!open && !busy) setConfirmCircuit(null); }} />
    </div>
  );
}
