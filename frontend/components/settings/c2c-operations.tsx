"use client";

import * as React from "react";
import { CompactSelect } from "@/components/common/compact-select";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { C2CEvents } from "@/components/dashboard/c2c-orders-panel";
import { C2CDescription } from "@/components/market/c2c-description";
import { C2CAction, C2CCheck, C2CDialog, C2CError, C2CStatusLabel, C2C_INPUT } from "@/components/market/c2c-primitives";
import { clearC2CBuyerRestriction, c2cErrorKey, c2cPayLabel, getAdminC2COrder, getAdminC2CSellers, getC2CEvents, getC2COrders, resolveC2C, suspendC2CSeller, type C2CAdminSeller, type C2COrder } from "@/lib/market-c2c";
import { formatWalletUnits } from "@/lib/market-wallet-money";

function C2CResolutionDialog({ id, actor, onClose, onResolved }: { id: string; actor: string; onClose: () => void; onResolved: () => void }) {
  const { t } = useLocaleText(); const [detail, setDetail] = React.useState<Awaited<ReturnType<typeof getAdminC2COrder>> | null>(null);
  const [evidence, setEvidence] = React.useState(""); const [action, setAction] = React.useState(""); const [ack, setAck] = React.useState(false); const [busy, setBusy] = React.useState(false); const [error, setError] = React.useState(""); const lock = React.useRef(false); const alive = React.useRef(true);
  const load = React.useCallback(async () => { const d = await getAdminC2COrder(id); if (alive.current) { setDetail(d); setAck(false); setAction(""); } }, [id]);
  React.useEffect(() => { alive.current = true; void load().catch(e => { if (alive.current) setError(t(c2cErrorKey(e))); }); return () => { alive.current = false; }; }, [load, t]);
  const o = detail?.order; const conflict = o?.buyerId === actor || o?.sellerId === actor;
  const canManage = detail?.canResolve === true;
  const mayResolve = !!o && (o.status === "disputed" || (o.latePaymentReported && !o.latePaymentResolved));
  return <C2CDialog open title={t("c2c.resolution")} busy={busy} onClose={onClose}>
    <C2CError>{error}</C2CError>
    {o ? <>
      <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xl font-semibold tabular-nums">{formatWalletUnits(o.amountUnits)}</span><C2CStatusLabel status={o.status} /></div><p className="break-all font-mono text-xs text-muted-foreground">{o.id}</p>
      <p className="text-sm">{o.sellerName} · {c2cPayLabel(o.payMinor, o.currency)}</p>
      {o.description ? <C2CDescription value={o.description} links={false} /> : o.legacyPayment ? <C2CDescription value={[o.legacyPayment.paymentMethod, o.legacyPayment.contact, o.legacyPayment.paymentDetails].join("\n")} links={false} /> : null}
      {!detail?.evidenceValid ? <C2CError>{t("c2c.evidenceInvalid")}</C2CError> : null}
      {conflict || !canManage ? <p role="status" className="text-sm text-muted-foreground">{t(conflict ? "c2c.conflict" : "c2c.resolveReadOnly")}</p> : null}
      <C2CEvents items={detail?.events.items ?? []} />
      {detail?.events.next ? <C2CAction type="button" secondary disabled={busy} onClick={() => {
        if (lock.current) return; lock.current = true; setBusy(true); setError("");
        void getC2CEvents(id, detail.events.next!, true).then(page => {
          if (alive.current) setDetail(current => current ? { ...current, events: { items: [...current.events.items, ...page.items.filter(e => !current.events.items.some(v => v.id === e.id))], next: page.next } } : current);
        }).catch(e => { if (alive.current) setError(t(c2cErrorKey(e))); }).finally(() => { lock.current = false; if (alive.current) setBusy(false); });
      }}>{t("common.next")}</C2CAction> : null}
      {detail?.buyerRestriction && !detail.buyerRestriction.clearedAt ? <div className="grid gap-3">
        <p className="text-sm text-muted-foreground">{t("c2c.clearRestrictionHelp")}</p>
        <label className="grid gap-1 text-sm">{t("c2c.note")}<textarea className={C2C_INPUT} rows={3} value={evidence} maxLength={1500} disabled={!canManage || conflict || busy} onChange={e => setEvidence(e.target.value)} /></label>
        <C2CCheck checked={ack} disabled={!canManage || conflict || busy} onChange={e => setAck(e.target.checked)}>{t("c2c.resolveAck")}</C2CCheck>
        <C2CAction type="button" disabled={!canManage || conflict || busy || !ack || evidence.trim().length<8} onClick={() => {
          if (lock.current || !detail.buyerRestriction) return; lock.current=true; setBusy(true); setError("");
          void clearC2CBuyerRestriction(o.id, detail.buyerRestriction.decisionId, evidence).then(async () => { if (alive.current) {onResolved();await load();} }).catch(e => {if(alive.current)setError(t(c2cErrorKey(e)));}).finally(() => {lock.current=false;if(alive.current)setBusy(false);});
        }}>{t("c2c.clearRestriction")}</C2CAction>
      </div> : null}
      {mayResolve ? <>
        <CompactSelect ariaLabel={t("c2c.resolution")} className="w-full" triggerClassName="h-11" value={action} disabled={!canManage || conflict || busy || !detail?.evidenceValid} onChange={value => { setAction(value); setAck(false); }}
          options={[{ value: "", label: "—" }, ...(o.status === "disputed" ? [{ value: "release", label: t("c2c.resolveRelease") }, { value: "return_to_seller", label: t("c2c.resolveReturn") }, { value: "verified_false_payment", label: t("c2c.resolveFalsePayment") }] : [{ value: "record_external_resolution", label: t("c2c.resolveExternal") }])]} />
        <label className="grid gap-1 text-sm">{t("c2c.note")}<textarea className={C2C_INPUT} rows={4} value={evidence} maxLength={1500} disabled={!canManage || conflict || busy} onChange={e => setEvidence(e.target.value)} /></label>
        <C2CCheck checked={ack} disabled={!canManage || conflict || busy} onChange={e => setAck(e.target.checked)}>{t("c2c.resolveAck")}</C2CCheck>
        <C2CAction type="button" disabled={!canManage || conflict || busy || !ack || !action || !evidence.trim() || !detail?.evidenceValid} phase={busy ? "loading" : "default"} onClick={() => {
          if (lock.current) return; lock.current = true; setBusy(true); setError("");
          void resolveC2C(o, action, evidence).then(async () => { if (alive.current) { onResolved(); await load(); } }).catch(e => { if (alive.current) setError(t(c2cErrorKey(e))); }).finally(() => { lock.current = false; if (alive.current) setBusy(false); });
        }}>{t("common.save")}</C2CAction>
      </> : null}
    </> : <p role="status">{t("common.loading")}</p>}
    <C2CAction type="button" secondary disabled={busy} onClick={() => { setError(""); void load().catch(e => setError(t(c2cErrorKey(e)))); }}>{t("common.reload")}</C2CAction>
  </C2CDialog>;
}

// Ignore results belonging to a previous filter or an unmounted worklist.
function useDeskList<T>(fetchPage: (before?: string) => Promise<{ items: T[]; next: string | null }>, keyOf: (item: T) => string, refreshKey: number) {
  const { t } = useLocaleText();
  const [items, setItems] = React.useState<T[]>([]);
  const [next, setNext] = React.useState<string | null>(null);
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(true);
  const request = React.useRef(0);
  const load = React.useCallback(async (before = "") => {
    const current = ++request.current;
    setBusy(true); setError("");
    try {
      const page = await fetchPage(before);
      if (current !== request.current) return;
      setItems(previous => before ? [...previous, ...page.items.filter(item => !previous.some(old => keyOf(old) === keyOf(item)))] : page.items);
      setNext(page.next);
    } catch (cause) { if (current === request.current) setError(t(c2cErrorKey(cause))); }
    finally { if (current === request.current) setBusy(false); }
  }, [fetchPage, keyOf, t]);
  React.useEffect(() => {
    setItems([]); setNext(null); void load();
    return () => { request.current++; };
  }, [load, refreshKey]);
  return { items, next, error, busy, load };
}

const orderKey = (order: C2COrder) => order.id;
const sellerKey = (seller: C2CAdminSeller) => seller.userId;

export function C2COrdersDesk({ actor, orderId, onSelect, refreshKey }: {
  actor: string; orderId: string | null; onSelect: (id: string | null) => void; refreshKey: number;
}) {
  const { t } = useLocaleText();
  const [all, setAll] = React.useState(false);
  const fetchOrders = React.useCallback((before = "") => getC2COrders({ status: all ? "" : "exceptions", before }, true), [all]);
  const { items, next, error, busy, load } = useDeskList(fetchOrders, orderKey, refreshKey);
  return <section className="grid min-w-0 gap-3" aria-label={t("settings.wallet.desk.c2c-orders")}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">{t(all ? "c2c.allOrders" : "c2c.exceptions")}</h3>
      <C2CAction type="button" secondary aria-pressed={all} onClick={() => setAll(value => !value)}>{t(all ? "c2c.exceptions" : "c2c.allOrders")}</C2CAction>
    </div>
    <C2CError>{error}</C2CError>
    {items.length > 0 ? <ul className="grid gap-2">{items.map(order => <li key={order.id}><button type="button" className="flex w-full flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3 text-left hover:bg-muted/50" onClick={() => onSelect(order.id)}>
      <span className="grid gap-1"><span>{formatWalletUnits(order.amountUnits)} · {order.sellerName}</span><span className="break-all font-mono text-xs">{order.id}</span></span>
      <C2CStatusLabel status={order.status} />
    </button></li>)}</ul> : !error && <p role="status">{t(busy ? "common.loading" : all ? "c2c.noOrders" : "c2c.noExceptions")}</p>}
    {next && <C2CAction type="button" secondary disabled={busy} onClick={() => void load(next)}>{t("common.next")}</C2CAction>}
    {orderId && <C2CResolutionDialog key={orderId} id={orderId} actor={actor} onClose={() => onSelect(null)} onResolved={() => void load()} />}
  </section>;
}

export function C2CSellersDesk({ canManage, refreshKey }: { canManage: boolean; refreshKey: number }) {
  const { t } = useLocaleText();
  const { items, error, next, busy, load } = useDeskList(getAdminC2CSellers, sellerKey, refreshKey);
  const [seller, setSeller] = React.useState<C2CAdminSeller | null>(null);
  const [reason, setReason] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [failure, setFailure] = React.useState("");
  const lock = React.useRef(false);
  async function submit() {
    if (!seller || !canManage || lock.current || !reason.trim()) return;
    lock.current = true; setSaving(true); setFailure("");
    try { await suspendC2CSeller(seller, reason); setSeller(null); await load(); }
    catch (cause) { setFailure(t(c2cErrorKey(cause))); }
    finally { lock.current = false; setSaving(false); }
  }
  return <section className="grid gap-3" aria-label={t("c2c.adminSellers")}>
    <h3 className="font-semibold">{t("c2c.adminSellers")}</h3><C2CError>{error}</C2CError>
    {items.map(item => <div key={item.userId} className="flex flex-wrap items-center justify-between gap-2 border-b border-border py-2 text-sm">
      <span>{item.displayName}{item.suspended && ` · ${t("c2c.suspended")}`}</span>
      {canManage && <C2CAction type="button" secondary onClick={() => { setSeller(item); setReason(""); setFailure(""); }}>{t(item.suspended ? "c2c.unsuspend" : "c2c.suspend")}</C2CAction>}
    </div>)}
    {!items.length && !error && <p role="status">{t(busy ? "common.loading" : "settings.wallet.noSellers")}</p>}
    {next && <C2CAction type="button" secondary disabled={busy} onClick={() => void load(next)}>{t("common.next")}</C2CAction>}
    {seller && canManage && <C2CDialog open busy={saving} title={t(seller.suspended ? "c2c.unsuspend" : "c2c.suspend")} onClose={() => setSeller(null)}>
      <C2CError>{failure}</C2CError>
      <label className="grid gap-1 text-sm">{t("c2c.reason")}<textarea className={C2C_INPUT} value={reason} maxLength={500} rows={3} disabled={saving} onChange={e => setReason(e.target.value)} /></label>
      <C2CAction type="button" disabled={saving || !reason.trim()} onClick={() => void submit()}>{t("common.save")}</C2CAction>
    </C2CDialog>}
  </section>;
}
