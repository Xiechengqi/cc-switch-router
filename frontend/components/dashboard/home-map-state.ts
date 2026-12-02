/*
 * Whether the home page shows the live map or only its one-line summary.
 * The choice is kept per browser; with no choice yet, phones start collapsed
 * because the 420px map would take half their screen.
 */
export const HOME_MAP_COLLAPSED_KEY = "tokenswitch_router_home_map_collapsed_v1";

export const HOME_MAP_SMALL_SCREEN_QUERY = "(max-width: 639px)";

export const HOME_MAP_REGION_ID = "home-live-map";

/** The stored choice wins; anything else falls back to the screen-size default. */
export function homeMapCollapsed(stored: unknown, smallScreen: boolean) {
  return typeof stored === "boolean" ? stored : smallScreen;
}
