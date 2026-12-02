import type { MapDisplaySettings, MapDisplaySettingsUpdate, MapServerLocation, MapViewportSettings } from "@/lib/types";

export const MAP_VIEWPORT_HEIGHT_PX = 420;

export const DEFAULT_MAP_VIEWPORT: MapViewportSettings = {
  visibleStartPx: 90,
};

export const DEFAULT_MAP_DISPLAY: MapDisplaySettings = {
  showFlows: true,
  showHeat: true,
  viewport: DEFAULT_MAP_VIEWPORT,
  serverLocation: null,
  revision: "0",
};

export function sameServerLocation(
  left: MapServerLocation | null | undefined,
  right: MapServerLocation | null | undefined,
) {
  if (!left || !right) return !left && !right;
  return left.lat === right.lat && left.lon === right.lon;
}

/** A latitude/longitude pair the Router accepts, or null when either is out of range. */
export function parseServerLocation(lat: string, lon: string): MapServerLocation | null {
  if (!lat.trim() || !lon.trim()) return null;
  const parsedLat = Number(lat);
  const parsedLon = Number(lon);
  if (!Number.isFinite(parsedLat) || !Number.isFinite(parsedLon)) return null;
  if (Math.abs(parsedLat) > 90 || Math.abs(parsedLon) > 180) return null;
  return { lat: parsedLat, lon: parsedLon };
}

export function sameMapDisplaySettings(left: MapDisplaySettings, right: MapDisplaySettings) {
  return left.showFlows === right.showFlows
    && left.showHeat === right.showHeat
    && left.viewport.visibleStartPx === right.viewport.visibleStartPx
    && sameServerLocation(left.serverLocation, right.serverLocation);
}

export function toMapDisplayUpdate(
  settings: MapDisplaySettings,
  base?: MapDisplaySettings,
): MapDisplaySettingsUpdate {
  const update: MapDisplaySettingsUpdate = {
    expectedRevision: base?.revision ?? settings.revision,
  };
  if (!base || settings.showFlows !== base.showFlows) update.showFlows = settings.showFlows;
  if (!base || settings.showHeat !== base.showHeat) update.showHeat = settings.showHeat;
  if (!base || settings.viewport.visibleStartPx !== base.viewport.visibleStartPx) {
    update.viewport = { visibleStartPx: settings.viewport.visibleStartPx };
  }
  // Sent only when it changed: the Router refuses this field from admins who are not the owner.
  if (base ? !sameServerLocation(settings.serverLocation, base.serverLocation) : settings.serverLocation != null) {
    update.serverLocation = settings.serverLocation ?? null;
  }
  return update;
}

export function rebaseMapDisplaySettings(
  latest: MapDisplaySettings,
  base: MapDisplaySettings,
  draft: MapDisplaySettings,
): MapDisplaySettings {
  return {
    revision: latest.revision,
    showFlows: draft.showFlows !== base.showFlows ? draft.showFlows : latest.showFlows,
    showHeat: draft.showHeat !== base.showHeat ? draft.showHeat : latest.showHeat,
    viewport: {
      visibleStartPx: draft.viewport.visibleStartPx !== base.viewport.visibleStartPx
        ? draft.viewport.visibleStartPx
        : latest.viewport.visibleStartPx,
    },
    serverLocation: !sameServerLocation(draft.serverLocation, base.serverLocation)
      ? draft.serverLocation ?? null
      : latest.serverLocation ?? null,
  };
}

export function computeMapOffsetY(
  visibleStartPx: number,
  viewportWidth: number,
  viewportHeight: number,
) {
  const mapHeight = viewportWidth / 2;
  const mapTopPx = -visibleStartPx;
  return mapTopPx - viewportHeight / 2 + mapHeight / 2;
}
