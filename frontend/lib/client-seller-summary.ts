import { onlineRequest, type OnlineSellerItem } from "./online-client-market";

/** Whether the signed-in user sells on the Client market. The server decides
 * `canSell`: owning an active Client, or still having listings, rentals or
 * past rentals to look back on. */
export type ClientSellerSummary = {
  ownedClients: number;
  listed: number;
  rented: number;
  history: number;
  canSell: boolean;
};

const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

export function parseClientSellerSummary(value: unknown): ClientSellerSummary {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== "object" || !["ownedClients", "listed", "rented", "history"].every((key) => count(v[key])) || typeof v.canSell !== "boolean") {
    throw new Error("Invalid Client seller summary");
  }
  return v as unknown as ClientSellerSummary;
}

export async function getClientSellerSummary(signal?: AbortSignal) {
  return parseClientSellerSummary(await onlineRequest<unknown>("seller-summary", "GET", undefined, signal));
}

export type ClientSellerHistoryPage = {
  items: OnlineSellerItem[];
  total: number;
  page: number;
  pageSize: number;
};

export function matchesClientSellerItem(item: OnlineSellerItem, query: string) {
  const search = query.trim().toLowerCase();
  return !search || [item.label, item.title, item.tenantEmail].some((part) => part?.toLowerCase().includes(search));
}

export async function getCurrentClientSellerItems({ installationId, signal }: { installationId?: string; signal?: AbortSignal }) {
  const query = new URLSearchParams({ view: "current" });
  if (installationId) query.set("installationId", installationId);
  const { items } = await onlineRequest<{ items: OnlineSellerItem[] }>(`seller-inventory?${query}`, "GET", undefined, signal);
  return items.filter((item) => item.state !== "released" && (!installationId || item.listingId === installationId));
}

export async function getClientSellerHistory(page: number, search: string, signal?: AbortSignal): Promise<ClientSellerHistoryPage> {
  const query = new URLSearchParams({ view: "history", page: String(page) });
  if (search.trim()) query.set("search", search.trim());
  const result = await onlineRequest<{ items: OnlineSellerItem[] } & Partial<ClientSellerHistoryPage>>(
    `seller-inventory?${query}`, "GET", undefined, signal,
  );
  if (count(result.total) && count(result.page) && result.page >= 1 && count(result.pageSize) && result.pageSize > 0) {
    return { items: result.items, total: result.total, page: result.page, pageSize: result.pageSize };
  }
  const history = result.items.filter((item) => item.state === "released" && matchesClientSellerItem(item, search));
  const pageSize = 5;
  const resolvedPage = Math.min(page, Math.max(1, Math.ceil(history.length / pageSize)));
  return { items: history.slice((resolvedPage - 1) * pageSize, resolvedPage * pageSize), total: history.length, page: resolvedPage, pageSize };
}
