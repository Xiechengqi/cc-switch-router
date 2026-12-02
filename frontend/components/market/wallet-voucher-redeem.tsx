"use client";

/* Redeem straight into the balance from the navbar dialog: cards held on the
 * site (bought in the market, or issued and not listed) by face value, and
 * codes pasted from an exported TXT, one per line. It runs the voucher
 * market's own commands, so errors read the same and the balance above
 * refreshes after every credit.
 */

import * as React from "react";
import { Button } from "@heroui/react";
import { Ticket } from "lucide-react";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { useVoucherActions, useVoucherView } from "@/components/dashboard/voucher-market/voucher-controls";
import { faceLabel, money, voucherMaxBatch, type VoucherCommand, type VoucherInventoryRow } from "@/lib/market-vouchers";

const CODE = /^VC-[A-F0-9]{48}$/;
/** Codes per submit: each is its own command, so a paste stays bounded. */
const MAX_CODES = 20;

/** Codes in a paste: any whitespace, comma or semicolon separates them. */
function parseCodes(text: string) {
  const codes = [...new Set(text.split(/[\s,;，；]+/).map((s) => s.toUpperCase()).filter(Boolean))];
  return { codes, invalid: codes.find((code) => !CODE.test(code)) };
}

type Result = { cards: number; minor: number; left: number };

export function WalletVoucherRedeem({ actor, disabled, onBusyChange }: {
  actor: string;
  /** Another action in the dialog is running (a top-up). */
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
}) {
  const { t } = useLocaleText();
  const work = useVoucherActions(actor);
  const inventory = useVoucherView<{ items: VoucherInventoryRow[] }>("inventory", work);
  const held = (inventory.data?.items ?? []).filter((row) => row.held > 0);
  const [text, setText] = React.useState("");
  const [progress, setProgress] = React.useState<{ done: number; count: number } | null>(null);
  const [result, setResult] = React.useState<Result | null>(null);
  const busy = progress !== null || work.busy;
  const locked = busy || disabled;
  const { codes, invalid } = parseCodes(text);
  const tooMany = codes.length > MAX_CODES;
  const canRedeem = codes.length > 0 && !invalid && !tooMany && !locked;

  React.useEffect(() => { onBusyChange(busy); }, [busy, onBusyChange]);
  React.useEffect(() => () => onBusyChange(false), [onBusyChange]);

  /** Runs the commands in order and stops at the first refusal, whose error stays shown. */
  async function redeem(commands: VoucherCommand[]) {
    setResult(null);
    setProgress({ done: 0, count: commands.length });
    let done = 0;
    let cards = 0;
    let minor = 0;
    for (const command of commands) {
      // One summary line below replaces a toast per card.
      const receipt = await work.run(command, undefined, { success: "" });
      if (!receipt) break;
      done += 1;
      cards += command.action === "redeemHeld" ? command.quantity : 1;
      minor += receipt.creditedMinor ?? 0;
      setProgress({ done, count: commands.length });
    }
    setProgress(null);
    if (done) setResult({ cards, minor, left: commands.length - done });
    return done;
  }

  const redeemHeld = (row: VoucherInventoryRow) => {
    const commands: VoucherCommand[] = [];
    for (let left = row.held; left > 0; left -= voucherMaxBatch)
      commands.push({ action: "redeemHeld", faceMinor: row.faceMinor, quantity: Math.min(left, voucherMaxBatch) });
    void redeem(commands);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canRedeem) return;
    const done = await redeem(codes.map((code) => ({ action: "redeemCode", code })));
    // Redeemed codes leave the box; the refused one and the rest stay to retry.
    setText(codes.slice(done).join("\n"));
  };

  const hint = invalid
    ? t("walletVoucher.codeInvalid", { code: invalid.length > 14 ? `${invalid.slice(0, 12)}…` : invalid })
    : tooMany
      ? t("walletVoucher.codeTooMany", { max: MAX_CODES })
      : codes.length > 1
        ? t("walletVoucher.codeCount", { count: codes.length })
        : t("walletVoucher.codeHint");

  return (
    <section aria-labelledby="wallet-quick-redeem" className="grid min-w-0 gap-3 border-t border-border pt-4">
      <h3 id="wallet-quick-redeem" className="flex items-center gap-2 text-sm font-semibold text-slate-900">
        <Ticket className="size-4 shrink-0 text-accent" aria-hidden />
        {t("walletPage.redeemVoucher")}
      </h3>
      {held.length ? (
        <ul aria-label={t("walletVoucher.heldTitle")} className="divide-y divide-slate-200 rounded-lg border border-slate-300 bg-slate-50">
          {held.map((row) => (
            <li key={row.faceMinor} className="flex min-w-0 items-center gap-3 px-3 py-2">
              <span className="min-w-0 flex-1 text-sm text-slate-600">
                {t("walletVoucher.held", { face: faceLabel(row.faceMinor), count: row.held })}
              </span>
              <Button size="sm" variant="outline" className="h-9 shrink-0 tabular-nums" isDisabled={locked} onPress={() => redeemHeld(row)}>
                {t("walletVoucher.redeemHeld", { amount: money(row.faceMinor * row.held) })}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <form className="grid min-w-0 gap-2" onSubmit={(event) => void submit(event)}>
        <label htmlFor="wallet-quick-redeem-codes" className="text-sm text-slate-600">{t("walletVoucher.codeLabel")}</label>
        <textarea
          id="wallet-quick-redeem-codes"
          rows={2}
          value={text}
          disabled={locked}
          onChange={(event) => {
            setText(event.target.value);
            setResult(null);
            work.setError("");
          }}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          placeholder="VC-…"
          aria-invalid={Boolean(invalid) || tooMany}
          aria-describedby="wallet-quick-redeem-hint"
          className="min-h-11 w-full min-w-0 resize-y rounded-xl border border-input bg-background px-3 py-2.5 font-mono text-sm leading-6 hover:border-slate-400 placeholder:text-muted-foreground/60 aria-invalid:border-destructive disabled:cursor-not-allowed disabled:opacity-60"
        />
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <p id="wallet-quick-redeem-hint" className={`min-w-0 flex-1 basis-48 text-xs leading-5 ${invalid || tooMany ? "text-destructive" : "text-muted-foreground"}`}>
            {hint}
          </p>
          <Button type="submit" variant="primary" className="min-h-11 w-full sm:w-auto" isDisabled={!canRedeem}>
            {progress
              ? t("walletVoucher.redeeming", { done: progress.done, count: progress.count })
              : codes.length > 1 && !invalid && !tooMany
                ? t("walletVoucher.redeemCodesMany", { count: codes.length })
                : t("walletVoucher.redeemCodes")}
          </Button>
        </div>
      </form>
      {work.error ? <p role="alert" className="break-words text-sm text-destructive">{work.error}</p> : null}
      {result ? (
        <p role="status" className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {t("walletVoucher.redeemed", { amount: money(result.minor), count: result.cards })}
          {result.left ? ` ${t("walletVoucher.redeemLeft", { count: result.left })}` : null}
        </p>
      ) : null}
    </section>
  );
}
