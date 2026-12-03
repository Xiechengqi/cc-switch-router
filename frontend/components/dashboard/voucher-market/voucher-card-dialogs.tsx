"use client";
import * as React from "react";
import { Button } from "@heroui/react";
import { Check, Copy, Download } from "lucide-react";
import {
  downloadText,
  faceLabel,
  money,
  multiplierText,
  voucherDefaultMultiplierBps,
  voucherUnitPrice,
  type Card,
  type Listing,
  type VoucherCode,
  type VoucherPaymentProfile,
  type VoucherPricing,
} from "@/lib/market-vouchers";
import { cn } from "@/lib/utils";
import { chip, field, useVText, type Actions } from "./voucher-controls";
import {
  MultiplierField,
  SellingDialog,
  Summary,
  useMultiplier,
} from "./voucher-selling-dialogs";

/* Dialogs for a selection of cards: list or reprice them, export (reveal)
 * their codes, or redeem them back into the balance. Each one works on the
 * cards as they were when it opened; the server refuses stale ones. */

/** At or above this total, revealing codes asks for the password (server LARGE_AMOUNT_MINOR). */
const PASSWORD_REVEAL_MINOR = 50_000;
const amberNote =
  "rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800";
const notes = "grid list-disc gap-1 pl-5 text-xs text-slate-500";

/** Cards per face, highest face first. */
export function byFace<T extends { faceMinor: number }>(cards: T[]) {
  const groups = new Map<number, T[]>();
  for (const card of cards)
    groups.set(card.faceMinor, [...(groups.get(card.faceMinor) ?? []), card]);
  return [...groups.entries()]
    .sort(([a], [b]) => b - a)
    .map(([faceMinor, items]) => ({ faceMinor, items }));
}
export const faceTotal = (cards: { faceMinor: number }[]) =>
  cards.reduce((sum, c) => sum + c.faceMinor, 0);

/** The multiplier most of these cards sell at, else the seller's busiest tier, else 1.00. */
function startingBps(cards: Card[], listings: Listing[]) {
  const counts = new Map<number, number>();
  for (const c of cards)
    if (c.multiplierBps != null)
      counts.set(c.multiplierBps, (counts.get(c.multiplierBps) ?? 0) + 1);
  const faces = new Set(cards.map((c) => c.faceMinor));
  for (const l of listings)
    if (!counts.size && faces.has(l.faceMinor)) return l.multiplierBps;
  if (!counts.size) return voucherDefaultMultiplierBps;
  return [...counts.entries()].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
}

/** Put unused cards on sale, or move listed ones to another multiplier. */
export function PriceCardsDialog({
  mode,
  cards,
  work,
  pricing,
  profile,
  listings,
  onCancel,
  onDone,
}: {
  mode: "list" | "reprice";
  cards: Card[];
  work: Actions;
  pricing: VoucherPricing;
  profile: VoucherPaymentProfile;
  listings: Listing[];
  onCancel: () => void;
  onDone: () => void;
}) {
  const t = useVText();
  const multiplier = useMultiplier(pricing, startingBps(cards, listings));
  const groups = byFace(cards);
  const single = groups.length === 1 ? groups[0].faceMinor : undefined;
  const seen = cards.filter((c) => c.revealedAt).length;
  const tiers = [...new Set(listings.map((l) => l.multiplierBps))].sort(
    (a, b) => a - b,
  );
  const unchanged =
    mode === "reprice" &&
    cards.every((c) => c.multiplierBps === multiplier.bps);
  const unit = (face: number) =>
    multiplier.bps === null
      ? null
      : voucherUnitPrice(face, profile.currency, multiplier.bps, pricing);
  return (
    <SellingDialog
      title={
        mode === "list"
          ? t(`List ${cards.length} card(s)`, `挂售 ${cards.length} 张`)
          : t(`Reprice ${cards.length} card(s)`, `改价 ${cards.length} 张`)
      }
      work={work}
      onCancel={onCancel}
      canSubmit={multiplier.bps !== null && !unchanged}
      onSubmit={() =>
        void work.run(
          {
            action: mode === "list" ? "listCards" : "repriceCards",
            cardIds: cards.map((c) => c.id),
            multiplierBps: multiplier.bps!,
          },
          onDone,
        )
      }
      submit={
        mode === "list"
          ? t(`List ${cards.length}`, `挂售 ${cards.length} 张`)
          : t("Save price", "保存倍率")
      }
    >
      <MultiplierField
        currency={profile.currency}
        face={single}
        pricing={pricing}
        value={multiplier.value}
        onChange={multiplier.setValue}
        bps={multiplier.bps}
        autoFocus
      />
      {tiers.length ? (
        <div className="flex flex-wrap items-center gap-1">
          <span className="mr-1 text-xs text-slate-500">
            {t("Your current prices", "现有挂售倍率")}
          </span>
          {tiers.map((bps) => (
            <button
              key={bps}
              type="button"
              aria-pressed={multiplier.bps === bps}
              className={cn(chip(multiplier.bps === bps), "tabular-nums")}
              onClick={() => multiplier.setValue((bps / 10_000).toFixed(2))}
            >
              {multiplierText(bps)}
            </button>
          ))}
        </div>
      ) : null}
      <Summary
        rows={[
          ...groups.map(
            ({ faceMinor, items }) =>
              [
                `${faceLabel(faceMinor)} × ${items.length}`,
                single === undefined && unit(faceMinor) !== null
                  ? t(
                      `${money(unit(faceMinor)!, profile.currency)} each now`,
                      `当前每张 ${money(unit(faceMinor)!, profile.currency)}`,
                    )
                  : money(faceMinor * items.length),
              ] as [React.ReactNode, React.ReactNode],
          ),
          [t("Face value", "面额合计"), money(faceTotal(cards)), true],
        ]}
      />
      {mode === "list" && seen ? (
        <p role="status" className={amberNote}>
          {t(
            `${seen} of these codes were shown before. Listing replaces them, so codes already handed out stop working.`,
            `其中 ${seen} 张的卡密已被查看过。挂售后已发出的旧卡密将失效。`,
          )}
        </p>
      ) : null}
      {unchanged ? (
        <p className="text-xs text-slate-500">
          {t(
            "These cards already sell at this multiplier.",
            "这些卡片已按该倍率挂售。",
          )}
        </p>
      ) : null}
      <ul className={notes}>
        {mode === "list" ? (
          <li>
            {t(
              "Each card gets a new code when it goes on sale; no one, you included, sees it until a buyer receives the card.",
              "挂售时每张卡都会更换卡密，买家收到前任何人（包括你）都看不到。",
            )}
          </li>
        ) : null}
        <li>
          {t(
            "Cards at the same face and multiplier show as one offer in the shop.",
            "同面额、同倍率的卡片在选购中合并为一个报价。",
          )}
        </li>
        <li>
          {t(
            "Cards reserved by an order keep the price they were ordered at.",
            "已被订单锁定的卡片保持下单时的价格。",
          )}
        </li>
      </ul>
    </SellingDialog>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const t = useVText();
  const [copied, setCopied] = React.useState(false);
  React.useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      size="sm"
      variant="outline"
      className="h-9"
      onPress={() =>
        void navigator.clipboard.writeText(text).then(
          () => setCopied(true),
          () => setCopied(false),
        )
      }
    >
      {copied ? (
        <Check className="h-4 w-4 text-emerald-700" aria-hidden />
      ) : (
        <Copy className="h-4 w-4" aria-hidden />
      )}
      {copied ? t("Copied", "已复制") : label}
    </Button>
  );
}

const today = () => new Date().toISOString().slice(0, 10).replaceAll("-", "");

/**
 * Bulk reveal of unused cards' codes, as plain text grouped by face or as
 * JSON. The codes are shown once here (and handed back to the grid); they
 * are not stored in the browser.
 */
export function ExportCodesDialog({
  cards,
  work,
  onCodes,
  onCancel,
  onDone,
}: {
  cards: Card[];
  work: Actions;
  onCodes: (codes: VoucherCode[]) => void;
  onCancel: () => void;
  onDone: () => void;
}) {
  const t = useVText();
  const [format, setFormat] = React.useState<"text" | "json">("text");
  const [codes, setCodes] = React.useState<VoucherCode[] | null>(null);
  const total = faceTotal(cards);
  const unseen = cards.filter((c) => !c.revealedAt);

  async function reveal() {
    const command = {
      action: "revealCodes" as const,
      cardIds: cards.map((c) => c.id),
    };
    let receipt = await work.run(command, undefined, { success: "" });
    // A replayed receipt carries no codes; one more request returns them.
    if (receipt && !receipt.codes)
      receipt = await work.run(command, undefined, { success: "" });
    if (!receipt?.codes) {
      if (receipt)
        work.setError(
          t("The codes did not come back; try again.", "未取回卡密，请重试。"),
        );
      return;
    }
    setCodes(receipt.codes);
    onCodes(receipt.codes);
  }

  if (codes) {
    const groups = byFace(codes);
    const json = JSON.stringify(
      codes.map((c) => ({
        cardId: c.cardId,
        face: c.faceMinor / 100,
        code: c.code,
      })),
      null,
      2,
    );
    return (
      <SellingDialog
        title={t(`${codes.length} code(s)`, `${codes.length} 张卡密`)}
        work={work}
        onCancel={onDone}
        cancelLabel={t("Done", "完成")}
      >
        <p role="status" className={amberNote}>
          {t(
            "Anyone with a code can redeem it. Keep them private; listing these cards later replaces the codes.",
            "持有卡密的任何人都能兑换，请妥善保管。之后挂售这些卡片会更换卡密，已导出的卡密随之失效。",
          )}
        </p>
        {format === "json" ? (
          <div className="grid gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium text-slate-700">JSON</span>
              <div className="flex flex-wrap gap-2">
                <CopyButton text={json} label={t("Copy", "复制")} />
                <Button
                  size="sm"
                  variant="outline"
                  className="h-9"
                  onPress={() =>
                    downloadText(
                      `voucher-codes-${today()}.json`,
                      json,
                      "application/json",
                    )
                  }
                >
                  <Download className="h-4 w-4" aria-hidden />
                  {t("Download", "下载 JSON")}
                </Button>
              </div>
            </div>
            <textarea
              readOnly
              rows={10}
              aria-label={t("Codes as JSON", "JSON 格式的卡密")}
              className={cn(field, "font-mono text-xs")}
              value={json}
            />
          </div>
        ) : (
          groups.map(({ faceMinor, items }) => {
            const text = items.map((c) => c.code).join("\n");
            const name = `${faceLabel(faceMinor)} × ${items.length}`;
            return (
              <div key={faceMinor} className="grid gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold tabular-nums text-slate-800">
                    {name}
                  </span>
                  <div className="flex flex-wrap gap-2">
                    <CopyButton text={text} label={t("Copy", "复制")} />
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-9"
                      onPress={() =>
                        downloadText(
                          `voucher-codes-${faceMinor / 100}usd-${today()}.txt`,
                          text + "\n",
                        )
                      }
                    >
                      <Download className="h-4 w-4" aria-hidden />
                      TXT
                    </Button>
                  </div>
                </div>
                <textarea
                  readOnly
                  rows={Math.min(8, items.length)}
                  aria-label={t(`${name} codes`, `${name} 卡密`)}
                  className={cn(field, "font-mono text-sm tracking-wider")}
                  value={text}
                />
              </div>
            );
          })
        )}
      </SellingDialog>
    );
  }

  return (
    <SellingDialog
      title={t(`Export ${cards.length} code(s)`, `导出 ${cards.length} 张卡密`)}
      work={work}
      onCancel={onCancel}
      canSubmit={cards.length > 0}
      onSubmit={() => void reveal()}
      submit={t("Show codes", "显示卡密")}
    >
      <div className="grid gap-1.5">
        <span className="text-sm font-medium text-slate-700">
          {t("Format", "格式")}
        </span>
        <div
          className="flex flex-wrap gap-1"
          role="group"
          aria-label={t("Format", "格式")}
        >
          <button
            type="button"
            aria-pressed={format === "text"}
            className={chip(format === "text")}
            onClick={() => setFormat("text")}
          >
            {t("Plain text, by face", "纯文本（按面额分组）")}
          </button>
          <button
            type="button"
            aria-pressed={format === "json"}
            className={chip(format === "json")}
            onClick={() => setFormat("json")}
          >
            JSON
          </button>
        </div>
      </div>
      <Summary
        rows={[
          ...byFace(cards).map(
            ({ faceMinor, items }) =>
              [
                `${faceLabel(faceMinor)} × ${items.length}`,
                money(faceMinor * items.length),
              ] as [React.ReactNode, React.ReactNode],
          ),
          [t("Face value", "面额合计"), money(total), true],
        ]}
      />
      <ul className={notes}>
        {total >= PASSWORD_REVEAL_MINOR ? (
          <li>
            {t(
              "Showing $500 or more at once asks for your password.",
              "一次查看合计 $500 及以上需要输入登录密码。",
            )}
          </li>
        ) : null}
        {unseen.length ? (
          <li>
            {t(
              `${unseen.length} code(s) are shown for the first time; their face value counts toward today's wallet outflow limit.`,
              `其中 ${unseen.length} 张为首次查看，其面额计入钱包当日转出额度。`,
            )}
          </li>
        ) : null}
        <li>
          {t(
            "Anyone with a code can redeem it, so keep exported codes private.",
            "持有卡密的任何人都能兑换，导出后请妥善保管。",
          )}
        </li>
        <li>
          {t(
            "Listing these cards later gives them new codes; exported ones stop working.",
            "之后挂售这些卡片会更换卡密，已导出的卡密随之失效。",
          )}
        </li>
      </ul>
    </SellingDialog>
  );
}

/** Redeem unused cards into the platform balance. */
export function RedeemCardsDialog({
  cards,
  work,
  onCancel,
  onDone,
}: {
  cards: Card[];
  work: Actions;
  onCancel: () => void;
  onDone: () => void;
}) {
  const t = useVText();
  const total = faceTotal(cards);
  return (
    <SellingDialog
      title={t(`Redeem ${cards.length} card(s)`, `兑入余额 ${cards.length} 张`)}
      work={work}
      onCancel={onCancel}
      canSubmit={cards.length > 0}
      onSubmit={() =>
        void work.run(
          { action: "redeemCards", cardIds: cards.map((c) => c.id) },
          onDone,
        )
      }
      submit={t(`Redeem ${money(total)}`, `兑入 ${money(total)}`)}
    >
      <Summary
        rows={[
          ...byFace(cards).map(
            ({ faceMinor, items }) =>
              [
                `${faceLabel(faceMinor)} × ${items.length}`,
                money(faceMinor * items.length),
              ] as [React.ReactNode, React.ReactNode],
          ),
          [t("Credited to your balance", "兑入平台余额"), money(total), true],
        ]}
      />
      <p className="text-xs text-slate-500">
        {t(
          "The cards are used up and their codes stop working. The balance can issue new cards later.",
          "兑换后卡片作废、卡密失效；余额之后仍可重新制卡。",
        )}
      </p>
    </SellingDialog>
  );
}
