"use client";

import * as React from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@heroui/react";
import { useLocaleText } from "@/components/i18n/locale-provider";
import { MarketFinanceCaseDesk } from "@/components/settings/market-finance-case-desk";
import { MarketFinanceDisputesPanel } from "@/components/settings/market-finance-disputes-panel";
import { MarketFinanceEarningHolds } from "@/components/settings/market-finance-earning-holds";
import { MarketFinanceOverviewSection } from "@/components/settings/market-finance-overview";
import { MarketFinanceTopupRecoveryPanel } from "@/components/settings/market-finance-topup-recovery-panel";
import { MarketFinanceUserLookup } from "@/components/settings/market-finance-user-lookup";

import { useAuth } from "@/components/auth/auth-provider";
import { CompactSelect } from "@/components/common/compact-select";
import { ClientTerminationsPanel } from "@/components/market/client-terminations-panel";
import { VoucherOperations } from "./voucher-finance";
import { C2COrdersDesk, C2CSellersDesk } from "./c2c-operations";
import { FINANCE_VIEWS, financeDeskHref, financeDeskLocation, type FinanceView } from "@/lib/finance-navigation";

export function MarketFinanceDesk() {
  const { t } = useLocaleText();
  const { session } = useAuth();
  const canManage = session?.canManageFinance === true;
  const actor = session?.user?.id;
  const [location, setLocation] = React.useState<ReturnType<typeof financeDeskLocation> | null>(null);
  const [refreshKey, setRefreshKey] = React.useState(0);
  const refresh = React.useCallback(async () => setRefreshKey(value => value + 1), []);
  React.useEffect(() => {
    const read = () => setLocation(financeDeskLocation(new URLSearchParams(window.location.search)));
    read(); window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, []);
  function navigate(view: FinanceView, orderId: string | null = null) {
    window.history.replaceState(window.history.state, "", financeDeskHref(view, orderId ?? undefined));
    setLocation({ view, orderId });
  }
  const view = location?.view === "client-terminations" && !canManage ? "overview" : location?.view;
  return (
    <section className="grid min-w-0 gap-6" aria-labelledby="market-finance-desk-title">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="market-finance-desk-title" className="text-lg font-semibold">{t("operations.finance.title")}</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{t("operations.finance.description")}</p>
        </div>
        {view && view !== "disputes" && view !== "client-terminations" && <Button variant="ghost" size="sm" onPress={() => void refresh()}>
          <RefreshCw className="size-4" /> {t("settings.marketFinance.refresh")}
        </Button>}
      </div>
      <CompactSelect ariaLabel={t("operations.finance")} value={view ?? "overview"} onChange={value => navigate(value as FinanceView)}
        options={FINANCE_VIEWS.filter(item => canManage || item !== "client-terminations").map(value => ({ value, label: t(`settings.wallet.desk.${value}`) }))} />
      {view === "overview" && <MarketFinanceOverviewSection refreshKey={refreshKey} />}
      {view === "cases" && <><MarketFinanceCaseDesk refreshKey={refreshKey} onChanged={refresh} /><MarketFinanceTopupRecoveryPanel refreshKey={refreshKey} onRecovered={refresh} /></>}
      {view === "accounts" && <><MarketFinanceUserLookup refreshKey={refreshKey} /><MarketFinanceEarningHolds refreshKey={refreshKey} onChanged={refresh} /></>}
      {view === "disputes" && <MarketFinanceDisputesPanel />}
      {view === "vouchers" && actor && <VoucherOperations key={actor} actor={actor} owner={canManage} initialId={location?.orderId ?? ""} onSelect={id=>navigate("vouchers",id)} refreshKey={refreshKey} />}
      {view === "c2c-orders" && actor && <C2COrdersDesk key={actor} actor={actor} orderId={location?.orderId ?? null} onSelect={id => navigate("c2c-orders", id)} refreshKey={refreshKey} />}
      {view === "c2c-sellers" && <C2CSellersDesk key={actor} canManage={canManage} refreshKey={refreshKey} />}
      {view === "client-terminations" && canManage && <ClientTerminationsPanel role="owner" />}
    </section>
  );
}
