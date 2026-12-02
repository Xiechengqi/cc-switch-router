/*
 * Pure helpers for the home board's Share view, provider tabs and the
 * "Shares with free seats first" order. Kept apart from the board so they stay
 * easy to read and to test.
 */
import { shareOperationalSummary } from "@/components/dashboard/operational-status";
import type { ClientListTab } from "@/lib/model-routing";
import type { PublicProviderIdentity, ShareView } from "@/lib/types";

export type BoardView = "client" | "share";

export const BOARD_VIEWS: readonly BoardView[] = ["client", "share"];

export const ALL_PROVIDERS = "all";

export function boardViewFrom(value: unknown): BoardView {
  return value === "share" ? "share" : "client";
}

/** The provider family a Share sells, the key of its provider tab. */
export function shareProviderKey(share: ShareView) {
  const identity = share.providerIdentity;
  return identity?.familyId || identity?.displayName?.trim().toLowerCase() || "unknown";
}

export type BoardProviderTab = {
  key: string;
  identity?: PublicProviderIdentity;
  label: string;
  count: number;
};

/**
 * One tab per provider among `universe`, counted over `scope` (the Shares the
 * other filters leave). A provider with nothing in scope keeps its tab, at 0,
 * so the row does not jump while filtering.
 */
export function boardProviderTabs(universe: ShareView[], scope: ShareView[]): BoardProviderTab[] {
  const tabs = new Map<string, BoardProviderTab>();
  for (const share of universe) {
    const key = shareProviderKey(share);
    if (tabs.has(key)) continue;
    const identity = share.providerIdentity;
    tabs.set(key, { key, identity, label: identity?.displayName || key, count: 0 });
  }
  for (const share of scope) {
    const tab = tabs.get(shareProviderKey(share));
    if (tab) tab.count += 1;
  }
  return [...tabs.values()].sort(
    (left, right) => right.count - left.count || left.label.localeCompare(right.label, undefined, { sensitivity: "base" }),
  );
}

export function matchesProvider(share: ShareView, provider: string) {
  return provider === ALL_PROVIDERS || shareProviderKey(share) === provider;
}

/** Shares with a free seat to rent first; the order is otherwise kept. */
export function rentableFirst(shares: ShareView[], rentableIds: ReadonlySet<string>) {
  if (!rentableIds.size) return shares;
  const rentable = shares.filter((share) => rentableIds.has(share.shareId));
  if (!rentable.length || rentable.length === shares.length) return shares;
  return [...rentable, ...shares.filter((share) => !rentableIds.has(share.shareId))];
}

/** A Share's state as one of the board's status tabs ("available" counts as online). */
export function shareBoardState(share: ShareView) {
  const state = shareOperationalSummary(share).state;
  return state === "available" ? "online" : state;
}

export function shareInStatusTab(share: ShareView, tab: ClientListTab) {
  return tab === "all" || tab === "mine" || shareBoardState(share) === tab;
}
