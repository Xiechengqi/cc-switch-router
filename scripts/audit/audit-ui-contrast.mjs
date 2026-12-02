#!/usr/bin/env node

// Guards the three UI contrast fixes that kept coming back while they lived in
// each component: faint dialog close buttons, clipped field focus rings and
// near-invisible field and notice borders. The fixes now live once in
// frontend/app/globals.css; this keeps them there and stops call sites from
// re-styling them one by one. Background: CLAUDE.md, "Contrast traps".

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const frontendRoot = path.join(root, "frontend");
const errors = [];

function walk(relativeRoot) {
  const absoluteRoot = path.join(frontendRoot, relativeRoot);
  if (!fs.existsSync(absoluteRoot)) return [];
  const files = [];
  for (const entry of fs.readdirSync(absoluteRoot, { withFileTypes: true })) {
    const relativePath = path.join(relativeRoot, entry.name);
    if (entry.isDirectory()) files.push(...walk(relativePath));
    else if (entry.name.endsWith(".tsx") && !entry.name.includes(".test.")) files.push(relativePath);
  }
  return files;
}

function lineNumber(source, index) {
  return source.slice(0, index).split("\n").length;
}

const css = fs.readFileSync(path.join(frontendRoot, "app/globals.css"), "utf8");
for (const [marker, why] of [
  [":is(.modal__close-trigger, .drawer__close-trigger, .alert-dialog__close-trigger) {", "the shared dialog close button style"],
  [".alert--danger {", "the tinted Alert statuses"],
  ["--tw-ring-inset: inset;", "the inset focus ring for hand-rolled native fields"],
  ["--field-border: rgb(var(--router-input));", "the slate-300 HeroUI field border"],
]) {
  if (!css.includes(marker)) errors.push(`frontend/app/globals.css is missing ${why} (${marker})`);
}

const border = css.match(/--router-border:\s*([\d\s]+);/)?.[1].trim();
const input = css.match(/--router-input:\s*([\d\s]+);/)?.[1].trim();
if (!border || !input) errors.push("frontend/app/globals.css must define --router-border and --router-input");
else if (border === input) errors.push(`--router-input (${input}) must be darker than --router-border: a slate-200 field edge is invisible on white`);

// A close button recolored per file drifts from every other dialog. Size
// classes (for a 44px drawer target) and isDisabled are fine.
const closeTrigger = /<(Modal|Drawer|AlertDialog)\.CloseTrigger\b[^>]*\bclassName="([^"]*)"/g;
for (const file of [...walk("components"), ...walk("app")]) {
  const source = fs.readFileSync(path.join(frontendRoot, file), "utf8");
  for (const match of source.matchAll(closeTrigger)) {
    const colors = match[2].split(/\s+/).filter((name) => /(^|:)!?(bg|text|border|shadow)-/.test(name));
    if (colors.length) {
      errors.push(`frontend/${file}:${lineNumber(source, match.index)} recolors ${match[1]}.CloseTrigger (${colors.join(" ")}); the style lives in globals.css`);
    }
  }
}

if (errors.length) {
  console.error(errors.map((error) => `- ${error}`).join("\n"));
  process.exit(1);
}
console.log("ui contrast audit passed");
