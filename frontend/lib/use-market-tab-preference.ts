"use client";

import { usePersistentState } from "@/lib/use-persistent-state";

type Market = "client" | "share" | "voucher";
type MarketTab = "catalog" | "selling" | "audit";

/** Each market remembers only a top-level tab. The page still checks access. */
export function useMarketTabPreference(market: Market) {
  const [stored, remember, hydrated] = usePersistentState<MarketTab | null>(
    `tokenswitch_router_${market}_market_tab_v1`,
    null,
  );
  const remembered = stored === "catalog" || stored === "selling" || stored === "audit" ? stored : null;
  return { remembered, remember, hydrated };
}
