"use client";

import { Button, Input, Modal, toast } from "@heroui/react";
import { ArrowRight, CircleCheck, CircleDot, CircleX, Info, Loader2, PencilLine, TriangleAlert } from "lucide-react";
import * as React from "react";

import { useLocaleText } from "@/components/i18n/locale-provider";
import { changeClientSubdomain, previewClientSubdomainChange } from "@/lib/api";
import type { MessageKey } from "@/lib/i18n";
import type {
  ClientSubdomainChangeBlocker,
  ClientSubdomainChangePreview,
  ClientSubdomainChangeResponse,
  ClientSubdomainChangeStatus,
  DashboardClient,
} from "@/lib/types";
import { cn } from "@/lib/utils";

const PREVIEW_DEBOUNCE_MS = 300;

const STATUS_KEYS: Record<ClientSubdomainChangeStatus, MessageKey> = {
  invalid: "dashboard.subdomainChange.status.invalid",
  reserved: "dashboard.subdomainChange.status.reserved",
  same: "dashboard.subdomainChange.status.same",
  busy: "dashboard.subdomainChange.status.busy",
  taken: "dashboard.subdomainChange.status.taken",
  free: "dashboard.subdomainChange.status.free",
  own_offline: "dashboard.subdomainChange.status.ownOffline",
  own_online: "dashboard.subdomainChange.status.ownOnline",
  own_restarting: "dashboard.subdomainChange.status.ownRestarting",
};

const BLOCKER_KEYS: Record<ClientSubdomainChangeBlocker, MessageKey> = {
  target_offline: "dashboard.subdomainChange.blocker.targetOffline",
  tunnel_disabled: "dashboard.subdomainChange.blocker.tunnelDisabled",
  change_in_progress: "dashboard.subdomainChange.blocker.changeInProgress",
  client_market: "dashboard.subdomainChange.blocker.clientMarket",
  source_client_market: "dashboard.subdomainChange.blocker.sourceClientMarket",
  share_tenants: "dashboard.subdomainChange.blocker.shareTenants",
  process_operation: "dashboard.subdomainChange.blocker.processOperation",
  rate_limited: "dashboard.subdomainChange.blocker.rateLimited",
  share_label_conflict: "dashboard.subdomainChange.blocker.shareLabelConflict",
};

function normalizeInput(value: string) {
  return value.trim().toLowerCase();
}

type PreviewState =
  | { kind: "idle" }
  | { kind: "checking"; subdomain: string }
  | { kind: "ready"; subdomain: string; preview: ClientSubdomainChangePreview }
  | { kind: "error"; subdomain: string; message: string };

/**
 * "Change subdomain" (修改子域). The owner types a name; the Router says
 * whether it is free, or belongs to one of their offline Clients (which is
 * then retired), or why it cannot be used.
 */
export function ClientSubdomainChangeDialog({
  target,
  offlineClients,
  open,
  onOpenChange,
  onCompleted,
}: {
  target: DashboardClient | null;
  /** The user's own offline Clients, offered as one-click names to adopt. */
  offlineClients: DashboardClient[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCompleted: (response: ClientSubdomainChangeResponse) => Promise<void> | void;
}) {
  const { t } = useLocaleText();
  const [value, setValue] = React.useState("");
  const [previewState, setPreviewState] = React.useState<PreviewState>({ kind: "idle" });
  const [confirmation, setConfirmation] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const targetId = target?.installation.id || "";
  const desired = normalizeInput(value);

  // A new target (or reopening) starts from a clean form.
  React.useEffect(() => {
    if (!open) return;
    setValue("");
    setPreviewState({ kind: "idle" });
    setConfirmation("");
    setError("");
  }, [open, targetId]);

  React.useEffect(() => {
    if (!open || !targetId || !desired) {
      setPreviewState({ kind: "idle" });
      return;
    }
    setPreviewState({ kind: "checking", subdomain: desired });
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      previewClientSubdomainChange(targetId, desired, controller.signal)
        .then((preview) => setPreviewState({ kind: "ready", subdomain: desired, preview }))
        .catch((reason: unknown) => {
          if (controller.signal.aborted) return;
          const message = reason instanceof Error ? reason.message : String(reason);
          setPreviewState({ kind: "error", subdomain: desired, message });
        });
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [desired, open, targetId]);

  const preview = previewState.kind === "ready" && previewState.subdomain === desired ? previewState.preview : null;
  const adopting = preview?.status === "own_offline";
  const sourceSubdomain = adopting ? preview?.source?.subdomain || preview?.subdomain || "" : "";
  const confirmationMatches = !adopting || normalizeInput(confirmation) === sourceSubdomain;
  const canSubmit = !!target && !!preview?.available && confirmationMatches && !busy;
  const currentSubdomain = preview?.currentSubdomain || target?.clientTunnel?.subdomain || "-";

  const pick = (subdomain: string) => {
    setValue(subdomain);
    setConfirmation("");
    setError("");
  };

  const submit = async () => {
    if (!target || !preview?.available) return;
    setBusy(true);
    setError("");
    try {
      const response = await changeClientSubdomain(target.installation.id, {
        subdomain: preview.subdomain,
        expectedSourceInstallationId: adopting ? preview.source?.installationId : undefined,
      });
      toast.success(t("dashboard.subdomainChange.success", { subdomain: response.subdomain }));
      if (response.status !== "completed") toast.info(t("dashboard.subdomainChange.pending"));
      if (response.warning) toast.warning(response.warning);
      await onCompleted(response);
      onOpenChange(false);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setError(message);
      toast.danger(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal.Backdrop isOpen={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <Modal.Container placement="center">
        <Modal.Dialog className="light w-[min(600px,calc(100vw-2rem))] max-w-none !bg-white !text-slate-900">
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>{t("dashboard.subdomainChange.title")}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="grid gap-4">
            <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-3">
              <div className="min-w-0">
                <div className="text-xs text-slate-500">{t("dashboard.subdomainChange.current")}</div>
                <div className="truncate font-mono text-sm font-semibold" title={currentSubdomain}>{currentSubdomain}</div>
              </div>
              <ArrowRight className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
              <div className="min-w-0 text-right">
                <div className="text-xs text-slate-500">{t("dashboard.subdomainChange.next")}</div>
                <div
                  className={cn("truncate font-mono text-sm font-semibold", desired ? "text-slate-900" : "text-slate-400")}
                  title={desired || undefined}
                >
                  {desired || "-"}
                </div>
              </div>
            </div>

            <label className="grid gap-1.5 text-sm text-slate-700">
              <span>{t("dashboard.subdomainChange.input")}</span>
              <Input
                value={value}
                onChange={(event) => {
                  setValue(event.target.value);
                  setConfirmation("");
                  setError("");
                }}
                autoFocus
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={30}
                placeholder={t("dashboard.subdomainChange.placeholder")}
                aria-describedby="subdomain-change-status"
              />
              <span className="text-xs text-slate-500">{t("dashboard.subdomainChange.rules")}</span>
            </label>

            {offlineClients.length ? (
              <div className="grid gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  {t("dashboard.subdomainChange.offlineClients")}
                  <span className="ml-1.5 tabular-nums text-slate-400">{offlineClients.length}</span>
                </h3>
                <div className="flex flex-wrap gap-1.5">
                  {offlineClients.map((client) => {
                    const subdomain = client.clientTunnel?.subdomain || "";
                    const on = subdomain === desired;
                    return (
                      <button
                        key={client.installation.id}
                        type="button"
                        aria-pressed={on}
                        onClick={() => pick(subdomain)}
                        className={cn(
                          "inline-flex h-9 max-w-full items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
                          on
                            ? "bg-sky-100 font-semibold text-sky-800"
                            : "bg-slate-100 font-medium text-slate-600 hover:bg-slate-200 hover:text-slate-900",
                        )}
                      >
                        <CircleDot className={cn("h-3.5 w-3.5 shrink-0", on ? "text-sky-600" : "text-slate-400")} aria-hidden />
                        <span className="truncate font-mono">{subdomain}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <div id="subdomain-change-status" aria-live="polite" className="grid gap-3">
              <PreviewStatus state={previewState} preview={preview} desired={desired} />

              {preview && preview.blockers.length ? (
                <ul className="grid gap-1 rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm leading-6 text-amber-900">
                  {preview.blockers.map((blocker) => (
                    <li key={blocker} className="flex items-start gap-2">
                      <TriangleAlert className="mt-1 h-3.5 w-3.5 shrink-0" aria-hidden />
                      <span>{BLOCKER_KEYS[blocker] ? t(BLOCKER_KEYS[blocker]) : blocker}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>

            {preview && (preview.status === "free" || adopting) && preview.shareChanges.length ? (
              <section className="grid gap-2" aria-labelledby="subdomain-change-shares">
                <h3 id="subdomain-change-shares" className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  {t("dashboard.subdomainChange.shares")}
                  <span className="ml-1.5 tabular-nums text-slate-400">{preview.shareChanges.length}</span>
                </h3>
                <ul className="grid gap-1.5 rounded-md border border-slate-200 px-3 py-2.5 text-xs">
                  {preview.shareChanges.map((change) => (
                    <li key={change.shareId} className="grid gap-0.5">
                      <span className="truncate font-medium text-slate-700">{change.shareName || change.shareId}</span>
                      <span className="flex min-w-0 items-center gap-1.5 font-mono text-slate-500">
                        <span className="truncate" title={change.from}>{change.from}</span>
                        <ArrowRight className="h-3 w-3 shrink-0 text-slate-400" aria-hidden />
                        <span className="truncate text-slate-900" title={change.to}>{change.to}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {preview?.status === "free" ? (
              <div className="flex items-start gap-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-3 text-sm leading-6 text-slate-700">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" aria-hidden />
                <div className="grid gap-1">
                  <p>{t("dashboard.subdomainChange.freeNoticeLinks")}</p>
                  <p>{t("dashboard.subdomainChange.freeNoticeRelease", { subdomain: currentSubdomain })}</p>
                </div>
              </div>
            ) : null}

            {adopting && preview ? (
              <>
                <div className="flex items-start gap-3 rounded-md border border-rose-200 bg-rose-50 px-3 py-3 text-sm leading-6 text-rose-900">
                  <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                  <div className="grid gap-1">
                    <p>{t("dashboard.subdomainChange.adoptWarningSource", { subdomain: sourceSubdomain })}</p>
                    <p>
                      {t("dashboard.subdomainChange.adoptWarningShares", {
                        shares: preview.source?.shareCount ?? 0,
                      })}
                    </p>
                    <p>{t("dashboard.subdomainChange.adoptWarningRelease", { subdomain: currentSubdomain })}</p>
                  </div>
                </div>
                <label className="grid gap-1.5 text-sm text-slate-700">
                  <span>{t("dashboard.subdomainChange.confirmPrompt", { subdomain: sourceSubdomain })}</span>
                  <Input
                    value={confirmation}
                    onChange={(event) => setConfirmation(event.target.value)}
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder={sourceSubdomain}
                    aria-label={t("dashboard.subdomainChange.confirmInput")}
                  />
                </label>
              </>
            ) : null}

            {error ? <p className="break-words text-sm text-rose-700" role="alert">{error}</p> : null}
          </Modal.Body>
          <Modal.Footer className="flex flex-wrap items-center gap-2">
            {preview ? (
              <span className="mr-auto text-xs tabular-nums text-slate-500">
                {t("dashboard.subdomainChange.changesLeft", { count: preview.changesLeftToday })}
              </span>
            ) : null}
            <Button variant="ghost" className="h-11" isDisabled={busy} onClick={() => onOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant={adopting ? "danger" : "primary"}
              className="h-11"
              isDisabled={!canSubmit}
              onClick={() => void submit()}
            >
              {busy ? <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden /> : <PencilLine className="h-4 w-4" aria-hidden />}
              {busy
                ? t("dashboard.subdomainChange.running")
                : adopting
                  ? t("dashboard.subdomainChange.confirmAdopt")
                  : t("dashboard.subdomainChange.confirm")}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

function PreviewStatus({
  state,
  preview,
  desired,
}: {
  state: PreviewState;
  preview: ClientSubdomainChangePreview | null;
  desired: string;
}) {
  const { t } = useLocaleText();
  if (!desired || state.kind === "idle") return null;
  if (state.kind === "error" && state.subdomain === desired) {
    return (
      <p className="flex items-start gap-2 break-words text-sm text-rose-700">
        <CircleX className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        {state.message}
      </p>
    );
  }
  if (!preview) {
    return (
      <p className="flex items-center gap-2 text-sm text-slate-500">
        <Loader2 className="h-4 w-4 shrink-0 motion-safe:animate-spin" aria-hidden />
        {t("dashboard.subdomainChange.checking")}
      </p>
    );
  }
  const usable = preview.status === "free" || preview.status === "own_offline";
  const Icon = usable ? CircleCheck : CircleX;
  const text = preview.status === "invalid" && preview.message
    ? `${t(STATUS_KEYS.invalid)}: ${preview.message}`
    : t(STATUS_KEYS[preview.status] || STATUS_KEYS.taken, { subdomain: preview.subdomain });
  return (
    <div className="grid gap-1">
      <p className={cn("flex items-start gap-2 text-sm", usable ? "text-emerald-700" : "text-rose-700")}>
        <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <span className="break-words">{text}</span>
      </p>
      {usable && preview.tunnelUrl ? (
        <p className="truncate pl-6 font-mono text-xs text-slate-500" title={preview.tunnelUrl}>{preview.tunnelUrl}</p>
      ) : null}
    </div>
  );
}
