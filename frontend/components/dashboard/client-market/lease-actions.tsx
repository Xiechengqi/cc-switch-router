"use client";

import * as React from "react";
import { Alert, Button, Modal, TextArea } from "@heroui/react";
import { CompactSelect } from "@/components/common/compact-select";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { ClientUpgradeControl } from "@/components/dashboard/client-upgrade-button";
import { ApiError } from "@/lib/api";
import { onlineMarketError, onlineRequest } from "@/lib/online-client-market";
import { formatWalletUnits } from "@/lib/market-wallet-money";
import {
  previewClientTermination,
  terminationExplanationValid,
  terminationPreviewExpired,
  type ClientTerminationPreviewRead,
  type ClientTerminationRequest,
} from "@/lib/client-termination";

export function LeaseActions({
  id,
  active,
  upgradeTarget,
  canEnd,
  address,
  showConsole = true,
  onChanged,
}: {
  id: string;
  active: boolean;
  upgradeTarget?: string;
  canEnd: boolean;
  address?: string;
  /** Off where the caller already shows a prominent console button. */
  showConsole?: boolean;
  onChanged: () => void;
}) {
  const { t, locale } = useLocaleText();
  const [ending, setEnding] = React.useState(false);
  const [preview, setPreview] = React.useState<ClientTerminationPreviewRead | null>(null);
  const [reason, setReason] = React.useState<ClientTerminationRequest["reason"]>("voluntary");
  const [claim, setClaim] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState("");
  const [error, setError] = React.useState("");
  const shareImpact = preview?.preview.shareImpact;
  const openHref = "/client-market/leases/" + encodeURIComponent(id) + "/open";
  const reset = () => {
    setError("");
    setMessage("");
    setPreview(null);
    setClaim("");
    setReason("voluntary");
  };
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await fn();
    } catch (e) {
      setError(onlineMarketError(e, t));
    } finally {
      setBusy(false);
    }
  }
  const status = (
    <>
      {busy && <span role="status">{t("common.loading")}</span>}
      {message && <span role="status">{message}</span>}
      {error && (
        <span role="alert" className="text-danger">
          {error}
        </span>
      )}
    </>
  );
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {active && showConsole && (
        <>
          <a
            className="inline-flex h-9 items-center rounded font-medium text-accent underline"
            href={openHref}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t("online.console")}
          </a>
          <Button
            size="sm"
            variant="ghost"
            onPress={() =>
              void run(async () => {
                await navigator.clipboard.writeText(address || new URL(openHref, location.origin).href);
                setMessage(t("common.copySuccess"));
              })
            }
          >
            {t("lease.copy")}
          </Button>
        </>
      )}
      {active && upgradeTarget && <ClientUpgradeControl installationId={id} leased upgradeTarget={upgradeTarget} canInspect available />}
      {canEnd && (
        <Button
          size="sm"
          variant="outline"
          isDisabled={busy}
          onPress={() => {
            reset();
            setEnding(true);
          }}
        >
          {t("online.end")}
        </Button>
      )}
      {!ending && status}
      <Modal.Backdrop
        isOpen={ending}
        isDismissable={!busy}
        onOpenChange={(v) => {
          if (!busy) setEnding(v);
        }}
      >
        <Modal.Container placement="center">
          <Modal.Dialog className="w-[min(460px,calc(100vw-2rem))]">
            <Modal.CloseTrigger isDisabled={busy} />
            <Modal.Header className="pr-12">
              <Modal.Heading>{t("online.end")}</Modal.Heading>
            </Modal.Header>
            <Modal.Body className="grid gap-3">
              <p>{t("online.endNotice")}</p>
              {preview && (
                <>
                  <p>
                    {t("clientTermination.compensation")} ·{" "}
                    {formatWalletUnits(preview.preview.compensationUnits, "$", locale)}
                  </p>
                  <p>
                    {t("clientTermination.return")} ·{" "}
                    {formatWalletUnits(preview.preview.returnUnits, "$", locale)}
                  </p>
                  {shareImpact && (shareImpact.listedShares > 0 || shareImpact.openSeatRentals > 0) ? (
                    <Alert status="warning">
                      <div className="grid w-full min-w-0 gap-1">
                        <p className="font-medium">{t("clientTermination.shareImpact")}</p>
                        <dl className="grid gap-1 text-xs tabular-nums">
                          {shareImpact.listedShares > 0 ? (
                            <div className="flex justify-between gap-3">
                              <dt>{t("clientTermination.shareImpactListings")}</dt>
                              <dd>{shareImpact.listedShares.toLocaleString(locale)}</dd>
                            </div>
                          ) : null}
                          {shareImpact.openSeatRentals > 0 ? (
                            <div className="flex justify-between gap-3">
                              <dt>{t("clientTermination.shareImpactRentals")}</dt>
                              <dd>{shareImpact.openSeatRentals.toLocaleString(locale)}</dd>
                            </div>
                          ) : null}
                        </dl>
                      </div>
                    </Alert>
                  ) : null}
                  <div className="grid gap-1.5">
                    <span className="text-xs font-medium text-muted-foreground">{t("clientTermination.reason")}</span>
                    <CompactSelect
                      value={reason}
                      ariaLabel={t("clientTermination.reason")}
                      disabled={busy}
                      triggerClassName="min-h-11 text-sm"
                      onChange={(value) => setReason(value as typeof reason)}
                      options={[
                        { value: "voluntary", label: t("clientTermination.voluntary") },
                        { value: "provider_issue", label: t("clientTermination.providerIssue") },
                        { value: "platform_issue", label: t("clientTermination.platformIssue") },
                      ]}
                    />
                  </div>
                  {reason !== "voluntary" && (
                    <label className="grid gap-1.5">
                      <span className="text-xs font-medium text-muted-foreground">{t("clientTermination.claim")}</span>
                      <TextArea
                        value={claim}
                        rows={3}
                        disabled={busy}
                        onChange={(e) => setClaim(e.target.value)}
                        maxLength={2000}
                      />
                    </label>
                  )}
                </>
              )}
              {status}
            </Modal.Body>
            <Modal.Footer>
              <Button variant="ghost" className="min-h-11" isDisabled={busy} onPress={() => setEnding(false)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="primary"
                className="min-h-11"
                isDisabled={busy || (reason !== "voluntary" && !terminationExplanationValid(claim))}
                onPress={() =>
                  void run(async () => {
                    if (!preview || terminationPreviewExpired(preview)) {
                      setPreview(await previewClientTermination(id));
                      return;
                    }
                    try {
                      await onlineRequest("leases/" + encodeURIComponent(id) + "/end", "POST", {
                        previewId: preview.preview.previewId,
                        reason,
                        claim: reason === "voluntary" ? "" : claim,
                      });
                    } catch (e) {
                      if (e instanceof ApiError && e.status === 409)
                        setPreview(await previewClientTermination(id));
                      throw e;
                    }
                    setEnding(false);
                    reset();
                    onChanged();
                  })
                }
              >
                {t(preview ? "online.end" : "online.previewExit")}
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </div>
  );
}
