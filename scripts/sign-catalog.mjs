#!/usr/bin/env node
/**
 * Local offline DID-C signing helper for Portaless Applins releases.
 * Never reads, prints, or stores private key material: only passes `--key`
 * directly to the `@portaless/plugin-sdk` CLI (`portaless-applins`).
 *
 * Usage (on the offline signing machine):
 *   node scripts/sign-catalog.mjs --key /path/to/did-c.key.json
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const DOWNLOAD_PREFIX = "https://geroiloyola.github.io/portaless-applins/packages/";
const EXPECTED_FINGERPRINT =
  "sha256:ff3246f5c915f6f15440f113456025df38057b9ee3f3b22b4074e424dc452e1f";

function parseKeyArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--key" && argv[i + 1]) return resolve(argv[i + 1]);
    if (argv[i].startsWith("--key=")) return resolve(argv[i].slice("--key=".length));
  }
  return null;
}

const keyPath = parseKeyArg(process.argv.slice(2));
if (!keyPath || !existsSync(keyPath)) {
  process.stderr.write(
    "Usage: node scripts/sign-catalog.mjs --key <path-to-did-c-key.json>\n"
  );
  process.exit(1);
}

const cliBin = join(ROOT, "node_modules", ".bin", "portaless-applins");
if (!existsSync(cliBin)) {
  process.stderr.write("Missing node_modules/.bin/portaless-applins. Run `npm ci` first.\n");
  process.exit(1);
}

// Sign any catalog package whose current manifest.version does not yet have a
// DID-C signature at public/packages/<id>/<version>/plugin-signature.json.
const draftPath = join(ROOT, "catalog", "catalog-draft.json");
const draft = JSON.parse(readFileSync(draftPath, "utf8"));

for (const entry of draft.applins) {
  const pkgDir = join(ROOT, "packages", entry.id);
  const manifest = JSON.parse(readFileSync(join(pkgDir, "manifest.json"), "utf8"));
  const outSig = join(ROOT, "public", "packages", entry.id, manifest.version, "plugin-signature.json");
  if (!existsSync(outSig)) {
    process.stdout.write(`[sign-catalog] Signing ${entry.id}@${manifest.version}...\n`);
    execFileSync(
      cliBin,
      ["sign-plugin", "--dir", pkgDir, "--key", keyPath, "--out", outSig],
      { cwd: ROOT, stdio: "inherit" }
    );
  }
}

// Sync catalog/catalog-draft.json with exact versions, downloadUrls, manifestJson, and signed envelopes.

for (const entry of draft.applins) {
  const pkgDir = join(ROOT, "packages", entry.id);
  const manifestJson = readFileSync(join(pkgDir, "manifest.json"), "utf8");
  const manifest = JSON.parse(manifestJson);
  const sigPath = join(
    ROOT,
    "public",
    "packages",
    entry.id,
    manifest.version,
    "plugin-signature.json"
  );
  if (!existsSync(sigPath)) {
    throw new Error(`Missing plugin-signature.json at ${sigPath}`);
  }
  entry.version = manifest.version;
  entry.downloadUrl = `${DOWNLOAD_PREFIX}${entry.id}/${manifest.version}/${entry.id}-${manifest.version}.tar.gz`;
  entry.manifestJson = manifestJson;
  entry.signature = JSON.parse(readFileSync(sigPath, "utf8"));
}

draft.updatedAt = new Date().toISOString();
writeFileSync(draftPath, `${JSON.stringify(draft, null, 2)}\n`, "utf8");

process.stdout.write("[sign-catalog] Signing public/index.json...\n");
execFileSync(
  cliBin,
  [
    "sign-index",
    "--input",
    draftPath,
    "--key",
    keyPath,
    "--out",
    join(ROOT, "public", "index.json"),
  ],
  { cwd: ROOT, stdio: "inherit" }
);

process.stdout.write("[sign-catalog] Verifying index TOFU fingerprint...\n");
execFileSync(
  cliBin,
  ["verify", "--file", join(ROOT, "public", "index.json"), "--fingerprint", EXPECTED_FINGERPRINT],
  { cwd: ROOT, stdio: "inherit" }
);

process.stdout.write("[sign-catalog] Running npm run verify:catalog...\n");
execFileSync("npm", ["run", "verify:catalog"], { cwd: ROOT, stdio: "inherit" });
