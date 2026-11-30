export const FINANCE_VIEWS = ["overview", "cases", "accounts", "disputes", "vouchers", "c2c-orders", "c2c-sellers", "client-terminations"] as const;
export type FinanceView = typeof FINANCE_VIEWS[number];

export function financeDeskHref(view: FinanceView, orderId?: string) {
  const query = new URLSearchParams({ section: "finance", view });
  if (view === "c2c-orders" && orderId) query.set("c2cOrder", orderId);
  if (view === "vouchers" && orderId) query.set("voucherOrder", orderId);
  return `/operations/?${query}`;
}

export function financeDeskLocation(params: URLSearchParams) {
  const voucher = params.get("voucherOrder");
  if (voucher && /^[a-f0-9]{48}$/.test(voucher)) return { view: "vouchers" as const, orderId: voucher };
  const id = params.get("c2cOrder");
  const orderId = id && /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : null;
  const requested = params.get("view");
  const view = FINANCE_VIEWS.find(item => item === requested) ?? "overview";
  return { view: orderId ? "c2c-orders" as const : view, orderId };
}
