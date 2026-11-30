"use client";

import * as React from "react";
import { ApiError } from "@/lib/api";
import { readAuthState } from "@/lib/auth";
import { sameLoginContext } from "@/lib/password-auth";
import { preciseRequestAmount } from "@/lib/share-request-metering";
import {
  getQuotaBreakdown, reviewLegacyQuotaCredit, VALUE_STATUS_STALE_MS,
  type ChargeBreakdown, type LegacyCreditReview, type ValueQuotaStatus,
} from "@/lib/share-value-quota";
import { useLoginContextKey } from "@/lib/use-login-context";
import { publishValueQuotaStatuses } from "@/lib/use-share-value-quota";
import type { TFn } from "./share-dashboard-utils";

const columns = [
  ["confirmedPicos", "dashboard.userLimit.ledger.confirmed"],
  ["legacyEstimatePicos", "dashboard.userLimit.ledger.legacy"],
  ["conservativePicos", "dashboard.userLimit.ledger.conservative"],
  ["partialPicos", "dashboard.userLimit.ledger.partial"],
] as const;

function amount(value: string) {
  return preciseRequestAmount(value) ?? "—";
}

function CreditReview({shareId, email, t}: {shareId: string; email: string; t: TFn}) {
  const [review, setReview] = React.useState<LegacyCreditReview>();
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const request = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => request.current?.abort(), []);

  async function submit(apply = false) {
    if (apply && (!review || !reason.trim())) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const login = readAuthState();
    setBusy(true);
    setFailed(false);
    try {
      const next = await reviewLegacyQuotaCredit(shareId, email, controller.signal,
        apply && review ? {previewDigest: review.previewDigest, reason: reason.trim()} : undefined);
      if (!controller.signal.aborted && sameLoginContext(login, readAuthState())) {
        setReview(next);
        if (next.applied) {
          setReason("");
          if (next.status?.email === email) publishValueQuotaStatuses(shareId, [next.status]);
        }
      }
    } catch {
      if (!controller.signal.aborted && sameLoginContext(login, readAuthState())) {
        setReview(undefined);
        setFailed(true);
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <div className="space-y-2">
    <button type="button" className="underline" disabled={busy} onClick={() => void submit()}>
      {t("dashboard.userLimit.ledger.preview")}
    </button>
    {failed && <p role="alert">{t("dashboard.userLimit.ledger.creditError")}</p>}
    {review && (review.applied ? <p role="status">{t("dashboard.userLimit.ledger.applied")}</p> :
      !review.rows.length ? <p>{t("dashboard.userLimit.ledger.noCredit")}</p> : <>
        <p>{t("dashboard.userLimit.ledger.creditSummary", {amount: amount(review.creditPicos), count: review.rows.length})}</p>
        <div className="max-h-48 overflow-auto"><table className="w-full text-right tabular-nums">
          <thead><tr><th className="text-left">{t("dashboard.userLimit.ledger.request")}</th>
            <th>{t("dashboard.userLimit.ledger.before")}</th><th>{t("dashboard.userLimit.ledger.after")}</th></tr></thead>
          <tbody>{review.rows.map(row => <tr key={JSON.stringify([row.requestId, row.attemptId])}>
            <td className="text-left">{row.model} · {row.requestId} / {row.attemptId}</td>
            <td>{amount(row.beforePicos)}</td><td>{amount(row.afterPicos)}</td>
          </tr>)}</tbody>
        </table></div>
        {review.hasMore && <p>{t("dashboard.userLimit.ledger.more")}</p>}
        <label className="flex items-center gap-2">{t("dashboard.userLimit.ledger.reason")}
          <input className="min-w-0 rounded border px-2 py-1" maxLength={1000} value={reason}
            onChange={event => setReason(event.target.value)} />
        </label>
        <button type="button" className="rounded border px-2 py-1" disabled={busy || !reason.trim()}
          onClick={() => void submit(true)}>{t("dashboard.userLimit.ledger.apply")}</button>
      </>)}
  </div>;
}

export function QuotaChargePanel({shareId, email, status, canCredit, t, children}: {
  shareId: string; email: string; status?: ValueQuotaStatus; canCredit: boolean; t: TFn; children: React.ReactNode;
}) {
  const actor = useLoginContextKey();
  const scope = JSON.stringify([actor, shareId, email, status?.policyEpoch, status?.windowId, status?.meteredFromMs, status?.limitUsdMicros]);
  const mark = status?.usageWatermark;
  const expired = status != null && Date.now() - status.syncedAtMs > VALUE_STATUS_STALE_MS;
  const [result, setResult] = React.useState<{scope: string; key: string; data?: ChargeBreakdown; unsupported?: boolean}>();
  const [retry, setRetry] = React.useState(0);
  const key = JSON.stringify([scope, mark, status?.usedPicos, expired, retry]);
  const visible = result?.key === key ? result : undefined;
  const data = visible?.data;
  // Keep a manager's draft while a newer watermark for this grant is loading.
  const creditData = canCredit && result?.scope === scope ? result.data : undefined;
  React.useEffect(() => {
    const controller = new AbortController();
    const login = readAuthState();
    void getQuotaBreakdown(shareId, email, controller.signal).then(next => {
      if (controller.signal.aborted || !sameLoginContext(login, readAuthState())) return;
      const row = next.status;
      if (row.email !== email || (status && (
        row.policyEpoch !== status.policyEpoch || row.windowId !== status.windowId ||
        row.meteredFromMs !== status.meteredFromMs || row.limitUsdMicros !== status.limitUsdMicros ||
        (!next.stale && (row.usageWatermark < status.usageWatermark ||
          (row.usageWatermark === status.usageWatermark && row.usedPicos !== status.usedPicos)))
      ))) {
        setResult({scope, key});
        return;
      }
      setResult({scope, key, data: next});
      if (!next.stale && (!status || row.usageWatermark > status.usageWatermark ||
        (expired && row.syncedAtMs > status.syncedAtMs))) {
        publishValueQuotaStatuses(shareId, [row]);
      }
    }).catch((error: unknown) => {
      if (!controller.signal.aborted && sameLoginContext(login, readAuthState())) {
        setResult({scope, key, unsupported: error instanceof ApiError && error.details?.readinessCode === "quota_server_upgrade_required"});
      }
    });
    return () => controller.abort();
    // A keepalive can return the same snapshot with a new sync time on every poll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, email, shareId]);
  const shown = columns.filter(([field]) => data?.rows.some(row => row[field] !== "0"));
  const missing = data?.rows.reduce((n, row) => n + row.unconfirmedAttempts, 0) ?? 0;
  return <section className="space-y-2 px-3 py-2 text-xs">
    <h4 className="font-medium">{t("dashboard.userLimit.ledger.title")}</h4>
    {data ? <>
      {data.stale && <p role="status">{t("dashboard.userLimit.ledger.stale")}{" "}
        <button type="button" className="underline" onClick={() => setRetry(n => n + 1)}>{t("common.retry")}</button></p>}
      {data.rows.length ? <div className="overflow-x-auto"><table className="w-full text-right tabular-nums">
        <thead className="text-muted-foreground"><tr>
          <th className="py-1 text-left">{t("dashboard.userLimit.byModel.model")}</th>
          {shown.map(([field, label]) => <th key={field} className="px-2">{t(label)}</th>)}
          <th>{t("dashboard.userLimit.ledger.used")}</th>
        </tr></thead>
        <tbody>{data.rows.map(row => <tr key={row.model} className="border-t border-border/50">
          <td className="break-all py-1 text-left">{row.model || t("dashboard.userLimit.ledger.unknown")}</td>
          {shown.map(([field]) => <td key={field} className="px-2">{amount(row[field])}</td>)}
          <td>{amount(columns.reduce((sum, [field]) => sum + BigInt(row[field]), 0n).toString())}</td>
        </tr>)}</tbody>
      </table></div> : <p>{t("dashboard.userLimit.ledger.empty")}</p>}
      <dl className="flex flex-wrap gap-x-5 gap-y-1 border-t pt-2 tabular-nums">
        {([["dashboard.userLimit.ledger.adjustment", data.status.manualOffsetPicos],
          ["dashboard.userLimit.ledger.used", data.status.usedPicos],
          ["dashboard.userLimit.ledger.pending", data.status.pendingRiskPicos]] as const).map(([label, value]) =>
          <div key={label} className="flex gap-1"><dt>{t(label)}</dt><dd>{amount(value)}</dd></div>)}
      </dl>
      {missing > 0 && <p>{t("dashboard.userLimit.ledger.unconfirmed", {count: missing})}</p>}
      <p className="text-muted-foreground">{t("dashboard.userLimit.ledger.at", {time: new Date(data.status.syncedAtMs).toLocaleString()})}</p>
    </> : <p role="status">{t(visible ? visible.unsupported ? "dashboard.userLimit.ledger.unsupported" :
      "dashboard.userLimit.ledger.unavailable" : "dashboard.userLimit.ledger.syncing")}
      {visible && !visible.unsupported && <button type="button" className="ml-2 underline"
        onClick={() => setRetry(n => n + 1)}>{t("common.retry")}</button>}
    </p>}
    {creditData && !creditData.stale && creditData.rows.some(row => row.legacyEstimatePicos !== "0") &&
      <CreditReview key={scope} shareId={shareId} email={email} t={t} />}
    <details><summary className="cursor-pointer text-muted-foreground">{t("dashboard.userLimit.ledger.logs")}</summary>
      {children}
    </details>
  </section>;
}
