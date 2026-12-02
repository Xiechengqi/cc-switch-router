"use client";

import * as React from "react";
import { Alert } from "@heroui/react";
import { InfoHint } from "@/components/common/info-hint";
import type { TFn } from "@/components/dashboard/share-dashboard-utils";
import type { ShareEditView, ShareView } from "@/lib/types";

/** A block heading inside a section: one step below the section title. */
export function ShareEditSubheading({
  children,
  hint,
  id,
}: {
  children: React.ReactNode;
  hint?: string;
  id?: string;
}) {
  return (
    <div className="flex min-w-0 items-center gap-1">
      <h4 id={id} className="truncate text-[13px] font-semibold text-foreground">{children}</h4>
      {hint ? <ShareEditHint label={hint} /> : null}
    </div>
  );
}

export function ShareEditHint({ label }: { label: string }) {
  // Headings may be uppercase; keep the bubble in sentence case.
  return <InfoHint className="normal-case tracking-normal">{label}</InfoHint>;
}

export function ShareEditSection({
  title,
  hint,
  actions,
  children,
}: {
  title: string;
  hint?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 rounded-2xl border border-border bg-card p-4 sm:p-5">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h3 className="flex min-w-0 items-center gap-2 text-sm font-semibold text-foreground">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden />
          <span className="truncate">{title}</span>
          {hint ? <ShareEditHint label={hint} /> : null}
        </h3>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function shareEditPendingLabel(edit: ShareEditView, t: TFn) {
  if (edit.patch.managedGrant?.action === "upsert") {
    return t("dashboard.shareMarketGrantPending");
  }
  if (edit.patch.managedGrant?.action === "revoke") {
    return t("dashboard.shareMarketRevokePending");
  }
  return t("dashboard.pendingApply");
}

export function ShareEditStatusBanner({ share, t }: { share: ShareView; t: TFn }) {
  const edit = share.activeEdit;
  if (!share.canManage || !edit) return null;
  if (edit.status === "pending") {
    return (
      <Alert status="warning" className="!text-slate-900">
        {shareEditPendingLabel(edit, t)}
      </Alert>
    );
  }
  if (edit.status === "rejected") {
    return (
      <Alert status="danger" className="!text-slate-900">
        {edit.errorMessage || t("dashboard.applyFailedFallback")}
      </Alert>
    );
  }
  return null;
}

export function ReadOnlyChipList({ items }: { items: string[] }) {
  if (!items.length) {
    return <span className="text-muted-foreground">—</span>;
  }
  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((item) => (
        <span
          key={item}
          className="inline-flex max-w-full items-center rounded-full border border-primary/20 bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary"
        >
          <span className="min-w-0 truncate">{item}</span>
        </span>
      ))}
    </div>
  );
}
