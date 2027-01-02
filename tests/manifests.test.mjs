import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { validateManifest } from "@portaless/plugin-sdk";

function loadManifest(rel) {
  return JSON.parse(readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8"));
}

test("validateManifest del SDK v0.3.1 pasa en verde para portaless-reading-badge", () => {
  const manifest = loadManifest("../packages/portaless-reading-badge/manifest.json");
  const res = validateManifest(manifest);
  assert.deepEqual(res.errors, []);
  assert.equal(res.valid, true);
  // contenido mínimo de capabilities intacto: solo content:read
  assert.deepEqual(
    manifest.requestedCapabilities.map((c) => c.id),
    ["content:read"]
  );
});

test("validateManifest del SDK v0.3.1 pasa en verde para portaless-plugin-forms", () => {
  const manifest = loadManifest("../packages/portaless-plugin-forms/manifest.json");
  const res = validateManifest(manifest);
  assert.deepEqual(res.errors, []);
  assert.equal(res.valid, true);
  // capacidades mínimas intactas: storage:read + storage:write, sin permisos nuevos
  assert.deepEqual(
    manifest.requestedCapabilities.map((c) => c.id),
    ["storage:read", "storage:write"]
  );
});

test("validateManifest del SDK v0.3.1 pasa en verde para portaless-provenance-audit", () => {
  const manifest = loadManifest("../packages/portaless-provenance-audit/manifest.json");
  const res = validateManifest(manifest);
  assert.deepEqual(res.errors, []);
  assert.equal(res.valid, true);
  // capacidades declaradas: content:read + storage:read + storage:write, egress none
  assert.deepEqual(
    manifest.requestedCapabilities.map((c) => c.id),
    ["content:read", "storage:read", "storage:write"]
  );
  assert.equal(manifest.engines.portaless, "^2.3.7");
});

test("validateManifest del SDK v0.3.1 pasa en verde para portaless-provenance-badge", () => {
  const manifest = loadManifest("../packages/portaless-provenance-badge/manifest.json");
  const res = validateManifest(manifest);
  assert.deepEqual(res.errors, []);
  assert.equal(res.valid, true);
  // mínimo privilegio con SDK v0.3.1: solo site:identity:read
  assert.deepEqual(
    manifest.requestedCapabilities.map((c) => c.id),
    ["site:identity:read"]
  );
  assert.equal(manifest.engines.portaless, ">=2.4.2");
});

test("validateManifest del SDK v0.3.1 pasa en verde para portaless-ecom-offer", () => {
  const manifest = loadManifest("../packages/portaless-ecom-offer/manifest.json");
  const res = validateManifest(manifest);
  assert.deepEqual(res.errors, []);
  assert.equal(res.valid, true);
  // capacidades declaradas: commerce:read + commerce:checkout, egress none, sin PII
  assert.deepEqual(
    manifest.requestedCapabilities.map((c) => c.id),
    ["commerce:read", "commerce:checkout"]
  );
  assert.equal(manifest.engines.portaless, ">=2.4.0");
});

test("F-22: historical published artifacts remain on disk and are documented in public/revocations.json", () => {
  const revocations = loadManifest("../public/revocations.json");
  assert.equal(revocations.schema, "portaless-applins-revocations/v1");
  assert.ok(Array.isArray(revocations.revocations) && revocations.revocations.length >= 8);

  const requiredHistorical = [
    ["portaless-ecom-offer", "0.1.0"],
    ["portaless-plugin-forms", "0.1.0"],
    ["portaless-plugin-forms", "0.2.0"],
    ["portaless-plugin-forms", "0.2.1"],
    ["portaless-provenance-audit", "0.1.0"],
    ["portaless-provenance-audit", "0.2.0"],
    ["portaless-provenance-badge", "0.1.0"],
    ["portaless-reading-badge", "1.0.0"],
  ];
  for (const [id, version] of requiredHistorical) {
    const rev = revocations.revocations.find((r) => r.id === id && r.version === version);
    assert.ok(rev, `missing revocation entry for ${id}@${version}`);
    assert.ok(typeof rev.supersededBy === "string" && rev.supersededBy !== version);
    // Artifact must exist on disk (no silent 404s)
    const sig = loadManifest(`../public/packages/${id}/${version}/plugin-signature.json`);
    assert.equal(sig.plugin.id, id);
    assert.equal(sig.plugin.version, version);
  }
});
