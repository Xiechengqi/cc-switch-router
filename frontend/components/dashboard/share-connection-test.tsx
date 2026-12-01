"use client";

import * as React from "react";
import { Button, Checkbox } from "@heroui/react";
import { Check, ChevronDown, Copy, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { CompactSelect } from "@/components/common/compact-select";
import { ConfirmAlertDialog } from "@/components/common/confirm-alert-dialog";
import { ShareAppLogo } from "@/components/dashboard/share-app-logo";
import { useDashboardData } from "@/components/dashboard/dashboard-data";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { recoverShareAccountRateLimit, refreshShareUsage, testShareConnection } from "@/lib/api";
import { SHARE_APP_LABELS } from "@/lib/share-app";
import { buildShareProbeCurl } from "@/lib/share-model-probe";
import { loadZenCliCatalog, zenClaudeCodeCommand, zenCodexCliCommand, ZenCliCatalogError, type ZenCliApp, type ZenCliCatalog } from "@/lib/zen-cli";
import { openShareLocalTest, SHARE_LOCAL_TEST_ORIGIN, shareLocalTestUnavailable } from "@/lib/share-local-test";
import { forgetShareLocalTestConsent, hasShareLocalTestConsent, rememberShareLocalTestConsent } from "@/lib/share-local-test-consent";
import type {
  ShareConnectionTestResponse,
  ShareUpstreamProvider,
  ShareView,
} from "@/lib/types";

type TFn = ReturnType<typeof useLocaleText>["t"];
type TestApp = "claude" | "codex" | "gemini";
type TestOperation = "text" | "image_generation" | "image_edit" | "video_generation";

function runtimeForApp(share: ShareView, app: TestApp) {
  return share.appRuntimes?.[app];
}

function ZenCliSetup({ app, baseUrl, apiToken, shareId, providerId, isCurrentActor, t }: {
  app: ZenCliApp;
  baseUrl: string;
  apiToken: string;
  shareId: string;
  providerId: string;
  isCurrentActor: () => boolean;
  t: TFn;
}) {
  const [catalog, setCatalog] = React.useState<ZenCliCatalog>();
  const text = app === "claude" ? "dashboard.connectDialog.zenClaude" : "dashboard.connectDialog.zenCodex";
  const command = app === "claude" ? zenClaudeCodeCommand : zenCodexCliCommand;
  const [state, setState] = React.useState<"idle" | "loading" | "ready" | "error" | ZenCliCatalogError["reason"]>("idle");
  const [selectedId, setSelectedId] = React.useState("");
  const request = React.useRef<AbortController | undefined>(undefined);
  React.useEffect(() => () => request.current?.abort(), []);

  const load = async () => {
    if (!isCurrentActor() || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setState("loading");
    try {
      const result = await loadZenCliCatalog(app, baseUrl, window.location.host, apiToken, shareId, providerId, controller.signal);
      if (!controller.signal.aborted && isCurrentActor()) {
        setCatalog(result);
        setSelectedId(result.models[0]?.id ?? "");
        setState("ready");
      }
    } catch (error) {
      if (!controller.signal.aborted && isCurrentActor()) {
        setState(error instanceof ZenCliCatalogError ? error.reason : "error");
      }
    } finally {
      if (request.current === controller) request.current = undefined;
    }
  };

  const selected = state === "ready" ? catalog?.models.find(model => model.id === selectedId) : undefined;
  const catalogError = state === "stale" || state === "bindingChanged"
    ? t(`dashboard.connectDialog.zenCli.${state}`)
    : state === "error" || (state === "ready" && !selected) ? t(`${text}.unavailable`) : "";
  return (
    <details className="group" onToggle={event => {
      if (event.currentTarget.open) {
        void load();
      } else {
        request.current?.abort();
        request.current = undefined;
        setState("idle");
      }
    }}>
      <summary className="cursor-pointer py-1 text-xs font-medium text-slate-700">
        {t(`${text}.title`)}
      </summary>
      <div className="grid gap-2 py-1 text-xs text-slate-600">
        {state === "loading" ? <p role="status">{t(`${text}.loading`)}</p> : null}
        {catalogError ? (
          <div className="flex items-center gap-2">
            <p role="status">{catalogError}</p>
            <Button size="sm" variant="ghost" onPress={() => void load()}>{t("common.retry")}</Button>
          </div>
        ) : null}
        {selected && catalog ? (
          <>
            {catalog.fixed ? <p>{t("dashboard.connectDialog.test.policySingle", { model: selected.id })}</p> : (
              <CompactSelect
                value={selectedId}
                onChange={setSelectedId}
                ariaLabel={t(`${text}.model`)}
                options={catalog.models.map(model => ({ value: model.id, label: model.displayName }))}
              />
            )}
            <p>{t(`${text}.hint`)}</p>
            <div className="flex items-center justify-between gap-2">
              <span>{t(`${text}.start`)}</span>
              <InlineCopyButton t={t} value={command(baseUrl, selected, false)} />
            </div>
            <pre className="max-h-44 overflow-auto rounded bg-slate-50 p-2 text-[11px]">{command(baseUrl, selected, false)}</pre>
            <div className="flex items-center justify-between gap-2">
              <span>{t(`${text}.verify`)}</span>
              <InlineCopyButton t={t} value={command(baseUrl, selected, true)} />
            </div>
          </>
        ) : null}
      </div>
    </details>
  );
}

function modelPolicyDescription(runtime: ShareUpstreamProvider | undefined, t: TFn) {
  if (runtime?.modelPolicy?.mode === "single") {
    return t("dashboard.connectDialog.test.policySingle", {
      model: runtime.modelPolicy.upstreamModel,
    });
  }
  if (runtime?.modelPolicy?.mode === "passthrough") {
    return t("dashboard.connectDialog.test.policyPassthrough", {
      provider: runtime.providerName || runtime.providerType || t("dashboard.connectDialog.test.providerUnknown"),
    });
  }
  return t("dashboard.connectDialog.test.policyUnknown");
}

function InlineCopyButton({ value, t }: { value: string; t: TFn }) {
  const [copied, setCopied] = React.useState(false);
  const copy = React.useCallback(
    async (event: React.MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (!value) return;
      try {
        await navigator.clipboard.writeText(value);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      } catch {
        // 静默失败
      }
    },
    [value],
  );
  return (
    <span className="relative inline-flex shrink-0">
      <button
        type="button"
        onClick={copy}
        disabled={!value}
        title={copied ? t("dashboard.connectDialog.copyOk") : t("dashboard.connectDialog.copy")}
        aria-label={copied ? t("dashboard.connectDialog.copyOk") : t("dashboard.connectDialog.copy")}
        className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
      >
        <Copy className="h-3.5 w-3.5" />
      </button>
      {copied ? (
        <span
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute -top-6 right-0 inline-flex animate-fade-in-up items-center gap-1 rounded bg-emerald-600 px-1.5 py-0.5 text-[11px] font-medium text-white shadow-sm"
        >
          <Check className="h-2.5 w-2.5" />
          {t("dashboard.connectDialog.copyOk")}
        </span>
      ) : null}
    </span>
  );
}

type TestState = "idle" | "running" | "done" | "error";

export function ShareConnectionTestRow({
  share,
  app,
  apiToken,
  baseUrl,
  authenticated,
  canExecute,
  tokenLoading,
  tokenError,
  isCurrentActor,
  accountId,
}: {
  share: ShareView;
  app: TestApp;
  apiToken: string;
  baseUrl: string;
  authenticated: boolean;
  canExecute: boolean;
  tokenLoading: boolean;
  tokenError: boolean;
  isCurrentActor: () => boolean;
  accountId: string;
}) {
  const { t } = useLocaleText();
  const { refresh: refreshDashboard } = useDashboardData();
  const [testState, setTestState] = React.useState<TestState>("idle");
  const [result, setResult] = React.useState<ShareConnectionTestResponse | null>(null);
  const [errorMsg, setErrorMsg] = React.useState("");
  const [refreshState, setRefreshState] = React.useState<TestState>("idle");
  const [refreshMsg, setRefreshMsg] = React.useState("");
  const [operation, setOperation] = React.useState<TestOperation>("text");
  const [recoveryState, setRecoveryState] = React.useState<TestState>("idle");
  const [recoveryMsg, setRecoveryMsg] = React.useState("");
  const [localConfirmation, setLocalConfirmation] = React.useState<string | null>(null);
  const [localOpenFailed, setLocalOpenFailed] = React.useState(false);
  const [rememberLocalTest, setRememberLocalTest] = React.useState(false);
  const [localTrusted, setLocalTrusted] = React.useState(false);

  React.useEffect(() => {
    setLocalTrusted(hasShareLocalTestConsent(accountId));
  }, [accountId]);

  const isBound = !!(share.bindings?.[app]);
  const runtime = runtimeForApp(share, app);
  const probe = runtime?.modelProbe;
  const localInput = { app, operation, baseUrl, apiToken, probe, authenticated, canExecute, isBound, tokenLoading, tokenError };
  const localUnavailable = shareLocalTestUnavailable(localInput);
  const localIdentity = JSON.stringify([share.shareId, app, operation, baseUrl, probe?.requestedModel, probe?.healthFingerprint]);
  const localDialogOpen = localConfirmation === localIdentity && !localUnavailable && isCurrentActor();
  const launchLocalTest = (remember: boolean) => {
    if (localUnavailable || !isCurrentActor()) {
      setLocalConfirmation(null);
      return;
    }
    try {
      if (!openShareLocalTest(localInput, isCurrentActor)) {
        setLocalOpenFailed(true);
        return;
      }
      setLocalConfirmation(null);
      setLocalOpenFailed(false);
      if (remember && isCurrentActor()) {
        setLocalTrusted(rememberShareLocalTestConsent(accountId));
      }
    } catch {
      // Do not expose a browser exception that could contain the sensitive URL.
      setLocalOpenFailed(true);
    }
  };
  const confirmLocalTest = () => {
    if (localConfirmation !== localIdentity) {
      setLocalConfirmation(null);
      return;
    }
    launchLocalTest(rememberLocalTest);
  };
  const curlCmd = React.useMemo(
    () => (baseUrl && probe ? buildShareProbeCurl(baseUrl, probe, apiToken) : ""),
    [baseUrl, probe, apiToken],
  );

  const runTest = React.useCallback(async () => {
    if (
      !canExecute ||
      !isBound ||
      (operation === "text" && !probe) ||
      testState === "running"
    ) return;
    setTestState("running");
    setResult(null);
    setErrorMsg("");
    try {
      const response = await testShareConnection(share.shareId, {
        app,
        operation,
        timeoutMs: 30000,
      });
      if (!isCurrentActor()) return;
      setResult(response);
      setTestState(response.success ? "done" : "error");
      void refreshDashboard();
    } catch (err) {
      if (!isCurrentActor()) return;
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setTestState("error");
    }
  }, [canExecute, isBound, probe, testState, share.shareId, app, operation, isCurrentActor, refreshDashboard]);

  const runUsageRefresh = React.useCallback(async () => {
    if (!canExecute || !isBound || refreshState === "running") return;
    setRefreshState("running");
    setRefreshMsg("");
    try {
      const response = await refreshShareUsage(share.shareId, { app });
      const failed = response.refreshed.filter((item) => !item.refreshed);
      if (failed.length > 0) {
        setRefreshState("error");
        setRefreshMsg(
          failed
            .map((item) => `${item.app}: ${item.error || "failed"}`)
            .join("; "),
        );
      } else {
        setRefreshState("done");
        const labels = response.refreshed
          .map((item) => item.providerName || item.providerId || item.app)
          .join(", ");
        setRefreshMsg(labels || t("dashboard.connectDialog.test.refreshUsageDone"));
      }
    } catch (err) {
      setRefreshState("error");
      setRefreshMsg(err instanceof Error ? err.message : String(err));
    }
  }, [canExecute, isBound, refreshState, share.shareId, app, t]);

  const runRecovery = React.useCallback(async () => {
    if (!share.canManage || recoveryState === "running") return;
    setRecoveryState("running");
    setRecoveryMsg("");
    try {
      const recovery = await recoverShareAccountRateLimit(share.shareId, app);
      if (!isCurrentActor()) return;
      if (recovery.outcome === "recovered" || recovery.outcome === "not_blocked") {
        setRecoveryState("done");
        setRecoveryMsg(t("dashboard.connectDialog.test.recoveryDone"));
        const response = await testShareConnection(share.shareId, { app, operation, timeoutMs: 30000 });
        if (!isCurrentActor()) return;
        setResult(response);
        setTestState(response.success ? "done" : "error");
        void refreshDashboard();
      } else {
        setRecoveryState("error");
        setRecoveryMsg(recovery.outcome === "still_rate_limited"
          ? t("dashboard.connectDialog.test.recoveryStillLimited")
          : recovery.message);
      }
    } catch (err) {
      if (!isCurrentActor()) return;
      setRecoveryState("error");
      setRecoveryMsg(err instanceof Error ? err.message : String(err));
    }
  }, [app, operation, recoveryState, share.canManage, share.shareId, t, isCurrentActor, refreshDashboard]);

  const running = testState === "running";
  const refreshing = refreshState === "running";
  const canRefreshUsage = share.canManage;

  let disabledReason: string | null = null;
  if (!isBound) disabledReason = t("dashboard.connectDialog.test.notBound");
  else if (operation === "text" && !probe) disabledReason = t("dashboard.connectDialog.test.probeUnavailable");
  else if (!authenticated) disabledReason = t("dashboard.connectDialog.test.needAuth");
  else if (!canExecute) disabledReason = t("dashboard.connectDialog.test.needPermission");

  const statusColor = result?.response
    ? result.success
      ? "text-emerald-700"
      : result.response.statusCode < 500
        ? "text-amber-700"
        : "text-red-700"
    : "text-slate-500";

  if (!isBound) {
    return (
      <div className="flex items-center justify-between gap-3 py-2.5 text-sm">
        <span className="flex min-w-0 items-center gap-2">
          <ShareAppLogo app={app} size={14} />
          <span className="font-medium text-slate-700">{SHARE_APP_LABELS[app]}</span>
        </span>
        <span className="text-xs text-slate-400">{disabledReason}</span>
      </div>
    );
  }

  return (
    <div className="grid gap-2.5 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <ShareAppLogo app={app} size={14} />
          <span className="shrink-0 font-medium text-slate-900">{SHARE_APP_LABELS[app]}</span>
        </div>
        {disabledReason ? (
          <span className="text-xs text-slate-400">{disabledReason}</span>
        ) : (
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
            {app === "codex" ? (
              <CompactSelect
                value={operation}
                onChange={(value) => {
                  setLocalConfirmation(null);
                  setOperation(value as TestOperation);
                }}
                disabled={running}
                ariaLabel={t("dashboard.connectDialog.test.operationText")}
                triggerClassName="h-8 min-h-8"
                options={[
                  { value: "text", label: t("dashboard.connectDialog.test.operationText") },
                  ...(share.grokMediaPolicy?.imageGenerationEnabled ? [{ value: "image_generation", label: t("dashboard.connectDialog.test.operationImageGeneration") }] : []),
                  ...(share.grokMediaPolicy?.imageEditEnabled ? [{ value: "image_edit", label: t("dashboard.connectDialog.test.operationImageEdit") }] : []),
                  ...(share.grokMediaPolicy?.videoGenerationEnabled ? [{ value: "video_generation", label: t("dashboard.connectDialog.test.operationVideoGeneration") }] : []),
                ]}
              />
            ) : null}
            {canRefreshUsage ? (
              <Button
                size="sm"
                variant="ghost"
                isDisabled={refreshing}
                onClick={refreshing ? undefined : runUsageRefresh}
                aria-label={t("dashboard.connectDialog.test.refreshUsage")}
              >
                {refreshing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                {t("dashboard.connectDialog.test.refreshUsageShort")}
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              isDisabled={running}
              onClick={running ? undefined : runTest}
            >
              {running ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {t("dashboard.connectDialog.test.running")}
                </>
              ) : (
                t("dashboard.connectDialog.test.button")
              )}
            </Button>
            <span className="inline-flex" title={localUnavailable ? t(localUnavailable) : t("dashboard.connectDialog.localTest.hint")}>
              <Button size="sm" variant="outline" isDisabled={!!localUnavailable}
                aria-label={`${t("dashboard.connectDialog.localTest.button")} · ${t("dashboard.connectDialog.localTest.hint")}`}
                onPress={() => {
                  if (localUnavailable || !isCurrentActor()) return;
                  setLocalOpenFailed(false);
                  if (hasShareLocalTestConsent(accountId)) {
                    setLocalTrusted(true);
                    launchLocalTest(false);
                    return;
                  }
                  setRememberLocalTest(false);
                  setLocalConfirmation(localIdentity);
                }}>
                {t("dashboard.connectDialog.localTest.button")}
                <ExternalLink className="size-3.5" aria-hidden="true" />
              </Button>
            </span>
          </div>
        )}
      </div>

      <ConfirmAlertDialog
        open={localDialogOpen}
        title={t("dashboard.connectDialog.localTest.title")}
        description={t("dashboard.connectDialog.localTest.warning", { origin: SHARE_LOCAL_TEST_ORIGIN })}
        extra={<>
          <p className="break-all font-mono text-xs">{baseUrl} · {probe?.requestedModel}</p>
          <Checkbox isSelected={rememberLocalTest} onChange={setRememberLocalTest} className="mt-3 items-start">
            <Checkbox.Control className="mt-0.5 border border-slate-300 bg-white shadow-none">
              <Checkbox.Indicator />
            </Checkbox.Control>
            <Checkbox.Content className="text-sm text-slate-700">{t("dashboard.connectDialog.localTest.remember")}</Checkbox.Content>
          </Checkbox>
          {localOpenFailed ? <p role="alert" className="mt-2 text-xs text-danger">{t("dashboard.connectDialog.localTest.openFailed")}</p> : null}
        </>}
        confirmLabel={t("dashboard.connectDialog.localTest.confirm")}
        cancelLabel={t("common.cancel")}
        onOpenChange={open => { if (!open) setLocalConfirmation(null); }}
        onConfirm={confirmLocalTest}
      />

      {!localUnavailable ? (
        <p className="text-xs leading-5 text-slate-500">
          {t("dashboard.connectDialog.localTest.billingHint")}
          {localTrusted ? <>{" · "}<button type="button" className="underline underline-offset-2 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-ring"
            onClick={() => { forgetShareLocalTestConsent(accountId); setLocalTrusted(false); }}>
            {t("dashboard.connectDialog.localTest.resetConsent")}
          </button></> : null}
        </p>
      ) : null}
      {localOpenFailed && !localDialogOpen ? <p role="alert" className="text-xs text-danger">{t("dashboard.connectDialog.localTest.openFailed")}</p> : null}

      {operation === "text" && probe ? (
        <p className="text-xs leading-5 text-slate-500">
          {modelPolicyDescription(runtime, t)}{" "}
          <span className="text-slate-400">·</span>{" "}
          {t("dashboard.connectDialog.test.testModel")}{" "}
          <code className="break-all font-mono text-slate-700">{probe.requestedModel}</code>
        </p>
      ) : null}

      {refreshMsg ? (
        <p
          className={`text-xs ${
            refreshState === "error" ? "text-red-700" : "text-emerald-700"
          }`}
        >
          {refreshState === "error"
            ? t("dashboard.connectDialog.test.refreshUsageError", { message: refreshMsg })
            : t("dashboard.connectDialog.test.refreshUsageOk", { target: refreshMsg })}
        </p>
      ) : null}

      {(app === "claude" || app === "codex") && runtime?.providerType === "opencode_zen" && canExecute && apiToken && baseUrl && share.bindings?.[app] ? (
        <ZenCliSetup
          key={JSON.stringify([app, baseUrl, share.shareId, share.bindings[app], accountId, runtime.modelPolicy])}
          app={app}
          baseUrl={baseUrl}
          apiToken={apiToken}
          shareId={share.shareId}
          providerId={share.bindings[app]}
          isCurrentActor={isCurrentActor}
          t={t}
        />
      ) : null}

      {operation === "text" && curlCmd ? (
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center gap-2 py-1 text-xs font-medium text-slate-600 marker:content-none [&::-webkit-details-marker]:hidden">
            <ChevronDown className="h-3.5 w-3.5 shrink-0 -rotate-90 text-slate-400 transition-transform group-open:rotate-0" />
            <span className="min-w-0 flex-1 font-mono">{t("dashboard.connectDialog.test.curlLabel")}</span>
            <InlineCopyButton value={curlCmd} t={t} />
          </summary>
          <pre className="overflow-x-auto whitespace-pre-wrap break-all py-1.5 font-mono text-[11px] leading-relaxed text-slate-800">
            {curlCmd}
          </pre>
        </details>
      ) : null}

      {testState === "error" && errorMsg ? (
        <p className="text-xs text-red-700">
          {t("dashboard.connectDialog.test.networkError", { message: errorMsg })}
        </p>
      ) : null}

      {result ? (
        <div className="grid gap-2">
          {/* Status and reason are shown together, never one instead of the other:
              the code says what the upstream decided and the message says why, and
              hiding the code behind the message is what made a 429 read as a
              truncated stream. */}
          {result.response ? (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
              <span className={`font-semibold ${statusColor}`}>
                {result.response.statusCode} {result.response.statusText}
              </span>
              <span className="text-slate-400">·</span>
              <span className="text-slate-500">
                {t("dashboard.connectDialog.test.durationMs", { ms: String(result.durationMs) })}
              </span>
              {result.success && result.terminalEvent === "response.incomplete" ? (
                <span className="text-emerald-700">
                  {t("dashboard.connectDialog.test.outputLimitReached")}
                </span>
              ) : null}
              {!result.success && result.terminalEvent ? (
                <>
                  <span className="text-slate-400">·</span>
                  <span className="text-slate-500">
                    {t("dashboard.connectDialog.test.terminalEvent", {
                      event: result.terminalEvent,
                    })}
                  </span>
                </>
              ) : null}
              {result.schedulingRecovery ? (
                <>
                  <span className="text-slate-400">·</span>
                  <span className="text-emerald-700">
                    {t("dashboard.connectDialog.test.schedulingRecovered")}
                  </span>
                </>
              ) : null}
            </div>
          ) : null}

          {result.error ? (
            <p className="text-xs text-red-600">{result.error}</p>
          ) : null}

          {result.failure?.code === "tokenswitch_rate_limited"
            && result.failure.scope === "account_rate_limit" ? (
            <div className="grid gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <p>
                {t("dashboard.connectDialog.test.accountRateLimited", {
                  provider: result.failure.providerId || t("dashboard.connectDialog.test.providerUnknown"),
                  until: result.failure.retryAt
                    ? new Date(result.failure.retryAt).toLocaleString()
                    : t("dashboard.connectDialog.test.recoveryUnknownUntil"),
                })}
              </p>
              {share.canManage ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="justify-self-start"
                  isDisabled={recoveryState === "running"}
                  onClick={recoveryState === "running" ? undefined : runRecovery}
                >
                  {recoveryState === "running" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                  {recoveryState === "running"
                    ? t("dashboard.connectDialog.test.recoveryRunning")
                    : t("dashboard.connectDialog.test.recoveryButton")}
                </Button>
              ) : null}
              {recoveryMsg ? <p className={recoveryState === "error" ? "text-red-700" : "text-emerald-700"}>{recoveryMsg}</p> : null}
            </div>
          ) : null}

          {result.response ? (
            <details className="group">
              <summary className="flex cursor-pointer list-none items-center gap-2 py-1 text-xs font-medium text-slate-600 marker:content-none [&::-webkit-details-marker]:hidden">
                <ChevronDown className="h-3.5 w-3.5 shrink-0 -rotate-90 text-slate-400 transition-transform group-open:rotate-0" />
                <span className="min-w-0 flex-1">{t("dashboard.connectDialog.test.responseToggle")}</span>
                <InlineCopyButton value={result.response.bodyText} t={t} />
              </summary>
              <div className="grid gap-3 py-1.5">
                <div className="grid gap-0.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {t("dashboard.connectDialog.test.headers")}
                  </span>
                  <div className="max-h-28 overflow-y-auto font-mono text-[11px] text-slate-700">
                    {result.response.headers.map(([k, v], i) => (
                      <div key={i} className="flex gap-2 leading-relaxed">
                        <span className="shrink-0 text-muted-foreground">{k}:</span>
                        <span className="min-w-0 break-all">{v}</span>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="grid gap-0.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {t("dashboard.connectDialog.test.body")}
                  </span>
                  <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap break-all text-[11px] leading-relaxed text-slate-800">
                    {result.response.bodyText || "(empty)"}
                  </pre>
                  {result.response.bodyTruncated ? (
                    <span className="text-[11px] text-muted-foreground">
                      {t("dashboard.connectDialog.test.bodyTruncated")}
                    </span>
                  ) : null}
                </div>
              </div>
            </details>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
