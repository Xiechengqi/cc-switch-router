/** Chain-explorer helpers for wallet transfer references. */

const TRON_TX = /^[a-fA-F0-9]{64}$/;

/** TRON transaction URL, or null when `hash` is not a TRON transaction id. */
export function tronTransactionUrl(hash: string | null | undefined) {
  const value = hash?.trim() ?? "";
  return TRON_TX.test(value) ? `https://tronscan.org/#/transaction/${value.toLowerCase()}` : null;
}

/** "datetime-local" input value → RFC 3339 (UTC) string, or null if invalid. */
export function localDateTimeToIso(value: string) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

const EXPLORERS: Record<string, string> = {
  tron: "https://tronscan.org/#/transaction/",
  ethereum: "https://etherscan.io/tx/",
  bsc: "https://bscscan.com/tx/",
  polygon: "https://polygonscan.com/tx/",
  base: "https://basescan.org/tx/",
  arbitrum: "https://arbiscan.io/tx/",
  solana: "https://solscan.io/tx/",
  "x-layer": "https://www.oklink.com/x-layer/tx/",
  plasma: "https://plasmascan.to/tx/",
  aptos: "https://explorer.aptoslabs.com/txn/",
};

/** Explorer URL for a top-up rail's transaction, or null for an unknown chain. */
export function chainTransactionUrl(chain: string, hash: string) {
  const base = EXPLORERS[chain];
  return base && /^[A-Za-z0-9]{8,128}$/.test(hash) ? base + hash : null;
}
