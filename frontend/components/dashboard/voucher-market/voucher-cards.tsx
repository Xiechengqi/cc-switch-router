"use client";
import * as React from "react";
import { Button } from "@heroui/react";
import { History, X } from "lucide-react";
import {
  faceLabel,
  money,
  voucherFaces,
  voucherMaxBatch,
  type Card,
  type Listing,
  type VoucherAccess,
  type VoucherCardPage,
  type VoucherCardState,
  type VoucherCode,
  type VoucherPaymentProfile,
} from "@/lib/market-vouchers";
import { cn } from "@/lib/utils";
import {
  chip,
  Count,
  emptyState,
  heading,
  ScrollEnd,
  useAutoLoad,
  useVoucherErrorText,
  useVoucherList,
  useVText,
  type Actions,
} from "./voucher-controls";
import { VoucherCard, type CodeSlot } from "./voucher-card";
import {
  ExportCodesDialog,
  faceTotal,
  PriceCardsDialog,
  RedeemCardsDialog,
} from "./voucher-card-dialogs";
import { VOUCHER_CARD_GRID } from "./voucher-shop";

/* Every card the caller holds (or held), one per tile, in a box of its own
 * height that loads the next page as it scrolls. The Selling tab and "My
 * cards" share it: selling adds state and face filters, listing, repricing
 * and withdrawing; "My cards" shows the cards in hand with their state on
 * each card, and a "History" toggle for used ones. Both can export (reveal)
 * unused codes and redeem them into the balance. Codes live only in this
 * component's memory and are dropped as soon as a card stops being unused. */

/** `frozen` and `spent` (redeemed or exported) are filters, not states:
 * frozen cards keep theirs (unused or on sale). */
type StateFilter = "" | VoucherCardState | "frozen" | "spent";
const stateTabs: [StateFilter, [string, string]][] = [
  ["", ["In hand", "全部在库"]],
  ["held", ["Unused", "未使用"]],
  ["listed", ["On sale", "挂售中"]],
  ["locked", ["Reserved", "订单锁定"]],
  ["frozen", ["Frozen", "已冻结"]],
  ["redeemed", ["Redeemed", "已兑换"]],
  ["exported", ["Exported", "已导出"]],
];

type Dialog = {
  kind: "list" | "reprice" | "export" | "redeem";
  cards: Card[];
};

/** The cards' scroll box: about three rows, never more than most of the screen. */
const SCROLL_BOX =
  "-m-1.5 max-h-[min(44rem,72dvh)] overflow-y-auto overscroll-y-contain p-1.5";

export function VoucherCardGrid({
  mode,
  work,
  headingId,
  orderFilter = "",
  onClearFilter,
  access,
  profile = null,
  listings = [],
  onNeedPayment,
}: {
  mode: "selling" | "mine";
  work: Actions;
  /** "My cards": the id its section is labelled by (the grid draws the heading). */
  headingId?: string;
  /** Only the cards bought in this order. */
  orderFilter?: string;
  onClearFilter?: () => void;
  /** Selling: pricing and whether the market is open. */
  access?: VoucherAccess;
  profile?: VoucherPaymentProfile | null;
  listings?: Listing[];
  /** Selling without a payment setup: open it first. */
  onNeedPayment?: () => void;
}) {
  const t = useVText();
  const selling = mode === "selling";
  const [face, setFace] = React.useState(0);
  const [state, setState] = React.useState<StateFilter>("");
  /** "My cards": redeemed and exported cards in place of the ones in hand. */
  const [history, setHistory] = React.useState(false);
  const shownState: StateFilter = selling ? state : history ? "spent" : "";
  const list = useVoucherList<Card>("cards", work, orderFilter, false, "", "", {
    face: selling && face ? String(face) : "",
    state: orderFilter ? "" : shownState,
  });
  const scroller = React.useRef<HTMLDivElement>(null);
  const sentinel = useAutoLoad(list, scroller);
  const summary = (list.first as VoucherCardPage | null)?.summary ?? [];
  const [picked, setPicked] = React.useState<ReadonlySet<string>>(new Set());
  const [flipped, setFlipped] = React.useState<ReadonlySet<string>>(new Set());
  const [codes, setCodes] = React.useState<ReadonlyMap<string, CodeSlot>>(
    new Map(),
  );
  const [dialog, setDialog] = React.useState<Dialog | null>(null);
  const errorText = useVoucherErrorText();
  /** Cards whose code is being fetched. Flips run on their own, beside other
   * writes: they never wait for, block or clear the page's busy and error. */
  const revealing = React.useRef(new Set<string>());

  // An order's cards show in full: face, state and history would hide some.
  React.useEffect(() => {
    if (!orderFilter) return;
    setFace(0);
    setState("");
    setHistory(false);
  }, [orderFilter]);

  // A new filter starts a new selection, at the top of the box.
  React.useEffect(() => {
    setPicked(new Set());
    scroller.current?.scrollTo({ top: 0 });
  }, [face, state, history, orderFilter]);

  // A code only stays on screen while its card is unused.
  React.useEffect(() => {
    setCodes((old) => {
      let changed = false;
      const next = new Map(old);
      for (const card of list.items)
        if ((card.state !== "held" || card.frozen) && next.delete(card.id))
          changed = true;
      return changed ? next : old;
    });
  }, [list.items]);

  const canPick = (c: Card) =>
    !c.frozen && (c.state === "held" || (selling && c.state === "listed"));
  const chosen = list.items.filter((c) => picked.has(c.id) && canPick(c));
  const held = chosen.filter((c) => c.state === "held");
  const listed = chosen.filter((c) => c.state === "listed");
  const full = chosen.length >= voucherMaxBatch;

  function pick(id: string, on: boolean) {
    setPicked((old) => {
      const next = new Set(old);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }
  function pickAll() {
    setPicked(
      new Set(
        list.items
          .filter(canPick)
          .slice(0, voucherMaxBatch)
          .map((c) => c.id),
      ),
    );
  }
  const setCode = (id: string, slot: CodeSlot | null) =>
    setCodes((old) => {
      const next = new Map(old);
      if (slot) next.set(id, slot);
      else next.delete(id);
      return next;
    });
  function keepCodes(found: VoucherCode[]) {
    setCodes((old) => {
      const next = new Map(old);
      for (const c of found)
        next.set(c.cardId, { kind: "ready", code: c.code });
      return next;
    });
  }

  async function fetchCode(id: string) {
    if (revealing.current.has(id)) return;
    revealing.current.add(id);
    setCode(id, { kind: "loading" });
    const command = { action: "revealCodes" as const, cardIds: [id] };
    try {
      let receipt = await work.send(command);
      // A replayed receipt carries no codes; one more request returns them.
      if (!receipt.codes) receipt = await work.send(command);
      const found = receipt.codes?.find((c) => c.cardId === id);
      setCode(
        id,
        found
          ? { kind: "ready", code: found.code }
          : {
              kind: "error",
              message: t("Could not show the code", "卡密获取失败"),
            },
      );
    } catch (e) {
      // The refusal (limit, frozen, no longer unused) shows on the card.
      setCode(id, { kind: "error", message: errorText(e) });
    } finally {
      revealing.current.delete(id);
    }
  }

  function flip(card: Card) {
    const turning = !flipped.has(card.id);
    setFlipped((old) => {
      const next = new Set(old);
      if (turning) next.add(card.id);
      else next.delete(card.id);
      return next;
    });
    const slot = codes.get(card.id);
    if (
      turning &&
      card.state === "held" &&
      !card.frozen &&
      (!slot || slot.kind === "error")
    )
      void fetchCode(card.id);
  }

  function done() {
    setDialog(null);
    setPicked(new Set());
  }
  /** A flip shows a code without reloading the list; count it as seen. */
  function seen(cards: Card[]) {
    const now = new Date().toISOString();
    return cards.map((c) =>
      c.revealedAt || codes.get(c.id)?.kind !== "ready"
        ? c
        : { ...c, revealedAt: now },
    );
  }
  function openList() {
    if (!profile) return onNeedPayment?.();
    setDialog({ kind: "list", cards: seen(held) });
  }

  const totals = summary.reduce(
    (a, s) => ({
      held: a.held + s.held,
      listed: a.listed + s.listed,
      locked: a.locked + s.locked,
      frozen: a.frozen + s.frozen,
      heldMinor: a.heldMinor + s.held * s.faceMinor,
      listedMinor: a.listedMinor + s.listed * s.faceMinor,
    }),
    { held: 0, listed: 0, locked: 0, frozen: 0, heldMinor: 0, listedMinor: 0 },
  );
  // The state tabs count within the chosen face.
  const scoped = summary.filter((s) => !face || s.faceMinor === face);
  const count = (key: "held" | "listed" | "locked" | "frozen") =>
    scoped.reduce((n, s) => n + s[key], 0);
  const perFace = (f: number) => {
    const s = summary.find((x) => x.faceMinor === f);
    return s ? s.held + s.listed + s.locked + s.frozen : 0;
  };
  const inHand = totals.held + totals.listed + totals.locked + totals.frozen;
  const filtered = selling ? !!face || !!state : history;
  const marketOpen = !access || access.outflowsOpen;
  const pickable = list.items.some(canPick);
  const firstLoad = list.loading && !list.items.length && !list.error;

  const orderChip = orderFilter ? (
    <span className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg bg-sky-100 pl-2.5 text-xs font-semibold text-sky-800">
      {t(`Order …${orderFilter.slice(-8)}`, `订单 …${orderFilter.slice(-8)}`)}
      <button
        type="button"
        aria-label={t("Show all cards", "显示全部卡片")}
        className="inline-flex h-9 w-8 items-center justify-center rounded-lg hover:bg-sky-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={onClearFilter}
      >
        <X className="h-3.5 w-3.5" aria-hidden />
      </button>
    </span>
  ) : null;
  const pickAllButton = pickable ? (
    <Button
      size="sm"
      variant="ghost"
      className="h-9 shrink-0 outline-offset-[-2px]! outline-ring!"
      onPress={pickAll}
    >
      {t("Select all", "全选")}
    </Button>
  ) : null;

  const toolbar = selling ? (
    <div className="grid min-w-0 gap-1.5">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <div
          className="-m-1 flex min-w-0 items-center gap-1 overflow-x-auto p-1"
          role="group"
          aria-label={t("Card state", "卡片状态")}
        >
          {stateTabs.map(([value, label]) => {
            const n =
              value === "held" ||
              value === "listed" ||
              value === "locked" ||
              value === "frozen"
                ? count(value)
                : value === ""
                  ? count("held") +
                    count("listed") +
                    count("locked") +
                    count("frozen")
                  : 0;
            return (
              <button
                key={value || "all"}
                type="button"
                aria-pressed={state === value}
                className={chip(state === value)}
                onClick={() => setState(value)}
              >
                {t(...label)}
                {n ? (
                  <span
                    className={cn(
                      "tabular-nums",
                      state === value ? "text-sky-600" : "text-slate-400",
                    )}
                  >
                    {n}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
        <span aria-hidden className="hidden h-5 w-px bg-slate-200 lg:block" />
        <div
          className="-m-1 flex min-w-0 flex-1 items-center gap-1 overflow-x-auto p-1"
          role="group"
          aria-label={t("Face value", "面额")}
        >
          <button
            type="button"
            aria-pressed={!face}
            className={chip(!face)}
            onClick={() => setFace(0)}
          >
            {t("All faces", "全部面额")}
          </button>
          {voucherFaces.map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={face === f}
              className={cn(chip(face === f), "tabular-nums")}
              onClick={() => setFace(f)}
            >
              {faceLabel(f)}
              {perFace(f) ? (
                <span
                  className={face === f ? "text-sky-600" : "text-slate-400"}
                >
                  {perFace(f)}
                </span>
              ) : null}
            </button>
          ))}
        </div>
        {orderChip}
        {pickAllButton}
      </div>
      {summary.length ? (
        <p className="text-xs tabular-nums text-slate-500">
          {t(
            `Unused ${totals.held} · ${money(totals.heldMinor)} redeemable`,
            `未使用 ${totals.held} 张 · 可兑 ${money(totals.heldMinor)}`,
          )}
          {totals.listed
            ? t(
                ` · On sale ${totals.listed} (${money(totals.listedMinor)})`,
                ` · 挂售中 ${totals.listed} 张（${money(totals.listedMinor)}）`,
              )
            : ""}
          {totals.locked
            ? t(
                ` · Reserved ${totals.locked}`,
                ` · 订单锁定 ${totals.locked} 张`,
              )
            : ""}
          {totals.frozen
            ? t(` · Frozen ${totals.frozen}`, ` · 已冻结 ${totals.frozen} 张`)
            : ""}
        </p>
      ) : null}
    </div>
  ) : (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
      <h3 id={headingId} className={heading}>
        {history ? t("Used cards", "已用完的卡片") : t("My cards", "我的卡密")}
        {history || orderFilter ? null : <Count value={inHand} />}
      </h3>
      {!history && !orderFilter && totals.held ? (
        <span className="whitespace-nowrap text-xs tabular-nums text-slate-500">
          {t("Redeemable", "可兑")}{" "}
          <span className="font-medium text-slate-700">
            {money(totals.heldMinor)}
          </span>
        </span>
      ) : null}
      {orderChip}
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {pickAllButton}
        {orderFilter ? null : (
          <button
            type="button"
            aria-pressed={history}
            title={t("Redeemed and exported cards", "已兑换和已导出的卡片")}
            className={chip(history)}
            onClick={() => setHistory((on) => !on)}
          >
            <History className="size-3.5" aria-hidden />
            {t("History", "历史")}
          </button>
        )}
      </div>
    </div>
  );

  const empty = !list.loading && !list.error && !list.items.length;
  const emptyText: [string, string][] = orderFilter
    ? [
        ["This order has no cards to show.", "这笔订单没有可显示的卡片。"],
        [
          "Clear the order filter to see every card.",
          "清除订单筛选可查看全部卡片。",
        ],
      ]
    : filtered
      ? selling
        ? [
            ["No cards match these filters.", "没有符合筛选的卡片。"],
            ["Clear a filter to see more.", "清除筛选可查看更多。"],
          ]
        : [
            ["No used cards yet.", "还没有已兑换或已导出的卡片。"],
            [
              "Cards you redeem or export move here.",
              "兑换或导出后的卡片会出现在这里。",
            ],
          ]
      : selling
        ? [
            ["No cards yet.", "还没有卡片。"],
            [
              "Issue cards from your balance; each one shows up here.",
              "用余额制卡后，每张卡都会出现在这里。",
            ],
          ]
        : [
            ["You hold no cards yet.", "你还没有卡密。"],
            [
              "Buy one under “All”, or redeem a code above.",
              "在「全部」里购买，或在上方输入卡密兑换。",
            ],
          ];

  return (
    <div className="grid min-w-0 gap-3">
      {toolbar}

      {empty ? (
        <div className={emptyState}>
          {t(...emptyText[0])}
          <p className="mt-1 text-xs text-slate-400">{t(...emptyText[1])}</p>
        </div>
      ) : (
        <div ref={scroller} className={SCROLL_BOX}>
          {firstLoad ? (
            <ul className={VOUCHER_CARD_GRID} aria-hidden>
              {Array.from({ length: 4 }, (_, i) => (
                <li
                  key={i}
                  className="aspect-[8/5] min-h-[11.5rem] animate-pulse rounded-[var(--radius-voucher-card)] bg-slate-100 motion-reduce:animate-none"
                />
              ))}
            </ul>
          ) : (
            <ul className={VOUCHER_CARD_GRID} aria-label={t("Cards", "卡片")}>
              {list.items.map((card) => (
                <li key={card.id} className="min-w-0">
                  <VoucherCard
                    card={card}
                    flipped={flipped.has(card.id)}
                    onFlip={() => flip(card)}
                    selected={picked.has(card.id) && canPick(card)}
                    selectable={picked.has(card.id) || !full}
                    onSelect={
                      canPick(card) ? (on) => pick(card.id, on) : undefined
                    }
                    code={codes.get(card.id) ?? { kind: "idle" }}
                    onRetryCode={() => void fetchCode(card.id)}
                  />
                </li>
              ))}
            </ul>
          )}
          <ScrollEnd
            list={list}
            sentinel={sentinel}
            noun={(n) => t(`All ${n} cards shown`, `已显示全部 ${n} 张`)}
          />
        </div>
      )}

      {chosen.length ? (
        <div
          role="region"
          aria-label={t("Selected cards", "已选卡片")}
          // Above the pinned site footer, which publishes its height.
          style={{ bottom: "calc(var(--app-footer-h, 0px) + 0.75rem)" }}
          className="sticky z-30 flex min-w-0 flex-wrap items-center gap-2 rounded-xl border border-slate-300 bg-white/95 p-2 shadow-lg backdrop-blur"
        >
          <span className="px-1.5 text-sm tabular-nums text-slate-700">
            {t(
              `${chosen.length} selected · ${money(faceTotal(chosen))}`,
              `已选 ${chosen.length} 张 · 面额 ${money(faceTotal(chosen))}`,
            )}
            {full ? (
              <span className="ml-1 text-xs text-slate-400">
                {t("(max 100)", "（最多 100）")}
              </span>
            ) : null}
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {selling ? (
              <>
                <Button
                  size="sm"
                  variant="primary"
                  className="h-9"
                  isDisabled={!held.length || !marketOpen || work.busy}
                  onPress={openList}
                >
                  {t(`List ${held.length}`, `挂售 ${held.length}`)}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-9"
                  isDisabled={!listed.length || !profile || work.busy}
                  onPress={() => setDialog({ kind: "reprice", cards: listed })}
                >
                  {t(`Reprice ${listed.length}`, `改价 ${listed.length}`)}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-9"
                  isDisabled={!listed.length || work.busy}
                  onPress={() =>
                    void work.run(
                      {
                        action: "unlistCards",
                        cardIds: listed.map((c) => c.id),
                      },
                      done,
                    )
                  }
                >
                  {t(`Withdraw ${listed.length}`, `撤回 ${listed.length}`)}
                </Button>
              </>
            ) : null}
            <Button
              size="sm"
              variant={selling ? "outline" : "primary"}
              className="h-9"
              isDisabled={!held.length || work.busy}
              onPress={() => setDialog({ kind: "export", cards: seen(held) })}
            >
              {t(`Export ${held.length}`, `导出 ${held.length}`)}
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-9"
              isDisabled={!held.length || work.busy}
              onPress={() => setDialog({ kind: "redeem", cards: held })}
            >
              {t(`Redeem ${held.length}`, `兑入余额 ${held.length}`)}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="h-9"
              onPress={() => setPicked(new Set())}
            >
              {t("Clear", "清除")}
            </Button>
          </div>
        </div>
      ) : null}

      {dialog &&
      (dialog.kind === "list" || dialog.kind === "reprice") &&
      access &&
      profile ? (
        <PriceCardsDialog
          mode={dialog.kind}
          cards={dialog.cards}
          work={work}
          pricing={access.pricing}
          profile={profile}
          listings={listings}
          onCancel={() => setDialog(null)}
          onDone={() => {
            // Listing replaced these codes; never show the old ones again.
            setCodes((old) => {
              const next = new Map(old);
              for (const c of dialog.cards) next.delete(c.id);
              return next;
            });
            setFlipped((old) => {
              const next = new Set(old);
              for (const c of dialog.cards) next.delete(c.id);
              return next;
            });
            done();
          }}
        />
      ) : null}
      {dialog?.kind === "export" ? (
        <ExportCodesDialog
          cards={dialog.cards}
          work={work}
          onCodes={keepCodes}
          onCancel={() => setDialog(null)}
          onDone={done}
        />
      ) : null}
      {dialog?.kind === "redeem" ? (
        <RedeemCardsDialog
          cards={dialog.cards}
          work={work}
          onCancel={() => setDialog(null)}
          onDone={done}
        />
      ) : null}
    </div>
  );
}
