import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";

export function verifyBuildInfo(info, sha) {
  assert.match(sha, /^[0-9a-f]{40}$/);
  assert.ok(info.commit === sha || info.commit === sha.slice(0, 7), "binary commit does not match this workflow");
  assert.match(info.version, /^\d+\.\d+\.\d+/);
  assert.ok(Number.isFinite(Date.parse(info.buildTime)), "binary has no valid build timestamp");
}

function verifyGzip(binary, path, expected, name) {
  const stored = readFileSync(path);
  assert.ok(binary.includes(stored), `binary does not embed this run's gzip data: ${name}`);
  let decoded;
  try {
    decoded = gunzipSync(stored, { maxOutputLength: Math.max(1, expected.length) });
  } catch (error) {
    throw new Error(`invalid embedded gzip data: ${name}`, { cause: error });
  }
  assert.ok(decoded.equals(expected), `embedded gzip content differs from source: ${name}`);
}

export function verifyEmbeddedAssets(binary, exportRoot, outDir) {
  assert.equal(binary.subarray(0, 4).toString("hex"), "7f454c46", "release is not an ELF executable");
  const files = new Set();
  const walk = (relative) => {
    for (const entry of readdirSync(join(exportRoot, relative), { withFileTypes: true })) {
      const name = join(relative, entry.name);
      if (entry.isDirectory()) walk(name);
      else if (entry.isFile()) files.add(name);
    }
  };
  walk("");
  const requiredFiles = new Set(["index.html", "account/wallet/index.html", "settings/index.html", "providers/index.html", "router-logo.svg"]);
  for (const required of requiredFiles) {
    assert.ok(files.has(required), `missing required export: ${required}`);
  }
  for (const ext of [".js", ".css"]) {
    assert.ok([...files].some(file => file.startsWith("_next/static/") && file.endsWith(ext)), `export has no ${ext} chunks`);
  }
  const gzipDir = join(outDir, "ui_gzip");
  const storedFiles = new Set(readdirSync(gzipDir));
  for (const file of files) {
    const bytes = readFileSync(join(exportRoot, file));
    if (requiredFiles.has(file) || /^_next\/static\/.*\.(js|css)$/.test(file)) {
      assert.ok(bytes.length > 0, `empty exported asset: ${file}`);
    }
    const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 24);
    const compressed = `${digest}.gz`;
    if (storedFiles.has(compressed)) {
      verifyGzip(binary, join(gzipDir, compressed), bytes, file);
    } else {
      assert.ok(binary.includes(bytes), `binary does not embed this run's asset: ${file}`);
    }
  }
  return files.size;
}

export function verifyEmbeddedCatalog(binary, source, outDir) {
  const expected = readFileSync(source);
  verifyGzip(binary, join(outDir, "model-prices.json.gz"), expected, "model-prices.json");
  assert.ok(!binary.includes(expected), "binary contains an extra uncompressed price catalog");
}

export function verifyRelease(binaryPath, exportRoot, sha, outDir) {
  const info = JSON.parse(execFileSync(resolve(binaryPath), ["build-info"], { encoding: "utf8", timeout: 10_000 }));
  verifyBuildInfo(info, sha);
  const binary = readFileSync(binaryPath);
  const count = verifyEmbeddedAssets(binary, exportRoot, outDir);
  verifyEmbeddedCatalog(binary, new URL("../../pricing/model-prices.json", import.meta.url), outDir);
  console.log(`Verified ${info.commit}: ${binary.length} bytes, ${count} frontend assets and the model price catalog match this build.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , binaryPath, exportRoot, sha, outDir] = process.argv;
  assert.ok(binaryPath && exportRoot && sha && outDir, "usage: verify-release.mjs BINARY EXPORT_DIR COMMIT_SHA CARGO_OUT_DIR");
  verifyRelease(binaryPath, exportRoot, sha, outDir);
}
