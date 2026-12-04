"use client";
/* Entering voucher codes to redeem, shared by "Mine" in the voucher market
 * and the wallet's redeem panel. Codes typed or pasted into the field turn
 * into chips, so a paste of many codes stays readable and a typo shows on the
 * one code it is in. A run redeems the chips one by one; the one being
 * redeemed pulses, redeemed ones leave, and the first refusal stays marked
 * with the rest after it, ready to fix or retry. */
import * as React from "react";
import { Loader2, Ticket, X } from "lucide-react";
import { notifyMarketBalanceChanged } from "@/lib/market-balance-events";
import {
  isVoucherCode,
  splitVoucherCodes,
  VOUCHER_CODES_PER_SUBMIT,
} from "@/lib/market-vouchers";
import { cn } from "@/lib/utils";
import { useVText, type Actions } from "./voucher-controls";

/** Line breaks, commas and semicolons always end a code; a space may sit inside one (`AbCd 2345`). */
const HARD_SEPARATOR = /[\n\r,;，；]/;
const LAST_SEGMENT = /[^\s,;，；]*$/;

const unique = (codes: string[]) => [...new Set(codes)];

/**
 * The codes on the way to being redeemed: `chips` are finished codes, `draft`
 * is what is being typed. A code is finished by a line break, comma or
 * semicolon, by Enter, by a space after a whole code, or by a paste.
 */
export function useVoucherCodeEntry() {
  const [chips, setChips] = React.useState<string[]>([]);
  const [draft, setDraft] = React.useState("");
  const codes = React.useMemo(
    () => unique([...chips, ...splitVoucherCodes(draft)]),
    [chips, draft],
  );
  const invalid = codes.find((code) => !isVoucherCode(code));
  const tooMany = codes.length > VOUCHER_CODES_PER_SUBMIT;
  const add = (more: string[]) => setChips((old) => unique([...old, ...more]));

  /** The field's new text; `whole` (a paste, Enter, blur) finishes all of it. */
  const type = (value: string, whole = false) => {
    const parts = splitVoucherCodes(value);
    if (whole || HARD_SEPARATOR.test(value)) {
      add(parts);
      setDraft("");
    } else if (
      /\s$/.test(value) &&
      parts.length &&
      parts.every(isVoucherCode)
    ) {
      add(parts);
      setDraft("");
    } else if (parts.length > 1 && parts.slice(0, -1).every(isVoucherCode)) {
      add(parts.slice(0, -1));
      setDraft(value.match(LAST_SEGMENT)?.[0] ?? "");
    } else setDraft(value);
  };
  return {
    chips,
    draft,
    codes,
    invalid,
    tooMany,
    ready: codes.length > 0 && !invalid && !tooMany,
    type,
    /** Finishes what is typed so far. */
    settle: () => type(draft, true),
    remove: (code: string) => setChips((old) => old.filter((c) => c !== code)),
    /** Backspace in an empty field takes the last chip back to edit. */
    reopenLast: () => {
      const last = chips.at(-1);
      if (last === undefined) return false;
      setChips(chips.slice(0, -1));
      setDraft(last);
      return true;
    },
    /** After a run: only these codes stay. */
    keep: (left: string[]) => {
      setChips(left);
      setDraft("");
    },
  };
}
export type VoucherCodeEntry = ReturnType<typeof useVoucherCodeEntry>;

export type VoucherRedeemResult = {
  cards: number;
  minor: number;
  left: number;
};

/**
 * Redeems the entry's codes in order, each as its own quiet command, and
 * reloads the cards and the balance once at the end. The first refusal stops
 * the run; its error is `work`'s, filed under `scope`.
 */
export function useVoucherCodeRedeem(
  work: Actions,
  entry: VoucherCodeEntry,
  scope?: string,
) {
  const [progress, setProgress] = React.useState<{
    done: number;
    count: number;
    current: string;
  } | null>(null);
  const [failed, setFailed] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<VoucherRedeemResult | null>(null);
  const submit = async () => {
    if (!entry.ready || progress || work.busy) return;
    const { codes } = entry;
    entry.keep(codes);
    setResult(null);
    setFailed(null);
    let done = 0;
    let minor = 0;
    for (const code of codes) {
      setProgress({ done, count: codes.length, current: code });
      const receipt = await work.run(
        { action: "redeemCode", code },
        undefined,
        {
          success: "",
          quiet: true,
          scope,
        },
      );
      if (!receipt) {
        setFailed(code);
        break;
      }
      done += 1;
      minor += receipt.creditedMinor ?? 0;
    }
    setProgress(null);
    entry.keep(codes.slice(done));
    if (!done) return;
    setResult({ cards: done, minor, left: codes.length - done });
    work.refresh();
    if (work.actor) notifyMarketBalanceChanged(work.actor);
  };
  return {
    progress,
    failed,
    result,
    running: progress !== null,
    submit,
    /** An edit hides the last run's outcome. */
    reset: () => {
      setResult(null);
      setFailed(null);
    },
  };
}

/** `AbCd2345` as `AbCd 2345`, the way cards show it; anything else as typed. */
function grouped(code: string) {
  return code.length === 8 ? `${code.slice(0, 4)} ${code.slice(4)}` : code;
}

/**
 * The field: chips, then the text being typed, then `action` (the submit
 * button) at the end of the same box. Click anywhere in the box to type.
 */
export function VoucherCodeField({
  entry,
  id,
  label,
  describedBy,
  placeholder,
  disabled = false,
  current = null,
  failed = null,
  onEdit,
  action,
  className,
}: {
  entry: VoucherCodeEntry;
  id?: string;
  /** The field's accessible name. */
  label: string;
  describedBy?: string;
  placeholder: string;
  disabled?: boolean;
  /** The code being redeemed now. */
  current?: string | null;
  /** The code the last run stopped at. */
  failed?: string | null;
  /** Any change to the codes, so callers can clear an old result or error. */
  onEdit?: () => void;
  action?: React.ReactNode;
  className?: string;
}) {
  const t = useVText();
  const input = React.useRef<HTMLInputElement>(null);
  const bad = !!entry.invalid || entry.tooMany;
  const edit =
    <A extends unknown[]>(fn: (...args: A) => unknown) =>
    (...args: A) => {
      fn(...args);
      onEdit?.();
    };
  return (
    <div
      className={cn(
        "flex min-h-11 min-w-0 cursor-text flex-wrap items-center gap-1.5 rounded-xl border bg-white py-1 pl-3 pr-1 shadow-sm transition-colors focus-within:outline focus-within:outline-2 focus-within:outline-offset-[-2px] focus-within:outline-ring",
        bad ? "border-rose-400" : "border-input hover:border-slate-400",
        disabled && "cursor-not-allowed bg-slate-50",
        className,
      )}
      onClick={(e) => {
        if (e.target === e.currentTarget) input.current?.focus();
      }}
    >
      <Ticket className="size-4 shrink-0 text-slate-400" aria-hidden />
      {entry.chips.length ? (
        <ul
          role="list"
          aria-label={t("Codes to redeem", "待兑换卡密")}
          className="contents"
        >
          {entry.chips.map((code) => {
            const valid = isVoucherCode(code);
            const running = code === current;
            const stopped = code === failed;
            return (
              <li
                key={code}
                className={cn(
                  "inline-flex h-7 max-w-full items-center gap-0.5 rounded-md border pl-2 font-mono text-xs tracking-wide",
                  running
                    ? "border-sky-300 bg-sky-50 text-sky-800"
                    : !valid || stopped
                      ? "border-rose-300 bg-rose-50 text-rose-800"
                      : "border-slate-300 bg-slate-50 text-slate-800",
                  disabled || running ? "pr-2" : "pr-0.5",
                )}
                title={
                  valid
                    ? undefined
                    : t(
                        "Not a voucher code: 8 letters and digits, or an older VC- code",
                        "不是卡密：卡密为 8 位字母和数字，或 VC- 开头的旧格式",
                      )
                }
              >
                {running ? (
                  <Loader2
                    className="mr-1 size-3 shrink-0 animate-spin motion-reduce:animate-none"
                    aria-hidden
                  />
                ) : null}
                <span className="min-w-0 truncate">{grouped(code)}</span>
                {!valid ? (
                  <span className="sr-only">
                    {t(" (invalid)", "（格式不对）")}
                  </span>
                ) : null}
                {disabled || running ? null : (
                  <button
                    type="button"
                    aria-label={t(`Remove ${code}`, `移除 ${code}`)}
                    className="grid size-6 shrink-0 place-items-center rounded text-current opacity-60 transition-opacity hover:bg-black/5 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    onClick={edit(() => {
                      entry.remove(code);
                      input.current?.focus();
                    })}
                  >
                    <X className="size-3" aria-hidden />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      <input
        ref={input}
        id={id}
        value={entry.draft}
        disabled={disabled}
        aria-label={label}
        aria-describedby={describedBy}
        aria-invalid={bad}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="go"
        placeholder={entry.chips.length ? "" : placeholder}
        // The box draws the focus ring; the bare input stays plain.
        className="h-8 min-w-[8.5rem] flex-1 bg-transparent font-mono text-sm tracking-wide text-slate-900 outline-none placeholder:font-sans placeholder:tracking-normal placeholder:text-muted-foreground/60 focus-visible:outline-none disabled:cursor-not-allowed"
        onChange={edit((e: React.ChangeEvent<HTMLInputElement>) =>
          entry.type(e.target.value),
        )}
        // A single-line field drops line breaks from a paste; read the raw text.
        onPaste={edit((e: React.ClipboardEvent<HTMLInputElement>) => {
          const text = e.clipboardData.getData("text");
          if (!text) return;
          e.preventDefault();
          const el = e.currentTarget;
          const start = el.selectionStart ?? entry.draft.length;
          const end = el.selectionEnd ?? start;
          entry.type(
            entry.draft.slice(0, start) + text + entry.draft.slice(end),
            true,
          );
        })}
        onKeyDown={(e) => {
          if (e.key === "Backspace" && !entry.draft && entry.reopenLast()) {
            e.preventDefault();
            onEdit?.();
          }
          // Enter submits the form; the typed code becomes a chip first.
          if (e.key === "Enter" && entry.draft) entry.settle();
        }}
        // Leaving the field finishes whole codes; a half-typed one stays text.
        onBlur={() => {
          const parts = splitVoucherCodes(entry.draft);
          if (parts.length && parts.every(isVoucherCode)) entry.settle();
        }}
      />
      {action ? (
        <div className="ml-auto flex shrink-0 items-center">{action}</div>
      ) : null}
    </div>
  );
}
