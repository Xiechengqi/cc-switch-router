export const FINANCE_VIEWS = ["overview", "cases", "accounts", "disputes", "vouchers", "voucher-sellers", "client-terminations"] as const;
export type FinanceView = typeof FINANCE_VIEWS[number];
/** Views only the Router owner (canManageFinance) may open. */
export const OWNER_FINANCE_VIEWS: readonly FinanceView[] = ["voucher-sellers", "client-terminations"];

export function financeDeskHref(view: FinanceView, orderId?: string) {
  const query = new URLSearchParams({ section: "finance", view });
  if (view === "vouchers" && orderId) query.set("voucherOrder", orderId);
  return `/operations/?${query}`;
}

export function financeDeskLocation(params: URLSearchParams): { view: FinanceView; orderId: string | null } {
  const voucher = params.get("voucherOrder");
  if (voucher && /^[a-f0-9]{48}$/.test(voucher)) return { view: "vouchers", orderId: voucher };
  const requested = params.get("view");
  const view = FINANCE_VIEWS.find(item => item === requested) ?? "overview";
  return { view, orderId: null };
}
