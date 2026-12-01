#!/usr/bin/env node

// The project is TokenSwitch. The retired brand (built here from parts so this
// file does not match itself) may only appear where it names the external
// upstream project for license attribution or provenance enforcement.

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const ignoredDirectories = new Set([
  ".git",
  ".next",
  "clients",
  "node_modules",
  "out",
  "release-files",
  "target",
]);
const retiredBrand = new RegExp(["c", "c[-_. ]?", "switch"].join(""), "i");

// Files that must keep naming the upstream project.
const allowedFiles = new Set([
  "scripts/audit/audit-source-provenance.mjs",
  "scripts/audit/source-provenance.test.mjs",
]);

function walkFiles(root) {
  const files = [];
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.isDirectory() && ignoredDirectories.has(entry.name)) continue;
      const absolutePath = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(absolutePath);
      else if (entry.isFile()) files.push(absolutePath);
    }
  }
  return files.sort();
}

export function brandViolations(pathName, source) {
  const violations = [];
  if (retiredBrand.test(pathName)) {
    violations.push(`${pathName}: file path uses the retired brand`);
  }
  if (allowedFiles.has(pathName) || source === null) return violations;
  source.split("\n").forEach((line, index) => {
    if (retiredBrand.test(line)) {
      violations.push(`${pathName}:${index + 1}: retired brand name`);
    }
  });
  return violations;
}

export function auditBrandName(root = repoRoot) {
  const violations = [];
  for (const absolutePath of walkFiles(root)) {
    const pathName = path.relative(root, absolutePath).replaceAll(path.sep, "/");
    const content = fs.readFileSync(absolutePath);
    const source = content.includes(0) ? null : content.toString("utf8");
    violations.push(...brandViolations(pathName, source));
  }
  return violations;
}

function main() {
  const violations = auditBrandName();
  if (violations.length > 0) {
    throw new Error(`Retired brand references:\n${violations.join("\n")}`);
  }
  console.log("brand audit ok: only TokenSwitch names in the repository");
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
