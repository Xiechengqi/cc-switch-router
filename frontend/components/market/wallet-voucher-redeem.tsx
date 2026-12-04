"use client";

/* Redeem straight into the balance, in the navbar dialog and on the balance
 * page: unused cards held on the site (bought in the market, or issued and not
 * listed) by face value, and codes typed or pasted into the shared chip field. A link to the voucher
 * market's shop sits at the end, for people who have no code yet. Current codes are 8 case-sensitive letters
 * and digits; older VC- codes still work. It runs the voucher market's own
 * commands, so errors read the same; the card list and the balance above
 * refresh once when a run ends, not after every card.
 */

import * as React from "react";
import Link from "next/link";
import { Button } from "@heroui/react";
import { ArrowRight, Ticket } from "lucide-react";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { useVoucherActions, useVoucherList } from "@/components/dashboard/voucher-market/voucher-controls";
import {
  useVoucherCodeEntry, useVoucherCodeRedeem, VoucherCodeField, type VoucherRedeemResult,
} from "@/components/dashboard/voucher-market/voucher-code-field";
import { voucherMarketHref } from "@/lib/dashboard-nav";
import { notifyMarketBalanceChanged } from "@/lib/market-balance-events";
import {
  faceLabel, money, voucherRead, VOUCHER_CODES_PER_SUBMIT as MAX_CODES,
  type Card, type VoucherCardPage, type VoucherCardSummary,
} from "@/lib/market-vouchers";

export function WalletVoucherRedeem({ actor, disabled = false, onBusyChange, embedded = false, onNavigate }: {
  actor: string;
  /** Another action in the dialog is running (a top-up). */
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
  /** The surrounding card supplies the heading. */
  embedded?: boolean;
  /** Closes a dialog that outlives the route change. */
  onNavigate?: () => void;
}) {
  const { t } = useLocaleText();
  // The quick dialog can open over the balance page, which has its own copy.
  const uid = React.useId();
  const headingId = `${uid}-title`;
  const codesId = `${uid}-codes`;
  const hintId = `${uid}-hint`;
  const work = useVoucherActions(actor);
  // The first page of unused cards carries the per-face summary.
  const unused = useVoucherList<Card>("cards", work, "", false, "", "", { state: "held" });
  const held = ((unused.first as VoucherCardPage | null)?.summary ?? []).filter((row) => row.held > 0);
  const entry = useVoucherCodeEntry();
  const codeRun = useVoucherCodeRedeem(work, entry);
  /** Redeeming the held cards of one face. */
  const [progress, setProgress] = React.useState<{ done: number; count: number } | null>(null);
  const [heldResult, setHeldResult] = React.useState<VoucherRedeemResult | null>(null);
  const result = codeRun.result ?? heldResult;
  const busy = progress !== null || codeRun.running || work.busy;
  const locked = busy || disabled;
  const { codes, invalid, tooMany } = entry;
  const canRedeem = entry.ready && !locked;

  React.useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);
  React.useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  /** Each command runs quietly; this reloads the cards and the balance once. */
  const settle = (credited: number) => {
    if (!credited) return;
    work.refresh();
    if (actor) notifyMarketBalanceChanged(actor);
  };

  /** Every unused card of one face, a page (50) per command, until none is left. */
  const redeemHeld = async (row: VoucherCardSummary) => {
    setHeldResult(null);
    codeRun.reset();
    work.setError("");
    const rounds = Math.ceil(row.held / 50) + 1;
    setProgress({ done: 0, count: row.held });
    let cards = 0;
    let minor = 0;
    try {
      for (let round = 0; round < rounds; round++) {
        const page = await voucherRead<VoucherCardPage>("cards", { state: "held", face: String(row.faceMinor), before: "" });
        const ids = page.items.filter((card) => card.state === "held" && !card.frozen).map((card) => card.id);
        if (!ids.length) break;
        const receipt = await work.run({ action: "redeemCards", cardIds: ids }, undefined, { success: "", quiet: true });
        if (!receipt) break;
        const redeemed = receipt.quantity ?? ids.length;
        // A round that redeems nothing would only repeat itself.
        if (!redeemed) break;
        cards += redeemed;
        minor += receipt.creditedMinor ?? 0;
        setProgress({ done: cards, count: row.held });
      }
    } catch (e) {
      work.setError(e instanceof Error ? e.message : String(e));
    }
    setProgress(null);
    settle(cards);
    if (cards) setHeldResult({ cards, minor, left: 0 });
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canRedeem) return;
    setHeldResult(null);
    // Redeemed codes leave the field; the refused one and the rest stay to retry.
    void codeRun.submit();
  };

  const hint = invalid
    ? t("walletVoucher.codeInvalid", { code: invalid.length > 14 ? `${invalid.slice(0, 12)}…` : invalid })
    : tooMany
      ? t("walletVoucher.codeTooMany", { max: MAX_CODES })
      : codes.length > 1
        ? t("walletVoucher.codeCount", { count: codes.length })
        : t("walletVoucher.codeHint");

  const content = (
    <>
      {held.length ? (
        <ul aria-label={t("walletVoucher.heldTitle")} className="divide-y divide-slate-200 rounded-lg border border-slate-300 bg-slate-50">
          {held.map((row) => (
            <li key={row.faceMinor} className="flex min-w-0 items-center gap-3 px-3 py-2">
              <span className="min-w-0 flex-1 text-sm text-slate-600">
                {t("walletVoucher.held", { face: faceLabel(row.faceMinor), count: row.held })}
              </span>
              <Button size="sm" variant="outline" className="h-9 shrink-0 tabular-nums" isDisabled={locked} onPress={() => void redeemHeld(row)}>
                {t("walletVoucher.redeemHeld", { amount: money(row.faceMinor * row.held) })}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <form className="grid min-w-0 gap-2" onSubmit={(event) => void submit(event)}>
        <label htmlFor={codesId} className="text-sm text-slate-600">{t("walletVoucher.codeLabel")}</label>
        <VoucherCodeField
          entry={entry}
          id={codesId}
          label={t("walletVoucher.codeLabel")}
          describedBy={hintId}
          placeholder={t("walletVoucher.codePlaceholder")}
          disabled={locked}
          current={codeRun.progress?.current ?? null}
          failed={codeRun.failed}
          onEdit={() => {
            codeRun.reset();
            setHeldResult(null);
            work.setError("");
          }}
        />
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <p id={hintId} className={`min-w-0 flex-1 basis-48 text-xs leading-5 ${invalid || tooMany ? "text-destructive" : "text-muted-foreground"}`}>
            {hint}
          </p>
          <Button type="submit" variant="primary" className="min-h-11 w-full sm:w-auto" isDisabled={!canRedeem}>
            {codeRun.progress
              ? t("walletVoucher.redeeming", { done: codeRun.progress.done + 1, count: codeRun.progress.count })
              : progress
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
      {!locked ? (
        <Link href={voucherMarketHref({ view: "shop" })} onClick={onNavigate} className="group inline-flex min-h-11 items-center gap-1 justify-self-start text-sm font-medium text-accent underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring">
          {t("walletVoucher.buy")}
          <ArrowRight className="size-4 transition-transform duration-200 group-hover:translate-x-1 motion-reduce:transition-none" aria-hidden />
        </Link>
      ) : null}
    </>
  );

  if (embedded) return <div className="grid min-w-0 gap-3">{content}</div>;
  return (
    <section aria-labelledby={headingId} className="grid min-w-0 gap-3 border-t border-border pt-4">
      <h3 id={headingId} className="flex items-center gap-2 text-sm font-semibold text-slate-900">
        <Ticket className="size-4 shrink-0 text-accent" aria-hidden />
        {t("walletPage.redeemVoucher")}
      </h3>
      {content}
    </section>
  );
}
