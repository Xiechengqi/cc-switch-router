"use client";

import * as React from "react";
import { useLocaleText } from "@/components/i18n/locale-provider";

/**
 * Live page presence for the dashboard footer. Each open page reports itself
 * every 15 seconds and reads back the totals.
 */
export function PresenceStats() {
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
    <>
      <span className="inline-flex items-center gap-1.5">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden />
        {t("dashboard.pageOnline")}
        <strong className="font-semibold tabular-nums text-slate-700">{presence?.onlineCount ?? 0}</strong>
      </span>
      <span className="inline-flex items-center gap-1.5">
        {t("dashboard.emailSent24h")}
        <strong className="font-semibold tabular-nums text-slate-700">{presence?.emailSent24h ?? 0}</strong>
      </span>
      {presence?.telegramUrl ? (
        <a href={presence.telegramUrl} target="_blank" rel="noopener noreferrer" className="rounded-sm transition-colors hover:text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
          Telegram
        </a>
      ) : null}
    </>
  );
}
