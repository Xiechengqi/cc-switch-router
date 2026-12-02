"use client";

import { Button } from "@heroui/react";
import { ChevronDown, MapIcon } from "lucide-react";
import * as React from "react";
import { useLocaleText } from "@/components/i18n/locale-provider";
import {
  HOME_MAP_COLLAPSED_KEY,
  HOME_MAP_REGION_ID,
  HOME_MAP_SMALL_SCREEN_QUERY,
  homeMapCollapsed,
} from "@/components/dashboard/home-map-state";
import { LiveMap } from "@/components/dashboard/live-map";
import { StatsStrip } from "@/components/dashboard/stats-strip";
import type { DashboardResponse } from "@/lib/types";

const HOME_MAP_CHANGE_EVENT = "tokenswitch:home-map-collapsed";

// Keeps the choice for this page view when storage is blocked (private mode).
let memoryChoice: boolean | null = null;

function readStoredChoice(): unknown {
  try {
    const raw = window.localStorage.getItem(HOME_MAP_COLLAPSED_KEY);
    return raw == null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}

function smallScreen() {
  try {
    return window.matchMedia(HOME_MAP_SMALL_SCREEN_QUERY).matches;
  } catch {
    return false;
  }
}

function subscribe(onChange: () => void) {
  // Another tab saved a choice: storage is current again, so drop this page's copy.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== HOME_MAP_COLLAPSED_KEY && event.key !== null) return;
    memoryChoice = null;
    onChange();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(HOME_MAP_CHANGE_EVENT, onChange);
  let media: MediaQueryList | null = null;
  try {
    media = window.matchMedia(HOME_MAP_SMALL_SCREEN_QUERY);
    media.addEventListener("change", onChange);
  } catch {
    media = null;
  }
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(HOME_MAP_CHANGE_EVENT, onChange);
    media?.removeEventListener("change", onChange);
  };
}

function getSnapshot() {
  // A choice made on this page outranks storage, which may hold a stale value it failed to overwrite.
  return homeMapCollapsed(memoryChoice ?? readStoredChoice(), smallScreen());
}

/** Unknown on the server, so the map waits for the browser instead of guessing. */
function getServerSnapshot() {
  return null;
}

function storeChoice(collapsed: boolean) {
  memoryChoice = collapsed;
  try {
    window.localStorage.setItem(HOME_MAP_COLLAPSED_KEY, JSON.stringify(collapsed));
  } catch {
    // Storage can be unavailable; the in-memory choice still applies.
  }
  window.dispatchEvent(new Event(HOME_MAP_CHANGE_EVENT));
}

/**
 * Whether the home map is collapsed, read synchronously from this browser's
 * storage so a returning visit never flashes the map open. `null` until the
 * browser has been read (server render and hydration).
 */
export function useHomeMapCollapsed() {
  return React.useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/** The live map, or a one-line summary with a button to bring the map back. */
export function HomeMap({ data }: { data: DashboardResponse | null }) {
  const { t } = useLocaleText();
  const collapsed = useHomeMapCollapsed();
  const showRef = React.useRef<HTMLButtonElement | null>(null);
  const hideRef = React.useRef<HTMLButtonElement | null>(null);
  // Set only by a toggle here, so the first paint does not animate.
  const [toggled, setToggled] = React.useState(false);
  // Focus follows a toggle made in this tab, never one synced from another tab.
  const focusPending = React.useRef(false);

  React.useEffect(() => {
    if (!focusPending.current || collapsed == null) return;
    focusPending.current = false;
    (collapsed ? showRef : hideRef).current?.focus();
  }, [collapsed]);

  const toggle = React.useCallback((next: boolean) => {
    focusPending.current = true;
    setToggled(true);
    storeChoice(next);
  }, []);

  // Until the browser is read, hold the likely space (phones default to the bar) so the board does not jump.
  if (collapsed == null) return <div className="h-11 sm:h-[420px]" aria-hidden="true" />;

  if (!collapsed) {
    return (
      <LiveMap
        data={data}
        id={HOME_MAP_REGION_ID}
        className={toggled ? "animate-fade-in-up" : undefined}
        collapseButtonRef={hideRef}
        onCollapse={() => toggle(true)}
      />
    );
  }

  const inFlight = data?.stats?.totalActiveRequests || 0;
  return (
    <section
      id={HOME_MAP_REGION_ID}
      aria-label={t("map.collapsedAria")}
      className="flex min-h-11 min-w-0 items-center gap-3 rounded-xl border border-border bg-white py-1 pl-4 pr-1 shadow-sm"
    >
      <span
        className={inFlight > 0 ? "pulse-dot h-1.5 w-1.5 shrink-0 rounded-full bg-primary" : "h-1.5 w-1.5 shrink-0 rounded-full bg-slate-300"}
        aria-hidden="true"
      />
      <StatsStrip data={data} className="min-w-0 flex-1" />
      <Button
        ref={showRef}
        variant="ghost"
        size="sm"
        className="h-9 shrink-0 gap-1.5 px-2.5 text-xs text-slate-600 hover:text-slate-900"
        onClick={() => toggle(false)}
      >
        <MapIcon className="h-4 w-4" aria-hidden="true" />
        <span className="sr-only sm:not-sr-only">{t("map.show")}</span>
        <ChevronDown className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
      </Button>
    </section>
  );
}
