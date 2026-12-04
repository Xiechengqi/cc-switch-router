"use client";

import * as React from "react";
import { Button } from "@heroui/react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/components/auth/auth-provider";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { OnlineClientMarket } from "@/components/dashboard/client-market/online-market";
import { clientMarketTenantHref } from "@/lib/dashboard-nav";
import { ClientConsoleIframe } from "./client-console/client-console-iframe";
import { authFetch, readAuthState } from "@/lib/auth";
import { getOnlineLease, type OnlineLease } from "@/lib/online-client-market";
import { sameLoginContext } from "@/lib/password-auth";
import { useLoginContextKey } from "@/lib/use-login-context";
import { clientMarketTenantFromQuery, clientMarketWorkspaceFromQuery, ROUTER_OPEN_LOGIN_EVENT } from "./client-market/host-utils";

/** Query parameters: `focus` (listing installation or lease id), `provider`,
 * `terminationId` (opens the termination dialog) and `rentalId` (personal record). */
export function ClientMarketPage() {
  const { t } = useLocaleText();
  const { session } = useAuth();
  const searchParams = useSearchParams();
  const actor = session?.authenticated ? session.user?.id : undefined;
  const router = useRouter();
  const queryTerminationId = searchParams.get("terminationId");
  const openId = searchParams.get("openLease") || searchParams.get("embeddedLease");
  const rentalId = searchParams.get("rentalId");
  const legacyRentals = !openId && !queryTerminationId
    && clientMarketWorkspaceFromQuery(searchParams.get("view"), searchParams.get("tab")) === "catalog"
    && clientMarketTenantFromQuery(searchParams.get("view"), rentalId);
  const rentalFocus = rentalId || searchParams.get("focus") || undefined;
  React.useEffect(() => {
    if (legacyRentals) router.replace(clientMarketTenantHref(rentalFocus));
  }, [legacyRentals, rentalFocus, router]);
  if (legacyRentals) return <p role="status">{t("common.loading")}</p>;
  if (openId)
    return (
      <WorkspaceLaunch
        key={JSON.stringify([actor, openId, searchParams.has("embeddedLease")])}
        id={openId}
        embedded={searchParams.has("embeddedLease")}
      />
    );
  return (
    <main className="mx-auto grid min-w-0 w-[calc(100%-2rem)] max-w-7xl grid-cols-[minmax(0,1fr)] gap-5 pb-10">
      <h1 className="sr-only">{t("clientMarket.title")}</h1>
      <OnlineClientMarket />
    </main>
  );
}

function WorkspaceLaunch({ id, embedded }: { id: string; embedded: boolean }) {
  const { session, loading } = useAuth();
  const { t } = useLocaleText();
  const actor = session?.authenticated ? session.user?.id : null;
  const loginContext = useLoginContextKey();
  const [frame, setFrame] = React.useState<{ loginContext: string; lease: OnlineLease } | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [attempt, retry] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    if (loading) return;
    if (!actor) {
      window.dispatchEvent(new Event(ROUTER_OPEN_LOGIN_EVENT));
      return;
    }
    const ctl = new AbortController();
    const auth = readAuthState();
    const current = () => !ctl.signal.aborted && sameLoginContext(auth, readAuthState());
    setFailed(false);
    async function open() {
      const lease = await getOnlineLease(id, ctl.signal, auth);
      if (!current()) return;
      if (!lease || lease.state !== "active") throw new Error("lease unavailable");
      const url = new URL(lease.clientUrl);
      if (
        !["https:", "http:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        !lease.alias ||
        url.hostname.split(".")[0] !== lease.alias.toLowerCase()
      )
        throw new Error("invalid lease origin");
      if (embedded) {
        setFrame({ loginContext, lease });
        return;
      }
      const nonce = crypto.randomUUID();
      const response = await authFetch("/v1/auth/client-web-tickets", {
        method: "POST",
        signal: ctl.signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ installationId: id, kind: "console", nonce }),
      }, auth);
      if (!response.ok) throw new Error("workspace login unavailable");
      const { ticket, origin } = await response.json();
      if (origin !== url.origin || typeof ticket !== "string" || !/^[a-zA-Z0-9]{48}$/.test(ticket))
        throw new Error("invalid lease ticket");
      if (!current()) return;
      const form = document.createElement("form");
      form.method = "post";
      form.action = new URL("/web-api/auth/router-launch", origin).href;
      for (const [name, value] of Object.entries({ ticket, nonce })) {
        const field = document.createElement("input");
        field.type = "hidden";
        field.name = name;
        field.value = value;
        form.appendChild(field);
      }
      document.body.appendChild(form);
      form.submit();
      form.remove();
    }
    void open().catch(() => {
      if (current()) setFailed(true);
    });
    return () => ctl.abort();
  }, [actor, loading, embedded, id, attempt, loginContext]);
  if (actor && !loading && frame?.loginContext === loginContext)
    return (
      <main className="h-[85dvh]">
        <ClientConsoleIframe
          window={{
            id,
            clientId: id,
            reloadKey: 0,
            title: frame.lease.alias,
            url: frame.lease.clientUrl,
            kind: "console",
          }}
        />
      </main>
    );
  return (
    <main className="mx-auto grid max-w-md gap-3 p-5">
      <h1>{t("online.console")}</h1>
      {!loading && !actor ? (
        <Button onPress={() => window.dispatchEvent(new Event(ROUTER_OPEN_LOGIN_EVENT))}>
          {t("nav.login")}
        </Button>
      ) : failed ? (
        <>
          <p role="alert">{t("lease.unavailable")}</p>
          <Button onPress={retry}>{t("common.retry")}</Button>
        </>
      ) : (
        <p role="status">{t("common.loading")}</p>
      )}
      <a href={clientMarketTenantHref(id)}>{t("online.myLeases")}</a>
    </main>
  );
}
