"use client";
/* Hallmark · component: C2C finance controls · genre: modern-minimal · theme: existing Router tokens
 * states: default · hover · focus · active · disabled · loading · error · success
 * pre-emit critique: P5 H4 E4 S5 R5 V4
 */
import * as React from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { C2CAction, C2CCheck, C2CError, C2C_INPUT } from "@/components/market/c2c-primitives";
import { c2cBlockerKey, c2cErrorKey, getAdminC2CPolicy, parseC2CMinor, saveAdminC2CPolicy, getC2CDisputeHandlers, saveC2CDisputeHandler, type C2CDisputeHandler, type C2CBlocker, type C2CPolicy } from "@/lib/market-c2c";

export function C2CFinanceSettings({ active, onWallet }: { active: boolean; onWallet: () => void }) {
  const { session } = useAuth();
  return session?.authenticated && session.user?.id ? <C2CFinanceControl key={session.user.id} active={active} onWallet={onWallet} owner={session.canManageFinance === true} /> : null;
}
function C2CFinanceControl({ active, onWallet, owner }: { active: boolean; onWallet: () => void; owner: boolean }) {
  const { t } = useLocaleText(); const [policy, setPolicy] = React.useState<C2CPolicy | null>(null); const [canManage, setCanManage] = React.useState(false);
  const [enabled, setEnabled] = React.useState(true); const [admission, setAdmission] = React.useState("100"); const [min, setMin] = React.useState("1"); const [max, setMax] = React.useState("5000"); const [minutes, setMinutes] = React.useState("30");
  const [handlers, setHandlers] = React.useState<C2CDisputeHandler[]>([]); const [handlerNext, setHandlerNext] = React.useState<string | null>(null); const [handlerEmail, setHandlerEmail] = React.useState("");
  const [blockers, setBlockers] = React.useState<C2CBlocker[]>([]);
  const [error, setError] = React.useState(""); const [busy, setBusy] = React.useState(false); const [saved, setSaved] = React.useState(false); const lock = React.useRef(false); const alive = React.useRef(true);
  const baseline = React.useRef<C2CPolicy | null>(null);
  const edited = React.useRef(false);
  const policyRequest = React.useRef(0);
  React.useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const loadPolicy = React.useCallback(async (replaceDraft: boolean) => {
    const request = ++policyRequest.current;
    let data: Awaited<ReturnType<typeof getAdminC2CPolicy>>;
    try { data = await getAdminC2CPolicy(); }
    catch (cause) {
      if (request !== policyRequest.current || !alive.current) return;
      setCanManage(false);
      throw cause;
    }
    if (!alive.current || request !== policyRequest.current) return;
    setError("");
    setCanManage(owner && data.canManage);
    setBlockers(data.blockers);
    if (replaceDraft || !edited.current || !data.canManage) {
      const p = data.policy;
      baseline.current = p;
      edited.current = false;
      setPolicy(p); setEnabled(p.enabled); setAdmission(String(p.admissionMinor / 100));
      setMin(String(p.minMinor / 100)); setMax(String(p.maxMinor / 100)); setMinutes(String(p.paymentMinutes));
    } else if (baseline.current?.version !== data.policy.version) {
      setError(t("c2c.error.stale"));
    }
  }, [owner, t]);
  const run = React.useCallback(async (fn: () => Promise<unknown>) => {
    if (lock.current) return; lock.current = true; setBusy(true); setError("");
    try { await fn(); } catch (e) { if (alive.current) setError(t(c2cErrorKey(e))); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  }, [t]);
  const loadHandlers = async (before = "") => { const p = await getC2CDisputeHandlers(before); if (alive.current) { setHandlers(old => before ? [...old, ...p.items.filter(h => !old.some(v => v.userId === h.userId))] : p.items); setHandlerNext(p.next); } };
  React.useEffect(() => {
    if (active) void loadPolicy(false).catch(e => { if (alive.current) setError(t(c2cErrorKey(e))); });
  }, [active, loadPolicy, t]);
  const low = parseC2CMinor(min); const high = parseC2CMinor(max); const threshold = parseC2CMinor(admission); const m = /^\d{1,2}$/.test(minutes) ? Number(minutes) : 0;
  const valid = low != null && high != null && high >= low && high <= 10_000_000 && threshold != null && threshold >= 100 && threshold <= 10_000_000 && m >= 5 && m <= 60;
  const retired=blockers.includes("C2C_RETIRED");
  return <section className="grid min-w-0 gap-5 rounded-xl border border-border bg-card p-4 sm:p-5" data-c2c-admin>
    <header className="flex flex-wrap items-center justify-between gap-3"><h3 className="text-base font-semibold">{t(retired ? "walletPage.legacyC2C" : "c2c.policy")}</h3><C2CAction type="button" secondary disabled={busy} onClick={() => void run(async () => { setSaved(false); await loadPolicy(true); })}>{t("common.reload")}</C2CAction></header>
    <C2CError>{error}</C2CError>
    {policy && !retired && <p role="status" className="text-sm font-medium">{t(blockers.length ? "settings.wallet.c2cBlocked" : "settings.wallet.c2cOpen")}</p>}
    {!retired && blockers.some(code => code.startsWith("C2C_TRANSFERS_")) && <div className="flex flex-wrap items-center gap-2 text-sm">
      {blockers.filter(code => code.startsWith("C2C_TRANSFERS_")).map(code => <span key={code}>{t(c2cBlockerKey(code))}</span>)}
      <C2CAction type="button" secondary onClick={onWallet}>{t("settings.wallet.transfers")}</C2CAction>
    </div>}
    {retired ? <p className="text-sm text-muted-foreground">{t("c2c.error.retired")}</p> : policy ? <form className="grid min-w-0 gap-3" onChange={() => { edited.current = true; }} onSubmit={e => {
      e.preventDefault();
      if (!valid || !canManage || threshold == null || low == null || high == null) return;
      void run(async () => {
        const next = await saveAdminC2CPolicy({ ...policy, enabled, admissionMinor: threshold, minMinor: low, maxMinor: high, paymentMinutes: m });
        if (!alive.current) return;
        baseline.current = next;
        edited.current = false;
        setPolicy(next);
        setSaved(true);
        await loadPolicy(false);
      });
    }}>
      <p className="text-sm leading-6 text-muted-foreground">{t("c2c.policyHelp")}</p>
      <C2CCheck checked={enabled} disabled={!canManage || busy} onChange={e => { setEnabled(e.target.checked); setSaved(false); }}>{t("c2c.enabled")}</C2CCheck>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <label className="grid min-w-0 gap-1 text-sm">{t("c2c.admission")}<input className={C2C_INPUT} inputMode="decimal" value={admission} disabled={!canManage || busy} onChange={e => { setAdmission(e.target.value); setSaved(false); }} /></label>
        <label className="grid min-w-0 gap-1 text-sm">{t("c2c.minutes")}<input className={C2C_INPUT} inputMode="numeric" value={minutes} disabled={!canManage || busy} onChange={e => { setMinutes(e.target.value); setSaved(false); }} /></label>
        <label className="grid min-w-0 gap-1 text-sm">{t("c2c.min")}<input className={C2C_INPUT} inputMode="decimal" value={min} disabled={!canManage || busy} onChange={e => { setMin(e.target.value); setSaved(false); }} /></label>
        <label className="grid min-w-0 gap-1 text-sm">{t("c2c.max")}<input className={C2C_INPUT} inputMode="decimal" value={max} disabled={!canManage || busy} onChange={e => { setMax(e.target.value); setSaved(false); }} /></label>
      </div>
      <div className="flex flex-wrap items-center gap-3"><C2CAction type="submit" phase={busy ? "loading" : saved ? "success" : "default"} disabled={!valid || !canManage || busy}>{t("common.save")}</C2CAction>{saved ? <span role="status" className="text-sm text-muted-foreground">{t("common.save")} ✓</span> : null}{!canManage ? <p className="text-xs text-muted-foreground">{t("walletPolicy.readOnly")}</p> : null}</div>
    </form> : !error && <p role="status" className="text-sm text-muted-foreground">{t("common.loading")}</p>}
    {canManage ? <details onToggle={e => { if (e.currentTarget.open) void run(() => loadHandlers()); }}><summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-ring">{t("c2c.handlers")}</summary><div className="grid min-w-0 gap-3">
      <p className="text-sm text-muted-foreground">{t("c2c.handlersHelp")}</p>
      <form className="grid min-w-0 gap-2" onSubmit={e => { e.preventDefault(); const email = handlerEmail.trim().toLowerCase(); if (!email || busy) return; void run(async () => { await saveC2CDisputeHandler(email, handlers.find(h => h.email === email)?.version ?? 0, true); if (alive.current) setHandlerEmail(""); await loadHandlers(); }); }}><label className="grid min-w-0 gap-1 text-sm">{t("c2c.handlerEmail")}<input className={C2C_INPUT} type="email" required maxLength={320} value={handlerEmail} disabled={busy} onChange={e => setHandlerEmail(e.target.value)} /></label><C2CAction type="submit" disabled={busy || !handlerEmail.trim()} phase={busy ? "loading" : "default"}>{t("c2c.grantHandler")}</C2CAction></form>
      <ul className="grid max-h-64 min-w-0 gap-3 overflow-y-auto overscroll-contain">{handlers.map(h => <li key={h.userId} className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-sm"><span className="min-w-0 break-all">{h.email}{!h.enabled ? ` · ${t("c2c.handlerDisabled")}` : !h.isAdmin ? ` · ${t("c2c.handlerInactive")}` : ""}</span>{h.enabled ? <C2CAction type="button" secondary disabled={busy} onClick={() => void run(async () => { await saveC2CDisputeHandler(h.email, h.version, false); await loadHandlers(); })}>{t("c2c.revokeHandler")}</C2CAction> : null}</li>)}</ul>
      {handlerNext ? <C2CAction type="button" secondary disabled={busy} onClick={() => void run(() => loadHandlers(handlerNext))}>{t("common.next")}</C2CAction> : null}
    </div></details> : null}
  </section>;
}
