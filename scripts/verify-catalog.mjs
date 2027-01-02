#!/usr/bin/env node
/**
 * Fail-closed offline verifier for the Portaless Applins Catalog.
 * Zero dependencies outside `@portaless/plugin-sdk` and Node built-ins.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  APPLINS_INDEX_SCHEMA,
  canonicalJson,
  hashPluginFiles,
  isEngineCompatible,
  validateManifest,
  verifyApplinsIndexV1,
  verifyPluginSignatureV2,
} from "@portaless/plugin-sdk";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");

const MAX_INDEX_BYTES = 512 * 1024;
const EXPECTED_REPO_ID = "portaless-applins";
const EXPECTED_DOWNLOAD_PREFIX = "https://geroiloyola.github.io/portaless-applins/packages/";
// Core version the catalog targets. Compatible with all 5 official Applins
// (engines ">=1.3.0", "^2.3.7", ">=2.4.0", ">=2.4.2").
const CORE_TARGET_VERSION = "2.4.3";
const REVOCATIONS_SCHEMA = "portaless-applins-revocations/v1";

const FORBIDDEN_SECRET_PATTERNS = [
  ["ed25519", "PrivateKey"].join(""),
  ["mlDsa65", "PrivateKey"].join(""),
  ["mlDsa65", "SecretKey"].join(""),
  ["BEGIN ", "PRIVATE KEY"].join(""),
];

function fail(message) {
  process.stderr.write(`[verify:catalog] FAIL: ${message}\n`);
  process.exit(1);
}

/**
 * Fail-closed check of a published tarball against its signed file hashes:
 * every file inside the tarball must be covered by diskSig.files and match
 * its signed sha256. Since F-13 this runs for EVERY catalog entry (the
 * published artifact must always verify byte-for-byte against the signed
 * hashes), not only for packages listed in packages/resign-pending.json.
 */
function verifyTarballAgainstSignature(tarballPath, diskSig, entryId) {
  const signed = new Map(diskSig.files.map((f) => [f.path, f.sha256]));
  if (!signed.has("manifest.json")) {
    fail(`Signature for ${entryId} is missing mandatory "manifest.json" entry in files[].`);
  }
  const tmp = mkdtempSync(join(tmpdir(), "portaless-catalog-verify-"));
  try {
    execFileSync("tar", ["-xzf", tarballPath, "-C", tmp]);
    let checked = 0;
    const walk = (dir, prefix) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        const st = lstatSync(full);
        if (st.isSymbolicLink()) {
          fail(`Symlink inside published tarball for ${entryId}: ${rel}`);
        }
        if (entry.isDirectory()) {
          walk(full, rel);
          continue;
        }
        if (!st.isFile()) continue;
        if (!signed.has(rel)) {
          fail(`Tarball file "${rel}" of ${entryId} is not covered by its signature.`);
        }
        const sha256 = createHash("sha256").update(readFileSync(full)).digest("hex");
        if (sha256 !== signed.get(rel)) {
          fail(`Tarball file "${rel}" of ${entryId} does not match its signed sha256.`);
        }
        checked += 1;
      }
    };
    walk(tmp, "");
    if (checked === 0) {
      fail(`Published tarball for ${entryId} contains no files.`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function scanTreeForSecrets(dir) {
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    const rel = relative(ROOT, full).replace(/\\/g, "/");
    const st = lstatSync(full);
    if (st.isSymbolicLink()) {
      fail(`Symlink not permitted in repository tree: ${rel}`);
    }
    if (entry.name.endsWith(".key.json")) {
      fail(`Private key file found in repository tree: ${rel}`);
    }
    if (st.isDirectory()) {
      scanTreeForSecrets(full);
      continue;
    }
    if (rel === "scripts/verify-catalog.mjs" || rel === ".gitignore") continue;
    if (rel.endsWith(".tar.gz") || rel.endsWith(".tgz")) continue;

    const text = readFileSync(full, "utf8");
    for (const marker of FORBIDDEN_SECRET_PATTERNS) {
      if (text.includes(marker)) {
        fail(`Forbidden secret material marker detected in ${rel}`);
      }
    }
  }
}

/**
 * F-22: Validates public/revocations.json, checks every historical archive in
 * public/packages/<id>/<version>/, and fails closed if any previously published
 * tarball from git history was silently deleted from disk.
 */
async function verifyImmutableHistoryAndRevocations(publisher, activeVersionsById) {
  const revocationsPath = join(ROOT, "public", "revocations.json");
  if (!existsSync(revocationsPath)) {
    fail("F-22: missing public/revocations.json");
  }
  const revDoc = JSON.parse(readFileSync(revocationsPath, "utf8"));
  if (revDoc.schema !== REVOCATIONS_SCHEMA) {
    fail(`F-22: unexpected revocations schema: ${String(revDoc.schema)}`);
  }
  if (revDoc.repoId !== EXPECTED_REPO_ID || revDoc.publisherDid !== publisher.did) {
    fail("F-22: revocations.json repoId/publisherDid does not match public/publisher.json");
  }
  if (!Array.isArray(revDoc.revocations)) {
    fail("F-22: revocations.json must contain a revocations array");
  }

  const revokedSet = new Set();
  for (const item of revDoc.revocations) {
    if (
      !item ||
      typeof item !== "object" ||
      typeof item.id !== "string" ||
      !item.id.trim() ||
      typeof item.version !== "string" ||
      !item.version.trim() ||
      typeof item.revokedAt !== "string" ||
      Number.isNaN(Date.parse(item.revokedAt)) ||
      typeof item.reason !== "string" ||
      item.reason.trim().length < 8 ||
      typeof item.supersededBy !== "string" ||
      !item.supersededBy.trim() ||
      item.supersededBy === item.version
    ) {
      fail(`F-22: invalid revocation entry: ${JSON.stringify(item)}`);
    }
    const key = `${item.id}@${item.version}`;
    if (revokedSet.has(key)) {
      fail(`F-22: duplicate revocation entry for ${key}`);
    }
    revokedSet.add(key);
    const activeVersion = activeVersionsById.get(item.id);
    if (activeVersion && activeVersion === item.version) {
      fail(`F-22: active catalog version ${key} is also listed as revoked`);
    }
  }

  // Verify every version directory present on disk under public/packages/
  const packagesRoot = join(ROOT, "public", "packages");
  let historicalCount = 0;
  for (const pkgEntry of readdirSync(packagesRoot, { withFileTypes: true })) {
    if (!pkgEntry.isDirectory()) continue;
    const pkgId = pkgEntry.name;
    const pkgDir = join(packagesRoot, pkgId);
    for (const verEntry of readdirSync(pkgDir, { withFileTypes: true })) {
      if (!verEntry.isDirectory()) continue;
      const version = verEntry.name;
      const verDir = join(pkgDir, version);
      const tarPath = join(verDir, `${pkgId}-${version}.tar.gz`);
      const sigPath = join(verDir, "plugin-signature.json");
      if (!existsSync(tarPath) || !statSync(tarPath).isFile() || statSync(tarPath).size === 0) {
        fail(`F-22: missing or empty tarball for ${pkgId}@${version}`);
      }
      if (!existsSync(sigPath) || !statSync(sigPath).isFile()) {
        fail(`F-22: missing plugin-signature.json for ${pkgId}@${version}`);
      }
      const sig = JSON.parse(readFileSync(sigPath, "utf8"));
      const sigCheck = await verifyPluginSignatureV2(sig, {
        expectedPublisherDid: publisher.did,
        expectedFingerprint: publisher.fingerprint,
      });
      if (!sigCheck.ok) {
        fail(`F-22: historical signature invalid for ${pkgId}@${version}: ${sigCheck.reason}`);
      }
      verifyTarballAgainstSignature(tarPath, sig, `${pkgId}@${version}`);
      historicalCount += 1;

      const activeVersion = activeVersionsById.get(pkgId);
      if (activeVersion !== version && !revokedSet.has(`${pkgId}@${version}`)) {
        fail(
          `F-22: superseded version ${pkgId}@${version} is on disk but not documented in public/revocations.json`
        );
      }
    }
  }

  // Git-history immutability guard: fail if any tarball ever published under
  // public/packages/<id>/<version>/ was silently deleted from the tree.
  if (existsSync(join(ROOT, ".git"))) {
    let addedList = "";
    try {
      addedList = execFileSync(
        "git",
        ["log", "--diff-filter=A", "--name-only", "--pretty=format:", "--", "public/packages"],
        { cwd: ROOT, encoding: "utf8" }
      );
    } catch {
      addedList = "";
    }
    const historicalPaths = new Set(
      addedList
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => /^public\/packages\/[^/]+\/[^/]+\/.+\.(tar\.gz|json)$/.test(line))
    );
    for (const relPath of historicalPaths) {
      const fullPath = join(ROOT, relPath);
      if (!existsSync(fullPath)) {
        fail(
          `F-22: previously published immutable artifact was deleted from tree: ${relPath}. ` +
            `Restore it and document supersession in public/revocations.json instead of deleting.`
        );
      }
    }
  }

  return { historicalCount, revocationsCount: revokedSet.size };
}

async function main() {
  // 1. Secret & symlink hygiene scan
  scanTreeForSecrets(ROOT);

  // Packages whose working tree intentionally drifted from the signed files
  // pending re-signing (see packages/resign-pending.json). For those, the
  // published tarball is verified against the signed hashes instead.
  const resignPendingPath = join(ROOT, "packages", "resign-pending.json");
  const resignPending = new Set(
    existsSync(resignPendingPath)
      ? JSON.parse(readFileSync(resignPendingPath, "utf8")).pending ?? []
      : []
  );

  // 2. Load public/publisher.json and public/index.json
  const publisherPath = join(ROOT, "public", "publisher.json");
  const indexPath = join(ROOT, "public", "index.json");

  const indexStat = statSync(indexPath);
  if (indexStat.size <= 0 || indexStat.size > MAX_INDEX_BYTES) {
    fail(`public/index.json size (${indexStat.size} bytes) outside allowed 1..${MAX_INDEX_BYTES} bytes`);
  }

  const publisher = JSON.parse(readFileSync(publisherPath, "utf8"));
  const index = JSON.parse(readFileSync(indexPath, "utf8"));

  if (index.schema !== APPLINS_INDEX_SCHEMA) {
    fail(`Unexpected index schema: ${String(index.schema)}`);
  }
  if (index.repoId !== EXPECTED_REPO_ID) {
    fail(`Unexpected repoId: ${String(index.repoId)} (expected ${EXPECTED_REPO_ID})`);
  }
  if (typeof index.publisherDid !== "string" || !index.publisherDid.startsWith("did:key:z")) {
    fail(`publisherDid must start with "did:key:z" (got ${String(index.publisherDid)})`);
  }

  // Consistency with public/publisher.json
  if (
    index.publisherDid !== publisher.did ||
    index.kid !== publisher.kid ||
    index.ed25519PublicKey !== publisher.ed25519PublicKey ||
    index.mlDsa65PublicKey !== publisher.mlDsa65PublicKey
  ) {
    fail("public/index.json publisher metadata does not match public/publisher.json");
  }

  // 3. Cryptographic verification of index (Ed25519 + ML-DSA-65 + TOFU fingerprint)
  const indexResult = await verifyApplinsIndexV1(index, {
    expectedPublisherDid: publisher.did,
    expectedFingerprint: publisher.fingerprint,
  });
  if (!indexResult.ok || indexResult.invalidEntries !== 0 || indexResult.validEntries < 1) {
    fail(`verifyApplinsIndexV1 failed: ${JSON.stringify(indexResult)}`);
  }

  const activeVersionsById = new Map();

  // 4. Per-entry artifact, signature, file hash, and manifest checks
  for (const entry of index.applins) {
    if ("latestVersion" in entry) {
      fail(`Entry "${entry.id}" must use "version", not "latestVersion"`);
    }
    if (typeof entry.version !== "string" || !entry.version.trim()) {
      fail(`Entry "${entry.id}" is missing "version"`);
    }
    if (typeof entry.downloadUrl !== "string" || !entry.downloadUrl.startsWith(EXPECTED_DOWNLOAD_PREFIX)) {
      fail(`Entry "${entry.id}" has unexpected downloadUrl: ${String(entry.downloadUrl)}`);
    }
    activeVersionsById.set(entry.id, entry.version);

    const relPkgPath = entry.downloadUrl.slice(EXPECTED_DOWNLOAD_PREFIX.length);
    if (relPkgPath.includes("..") || relPkgPath.startsWith("/")) {
      fail(`Entry "${entry.id}" downloadUrl contains invalid path segments`);
    }
    const localTarballPath = join(ROOT, "public", "packages", relPkgPath);
    const tarballStat = statSync(localTarballPath);
    if (!tarballStat.isFile() || tarballStat.size === 0) {
      fail(`Missing or empty tarball for "${entry.id}" at ${relPkgPath}`);
    }

    const sigPath = join(ROOT, "public", "packages", entry.id, entry.version, "plugin-signature.json");
    const diskSig = JSON.parse(readFileSync(sigPath, "utf8"));
    if (canonicalJson(diskSig) !== canonicalJson(entry.signature)) {
      fail(`plugin-signature.json on disk does not match entry.signature for ${entry.id}@${entry.version}`);
    }

    const sigCheck = await verifyPluginSignatureV2(diskSig, {
      expectedPublisherDid: publisher.did,
      expectedFingerprint: publisher.fingerprint,
    });
    if (!sigCheck.ok) {
      fail(`verifyPluginSignatureV2 failed for ${entry.id}@${entry.version}: ${sigCheck.reason}`);
    }

    const sourceDir = join(ROOT, "packages", entry.id);
    const actualFiles = hashPluginFiles(sourceDir);
    // F-13: the published tarball is ALWAYS verified byte-for-byte against
    // its signed file hashes, for every catalog entry — not only when
    // re-signing is pending.
    verifyTarballAgainstSignature(localTarballPath, diskSig, entry.id);
    if (canonicalJson(actualFiles) !== canonicalJson(diskSig.files)) {
      if (!resignPending.has(entry.id)) {
        fail(`Signed files[].sha256 mismatch for ${entry.id}@${entry.version}`);
      }
      // Re-signing pending: the published artifact was already verified
      // fail-closed against the signed hashes above.
      process.stdout.write(
        `[verify:catalog] WARN: ${entry.id}@${entry.version} working tree differs from signed files; ` +
          `published tarball verified against signed hashes; re-signing pending (packages/resign-pending.json)\n`
      );
    }

    const manifestPath = join(sourceDir, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const validation = validateManifest(manifest);
    if (!validation.valid) {
      fail(`validateManifest failed for ${entry.id}: ${validation.errors.join("; ")}`);
    }
    if (!isEngineCompatible(manifest.engines?.portaless, CORE_TARGET_VERSION)) {
      fail(
        `manifest.engines.portaless (${String(manifest.engines?.portaless)}) is not compatible with Portaless ${CORE_TARGET_VERSION}`
      );
    }
  }

  // 5. F-22: immutable historical archives + explicit revocations.json
  const archiveStats = await verifyImmutableHistoryAndRevocations(publisher, activeVersionsById);

  process.stdout.write(
    `${JSON.stringify(
      {
        ok: true,
        repoId: index.repoId,
        publisherDid: publisher.did,
        kid: publisher.kid,
        fingerprint: publisher.fingerprint,
        indexBytes: indexStat.size,
        validEntries: indexResult.validEntries,
        archivedReleasesVerified: archiveStats.historicalCount,
        revocationsCount: archiveStats.revocationsCount,
      },
      null,
      2
    )}\n`
  );
}

main().catch((err) => {
  fail(err instanceof Error ? err.message : String(err));
});
