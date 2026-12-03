"use client";

import { Dropdown } from "@heroui/react";
import { ChevronUp, Coins, Globe, Languages } from "lucide-react";
import * as React from "react";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { cn } from "@/lib/utils";

/**
 * Site-wide preferences (region, language, display currency). The footer shows
 * them to everyone; the avatar menu repeats language and currency for
 * signed-in users, and the top bar keeps a language toggle for visitors.
 */

type Region = { peerId: string; name: string; origin: string; official: boolean; isSelf: boolean; listed: boolean; validUntil: number };
type Directory = { version: number; generatedAt: number; regions: Region[] };
let cachedRegions: Region[] = [];

function safeRegionOrigin(value: string, self: boolean) {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || (self && url.protocol === "http:"))
      && url.origin === value && !url.username && !url.password;
  } catch { return false; }
}

function useRegions() {
  const [regions, setRegions] = React.useState<Region[]>([]);
  const inFlight = React.useRef<AbortController | null>(null);
  const refresh = React.useCallback(async () => {
    if (document.hidden || inFlight.current) return;
    const controller = new AbortController();
    inFlight.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 6000);
    try {
      const response = await fetch("/v1/federation/directory", { cache: "no-store", signal: controller.signal });
      if (!response.ok) return;
      const data: Directory = await response.json();
      if (data.version !== 1 || !Number.isFinite(data.generatedAt) || !Array.isArray(data.regions) ||
          data.regions.length > 129 || controller.signal.aborted) return;
      const receivedAt = Date.now();
      const fresh: Region[] = [];
      for (const r of data.regions) {
        if (!r || typeof r.peerId !== "string" || typeof r.name !== "string" ||
            typeof r.isSelf !== "boolean" || !Number.isFinite(r.validUntil) || !safeRegionOrigin(r.origin, r.isSelf)) continue;
        // An old HTTP response must never start a new five-minute validity period.
        const lifetime = Math.min(300, r.validUntil - data.generatedAt) * 1000;
        const validUntil = Math.min(r.validUntil * 1000, receivedAt + lifetime);
        if (r.isSelf || (r.listed === true && validUntil > receivedAt)) {
          fresh.push({ ...r, validUntil });
        }
      }
      cachedRegions = fresh;
      setRegions(cachedRegions);
    } catch { /* Unexpired observations remain usable until their deadline. */ }
    finally {
      clearTimeout(timeout);
      if (inFlight.current === controller) inFlight.current = null;
    }
  }, []);
  React.useEffect(() => {
    setRegions(cachedRegions);
    void refresh();
    const interval = window.setInterval(refresh, 45_000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      inFlight.current?.abort(); inFlight.current = null;
      clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);
  React.useEffect(() => {
    const deadlines = regions.filter(r => !r.isSelf).map(r => r.validUntil);
    if (!deadlines.length) return;
    const timer = window.setTimeout(() => {
      setRegions(current => current.filter(r => r.isSelf || r.validUntil > Date.now()));
    }, Math.max(0, Math.min(...deadlines) - Date.now()) + 1);
    return () => clearTimeout(timer);
  }, [regions]);
  return { regions: regions.filter(r => r.isSelf || r.validUntil > Date.now()), refresh };
}

/** Toolbar-sized control classes from the dashboard design rules. */
const CHIP = "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-40";
const CHIP_IDLE = "bg-slate-100 font-medium text-slate-600 hover:bg-slate-200 hover:text-slate-900";

/** Each region is its own Router; picking one opens that Router's site. */
export function RegionSwitcher() {
  const { t } = useLocaleText();
  const { regions, refresh } = useRegions();
  const current = regions.find(r => r.isSelf);
  if (!current) return null;
  const openRegion = (peerId: string) => {
    const region = regions.find(r => r.peerId === peerId);
    if (region && !region.isSelf && region.validUntil > Date.now()) window.location.assign(region.origin);
  };

  return (
    <Dropdown onOpenChange={open => { if (open) void refresh(); }}>
      <Dropdown.Trigger
        aria-label={`${t("nav.region")}: ${current.name}`}
        className={cn(CHIP, CHIP_IDLE, "max-w-[12rem] outline-none")}
      >
        <Globe className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden />
        <span className="min-w-0 truncate">{current.name}</span>
        <ChevronUp className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden />
      </Dropdown.Trigger>
      <Dropdown.Popover placement="top start" className="min-w-[10rem]">
        <Dropdown.Menu
          aria-label={t("nav.regions")}
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[current.peerId]}
          onSelectionChange={(keys) => {
            if (keys === "all") return;
            const [key] = keys;
            if (key !== undefined) openRegion(String(key));
          }}
        >
          {regions.map((region) => (
            <Dropdown.Item key={region.peerId} id={region.peerId} textValue={region.name} className="text-sm">
              <div className="grid">
                <span>{region.name}</span>
                <span className="text-xs text-slate-600">{t(region.isSelf ? "federation.self" : region.official ? "federation.official" : "federation.community")} · {new URL(region.origin).host}</span>
              </div>
              <Dropdown.ItemIndicator />
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}

/**
 * One chip per preference: it shows the current value and a tap flips to the
 * other one. The accessible name states the target, the tooltip repeats it.
 */
function PreferenceToggle({
  label,
  icon,
  current,
  target,
  title,
  disabled,
  onToggle,
}: {
  label: string;
  icon: React.ReactNode;
  current: string;
  target: string;
  title?: string;
  disabled?: boolean;
  onToggle: () => void;
}) {
  const { t } = useLocaleText();
  const action = t("common.switchTo", { target });
  return (
    <button
      type="button"
      aria-label={`${label}: ${current}. ${action}`}
      title={title ? `${action} · ${title}` : action}
      disabled={disabled}
      className={cn(CHIP, CHIP_IDLE)}
      onClick={onToggle}
    >
      {icon}
      <span className="tabular-nums">{current}</span>
    </button>
  );
}

export function LanguageChoice() {
  const { locale, setLocale, t } = useLocaleText();
  const english = locale === "en";
  return (
    <PreferenceToggle
      label={t("common.language")}
      icon={<Languages className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden />}
      current={english ? "English" : "中文"}
      target={english ? "中文" : "English"}
      onToggle={() => setLocale(english ? "zh-CN" : "en")}
    />
  );
}

export function CurrencyChoice() {
  const { displayCurrency, setDisplayCurrency, fxRateFresh, fxRateLabel, t } = useLocaleText();
  const usd = displayCurrency === "USD";
  const rateTitle = fxRateFresh ? t("common.currencyRate", { rate: fxRateLabel }) : t("common.currencyUnavailable");
  return (
    <PreferenceToggle
      label={t("common.currency")}
      icon={<Coins className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden />}
      current={displayCurrency}
      target={usd ? "CNY" : "USD"}
      title={rateTitle}
      // Without a verified rate CNY cannot be shown; going back to USD always works.
      disabled={usd && !fxRateFresh}
      onToggle={() => setDisplayCurrency(usd ? "CNY" : "USD")}
    />
  );
}

/** Visitors' one-tap language toggle, sized to the top bar. */
export function LanguageToggle() {
  const { locale, setLocale, t } = useLocaleText();
  const toEnglish = locale !== "en";
  return (
    <button
      type="button"
      // Names the target language, so the visible "EN" / "中" is part of the name.
      aria-label={`${t("common.language")}: ${toEnglish ? "English" : "中文"}`}
      lang={toEnglish ? "en" : "zh-CN"}
      className="inline-flex h-11 shrink-0 items-center justify-center rounded-md px-2 text-sm font-medium text-slate-500 transition-colors hover:text-slate-700 active:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      onClick={() => setLocale(toEnglish ? "en" : "zh-CN")}
    >
      {toEnglish ? "EN" : "中"}
    </button>
  );
}
