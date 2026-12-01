"use client";

import { Button, toast } from "@heroui/react";
import { useRouter } from "next/navigation";
import * as React from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { ConfirmAlertDialog } from "@/components/common/confirm-alert-dialog";
import { PageSkeleton } from "@/components/common/page-skeleton";
import { ModelHubPanel, useModelRoutingController, type ModelRoutingController } from "@/components/dashboard/model-hub-panel";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { ROUTER_BEFORE_NAVIGATE_EVENT, type RouterBeforeNavigateDetail } from "@/lib/dashboard-nav";
import {
  MAX_USER_MODEL_ROUTES,
  modelRouteDeepLinkShareId,
  replaceConsumedModelRouteDeepLink,
  windowSearchString,
  type ModelRoutingProtocol,
} from "@/lib/model-routing";

/**
 * The gateway: one endpoint and key for every client, and the rules that
 * split its traffic across Shares. The top bar names the page, so the page
 * itself starts with the work (the heading is for screen readers only).
 */
export function GatewayPage() {
  const { session, loading } = useAuth();
  const { t } = useLocaleText();
  const authed = !!session?.authenticated;
  const viewerKey = authed ? session?.user?.email?.trim().toLowerCase() || "" : "";
  const controller = useModelRoutingController(!!viewerKey, viewerKey);

  return (
    <main className="mx-auto grid w-[calc(100%-2rem)] min-w-0 max-w-7xl gap-5 pb-12">
      <h1 className="sr-only">{t("nav.gatewayTab")}</h1>
      {viewerKey ? (
        <GatewayWorkspace key={viewerKey} controller={controller} />
      ) : loading ? (
        <PageSkeleton inset />
      ) : (
        <div className="grid justify-items-center gap-3 rounded-md border border-dashed border-slate-200 px-4 py-10 text-center text-sm text-slate-500">
          <p>{t("gateway.signInRequired")}</p>
          <Button variant="primary" className="h-11" onClick={() => window.dispatchEvent(new CustomEvent("router-open-login"))}>
            {t("nav.login")}
          </Button>
        </div>
      )}
    </main>
  );
}

function GatewayWorkspace({ controller }: { controller: ModelRoutingController }) {
  const { t } = useLocaleText();
  const { profile, addRouteForShare } = controller;
  const routeCount = controller.routes.length;
  const [focusRequest, setFocusRequest] = React.useState(0);
  const [focusProtocol, setFocusProtocol] = React.useState<ModelRoutingProtocol | null>(null);
  const consumedDeepLinkRef = React.useRef("");

  // A Share card's "route to this Share" opens /gateway/?action=add-route&shareId=…
  React.useEffect(() => {
    const searchString = windowSearchString();
    const shareId = modelRouteDeepLinkShareId(searchString);
    if (!shareId) {
      consumedDeepLinkRef.current = "";
      return;
    }
    if (!profile) return;
    const actionKey = `${shareId}:${searchString}`;
    if (consumedDeepLinkRef.current === actionKey) return;
    consumedDeepLinkRef.current = actionKey;
    if (!profile.eligibleShares.some((share) => share.shareId === shareId)) {
      toast.danger(t("modelHub.targetUnavailable"));
    } else if (routeCount >= MAX_USER_MODEL_ROUTES) {
      toast.danger(t("modelHub.validationTooMany"));
    } else {
      const appType = addRouteForShare(shareId);
      if (appType) setFocusProtocol(appType);
      setFocusRequest((value) => value + 1);
    }
    replaceConsumedModelRouteDeepLink();
  }, [addRouteForShare, profile, routeCount, t]);

  return (
    <>
      <ModelHubPanel controller={controller} focusRequest={focusRequest} focusProtocol={focusProtocol} />
      <UnsavedNavigationGuard dirty={controller.dirty} />
    </>
  );
}

/**
 * The draft lives on this page, so leaving it drops unsaved rules. Closing the
 * tab is covered by the controller's beforeunload prompt; this catches in-app
 * links and menu navigation and asks first.
 */
function UnsavedNavigationGuard({ dirty }: { dirty: boolean }) {
  const { t } = useLocaleText();
  const router = useRouter();
  const [pendingHref, setPendingHref] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!dirty) return;
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]");
      if (!(anchor instanceof HTMLAnchorElement) || anchor.hasAttribute("download")) return;
      if (anchor.target && anchor.target !== "_self") return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      // Capture phase on document runs before React's root listener, so the
      // Next.js Link never starts its navigation.
      event.preventDefault();
      event.stopPropagation();
      setPendingHref(`${url.pathname}${url.search}${url.hash}`);
    };
    const onNavigate = (event: Event) => {
      const href = (event as CustomEvent<RouterBeforeNavigateDetail>).detail?.href;
      if (!href) return;
      event.preventDefault();
      setPendingHref(href);
    };
    document.addEventListener("click", onClick, true);
    window.addEventListener(ROUTER_BEFORE_NAVIGATE_EVENT, onNavigate);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener(ROUTER_BEFORE_NAVIGATE_EVENT, onNavigate);
    };
  }, [dirty]);

  return (
    <ConfirmAlertDialog
      open={!!pendingHref}
      title={t("modelHub.unsavedTitle")}
      description={t("gateway.leaveDescription")}
      confirmLabel={t("gateway.leaveConfirm")}
      cancelLabel={t("common.cancel")}
      tone="warning"
      onConfirm={() => {
        const href = pendingHref;
        setPendingHref(null);
        if (href) router.push(href);
      }}
      onOpenChange={(open) => !open && setPendingHref(null)}
    />
  );
}
