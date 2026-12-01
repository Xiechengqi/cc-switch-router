"use client";

import * as React from "react";
import { useLocaleText } from "@/components/i18n/locale-provider";

export function PresenceFooter() {
  const { t } = useLocaleText();
  const [presence, setPresence] = React.useState<{
    onlineCount: number;
    emailSent24h: number;
    telegramUrl?: string | null;
  } | null>(null);
  React.useEffect(() => {
    const sessionId = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
    async function tick() {
      const res = await fetch("/v1/dashboard/presence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
      });
      if (res.ok) setPresence(await res.json());
    }
    tick().catch(console.error);
    const id = window.setInterval(() => tick().catch(console.error), 15000);
    return () => window.clearInterval(id);
  }, []);
  return (
    <footer className="mx-auto mt-auto flex w-[calc(100%-2rem)] max-w-7xl shrink-0 flex-wrap items-center justify-center gap-2 py-6 font-mono text-[11px] uppercase tracking-[0.1em] text-muted-foreground">
      <span>{t("dashboard.pageOnline")} <strong className="ml-1 text-foreground">{presence?.onlineCount ?? 0}</strong></span>
      <span className="opacity-50">|</span>
      <span>{t("dashboard.emailSent24h")} <strong className="ml-1 text-foreground">{presence?.emailSent24h ?? 0}</strong></span>
      <span className="opacity-50">|</span>
      <a href="https://github.com/Xiechengqi/tokenswitch-router" target="_blank" rel="noopener noreferrer" className="hover:text-primary">GitHub</a>
      {presence?.telegramUrl ? (
        <>
          <span className="opacity-50">|</span>
          <a href={presence.telegramUrl} target="_blank" rel="noopener noreferrer" className="hover:text-primary">
            Telegram
          </a>
        </>
      ) : null}
    </footer>
  );
}
