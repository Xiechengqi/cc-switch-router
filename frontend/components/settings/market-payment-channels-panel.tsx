"use client";

/* Hallmark · pre-emit critique: P4 H4 E4 S5 R4 V4 */
/* Hallmark · component: finance settings panel · genre: modern-minimal · theme: existing Router system
 * states: default · hover · focus · active · disabled · loading · error · success
 * contrast: inherited Router tokens
 */

import * as React from "react";
import { ChevronRight, KeyRound, Loader2, RefreshCw, SlidersHorizontal } from "lucide-react";
import { Alert, Button, Modal } from "@heroui/react";
import { InfoHint } from "@/components/common/info-hint";
import { ConfirmAlertDialog } from "@/components/common/confirm-alert-dialog";
import { CompactSelect } from "@/components/common/compact-select";
import { CopyableCodeField } from "@/components/common/copyable-code-field";
import { WalletBadge } from "@/components/market/wallet-primitives";
import { MarketChannelSettingsDialog, channelCreditRange, channelSettingsSummary } from "@/components/settings/market-channel-settings-dialog";
import type { useFinanceReadiness } from "./official-topup-settings";
import { formatMinorUsd } from "@/lib/market-wallet-money";
import { paymentTokenLabel } from "@/lib/market-payment-tokens";
import { ownerDateText, ownerErrorText } from "@/components/settings/market-finance-shared";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  createMarketPaymentChannel,
  getMarketPaymentChannels,
  setMarketPaymentChannelEnabled,
  setMarketPaymentChannelArchived,
  updateMarketPaymentChannelDetails,
  verifyMarketPaymentChannelApi,
  rotateMarketPaymentChannelApi,
  rotateMarketPaymentChannelWebhook,
  rewrapMarketPaymentChannelSecrets,
  type MarketPaymentChannel,
} from "@/lib/market-wallet-api";

type FormState = {
  displayName: string;
  sortOrder: string;
  apiKeyId: string;
  apiSecret: string;
  webhookSecret: string;
  webhookMode: "signed" | "poll_only";
  emergencyRevokePrevious: boolean;
};

type FormKind = "create" | "details" | "api" | "webhook" | "archive";
/** Create lives inline in the card; every other change is a dialog on one channel. */
type DialogState = { kind: Exclude<FormKind, "create">; channel: MarketPaymentChannel };

const EMPTY_FORM: FormState = {
  displayName: "DujiaoPay",
  sortOrder: "0",
  apiKeyId: "",
  apiSecret: "",
  webhookSecret: "",
  webhookMode: "signed",
  emergencyRevokePrevious: false,
};

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function formValid(kind: FormKind, form: FormState, channel?: MarketPaymentChannel) {
  if (kind === "archive") return true;
  return (kind !== "create" && kind !== "details" || (!!form.displayName.trim() && Number.isSafeInteger(Number(form.sortOrder))))
    && (kind !== "create" && kind !== "api" || (!!form.apiKeyId.trim() && form.apiSecret.length >= 16))
    && (kind !== "create" && kind !== "webhook" || form.webhookMode === "poll_only" || form.webhookSecret.length >= 16)
    && !(kind === "webhook" && channel?.webhookMode === "poll_only" && form.webhookMode === "poll_only");
}

export function MarketPaymentChannelsPanel({ canEdit, active, source }: { canEdit: boolean; active: boolean; source: ReturnType<typeof useFinanceReadiness> }) {
  const { locale, t } = useLocaleText();
  const webhookUrl = source.readiness?.webhookUrl;
  const [channels, setChannels] = React.useState<MarketPaymentChannel[]>([]);
  const [settingsChannel, setSettingsChannel] = React.useState<MarketPaymentChannel | null>(null);
  const [rewrapOpen, setRewrapOpen] = React.useState(false);
  const [notice, setNotice] = React.useState("");
  const loadVersion = React.useRef(0);
  const [form, setForm] = React.useState<FormState>(EMPTY_FORM);
  const [dialog, setDialog] = React.useState<DialogState | null>(null);
  const [draft, setDraft] = React.useState<FormState>(EMPTY_FORM);
  const [open, setOpen] = React.useState(true);
  const headingId = React.useId();
  const bodyId = React.useId();
  const [showArchived, setShowArchived] = React.useState(false);
  const [manageChannelId, setManageChannelId] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState("");
  const [error, setError] = React.useState("");
  const [loaded, setLoaded] = React.useState(false);
  const busyRef = React.useRef(false);

  const reloadChannels = React.useCallback(async () => {
    const version = ++loadVersion.current;
    const nextChannels = await getMarketPaymentChannels();
    if (version !== loadVersion.current) return;
    setChannels(nextChannels);
    setLoaded(true);
    setError("");
  }, []);

  React.useEffect(() => {
    if (!active) return;
    let current = true;
    reloadChannels().catch(cause => { if (current) setError(message(cause)); });
    return () => { current = false; loadVersion.current++; };
  }, [active, reloadChannels]);

  React.useEffect(() => {
    if (!active) { setDialog(null); setForm(EMPTY_FORM); setDraft(EMPTY_FORM); setSettingsChannel(null); setRewrapOpen(false); }
  }, [active]);

  const perform = async (name: string, action: () => Promise<unknown>) => {
    if (busyRef.current || !canEdit) return;
    busyRef.current = true;
    setBusy(name);
    setError("");
    setNotice("");
    try {
      await action();
      await reloadChannels();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409 && cause.message.includes("version changed")) {
        await reloadChannels().catch(() => {});
        setDialog(null);
        setForm(EMPTY_FORM);
        setError(t("settings.marketFinance.versionChanged"));
      } else if (cause instanceof ApiError && cause.status === 409 && cause.message.includes("has not passed verification")) {
        setError(t("settings.marketFinance.channelNeedsVerification"));
      } else if (cause instanceof ApiError && cause.code === "MARKET_PAYMENT_METHOD_CHANNEL_ACTIVE") {
        const method = cause.details?.method;
        setError(t("settings.marketPaymentChannels.methodActive", {
          method: method === "crypto" || method === "binance_pay" ? t(`marketWallet.topupMethod.${method}`) : String(method ?? ""),
          channel: String(cause.details?.displayName ?? cause.details?.channelId ?? ""),
        }));
      } else {
        setError(ownerErrorText(t, cause));
      }
    } finally {
      busyRef.current = false;
      setBusy("");
    }
  };

  const confirmRewrap = () => void perform("rewrap", async () => {
    const result = await rewrapMarketPaymentChannelSecrets();
    setRewrapOpen(false);
    setNotice(t("settings.marketFinance.rewrap.done", { count: result.rewrapped, version: result.keyVersion }));
  }).finally(() => setRewrapOpen(false));

  const openDialog = (kind: DialogState["kind"], channel: MarketPaymentChannel) => {
    setError("");
    setDialog({ kind, channel });
    setForm({
      ...EMPTY_FORM,
      displayName: channel.displayName,
      sortOrder: String(channel.sortOrder),
      webhookMode: kind === "webhook" ? "signed" : channel.webhookMode ?? "signed",
    });
  };

  const closeDialog = () => {
    setDialog(null);
    setForm(EMPTY_FORM);
    setError("");
  };

  const submitDialog = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!dialog) return;
    const channel = dialog.channel;
    await perform(dialog.kind, async () => {
      if (dialog.kind === "details") {
        await updateMarketPaymentChannelDetails(channel.id, {
          displayName: form.displayName.trim(), sortOrder: Number(form.sortOrder), expectedVersion: channel.version,
        });
      } else if (dialog.kind === "api") {
        await rotateMarketPaymentChannelApi(channel.id, {
          apiKeyId: form.apiKeyId.trim(), apiSecret: form.apiSecret, expectedVersion: channel.version,
        });
      } else if (dialog.kind === "webhook") {
        await rotateMarketPaymentChannelWebhook(channel.id, {
          webhookMode: form.webhookMode,
          webhookSecret: form.webhookMode === "signed" ? form.webhookSecret : undefined,
          emergencyRevokePrevious: form.emergencyRevokePrevious,
          expectedVersion: channel.version,
        });
      } else {
        await setMarketPaymentChannelArchived(channel.id, !channel.archivedAt, channel.version);
      }
      closeDialog();
    });
  };

  const submitCreate = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    await perform("create", async () => {
      await createMarketPaymentChannel({
        displayName: draft.displayName.trim(), sortOrder: channels.length,
        apiKeyId: draft.apiKeyId.trim(), apiSecret: draft.apiSecret,
        webhookSecret: draft.webhookMode === "signed" ? draft.webhookSecret : undefined,
        webhookMode: draft.webhookMode, allowedMethods: [],
      });
      setDraft(EMPTY_FORM);
    });
  };

  const activeChannels = channels.filter((channel) => !channel.archivedAt);
  const archivedChannels = channels.filter((channel) => !!channel.archivedAt);
  const dialogValid = !!dialog && formValid(dialog.kind, form, dialog.channel);
  const lead = activeChannels[0];
  const leadRollout = lead ? lead.rolloutState ?? (lead.enabled ? "live" : "off") : null;
  // Only one channel can take orders per method, so the add form only appears while nothing is active.
  // The Binance Pay channel is its own method, created by its own panel.
  const showCreate = canEdit && loaded && !activeChannels.some((channel) => channel.gatewayKind !== "binance_pay");

  return (
    <section className="min-w-0 rounded-lg border border-border" aria-labelledby={headingId}>
      <header className="flex min-w-0 flex-wrap items-center gap-2 px-4 py-2 sm:px-5">
        <h3 id={headingId} className="min-w-0">
          <button type="button" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(value => !value)}
            className="-ml-1 flex h-9 min-w-0 items-center gap-2 rounded-md px-1 text-left font-semibold transition-colors hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            <ChevronRight className={cn("size-4 shrink-0 text-slate-400 transition-transform duration-200", open && "rotate-90")} aria-hidden="true" />
            <span className="truncate">{t("settings.marketFinance.channels")}</span>
          </button>
        </h3>
        {loaded ? leadRollout
          ? <WalletBadge tone={leadRollout === "live" ? "success" : leadRollout === "canary" ? "accent" : "neutral"} pulse={leadRollout === "canary"}>{t(`settings.marketFinance.channel.rollout.${leadRollout}`)}</WalletBadge>
          : <span className="text-xs text-slate-500">{t("settings.marketFinance.channelsNotSet")}</span> : null}
        <Button size="sm" variant="ghost" className="ml-auto h-9" isDisabled={!!busy} onPress={() => { void Promise.all([reloadChannels(), source.refresh()]).catch(cause => setError(message(cause))); }}><RefreshCw className="size-4" />{t("settings.marketFinance.refresh")}</Button>
      </header>
      <div id={bodyId} hidden={!open} className="grid min-w-0 gap-4 border-t border-border px-4 py-4 sm:px-5">
      {!loaded && !error && <p role="status" className="text-sm text-slate-500">{t("common.loading")}</p>}
      {error && !dialog && !settingsChannel && <Alert status="danger" role="alert">{error}</Alert>}
      {notice && <Alert status="success" role="status">{notice}</Alert>}
      {showCreate ? (
        <form className="grid min-w-0 gap-3" onSubmit={(event) => void submitCreate(event)} aria-label={t("settings.marketFinance.addChannel")}>
          <p className="text-sm text-slate-600">{t(channels.some((channel) => channel.gatewayKind !== "binance_pay") ? "settings.marketFinance.allArchivedCreate" : "settings.marketFinance.createIntro")}</p>
          {webhookUrl && <div className="grid gap-1">
            <CopyableCodeField label={t("settings.marketFinance.webhookUrl")} value={webhookUrl} copyLabel={t("clientMarket.copy")} copiedLabel={t("clientMarket.copied")} />
            <p className="text-xs text-slate-500">{t("settings.marketFinance.webhookUrlNote")}</p>
          </div>}
          <ChannelFields kind="create" form={draft} setForm={setDraft} />
          <div>
            <Button type="submit" size="sm" variant="primary" className="h-9" isDisabled={!!busy || !formValid("create", draft)}>
              {busy === "create" ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
              {t("settings.marketFinance.addChannel")}
            </Button>
          </div>
        </form>
      ) : null}
      <div className="grid min-w-0 gap-3">
        {activeChannels.length ? (
          <ul className="grid gap-3">
            {activeChannels.map((channel) => (
              <li key={channel.id} className="grid min-w-0 gap-3 rounded-lg border border-border bg-card p-4">
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <p className="min-w-0 truncate text-sm font-semibold">{channel.displayName}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    {(() => {
                      const rollout = channel.rolloutState ?? (channel.enabled ? "live" : "off");
                      return <>
                        <WalletBadge tone={rollout === "live" ? "success" : rollout === "canary" ? "accent" : "neutral"} pulse={rollout === "canary"}>
                          {t(`settings.marketFinance.channel.rollout.${rollout}`)}
                        </WalletBadge>
                        {rollout === "canary" ? <InfoHint>{t("settings.marketFinance.channel.canaryNote")}</InfoHint> : null}
                      </>;
                    })()}
                  </div>
                </div>
                {channel.settings && <p className="text-sm text-muted-foreground">{channelSettingsSummary(channel, t)}</p>}
                {channel.gatewayKind === "binance_pay" ? <p className="text-xs text-slate-500">{t("walletError.MARKET_BINANCE_PAY_CHANNEL_MANAGED")}</p> : null}
                {!channel.verified && <p className="text-sm text-amber-800">{t("settings.marketFinance.unverified")}</p>}
                {channel.gatewayKind !== "binance_pay" && (channel.webhookMode === "poll_only" || !channel.webhookVerified) ? <p className="text-sm text-amber-800">{t(channel.webhookMode === "poll_only" ? "settings.marketFinance.webhookMode.poll_only" : "settings.marketFinance.webhookPending")}</p> : null}
                {channel.unresolvedTopups > 0 && <p className="text-xs">{t("settings.marketFinance.unresolvedTopups", { count: channel.unresolvedTopups })}</p>}
                <div className="flex flex-wrap gap-2">
                  {canEdit && <Button size="sm" variant="outline" isDisabled={!!busy || (!channel.enabled && !channel.verified)} onPress={() => void perform(channel.id, () => setMarketPaymentChannelEnabled(channel.id, !channel.enabled, channel.version))}>
                    {channel.enabled ? t("settings.marketFinance.stopChannel") : t("settings.marketFinance.startChannel")}
                  </Button>}
                  {canEdit && channel.settings ? <Button size="sm" variant="outline" isDisabled={!!busy} onPress={() => { setError(""); setSettingsChannel(channel); }}>
                    <SlidersHorizontal className="size-4" aria-hidden="true" />{t("settings.marketFinance.channel.settings")}
                  </Button> : null}
                  <Button size="sm" variant="ghost" aria-expanded={manageChannelId === channel.id} isDisabled={!!busy} onPress={() => setManageChannelId((current) => current === channel.id ? null : channel.id)}>{t(canEdit ? "settings.marketFinance.manageChannel" : "settings.wallet.details")}</Button>
                </div>
                {manageChannelId === channel.id ? <div className="flex flex-wrap gap-2 rounded-md bg-muted/60 p-2">
                  {channel.settings && <div className="grid basis-full gap-1 text-sm">
                    <p>{t("settings.wallet.creditRange", { range: channelCreditRange(channel.settings, t).text })}</p>
                    <p>{t("settings.wallet.gatewayEstimate", { rate: channel.settings.feeRateBps / 100, fixed: formatMinorUsd(channel.settings.fixedFeeMinor) })}</p>
                    {channel.settings.allowedMethods.length > 0 && <p>{channel.settings.allowedMethods.map(id => paymentTokenLabel(id).label).join(" · ")}</p>}
                  </div>}
                  {channel.verified && <span className="text-xs">{t("settings.marketFinance.verified")}</span>}
                  {channel.webhookVerified && <span className="text-xs">{t("settings.marketFinance.webhookVerified")}</span>}
                  {channel.promotedAt && <span className="basis-full text-xs">{t("settings.marketFinance.channel.promotedAt", { time: ownerDateText(channel.promotedAt, locale) })}</span>}
                  <span className="basis-full text-xs">{t("settings.marketFinance.channelCurrentTopups", { count: channel.verifiedLiveTopupsCurrentRevision })}</span>
                  {canEdit && channel.gatewayKind !== "binance_pay" && <>
                  {!channel.verified ? <Button size="sm" variant="ghost" isDisabled={!!busy} onPress={() => void perform(channel.id, () => verifyMarketPaymentChannelApi(channel.id, channel.version))}>{t("settings.marketFinance.reverifyApi")}</Button> : null}
                  <Button size="sm" variant="ghost" isDisabled={!!busy} onPress={() => openDialog("details", channel)}>{t("settings.marketFinance.editDetails")}</Button>
                  <Button size="sm" variant="ghost" isDisabled={!!busy} onPress={() => openDialog("api", channel)}>{t("settings.marketFinance.rotateApi")}</Button>
                  <Button size="sm" variant="ghost" isDisabled={!!busy} onPress={() => openDialog("webhook", channel)}>{t("settings.marketFinance.rotateWebhook")}</Button>
                  <Button size="sm" variant="ghost" isDisabled={!!busy} onPress={() => openDialog("archive", channel)}>{t("settings.marketFinance.archive")}</Button>
                  </>}
                </div> : null}
              </li>
            ))}
          </ul>
        ) : loaded && !canEdit ? <p className="rounded-md border border-dashed border-slate-200 px-4 py-10 text-center text-sm text-slate-500">{t(channels.length ? "settings.marketFinance.allArchived" : "settings.marketFinance.noChannels")}</p> : null}
        {archivedChannels.length ? (
          <div className="grid gap-2">
            <Button size="sm" variant="ghost" className="justify-self-start" onPress={() => setShowArchived((value) => !value)}>
              {t("settings.marketFinance.archivedChannels", { count: archivedChannels.length })}
            </Button>
            {showArchived ? <ul className="grid gap-2">{archivedChannels.map((channel) => (
              <li key={channel.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-4 py-3">
                <div className="min-w-0"><p className="truncate text-sm font-medium">{channel.displayName}</p><p className="text-xs text-muted-foreground">{t("settings.marketFinance.unresolvedTopups", { count: channel.unresolvedTopups })}</p></div>
                {canEdit && <Button size="sm" variant="outline" isDisabled={!!busy} onPress={() => openDialog("archive", channel)}>{t("settings.marketFinance.restore")}</Button>}
              </li>
            ))}</ul> : null}
          </div>
        ) : null}
      </div>

      <details className="rounded-lg border border-border px-4 py-3 text-sm">
        <summary className="cursor-pointer font-medium">{t("settings.wallet.channelMaintenance")}</summary>
        <p className="my-3 text-xs text-muted-foreground">{t("settings.marketPaymentChannels.singleMethod")}</p>
        {source.error && <p role="alert" className="text-sm text-destructive">{source.error}</p>}
        {webhookUrl && <CopyableCodeField label={t("settings.marketFinance.webhookUrl")} value={webhookUrl} copyLabel={t("clientMarket.copy")} copiedLabel={t("clientMarket.copied")} />}
        {canEdit && <Button className="mt-3 h-9" size="sm" variant="outline" isDisabled={!!busy} onPress={() => setRewrapOpen(true)}><KeyRound className="size-4" />{t("settings.marketFinance.rewrap.button")}</Button>}
      </details>
      </div>

      <Modal.Backdrop isOpen={!!dialog} onOpenChange={(open) => { if (!open && !busy) closeDialog(); }}>
        <Modal.Container placement="center">
          <Modal.Dialog className="light w-[min(560px,calc(100vw-2rem))] max-w-none !bg-white !text-slate-900">
            <Modal.CloseTrigger />
            <Modal.Header><Modal.Heading>{dialog ? t(`settings.marketFinance.dialog.${dialog.kind}`) : ""}</Modal.Heading></Modal.Header>
            <form onSubmit={(event) => void submitDialog(event)}>
              <Modal.Body className="grid max-h-[65vh] gap-3 overflow-y-auto">
                {dialog && dialog.kind !== "archive" ? <ChannelFields kind={dialog.kind} form={form} setForm={setForm} channel={dialog.channel} /> : null}
                {dialog?.kind === "api" ? <p className="text-xs text-muted-foreground">{t("settings.marketFinance.apiRotationNote")}</p> : null}
                {dialog?.kind === "archive" ? <p className="text-sm text-muted-foreground">{t(dialog.channel?.archivedAt ? "settings.marketFinance.restoreNote" : "settings.marketFinance.archiveNote", { count: dialog.channel?.unresolvedTopups ?? 0 })}</p> : null}
                {error ? <Alert status="danger" role="alert">{error}</Alert> : null}
              </Modal.Body>
              <Modal.Footer>
                <Button type="button" variant="outline" isDisabled={!!busy} onPress={closeDialog}>{t("common.cancel")}</Button>
                <Button type="submit" isDisabled={!!busy || !dialogValid}>
                  {busy ? <Loader2 className="size-4 animate-spin" /> : null}
                  {t(dialog?.kind === "archive" ? dialog.channel?.archivedAt ? "settings.marketFinance.restore" : "settings.marketFinance.archive" : "common.save")}
                </Button>
              </Modal.Footer>
            </form>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>

      <MarketChannelSettingsDialog channel={settingsChannel} onClose={() => setSettingsChannel(null)}
        onSaved={async () => {
          setNotice(t("settings.marketFinance.channel.settingsSaved"));
          await reloadChannels().catch(cause => setError(message(cause)));
        }}
        onConflict={async () => {
          setSettingsChannel(null);
          setNotice("");
          try { await reloadChannels(); setError(t("settings.marketFinance.versionChanged")); }
          catch (cause) { setError(message(cause)); }
        }} />
      <ConfirmAlertDialog
        open={rewrapOpen}
        title={t("settings.marketFinance.rewrap.title")}
        description={t("settings.marketFinance.rewrap.note")}
        confirmLabel={t("settings.marketFinance.rewrap.button")}
        cancelLabel={t("common.cancel")}
        busy={busy === "rewrap"}
        onConfirm={confirmRewrap}
        onOpenChange={(open) => { if (busy !== "rewrap") setRewrapOpen(open); }}
      />


    </section>
  );
}

function ChannelFields({ kind, form, setForm, channel }: {
  kind: Exclude<FormKind, "archive">;
  form: FormState;
  setForm: React.Dispatch<React.SetStateAction<FormState>>;
  channel?: MarketPaymentChannel;
}) {
  const { t } = useLocaleText();
  const set = (patch: Partial<FormState>) => setForm((current) => ({ ...current, ...patch }));
  return (
    <div className={cn("grid min-w-0 gap-3", kind === "create" && "sm:grid-cols-2")}>
      {kind === "create" || kind === "details" ? <>
        <Field label={t("settings.marketFinance.displayName")} value={form.displayName} onChange={(value) => set({ displayName: value })} maxLength={80} required />
        {kind === "details" && <Field label={t("settings.marketFinance.sortOrder")} value={form.sortOrder} onChange={(value) => set({ sortOrder: value })} type="number" required />}
      </> : null}
      {kind === "create" || kind === "api" ? <>
        <Field label={t("settings.marketFinance.keyId")} value={form.apiKeyId} onChange={(value) => set({ apiKeyId: value })} maxLength={200} required />
        <Field label={t("settings.marketFinance.apiSecret")} value={form.apiSecret} onChange={(value) => set({ apiSecret: value })}
          autoCapitalize="none" autoCorrect="off" spellCheck={false} minLength={16} maxLength={4096} required />
      </> : null}
      {kind === "create" || kind === "webhook" ? <>
        <div className="grid min-w-0 gap-1 text-sm font-medium"><span>{t("settings.marketFinance.webhookMode")}</span>
          <CompactSelect ariaLabel={t("settings.marketFinance.webhookMode")} className="w-full" triggerClassName="h-9" value={form.webhookMode} onChange={value => set({ webhookMode: value as FormState["webhookMode"], webhookSecret: "" })}
            options={[{ value: "signed", label: t("settings.marketFinance.webhookMode.signed") }, { value: "poll_only", label: t("settings.marketFinance.webhookMode.poll_only") }]} />
        </div>
        {form.webhookMode === "signed" ? <Field label={t("settings.marketFinance.webhookSecret")} value={form.webhookSecret} onChange={(value) => set({ webhookSecret: value })}
          autoCapitalize="none" autoCorrect="off" spellCheck={false} minLength={16} maxLength={4096} required /> : null}
        <p className="text-xs text-muted-foreground sm:col-span-full">{t(form.webhookMode === "signed" ? "settings.marketFinance.signedNote" : "settings.marketFinance.pollOnlyNote")}</p>
        {kind === "webhook" && channel?.webhookMode === "signed" && form.webhookMode === "signed" ? <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={form.emergencyRevokePrevious} onChange={(event) => set({ emergencyRevokePrevious: event.target.checked })} />{t("settings.marketFinance.emergencyRevoke")}</label> : null}
      </> : null}
    </div>
  );
}

function Field({ label, value, onChange, type = "text", ...input }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "number";
} & Pick<React.InputHTMLAttributes<HTMLInputElement>, "minLength" | "maxLength" | "required" | "autoCapitalize" | "autoCorrect" | "spellCheck">) {
  return (
    <label className="grid min-w-0 gap-1 text-sm font-medium">
      <span>{label}</span>
      <input
        className="h-9 min-w-0 rounded-md border border-input bg-background px-3 text-sm outline-2 outline-transparent focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        type={type}
        autoComplete="off"
        {...input}
      />
    </label>
  );
}
