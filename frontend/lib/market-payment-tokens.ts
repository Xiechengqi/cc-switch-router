/** Human-readable labels for payment token ids like "tron-usdt" or "binance-usdc". */

const CHAIN_NAMES: Record<string, string> = {
  tron: "TRON",
  ethereum: "Ethereum",
  bsc: "BNB Chain",
  polygon: "Polygon",
  base: "Base",
  arbitrum: "Arbitrum",
  plasma: "Plasma",
  "x-layer": "X Layer",
  solana: "Solana",
  aptos: "Aptos",
  binance: "Binance Pay",
};

const SYMBOLS: Record<string, string> = {
  trx: "TRX", usdt: "USDT", usdc: "USDC", eth: "ETH", bnb: "BNB", usdt0: "USDT0",
};

export function splitPaymentTokenId(tokenId: string) {
  const index = tokenId.lastIndexOf("-");
  if (index <= 0) return { chain: tokenId, symbol: "" };
  return { chain: tokenId.slice(0, index), symbol: tokenId.slice(index + 1) };
}

/** "tron-usdt" → { symbol: "USDT", chainName: "TRON", label: "USDT · TRON" }. */
export function paymentTokenLabel(tokenId: string) {
  const { chain, symbol } = splitPaymentTokenId(tokenId);
  const chainName = CHAIN_NAMES[chain] ?? chain;
  const shownSymbol = SYMBOLS[symbol] ?? symbol.toUpperCase();
  return { symbol: shownSymbol, chainName, label: shownSymbol ? `${shownSymbol} · ${chainName}` : chainName };
}

/**
 * The method a top-up form starts on when the buyer has no remembered choice:
 * a stablecoin (USDT, then USDC) whose value does not move while paying, on a
 * chain other than Ethereum mainnet, whose network fee is often larger than a
 * small top-up. Ties keep the channel's own order.
 */
export function defaultPaymentTokenId(tokenIds: readonly string[]) {
  const rank = (tokenId: string) => {
    const { chain, symbol } = splitPaymentTokenId(tokenId);
    const stable = ["usdt", "usdc"].indexOf(symbol);
    return (stable < 0 ? 2 : stable) * 2 + (chain === "ethereum" ? 1 : 0);
  };
  return tokenIds.reduce<string>((best, tokenId) => (!best || rank(tokenId) < rank(best) ? tokenId : best), "");
}
