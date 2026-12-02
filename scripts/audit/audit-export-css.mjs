#!/usr/bin/env node

// Run after `npm run build`: every class the hand-written stylesheets define
// must reach the exported CSS. A restored Turbopack build cache once shipped
// the previous commit's globals.css (new JS, old class names), which broke the
// transfer panes on production without failing anything. This fails instead.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const frontendRoot = path.join(root, "frontend");
const outDir = path.join(frontendRoot, process.argv[2] || "out");
const sources = ["app/globals.css", "tokens.css"];

function definedClasses(css) {
  const classes = new Set();
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  // Selector text is whatever precedes a `{`; at-rule preludes have no classes.
  for (const match of text.matchAll(/([^{};]+)\{/g)) {
    const selector = match[1].trim();
    if (selector.startsWith("@")) continue;
    for (const name of selector.matchAll(/\.(-?[A-Za-z_][\w-]*)/g)) classes.add(name[1]);
  }
  return classes;
}

function cssFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...cssFiles(full));
    else if (entry.name.endsWith(".css")) files.push(full);
  }
  return files;
}

const exported = cssFiles(path.join(outDir, "_next/static"));
if (!exported.length) {
  console.error(`audit-export-css: no CSS under ${path.relative(root, outDir)}/_next/static; run the build first`);
  process.exit(1);
}
const shipped = exported.map((file) => fs.readFileSync(file, "utf8")).join("\n");
const missing = [];
for (const source of sources) {
  const file = path.join(frontendRoot, source);
  if (!fs.existsSync(file)) continue;
  for (const name of definedClasses(fs.readFileSync(file, "utf8"))) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (!new RegExp(`\\.${escaped}(?![\\w-])`).test(shipped)) missing.push(`${source}: .${name}`);
  }
}
if (missing.length) {
  console.error("audit-export-css: classes defined in source are missing from the exported CSS (stale build cache?):");
  for (const line of missing) console.error(`  ${line}`);
  process.exit(1);
}
console.log(`audit-export-css: ok (${exported.length} CSS files)`);
