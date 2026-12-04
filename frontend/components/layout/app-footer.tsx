"use client";

import Image from "next/image";
import * as React from "react";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { PresenceStats } from "@/components/dashboard/presence-footer";
import { CurrencyChoice, LanguageChoice, RegionSwitcher } from "@/components/layout/preference-controls";

const LINK = "rounded-sm transition-colors hover:text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

/** Bottom-pinned page chrome reads this to sit above the footer. */
const FOOTER_HEIGHT_VAR = "--app-footer-h";

/**
 * Publishes the footer's rendered height as `--app-footer-h`, so other
 * sticky bars (the Settings save bar) clear it even when it wraps on phones.
 */
function useFooterHeightVar(ref: React.RefObject<HTMLElement | null>) {
  React.useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const root = document.documentElement;
    const publish = () => root.style.setProperty(FOOTER_HEIGHT_VAR, `${node.offsetHeight}px`);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(node);
    return () => {
      observer.disconnect();
      root.style.removeProperty(FOOTER_HEIGHT_VAR);
    };
  }, [ref]);
}

/**
 * Site footer, pinned to the bottom of the viewport like the top bar is to
 * the top: brand, live presence and links on the left, the site preferences
 * on the right. Region, language and currency live here so visitors who are
 * not signed in can reach them too.
 */
export function AppFooter({ showPresence }: { showPresence: boolean }) {
  const { t } = useLocaleText();
  const ref = React.useRef<HTMLElement>(null);
  useFooterHeightVar(ref);
  return (
    <footer ref={ref} className="sticky bottom-0 z-30 mt-auto bg-background/85 backdrop-blur-md">
      <div className="mx-auto flex w-[calc(100%-2rem)] max-w-7xl flex-wrap items-center justify-between gap-x-4 gap-y-1.5 py-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
          <a
            href="https://tokenswitch.org"
            target="_blank"
            rel="noopener noreferrer"
            className={`inline-flex items-center gap-2 font-semibold text-slate-700 ${LINK}`}
          >
            <Image src="/router-logo.svg" alt="" width={16} height={16} className="h-4 w-4 shrink-0" />
            TokenSwitch
          </a>
          {showPresence ? <PresenceStats /> : null}
          <a href="https://github.com/Xiechengqi/tokenswitch-router" target="_blank" rel="noopener noreferrer" className={LINK}>
            GitHub
          </a>
          <a href="https://x.com/tokenswitch" target="_blank" rel="noopener noreferrer" className={LINK}>
            X
          </a>
        </div>
        <div role="group" aria-label={t("nav.sitePreferences")} className="flex min-w-0 flex-wrap items-center gap-1.5">
          <RegionSwitcher />
          <LanguageChoice />
          <CurrencyChoice />
        </div>
      </div>
    </footer>
  );
}
