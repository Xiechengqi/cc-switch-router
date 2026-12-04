"use client";

import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronRight,
  CircleGauge,
  Database,
  Eye,
  Globe,
  HardDrive,
  KeyRound,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShoppingBag,
  Trash2,
  Wifi,
  Wallet,
} from "lucide-react";
import { Alert, Button, Chip, Input, Switch, TextArea } from "@heroui/react";
import * as React from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { ConfirmAlertDialog } from "@/components/common/confirm-alert-dialog";
import { CompactSelect } from "@/components/common/compact-select";
import { InfoHint } from "@/components/common/info-hint";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { AlertChannelsPanel } from "@/components/settings/alert-channels-panel";
import { RequestModerationSettings } from "@/components/settings/request-moderation-settings";
import { EmailChannelPanel } from "@/components/settings/email-channel-panel";
import { AnnouncementPanel } from "@/components/settings/announcement-panel";
import { FederationPanel } from "@/components/settings/federation-panel";
import { MapDisplayPanel } from "@/components/settings/map-display-panel";
import { ModelPricesPanel } from "@/components/settings/model-prices-panel";
import { OfficialTopupSettings, useFinanceReadiness } from "./official-topup-settings";
import { WalletPolicySettings } from "./wallet-policy-settings";
import { WalletRiskPolicySettings } from "./wallet-risk-policy-settings";
import { MarketTrialSettings } from "./market-trial-settings";
import { ClientTerminationSettings } from "./client-termination-settings";
import { ShareTerminationSettings } from "./share-termination-settings";
import { CommissionPolicySettings } from "./commission-policy-settings";
import { VoucherFinanceSettings } from "./voucher-finance";
import { financeDeskHref, financeDeskLocation } from "@/lib/finance-navigation";
import { MarketPaymentChannelsPanel } from "@/components/settings/market-payment-channels-panel";
import { BinancePayOwnerPanel } from "@/components/settings/binance-pay-owner-panel";
import { usePersistentState } from "@/lib/use-persistent-state";
import {
  settingsCategoryDescription,
  settingsCategoryLabel,
  settingsFieldDescription,
  settingsFieldLabel,
  settingsFieldPlaceholder,
  settingsGroupLabel,
  settingsSectionLabel,
  settingsSectionKeywords,
  settingsValueSource,
} from "@/lib/settings-i18n";
import {
  ApiError,
  getMapDisplay,
  getSettings,
  removeUnrecognizedSettingsKeys,
  saveSettings,
  updateMapDisplay,
  validateClientServerRelease,
  validateSettings,
} from "@/lib/api";
import {
  DEFAULT_MAP_DISPLAY,
  rebaseMapDisplaySettings,
  sameMapDisplaySettings,
  toMapDisplayUpdate,
} from "@/lib/map-display-settings";
import type {
  MapDisplaySettings,
  ClientServerReleaseValidation,
  SettingValueEntry,
  SettingsCategoryId,
  SettingsField,
  SettingsPanelId,
  SettingsSection,
  SettingsSnapshot,
} from "@/lib/types";

type DirtyValue = string | boolean | null;
type ActiveCategory = "overview" | SettingsCategoryId;
type Banner = { kind: "default" | "success" | "destructive" | "warning"; text: string };
type Translate = ReturnType<typeof useLocaleText>["t"];

type ClientServerReleaseCheck = {
  release: string;
  phase:
    | "idle"
    | "invalid_format"
    | "checking"
    | "valid"
    | "not_found"
    | "incomplete_assets"
    | "commit_mismatch"
    | "unavailable";
  result?: ClientServerReleaseValidation;
};

const CLIENT_SERVER_RELEASE_KEY = "TOKENSWITCH_ROUTER_CLIENT_SERVER_RELEASE";
const LEGACY_WALLET_SECTION = "wallet_payments";
const MAP_SECTION = "map";

const CATEGORY_ICONS: Record<SettingsCategoryId, React.ComponentType<{ className?: string }>> = {
  site_access: Globe,
  accounts_security: KeyRound,
  marketplace: ShoppingBag,
  wallet: Wallet,
  notifications: Bell,
  monitoring: CircleGauge,
  data_retention: Database,
  connectivity: Wifi,
  deployment: HardDrive,
};

type SettingsNavigation = {
  activeCategory: ActiveCategory;
  activeSections: Partial<Record<SettingsCategoryId, string>>;
};

function settingsNavigation(value: unknown): SettingsNavigation {
  const saved = value && typeof value === "object" ? value as Partial<SettingsNavigation> : {};
  const category = saved.activeCategory;
  let activeCategory = typeof category === "string" && (category === "overview" || Object.hasOwn(CATEGORY_ICONS, category))
    ? category as ActiveCategory
    : "overview";
  const activeSections = saved.activeSections && typeof saved.activeSections === "object"
    ? Object.fromEntries(Object.entries(saved.activeSections).filter(([key, id]) =>
      Object.hasOwn(CATEGORY_ICONS, key) && typeof id === "string"))
    : {};
  if (activeSections.marketplace === LEGACY_WALLET_SECTION) {
    delete activeSections.marketplace;
    activeSections.wallet ??= "wallet_general";
    if (activeCategory === "marketplace") activeCategory = "wallet";
  }
  return { activeCategory, activeSections };
}

function isVisible(field: SettingsField) {
  return field.tier !== "managed";
}

export function SettingsPage() {
  const { session } = useAuth();
  return <SettingsWorkspace key={`${session?.user?.id ?? "signed-out"}:${session?.canManageFinance === true}`} />;
}

function SettingsWorkspace() {
  const { session, loading } = useAuth();
  const { t } = useLocaleText();
  const canManageFinance = session?.canManageFinance === true;
  const [fullSnapshot, setSnapshot] = React.useState<SettingsSnapshot | null>(null);
  const snapshot = React.useMemo(() => fullSnapshot && ({
    ...fullSnapshot,
    schema: { ...fullSnapshot.schema, sections: fullSnapshot.schema.sections.filter(section => section.id !== "wallet_risk" || canManageFinance) },
  }), [fullSnapshot, canManageFinance]);
  const [savedNavigation, setSavedNavigation, navigationReady] = usePersistentState<unknown>(
    "tokenswitch_router_settings_navigation_v2", null,
  );
  const { activeCategory, activeSections } = settingsNavigation(savedNavigation);
  // A deep link (`?section=` or the older `?panel=`) wins over the remembered
  // tab once, after the schema is known; later choices stay user-owned.
  const [navigationResolved, setNavigationResolved] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [dirty, setDirty] = React.useState<Record<string, DirtyValue>>({});
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string[]>>({});
  const [busy, setBusy] = React.useState("");
  const [banner, setBanner] = React.useState<Banner | null>(null);
  const [mapSaved, setMapSaved] = React.useState<MapDisplaySettings>(DEFAULT_MAP_DISPLAY);
  const [mapDraft, setMapDraft] = React.useState<MapDisplaySettings>(DEFAULT_MAP_DISPLAY);
  const [mapLoading, setMapLoading] = React.useState(true);
  const [mapError, setMapError] = React.useState("");
  const [settingsRevision, setSettingsRevision] = React.useState(0);
  const [pendingRevealKey, setPendingRevealKey] = React.useState("");
  const [expandedGroups, setExpandedGroups] = React.useState<Set<string>>(() => new Set());
  // Panels mount on first visit and stay mounted while their category is open,
  // so unsaved panel drafts survive tab switches without loading every panel.
  const [visitedSections, setVisitedSections] = React.useState<{ category: ActiveCategory; ids: Set<string> }>(
    () => ({ category: "overview", ids: new Set() }),
  );
  const [clientServerReleaseCheck, setClientServerReleaseCheck] = React.useState<ClientServerReleaseCheck>({
    release: "",
    phase: "idle",
  });
  const sectionPanelId = React.useId().replaceAll(":", "");

  const isAdmin = !!session?.isAdmin;
  const mapDirty = !sameMapDisplaySettings(mapDraft, mapSaved);
  const values = React.useMemo(
    () => Object.fromEntries((snapshot?.values || []).map((entry) => [entry.key, entry])),
    [snapshot],
  );
  const dirtyCount = Object.keys(dirty).length + (mapDirty ? 1 : 0);
  const clientServerReleaseField = snapshot?.schema.fields.find(
    (field) => field.key === CLIENT_SERVER_RELEASE_KEY,
  );
  const clientServerReleaseInput = clientServerReleaseField
    ? String(dirtyValue(clientServerReleaseField, values[CLIENT_SERVER_RELEASE_KEY], dirty) ?? "").trim()
    : "";
  const clientServerReleaseCandidate = clientServerReleaseInput || "latest";
  const normalizedClientServerRelease = /^(latest|[0-9a-f]{7})$/i.test(clientServerReleaseCandidate)
    ? clientServerReleaseCandidate.toLocaleLowerCase()
    : null;
  const clientServerReleaseDirty = Object.prototype.hasOwnProperty.call(dirty, CLIENT_SERVER_RELEASE_KEY);
  const clientServerReleaseReady = !clientServerReleaseDirty || (
    normalizedClientServerRelease !== null
    && clientServerReleaseCheck.release === normalizedClientServerRelease
    && clientServerReleaseCheck.phase === "valid"
  );

  const loadSettings = React.useCallback(async ({ preserveBanner = false, manageBusy = true } = {}) => {
    if (manageBusy) setBusy((current) => current || "load");
    try {
      const next = await getSettings();
      setSnapshot(next);
      setDirty({});
      setFieldErrors({});
      setSettingsRevision((revision) => revision + 1);
      if (!preserveBanner) setBanner(null);
      return true;
    } catch (cause) {
      setBanner({ kind: "destructive", text: errorMessage(cause) });
      return false;
    } finally {
      if (manageBusy) setBusy("");
    }
  }, []);

  const loadMap = React.useCallback(async () => {
    setMapLoading(true);
    try {
      const next = await getMapDisplay();
      setMapSaved(next);
      setMapDraft(next);
      setMapError("");
    } catch (cause) {
      setMapError(errorMessage(cause));
    } finally {
      setMapLoading(false);
    }
  }, []);

  React.useEffect(() => {
    if (!isAdmin) return;
    void loadSettings();
    void loadMap();
  }, [isAdmin, loadMap, loadSettings]);

  React.useEffect(() => {
    if (!navigationReady || !snapshot || navigationResolved) return;
    const url = new URL(window.location.href);
    const panel = url.searchParams.get("panel");
    const section = url.searchParams.get("section");
    const legacy = section === LEGACY_WALLET_SECTION || (!section && panel === "market_finance");
    const { orderId } = financeDeskLocation(url.searchParams);
    // The old settings page consumed its panel selector but left the order ID in the address bar.
    if (orderId && (legacy || (!panel && !section))) {
      window.location.replace(financeDeskHref("vouchers", orderId));
      return;
    }
    const requested = legacy || (section === "wallet_risk" && !canManageFinance) ? "wallet_general" : section;
    const target = snapshot.schema.sections.find(item => item.id === requested);
    setNavigationResolved(true);
    if (!target) {
      setSavedNavigation((current: unknown) => settingsNavigation(current));
      return;
    }
    setSavedNavigation((current: unknown) => {
      const navigation = settingsNavigation(current);
      return {
        activeCategory: target.category,
        activeSections: { ...navigation.activeSections, [target.category]: target.id },
      };
    });
    // Consume the shortcut so a refresh restores the newest choice instead.
    url.searchParams.delete("panel");
    url.searchParams.delete("section");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, [navigationReady, navigationResolved, setSavedNavigation, snapshot, canManageFinance]);

  React.useEffect(() => {
    if (!isAdmin || !clientServerReleaseField) {
      setClientServerReleaseCheck({ release: "", phase: "idle" });
      return;
    }
    if (!normalizedClientServerRelease) {
      setClientServerReleaseCheck({
        release: clientServerReleaseCandidate.toLocaleLowerCase(),
        phase: "invalid_format",
      });
      return;
    }

    const controller = new AbortController();
    let active = true;
    setClientServerReleaseCheck({ release: normalizedClientServerRelease, phase: "checking" });
    const timer = window.setTimeout(() => {
      void validateClientServerRelease(normalizedClientServerRelease, controller.signal)
        .then((result) => {
          if (!active) return;
          setClientServerReleaseCheck({
            release: result.release,
            phase: result.status,
            result,
          });
        })
        .catch((cause) => {
          if (!active || (cause instanceof DOMException && cause.name === "AbortError")) return;
          setClientServerReleaseCheck({
            release: normalizedClientServerRelease,
            phase: "unavailable",
          });
        });
    }, 600);
    return () => {
      active = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [clientServerReleaseCandidate, clientServerReleaseField, isAdmin, normalizedClientServerRelease]);

  React.useEffect(() => {
    if (!pendingRevealKey) return;
    const node = document.getElementById(`settings-field-${pendingRevealKey}`);
    if (!node) return;
    node.scrollIntoView({ block: "center", behavior: "smooth" });
    setPendingRevealKey("");
  }, [pendingRevealKey, activeCategory, activeSections, snapshot, expandedGroups]);

  const schema = snapshot?.schema;
  const categorySections = activeCategory === "overview"
    ? []
    : (schema?.sections || []).filter((section) => section.category === activeCategory);
  const activeSection = categorySections.find((section) => section.id === activeSections[activeCategory as SettingsCategoryId])
    || categorySections[0];
  const activeSectionId = navigationResolved ? activeSection?.id : undefined;
  const finance = useFinanceReadiness(isAdmin && !query.trim() && activeSectionId && ["share_market", "wallet_general", "payment_channels"].includes(activeSectionId) ? activeSectionId : undefined);

  React.useEffect(() => {
    if (!navigationResolved || query.trim()) return;
    setVisitedSections(current => {
      if (current.category !== activeCategory) {
        return { category: activeCategory, ids: new Set(activeSectionId ? [activeSectionId] : []) };
      }
      if (!activeSectionId || current.ids.has(activeSectionId)) return current;
      return { category: activeCategory, ids: new Set(current.ids).add(activeSectionId) };
    });
  }, [activeCategory, activeSectionId, navigationResolved, query]);

  if (loading || (isAdmin && !navigationReady)) {
    return <main className="mx-auto w-[calc(100%-2rem)] max-w-7xl py-12 text-muted-foreground">{t("common.loadingSession")}</main>;
  }

  if (!isAdmin) {
    return (
      <main className="settings-surface mx-auto grid w-[calc(100%-2rem)] max-w-4xl gap-4 py-12 text-foreground">
        <h1 className="font-display text-3xl">{t("settings.adminRequired")}</h1>
        <p className="text-muted-foreground">{t("settings.adminRequiredDesc")}</p>
      </main>
    );
  }

  const visibleSchemaFields = (schema?.fields || []).filter(isVisible);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const searching = !!normalizedQuery;
  const matchingFields = visibleSchemaFields.filter((field) => {
    if (!searching) return !!activeSection?.groups.includes(field.group);
    return [
      field.key,
      settingsFieldLabel(t, field),
      settingsFieldDescription(t, field),
      settingsGroupLabel(t, field.group),
    ].some((value) => value.toLocaleLowerCase().includes(normalizedQuery));
  });
  const shownFields = matchingFields.filter((field) => dependenciesSatisfied(field, schema?.fields || [], values, dirty));
  const matchingSections = searching ? (schema?.sections ?? []).filter(section => section.panels.length && [
    settingsSectionLabel(t, section), settingsCategoryLabel(t, schema?.categories.find(item => item.id === section.category)), settingsSectionKeywords(t, section),
  ].some(value => value.toLocaleLowerCase().includes(normalizedQuery))) : [];
  const groupedFields = groupFields(shownFields, searching ? undefined : activeSection?.groups);
  const category = schema?.categories.find((item) => item.id === activeCategory);
  const panelsToMount = categorySections.flatMap((section) =>
    (visitedSections.category === activeCategory && visitedSections.ids.has(section.id)) || (!searching && section.id === activeSectionId)
      ? section.panels.map((panel) => ({ section, panel }))
      : []);

  return (
    <main className="settings-surface mx-auto grid w-[calc(100%-2rem)] max-w-7xl gap-5 pb-10 text-foreground">
      <header className="grid gap-4 border-b pb-5 pt-2 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
        <div className="flex min-w-0 items-center gap-1">
          <h1 className="font-display text-3xl">{t("settings.title")}</h1>
          <InfoHint>{t("settings.workspaceDescription")}</InfoHint>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={() => reloadAll()} isDisabled={!!busy}>
            {busy === "load" ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            {t("common.reload")}
          </Button>
        </div>
      </header>

      {banner ? <Alert status={bannerStatus(banner.kind)} className="!text-slate-900">{banner.text}</Alert> : null}
      {snapshot?.pendingRestartKeys.length ? (
        <Alert status="warning" className="!text-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>{t("settings.pendingRestart", { count: snapshot.pendingRestartKeys.length })}</span>
            {activeCategory !== "overview" || searching ? (
              <Button size="sm" variant="ghost" onClick={() => selectCategory("overview")}>
                {t("settings.pendingRestartOpenOverview")}
              </Button>
            ) : null}
          </div>
        </Alert>
      ) : null}

      <section className="grid gap-5 lg:grid-cols-[230px_minmax(0,1fr)]">
        <aside className="h-fit rounded-md bg-muted/35 p-2 lg:sticky lg:top-4">
          <nav aria-label={t("settings.categoriesAria")} className="grid gap-1">
            <SettingsNavButton
              active={activeCategory === "overview" && !searching}
              label={t("settings.overview")}
              count={dirtyCount || undefined}
              icon={Eye}
              onClick={() => selectCategory("overview")}
            />
            {(schema?.categories || []).map((item) => (
              <SettingsNavButton
                key={item.id}
                active={activeCategory === item.id && !searching}
                label={settingsCategoryLabel(t, item)}
                count={(
                  categoryDirtyCount(item.id, visibleSchemaFields, dirty)
                  + (mapDirty && schema?.sections.some((section) => section.category === item.id && section.id === MAP_SECTION) ? 1 : 0)
                ) || undefined}
                icon={CATEGORY_ICONS[item.id]}
                onClick={() => selectCategory(item.id)}
              />
            ))}
          </nav>
        </aside>

        <div className="min-w-0">
          <div className="relative mb-5">
            <Search className="pointer-events-none absolute left-3 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={t("settings.search")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("settings.searchPlaceholder")}
              className="pl-9"
            />
          </div>

          {!snapshot && busy === "load" ? (
            <div className="flex min-h-64 items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t("settings.loading")}
            </div>
          ) : activeCategory === "overview" && !searching ? (
            <SettingsOverview
              snapshot={snapshot}
              dirtyCount={dirtyCount}
              onSelect={selectCategory}
              onRevealField={revealField}
              onRemoveUnrecognized={removeUnrecognized}
              removing={busy === "remove"}
            />
          ) : (
            <div className="grid gap-8">
              <div>
                <div className="flex min-w-0 items-center gap-1">
                  <h2 className="font-display text-2xl">
                    {searching ? t("settings.searchResults") : settingsCategoryLabel(t, category)}
                  </h2>
                  {!searching && settingsCategoryDescription(t, category)
                    ? <InfoHint>{settingsCategoryDescription(t, category)}</InfoHint>
                    : null}
                </div>
                {searching ? (
                  <p className="mt-2 text-sm text-muted-foreground">
                    {t("settings.searchResultCount", { count: shownFields.length + matchingSections.length })}
                  </p>
                ) : null}
              </div>

              {!searching && activeCategory === "deployment" && snapshot ? (
                <Alert status="default">{t("settings.deployment.notice", { path: snapshot.envPath })}</Alert>
              ) : null}

              {!searching && categorySections.length > 1 ? (
                <SettingsSubnav
                  sections={categorySections}
                  value={activeSectionId || ""}
                  panelId={sectionPanelId}
                  fields={visibleSchemaFields}
                  values={values}
                  dirty={dirty}
                  mapDirty={mapDirty}
                  onChange={(id) => selectSection(activeCategory as SettingsCategoryId, id)}
                />
              ) : null}

              <div
                id={!searching ? sectionPanelId : undefined}
                role={!searching && categorySections.length > 1 ? "tabpanel" : undefined}
                aria-labelledby={!searching && categorySections.length > 1
                  ? `${sectionPanelId}-tab-${Math.max(0, categorySections.findIndex((section) => section.id === activeSectionId))}`
                  : undefined}
                className="grid gap-8"
              >
                {groupedFields.map(([group, fields]) => (
                  <SettingsGroup
                    key={group}
                    group={group}
                    fields={fields}
                    flatten={searching}
                    expanded={expandedGroups.has(group)}
                    onToggle={() => toggleGroup(group)}
                    renderField={(field) => (
                      <SettingsFieldRow
                        key={field.key}
                        field={field}
                        entry={values[field.key]}
                        value={dirtyValue(field, values[field.key], dirty)}
                        dirty={Object.prototype.hasOwnProperty.call(dirty, field.key)}
                        errors={fieldErrors[field.key] || []}
                        clientServerReleaseCheck={field.key === CLIENT_SERVER_RELEASE_KEY
                          ? clientServerReleaseCheck
                          : undefined}
                        t={t}
                        onChange={(value) => updateDirty(field, value)}
                      />
                    )}
                    dirty={dirty}
                    fieldErrors={fieldErrors}
                  />
                ))}

                {matchingSections.length > 0 && <nav className="grid gap-1" aria-label={t("settings.groupsAria")}>
                  {matchingSections.map(section => <button type="button" key={section.id} onClick={() => { setQuery(""); selectSection(section.category, section.id); }}
                    className="flex items-center justify-between rounded-md border border-border px-3 py-3 text-left text-sm hover:bg-muted">
                    <span>{settingsCategoryLabel(t, schema?.categories.find(item => item.id === section.category))} · {settingsSectionLabel(t, section)}</span><ChevronRight className="size-4" />
                  </button>)}
                </nav>}
                {!shownFields.length && !matchingSections.length && searching ? (
                  <div className="rounded-md bg-muted/30 py-14 text-center text-sm text-muted-foreground">{t("settings.noSearchResults")}</div>
                ) : null}

                {panelsToMount.map(({ section, panel }) => (
                  <div key={`${section.id}:${panel}`} hidden={searching || section.id !== activeSectionId}>
                    {renderPanel(panel)}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {dirtyCount ? (
        <div className="sticky bottom-[calc(var(--app-footer-h,0px)+1rem)] z-20 flex flex-wrap items-center justify-between gap-3 rounded-md border bg-background/95 px-4 py-3 shadow-lg backdrop-blur">
          <span className="text-sm font-medium text-amber-700">{t("settings.unsavedChanges", { count: dirtyCount })}</span>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={resetDraft} isDisabled={!!busy}>
              <RotateCcw className="h-4 w-4" />
              {t("common.reset")}
            </Button>
            <Button
              variant="primary"
              onClick={() => void submit()}
              isDisabled={!!busy || !snapshot || !clientServerReleaseReady}
            >
              {busy === "save" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              {t("common.saveWithCount", { count: dirtyCount })}
            </Button>
          </div>
        </div>
      ) : null}
    </main>
  );

  function renderPanel(panel: SettingsPanelId) {
    switch (panel) {
      case "federation":
        return <FederationPanel canEdit={canManageFinance} />;
      case "map_display":
        return (
          <>
            <MapDisplayPanel canEdit canEditLocation={canManageFinance} value={mapDraft} onChange={setMapDraft} dirty={mapDirty} loading={mapLoading} />
            {mapError ? <Alert status="danger">{mapError}</Alert> : null}
          </>
        );
      case "announcement":
        return <InstantPanel><AnnouncementPanel /></InstantPanel>;
      case "model_prices":
        return <InstantPanel><ModelPricesPanel /></InstantPanel>;
      case "market_orders":
        return <OfficialTopupSettings marketOrders source={finance} canEdit={canManageFinance} onSection={id => selectSection("wallet", id)} />;
      case "rental_terms":
        return <div className="grid gap-4"><MarketTrialSettings /><ClientTerminationSettings /><ShareTerminationSettings /></div>;
      case "provider_commission":
        return <CommissionPolicySettings />;
      case "wallet_general":
        return <div className="grid gap-4"><OfficialTopupSettings source={finance} canEdit={canManageFinance} onSection={id => selectSection("wallet", id)} /><WalletPolicySettings canManageFinance={canManageFinance} /></div>;
      case "payment_channels":
        return <div className="grid gap-4"><MarketPaymentChannelsPanel canEdit={canManageFinance} active={activeSectionId === "payment_channels" && !searching} source={finance} /><BinancePayOwnerPanel canEdit={canManageFinance} active={activeSectionId === "payment_channels" && !searching} /></div>;
      case "wallet_risk":
        return canManageFinance ? <WalletRiskPolicySettings active={activeSectionId === "wallet_risk" && !searching} /> : null;
      case "wallet_vouchers":
        return <VoucherFinanceSettings active={activeSectionId === "wallet_vouchers" && !searching} />;
      case "email_health":
        return (
          <EmailChannelPanel
            refreshToken={settingsRevision}
            apiKeyConfigured={!!values.TOKENSWITCH_ROUTER_RESEND_API_KEY?.hasValue}
            fromConfigured={
              !!(values.TOKENSWITCH_ROUTER_RESEND_FROM?.hasValue
                || values.TOKENSWITCH_ROUTER_RESEND_FROM?.effectiveHasValue)
            }
            pendingRestart={
              !!values.TOKENSWITCH_ROUTER_RESEND_API_KEY?.pendingRestart
              || !!values.TOKENSWITCH_ROUTER_RESEND_FROM?.pendingRestart
              || !!values.TOKENSWITCH_ROUTER_RESEND_FROM_NAME?.pendingRestart
              || !!values.TOKENSWITCH_ROUTER_RESEND_REPLY_TO?.pendingRestart
            }
          />
        );
      case "telegram_health":
        return <AlertChannelsPanel channel="telegram" refreshToken={settingsRevision} />;
      case "bark_health":
        return <AlertChannelsPanel channel="bark" refreshToken={settingsRevision} />;
      case "request_moderation":
        return <RequestModerationSettings active={activeSectionId === "request_moderation" && !searching} />;
    }
  }

  function updateDirty(field: SettingsField, value: DirtyValue) {
    setFieldErrors((current) => {
      if (!current[field.key]) return current;
      const next = { ...current };
      delete next[field.key];
      return next;
    });
    setDirty((current) => {
      if (sameDirtyValue(field, value, baseValue(field, values[field.key]))) {
        const next = { ...current };
        delete next[field.key];
        return next;
      }
      return { ...current, [field.key]: value };
    });
  }

  function toggleGroup(group: string) {
    setExpandedGroups((current) => {
      const next = new Set(current);
      if (!next.delete(group)) next.add(group);
      return next;
    });
  }

  function selectCategory(next: ActiveCategory) {
    setSavedNavigation((current: unknown) => ({ ...settingsNavigation(current), activeCategory: next }));
    setQuery("");
  }

  function selectSection(categoryId: SettingsCategoryId, id: string) {
    setSavedNavigation((current: unknown) => {
      const navigation = settingsNavigation(current);
      return {
        activeCategory: categoryId,
        activeSections: { ...navigation.activeSections, [categoryId]: id },
      };
    });
  }

  function revealField(field: SettingsField) {
    selectSection(field.category, field.section);
    if (field.tier === "advanced") setExpandedGroups((current) => new Set(current).add(field.group));
    setQuery("");
    setPendingRevealKey(field.key);
  }

  function revealFirstFieldError(errors: Record<string, string[]>) {
    const field = snapshot?.schema.fields.find((candidate) => errors[candidate.key]?.length);
    if (!field) return;
    revealField(field);
  }

  function resetDraft() {
    setDirty({});
    setFieldErrors({});
    setMapDraft(mapSaved);
    setBanner(null);
  }

  function reloadAll() {
    void loadSettings();
    void loadMap();
  }

  async function removeUnrecognized(keys: string[]) {
    if (!snapshot) return;
    setBusy("remove");
    setBanner(null);
    // Refresh the snapshot without discarding field edits still in the draft.
    const refresh = async () => {
      const latest = await getSettings();
      setSnapshot(latest);
      setDirty((current) => reconcileDirty(latest, current));
      setSettingsRevision((revision) => revision + 1);
    };
    try {
      const result = await removeUnrecognizedSettingsKeys(snapshot.revision, keys);
      await refresh().catch(() => undefined);
      setBanner({ kind: "success", text: t("settings.unrecognized.removed", { count: result.removedKeys.length }) });
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "SETTINGS_REVISION_CONFLICT") {
        await refresh().catch(() => undefined);
        setBanner({ kind: "warning", text: t("settings.revisionConflict") });
      } else {
        setBanner({ kind: "destructive", text: errorMessage(cause) });
      }
    } finally {
      setBusy("");
    }
  }

  async function submit() {
    if (!snapshot) return;
    if (!clientServerReleaseReady) {
      const errors = { [CLIENT_SERVER_RELEASE_KEY]: [t("settings.clientServerRelease.saveBlocked")] };
      setFieldErrors(errors);
      revealFirstFieldError(errors);
      setBanner({ kind: "destructive", text: t("settings.clientServerRelease.saveBlocked") });
      return;
    }
    setBusy("save");
    setBanner(null);
    setFieldErrors({});
    let settingsSaved = false;
    let settingsReloadFailed = false;
    try {
      const updates = buildUpdates(snapshot.schema.fields, dirty);
      let settingsResult: Awaited<ReturnType<typeof saveSettings>> | null = null;
      if (Object.keys(updates).length) {
        const validation = await validateSettings(snapshot.revision, updates);
        if (!validation.valid) {
          setFieldErrors(validation.fieldErrors);
          revealFirstFieldError(validation.fieldErrors);
          setBanner({
            kind: "destructive",
            text: validation.formErrors[0] || t("settings.validationFailed"),
          });
          return;
        }
        settingsResult = await saveSettings(snapshot.revision, updates);
        settingsSaved = true;
        setDirty({});
        setFieldErrors({});
        setSnapshot((current) => current ? { ...current, revision: settingsResult!.revision } : current);
        settingsReloadFailed = !(await loadSettings({ preserveBanner: true, manageBusy: false }));
      }
      if (mapDirty) {
        const savedMap = await updateMapDisplay(toMapDisplayUpdate(mapDraft, mapSaved));
        setMapSaved(savedMap);
        setMapDraft(savedMap);
      }
      setBanner({
        kind: settingsReloadFailed || settingsResult?.restartRequiredKeys.length ? "warning" : "success",
        text: settingsReloadFailed
          ? t("settings.savedReloadFailed")
          : settingsResult
            ? t("settings.saved", {
              updated: settingsResult.updatedKeys.length,
              unchanged: settingsResult.unchangedKeys.length,
              restartRequired: settingsResult.restartRequiredKeys.length,
            })
            : t("settings.mapSaved"),
      });
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "SETTINGS_REVISION_CONFLICT") {
        try {
          const latest = await getSettings();
          setSnapshot(latest);
          setDirty(reconcileDirty(latest, dirty));
          setFieldErrors({});
          setSettingsRevision((revision) => revision + 1);
          setBanner({ kind: "warning", text: t("settings.revisionConflict") });
        } catch (reloadCause) {
          setBanner({
            kind: "destructive",
            text: t("settings.conflictReloadFailed", { reason: errorMessage(reloadCause) }),
          });
        }
        return;
      }
      if (cause instanceof ApiError && cause.code === "MAP_DISPLAY_REVISION_CONFLICT") {
        try {
          const latest = await getMapDisplay();
          setMapSaved(latest);
          setMapDraft(rebaseMapDisplaySettings(latest, mapSaved, mapDraft));
          setMapError("");
          const mapSection = snapshot.schema.sections.find((section) => section.id === MAP_SECTION);
          if (mapSection) selectSection(mapSection.category, mapSection.id);
          setQuery("");
          setBanner({
            kind: "warning",
            text: settingsSaved
              ? t("settings.mapRevisionConflictAfterSettings")
              : t("settings.mapRevisionConflict"),
          });
        } catch (reloadCause) {
          setBanner({
            kind: "destructive",
            text: t("settings.conflictReloadFailed", { reason: errorMessage(reloadCause) }),
          });
        }
        return;
      }
      if (cause instanceof ApiError && cause.code === "SETTINGS_VALIDATION_FAILED") {
        const errors = cause.details?.fieldErrors;
        if (errors && typeof errors === "object") {
          const nextErrors = errors as Record<string, string[]>;
          setFieldErrors(nextErrors);
          revealFirstFieldError(nextErrors);
        }
      }
      if (cause instanceof ApiError && cause.code?.startsWith("CLIENT_SERVER_RELEASE_")) {
        const nextErrors = { [CLIENT_SERVER_RELEASE_KEY]: [errorMessage(cause)] };
        setFieldErrors(nextErrors);
        revealFirstFieldError(nextErrors);
      }
      setBanner({
        kind: "destructive",
        text: settingsSaved
          ? t("settings.savedWithMapError", { reason: errorMessage(cause) })
          : errorMessage(cause),
      });
    } finally {
      setBusy("");
    }
  }
}

/** Marks a panel that saves through its own controls, not the save bar. */
function InstantPanel({ children }: { children: React.ReactNode }) {
  const { t } = useLocaleText();
  return (
    <div className="grid gap-4">
      <p className="text-xs text-muted-foreground">{t("settings.instantPanel")}</p>
      {children}
    </div>
  );
}

function SettingsGroup({
  group,
  fields,
  flatten,
  expanded,
  onToggle,
  renderField,
  dirty,
  fieldErrors,
}: {
  group: string;
  fields: SettingsField[];
  /** Search results list every match; the advanced fold only organizes browsing. */
  flatten: boolean;
  expanded: boolean;
  onToggle: () => void;
  renderField: (field: SettingsField) => React.ReactNode;
  dirty: Record<string, DirtyValue>;
  fieldErrors: Record<string, string[]>;
}) {
  const { t } = useLocaleText();
  const advancedId = React.useId();
  const primary = flatten ? fields : fields.filter((field) => field.tier !== "advanced");
  const advanced = flatten ? [] : fields.filter((field) => field.tier === "advanced");
  const advancedDirty = advanced.filter((field) => Object.prototype.hasOwnProperty.call(dirty, field.key)).length;
  // A changed or failing field is never hidden behind the fold.
  const open = expanded || advanced.some((field) => fieldErrors[field.key]?.length) || advancedDirty > 0;
  return (
    <section className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <h3 className="text-lg font-semibold">{settingsGroupLabel(t, group)}</h3>
        <span className="text-xs tabular-nums text-muted-foreground">{t("settings.fieldCount", { count: fields.length })}</span>
      </div>
      <div className="grid gap-1 rounded-md bg-muted/30 p-1">
        {primary.map(renderField)}
        {advanced.length ? (
          <>
            <button
              type="button"
              aria-expanded={open}
              aria-controls={advancedId}
              onClick={onToggle}
              className="flex min-h-11 w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-sm px-4 py-2 text-left text-sm transition-colors hover:bg-background/75"
            >
              <ChevronRight className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${open ? "rotate-90" : ""}`} />
              <span className="font-medium">{t("settings.tier.advanced", { count: advanced.length })}</span>
              {advancedDirty ? <span className="text-xs font-medium text-amber-700">{t("settings.changedFieldCount", { count: advancedDirty })}</span> : null}
              <span className="text-xs text-muted-foreground">{t("settings.tier.advancedHint")}</span>
            </button>
            <div id={advancedId} hidden={!open} className="grid gap-1">
              {advanced.map(renderField)}
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
}

function SettingsOverview({
  snapshot,
  dirtyCount,
  onSelect,
  onRevealField,
  onRemoveUnrecognized,
  removing,
}: {
  snapshot: SettingsSnapshot | null;
  dirtyCount: number;
  onSelect: (category: SettingsCategoryId) => void;
  onRevealField: (field: SettingsField) => void;
  onRemoveUnrecognized: (keys: string[]) => Promise<void>;
  removing: boolean;
}) {
  const { t } = useLocaleText();
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  if (!snapshot) return null;
  const valuesByKey = Object.fromEntries(snapshot.values.map((entry) => [entry.key, entry]));
  const visibleFields = snapshot.schema.fields.filter(isVisible);
  // The admin UI writes every key to the env file, so "saved" says little;
  // what an operator wants to know is how much differs from the defaults.
  const customized = visibleFields.filter((field) => {
    const value = valuesByKey[field.key]?.value?.trim();
    return !!value && value !== (field.default ?? "");
  }).length;
  const pendingItems = snapshot.pendingRestartKeys.flatMap((key) => {
    const field = snapshot.schema.fields.find((candidate) => candidate.key === key);
    if (!field) return [];
    return [{ field, entry: valuesByKey[key] as SettingValueEntry | undefined }];
  }).sort((left, right) => {
    const category = left.field.category.localeCompare(right.field.category);
    if (category) return category;
    const group = left.field.group.localeCompare(right.field.group);
    if (group) return group;
    return settingsFieldLabel(t, left.field).localeCompare(settingsFieldLabel(t, right.field), undefined, { sensitivity: "base" });
  });
  const unrecognized = snapshot.unrecognizedKeys;
  return (
    <div className="grid gap-7">
      <section className="grid rounded-md bg-muted/35 sm:grid-cols-3">
        <OverviewStat label={t("settings.configuredFields")} value={visibleFields.length} />
        <OverviewStat label={t("settings.customizedFields")} value={customized} />
        <OverviewStat label={t("settings.pendingRestartLabel")} value={snapshot.pendingRestartKeys.length} tone={snapshot.pendingRestartKeys.length ? "warning" : "default"} />
      </section>

      {dirtyCount ? <Alert status="warning">{t("settings.unsavedChanges", { count: dirtyCount })}</Alert> : null}

      {unrecognized.length ? (
        <section className="grid gap-3 rounded-md border border-amber-300/60 bg-amber-50/60 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 basis-80">
              <h2 className="flex items-center gap-2 font-semibold">
                <AlertTriangle className="h-4 w-4 text-amber-700" />
                {t("settings.unrecognized.title")}
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">{t("settings.unrecognized.description", { path: snapshot.envPath })}</p>
            </div>
            <Button size="sm" variant="outline" className="min-h-11 sm:min-h-9" isDisabled={removing} onClick={() => setConfirmOpen(true)}>
              {removing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              {t("settings.unrecognized.remove", { count: unrecognized.length })}
            </Button>
          </div>
          <ul className="flex flex-wrap gap-1.5">
            {unrecognized.map((key) => <li key={key}><code className="break-all rounded-sm bg-background px-1.5 py-0.5 text-xs">{key}</code></li>)}
          </ul>
          <ConfirmAlertDialog
            open={confirmOpen}
            tone="danger"
            title={t("settings.unrecognized.confirmTitle")}
            description={t("settings.unrecognized.confirmBody", { keys: unrecognized.join(", ") })}
            confirmLabel={t("settings.unrecognized.remove", { count: unrecognized.length })}
            cancelLabel={t("common.cancel")}
            busy={removing}
            onConfirm={() => void onRemoveUnrecognized(unrecognized).finally(() => setConfirmOpen(false))}
            onOpenChange={(open) => { if (!removing) setConfirmOpen(open); }}
          />
        </section>
      ) : null}

      {pendingItems.length ? (
        <section>
          <div className="flex min-w-0 items-center gap-1">
            <h2 className="font-display text-2xl">{t("settings.pendingRestartTitle")}</h2>
            <InfoHint>{t("settings.pendingRestartListDescription")}</InfoHint>
          </div>
          <div className="mt-4 grid gap-1 rounded-md bg-muted/30 p-1">
            {pendingItems.map(({ field, entry }) => {
              const category = snapshot.schema.categories.find((item) => item.id === field.category);
              return (
                <button
                  key={field.key}
                  type="button"
                  onClick={() => onRevealField(field)}
                  className="grid w-full gap-2 rounded-sm px-3 py-4 text-left transition-colors hover:bg-background/80"
                >
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{settingsFieldLabel(t, field)}</span>
                    <Chip color="warning" size="sm" variant="soft">{t("settings.pendingRestartShort")}</Chip>
                  </span>
                  <span className="text-sm text-muted-foreground">
                    {settingsCategoryLabel(t, category)}
                    <span className="px-1.5">·</span>
                    {settingsGroupLabel(t, field.group)}
                  </span>
                  <span className="break-all font-mono text-xs text-muted-foreground">{field.key}</span>
                  <span className="text-xs text-muted-foreground">
                    {t("settings.pendingRestartValues", {
                      saved: formatOverviewSettingValue(entry?.value, t),
                      runtime: formatOverviewSettingValue(entry?.effectiveValue, t),
                    })}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      ) : null}

      <section>
        <h2 className="font-display text-2xl">{t("settings.configurationDomains")}</h2>
        <div className="mt-4 grid gap-1 rounded-md bg-muted/30 p-1">
          {snapshot.schema.categories.map((category) => {
            const Icon = CATEGORY_ICONS[category.id];
            const sections = snapshot.schema.sections.filter((section) => section.category === category.id);
            return (
              <button
                key={category.id}
                type="button"
                onClick={() => onSelect(category.id)}
                className="grid w-full gap-3 rounded-sm px-3 py-4 text-left transition-colors hover:bg-background/80 sm:grid-cols-[32px_minmax(0,1fr)_auto] sm:items-center"
              >
                <Icon className="h-5 w-5 text-muted-foreground" />
                <span className="min-w-0">
                  <span className="block font-medium">{settingsCategoryLabel(t, category)}</span>
                  <span className="mt-1 block text-sm text-muted-foreground">{settingsCategoryDescription(t, category)}</span>
                  {sections.length > 1 ? (
                    <span className="mt-1.5 block text-xs text-muted-foreground">
                      {sections.map((section) => settingsSectionLabel(t, section)).join(" · ")}
                    </span>
                  ) : null}
                </span>
                <span className="text-xs tabular-nums text-muted-foreground">{category.fieldCount ? t("settings.fieldCount", { count: category.fieldCount }) : t("settings.wallet.sectionCount", { count: sections.length })}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="grid gap-2 text-xs text-muted-foreground">
        <div><code>{snapshot.envPath}</code></div>
        <div>{t("settings.snapshotGenerated", { time: new Date(snapshot.generatedAt).toLocaleString() })}</div>
      </section>
    </div>
  );
}

function formatOverviewSettingValue(value: string | null | undefined, t: Translate) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : t("common.unset");
}

function OverviewStat({ label, value, tone = "default" }: { label: string; value: number; tone?: "default" | "warning" }) {
  return (
    <div className="px-4 py-5">
      <div className={`text-2xl font-semibold tabular-nums ${tone === "warning" && value ? "text-amber-700" : ""}`}>{value}</div>
      <div className="mt-1 text-xs text-muted-foreground">{label}</div>
    </div>
  );
}

function SettingsNavButton({
  active,
  label,
  count,
  icon: Icon,
  onClick,
}: {
  active: boolean;
  label: string;
  count?: number;
  icon: React.ComponentType<{ className?: string }>;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={`flex min-h-10 w-full items-center gap-2 rounded-sm px-2.5 text-left text-sm transition-colors ${active ? "bg-background font-medium text-foreground" : "text-muted-foreground hover:bg-background/70 hover:text-foreground"}`}
    >
      <Icon className="h-4 w-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count ? <span className="text-xs tabular-nums">{count}</span> : null}
    </button>
  );
}

function SettingsSubnav({
  sections,
  value,
  panelId,
  fields,
  values,
  dirty,
  mapDirty,
  onChange,
}: {
  sections: SettingsSection[];
  value: string;
  panelId: string;
  fields: SettingsField[];
  values: Record<string, SettingValueEntry>;
  dirty: Record<string, DirtyValue>;
  mapDirty: boolean;
  onChange: (id: string) => void;
}) {
  const { t } = useLocaleText();
  const listRef = React.useRef<HTMLDivElement>(null);
  const selectedIndex = Math.max(0, sections.findIndex((section) => section.id === value));

  const selectAt = (index: number) => {
    const section = sections[index];
    if (!section) return;
    onChange(section.id);
    listRef.current
      ?.querySelector<HTMLButtonElement>(`[data-settings-section-index="${index}"]`)
      ?.focus();
  };

  return (
    <div className="max-w-full overflow-x-auto pb-1">
      <div
        ref={listRef}
        role="tablist"
        aria-label={t("settings.groupsAria")}
        aria-orientation="horizontal"
        className="flex min-w-max gap-1 rounded-md bg-muted/40 p-1"
        onKeyDown={(event) => {
          if (event.key === "ArrowRight") {
            event.preventDefault();
            selectAt((selectedIndex + 1) % sections.length);
          } else if (event.key === "ArrowLeft") {
            event.preventDefault();
            selectAt((selectedIndex - 1 + sections.length) % sections.length);
          } else if (event.key === "Home") {
            event.preventDefault();
            selectAt(0);
          } else if (event.key === "End") {
            event.preventDefault();
            selectAt(sections.length - 1);
          }
        }}
      >
        {sections.map((section, index) => {
          const selected = section.id === value;
          const sectionFields = fields.filter((field) => section.groups.includes(field.group));
          const fieldCount = sectionFields.filter((field) => dependenciesSatisfied(field, fields, values, dirty)).length;
          const dirtyCount = sectionFields.filter((field) => Object.prototype.hasOwnProperty.call(dirty, field.key)).length
            + (section.id === MAP_SECTION && mapDirty ? 1 : 0);
          const fieldCountLabel = section.groups.length ? t("settings.fieldCount", { count: fieldCount }) : "";
          const dirtyCountLabel = dirtyCount ? t("settings.changedFieldCount", { count: dirtyCount }) : "";
          const label = settingsSectionLabel(t, section);
          return (
            <button
              key={section.id}
              type="button"
              role="tab"
              id={`${panelId}-tab-${index}`}
              data-settings-section-index={index}
              aria-controls={panelId}
              aria-selected={selected}
              aria-label={[label, fieldCountLabel, dirtyCountLabel].filter(Boolean).join(", ")}
              tabIndex={selected ? 0 : -1}
              onClick={() => onChange(section.id)}
              className={`relative grid min-h-[58px] min-w-[9rem] content-center rounded-sm px-3 py-2 text-left transition-colors after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full after:transition-colors ${selected
                ? "bg-background text-foreground after:bg-primary"
                : "text-muted-foreground after:bg-transparent hover:bg-background/60 hover:text-foreground"}`}
            >
              <span className="whitespace-nowrap text-sm font-medium">{label}</span>
              {fieldCountLabel || dirtyCountLabel ? (
                <span className="mt-1 flex items-center gap-2 whitespace-nowrap text-[11px] tabular-nums">
                  {fieldCountLabel ? <span>{fieldCountLabel}</span> : null}
                  {dirtyCountLabel ? <span className="font-medium text-amber-700">{dirtyCountLabel}</span> : null}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function SettingsFieldRow({
  field,
  entry,
  value,
  dirty,
  errors,
  clientServerReleaseCheck,
  t,
  onChange,
}: {
  field: SettingsField;
  entry?: SettingValueEntry;
  value: DirtyValue;
  dirty: boolean;
  errors: string[];
  clientServerReleaseCheck?: ClientServerReleaseCheck;
  t: Translate;
  onChange: (value: DirtyValue) => void;
}) {
  const inputValue = String(value ?? "");
  const readOnly = field.tier === "bootstrap";
  const description = settingsFieldDescription(t, field);
  const rowState = errors.length
    ? "bg-danger/5 hover:bg-danger/10"
    : dirty
      ? "bg-primary/5 hover:bg-primary/10"
      : entry?.pendingRestart
        ? "bg-warning/10 hover:bg-warning/15"
        : "hover:bg-background/75";
  return (
    <div id={`settings-field-${field.key}`} className={`grid gap-4 rounded-sm px-4 py-5 transition-colors md:grid-cols-[minmax(230px,0.9fr)_minmax(0,1.1fr)] ${rowState}`}>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex min-w-0 items-center gap-1">
            <label className="font-medium" htmlFor={readOnly ? undefined : field.key}>{settingsFieldLabel(t, field)}</label>
            {description ? <InfoHint label={t("settings.aboutField", { field: settingsFieldLabel(t, field) })}>{description}</InfoHint> : null}
          </span>
          {readOnly ? <Chip size="sm" variant="soft">{t("settings.tier.readOnly")}</Chip> : null}
          {field.required && !readOnly ? <Chip size="sm" variant="soft">{t("common.required")}</Chip> : null}
          {field.restartRequired && !readOnly ? <Chip color="warning" size="sm" variant="soft">{t("common.restartRequired")}</Chip> : null}
          {field.risk === "critical" && !readOnly ? <Chip color="danger" size="sm" variant="soft">{t("settings.highRisk")}</Chip> : null}
          {dirty ? <Chip color="accent" size="sm" variant="soft">{t("common.changed")}</Chip> : null}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <code className="break-all">{field.key}</code>
          <span>·</span>
          <span>{t("settings.persistedSource", { source: settingsValueSource(t, entry?.source) })}</span>
          <span>·</span>
          <span>{t("settings.runtimeSource", { source: settingsValueSource(t, entry?.effectiveSource) })}</span>
          {entry?.pendingRestart ? <span className="text-amber-700">· {t("settings.pendingRestartShort")}</span> : null}
        </div>
        {entry?.pendingRestart ? (
          <p className="mt-2 text-xs text-muted-foreground">
            {t("settings.effectiveValue", { value: entry.effectiveValue || t("common.unset") })}
          </p>
        ) : null}
      </div>

      <div className="grid content-start gap-2">
        {readOnly ? (
          <code className="min-h-10 break-all rounded-sm border bg-background/60 px-3 py-2.5 text-sm">
            {entry?.effectiveValue || entry?.value || field.default || t("common.unset")}
          </code>
        ) : field.fieldType === "bool" ? (
          <Switch
            aria-label={settingsFieldLabel(t, field)}
            isSelected={Boolean(value)}
            onChange={(selected: boolean) => onChange(selected)}
            className="flex min-h-10 w-full items-center justify-between rounded-none border px-3"
          >
            <Switch.Content>
              <span className="text-sm text-muted-foreground">
                {Boolean(value) ? t("common.enabled") : t("common.disabled")}
              </span>
            </Switch.Content>
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
          </Switch>
        ) : field.fieldType === "select" ? (
          <CompactSelect
            value={String(value || field.default || "")}
            options={(field.options || []).map((option) => ({
              value: option,
              label: option === "turso" ? "Turso Cloud" : option === "local" ? "Local libSQL" : option,
            }))}
            onChange={onChange}
            ariaLabel={settingsFieldLabel(t, field)}
            triggerClassName="min-h-10 text-sm"
          />
        ) : field.fieldType === "email_list" || field.fieldType === "ip_list" || field.fieldType === "url_list" ? (
          <TextArea
            id={field.key}
            value={inputValue}
            onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) => onChange(event.target.value)}
            placeholder={settingsFieldPlaceholder(t, field)}
          />
        ) : (
          <Input
            id={field.key}
            type={field.fieldType === "int" || field.fieldType === "decimal" ? "number" : field.fieldType === "url" ? "url" : field.fieldType === "email" ? "email" : "text"}
            min={field.constraints.min}
            max={field.constraints.max}
            step={field.constraints.step}
            value={inputValue}
            onChange={(event) => onChange(event.target.value)}
            placeholder={settingsFieldPlaceholder(t, field)}
          />
        )}

        {field.unit && !readOnly ? <span className="text-right text-xs text-muted-foreground">{field.unit}</span> : null}
        {clientServerReleaseCheck && clientServerReleaseCheck.phase !== "idle" ? (
          <ClientServerReleaseFeedback check={clientServerReleaseCheck} />
        ) : null}
        {errors.map((error) => <p key={error} className="text-xs text-red-600">{error}</p>)}
      </div>
    </div>
  );
}

function ClientServerReleaseFeedback({ check }: { check: ClientServerReleaseCheck }) {
  const { t } = useLocaleText();
  const result = check.result;
  const content = (() => {
    switch (check.phase) {
      case "invalid_format":
        return t("settings.clientServerRelease.invalidFormat");
      case "checking":
        return t("settings.clientServerRelease.checking");
      case "valid":
        return t("settings.clientServerRelease.valid", { release: check.release });
      case "not_found":
        return t("settings.clientServerRelease.notFound", { release: check.release });
      case "incomplete_assets":
        return t("settings.clientServerRelease.incomplete", {
          release: check.release,
          assets: result?.missingAssets?.join(", ") || "—",
        });
      case "commit_mismatch":
        return t("settings.clientServerRelease.commitMismatch", { release: check.release });
      case "unavailable":
        return t("settings.clientServerRelease.unavailable");
      case "idle":
        return "";
    }
  })();
  const success = check.phase === "valid";
  const checking = check.phase === "checking";
  const color = success
    ? "text-emerald-700"
    : checking
      ? "text-muted-foreground"
      : check.phase === "unavailable"
        ? "text-amber-700"
        : "text-red-600";
  return (
    <p className={`flex items-start gap-1.5 text-xs ${color}`} aria-live="polite">
      {checking ? (
        <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin" />
      ) : success ? (
        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      ) : (
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      )}
      <span>{content}</span>
    </p>
  );
}

function groupFields(fields: SettingsField[], preferredOrder?: readonly string[]) {
  const groups = new Map<string, SettingsField[]>();
  for (const field of fields) groups.set(field.group, [...(groups.get(field.group) || []), field]);
  const entries = [...groups.entries()];
  if (!preferredOrder) return entries;
  const order = new Map(preferredOrder.map((group, index) => [group, index]));
  return entries.sort(([left], [right]) => (
    (order.get(left) ?? Number.MAX_SAFE_INTEGER) - (order.get(right) ?? Number.MAX_SAFE_INTEGER)
  ));
}

function categoryDirtyCount(category: SettingsCategoryId, fields: SettingsField[], dirty: Record<string, DirtyValue>) {
  return fields.filter((field) => field.category === category && Object.prototype.hasOwnProperty.call(dirty, field.key)).length;
}

function dependenciesSatisfied(
  field: SettingsField,
  fields: SettingsField[],
  values: Record<string, SettingValueEntry>,
  dirty: Record<string, DirtyValue>,
) {
  return (field.dependencies || []).every((dependency) => {
    const parent = fields.find((candidate) => candidate.key === dependency.key);
    if (!parent) return true;
    return String(dirtyValue(parent, values[parent.key], dirty)) === dependency.equals;
  });
}

function baseValue(field: SettingsField, entry?: SettingValueEntry): DirtyValue {
  const configured = entry?.value;
  if (field.fieldType === "bool") {
    const raw = configured || field.default || "";
    return raw === "true" || raw === "1" || raw === "yes" || raw === "on";
  }
  return configured ?? field.default ?? "";
}

function dirtyValue(field: SettingsField, entry: SettingValueEntry | undefined, dirty: Record<string, DirtyValue>): DirtyValue {
  if (Object.prototype.hasOwnProperty.call(dirty, field.key)) return dirty[field.key];
  return baseValue(field, entry);
}

function sameDirtyValue(field: SettingsField, left: DirtyValue, right: DirtyValue) {
  if (field.fieldType === "bool") return Boolean(left) === Boolean(right);
  return String(left ?? "").trim() === String(right ?? "").trim();
}

function buildUpdates(fields: SettingsField[], dirty: Record<string, DirtyValue>) {
  const updates: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(dirty)) {
    const field = fields.find((candidate) => candidate.key === key);
    if (!field) continue;
    if (field.fieldType === "bool") {
      updates[key] = Boolean(value) ? "true" : "false";
    } else {
      const trimmed = String(value ?? "").trim();
      updates[key] = trimmed === "" ? null : trimmed;
    }
  }
  return updates;
}

function reconcileDirty(snapshot: SettingsSnapshot, current: Record<string, DirtyValue>) {
  const entries = Object.fromEntries(snapshot.values.map((entry) => [entry.key, entry]));
  const next: Record<string, DirtyValue> = {};
  for (const [key, value] of Object.entries(current)) {
    const field = snapshot.schema.fields.find((candidate) => candidate.key === key);
    const entry = entries[key];
    if (!field) continue;
    if (!sameDirtyValue(field, value, baseValue(field, entry))) next[key] = value;
  }
  return next;
}

function bannerStatus(kind: Banner["kind"]): "default" | "success" | "danger" | "warning" {
  return kind === "destructive" ? "danger" : kind;
}

function errorMessage(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}
