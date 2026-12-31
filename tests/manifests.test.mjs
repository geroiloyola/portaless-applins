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
