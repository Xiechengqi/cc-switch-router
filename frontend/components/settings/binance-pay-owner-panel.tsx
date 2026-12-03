"use client";

/* Hallmark · component: Binance Pay owner panel · genre: modern-minimal · theme: existing Router system
 * states: loading · empty · default · busy · error · success · attention (reviews, unmatched)
 * Dashboard rules: quiet toolbar headings, h-9 controls, white buttons only.
 */

import * as React from "react";
import { Alert, Button, Modal } from "@heroui/react";
import { ChevronRight, ImageUp, KeyRound, Loader2, Pause, Pencil, Play, Plus, QrCode, RefreshCw, ShieldCheck, SlidersHorizontal } from "lucide-react";
import { ConfirmAlertDialog } from "@/components/common/confirm-alert-dialog";
import { CopyableCodeField } from "@/components/common/copyable-code-field";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { QrCodeSvg } from "@/components/market/qr-code-svg";
import { WALLET_INPUT, WalletBadge } from "@/components/market/wallet-primitives";
import { MarketChannelSettingsDialog, channelCreditRange } from "@/components/settings/market-channel-settings-dialog";
import {
  OWNER_DIALOG_CLASS,
  OwnerField,
  codeLabel,
  ownerDateText,
  ownerErrorText,
} from "@/components/settings/market-finance-shared";
import { ApiError } from "@/lib/api";
import {
  addBinancePayAccount,
  archiveBinancePayAccount,
  getBinancePayOwnerSummary,
  ignoreBinancePayTransfer,
  isBinanceReceiveLink,
  replaceBinancePayCredentials,
  resolveBinancePayOrder,
  setBinancePayAccountStatus,
  updateBinancePayAccount,
  verifyBinancePayAccount,
  type BinancePayAccount,
  type BinancePayOwnerSummary,
  type BinancePayReview,
  type BinancePayTransfer,
} from "@/lib/binance-pay-api";
import { getMarketPaymentChannels, setMarketPaymentChannelEnabled, type MarketPaymentChannel } from "@/lib/market-wallet-api";
import { formatMinorUsd } from "@/lib/market-wallet-money";
import { decodeQrImage } from "@/lib/qr-image-decode";
import { shellQuote } from "@/lib/share-model-probe";
import { cn } from "@/lib/utils";

type Translate = ReturnType<typeof useLocaleText>["t"];

const REFRESH_MS = 30_000;
const HEADING = "shrink-0 whitespace-nowrap text-xs font-semibold uppercase tracking-wide text-slate-500";
const COUNT = "ml-1.5 tabular-nums text-slate-400";
const API_KEY = /^[A-Za-z0-9]{16,128}$/;
const UID = /^\d{6,20}$/;
const PROXY = /^socks5h?:\/\/\S+$/i;

type AccountDialog =
  | { kind: "add" }
  | { kind: "edit"; account: BinancePayAccount }
  | { kind: "credentials"; account: BinancePayAccount };

type Confirm =
  | { kind: "archive"; account: BinancePayAccount }
  | { kind: "credit"; review: BinancePayReview; transfer: BinancePayTransfer }
  | { kind: "dismiss"; review: BinancePayReview }
  | { kind: "ignore"; transfer: BinancePayTransfer };

type Draft = {
  label: string;
  apiKey: string;
  apiSecret: string;
  proxyUrl: string;
  expectedUid: string;
  receiveEmail: string;
  receiveLink: string;
};

const EMPTY_DRAFT: Draft = { label: "", apiKey: "", apiSecret: "", proxyUrl: "", expectedUid: "", receiveEmail: "", receiveLink: "" };

/** A verification failure names its cause in `details.reason`. */
function binanceOwnerError(t: Translate, cause: unknown) {
  if (cause instanceof ApiError && cause.code === "MARKET_BINANCE_PAY_VERIFY_FAILED") {
    const reason = cause.details?.reason;
    if (typeof reason === "string" && reason) return codeLabel(t, "binancePay.verify.", reason);
  }
  return ownerErrorText(t, cause);
}

function draftErrors(kind: AccountDialog["kind"], draft: Draft) {
  const key = draft.apiKey.trim();
  const secret = draft.apiSecret.trim();
  const proxy = draft.proxyUrl.trim();
  const keyNeeded = kind === "add" || !!key || !!secret;
  return {
    label: kind !== "credentials" && (!draft.label.trim() || draft.label.trim().length > 40),
    apiKey: keyNeeded && !API_KEY.test(key),
    apiSecret: keyNeeded && !API_KEY.test(secret),
    proxyUrl: (kind === "add" || !!proxy) && (!PROXY.test(proxy) || proxy.length > 512),
    expectedUid: !!draft.expectedUid.trim() && !UID.test(draft.expectedUid.trim()),
    receiveLink: !!draft.receiveLink.trim() && !isBinanceReceiveLink(draft.receiveLink.trim()),
    receiveEmail: !!draft.receiveEmail.trim() && !draft.receiveEmail.includes("@"),
    // Replacing needs a new key pair, a new proxy, or both.
    nothing: kind === "credentials" && !key && !secret && !proxy,
  };
}

/** Build the signed permissions request using the proxy entered in the form. */
function buildBinanceTestCurl({ apiKey, apiSecret, proxyUrl }: Draft) {
  return [
    "(",
    "  set -e",
    `  proxy=${shellQuote(proxyUrl.trim())}`,
    `  api_key=${shellQuote(apiKey.trim())}`,
    `  api_secret=${shellQuote(apiSecret.trim())}`,
    '  timestamp="$(date +%s)000"',
    '  query="recvWindow=10000&timestamp=$timestamp"',
    '  digest=$(printf \'%s\' "$query" | openssl dgst -sha256 -hmac "$api_secret")',
    '  signature=${digest##* }',
    '  curl -q -sS -x "$proxy" --noproxy \'\' --connect-timeout 8 --max-time 15 \\',
    '    -H "X-MBX-APIKEY: $api_key" --write-out \'\\nHTTP %{http_code}\\n\' \\',
    '    "https://api.binance.com/sapi/v1/account/apiRestrictions?$query&signature=$signature"',
    ")",
  ].join("\n");
}

export function BinancePayOwnerPanel({ canEdit, active }: { canEdit: boolean; active: boolean }) {
  const { t, locale } = useLocaleText();
  const [summary, setSummary] = React.useState<BinancePayOwnerSummary | null>(null);
  /** The Binance Pay row of the shared channel table: on/off and payment settings. */
  const [channelRow, setChannelRow] = React.useState<MarketPaymentChannel | null>(null);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [open, setOpen] = React.useState(true);
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [busy, setBusy] = React.useState("");
  const [dialog, setDialog] = React.useState<AccountDialog | null>(null);
  const [dialogError, setDialogError] = React.useState("");
  const [draft, setDraft] = React.useState<Draft>(EMPTY_DRAFT);
  const [confirm, setConfirm] = React.useState<Confirm | null>(null);
  const busyRef = React.useRef(false);
  const loadVersion = React.useRef(0);
  const headingId = React.useId();
  const bodyId = React.useId();
  const accountsId = React.useId();
  const reviewsId = React.useId();
  const unmatchedId = React.useId();
  const channelId = React.useId();

  const loadChannelRow = React.useCallback(async () => {
    const channels = await getMarketPaymentChannels();
    setChannelRow(channels.find((item) => item.gatewayKind === "binance_pay" && !item.archivedAt) ?? null);
  }, []);

  const load = React.useCallback(async () => {
    const version = ++loadVersion.current;
    const [next, channels] = await Promise.all([getBinancePayOwnerSummary(), getMarketPaymentChannels()]);
    if (version !== loadVersion.current) return;
    setSummary(next);
    setChannelRow(channels.find((item) => item.gatewayKind === "binance_pay" && !item.archivedAt) ?? null);
    setError("");
  }, []);

  React.useEffect(() => {
    if (!active) return;
    let current = true;
    void load().catch((cause) => { if (current) setError(binanceOwnerError(t, cause)); });
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && !busyRef.current) void load().catch(() => {});
    }, REFRESH_MS);
    return () => { current = false; window.clearInterval(timer); loadVersion.current++; };
  }, [active, load, t]);

  React.useEffect(() => {
    if (!active) { setDialog(null); setConfirm(null); setDraft(EMPTY_DRAFT); setSettingsOpen(false); }
  }, [active]);

  /** Every owner write returns the fresh summary; a failure reloads it. */
  const perform = async (name: string, action: () => Promise<BinancePayOwnerSummary>, done?: string, inDialog = false) => {
    if (busyRef.current || !canEdit) return false;
    busyRef.current = true;
    setBusy(name);
    setError("");
    setDialogError("");
    setNotice("");
    try {
      const next = await action();
      loadVersion.current++;
      setSummary(next);
      if (done) setNotice(done);
      return true;
    } catch (cause) {
      const text = binanceOwnerError(t, cause);
      if (inDialog) setDialogError(text); else setError(text);
      if (cause instanceof ApiError && cause.status === 409) {
        void load().catch(() => {});
        if (cause.message.includes("version changed")) {
          if (inDialog) setDialogError(t("settings.marketFinance.versionChanged")); else setError(t("settings.marketFinance.versionChanged"));
        }
      }
      return false;
    } finally {
      busyRef.current = false;
      setBusy("");
    }
  };

  const openDialog = (next: AccountDialog) => {
    setDialogError("");
    setDraft(next.kind === "edit"
      ? { ...EMPTY_DRAFT, label: next.account.label, receiveEmail: next.account.receiveEmail ?? "", receiveLink: next.account.receiveLink ?? "" }
      : EMPTY_DRAFT);
    setDialog(next);
  };
  /** Turning new orders on or off; the summary is reloaded for the header badge. */
  const toggleChannel = (row: MarketPaymentChannel) => void perform("channel", async () => {
    await setMarketPaymentChannelEnabled(row.id, !row.enabled, row.version);
    await loadChannelRow();
    return getBinancePayOwnerSummary();
  });

  const closeDialog = () => { if (!busy) { setDialog(null); setDraft(EMPTY_DRAFT); setDialogError(""); } };

  const errors = dialog ? draftErrors(dialog.kind, draft) : null;
  const dialogValid = !!errors && !Object.values(errors).some(Boolean);
  const testCurl = dialog?.kind === "add" && errors && !errors.apiKey && !errors.apiSecret && !errors.proxyUrl
    ? buildBinanceTestCurl(draft)
    : "";

  const submitDialog = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!dialog || !dialogValid) return;
    const optional = (value: string) => value.trim() || undefined;
    const ok = await perform("dialog", () => {
      if (dialog.kind === "add") {
        return addBinancePayAccount({
          label: draft.label.trim(), apiKey: draft.apiKey.trim(), apiSecret: draft.apiSecret.trim(), proxyUrl: draft.proxyUrl.trim(),
          expectedUid: optional(draft.expectedUid), receiveEmail: optional(draft.receiveEmail), receiveLink: optional(draft.receiveLink),
        });
      }
      if (dialog.kind === "edit") {
        return updateBinancePayAccount(dialog.account.id, {
          label: draft.label.trim(), receiveEmail: optional(draft.receiveEmail), receiveLink: optional(draft.receiveLink),
          expectedVersion: dialog.account.version,
        });
      }
      return replaceBinancePayCredentials(dialog.account.id, {
        apiKey: optional(draft.apiKey), apiSecret: optional(draft.apiSecret), proxyUrl: optional(draft.proxyUrl),
        expectedVersion: dialog.account.version,
      });
    }, t(dialog.kind === "edit" ? "binancePay.owner.saved" : "binancePay.owner.verified"), true);
    if (ok) { setDialog(null); setDraft(EMPTY_DRAFT); }
  };

  const runConfirm = async () => {
    if (!confirm) return;
    const ok = await perform("confirm", () => {
      switch (confirm.kind) {
        case "archive": return archiveBinancePayAccount(confirm.account.id, confirm.account.version);
        case "credit": return resolveBinancePayOrder(confirm.review.orderId, {
          action: "credit", transferId: confirm.transfer.transferId, expectedUpdatedAt: confirm.review.updatedAt,
        });
        case "dismiss": return resolveBinancePayOrder(confirm.review.orderId, {
          action: "dismiss", expectedUpdatedAt: confirm.review.updatedAt,
        });
        case "ignore": return ignoreBinancePayTransfer(confirm.transfer.accountId, confirm.transfer.transferId);
      }
    }, t("binancePay.owner.done"));
    if (ok) setConfirm(null);
  };

  const accounts = summary?.accounts ?? [];
  const reviews = summary?.reviews ?? [];
  const unmatched = summary?.unmatched ?? [];
  const channel = summary?.channel ?? null;
  const rollout = channel && !channel.archived ? channel.rolloutState : null;
  const disabled = !!busy || !canEdit;

  return (
    <section className="min-w-0 rounded-lg border border-border" aria-labelledby={headingId}>
      <header className="flex min-w-0 flex-wrap items-center gap-2 px-4 py-2 sm:px-5">
        <h3 id={headingId} className="min-w-0">
          <button type="button" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((value) => !value)}
            className="-ml-1 flex h-9 min-w-0 items-center gap-2 rounded-md px-1 text-left font-semibold transition-colors hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            <ChevronRight className={cn("size-4 shrink-0 text-slate-400 transition-transform duration-200 motion-reduce:transition-none", open && "rotate-90")} aria-hidden="true" />
            <span className="size-2 shrink-0 rounded-full bg-[#F0B90B]" aria-hidden="true" />
            <span className="truncate">{t("binancePay.owner.title")}</span>
          </button>
        </h3>
        {rollout ? (
          <WalletBadge tone={rollout === "live" ? "success" : rollout === "canary" ? "accent" : "neutral"} pulse={rollout === "canary"}>
            {t(`settings.marketFinance.channel.rollout.${rollout}`)}
          </WalletBadge>
        ) : null}
        {reviews.length ? <WalletBadge tone="warning">{t("binancePay.owner.reviews")} {reviews.length}</WalletBadge> : null}
        <Button size="sm" variant="ghost" className="ml-auto h-9" isDisabled={!!busy} onPress={() => { void load().catch((cause) => setError(binanceOwnerError(t, cause))); }}>
          <RefreshCw className="size-4" aria-hidden="true" />{t("binancePay.owner.refresh")}
        </Button>
      </header>

      <div id={bodyId} hidden={!open} className="grid min-w-0 gap-5 border-t border-border px-4 py-4 sm:px-5">
        <div className="grid gap-2">
          <p className="text-sm leading-6 text-slate-600">{t("binancePay.owner.intro")}</p>
          <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">{t("binancePay.owner.risk")}</p>
          {summary && !channel ? <p className="text-xs text-slate-500">{t("binancePay.owner.channelMissing")}</p>
            : rollout === "off" ? <p className="text-xs text-slate-500">{t("binancePay.owner.channelOff")}</p> : null}
        </div>
        {!summary && !error ? <p role="status" className="text-sm text-slate-500">{t("common.loading")}</p> : null}
        {error && !dialog && !confirm ? <Alert status="danger" role="alert">{error}</Alert> : null}
        {notice ? <Alert status="success" role="status">{notice}</Alert> : null}

        {summary && channelRow ? (
          <section className="grid min-w-0 gap-2" aria-labelledby={channelId}>
            <h4 id={channelId} className={HEADING}>{t("binancePay.owner.channel")}</h4>
            <div className="grid min-w-0 gap-3 rounded-lg border border-border bg-card p-4">
              <div className="grid min-w-0 gap-1 text-sm">
                {channelRow.settings ? <>
                  <p>{t("settings.wallet.creditRange", { range: channelCreditRange(channelRow.settings, t).text })}</p>
                  <p className="text-xs text-slate-500">{t("binancePay.owner.channelRule")}</p>
                </> : null}
                {channelRow.rolloutState === "canary" ? <p className="text-xs text-sky-800">{t("settings.marketFinance.channel.canaryNote")}</p> : null}
                {channelRow.unresolvedTopups > 0 ? <p className="text-xs">{t("settings.marketFinance.unresolvedTopups", { count: channelRow.unresolvedTopups })}</p> : null}
              </div>
              {canEdit ? (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant={channelRow.enabled || !accounts.length ? "outline" : "primary"} className="h-9" isDisabled={!!busy}
                    onPress={() => toggleChannel(channelRow)}>
                    {busy === "channel" ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                      : channelRow.enabled ? <Pause className="size-4" aria-hidden="true" /> : <Play className="size-4" aria-hidden="true" />}
                    {t(channelRow.enabled ? "settings.marketFinance.stopChannel" : "settings.marketFinance.startChannel")}
                  </Button>
                  {channelRow.settings ? (
                    <Button size="sm" variant="outline" className="h-9" isDisabled={!!busy} onPress={() => { setError(""); setSettingsOpen(true); }}>
                      <SlidersHorizontal className="size-4" aria-hidden="true" />{t("settings.marketFinance.channel.settings")}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </section>
        ) : null}

        {summary ? <>
          {reviews.length ? (
            <section className="grid min-w-0 gap-2" aria-labelledby={reviewsId}>
              <h4 id={reviewsId} className={cn(HEADING, "text-amber-700")}>
                {t("binancePay.owner.reviews")}<span className="ml-1.5 tabular-nums text-amber-600">{reviews.length}</span>
              </h4>
              <ul className="grid min-w-0 gap-2">
                {reviews.map((review) => (
                  <ReviewItem key={review.orderId} review={review} disabled={disabled}
                    onCredit={(transfer) => setConfirm({ kind: "credit", review, transfer })}
                    onDismiss={() => setConfirm({ kind: "dismiss", review })} />
                ))}
              </ul>
            </section>
          ) : null}

          <section className="grid min-w-0 gap-2" aria-labelledby={accountsId}>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h4 id={accountsId} className={HEADING}>
                {t("binancePay.owner.accounts")}{accounts.length ? <span className={COUNT}>{accounts.length}</span> : null}
              </h4>
              {canEdit ? (
                <div className="ml-auto shrink-0">
                  <Button size="sm" variant={accounts.length ? "outline" : "primary"} className="h-9 shrink-0" isDisabled={!!busy} onPress={() => openDialog({ kind: "add" })}>
                    <Plus className="size-4" aria-hidden="true" />{t("binancePay.owner.add")}
                  </Button>
                </div>
              ) : null}
            </div>
            {accounts.length ? (
              <ul className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
                {accounts.map((account) => (
                  <AccountCard key={account.id} account={account} canEdit={canEdit} busy={busy}
                    onEdit={() => openDialog({ kind: "edit", account })}
                    onCredentials={() => openDialog({ kind: "credentials", account })}
                    onVerify={() => void perform(`verify:${account.id}`, () => verifyBinancePayAccount(account.id), t("binancePay.owner.verified"))}
                    onStatus={() => void perform(`status:${account.id}`, () => setBinancePayAccountStatus(account.id, account.status === "enabled" ? "disabled" : "enabled", account.version))}
                    onArchive={() => setConfirm({ kind: "archive", account })} />
                ))}
              </ul>
            ) : (
              <div className="rounded-md border border-dashed border-slate-200 px-4 py-10 text-center text-sm text-slate-500">
                {t("binancePay.owner.empty")}
                <p className="mt-1 text-xs text-slate-400">{t("binancePay.owner.emptyHint")}</p>
              </div>
            )}
          </section>

          {unmatched.length ? (
            <section className="grid min-w-0 gap-2 border-t border-slate-200 pt-5" aria-labelledby={unmatchedId}>
              <h4 id={unmatchedId} className={HEADING}>
                {t("binancePay.owner.unmatched")}<span className={COUNT}>{unmatched.length}</span>
              </h4>
              <p className="text-xs text-slate-500">{t("binancePay.owner.unmatchedHint")}</p>
              <ul className="grid min-w-0 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
                {unmatched.map((transfer) => (
                  <li key={`${transfer.accountId}:${transfer.transferId}`} className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <span className="grid min-w-0 text-sm">
                      <span className="truncate tabular-nums text-slate-900">
                        {t("binancePay.owner.transfer", { amount: transfer.amount, currency: transfer.currency, id: transfer.transferId, time: ownerDateText(transfer.transactionTime ?? transfer.firstSeenAt, locale) })}
                      </span>
                      <span className="truncate text-xs text-slate-500">
                        {transfer.accountLabel}{transfer.reviewReason ? ` · ${codeLabel(t, "binancePay.reason.", transfer.reviewReason)}` : ""}
                      </span>
                    </span>
                    {canEdit ? <Button size="sm" variant="outline" className="h-9 shrink-0" isDisabled={disabled} onPress={() => setConfirm({ kind: "ignore", transfer })}>{t("binancePay.owner.ignore")}</Button> : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </> : null}
      </div>

      <Modal.Backdrop isOpen={!!dialog} onOpenChange={(next) => { if (!next) closeDialog(); }}>
        <Modal.Container placement="center">
          <Modal.Dialog className={OWNER_DIALOG_CLASS}>
            <Modal.CloseTrigger isDisabled={!!busy} />
            <Modal.Header>
              <Modal.Heading>{dialog ? t(`binancePay.owner.dialog.${dialog.kind}`) : null}</Modal.Heading>
            </Modal.Header>
            {dialog && errors ? (
              <form onSubmit={(event) => void submitDialog(event)} noValidate>
                <Modal.Body className="grid max-h-[65vh] gap-4 overflow-y-auto text-sm">
                  {dialog.kind !== "add" ? <p className="font-medium">{dialog.account.label} · UID {dialog.account.binanceUid}</p> : null}
                  {dialog.kind !== "credentials" ? (
                    <OwnerField label={t("binancePay.owner.field.label")} help={t("binancePay.owner.field.labelHelp")} value={draft.label} maxLength={40}
                      invalid={!!draft.label && errors.label} onChange={(event) => setDraft({ ...draft, label: event.target.value })} autoFocus />
                  ) : null}
                  {dialog.kind !== "edit" ? <>
                    <OwnerField label={t("binancePay.owner.field.apiKey")} value={draft.apiKey} maxLength={128} invalid={!!draft.apiKey && errors.apiKey}
                      help={dialog.kind === "credentials" ? t("binancePay.owner.field.keepBlank") : undefined}
                      onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })} autoFocus={dialog.kind === "credentials"} />
                    <OwnerField label={t("binancePay.owner.field.apiSecret")} type="text" autoCapitalize="none" autoCorrect="off" value={draft.apiSecret} maxLength={128}
                      invalid={!!draft.apiSecret && errors.apiSecret} help={t("binancePay.owner.field.keyHelp")}
                      onChange={(event) => setDraft({ ...draft, apiSecret: event.target.value })} />
                    <OwnerField label={t("binancePay.owner.field.proxy")} type="text" autoCapitalize="none" autoCorrect="off" value={draft.proxyUrl} maxLength={512}
                      placeholder="socks5h://user:pass@host:1080" invalid={!!draft.proxyUrl && errors.proxyUrl}
                      help={dialog.kind === "credentials" ? `${t("binancePay.owner.field.proxyHelp")} ${t("binancePay.owner.field.keepBlank")}` : t("binancePay.owner.field.proxyHelp")}
                      onChange={(event) => setDraft({ ...draft, proxyUrl: event.target.value })} />
                  </> : null}
                  {dialog.kind === "add" ? (
                    <>
                      <details className="min-w-0">
                        <summary className="w-fit cursor-pointer rounded px-1 font-medium focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring">
                          {t("binancePay.owner.curlTest")}
                        </summary>
                        <div className="mt-2 grid min-w-0 gap-2">
                          <p className="text-xs text-muted-foreground">
                            {t(testCurl ? "binancePay.owner.curlTestReady" : "binancePay.owner.curlTestIncomplete")}
                          </p>
                          {testCurl ? (
                            <CopyableCodeField label="Bash" value={testCurl} copyLabel={t("common.copy")} copiedLabel={t("clientMarket.copied")} />
                          ) : null}
                        </div>
                      </details>
                      <OwnerField label={t("binancePay.owner.field.expectedUid")} help={t("binancePay.owner.field.expectedUidHelp")} inputMode="numeric" value={draft.expectedUid}
                        maxLength={20} invalid={errors.expectedUid} onChange={(event) => setDraft({ ...draft, expectedUid: event.target.value })} />
                    </>
                  ) : null}
                  {dialog.kind !== "credentials" ? <>
                    <ReceiveLinkField value={draft.receiveLink} invalid={errors.receiveLink} disabled={!!busy}
                      onChange={(receiveLink) => setDraft((current) => ({ ...current, receiveLink }))} />
                    <OwnerField label={t("binancePay.owner.field.email")} type="email" value={draft.receiveEmail} maxLength={254}
                      invalid={errors.receiveEmail} onChange={(event) => setDraft({ ...draft, receiveEmail: event.target.value })} />
                  </> : null}
                  {dialog.kind !== "edit" ? <p className="text-xs text-slate-500">{t("binancePay.owner.credentialsNote")}</p> : null}
                  {dialogError ? <Alert status="danger" role="alert">{dialogError}</Alert> : null}
                </Modal.Body>
                <Modal.Footer>
                  <Button type="button" variant="outline" className="min-h-11" isDisabled={!!busy} onPress={closeDialog}>{t("common.cancel")}</Button>
                  <Button type="submit" variant="primary" className="min-h-11" isDisabled={!!busy || !dialogValid}>
                    {busy === "dialog" ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
                    {dialog.kind === "edit" ? t("common.save") : t("binancePay.owner.verify")}
                  </Button>
                </Modal.Footer>
              </form>
            ) : null}
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>

      <ConfirmAlertDialog
        open={!!confirm}
        busy={busy === "confirm"}
        title={confirm ? t(confirm.kind === "archive" ? "binancePay.owner.archiveTitle" : confirm.kind === "credit" ? "binancePay.owner.creditTitle" : confirm.kind === "dismiss" ? "binancePay.owner.dismissTitle" : "binancePay.owner.ignoreTitle") : ""}
        description={<>
          {confirm ? t(confirm.kind === "archive" ? "binancePay.owner.archiveBody" : confirm.kind === "dismiss" ? "binancePay.owner.dismissBody" : confirm.kind === "ignore" ? "binancePay.owner.ignoreBody" : "binancePay.owner.creditBody",
            confirm.kind === "credit" ? { id: confirm.transfer.transferId } : undefined) : null}
          {error && confirm ? <span role="alert" className="mt-2 block text-destructive">{error}</span> : null}
        </>}
        confirmLabel={confirm ? t(confirm.kind === "archive" ? "binancePay.owner.archive" : confirm.kind === "credit" ? "binancePay.owner.credit" : confirm.kind === "dismiss" ? "binancePay.owner.dismiss" : "binancePay.owner.ignore") : ""}
        cancelLabel={t("common.cancel")}
        onConfirm={() => void runConfirm()}
        onOpenChange={(next) => { if (!next && !busy) { setConfirm(null); setError(""); } }}
      />

      {/* Bounds and fees only: Binance Pay has no order mode or rails to pick. */}
      <MarketChannelSettingsDialog channel={settingsOpen ? channelRow : null} onClose={() => setSettingsOpen(false)}
        onSaved={async () => {
          setNotice(t("settings.marketFinance.channel.settingsSaved"));
          await load().catch((cause) => setError(binanceOwnerError(t, cause)));
        }}
        onConflict={async () => {
          setSettingsOpen(false);
          setNotice("");
          try { await load(); setError(t("settings.marketFinance.versionChanged")); }
          catch (cause) { setError(binanceOwnerError(t, cause)); }
        }} />
    </section>
  );
}

type LinkReadState = { kind: "idle" | "reading" | "read" } | { kind: "error"; message: string };

/**
 * The receive link behind the account's Binance Pay QR code. The Owner can
 * type it, or upload or paste a screenshot of Binance App → Pay → Receive and
 * let the browser read the code; the image never leaves the page.
 */
function ReceiveLinkField({ value, invalid, disabled, onChange }: {
  value: string;
  invalid: boolean;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useLocaleText();
  const [read, setRead] = React.useState<LinkReadState>({ kind: "idle" });
  const fileRef = React.useRef<HTMLInputElement>(null);
  const inputId = React.useId();
  const helpId = `${inputId}-help`;
  const statusId = `${inputId}-status`;
  const reading = read.kind === "reading";

  const readImage = async (file: Blob) => {
    setRead({ kind: "reading" });
    try {
      const text = (await decodeQrImage(file))?.trim();
      if (!text) {
        setRead({ kind: "error", message: t("binancePay.owner.link.noQr") });
      } else if (!isBinanceReceiveLink(text)) {
        setRead({ kind: "error", message: t("binancePay.owner.link.notBinance", { value: text.length > 80 ? `${text.slice(0, 80)}…` : text }) });
      } else {
        onChange(text);
        setRead({ kind: "read" });
      }
    } catch {
      setRead({ kind: "error", message: t("binancePay.owner.link.unreadable") });
    }
  };

  const onPaste = (event: React.ClipboardEvent<HTMLInputElement>) => {
    const image = Array.from(event.clipboardData.files).find((file) => file.type.startsWith("image/"));
    if (!image) return;
    event.preventDefault();
    void readImage(image);
  };

  const link = value.trim();
  return (
    <div className="grid min-w-0 gap-1 text-sm">
      <label htmlFor={inputId} className="font-medium">{t("binancePay.owner.field.link")}</label>
      <div className="flex min-w-0 gap-2">
        <input
          id={inputId}
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          maxLength={512}
          placeholder="https://app.binance.com/qr/…"
          value={value}
          disabled={disabled || reading}
          aria-invalid={invalid || undefined}
          aria-describedby={`${helpId} ${statusId}`}
          onChange={(event) => { onChange(event.target.value); setRead({ kind: "idle" }); }}
          onPaste={onPaste}
          className={cn(WALLET_INPUT, "flex-1")}
        />
        <Button type="button" variant="outline" className="min-h-11 shrink-0" isDisabled={disabled || reading} onPress={() => fileRef.current?.click()}>
          {reading ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <ImageUp className="size-4" aria-hidden="true" />}
          <span className="hidden sm:inline">{t("binancePay.owner.link.upload")}</span>
          <span className="sr-only sm:hidden">{t("binancePay.owner.link.upload")}</span>
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          tabIndex={-1}
          aria-hidden="true"
          className="sr-only"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void readImage(file);
          }}
        />
      </div>
      <span id={helpId} className={cn("text-xs", invalid ? "text-destructive" : "text-muted-foreground")}>
        {t(invalid ? "binancePay.owner.link.invalid" : "binancePay.owner.field.linkHelp")}
      </span>
      <span id={statusId} role={read.kind === "error" ? "alert" : "status"} className={cn("text-xs empty:hidden", read.kind === "error" ? "text-destructive" : "text-emerald-700")}>
        {read.kind === "reading" ? t("binancePay.owner.link.reading") : read.kind === "read" ? t("binancePay.owner.link.read") : read.kind === "error" ? read.message : ""}
      </span>
      {link && !invalid ? (
        <div className="mt-1 flex min-w-0 items-center gap-3 rounded-lg border border-slate-300 bg-slate-50 p-3">
          <span className="shrink-0 rounded-lg border border-slate-300 bg-white p-1.5">
            <QrCodeSvg value={link} label={t("binancePay.owner.link.preview")} size={88} />
          </span>
          <span className="grid min-w-0 gap-0.5">
            <span className="text-xs font-medium text-slate-900">{t("binancePay.owner.link.preview")}</span>
            <span className="break-all font-mono text-xs text-slate-500">{link}</span>
          </span>
        </div>
      ) : null}
    </div>
  );
}

function AccountCard({ account, canEdit, busy, onEdit, onCredentials, onVerify, onStatus, onArchive }: {
  account: BinancePayAccount;
  canEdit: boolean;
  busy: string;
  onEdit: () => void;
  onCredentials: () => void;
  onVerify: () => void;
  onStatus: () => void;
  onArchive: () => void;
}) {
  const { t, locale } = useLocaleText();
  const paused = account.status === "disabled";
  const healthTone = account.health === "healthy" ? "success" : account.health === "degraded" ? "warning" : "danger";
  return (
    <li className={cn("grid min-w-0 content-start gap-3 rounded-lg border border-border bg-card p-4", paused && "bg-slate-50")}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-900">{account.label}</p>
        <WalletBadge tone={paused ? "neutral" : "success"} pulse={!paused && account.health === "healthy"}>{t(`binancePay.owner.status.${account.status}`)}</WalletBadge>
        {account.health !== "healthy" || paused ? <WalletBadge tone={healthTone}>{t(`binancePay.owner.health.${account.health}`)}</WalletBadge> : null}
      </div>
      <div className="grid min-w-0 gap-1 text-xs text-slate-600">
        <p className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 font-mono tabular-nums">
          <span>{t("binancePay.owner.uid", { uid: account.binanceUid })}</span>
          <span>{t("binancePay.owner.keyHint", { hint: account.apiKeyHint })}</span>
          <span className="min-w-0 break-all">{t("binancePay.owner.proxyHint", { hint: account.proxyHint })}</span>
        </p>
        <p>
          {account.lastPollOkAt ? t("binancePay.owner.lastPoll", { time: ownerDateText(account.lastPollOkAt, locale) }) : t("binancePay.owner.neverPolled")}
          {account.coveredThrough ? <> · {t("binancePay.owner.coveredThrough", { time: ownerDateText(account.coveredThrough, locale) })}</> : null}
        </p>
        <p className="tabular-nums">
          {t("binancePay.owner.load", { orders: account.openOrders, slots: account.heldSlots })}
          {" · "}
          {t("binancePay.owner.today", { count: account.todayCreditedCount, amount: formatMinorUsd(account.todayCreditedMinor) })}
        </p>
        {account.lastErrorCode ? (
          <p className={account.health === "healthy" ? "text-slate-500" : "text-rose-700"}>
            {t("binancePay.owner.lastError", { code: codeLabel(t, "binancePay.verify.", account.lastErrorCode), time: ownerDateText(account.lastErrorAt, locale) })}
          </p>
        ) : null}
      </div>
      {!account.receiveLink ? (
        <p className="flex min-w-0 items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">
          <QrCode className="mt-0.5 size-3.5 shrink-0 text-amber-600" aria-hidden="true" />
          <span className="min-w-0">{t(canEdit ? "binancePay.owner.noLinkEdit" : "binancePay.owner.noLink")}</span>
        </p>
      ) : null}
      {canEdit ? (
        <div className="flex min-w-0 flex-wrap gap-2">
          <Button size="sm" variant="outline" className="h-9" isDisabled={!!busy} onPress={onVerify}>
            {busy === `verify:${account.id}` ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <ShieldCheck className="size-4" aria-hidden="true" />}
            {t("binancePay.owner.verify")}
          </Button>
          <Button size="sm" variant="outline" className="h-9" isDisabled={!!busy} onPress={onStatus}>
            {paused ? <Play className="size-4" aria-hidden="true" /> : <Pause className="size-4" aria-hidden="true" />}
            {t(paused ? "binancePay.owner.resume" : "binancePay.owner.pause")}
          </Button>
          <Button size="sm" variant="ghost" className="h-9" isDisabled={!!busy} onPress={onEdit}>
            <Pencil className="size-4" aria-hidden="true" />{t("binancePay.owner.edit")}
          </Button>
          <Button size="sm" variant="ghost" className="h-9" isDisabled={!!busy} onPress={onCredentials}>
            <KeyRound className="size-4" aria-hidden="true" />{t("binancePay.owner.credentials")}
          </Button>
          {paused ? <Button size="sm" variant="ghost" className="h-9" isDisabled={!!busy || account.openOrders > 0 || account.heldSlots > 0} onPress={onArchive}>{t("binancePay.owner.archive")}</Button> : null}
        </div>
      ) : null}
    </li>
  );
}

function ReviewItem({ review, disabled, onCredit, onDismiss }: {
  review: BinancePayReview;
  disabled: boolean;
  onCredit: (transfer: BinancePayTransfer) => void;
  onDismiss: () => void;
}) {
  const { t, locale } = useLocaleText();
  const creditable = review.transfers.filter((transfer) => transfer.status === "unmatched" || transfer.status === "review");
  return (
    <li className="grid min-w-0 gap-2 rounded-lg border border-amber-200 bg-amber-50/60 p-3">
      <p className="text-sm font-semibold tabular-nums text-slate-900">
        {t("binancePay.owner.reviewOrder", { amount: String(review.amountMinor / 100), currency: review.currency, account: review.accountLabel, time: ownerDateText(review.createdAt, locale) })}
      </p>
      <div className="grid gap-0.5 text-xs text-slate-600">
        {review.reviewReason ? <span>{t("binancePay.owner.reviewReason", { reason: codeLabel(t, "binancePay.reason.", review.reviewReason) })}</span> : null}
        {review.claimedTransferId ? <span className="font-mono tabular-nums">{t("binancePay.owner.claimed", { id: review.claimedTransferId })}</span> : null}
        <span className="font-mono text-slate-500">{review.orderId}</span>
      </div>
      {review.transfers.length ? (
        <ul className="grid min-w-0 gap-1">
          {review.transfers.map((transfer) => (
            <li key={transfer.transferId} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-slate-300 bg-white px-3 py-1.5">
              <span className="grid min-w-0 text-xs">
                <span className="truncate tabular-nums text-slate-900">{t("binancePay.owner.transfer", { amount: transfer.amount, currency: transfer.currency, id: transfer.transferId, time: ownerDateText(transfer.transactionTime ?? transfer.firstSeenAt, locale) })}</span>
                {transfer.reviewReason ? <span className="truncate text-slate-500">{codeLabel(t, "binancePay.reason.", transfer.reviewReason)}</span> : null}
              </span>
              {creditable.includes(transfer) ? (
                <Button size="sm" variant="outline" className="h-9 shrink-0" isDisabled={disabled} onPress={() => onCredit(transfer)}>
                  {t("binancePay.owner.creditWith", { id: transfer.transferId.slice(-6) })}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <div>
        <Button size="sm" variant="ghost" className="h-9" isDisabled={disabled} onPress={onDismiss}>{t("binancePay.owner.dismiss")}</Button>
      </div>
    </li>
  );
}
