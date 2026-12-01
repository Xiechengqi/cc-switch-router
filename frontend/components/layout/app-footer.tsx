"use client";

import Image from "next/image";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { PresenceStats } from "@/components/dashboard/presence-footer";
import { CurrencyChoice, LanguageChoice, RegionSwitcher } from "@/components/layout/preference-controls";

const LINK = "rounded-sm transition-colors hover:text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

/**
 * Site footer: brand and live presence on the left, the site preferences on
 * the right. Region, language and currency live here so visitors who are not
 * signed in can reach them too.
 */
export function AppFooter({ showPresence }: { showPresence: boolean }) {
  const { t } = useLocaleText();
  return (
    <footer className="mt-auto border-t border-slate-200">
      <div className="mx-auto flex w-[calc(100%-2rem)] max-w-7xl flex-col gap-4 py-5 md:flex-row md:items-center md:justify-between">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-500">
          <span className="inline-flex items-center gap-2 font-semibold text-slate-700">
            <Image src="/router-logo.svg" alt="" width={16} height={16} className="h-4 w-4 shrink-0" />
            TokenSwitch
          </span>
          {showPresence ? <PresenceStats /> : null}
          <a href="https://github.com/Xiechengqi/tokenswitch-router" target="_blank" rel="noopener noreferrer" className={LINK}>
            GitHub
          </a>
        </div>
        <div role="group" aria-label={t("nav.sitePreferences")} className="flex min-w-0 flex-wrap items-center gap-2">
          <RegionSwitcher />
          <LanguageChoice />
          <span className="hidden h-5 w-px bg-slate-200 sm:block" aria-hidden />
          <CurrencyChoice />
        </div>
      </div>
    </footer>
  );
}
