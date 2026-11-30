"use client";

import { Button, Modal } from "@heroui/react";
import { Loader2, Radar } from "lucide-react";
import * as React from "react";
import { CompactSelect } from "@/components/common/compact-select";
import { useLocaleText } from "@/components/i18n/locale-provider";
import {
  COMPACT_INPUT_CLASS,
  Feedback,
  RadioTabs,
  useAgentDetectionErrorText,
} from "@/components/settings/agent-detection-shared";
import {
  CAPTURE_FILTERS,
  CAPTURE_LIMITS,
  agentDetectionErrorCode,
  captureInvalidField,
  charLength,
  defaultCaptureStartDraft,
  validateCaptureStartDraft,
  type CaptureStartDraft,
  type CaptureStartField,
  type CaptureStartFieldError,
} from "@/lib/agent-detection";
import { startAgentCapture } from "@/lib/api";
import type { MessageKey } from "@/lib/i18n";
import type { CaptureFilter, CaptureScope, CaptureSession } from "@/lib/types";

const FIELD_RANGES: Partial<Record<CaptureStartField, { min: number; max: number }>> = {
  durationMinutes: CAPTURE_LIMITS.durationMinutes,
  sampleRatePercent: CAPTURE_LIMITS.sampleRatePercent,
  maxSignatures: CAPTURE_LIMITS.maxSignatures,
};

export function AgentCaptureStartDialog({
  open,
  onOpenChange,
  onStarted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStarted: (capture: CaptureSession) => void;
}) {
  const { t } = useLocaleText();
  const errorText = useAgentDetectionErrorText();
  const [draft, setDraft] = React.useState<CaptureStartDraft>(defaultCaptureStartDraft);
  const [errors, setErrors] = React.useState<Partial<Record<CaptureStartField, CaptureStartFieldError>>>({});
  const [submitted, setSubmitted] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const baseId = React.useId();

  React.useEffect(() => {
    if (!open) return;
    setDraft(defaultCaptureStartDraft());
    setErrors({});
    setSubmitted(false);
    setError("");
  }, [open]);

  const update = (patch: Partial<CaptureStartDraft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    // Re-validate live only after the first submit, so the form does not shout while typing.
    if (submitted) {
      const result = validateCaptureStartDraft(next);
      setErrors(result.ok ? {} : result.errors);
    }
  };

  const fieldMessage = (field: CaptureStartField) => {
    const code = errors[field];
    if (!code) return "";
    const range = FIELD_RANGES[field];
    return t(`operations.agentDetection.field.${code}` as MessageKey, {
      min: range?.min ?? 0,
      max: field === "reason" ? CAPTURE_LIMITS.reason.max : range?.max ?? 0,
    });
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setSubmitted(true);
    const result = validateCaptureStartDraft(draft);
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setErrors({});
    setBusy(true);
    setError("");
    try {
      const response = await startAgentCapture(result.body);
      onStarted(response.capture);
      onOpenChange(false);
    } catch (cause) {
      const code = agentDetectionErrorCode(cause);
      if (code === "agent_capture_user_not_found") {
        setErrors({ email: "email" });
      } else if (code === "agent_capture_invalid") {
        const field = captureInvalidField((cause as { details?: { field?: unknown } }).details?.field);
        if (field) setErrors({ [field]: field === "reason" ? "tooLong" : "range" });
      }
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const fieldProps = (field: CaptureStartField) => {
    const message = fieldMessage(field);
    return {
      id: `${baseId}-${field}`,
      "aria-invalid": message ? true : undefined,
      "aria-describedby": `${baseId}-${field}-hint`,
    };
  };

  const hint = (field: CaptureStartField, text: string) => {
    const message = fieldMessage(field);
    return (
      <span id={`${baseId}-${field}-hint`} className={message ? "text-xs text-rose-700" : "text-xs text-slate-400"}>
        {message || text}
      </span>
    );
  };

  const numberField = (field: "durationMinutes" | "sampleRatePercent" | "maxSignatures", label: string, help: string) => {
    const range = FIELD_RANGES[field]!;
    return (
      <div className="grid content-start gap-1">
        <label htmlFor={`${baseId}-${field}`} className="text-xs font-medium text-slate-700">{label}</label>
        <input
          {...fieldProps(field)}
          className={COMPACT_INPUT_CLASS}
          type="number"
          inputMode="numeric"
          min={range.min}
          max={range.max}
          step={1}
          value={draft[field]}
          disabled={busy}
          onChange={(event) => update({ [field]: event.target.value } as Partial<CaptureStartDraft>)}
        />
        {hint(field, help)}
      </div>
    );
  };

  const reasonLength = charLength(draft.reason.trim());

  return (
    <Modal.Backdrop isOpen={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <Modal.Container placement="center">
        <Modal.Dialog className="light w-[min(620px,calc(100vw-2rem))] max-w-none !bg-white !text-slate-900">
          <form onSubmit={(event) => void submit(event)} noValidate>
            <Modal.Header><Modal.Heading>{t("operations.agentDetection.start.title")}</Modal.Heading></Modal.Header>
            <Modal.Body className="grid max-h-[75vh] gap-4 overflow-y-auto">
              <p className="text-sm leading-6 text-slate-600">{t("operations.agentDetection.start.intro")}</p>

              <div className="grid gap-1.5">
                <span id={`${baseId}-scope-label`} className="text-xs font-medium text-slate-700">{t("operations.agentDetection.start.scope")}</span>
                <RadioTabs<CaptureScope>
                  ariaLabelledby={`${baseId}-scope-label`}
                  value={draft.scope}
                  selectOnFocus
                  disabled={busy}
                  onSelect={(scope) => update({ scope })}
                  options={[
                    { value: "all", label: t("operations.agentDetection.capture.scope.all") },
                    { value: "user", label: t("operations.agentDetection.capture.scope.user") },
                  ]}
                />
              </div>

              {draft.scope === "user" ? (
                <div className="grid gap-1">
                  <label htmlFor={`${baseId}-email`} className="text-xs font-medium text-slate-700">{t("operations.agentDetection.start.email")}</label>
                  <input
                    {...fieldProps("email")}
                    className={COMPACT_INPUT_CLASS}
                    type="email"
                    autoComplete="off"
                    value={draft.email}
                    disabled={busy}
                    onChange={(event) => update({ email: event.target.value })}
                  />
                  {hint("email", t("operations.agentDetection.start.emailHint"))}
                </div>
              ) : null}

              <div className="grid gap-1">
                <span className="text-xs font-medium text-slate-700">{t("operations.agentDetection.start.filter")}</span>
                <CompactSelect
                  value={draft.filter}
                  ariaLabel={t("operations.agentDetection.start.filter")}
                  disabled={busy}
                  className="w-full"
                  triggerClassName="min-h-9 w-full"
                  onChange={(value) => update({ filter: value as CaptureFilter })}
                  options={CAPTURE_FILTERS.map((filter) => ({ value: filter, label: t(`operations.agentDetection.capture.filter.${filter}`) }))}
                />
              </div>

              <div className="grid gap-4 sm:grid-cols-3">
                {numberField("durationMinutes", t("operations.agentDetection.start.duration"), t("operations.agentDetection.start.durationHint"))}
                {numberField("sampleRatePercent", t("operations.agentDetection.start.sampleRate"), t("operations.agentDetection.start.sampleRateHint"))}
                {numberField("maxSignatures", t("operations.agentDetection.start.maxSignatures"), t("operations.agentDetection.start.maxSignaturesHint"))}
              </div>

              <div className="grid gap-1">
                <div className="flex items-baseline justify-between gap-2">
                  <label htmlFor={`${baseId}-reason`} className="text-xs font-medium text-slate-700">{t("operations.agentDetection.start.reason")}</label>
                  <span className={reasonLength > CAPTURE_LIMITS.reason.max ? "text-xs tabular-nums text-rose-700" : "text-xs tabular-nums text-slate-400"} aria-hidden="true">
                    {reasonLength}/{CAPTURE_LIMITS.reason.max}
                  </span>
                </div>
                <textarea
                  {...fieldProps("reason")}
                  className={`${COMPACT_INPUT_CLASS} h-auto min-h-20 py-2`}
                  rows={3}
                  required
                  value={draft.reason}
                  disabled={busy}
                  onChange={(event) => update({ reason: event.target.value })}
                />
                {hint("reason", t("operations.agentDetection.start.reasonHint"))}
              </div>

              <p className="text-xs leading-5 text-slate-500">{t("operations.agentDetection.start.notice")}</p>
              <Feedback error={error} />
            </Modal.Body>
            <Modal.Footer>
              <Button variant="ghost" isDisabled={busy} onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
              <Button type="submit" variant="primary" isDisabled={busy}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Radar className="h-4 w-4" />}
                {t("operations.agentDetection.start.submit")}
              </Button>
            </Modal.Footer>
          </form>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
