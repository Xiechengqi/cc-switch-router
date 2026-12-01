"use client";

import { toast } from "@heroui/react";
import { CircleX, Clock3, Loader2, Rocket } from "lucide-react";
import * as React from "react";
import { ConfirmAlertDialog } from "@/components/common/confirm-alert-dialog";
import { clientTunnelDisplayUrl } from "@/components/dashboard/data-tables";
import { useLocaleText } from "@/components/i18n/locale-provider";
import {
  ApiError,
  type ClientInstallationUpgradeLog,
  getClientInstallationUpgradeStatus,
  upgradeClientInstallation,
} from "@/lib/api";
import type { DashboardClient } from "@/lib/types";
import {
  IDLE_CLIENT_UPGRADE_STATE,
  isClientUpgradeLocked,
  isClientUpgradeState,
  readClientUpgradeSessionState,
  shouldClearClientUpgradeLatch,
  writeClientUpgradeSessionState,
  type ClientUpgradeState,
} from "@/components/dashboard/client-upgrade-state";

const CLIENT_UPGRADE_START_TIMEOUT_MS = 35_000;
const CLIENT_UPGRADE_START_RECOVERY_TIMEOUT_MS = 60_000;
// Router may spend 10 seconds querying the Client before returning a status.
const CLIENT_UPGRADE_STATUS_REQUEST_TIMEOUT_MS = 15_000;
const CLIENT_UPGRADE_POLL_INTERVAL_MS = 2_000;
const CLIENT_UPGRADE_STATE_EVENT = "tokenswitch-router-client-upgrade-state";

function upgradeFailureMessage(
  logs: ClientInstallationUpgradeLog[],
  failure?: {
    failureCode: string;
    stage: string;
    exitCode?: number | null;
    diagnostic: string;
  } | null,
) {
  if (failure?.diagnostic.trim()) {
    const exit = failure.exitCode == null ? "" : `, exit ${failure.exitCode}`;
    const message = `[${failure.stage}/${failure.failureCode}${exit}] ${failure.diagnostic.trim()}`;
    return message.length > 800 ? `${message.slice(0, 797)}...` : message;
  }
  let message = "";
  for (let index = logs.length - 1; index >= 0; index -= 1) {
    const entry = logs[index];
    if (entry.level === "error" && entry.message.trim()) {
      message = entry.message.trim();
      break;
    }
  }
  if (!message) return undefined;
  return message.length > 800 ? `${message.slice(0, 797)}...` : message;
}

function readStoredState(installationId: string) {
  try {
    return readClientUpgradeSessionState(installationId, window.sessionStorage);
  } catch {
    return IDLE_CLIENT_UPGRADE_STATE;
  }
}

function writeStoredState(installationId: string, state: ClientUpgradeState) {
  try {
    writeClientUpgradeSessionState(installationId, state, window.sessionStorage);
  } catch {
    // In-memory state still prevents duplicate clicks when session storage is unavailable.
  }
  window.dispatchEvent(new CustomEvent(CLIENT_UPGRADE_STATE_EVENT, {
    detail: { installationId, state },
  }));
}

export function UpgradeStateIcon({ state }: { state: ClientUpgradeState }) {
  if (state.statusUnavailable || state.phase === "recovering") {
    return <Clock3 className="h-3 w-3 shrink-0" />;
  }
  if (state.phase === "starting" || state.phase === "running") {
    return <Loader2 className="h-3 w-3 shrink-0 animate-spin" />;
  }
  if (state.phase === "failed") return <CircleX className="h-3 w-3 shrink-0" />;
  return <Rocket className="h-3 w-3 shrink-0" />;
}

/** The upgrade inputs for a board card: the tenant upgrades through the lease's control id. */
export function clientUpgradeInput(client: DashboardClient): ClientUpgradeInput {
  const leased = !!client.rental;
  const installationId = client.rental?.controlId || client.installation.id;
  const tunnel = client.clientTunnel;
  const upgrade = client.installation.upgrade;
  return {
    installationId,
    leased,
    upgradeTarget: tunnel?.subdomain || installationId.slice(0, 8),
    canInspect: client.canUpgrade === true,
    available: !!clientTunnelDisplayUrl(tunnel?.tunnelUrl) && tunnel?.enabled === true && tunnel.online
      && (leased || upgrade?.delegateUpgradeToRouterOwner !== false) && upgrade?.upgradeCapable !== false,
    tunnelOnline: tunnel?.online === true,
    observedCommitId: upgrade?.commitId?.trim() || undefined,
  };
}

export type ClientUpgradeInput = {
  installationId: string; leased: boolean; upgradeTarget: string; canInspect: boolean;
  available: boolean; tunnelOnline?: boolean; observedCommitId?: string;
};

/**
 * Upgrade state, status polling and the confirm dialog for one Client. It lives
 * in a component that stays mounted (the card's "Ops" menu, or
 * `ClientUpgradeControl`), so an upgrade keeps being tracked, and its dialog
 * stays open, while the menu that started it is closed.
 */
export function useClientUpgrade({ installationId, leased, upgradeTarget, canInspect, available, tunnelOnline, observedCommitId }: ClientUpgradeInput) {
  const { t } = useLocaleText();
  const [state, setState] = React.useState<ClientUpgradeState>(IDLE_CLIENT_UPGRADE_STATE);
  const [stateReady, setStateReady] = React.useState(false);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const startGuardRef = React.useRef(false);
  const statusPollEpochRef = React.useRef(0);
  const canUpgrade = canInspect && available && !state.retryBlocked;

  const patchState = React.useCallback((
    updater: ClientUpgradeState | ((prev: ClientUpgradeState) => ClientUpgradeState),
  ) => {
    setState((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      if (next === prev) return prev;
      startGuardRef.current = isClientUpgradeLocked(next);
      writeStoredState(installationId, next);
      return next;
    });
  }, [installationId]);

  const resetUpgradeState = React.useCallback(() => {
    startGuardRef.current = false;
    statusPollEpochRef.current += 1;
    patchState(IDLE_CLIENT_UPGRADE_STATE);
  }, [patchState]);

  const markUpgradeFailed = React.useCallback((errorMessage?: string, retryBlocked = false) => {
    startGuardRef.current = false;
    patchState((prev) => ({
      phase: "failed",
      startedAt: prev.startedAt || Date.now(),
      taskId: prev.taskId,
      errorMessage,
      retryBlocked,
      observedCommitId: prev.observedCommitId ?? observedCommitId,
    }));
    toast.danger(t("dashboard.clientUpgradeFailed", { target: upgradeTarget }), errorMessage ? {
      description: errorMessage,
    } : undefined);
  }, [observedCommitId, patchState, t, upgradeTarget]);

  React.useEffect(() => {
    statusPollEpochRef.current += 1;
    setStateReady(false);
    if (!canInspect) {
      setState(IDLE_CLIENT_UPGRADE_STATE);
      startGuardRef.current = false;
      setStateReady(true);
      return;
    }
    const stored = readStoredState(installationId);
    const initial = stored.phase === "idle"
      ? {
          phase: "recovering" as const,
          startedAt: Date.now(),
          recoveryReason: "discovery" as const,
        }
      : stored;
    setState(initial);
    startGuardRef.current = isClientUpgradeLocked(initial);
    setStateReady(true);
  }, [canInspect, installationId]);

  React.useEffect(() => {
    const syncState = (event: Event) => {
      const detail = (event as CustomEvent<{ installationId?: unknown; state?: unknown }>).detail;
      if (
        canInspect
        && detail?.installationId === installationId
        && isClientUpgradeState(detail.state)
      ) {
        setState(detail.state);
        startGuardRef.current = isClientUpgradeLocked(detail.state);
        if (detail.state.phase === "starting" || detail.state.phase === "idle" || detail.state.phase === "failed") {
          statusPollEpochRef.current += 1;
        }
      }
    };
    window.addEventListener(CLIENT_UPGRADE_STATE_EVENT, syncState);
    return () => window.removeEventListener(CLIENT_UPGRADE_STATE_EVENT, syncState);
  }, [canInspect, installationId]);

  const locked = isClientUpgradeLocked(state);

  React.useEffect(() => {
    if (
      !shouldClearClientUpgradeLatch(state, {
        observedCommitId,
        tunnelOnline: tunnelOnline === true,
      })
    ) {
      return;
    }
    resetUpgradeState();
  }, [tunnelOnline, observedCommitId, resetUpgradeState, state]);

  React.useEffect(() => {
    const isRunning = state.phase === "running" && !!state.taskId;
    const isRecovering = state.phase === "recovering";
    if (!isRunning && !isRecovering) return;

    const taskId = isRunning || state.recoveryReason === "start" ? state.taskId : undefined;
    const recoveryReason = state.recoveryReason;
    const startedAt = state.startedAt;
    const epoch = statusPollEpochRef.current;
    let cancelled = false;
    let finished = false;
    let pollTimer: number | undefined;
    let requestController: AbortController | undefined;
    const isCurrent = () => !cancelled && epoch === statusPollEpochRef.current;

    const finishSuccess = () => {
      if (!isCurrent() || finished) return;
      finished = true;
      toast.success(t("dashboard.clientUpgradeSucceeded", { target: upgradeTarget }));
      resetUpgradeState();
    };

    const retry = () => {
      if (isCurrent() && !finished) {
        pollTimer = window.setTimeout(() => void poll(), CLIENT_UPGRADE_POLL_INTERVAL_MS);
      }
    };

    const poll = async () => {
      if (!isCurrent()) return;
      requestController = new AbortController();
      const requestTimeout = window.setTimeout(
        () => requestController?.abort(),
        CLIENT_UPGRADE_STATUS_REQUEST_TIMEOUT_MS,
      );
      try {
        const result = await getClientInstallationUpgradeStatus(
          installationId,
          taskId,
          requestController.signal,
          leased,
        );
        if (!isCurrent()) return;
        if (result.status === "success") {
          if (recoveryReason === "discovery") {
            finished = true;
            resetUpgradeState();
          } else {
            finishSuccess();
          }
          return;
        }
        if (result.status === "failed") {
          if (recoveryReason === "discovery") {
            finished = true;
            resetUpgradeState();
          } else {
            finished = true;
            markUpgradeFailed(upgradeFailureMessage(result.logs, result.failure));
          }
          return;
        }
        if (result.statusSync === "lost") {
          finished = true;
          markUpgradeFailed(t("dashboard.clientUpgradeStatusLost"));
          return;
        }
        patchState((prev) => ({
          phase: "running",
          startedAt: prev.startedAt,
          taskId: result.taskId,
          observedCommitId: prev.observedCommitId,
          statusUnavailable: result.statusSync !== "reported",
          errorMessage: result.statusSync === "reported"
            ? undefined
            : t("dashboard.clientUpgradeStatusUnavailable"),
        }));
        if (isRecovering && recoveryReason === "start") {
          toast.success(t("dashboard.clientUpgradeStarted", { taskId: result.taskId }));
        }
      } catch (error) {
        if (!isCurrent()) return;
        const notFound = error instanceof ApiError && error.status === 404;
        if (notFound && recoveryReason === "discovery") {
          finished = true;
          resetUpgradeState();
          return;
        }
        if (
          notFound
          && recoveryReason === "start"
          && Date.now() - startedAt >= CLIENT_UPGRADE_START_RECOVERY_TIMEOUT_MS
        ) {
          finished = true;
          markUpgradeFailed(t("dashboard.clientUpgradeStartUnconfirmed"));
          return;
        }
        if (notFound && isRunning) {
          finished = true;
          markUpgradeFailed(t("dashboard.clientUpgradeTaskMissing"));
          return;
        }
        const details = error instanceof Error ? error.message : String(error);
        patchState((prev) => ({
          ...prev,
          statusUnavailable: true,
          errorMessage: `${t("dashboard.clientUpgradeStatusUnavailable")}: ${details}`,
        }));
      } finally {
        window.clearTimeout(requestTimeout);
      }
      retry();
    };

    void poll();
    return () => {
      cancelled = true;
      requestController?.abort();
      if (pollTimer != null) window.clearTimeout(pollTimer);
    };
  }, [
    installationId,
    leased,
    markUpgradeFailed,
    patchState,
    resetUpgradeState,
    state.phase,
    state.recoveryReason,
    state.startedAt,
    state.taskId,
    t,
    upgradeTarget,
  ]);

  // Hidden while there is nothing to do; a tenant still sees why it is unavailable.
  const visible = canInspect && (canUpgrade || leased || state.phase !== "idle");

  let buttonLabel = t("dashboard.clientUpgrade");
  if (state.phase === "starting" || state.phase === "running") {
    buttonLabel = t("dashboard.clientUpgrading");
  }
  if (state.phase === "recovering") buttonLabel = t("dashboard.clientUpgradeRecovering");
  if (state.phase === "failed") buttonLabel = t("dashboard.clientUpgradeFailedButton");
  if (state.statusUnavailable) buttonLabel = t("dashboard.clientUpgradeStatusUnavailableButton");

  let buttonAriaLabel = buttonLabel;
  if (state.phase === "failed") {
    buttonAriaLabel = t("dashboard.clientUpgradeFailed", { target: upgradeTarget });
  }
  if (state.statusUnavailable) {
    buttonAriaLabel = t("dashboard.clientUpgradeStatusUnavailable");
  }

  let buttonTone = "border-violet-200 bg-violet-50 text-violet-700";
  if (state.phase === "idle") buttonTone += " hover:border-violet-300 hover:bg-violet-100";
  if (state.phase === "failed") {
    buttonTone = "border-rose-200 bg-rose-50 text-rose-700 hover:border-rose-300 hover:bg-rose-100";
  }
  if (state.statusUnavailable || state.phase === "recovering") {
    buttonTone = "border-amber-200 bg-amber-50 text-amber-700";
  }
  if (state.statusUnavailable && !locked) buttonTone += " hover:border-amber-300 hover:bg-amber-100";
  if (locked) buttonTone += " pointer-events-none";

  async function runUpgrade(startedAt: number, operation?: string, expectedTask?:string) {
    const controller = new AbortController();
    const requestTimeout = window.setTimeout(() => controller.abort(), CLIENT_UPGRADE_START_TIMEOUT_MS);
    try {
      const result = await upgradeClientInstallation(installationId, true, controller.signal, operation);
      patchState({
        phase: "running",
        startedAt,
        taskId: result.taskId,
        observedCommitId,
      });
      toast.success(t("dashboard.clientUpgradeStarted", { taskId: result.taskId }));
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const resultIsUncertain = controller.signal.aborted
        || !(error instanceof ApiError)
        || error.status >= 500;
      if (resultIsUncertain) {
        patchState({
          phase: "recovering",
          startedAt,
          recoveryReason: "start",
          taskId: expectedTask,
          statusUnavailable: true,
          errorMessage,
          observedCommitId,
        });
        toast.warning(t("dashboard.clientUpgradeStartUncertain"));
      } else {
        const retryBlocked = error instanceof ApiError
          && error.status === 409
          && (
            error.code === "CLIENT_UPGRADE_ROLLOUT_CIRCUIT_OPEN"
            || errorMessage.toLowerCase().includes("rollout circuit")
          );
        markUpgradeFailed(errorMessage, retryBlocked);
      }
    } finally {
      window.clearTimeout(requestTimeout);
    }
  }

  function beginUpgrade() {
    if (startGuardRef.current || locked || !canUpgrade) return;
    startGuardRef.current = true;
    // A late result from the previous poll must not overwrite this new attempt.
    statusPollEpochRef.current += 1;
    const startedAt = Date.now();
    // A retry after a lost POST acknowledgement must identify the same operation.
    const priorOperation = leased && state.statusUnavailable && state.taskId?.startsWith(`lease-${installationId}-`)
      ? state.taskId.slice(-32) : undefined;
    const operation = leased ? priorOperation || crypto.randomUUID() : undefined;
    const taskId = operation ? `lease-${installationId}-${operation.replaceAll("-", "")}` : undefined;
    patchState({ phase: "starting", startedAt, observedCommitId, taskId });
    setConfirmOpen(false);
    void runUpgrade(startedAt, operation, taskId);
  }

  const buttonDisabled = !stateReady || locked || confirmOpen || !canUpgrade || !!state.retryBlocked;

  /** Something worth surfacing on a closed menu: an upgrade under way, failed or unconfirmed. */
  const attention = state.phase === "starting" || state.phase === "running" || state.phase === "failed"
    || (state.phase === "recovering" && state.recoveryReason === "start") || !!state.statusUnavailable;

  const dialog = (
    <ConfirmAlertDialog
      open={confirmOpen}
      title={t("dashboard.clientUpgradeConfirmTitle")}
      description={t(state.statusUnavailable
        ? "dashboard.clientUpgradeStatusRetryConfirm"
        : "dashboard.clientUpgradeConfirm", { target: upgradeTarget })}
      confirmLabel={t("common.upgrade")}
      cancelLabel={t("common.cancel")}
      tone="warning"
      busy={state.phase === "starting"}
      confirmDisabled={!stateReady || locked || !canUpgrade}
      onConfirm={beginUpgrade}
      onOpenChange={(open) => {
        if (state.phase !== "starting") setConfirmOpen(open);
      }}
    />
  );

  return {
    visible,
    state,
    attention,
    label: buttonLabel,
    ariaLabel: buttonAriaLabel,
    tone: buttonTone,
    locked,
    disabled: buttonDisabled,
    errorMessage: state.errorMessage,
    /** Opens the confirm dialog; the upgrade starts from there. */
    request: () => {
      if (!buttonDisabled) setConfirmOpen(true);
    },
    dialog,
  };
}

/** A standalone upgrade pill (the tenant's lease actions in the Client market). */
export function ClientUpgradeControl(props: ClientUpgradeInput) {
  const upgrade = useClientUpgrade(props);
  if (!upgrade.visible) return null;
  return (
    <>
      <button
        type="button"
        data-no-row-drawer
        aria-label={upgrade.ariaLabel}
        aria-busy={upgrade.locked || undefined}
        title={upgrade.errorMessage}
        disabled={upgrade.disabled}
        onClick={(event) => {
          event.stopPropagation();
          upgrade.request();
        }}
        className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 disabled:cursor-not-allowed disabled:opacity-65 ${upgrade.tone}`}
      >
        <UpgradeStateIcon state={upgrade.state} />
        <span>{upgrade.label}</span>
      </button>
      {upgrade.dialog}
    </>
  );
}
