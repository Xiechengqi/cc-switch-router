import { BarChart3, Bell, Receipt, ShieldCheck, Store, WalletCards } from "lucide-react";
import {
  DASHBOARD_ACCOUNT_NOTIFICATIONS_PATH,
  DASHBOARD_ACCOUNT_PROVIDER_SETTINGS_PATH,
  DASHBOARD_ACCOUNT_RENTALS_PATH,
  DASHBOARD_ACCOUNT_SECURITY_PATH,
  DASHBOARD_ACCOUNT_USAGE_PATH,
  DASHBOARD_ACCOUNT_WALLET_PATH,
  type AccountNavHref,
} from "@/lib/dashboard-nav";

export type AccountNavItem = {
  href: AccountNavHref;
  groupLabelKey: "account.nav.group.trading" | "account.nav.group.account";
  labelKey:
    | "account.nav.wallet"
    | "account.nav.myRentals"
    | "account.nav.providerSettings"
    | "account.nav.usage"
    | "account.nav.security"
    | "account.nav.notifications";
  icon: typeof Bell;
};

/**
 * The account sections, shared by the account sidebar and the avatar menu.
 * Money and trades first, where most visits go; account housekeeping last.
 * Retired addresses map onto these through `accountNavHrefFromPathname`.
 */
export const ACCOUNT_NAV_ITEMS: readonly AccountNavItem[] = [
  { href: DASHBOARD_ACCOUNT_WALLET_PATH, groupLabelKey: "account.nav.group.trading", labelKey: "account.nav.wallet", icon: WalletCards },
  { href: DASHBOARD_ACCOUNT_RENTALS_PATH, groupLabelKey: "account.nav.group.trading", labelKey: "account.nav.myRentals", icon: Receipt },
  { href: DASHBOARD_ACCOUNT_PROVIDER_SETTINGS_PATH, groupLabelKey: "account.nav.group.trading", labelKey: "account.nav.providerSettings", icon: Store },
  { href: DASHBOARD_ACCOUNT_USAGE_PATH, groupLabelKey: "account.nav.group.account", labelKey: "account.nav.usage", icon: BarChart3 },
  { href: DASHBOARD_ACCOUNT_SECURITY_PATH, groupLabelKey: "account.nav.group.account", labelKey: "account.nav.security", icon: ShieldCheck },
  { href: DASHBOARD_ACCOUNT_NOTIFICATIONS_PATH, groupLabelKey: "account.nav.group.account", labelKey: "account.nav.notifications", icon: Bell },
];

/** Pending access requests, capped for a badge. */
export function pendingBadgeLabel(count: number) {
  return count > 99 ? "99+" : String(count);
}
