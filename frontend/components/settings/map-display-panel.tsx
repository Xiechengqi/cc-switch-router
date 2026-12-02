"use client";

import { Loader2, LocateFixed, MapPin, RotateCcw } from "lucide-react";
import { Alert, Button, Card, Checkbox, Chip, Input } from "@heroui/react";
import * as React from "react";
import { InfoHint } from "@/components/common/info-hint";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { getMapDisplay } from "@/lib/api";
import { DEFAULT_MAP_DISPLAY, parseServerLocation, sameServerLocation } from "@/lib/map-display-settings";
import type { MapDisplaySettings, MapServerLocation } from "@/lib/types";

type MapDisplayPanelProps = {
  canEdit?: boolean;
  /** Only the Router owner may move the Router's own point on the map. */
  canEditLocation?: boolean;
  value?: MapDisplaySettings;
  onChange?: (next: MapDisplaySettings) => void;
  dirty?: boolean;
  loading?: boolean;
};

export function MapDisplayPanel({
  canEdit = false,
  canEditLocation = false,
  value,
  onChange,
  dirty = false,
  loading: loadingProp,
}: MapDisplayPanelProps) {
  const { t } = useLocaleText();
  const controlled = value != null && onChange != null;
  const [settings, setSettings] = React.useState<MapDisplaySettings>(value ?? DEFAULT_MAP_DISPLAY);
  const [loadingLocal, setLoadingLocal] = React.useState(!controlled);
  const [error, setError] = React.useState("");

  const display = controlled ? value : settings;
  const loading = loadingProp ?? loadingLocal;

  React.useEffect(() => {
    if (controlled) return;
    let cancelled = false;
    setLoadingLocal(true);
    getMapDisplay()
      .then((next) => {
        if (!cancelled) {
          setSettings(next);
          setError("");
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoadingLocal(false);
      });
    return () => {
      cancelled = true;
    };
  }, [controlled]);

  const updateSettings = React.useCallback((next: MapDisplaySettings | ((prev: MapDisplaySettings) => MapDisplaySettings)) => {
    if (controlled) {
      onChange(typeof next === "function" ? next(value) : next);
      return;
    }
    setSettings((prev) => (typeof next === "function" ? next(prev) : next));
  }, [controlled, onChange, value]);

  const resetViewport = React.useCallback(() => {
    updateSettings((prev) => ({ ...prev, viewport: { ...DEFAULT_MAP_DISPLAY.viewport } }));
  }, [updateSettings]);

  return (
    <Card className="rounded-lg">
      <Card.Header>
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex min-w-0 items-center gap-1">
            <Card.Title>{t("settings.mapTitle")}</Card.Title>
            <InfoHint>{t("settings.mapDescription")}</InfoHint>
          </span>
          {dirty ? <Chip color="accent" size="sm" variant="soft">{t("common.changed")}</Chip> : null}
        </div>
      </Card.Header>
      <Card.Content className="grid gap-4">
        {error ? <Alert status="danger">{error}</Alert> : null}
        {loading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t("settings.loading")}
          </div>
        ) : (
          <>
            <BooleanCheckboxField
              id="map-show-flows"
              label={t("map.requestFlows")}
              description={t("settings.mapShowFlowsDescription")}
              value={display.showFlows}
              disabled={!canEdit}
              onChange={(next) => updateSettings((prev) => ({ ...prev, showFlows: next }))}
            />
            <BooleanCheckboxField
              id="map-show-heat"
              label={t("map.demandHeat")}
              description={t("settings.mapShowHeatDescription")}
              value={display.showHeat}
              disabled={!canEdit}
              onChange={(next) => updateSettings((prev) => ({ ...prev, showHeat: next }))}
            />

            <div className="grid gap-4 rounded-lg border bg-background px-4 py-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-1">
                  <span className="text-sm font-medium">{t("settings.mapViewportTitle")}</span>
                  <InfoHint>{t("settings.mapViewportDescription")}</InfoHint>
                </div>
                {canEdit ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onPress={resetViewport}
                    isDisabled={display.viewport.visibleStartPx === DEFAULT_MAP_DISPLAY.viewport.visibleStartPx}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    {t("settings.mapViewportReset")}
                  </Button>
                ) : null}
              </div>
              <ViewportField
                id="map-visible-start"
                label={t("settings.mapVisibleStartPx")}
                description={t("settings.mapVisibleStartPxDescription")}
                value={display.viewport.visibleStartPx}
                disabled={!canEdit}
                onChange={(next) => updateSettings((prev) => ({
                  ...prev,
                  viewport: { visibleStartPx: next },
                }))}
              />
            </div>

            <ServerLocationField
              value={display.serverLocation ?? null}
              disabled={!canEdit || !canEditLocation}
              ownerOnlyHint={canEdit && !canEditLocation}
              onChange={(next) => updateSettings((prev) => ({ ...prev, serverLocation: next }))}
            />
          </>
        )}
      </Card.Content>
    </Card>
  );
}

function BooleanCheckboxField({
  id,
  label,
  description,
  value,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  description: string;
  value: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-1 rounded-lg border bg-background px-4 py-3">
      <Checkbox
        id={id}
        isSelected={value}
        isDisabled={disabled}
        onChange={(selected: boolean) => onChange(selected)}
      >
        <Checkbox.Control>
          <Checkbox.Indicator />
        </Checkbox.Control>
        <Checkbox.Content>
          <span className="text-sm font-medium">{label}</span>
        </Checkbox.Content>
      </Checkbox>
      <InfoHint>{description}</InfoHint>
    </div>
  );
}

function ViewportField({
  id,
  label,
  description,
  value,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  description: string;
  value: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = React.useState(String(value));

  React.useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = React.useCallback(() => {
    const parsed = Number(draft);
    if (!Number.isFinite(parsed)) {
      setDraft(String(value));
      return;
    }
    if (parsed !== value) onChange(parsed);
  }, [draft, onChange, value]);

  return (
    <label className="grid gap-2" htmlFor={id}>
      <span className="text-sm font-medium">{label}</span>
      <Input
        id={id}
        type="number"
        value={draft}
        disabled={disabled}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          }
        }}
      />
      <span className="text-xs text-muted-foreground">{description}</span>
    </label>
  );
}

const COORDINATE_PAIR = /^\s*(-?\d+(?:\.\d+)?)\s*[,，\s]\s*(-?\d+(?:\.\d+)?)\s*$/;

function formatCoordinate(value: number | undefined) {
  return value == null ? "" : String(value);
}

/**
 * The Router's own point on the map. Both fields commit together when focus
 * leaves the pair, so typing the latitude first never saves half a location.
 */
function ServerLocationField({
  value,
  disabled,
  ownerOnlyHint,
  onChange,
}: {
  value: MapServerLocation | null;
  disabled: boolean;
  ownerOnlyHint: boolean;
  onChange: (value: MapServerLocation | null) => void;
}) {
  const { t } = useLocaleText();
  const [lat, setLat] = React.useState(formatCoordinate(value?.lat));
  const [lon, setLon] = React.useState(formatCoordinate(value?.lon));
  const [invalid, setInvalid] = React.useState(false);

  React.useEffect(() => {
    setLat(formatCoordinate(value?.lat));
    setLon(formatCoordinate(value?.lon));
    setInvalid(false);
  }, [value?.lat, value?.lon]);

  const commit = (nextLat = lat, nextLon = lon) => {
    if (!nextLat.trim() && !nextLon.trim()) {
      setInvalid(false);
      if (value) onChange(null);
      return;
    }
    const parsed = parseServerLocation(nextLat, nextLon);
    setInvalid(!parsed);
    if (parsed && !sameServerLocation(parsed, value)) onChange(parsed);
  };

  // A copied "lat, lon" pair (map apps copy it that way) fills both fields.
  const pastePair = (event: React.ClipboardEvent<HTMLInputElement>) => {
    const match = COORDINATE_PAIR.exec(event.clipboardData.getData("text"));
    if (!match) return;
    event.preventDefault();
    setLat(match[1]);
    setLon(match[2]);
    commit(match[1], match[2]);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    commit();
  };

  return (
    <div
      className="grid gap-3 rounded-lg border bg-background px-4 py-4"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) commit();
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="inline-flex items-center gap-1">
            <span className="text-sm font-medium">{t("settings.mapServerLocationTitle")}</span>
            <InfoHint>{t("settings.mapServerLocationDescription")}</InfoHint>
          </span>
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            {value ? <MapPin className="h-3.5 w-3.5 text-primary" aria-hidden="true" /> : <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />}
            {value ? t("settings.mapServerLocationManual") : t("settings.mapServerLocationAuto")}
          </span>
        </div>
        {!disabled ? (
          <Button variant="outline" size="sm" onPress={() => onChange(null)} isDisabled={!value}>
            <LocateFixed className="h-3.5 w-3.5" />
            {t("settings.mapServerLocationUseAuto")}
          </Button>
        ) : null}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1.5" htmlFor="map-server-lat">
          <span className="text-xs font-medium text-slate-600">{t("settings.mapServerLocationLat")}</span>
          <Input
            id="map-server-lat"
            inputMode="decimal"
            placeholder="1.2897"
            value={lat}
            disabled={disabled}
            aria-invalid={invalid || undefined}
            onChange={(event) => setLat(event.target.value)}
            onPaste={pastePair}
            onKeyDown={onKeyDown}
          />
        </label>
        <label className="grid gap-1.5" htmlFor="map-server-lon">
          <span className="text-xs font-medium text-slate-600">{t("settings.mapServerLocationLon")}</span>
          <Input
            id="map-server-lon"
            inputMode="decimal"
            placeholder="103.8501"
            value={lon}
            disabled={disabled}
            aria-invalid={invalid || undefined}
            onChange={(event) => setLon(event.target.value)}
            onPaste={pastePair}
            onKeyDown={onKeyDown}
          />
        </label>
      </div>
      {invalid ? (
        <span className="text-xs text-danger" role="alert">{t("settings.mapServerLocationInvalid")}</span>
      ) : ownerOnlyHint ? (
        <span className="text-xs text-muted-foreground">{t("settings.mapServerLocationOwnerOnly")}</span>
      ) : null}
    </div>
  );
}
