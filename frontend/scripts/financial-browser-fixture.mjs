import { generateKeyPairSync } from "node:crypto";

export const financeSettingsSchema = {
  categories: [
    { id: "marketplace", label: "Market & Billing", description: "Rental rules", fieldCount: 0 },
    { id: "wallet", label: "Wallet & payments", description: "Wallet settings", fieldCount: 0 },
  ],
  sections: [
    ["marketplace", "share_market", "market_orders"],
    ["marketplace", "model_prices", "model_prices"],
    ["marketplace", "rental_terms", "rental_terms"],
    ["marketplace", "provider_commission", "provider_commission"],
    ["wallet", "wallet_general", "wallet_general"],
    ["wallet", "payment_channels", "payment_channels"],
    ["wallet", "wallet_risk", "wallet_risk"],
    ["wallet", "wallet_vouchers", "wallet_vouchers"],
  ].map(([category, id, panel]) => ({ id, category, label: id, groups: [], panels: [panel] })),
  groups: [],
  fields: [],
};

// Mock API browser tests still exercise the real WebCrypto signing path.
// Replace placeholder device keys before the first application navigation.
export async function installFinancialBrowserIdentity(page) {
  const pair = generateKeyPairSync("ed25519");
  const privateKey = pair.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
  const publicKey = pair.publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64");
  await page.addInitScript(({ privateKey, publicKey }) => {
    const raw = localStorage.getItem("tokenswitch_router_auth_v2");
    if (raw) localStorage.setItem("tokenswitch_router_auth_v2", JSON.stringify({ ...JSON.parse(raw), privateKey, publicKey }));
  }, { privateKey, publicKey });
  return pair.publicKey;
}
