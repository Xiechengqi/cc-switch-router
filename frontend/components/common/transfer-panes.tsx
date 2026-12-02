"use client";

import * as React from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from "lucide-react";
import { cn } from "@/lib/utils";

/*
 * Two-pane transfer: a source pane and a destination pane, side by side once
 * the container is wide enough (stacked when narrow). Each row carries its own
 * arrow toward the other pane, so there is no separate selection step.
 * Used by the Model Hub route queue and the voucher selling flow; the layout
 * lives in globals.css (`.transfer-panes*`).
 */

/** Rows glide to their new place; position only, so text never stretches. */
export const TRANSFER_LAYOUT_TRANSITION = {
  layout: { duration: 0.42, ease: [0.16, 1, 0.3, 1] as const },
};
export const transferFocusRing =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
/** Round white arrow; the list keeps padding so its focus ring is never clipped. */
export const transferArrowButton = cn(
  "inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-border bg-card shadow-[0_1px_3px_rgba(0,0,0,0.06)] transition-all duration-200 ease-out hover:-translate-y-0.5 active:scale-95 disabled:pointer-events-none disabled:opacity-30 motion-reduce:transform-none pointer-coarse:size-11",
  transferFocusRing,
);
/** Toward the destination pane. */
export const transferInButton = cn(
  transferArrowButton,
  "text-primary group-hover/row:border-primary/40 hover:border-slate-400 hover:bg-slate-50 hover:text-slate-900",
);
/** Back to the source pane, when that removes the row from a selection. */
export const transferOutButton = cn(
  transferArrowButton,
  "text-muted-foreground hover:border-red-200 hover:bg-red-50 hover:text-red-600",
);
export const TRANSFER_PANE =
  "min-w-0 overflow-hidden rounded-xl border border-border bg-card shadow-[0_1px_3px_rgba(0,0,0,0.06)]";
export const TRANSFER_PANE_HEADER =
  "flex min-h-11 min-w-0 items-center justify-between gap-2 border-b border-border px-3.5 py-2";
export const TRANSFER_EMPTY =
  "grid min-h-20 place-items-center rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs leading-relaxed text-muted-foreground";

/** Side by side the arrow points across; stacked (narrow) it points up or down. */
export function TransferDirectionIcon({ toward }: { toward: "in" | "out" }) {
  return toward === "in" ? (
    <>
      <ArrowRight className="transfer-panes-horizontal size-4" aria-hidden />
      <ArrowDown className="transfer-panes-vertical size-4" aria-hidden />
    </>
  ) : (
    <>
      <ArrowLeft className="transfer-panes-horizontal size-4" aria-hidden />
      <ArrowUp className="transfer-panes-vertical size-4" aria-hidden />
    </>
  );
}

/** One pane: a header row, then whatever the pane holds (search, list). */
export function TransferPane({
  header,
  children,
  className,
}: {
  header: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn(TRANSFER_PANE, className)}>
      <div className={TRANSFER_PANE_HEADER}>{header}</div>
      {children}
    </div>
  );
}

/** The container query root and the two-column grid; `after` sits below both panes. */
export function TransferPanes({
  children,
  after,
  className,
  ...rest
}: React.HTMLAttributes<HTMLDivElement> & { after?: React.ReactNode }) {
  return (
    <div className={cn("transfer-panes grid min-w-0 gap-2", className)} {...rest}>
      <div className="transfer-panes-grid">{children}</div>
      {after}
    </div>
  );
}
