"use client";
/*
 * Restart and shutdown of a Client process from its card's "Ops" menu.
 *
 * - Restart follows the upgrade rule (the owner while not rented, the tenant
 *   while rented). The Router reports it done once the Client heartbeats as a
 *   new process; the hook polls that and survives a page reload through the
 *   card's `processOperation`.
 * - Shutdown is for the verified owner and the Router owner, never while
 *   rented. The Client finishes in-flight work, exits and stays stopped until
 *   `tokenswitch-client resume` runs on its host. The Router owner acting on
 *   somebody else's Client gives a reason and types the subdomain.
 */
import { Input, TextArea, toast } from "@heroui/react";
import { Power, RotateCw } from "lucide-react";
import * as React from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { ConfirmAlertDialog } from "@/components/common/confirm-alert-dialog";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { ApiError, getClientRestartStatus, restartClientInstallation, shutdownClientInstallation } from "@/lib/api";
import type { DashboardClient, DashboardClientProcessOperation } from "@/lib/types";
import { cn } from "@/lib/utils";

const RESTART_POLL_INTERVAL_MS = 2_000;
const RESTART_STATUS_REQUEST_TIMEOUT_MS = 15_000;
// The Router waits up to 30 seconds for the Client to accept a restart, 15 for a shutdown.
const RESTART_START_TIMEOUT_MS = 35_000;
const SHUTDOWN_START_TIMEOUT_MS = 20_000;
/** The Router's restart window: a Client not back by then has failed to restart. */
const RESTART_GIVE_UP_MS = 15 * 60_000;
/** Matches the Router's limit. */
export const CLIENT_SHUTDOWN_REASON_MAX = 200;

/** Owner calls go to the installation, tenant calls to the lease's control id. */
function processTarget(client: DashboardClient) {
  const id = client.rental?.controlId || client.installation.id;
  return { id, leased: !!client.rental, label: client.clientTunnel?.subdomain || id.slice(0, 8) };
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

type RestartState =
  | { phase: "idle" }
  | { phase: "starting" }
  | { phase: "running"; operationId: string; startedAt: number }
  | { phase: "failed"; error: string };

export function useClientRestart(client: DashboardClient, allowed: boolean) {
  const { t } = useLocaleText();
  const { id, leased, label } = processTarget(client);
  const [state, setState] = React.useState<RestartState>({ phase: "idle" });
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  // Operations this tab already saw finish: the card can still list one until
  // the next dashboard refresh, and it must not be followed (and toasted) twice.
  const settled = React.useRef(new Set<string>());
  const online = client.clientTunnel?.online === true;

  // Pick up a restart started elsewhere (another tab, a reload, the tenant's other device).
  const open = client.processOperation?.kind === "restart" ? client.processOperation : undefined;
  React.useEffect(() => {
    if (!allowed || !open || settled.current.has(open.id)) return;
    setState((prev) => (prev.phase === "idle" || prev.phase === "failed"
      ? { phase: "running", operationId: open.id, startedAt: Date.parse(open.requestedAt) || Date.now() }
      : prev));
  }, [allowed, open]);

  const operationId = state.phase === "running" ? state.operationId : "";
  const startedAt = state.phase === "running" ? state.startedAt : 0;
  React.useEffect(() => {
    if (!operationId) return;
    let cancelled = false;
    let timer: number | undefined;
    let controller: AbortController | undefined;
    const settle = (next: RestartState) => {
      settled.current.add(operationId);
      setState(next);
    };
    const poll = async () => {
      if (cancelled) return;
      if (Date.now() - startedAt >= RESTART_GIVE_UP_MS) {
        const message = t("dashboard.clientRestartTimedOut", { target: label });
        settle({ phase: "failed", error: message });
        toast.danger(message);
        return;
      }
      controller = new AbortController();
      const requestTimeout = window.setTimeout(() => controller?.abort(), RESTART_STATUS_REQUEST_TIMEOUT_MS);
      try {
        const result = await getClientRestartStatus(id, operationId, leased, controller.signal);
        if (cancelled) return;
        if (result.status === "completed") {
          settle({ phase: "idle" });
          toast.success(t("dashboard.clientRestartSucceeded", { target: label }));
          return;
        }
        if (result.status === "failed") {
          const message = result.error || t("dashboard.clientRestartFailed", { target: label });
          settle({ phase: "failed", error: message });
          toast.danger(t("dashboard.clientRestartFailed", { target: label }), { description: message });
          return;
        }
      } catch (error) {
        if (cancelled) return;
        // The Router no longer knows the operation: nothing left to follow.
        if (error instanceof ApiError && error.status === 404) {
          settle({ phase: "idle" });
          return;
        }
        // A Client coming back or a flaky network: keep polling until the window ends.
      } finally {
        window.clearTimeout(requestTimeout);
      }
      timer = window.setTimeout(() => void poll(), RESTART_POLL_INTERVAL_MS);
    };
    void poll();
    return () => {
      cancelled = true;
      controller?.abort();
      if (timer != null) window.clearTimeout(timer);
    };
  }, [id, label, leased, operationId, startedAt, t]);

  const busy = state.phase === "starting" || state.phase === "running";
  // A shutdown under way also blocks a restart.
  const blocked = !!client.processOperation && client.processOperation.kind !== "restart";
  const disabled = !allowed || busy || blocked || !online || confirmOpen;

  async function start() {
    if (busy) return;
    setState({ phase: "starting" });
    const controller = new AbortController();
    const requestTimeout = window.setTimeout(() => controller.abort(), RESTART_START_TIMEOUT_MS);
    try {
      const result = await restartClientInstallation(id, leased, controller.signal);
      setConfirmOpen(false);
      setState({ phase: "running", operationId: result.operationId, startedAt: Date.now() });
      toast.success(t("dashboard.clientRestartStarted", { target: label }));
    } catch (error) {
      const message = errorText(error);
      setConfirmOpen(false);
      setState({ phase: "failed", error: message });
      toast.danger(t("dashboard.clientRestartFailed", { target: label }), { description: message });
    } finally {
      window.clearTimeout(requestTimeout);
    }
  }

  const itemLabel = state.phase === "starting" || state.phase === "running"
    ? t("dashboard.clientRestarting")
    : state.phase === "failed" ? t("dashboard.clientRestartFailedButton") : t("dashboard.clientRestart");

  const dialog = (
    <ConfirmAlertDialog
      open={confirmOpen}
      title={t("dashboard.clientRestartConfirmTitle")}
      description={t("dashboard.clientRestartConfirm", { target: label })}
      confirmLabel={t("dashboard.clientRestart")}
      cancelLabel={t("common.cancel")}
      tone="warning"
      busy={state.phase === "starting"}
      confirmDisabled={!allowed || !online}
      onConfirm={() => void start()}
      onOpenChange={(next) => {
        if (state.phase !== "starting") setConfirmOpen(next);
      }}
    />
  );

  return {
    state,
    busy,
    /** Worth keeping the item visible for, even while the Client is offline. */
    attention: busy || state.phase === "failed",
    label: itemLabel,
    errorMessage: state.phase === "failed" ? state.error : undefined,
    disabled,
    request: () => {
      if (!disabled) setConfirmOpen(true);
    },
    dialog,
  };
}

function normalizedEmail(value?: string | null) {
  return value?.trim().toLowerCase() || "";
}

export function useClientShutdown(client: DashboardClient, allowed: boolean) {
  const { t } = useLocaleText();
  const { session } = useAuth();
  const { id, label } = processTarget(client);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [confirmation, setConfirmation] = React.useState("");
  const [error, setError] = React.useState("");
  const ownerEmail = normalizedEmail(client.installation.ownerEmail);
  // Only the verified owner acts as the owner; the Router owner acting on
  // anybody else's Client must say why and type the subdomain.
  const asRouterOwner = !ownerEmail || ownerEmail !== normalizedEmail(session?.user?.email);
  const trimmedReason = reason.trim();
  const reasonTooLong = trimmedReason.length > CLIENT_SHUTDOWN_REASON_MAX;
  const confirmationMatches = confirmation.trim().toLowerCase() === label.toLowerCase();
  const ready = allowed && !reasonTooLong && (!asRouterOwner || (!!trimmedReason && confirmationMatches));

  const openDialog = () => {
    if (!allowed || busy) return;
    setReason("");
    setConfirmation("");
    setError("");
    setConfirmOpen(true);
  };

  async function submit() {
    if (!ready || busy) return;
    setBusy(true);
    setError("");
    const controller = new AbortController();
    const requestTimeout = window.setTimeout(() => controller.abort(), SHUTDOWN_START_TIMEOUT_MS);
    try {
      await shutdownClientInstallation(id, trimmedReason || undefined, controller.signal);
      setConfirmOpen(false);
      toast.success(t("dashboard.clientShutdownRequested", { target: label }), {
        description: t("dashboard.clientShutdownRequestedHint"),
      });
    } catch (failure) {
      // Keep the dialog open so the reason is not lost.
      setError(errorText(failure));
    } finally {
      window.clearTimeout(requestTimeout);
      setBusy(false);
    }
  }

  const command = "tokenswitch-client resume";
  const dialog = (
    <ConfirmAlertDialog
      open={confirmOpen}
      title={t("dashboard.clientShutdownConfirmTitle")}
      description={t("dashboard.clientShutdownConfirm", { target: label })}
      confirmLabel={t("dashboard.clientShutdown")}
      cancelLabel={t("common.cancel")}
      tone="danger"
      busy={busy}
      confirmDisabled={!ready}
      onConfirm={() => void submit()}
      onOpenChange={(next) => {
        if (!busy) setConfirmOpen(next);
      }}
      extra={
        <div className="grid gap-3">
          <ul className="grid list-disc gap-1 pl-5 text-sm leading-6 text-slate-600">
            <li>{t("dashboard.clientShutdownEffectShares")}</li>
            <li>{t("dashboard.clientShutdownEffectStay")}</li>
          </ul>
          <div className="grid gap-1.5">
            <span className="text-xs text-slate-500">{t("dashboard.clientShutdownResume")}</span>
            <code className="select-all rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-800">
              {command}
            </code>
          </div>
          {asRouterOwner ? (
            <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm leading-6 text-amber-900">
              {t("dashboard.clientShutdownRouterOwnerNotice")}
            </p>
          ) : null}
          <label className="grid gap-1.5 text-sm text-slate-700">
            <span>{t(asRouterOwner ? "dashboard.clientShutdownReasonRequired" : "dashboard.clientShutdownReason")}</span>
            <TextArea
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              rows={2}
              maxLength={CLIENT_SHUTDOWN_REASON_MAX + 20}
              aria-invalid={reasonTooLong || undefined}
              placeholder={t("dashboard.clientShutdownReasonPlaceholder")}
              aria-label={t("dashboard.clientShutdownReason")}
            />
            <span className={cn("text-right text-xs tabular-nums", reasonTooLong ? "text-rose-700" : "text-slate-400")}>
              {trimmedReason.length}/{CLIENT_SHUTDOWN_REASON_MAX}
            </span>
          </label>
          {asRouterOwner ? (
            <label className="grid gap-1.5 text-sm text-slate-700">
              <span>{t("dashboard.clientShutdownConfirmPrompt", { target: label })}</span>
              <Input
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={label}
                aria-label={t("dashboard.clientShutdownConfirmInput")}
              />
            </label>
          ) : null}
          {error ? <p className="break-words text-sm text-rose-700" role="alert">{error}</p> : null}
        </div>
      }
    />
  );

  return { request: openDialog, disabled: !allowed || busy, dialog };
}

/**
 * A quiet status on the card for an open restart or shutdown. The Router sends
 * the operation only to viewers who may act on the Client.
 */
export function ClientProcessBadge({ operation }: { operation?: DashboardClientProcessOperation }) {
  const { t } = useLocaleText();
  if (!operation) return null;
  const restart = operation.kind === "restart";
  const state = restart
    ? t("dashboard.clientProcess.restarting")
    : operation.status === "accepted" ? t("dashboard.clientProcess.shutDown") : t("dashboard.clientProcess.shuttingDown");
  const by = t(`dashboard.clientProcess.by.${operation.byRole}`);
  const Icon = restart ? RotateCw : Power;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium",
        restart ? "bg-sky-50 text-sky-800" : "bg-slate-100 text-slate-700",
      )}
      title={`${state} · ${by}`}
    >
      <Icon className={cn("h-3 w-3 shrink-0", restart && "motion-safe:animate-spin")} aria-hidden />
      {state} · {by}
    </span>
  );
}
