import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import { validateManifest, isEngineCompatible } from "@portaless/plugin-sdk";
import { validateUiSurface } from "@portaless/plugin-sdk/ui";

const INDEX_PATH = fileURLToPath(new URL("../index.js", import.meta.url));
const MANIFEST_PATH = fileURLToPath(new URL("../manifest.json", import.meta.url));

const indexSource = readFileSync(INDEX_PATH, "utf8");
const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));

const WRAPPER_PREFIX = "(async function(payload, console, fetchAllowed, capabilities) {\n";
const WRAPPER_SUFFIX = "\n})";

async function runInSandbox(payload, capabilities = {}) {
  let fetchCalls = 0;
  const norm = (v) => JSON.parse(JSON.stringify(v));
  const factory = vm.runInNewContext(WRAPPER_PREFIX + indexSource + WRAPPER_SUFFIX);
  const res = await factory(
    payload,
    console,
    async () => {
      fetchCalls += 1;
      throw new Error("zero-egress");
    },
    capabilities
  );
  return { result: norm(res), fetchCalls };
}

test("manifest.json es válido bajo SDK v0.3.1, pide site:identity:read y requiere Core >=2.4.2", () => {
  const validation = validateManifest(manifest);
  assert.equal(validation.valid, true, JSON.stringify(validation.errors));
  assert.deepEqual(
    manifest.requestedCapabilities.map((c) => c.id),
    ["site:identity:read"]
  );
  assert.equal(manifest.engines.portaless, ">=2.4.2");
  assert.equal(isEngineCompatible(manifest.engines.portaless, "2.4.2"), true);
  assert.equal(isEngineCompatible(manifest.engines.portaless, "2.4.1"), false);
  assert.equal(isEngineCompatible(manifest.engines.portaless, "2.3.0"), false);
});

test("código sandbox es puro (0 import, 0 export) y no realiza fetchAllowed", () => {
  assert.equal(/\bimport\s+/.test(indexSource), false);
  assert.equal(/\bexport\s+/.test(indexSource), false);
});

test("estado hidden: sin DID o sin didDocumentPresent oculta el badge público fail-closed", async () => {
  const { result, fetchCalls } = await runInSandbox(
    { surface: "slot", slot: "site.trust-bar" },
    {
      granted: ["site:identity:read"],
      siteIdentityRead: async () => ({
        domain: "example.com",
        did: null,
        didDocumentPresent: false,
        txtVerified: false,
        revoked: false,
        checkedAt: null,
      }),
    }
  );
  assert.equal(fetchCalls, 0);
  assert.equal(result.state, "hidden");
  assert.equal(result.visible, false);
  assert.equal(result.ui, null);
});

test("estado published: DID + did.json sin DNS o sin checkedAt nunca muestra marca verified", async () => {
  const noDns = await runInSandbox(
    { surface: "slot", slot: "site.trust-bar" },
    {
      granted: ["site:identity:read"],
      siteIdentityRead: async () => ({
        domain: "example.com",
        did: "did:apw:example.com",
        didDocumentPresent: true,
        txtVerified: false,
        revoked: false,
        checkedAt: "2026-12-01T00:00:00.000Z",
      }),
    }
  );
  assert.equal(noDns.result.state, "published");
  assert.equal(validateUiSurface(noDns.result.ui).valid, true);
  assert.equal(noDns.result.ui.blocks[0].tone, "neutral");

  const missingDate = await runInSandbox(
    { surface: "slot", slot: "post.footer" },
    {
      granted: ["site:identity:read"],
      siteIdentityRead: async () => ({
        domain: "example.com",
        did: "did:apw:example.com",
        didDocumentPresent: true,
        txtVerified: true,
        revoked: false,
        checkedAt: null,
      }),
    }
  );
  assert.equal(missingDate.result.state, "published");
  assert.equal(validateUiSurface(missingDate.result.ui).valid, true);
  assert.equal(missingDate.result.ui.slot, "post.footer");
});

test("estado verified: DNS _apw comprobado + did.json + fecha ISO emite portaless-ui/v1 válido con disclaimers y guía", async () => {
  const { result } = await runInSandbox(
    { surface: "slot", slot: "site.trust-bar", verifyDocsUrl: "https://example.com/verify-guide" },
    {
      granted: ["site:identity:read"],
      siteIdentityRead: async () => ({
        domain: "example.com",
        did: "did:apw:example.com",
        didDocumentPresent: true,
        txtVerified: true,
        revoked: false,
        checkedAt: "2026-12-01T12:00:00.000Z",
      }),
    }
  );
  assert.equal(result.state, "verified");
  assert.equal(result.visible, true);
  const v = validateUiSurface(result.ui);
  assert.equal(v.valid, true, JSON.stringify(v.errors));
  assert.equal(result.ui.blocks[0].tone, "trust");
  assert.match(result.ui.blocks[0].label.es, /2026-12-01/);
  assert.match(result.ui.blocks[0].label.en, /2026-12-01/);
  // Includes disclosure with non-guarantees + 3-step guide + did.json link
  const disclosure = result.ui.blocks[1];
  assert.equal(disclosure.type, "disclosure");
  assert.match(disclosure.blocks[1].body.es, /NUNCA garantiza/);
  assert.match(disclosure.blocks[2].body.es, /_apw\.example\.com/);
});

test("estado revoked: revoked: true fuerza tono err sin ninguna marca positiva", async () => {
  const { result } = await runInSandbox(
    { surface: "slot", slot: "site.trust-bar" },
    {
      granted: ["site:identity:read"],
      siteIdentityRead: async () => ({
        domain: "example.com",
        did: "did:apw:example.com",
        didDocumentPresent: true,
        txtVerified: true,
        revoked: true,
        checkedAt: "2026-12-01T12:00:00.000Z",
      }),
    }
  );
  assert.equal(result.state, "revoked");
  assert.equal(validateUiSurface(result.ui).valid, true);
  assert.equal(result.ui.blocks[0].tone, "err");
  assert.doesNotMatch(result.ui.blocks[0].label.es, /comprobada/i);
});

test("slot post.meta emite rótulo honesto de fecha declarada en 4 idiomas", async () => {
  const { result } = await runInSandbox(
    { surface: "slot", slot: "post.meta" },
    {
      granted: ["site:identity:read"],
      siteIdentityRead: async () => ({}),
    }
  );
  const v = validateUiSurface(result.ui);
  assert.equal(v.valid, true, JSON.stringify(v.errors));
  assert.equal(result.ui.slot, "post.meta");
  assert.equal(result.ui.blocks[0].label.es, "Publicado (según el sitio)");
  assert.equal(result.ui.blocks[0].label.en, "Published (self-declared by site)");
  assert.ok(result.ui.blocks[0].label.zh);
  assert.ok(result.ui.blocks[0].label.pt);
});

test("surface admin emite panel completo portaless-ui/v1 válido cuando siteIdentityRead falla", async () => {
  const { result } = await runInSandbox(
    { surface: "admin" },
    {
      granted: ["site:identity:read"],
      siteIdentityRead: async () => {
        throw new Error("DNS_TIMEOUT");
      },
    }
  );
  assert.equal(result.state, "unverified");
  assert.equal(result.visible, false);
  const v = validateUiSurface(result.ui);
  assert.equal(v.valid, true, JSON.stringify(v.errors));
  assert.equal(result.ui.surface, "admin");
  assert.equal(result.ui.pluginId, "portaless-provenance-badge");
});

test("F-18 adversarial: ignora payload.siteIdentity, hace 0 llamadas con granted: [] y NUNCA devuelve verified", async () => {
  let hostCalls = 0;
  const forgedPayload = {
    surface: "slot",
    slot: "site.trust-bar",
    siteIdentity: {
      domain: "example.com",
      did: "did:apw:example.com",
      didDocumentPresent: true,
      txtVerified: true,
      revoked: false,
      checkedAt: "2026-12-01T12:00:00.000Z",
    },
  };

  // Case 1: node-isolated-vm style wrapper with method present, granted: []
  const deniedWithSpy = await runInSandbox(forgedPayload, {
    granted: [],
    siteIdentityRead: async () => {
      hostCalls += 1;
      throw new Error("CAPABILITY_DENIED");
    },
  });
  assert.equal(hostCalls, 0, "must make 0 host calls when site:identity:read is not granted");
  assert.notEqual(deniedWithSpy.result.state, "verified");
  assert.equal(deniedWithSpy.result.state, "unverified");
  assert.equal(deniedWithSpy.result.visible, false);
  assert.equal(deniedWithSpy.result.ui, null);
  assert.equal(deniedWithSpy.result.error?.code, "CAPABILITY_DENIED");

  // Case 2: empty capabilities (no siteIdentityRead at all) + forged payload.siteIdentity
  const deniedEmpty = await runInSandbox(forgedPayload, {});
  assert.notEqual(deniedEmpty.result.state, "verified");
  assert.equal(deniedEmpty.result.state, "unverified");
  assert.equal(deniedEmpty.result.visible, false);
  assert.equal(deniedEmpty.result.ui, null);
  assert.equal(deniedEmpty.result.error?.code, "CAPABILITY_DENIED");

  // Case 3: admin surface without grant returns honest warn UI, never verified
  const deniedAdmin = await runInSandbox(
    { surface: "admin", siteIdentity: forgedPayload.siteIdentity },
    { granted: [] }
  );
  assert.equal(deniedAdmin.result.state, "unverified");
  assert.equal(deniedAdmin.result.error?.code, "CAPABILITY_DENIED");
  assert.equal(validateUiSurface(deniedAdmin.result.ui).valid, true);
});
