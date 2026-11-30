"use client";

import * as React from "react";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { agentDetectionErrorKey } from "@/lib/agent-detection";
import type { MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";

// Classes copied one for one from the Share Market filter tabs (market-listing-filters.tsx).
export const CHOICE_TAB_CLASS =
  "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
export const CHOICE_TAB_ON = "bg-sky-100 font-semibold text-sky-800";
export const CHOICE_TAB_OFF = "bg-slate-100 font-medium text-slate-600 hover:bg-slate-200 hover:text-slate-900";
export const CHOICE_TAB_DISABLED = "cursor-not-allowed opacity-50 hover:bg-slate-100 hover:text-slate-600";

export const SECTION_HEADING_CLASS = "shrink-0 whitespace-nowrap text-xs font-semibold uppercase tracking-wide";

// Compact h-9 text field, same treatment as the Share Market search box.
export const COMPACT_INPUT_CLASS =
  "h-9 min-w-0 rounded-md border border-slate-200 bg-white px-2.5 text-sm shadow-sm hover:border-slate-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary aria-[invalid=true]:border-rose-400 disabled:cursor-not-allowed disabled:opacity-50 placeholder:text-slate-400";

export function choiceTabClass(on: boolean, disabled = false) {
  return cn(CHOICE_TAB_CLASS, on ? CHOICE_TAB_ON : CHOICE_TAB_OFF, !on && disabled ? CHOICE_TAB_DISABLED : null);
}

/** Dashboard section heading with an optional count; `tone="attention"` is the amber lane. */
export function SectionHeading({
  id,
  count,
  tone = "default",
  hideZero = true,
  children,
}: {
  id?: string;
  count?: number;
  tone?: "default" | "attention";
  hideZero?: boolean;
  children: React.ReactNode;
}) {
  const showCount = typeof count === "number" && (count > 0 || !hideZero);
  return (
    <h3 id={id} className={cn(SECTION_HEADING_CLASS, tone === "attention" ? "text-amber-700" : "text-slate-500")}>
      {children}
      {showCount ? <span className={cn("ml-1.5 tabular-nums", tone === "attention" ? "text-amber-600" : "text-slate-400")}>{count}</span> : null}
    </h3>
  );
}

export type RadioTabOption<T extends string> = { value: T; label: React.ReactNode; disabled?: boolean };

/**
 * A saved choice (not a filter) drawn as filter tabs: `role="radiogroup"` with roving focus.
 * Arrow keys / Home / End move focus. With `selectOnFocus` they also pick the option (plain
 * form fields); without it, Enter / Space / click picks, so a confirm step can follow.
 */
export function RadioTabs<T extends string>({
  value,
  options,
  onSelect,
  ariaLabel,
  ariaLabelledby,
  disabled = false,
  selectOnFocus = false,
  className,
}: {
  value: T;
  options: Array<RadioTabOption<T>>;
  onSelect: (value: T) => void;
  ariaLabel?: string;
  ariaLabelledby?: string;
  disabled?: boolean;
  selectOnFocus?: boolean;
  className?: string;
}) {
  const refs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const enabled = options.map((option, index) => (!disabled && !option.disabled ? index : -1)).filter((index) => index >= 0);
  const checkedIndex = options.findIndex((option) => option.value === value);
  const tabStop = checkedIndex >= 0 && enabled.includes(checkedIndex) ? checkedIndex : enabled[0] ?? -1;
  const onKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!enabled.length) return;
    const position = Math.max(0, enabled.indexOf(index));
    let next: number | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next = enabled[(position + 1) % enabled.length];
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = enabled[(position - 1 + enabled.length) % enabled.length];
    else if (event.key === "Home") next = enabled[0];
    else if (event.key === "End") next = enabled[enabled.length - 1];
    if (next === null) return;
    event.preventDefault();
    refs.current[next]?.focus();
    if (selectOnFocus) onSelect(options[next].value);
  };
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledby}
      aria-disabled={disabled || undefined}
      className={cn("flex min-w-0 flex-wrap items-center gap-1", className)}
    >
      {options.map((option, index) => {
        const checked = option.value === value;
        const optionDisabled = disabled || !!option.disabled;
        return (
          <button
            key={option.value}
            ref={(node) => {
              refs.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            disabled={optionDisabled}
            tabIndex={index === tabStop ? 0 : -1}
            className={choiceTabClass(checked, optionDisabled)}
            onKeyDown={(event) => onKeyDown(event, index)}
            onClick={() => {
              if (!checked) onSelect(option.value);
            }}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export function formatDateTime(value: string | null | undefined, locale: string) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

/** Localised text for an Agent-detection API failure; falls back to the server message. */
export function useAgentDetectionErrorText() {
  const { t } = useLocaleText();
  return React.useCallback(
    (cause: unknown) => {
      const key = agentDetectionErrorKey(cause);
      if (key) {
        const details = (cause as { details?: Record<string, unknown> }).details ?? {};
        const values: Record<string, string | number> = { currentVersion: "?", field: "?" };
        for (const [name, raw] of Object.entries(details)) {
          if (typeof raw === "string" || typeof raw === "number") values[name] = raw;
        }
        return t(key as MessageKey, values);
      }
      return cause instanceof Error ? cause.message : String(cause);
    },
    [t],
  );
}

/** Inline feedback line: rose for errors, emerald for success, as elsewhere in the dashboard. */
export function Feedback({ error, notice }: { error?: string; notice?: string }) {
  if (error) return <p role="alert" className="border-l-2 border-rose-400 bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>;
  if (notice) return <p role="status" className="text-sm text-emerald-700">{notice}</p>;
  return null;
}
