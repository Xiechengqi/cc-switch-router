// Logos for the six recognised Agent CLIs. Pure data, no React: runs under
// `tsx --test`. Four marks reuse the audited provider catalog; Antigravity and
// pi are not providers, so their marks are frozen here. Every mark draws in
// `currentColor`, so it sits quietly in dense rows; an Agent whose brand is
// a colour (Claude's orange) also carries that colour from the catalog.
import catalog from "./generated/provider-presentation.json";
import { AGENT_DISPLAY_NAMES, isAgentKey } from "./agent-detection";
import type { AgentKey } from "./types";

export type AgentLogo = {
  key: AgentKey;
  label: string;
  /** Frozen local SVG markup; never built from Server data. */
  svg: string;
  /** Brand colour from the audited catalog, or undefined to inherit the text colour. */
  color?: string;
};

// Google Antigravity mark (monochrome), from @lobehub/icons-static-svg 1.107.0.
const ANTIGRAVITY_SVG =
  '<svg fill="currentColor" fill-rule="evenodd" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z"></path></svg>';

// pi has no published vector mark; a plain π glyph stands in for it.
const PI_SVG =
  '<svg fill="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M3 5.5A1.5 1.5 0 0 1 4.5 4h15a1.5 1.5 0 0 1 0 3H17v9.25c0 .69.56 1.25 1.25 1.25h.25a1.5 1.5 0 0 1 0 3h-.25A4.25 4.25 0 0 1 14 16.25V7h-4v6.5c0 3.2-1.3 5.6-3.4 7.04a1.5 1.5 0 1 1-1.7-2.47C6.24 17.15 7 15.6 7 13.5V7H4.5A1.5 1.5 0 0 1 3 5.5Z"></path></svg>';

const CATALOG_ICON_BY_AGENT: Partial<Record<AgentKey, string>> = {
  "claude-code": "claude",
  codex: "openai",
  grok: "grok",
  opencode: "opencode",
};

// Agents drawn in their catalog brand colour instead of the row's text colour.
const BRAND_COLORED_AGENTS: ReadonlySet<AgentKey> = new Set<AgentKey>(["claude-code"]);

const FROZEN_SVG_BY_AGENT: Partial<Record<AgentKey, string>> = {
  agy: ANTIGRAVITY_SVG,
  pi: PI_SVG,
};

/** Forces the catalog mark onto `currentColor` so every Agent logo reads alike. */
function monochrome(svg: string) {
  return svg
    .replace(/\s(?:height|width|style)="[^"]*"/g, "")
    .replace(/<title>[\s\S]*?<\/title>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\sfill="(?!none|currentColor)[^"]*"/g, ' fill="currentColor"')
    .replace(/<svg(?![^>]*\sfill=)/, '<svg fill="currentColor"');
}

/** The logo for an Agent key, or null when the key is unknown or missing. */
export function agentLogo(key: unknown): AgentLogo | null {
  if (!isAgentKey(key)) return null;
  const catalogKey = CATALOG_ICON_BY_AGENT[key];
  const icons = catalog.icons as Record<string, { mode: string; content: string; defaultColor?: string }>;
  const asset = catalogKey && Object.hasOwn(icons, catalogKey) ? icons[catalogKey] : undefined;
  const svg = FROZEN_SVG_BY_AGENT[key] ?? (asset?.mode === "inline" ? monochrome(asset.content) : undefined);
  if (!svg) return null;
  const brand = BRAND_COLORED_AGENTS.has(key) ? asset?.defaultColor : undefined;
  const color = brand && /^#[0-9a-f]{6}$/i.test(brand) ? brand : undefined;
  return { key, label: AGENT_DISPLAY_NAMES[key], svg, ...(color ? { color } : {}) };
}
