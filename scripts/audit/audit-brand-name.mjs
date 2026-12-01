#!/usr/bin/env node

// The project is TokenSwitch. The retired brand (built here from parts so this
// file does not match itself) may only appear where it names the external
// upstream project for license attribution or provenance enforcement.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const retiredBrand = new RegExp(["c", "c[-_. ]?", "switch"].join(""), "i");

// Files that must keep naming the upstream project.
const allowedFiles = new Set([
  "scripts/audit/audit-source-provenance.mjs",
  "scripts/audit/source-provenance.test.mjs",
]);

// Tracked and new files only: ignored build output and local binaries never
// reach the repository.
function repositoryFiles(root) {
  return execFileSync(
    "git",
    ["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter((pathName) => pathName && fs.statSync(path.join(root, pathName), { throwIfNoEntry: false })?.isFile())
    .sort();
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
  for (const pathName of repositoryFiles(root)) {
    const content = fs.readFileSync(path.join(root, pathName));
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
