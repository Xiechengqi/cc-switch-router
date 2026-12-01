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

export type RegionOption = {
  name: string;
  url: string;
};

type RegionsCache = {
  regions: RegionOption[];
  selected: string;
};

/** Survives remounts during soft and hard navigations. */
let regionsMemoryCache: RegionsCache | null = null;

export function normalizeRegionUrl(url: string) {
  const trimmed = url.trim();
  if (!trimmed) return "";
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

function currentRegionName(regions: RegionOption[]) {
  if (typeof window === "undefined") return "";
  const hostname = window.location.hostname || "";
  const matched = regions.find((region) => {
    try {
      return new URL(normalizeRegionUrl(region.url)).hostname === hostname;
    } catch {
      return false;
    }
  });
  return matched?.name || "";
}

function useRegions() {
  const [regions, setRegions] = React.useState<RegionOption[]>(() => regionsMemoryCache?.regions || []);
  const [selected, setSelected] = React.useState(() => regionsMemoryCache?.selected || "");

  React.useEffect(() => {
    let cancelled = false;
    async function load() {
      const response = await fetch("/v1/regions", { cache: "no-store" });
      if (!response.ok || cancelled) return;
      const nextRegions = (await response.json()) as RegionOption[];
      const nextSelected = currentRegionName(nextRegions) || nextRegions[0]?.name || "";
      regionsMemoryCache = { regions: nextRegions, selected: nextSelected };
      if (cancelled) return;
      setRegions(nextRegions);
      setSelected(nextSelected);
    }
    load().catch(console.error);
    return () => {
      cancelled = true;
    };
  }, []);

  return { regions, selected, setSelected };
}

/** Toolbar-sized control classes from the dashboard design rules. */
const CHIP = "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-40";
const CHIP_IDLE = "bg-slate-100 font-medium text-slate-600 hover:bg-slate-200 hover:text-slate-900";

/** Each region is its own Router; picking one opens that Router's site. */
export function RegionSwitcher() {
  const { t } = useLocaleText();
  const { regions, selected, setSelected } = useRegions();
  if (regions.length === 0) return null;

  const openRegion = (name: string) => {
    if (!name || name === selected) return;
    const region = regions.find((item) => item.name === name);
    const href = region ? normalizeRegionUrl(region.url) : "";
    if (!href) return;
    setSelected(name);
    window.location.href = href;
  };

  return (
    <Dropdown>
      <Dropdown.Trigger
        aria-label={selected ? `${t("nav.region")}: ${selected}` : t("nav.region")}
        className={cn(CHIP, CHIP_IDLE, "max-w-[12rem] outline-none")}
      >
        <Globe className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden />
        <span className="min-w-0 truncate">{selected || t("nav.region")}</span>
        <ChevronUp className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden />
      </Dropdown.Trigger>
      <Dropdown.Popover placement="top start" className="min-w-[10rem]">
        <Dropdown.Menu
          aria-label={t("nav.regions")}
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={selected ? [selected] : []}
          onSelectionChange={(keys) => {
            if (keys === "all") return;
            const [key] = keys;
            if (key !== undefined) openRegion(String(key));
          }}
        >
          {regions.map((region) => (
            <Dropdown.Item key={region.name} id={region.name} textValue={region.name} className="text-sm">
              {region.name}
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
