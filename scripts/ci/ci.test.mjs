import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { verifyBuildInfo, verifyEmbeddedAssets, verifyEmbeddedCatalog } from "./verify-release.mjs";
import { partitionTests } from "./rust-test-shards.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const sha = "1234567890abcdef1234567890abcdef12345678";

function temporary(t) {
  const directory = mkdtempSync(join(tmpdir(), "router-ci-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("parallel CI retains every existing financial gate and separates profile caches", () => {
  const source = readFileSync(join(root, ".github/workflows/build-release.yml"), "utf8");
  const job = name => {
    const start = source.indexOf(`\n  ${name}:\n`);
    assert.notEqual(start, -1, `missing job ${name}`);
    const rest = source.slice(start + 1);
    const next = rest.slice(1).search(/^  [a-z][\w-]*:\s*$/m);
    return next === -1 ? rest : rest.slice(0, next + 1);
  };
  assert.doesNotMatch(job("frontend"), /^    needs:/m);
  assert.doesNotMatch(job("rust-test-build"), /^    needs:/m);
  assert.match(job("rust-tests"), /needs: \[frontend, rust-test-build\]/);
  assert.match(job("build"), /needs: frontend/);
  assert.match(job("release"), /needs: \[frontend, rust-tests, build\]/);
  assert.match(job("release"), /if: github.ref == 'refs\/heads\/master'/);
  for (const name of ["frontend", "rust-test-build", "rust-tests", "build"]) {
    assert.match(job(name), /cancel-in-progress: true/);
    assert.doesNotMatch(job(name), /contents: write/);
  }
  assert.match(job("release"), /cancel-in-progress: false/);
  const compile = job("rust-test-build");
  const runner = job("rust-tests");
  assert.match(compile, /shared-key: router-tests/);
  assert.match(compile, /mkdir -p frontend\/out\s+bash [^\n]*rust-test-shards\.mjs prepare/);
  assert.match(compile, /name: rust-tests-\$\{\{ github.sha \}\}-\$\{\{ github.run_attempt \}\}/);
  assert.match(compile, /artifact-id: \$\{\{ steps.upload.outputs.artifact-id \}\}/);
  assert.match(runner, /artifact-ids: \$\{\{ needs.rust-test-build.outputs.artifact-id \}\}/);
  assert.match(runner, /group: router-tests-\$\{\{ github.ref \}\}-\$\{\{ matrix.shard \}\}/);
  assert.match(runner, /rust-test-shards\.mjs run "\$RUNNER_TEMP\/router-rust-tests" "\$SHARD"/);
  const rules = JSON.parse(readFileSync(join(root, "scripts/ci/rust-test-shards.json"), "utf8"));
  const matrix = /shard: \[([^\]]+)\]/.exec(runner);
  assert.deepEqual(matrix?.[1].split(",").map(name => name.trim()).sort(), Object.keys(rules).sort());
  assert.match(job("build"), /shared-key: router-release-x86_64-unknown-linux-gnu/);
  const [beforeBuild, buildStep] = job("build").split("      - name: Build release binary\n");
  assert.doesNotMatch(beforeBuild, /TOKENSWITCH_ROUTER_BUILD_COMMIT/);
  assert.match(buildStep, /^        env:\n          TOKENSWITCH_ROUTER_BUILD_COMMIT: \$\{\{ github.sha \}\}/);
  assert.match(buildStep, /run: [^\n]*cargo build --locked --release/);
  assert.match(buildStep, /verify-release\.mjs release-files\/tokenswitch-router-linux-amd64/);
  assert.match(job("frontend"), /path: frontend\/\.next\/cache/);
  assert.match(job("frontend"), /-css-\$\{\{ hashFiles\('frontend\/app\/\*\*\/\*\.css', 'frontend\/tokens\.css'\) \}\}-/, "the Next cache must not cross a stylesheet change");
  assert.match(job("frontend"), /npm run build\n\n      - name: Check exported CSS matches the source\n        run: node scripts\/audit\/audit-export-css\.mjs/);
  assert.match(job("frontend"), /node --test [^\n]*scripts\/audit\/share-contract-versions\.test\.mjs/);
  assert.doesNotMatch(source, /path: frontend\/\.next\s*$/m);
  assert.match(job("frontend"), /name: frontend-\$\{\{ github.sha \}\}/);
  assert.match(job("build"), /name: frontend-\$\{\{ github.sha \}\}/);
  for (const command of ["test:flags", "test:token-units", "test:usd-micros", "test:market-wallet", "test:market-notifications", "test:share-model-probe", "test:share-model-health-heatmap", "audit:settings-i18n", "audit:market-billing-contract", "audit:web-token-units", "audit:share-model-health-contract", "audit:model-prices", "audit:ui-contrast", "test:auth-password", "test:share-market", "test:client-market", "test:providers", "test:share-value-quota", "test:model-routing"]) {
    assert.ok(job("frontend").includes(`npm run ${command}`), `lost frontend gate: ${command}`);
  }
  assert.doesNotMatch(source, /npm run test:[a-z0-9-]*browser|playwright|chromium|google-chrome/i, "GitHub Actions must not run UI automation");
  const filters = Object.assign({}, ...Object.values(rules));
  const exclusions = { market_: ["schema::tests"], password_: ["password_auth::tests"] };
  // These gates predate sharding. Their union defines the minimum CI coverage.
  for (const filter of [
    "db::tests", "test_support::tests", "model_pricing::tests", "model_price_catalog::tests", "share_listing_usage_rollup",
    "user_notifications::tests", "alerting::store::tests", "model_health", "connection_live_health",
    "market_", "share_market::", "fresh_client_market_", "online_client_market::", "direct_share_edit_", "client_termination_chat_",
    "model_rout", "agent_layers", "effective_layer_rules", "agent_detect::", "agent_audit::",
    "failover_candidates", "route_breaker", "metrics::tests", "notification_kinds::tests",
    "proxy_request_body::tests", "config::tests::request_body_", "admin::settings::tests::request_body_settings_", "proxy::tests::model_routing::request_body",
    "password_auth::tests", "password_", "user_cli::tests", "session_", "auth_code_verification_",
    "financial_http_", "credential_boundary_tests", "share_http_never_", "browser_cookie_", "browser_credentials_",
    "same_key_restores_original_identity_domain_and_notification_epoch", "historical_identity_repair_", "schema::tests",
    "share_value", "share_capabilities", "share_contract_reader", "share_user", "share_account_identity", "browser_share_cors", "value_usage_initialization_tests",
  ]) {
    assert.deepEqual(filters[filter], exclusions[filter] ?? [], `changed Rust gate: ${filter}`);
  }
  assert.match(job("build"), /verify-release\.mjs/);
  assert.doesNotMatch(source, /git push|release delete|continue-on-error/);
});

test("overlapping Rust gates execute each case once per binary and keep narrow gates mandatory", () => {
  const inventory = {
    unit: ["schema::tests::market_case", "market_case", "market_extra", "other"],
    integration: ["market_case"],
  };
  const rules = { migrations: { "schema::tests": [] }, contracts: { market_: ["schema::tests"], market_case: [] } };
  const { matches, shards } = partitionTests(inventory, rules);
  assert.deepEqual(matches, { "schema::tests": 1, market_: 3, market_case: 3 });
  assert.deepEqual(shards, {
    migrations: { unit: ["schema::tests::market_case"] },
    contracts: { unit: ["market_case", "market_extra"], integration: ["market_case"] },
  });
  assert.throws(() => partitionTests(inventory, { contracts: { market_: [], market_missing: [] } }), /market_missing/);
  assert.throws(() => partitionTests(inventory, { contracts: { market_extra: ["extra"] } }), /market_extra/);
});

test("a downloaded shard checks the commit, restores execute permission and forwards exact names and failures", t => {
  const directory = temporary(t);
  const names = ["routes::short", "routes::shorter"];
  writeFileSync(join(directory, "manifest.json"), JSON.stringify({ commit: sha, shards: { routes: { harness: names } } }));
  writeFileSync(join(directory, "harness"), [
    "#!/usr/bin/env bash",
    'printf "%s\\n" "$@" > "$ARGUMENT_LOG"',
    'echo "test result: ok. 2 passed; 0 failed;"',
    'exit "$HARNESS_STATUS"',
  ].join("\n"), { mode: 0o644 });
  const log = join(directory, "arguments");
  const run = (commit, status) => spawnSync(process.execPath, [
    join(root, "scripts/ci/rust-test-shards.mjs"), "run", directory, "routes",
  ], { encoding: "utf8", env: { ...process.env, GITHUB_SHA: commit, ARGUMENT_LOG: log, HARNESS_STATUS: status, GITHUB_STEP_SUMMARY: "" } });
  assert.match(run("different-commit", "0").stderr, /another commit/);
  const success = run(sha, "0");
  assert.equal(success.status, 0, success.stderr);
  assert.deepEqual(readFileSync(log, "utf8").trimEnd().split("\n"), ["--exact", "--format=pretty", "--color=never", ...names]);
  assert.equal(run(sha, "23").status, 23);
});

test("timing wrapper preserves failures, argument boundaries and summary output", t => {
  const directory = temporary(t);
  const summary = join(directory, "summary");
  const run = (...args) => spawnSync("bash", [join(root, "scripts/ci/timed.sh"), ...args], { encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: summary } });
  assert.equal(run("A check", "bash", "-c", "exit 23").status, 23);
  const success = run("Arguments", process.execPath, "-e", "process.stdout.write(process.argv[1])", "a b;$literal");
  assert.equal(success.status, 0, success.stderr);
  assert.match(success.stdout, /a b;\$literal/);
  assert.match(readFileSync(summary, "utf8"), /A check: \d+s \(exit 23\)/);
  assert.equal(run("missing command").status, 2);
});

test("Rust filter guard rejects empty matches and preserves runner failures", t => {
  const directory = temporary(t);
  const summary = join(directory, "summary");
  const run = (body, ...options) => spawnSync("bash", [join(root, "scripts/ci/require-tests.sh"), ...options, process.execPath, "-e", body], {
    encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
  });
  assert.equal(run('console.log("test result: ok. 0 passed; 0 failed; 1 ignored;")').status, 1);
  assert.equal(run('console.log("compilation only")').status, 1);
  assert.equal(run('console.log("test result: ok. 2 passed; 0 failed;"); process.exit(23)').status, 23);
  const success = run('console.log("test result: ok. 2 passed; 0 failed;\\ntest result: ok. 0 passed; 0 failed;")');
  assert.equal(success.status, 0, success.stderr);
  assert.match(success.stdout, /executed 2 passing tests/);
  assert.match(readFileSync(summary, "utf8"), /2 passed/);
  const two = 'console.log("test result: ok. 2 passed; 0 failed;")';
  assert.equal(run(two, "--expect", "2").status, 0);
  assert.equal(run(two, "--expect", "3").status, 1);
  assert.equal(run(two, "--expect", "1").status, 1);
});

test("artifact verification rejects stale build identity and missing or stale embedded assets", t => {
  const directory = temporary(t);
  const exportRoot = join(directory, "export");
  const outDir = join(directory, "out");
  mkdirSync(join(outDir, "ui_gzip"), { recursive: true });
  const files = ["index.html", "account/wallet/index.html", "settings/index.html", "providers/index.html", "router-logo.svg", "_next/static/chunks/a.js", "_next/static/chunks/a.css"];
  const chunks = [Buffer.from("7f454c46", "hex")];
  for (const [index, name] of files.entries()) {
    const path = join(exportRoot, name);
    const bytes = Buffer.from(`unique export asset ${index}`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
    if (name.endsWith(".js")) {
      const stored = gzipSync(bytes);
      const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 24);
      writeFileSync(join(outDir, "ui_gzip", `${digest}.gz`), stored);
      chunks.push(stored);
    } else {
      chunks.push(bytes);
    }
  }
  const catalog = join(directory, "model-prices.json");
  writeFileSync(catalog, '{"revision":"a"}');
  const compressedCatalog = gzipSync(readFileSync(catalog));
  writeFileSync(join(outDir, "model-prices.json.gz"), compressedCatalog);
  const binary = Buffer.concat([...chunks, compressedCatalog]);
  const info = { commit: sha.slice(0, 7), version: "0.1.0", buildTime: "2026-10-24T00:00:00Z" };
  assert.doesNotThrow(() => verifyBuildInfo(info, sha));
  assert.throws(() => verifyBuildInfo({ ...info, commit: "old-sha" }, sha), /commit/);
  assert.throws(() => verifyBuildInfo({ ...info, buildTime: "unknown" }, sha), /timestamp/);
  assert.equal(verifyEmbeddedAssets(binary, exportRoot, outDir), files.length);
  assert.throws(() => verifyEmbeddedAssets(Buffer.from("old"), exportRoot, outDir), /ELF/);
  verifyEmbeddedCatalog(binary, catalog, outDir);
  assert.throws(() => verifyEmbeddedCatalog(Buffer.concat([binary, readFileSync(catalog)]), catalog, outDir), /extra uncompressed/);
  writeFileSync(catalog, '{"revision":"b"}');
  assert.throws(() => verifyEmbeddedCatalog(binary, catalog, outDir), /differs from source/);
  writeFileSync(join(exportRoot, "_next/static/chunks/a.js"), "a new chunk not in the old binary");
  assert.throws(() => verifyEmbeddedAssets(binary, exportRoot, outDir), /does not embed/);
});

function publication(t, options = {}) {
  const directory = temporary(t);
  const bin = join(directory, "bin");
  mkdirSync(bin);
  mkdirSync(join(directory, "release-files"));
  writeFileSync(join(directory, "release-files/tokenswitch-router-linux-amd64"), "fixture, not executable");
  const log = join(directory, "calls");
  writeFileSync(join(directory, "edit-errors"), (options.editErrors ?? []).join("\n"));
  writeFileSync(join(bin, "sleep"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(bin, "git"), `#!${process.execPath}\nconst fs=require('node:fs'); if(process.env.TEST_GIT_FAIL)process.exit(3); console.log(process.env.TEST_REMOTE_SHA+'\\trefs/heads/master');\n`, { mode: 0o755 });
  writeFileSync(join(bin, "gh"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const [command, action] = args;
fs.appendFileSync(process.env.TEST_CALLS, JSON.stringify(args) + "\\n");
if (process.env.TEST_UPLOAD_FAIL && command === "release" && action === "upload") process.exit(9);
const listsAssets = command === "release" && action === "view" && args.includes("--json");
if (process.env.TEST_NEW && ((command === "api" && action.endsWith("/git/ref/tags/latest")) || (command === "release" && action === "view" && !listsAssets))) process.exit(1);
if (listsAssets) console.log(process.env.TEST_ASSETS);
if (command === "release" && action === "edit") {
  const [status, ...remaining] = fs.readFileSync("edit-errors", "utf8").split("\\n");
  if (status) {
    fs.writeFileSync("edit-errors", remaining.join("\\n"));
    console.error("HTTP " + status + ": release edit failed");
    process.exit(1);
  }
}
`, { mode: 0o755 });
  const result = spawnSync("bash", [join(root, "scripts/ci/publish-release.sh")], {
    cwd: directory, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: "owner/router", GITHUB_SHA: sha, ROUTER_RELEASE_VERSION: "0.1.0", TEST_REMOTE_SHA: options.stale ? "a".repeat(40) : sha, TEST_CALLS: log, TEST_NEW: options.new ? "1" : "", TEST_GIT_FAIL: options.gitFail ? "1" : "", TEST_UPLOAD_FAIL: options.uploadFail ? "1" : "", TEST_ASSETS: (options.assets ?? ["tokenswitch-router-linux-amd64"]).join("\n") },
  });
  let calls = [];
  try { calls = readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)); } catch (error) { if (error.code !== "ENOENT") throw error; }
  return { result, calls };
}

test("superseded or unverified commits never mutate tags/releases", t => {
  const stale = publication(t, { stale: true });
  assert.equal(stale.result.status, 0, stale.result.stderr);
  assert.deepEqual(stale.calls, []);
  const unavailable = publication(t, { gitFail: true });
  assert.notEqual(unavailable.result.status, 0);
  assert.deepEqual(unavailable.calls, []);
});

test("publication updates latest in place and fails if the asset upload fails", t => {
  const existing = publication(t);
  assert.equal(existing.result.status, 0, existing.result.stderr);
  assert.ok(existing.calls.some(args => args.includes("PATCH")));
  assert.ok(existing.calls.some(args => args[0] === "release" && args[1] === "edit"));
  assert.ok(existing.calls.some(args => args[0] === "release" && args[1] === "upload" && args.includes("--clobber")));
  assert.ok(existing.calls.every(args => !args.includes("delete")));
  const uploaded = existing.calls.findIndex(args => args[0] === "release" && args[1] === "upload");
  assert.ok(existing.calls.findIndex(args => args.includes("PATCH")) > uploaded);
  assert.ok(existing.calls.findIndex(args => args[0] === "release" && args[1] === "edit") > uploaded);
  const initial = publication(t, { new: true });
  assert.equal(initial.result.status, 0, initial.result.stderr);
  assert.ok(initial.calls.some(args => args.includes("POST")));
  assert.ok(initial.calls.some(args => args[0] === "release" && args[1] === "create" && args.includes("--draft")));
  for (const fresh of [false, true]) {
    const failed = publication(t, { new: fresh, uploadFail: true });
    assert.equal(failed.result.status, 9);
    assert.ok(failed.calls.every(args => !args.includes("PATCH") && !(args[0] === "release" && args[1] === "edit") && args[1] !== "delete-asset"));
  }
});

test("publication removes only the assets the current build did not upload", t => {
  const current = publication(t);
  assert.equal(current.result.status, 0, current.result.stderr);
  assert.ok(current.calls.every(args => args[1] !== "delete-asset"));
  for (const fresh of [false, true]) {
    const { result, calls } = publication(t, { new: fresh, assets: ["legacy-router-linux-amd64", "tokenswitch-router-linux-amd64", "notes.txt"] });
    assert.equal(result.status, 0, result.stderr);
    const deletions = calls.filter(args => args[0] === "release" && args[1] === "delete-asset");
    assert.deepEqual(deletions.map(args => args[3]), ["legacy-router-linux-amd64", "notes.txt"]);
    assert.ok(deletions.every(args => args[2] === "latest" && args.includes("--yes")));
    const firstDeletion = calls.findIndex(args => args[1] === "delete-asset");
    const lastEdit = calls.findLastIndex(([command, action]) => command === "release" && action === "edit");
    assert.ok(lastEdit !== -1 && firstDeletion > lastEdit);
    assert.ok(calls.every(args => !(args[0] === "release" && args[1] === "delete")));
  }
});

test("publication retries only the metadata edit on transient GitHub errors", t => {
  for (const { errors, attempts, status } of [
    { errors: [502, 503], attempts: 3, status: 0 },
    { errors: [502, 502, 502, 502], attempts: 4, status: 1 },
    { errors: [403], attempts: 1, status: 1 },
  ]) {
    const { result, calls } = publication(t, { editErrors: errors });
    assert.equal(result.status, status, result.stderr);
    assert.match(result.stderr, new RegExp(`HTTP ${errors[0]}`));
    assert.equal(calls.filter(([command, action]) => command === "release" && action === "upload").length, 1);
    assert.equal(calls.filter(args => args.includes("PATCH")).length, 1);
    const firstEdit = calls.findIndex(([command, action]) => command === "release" && action === "edit");
    assert.notEqual(firstEdit, -1);
    assert.deepEqual(calls.slice(firstEdit, firstEdit + attempts), Array(attempts).fill(calls[firstEdit]));
    // After the edits come only the asset listing (on success) and no deletion of current assets.
    assert.ok(calls.slice(firstEdit + attempts).every(([command, action]) => command === "release" && action === "view"));
    assert.equal(calls.slice(firstEdit + attempts).length, status === 0 ? 1 : 0);
  }
});
