"use client";

import * as React from "react";
import { Alert, Button, Card } from "@heroui/react";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { authFetch } from "@/lib/auth";
import { parseJson } from "@/lib/api";

type Settings = {
  mode: "off" | "browse" | "public";
  name: string;
  extraSeeds: string[];
  blockedOrigins: string[];
};
type PeerStatus =
  | "blocked"
  | "conflict"
  | "withdrawn"
  | "suspect"
  | "online"
  | "degraded"
  | "candidate"
  | "unavailable";
type Peer = {
  origin: string;
  source: string;
  status: PeerStatus;
  lastVerified: number;
  lastAttempt: number;
  nextProbe: number;
  error: string | null;
  pinnedId: string | null;
  conflictingId: string | null;
};
type Status = {
  revision: number;
  settings: Settings;
  origin: string;
  publicOrigin: boolean;
  publicDns: boolean;
  effectiveMode: Settings["mode"];
  seeds: string[];
  peerId: string;
  storageError: string | null;
  peers: Peer[];
};
const endpoint = "/v1/admin/federation";
const field =
  "w-full rounded-lg border border-input bg-background px-3 py-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary";
const lines = (text: string) =>
  text
    .split("\n")
    .map((v) => v.trim())
    .filter(Boolean);
const date = (s: number) => (s ? new Date(s * 1000).toLocaleString() : "—");

export function FederationPanel({ canEdit }: { canEdit: boolean }) {
  const { t } = useLocaleText();
  const [state, setState] = React.useState<Status | null>(null);
  const [draft, setDraft] = React.useState<Settings | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [loadError, setLoadError] = React.useState("");
  const [saved, setSaved] = React.useState(false);
  const refresh = React.useCallback(async (signal?: AbortSignal) => {
    try {
      const next = await parseJson<Status>(await authFetch(endpoint, { cache: "no-store", signal }));
      if (signal?.aborted) return;
      setState((previous) => (previous && previous.revision > next.revision ? previous : next));
      setDraft((previous) => previous ?? next.settings);
      setLoadError("");
    } catch (e) {
      if (!signal?.aborted) setLoadError(String(e));
    }
  }, []);
  React.useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh(controller.signal);
    }, 30_000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [refresh]);

  const [base, setBase] = React.useState<number | null>(null);
  const edit = (patch: Partial<Settings>) => {
    if (!state) return;
    setSaved(false);
    setBase((previous) => previous ?? state.revision);
    setDraft((previous) => ({
      ...(base === null ? state.settings : (previous ?? state.settings)),
      ...patch,
    }));
  };
  const apply = async (path: string, method: string, body: object) => {
    if (!canEdit || busy) return;
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      const next = await parseJson<Status>(
        await authFetch(path, {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      setState(next);
      setDraft(next.settings);
      setBase(null);
      setSaved(true);
      setLoadError("");
    } catch (e) {
      setError(String(e));
      await refresh();
    } finally {
      setBusy(false);
    }
  };
  const value = base === null ? state?.settings : draft;
  const disabled = busy || !canEdit || Boolean(state?.storageError);
  return (
    <Card className="rounded-lg">
      <Card.Header>
        <Card.Title>{t("settings.section.federation")}</Card.Title>
      </Card.Header>
      <Card.Content className="grid gap-4">
        {(error || loadError) && <Alert status="danger">{error || loadError}</Alert>}
        {state?.storageError && <Alert status="danger">{state.storageError}</Alert>}
        {!state || !value ? (
          <span>{t("common.loading")}</span>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="grid gap-1 text-sm">
                {t("federation.mode")}
                <select
                  className={field}
                  disabled={disabled || !state.publicOrigin}
                  value={value.mode}
                  onChange={(e) => edit({ mode: e.target.value as Settings["mode"] })}
                >
                  {(["off", "browse", "public"] as const).map((m) => (
                    <option key={m} value={m}>
                      {t(`federation.mode.${m}`)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                {t("federation.name")}
                <input
                  className={field}
                  value={value.name}
                  disabled={disabled}
                  maxLength={60}
                  placeholder={state.origin}
                  onChange={(e) => edit({ name: e.target.value })}
                />
              </label>
            </div>
            {!state.publicOrigin && <p className="text-sm text-slate-600">{t("federation.localOnly")}</p>}
            <details className="rounded-lg border border-slate-300 p-3">
              <summary className="cursor-pointer text-sm font-medium">{t("federation.advanced")}</summary>
              <div className="mt-3 grid gap-3 text-sm">
                <p>
                  {t("federation.seeds")} · {state.seeds.join(", ")}
                </p>
                {(["extraSeeds", "blockedOrigins"] as const).map((k) => (
                  <label key={k} className="grid gap-1">
                    {t(k === "extraSeeds" ? "federation.extra" : "federation.blocked")}
                    <textarea
                      rows={2}
                      className={field}
                      disabled={disabled}
                      value={value[k].join("\n")}
                      onChange={(e) => edit({ [k]: e.target.value.split("\n") })}
                    />
                  </label>
                ))}
                <p className="break-all">
                  {t("federation.identity")} · <code>{state.peerId}</code>
                </p>
                {canEdit && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="justify-self-start"
                    isDisabled={disabled || base !== null}
                    onPress={() => {
                      if (window.confirm(t("federation.confirmRotate")))
                        void apply(endpoint + "/identity", "POST", {
                          action: "rotate",
                          expectedRevision: state.revision,
                        });
                    }}
                  >
                    {t("federation.rotate")}
                  </Button>
                )}
              </div>
            </details>
            {canEdit && (
              <div className="flex items-center gap-2">
                <Button
                  variant="primary"
                  isDisabled={disabled || base === null}
                  onPress={() =>
                    void apply(endpoint, "PUT", {
                      expectedRevision: base,
                      settings: {
                        ...value,
                        extraSeeds: lines(value.extraSeeds.join("\n")),
                        blockedOrigins: lines(value.blockedOrigins.join("\n")),
                      },
                    })
                  }
                >
                  {t("common.save")}
                </Button>
                {base !== null && (
                  <Button
                    variant="ghost"
                    isDisabled={busy}
                    onPress={() => {
                      setBase(null);
                      setDraft(state.settings);
                      setError("");
                    }}
                  >
                    {t("common.reset")}
                  </Button>
                )}
                {saved && (
                  <span role="status" className="text-sm text-slate-600">
                    {t("federation.saved")}
                  </span>
                )}
              </div>
            )}
            {state.effectiveMode !== "off" &&
              (!state.publicDns ||
                (state.peers.some((p) => p.lastAttempt) &&
                  state.peers.every((p) => p.status === "unavailable" || p.status === "candidate"))) && (
                <Alert status="warning">{t("federation.isolated")}</Alert>
              )}
            {state.peers.length > 0 && (
              <section className="grid gap-2">
                <h3 className="text-sm font-semibold text-slate-800">
                  {t("federation.peers")} · {state.peers.length}
                </h3>
                {state.peers.map((p) => (
                  <div
                    key={p.origin}
                    className="grid gap-1 border-t border-border py-2 text-xs text-slate-600"
                  >
                    <div className="flex flex-wrap gap-2">
                      <strong className="break-all text-sm text-slate-900">{p.origin}</strong>
                      <span>{t(`federation.status.${p.status}`)}</span>
                    </div>
                    <span className="break-all">
                      {t("federation.source")} ·{" "}
                      {p.source === "seed" || p.source === "operator" || p.source === "legacy"
                        ? t(`federation.source.${p.source}`)
                        : p.source}
                    </span>
                    <span>
                      {t("federation.last")} · {date(p.lastVerified)}　{t("federation.next")} ·{" "}
                      {date(p.nextProbe)} {p.error && ` · ${p.error}`}
                    </span>
                    {p.conflictingId && (
                      <div className="grid gap-1">
                        {p.pinnedId && (
                          <span>
                            {t("federation.pinnedId")} · <code className="break-all">{p.pinnedId}</code>
                          </span>
                        )}
                        <span>
                          {t("federation.observedId")} · <code className="break-all">{p.conflictingId}</code>
                        </span>
                        {canEdit && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="justify-self-start"
                            isDisabled={disabled || base !== null}
                            onPress={() => {
                              if (window.confirm(t("federation.confirmAccept")))
                                void apply(endpoint + "/identity", "POST", {
                                  action: "accept",
                                  expectedRevision: state.revision,
                                  origin: p.origin,
                                  expectedPeerId: p.conflictingId,
                                });
                            }}
                          >
                            {t("federation.accept")}
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </section>
            )}
          </>
        )}
      </Card.Content>
    </Card>
  );
}
