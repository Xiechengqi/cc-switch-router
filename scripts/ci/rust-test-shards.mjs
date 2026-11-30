import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, constants, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Each key is a libtest substring filter. Its array contains the --skip substrings.
// Count matches before assigning them, so a narrow gate covered by a broader
// gate still fails if its last runnable test disappears.
export function partitionTests(inventory, rules) {
  const tests = Object.entries(inventory).flatMap(([binary, names]) =>
    Array.from(new Set(names), name => ({ binary, name })));
  const available = new Set(tests);
  const shards = {};
  const matches = {};
  for (const [shard, filters] of Object.entries(rules)) {
    const selections = {};
    for (const [filter, skips] of Object.entries(filters)) {
      const found = tests.filter(({ name }) => name.includes(filter) && !skips.some(skip => name.includes(skip)));
      if (!found.length) throw new Error(`No runnable Rust tests match ${filter} in ${shard}`);
      matches[filter] = found.length;
      for (const test of found) {
        if (available.delete(test)) {
          const names = selections[test.binary] ??= [];
          names.push(test.name);
        }
      }
    }
    if (!Object.keys(selections).length) throw new Error(`Empty Rust test shard: ${shard}`);
    shards[shard] = selections;
  }
  return { shards, matches };
}

function output(command, args) {
  return execFileSync(command, args, {
    encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64 * 1024 * 1024,
  });
}

function list(binary, extra = []) {
  const lines = output(binary, ["--list", "--format=terse", "--color=never", ...extra]).split(/\r?\n/);
  return lines.filter(Boolean).map(line => {
    const match = /^(.+): (?:test|benchmark)$/.exec(line);
    if (!match) throw new Error(`Unexpected libtest listing in ${basename(binary)}: ${line}`);
    return match[1];
  });
}

function prepare(directory, commit) {
  const messages = output("cargo", ["test", "--locked", "--no-run", "--message-format=json-render-diagnostics"]);
  const binaries = new Set();
  for (const line of messages.trimEnd().split("\n")) {
    const item = JSON.parse(line);
    if (item.reason === "compiler-artifact" && item.profile.test && item.executable) binaries.add(item.executable);
  }
  if (!binaries.size) throw new Error("Cargo emitted no test executables");

  mkdirSync(directory);
  const inventory = {};
  for (const binary of binaries) {
    const name = basename(binary);
    const ignored = new Set(list(binary, ["--ignored"]));
    inventory[name] = list(binary).filter(test => !ignored.has(test));
    copyFileSync(binary, join(directory, name), constants.COPYFILE_EXCL);
  }
  const rules = JSON.parse(readFileSync(new URL("./rust-test-shards.json", import.meta.url), "utf8"));
  const { shards, matches } = partitionTests(inventory, rules);
  writeFileSync(join(directory, "manifest.json"), JSON.stringify({ commit, shards }));
  const sizes = Object.entries(shards).map(([shard, selection]) => {
    const count = Object.values(selection).reduce((total, names) => total + names.length, 0);
    return `- ${shard}: ${count} unique tests`;
  });
  const counts = Object.entries(matches).map(([filter, count]) => `- \`${filter}\`: ${count}`);
  const summary = [...sizes, "", ...counts].join("\n");
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
}

function runShard(directory, commit, shard) {
  const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));
  if (manifest.commit !== commit) throw new Error("Rust test artifact belongs to another commit");
  const selection = manifest.shards[shard];
  if (!selection || !Object.keys(selection).length) throw new Error(`Missing Rust test shard: ${shard}`);
  const guard = fileURLToPath(new URL("./require-tests.sh", import.meta.url));
  for (const [name, tests] of Object.entries(selection)) {
    const binary = join(directory, name);
    chmodSync(binary, 0o755); // upload-artifact normalizes file permissions.
    const result = spawnSync("bash", [
      guard, "--expect", String(tests.length), binary, "--exact", "--format=pretty", "--color=never", ...tests,
    ], { stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.signal) throw new Error(`${name} interrupted by ${result.signal}`);
    if (result.status !== 0) {
      process.exitCode = result.status;
      return;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , command, directory, shard] = process.argv;
  const commit = process.env.GITHUB_SHA || output("git", ["rev-parse", "HEAD"]).trim();
  if (command === "prepare" && directory) prepare(resolve(directory), commit);
  else if (command === "run" && directory && shard) runShard(resolve(directory), commit, shard);
  else throw new Error("Usage: rust-test-shards.mjs prepare DIR | run DIR SHARD");
}
