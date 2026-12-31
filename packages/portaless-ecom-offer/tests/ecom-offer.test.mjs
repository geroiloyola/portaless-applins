import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import { validateManifest, isEngineCompatible } from "@portaless/plugin-sdk";
import { validateUiSurface } from "@portaless/plugin-sdk/ui";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const PACKAGE_DIR = fileURLToPath(new URL("../", import.meta.url));
const INDEX_PATH = fileURLToPath(new URL("../index.js", import.meta.url));
const MANIFEST_PATH = fileURLToPath(new URL("../manifest.json", import.meta.url));

const indexSource = readFileSync(INDEX_PATH, "utf8");
const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));

// Exact node-isolated-vm wrapper: the entry file is inserted verbatim inside
// (async function(payload, console, fetchAllowed, capabilities) { ... }).
const WRAPPER_PREFIX = "(async function(payload, console, fetchAllowed, capabilities) {\n";
const WRAPPER_SUFFIX = "\n})";

/**
 * Isolated harness mirroring node-isolated-vm: the entry literal runs inside
 * the exact wrapper and is called with the injected globals. Results are
 * JSON-normalized at the boundary (what a host does when serializing sandbox
 * output before validating it — cross-realm objects carry a different
 * Object.prototype). Only the capability methods that actually exist on the
 * provided capabilities object are injected (fail-closed tests rely on this).
 */
async function runInSandbox(payload, capabilities, code = indexSource) {
  const calls = { commerceRead: [], commerceCheckout: [], fetchAllowed: 0 };
  const norm = (value) => JSON.parse(JSON.stringify(value));
  const wrapped = {};
  if (capabilities && typeof capabilities.commerceRead === "function") {
    wrapped.commerceRead = async (args) => {
      calls.commerceRead.push(norm(args));
      return capabilities.commerceRead(args);
    };
  }
  if (capabilities && typeof capabilities.commerceCheckout === "function") {
    wrapped.commerceCheckout = async (args) => {
      calls.commerceCheckout.push(norm(args));
      return capabilities.commerceCheckout(args);
    };
  }
  if (capabilities && capabilities.grantedCapabilities !== undefined) {
    wrapped.grantedCapabilities = capabilities.grantedCapabilities;
  }
  const factory = vm.runInNewContext(WRAPPER_PREFIX + code + WRAPPER_SUFFIX);
  const completion = factory(payload, console, async () => {
    calls.fetchAllowed += 1;
    throw new Error("egress forbidden");
  }, wrapped);
  const result = norm(await completion);
  return { result, calls };
}

/**
 * Mock of the Core M-20B commerce capability backends
 * (capability-backends.ts): commerceRead allowlist { action, slug } and
 * commerceCheckout allowlist { offerSlug, returnPath }.
 */
function makeCommerceCapabilities(behavior = {}) {
  const state = {
    offers: [],
    activeOffersCount: undefined,
    activeEntitlementsByOffer: {},
    offersBySlug: {},
    handoffsBySlug: {},
    listError: null,
    getErrors: {},
    checkoutError: null,
    ...behavior,
  };
  return {
    async commerceRead(args) {
      if (args && args.action === "get_offer") {
        const err = state.getErrors[args.slug];
        if (err) throw err;
        const offer = state.offersBySlug[args.slug];
        if (!offer) {
          const e = new Error("offer not found");
          e.code = "OFFER_NOT_FOUND";
          throw e;
        }
        return { offer };
      }
      if (state.listError) throw state.listError;
      return {
        offers: state.offers,
        activeOffersCount: state.activeOffersCount,
        activeEntitlementsByOffer: state.activeEntitlementsByOffer,
      };
    },
    async commerceCheckout(args) {
      if (state.checkoutError) throw state.checkoutError;
      const handoff = state.handoffsBySlug[args.offerSlug];
      if (!handoff) {
        const e = new Error("offer not found");
        e.code = "OFFER_NOT_FOUND";
        throw e;
      }
      return handoff;
    },
  };
}

const PRO_OFFER = {
  slug: "pro",
  name: "Pro",
  summary: "Pro plan for professionals",
  kind: "subscription",
  displayPrice: "10",
  currency: "USD",
  billingInterval: "month",
  fulfillmentSummary: "Instant digital delivery",
  termsUrl: "https://example.com/terms",
  reviewAndCheckoutUrl: "https://pay.example.com/checkout/pro",
  trustMode: "required",
};

const PRO_HANDOFF = {
  schema: "portaless-commerce-handoff/v1",
  offerSlug: "pro",
  name: "Pro",
  summary: "Pro plan for professionals",
  kind: "subscription",
  displayPrice: "10",
  currency: "USD",
  billingInterval: "month",
  fulfillmentSummary: "Instant digital delivery",
  termsUrl: "https://example.com/terms",
  reviewAndCheckoutUrl: "https://pay.example.com/checkout/pro",
  returnPath: "/admin/plugins/app/?id=portaless-ecom-offer",
  trustMode: "required",
  humanReviewRequired: true,
};

function commerceDisabledError() {
  const err = new Error("commerce_disabled: set ENABLE_COMMERCE=true in Node Mode");
  err.code = "NOT_CONFIGURED";
  err.name = "CapabilityError";
  return err;
}

/** Extracts the published tarball and returns { dir, cleanup }. */
function extractPublishedTarball() {
  const version = manifest.version;
  const tarball = join(
    REPO_ROOT,
    "public",
    "packages",
    manifest.id,
    version,
    `${manifest.id}-${version}.tar.gz`
  );
  const dir = mkdtempSync(join(tmpdir(), "ecom-offer-tarball-"));
  execFileSync("tar", ["-xzf", tarball, "-C", dir]);
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function assertUiValid(ui) {
  const validation = validateUiSurface(ui);
  assert.deepEqual(validation.errors, []);
  assert.equal(validation.valid, true);
}

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

test("manifest.json pasa validateManifest del SDK", () => {
  const res = validateManifest(manifest);
  assert.deepEqual(res.errors, []);
  assert.equal(res.valid, true);
  assert.equal(manifest.id, "portaless-ecom-offer");
  assert.equal(manifest.name, "portaless-ecom-offer");
  assert.equal(manifest.version, "0.1.1");
  assert.equal(manifest.entry, "index.js");
  assert.equal(manifest.runtime, "javascript");
  assert.deepEqual(
    manifest.requestedCapabilities.map((c) => c.id),
    ["commerce:read", "commerce:checkout"]
  );
  const ids = manifest.requestedCapabilities.map((c) => c.id);
  assert.equal(ids.includes("network:fetch"), false);
  assert.equal(ids.includes("email:send"), false);
  assert.equal(ids.some((id) => id.startsWith("storage:")), false);
});

test("engines >=2.4.0 compatible con 2.4.0 y 2.4.1 (y no con 2.3.8)", () => {
  const range = manifest.engines.portaless;
  assert.equal(range, ">=2.4.0");
  assert.equal(isEngineCompatible(range, "2.4.0"), true);
  assert.equal(isEngineCompatible(range, "2.4.1"), true);
  assert.equal(isEngineCompatible(range, "2.3.8"), false);
});

// ---------------------------------------------------------------------------
// Entry hygiene
// ---------------------------------------------------------------------------

test("index.js no contiene sentencias import ni export (contrato de sandbox)", () => {
  assert.equal(/^\s*import\s/m.test(indexSource), false, "no import statements");
  assert.equal(/^\s*export\s/m.test(indexSource), false, "no export statements");
  assert.equal(/\brequire\s*\(/.test(indexSource), false, "no require()");
  assert.equal(/\bfrom\s*["'][^"']+["']/.test(indexSource), false, "no from '...'");
});

// ---------------------------------------------------------------------------
// overview
// ---------------------------------------------------------------------------

test("overview: lista ofertas, conteos exactos, validateUiSurface PASS y 0 egress", async () => {
  const caps = makeCommerceCapabilities({
    offers: [
      PRO_OFFER,
      { slug: "team", name: "Team", kind: "subscription", displayPrice: "29", currency: "USD", billingInterval: "month", trustMode: "optional" },
      { slug: "free", name: "Free", kind: "one_time", trustMode: "none" },
    ],
    activeOffersCount: 3,
    activeEntitlementsByOffer: { pro: 5, team: 2, free: 0 },
  });
  const { result, calls } = await runInSandbox({}, caps);

  assert.equal(result.schema, "portaless-ecom-offer/v1");
  assert.equal(result.commerceEnabled, true);
  assert.deepEqual(result.summary, {
    activeOffers: 3,
    totalActiveEntitlements: 7,
    withTrustLayer: 2,
  });
  assert.equal(result.offers.length, 3);
  assert.equal(result.offers[0].slug, "pro");
  assert.equal(result.offers[0].trustMode, "required");

  // commerceRead llamado exactamente con { action: "list_offers" }
  assert.deepEqual(calls.commerceRead, [{ action: "list_offers" }]);
  assert.equal(calls.commerceCheckout.length, 0);
  assert.equal(calls.fetchAllowed, 0, "egress none: fetchAllowed nunca se llama");

  assertUiValid(result.ui);
  assert.equal(result.ui.schema, "portaless-ui/v1");
  assert.equal(result.ui.surface, "admin");
  assert.equal(result.ui.pluginId, "portaless-ecom-offer");
  assert.deepEqual(
    result.ui.blocks.map((b) => b.type),
    ["heading", "metrics", "table", "disclosure"]
  );

  const metrics = result.ui.blocks[1];
  assert.equal(metrics.items.length, 3);
  assert.deepEqual(metrics.items.map((i) => i.value), ["3", "7", "2"]);

  const table = result.ui.blocks[2];
  assert.ok(table.columns.length <= 6);
  assert.ok(table.rows.length <= 100);
  assert.deepEqual(
    table.columns.map((c) => c.key),
    ["slug", "name", "kind", "price", "trust-mode"]
  );
  assert.equal(table.rows.length, 3);
  assert.equal(table.rows[0].price, "10 USD month");
  assert.equal(table.rows[0]["trust-mode"], "required");
  assert.equal(table.rows[2]["trust-mode"], "none");
  assert.equal(table.rowActions.length, 1);
  assert.equal(table.rowActions[0].actionId, "inspect");
  assert.equal(table.rowActions[0].href, undefined);

  const disclosure = result.ui.blocks[3];
  assert.equal(disclosure.tier, "pro");
  const kv = disclosure.blocks[0];
  assert.equal(kv.type, "keyValue");
  const kvValues = Object.fromEntries(kv.items.map((i) => [i.label.en, i.value]));
  assert.equal(kvValues["Agent catalog"], "/.well-known/portaless-commerce.json");
  assert.equal(kvValues["Core policy"], "gateway-agnostic");
  assert.equal(kvValues["Human review required"], "true");
});

test("overview: sin ofertas emite bloque empty sereno y sigue validando", async () => {
  const caps = makeCommerceCapabilities({ offers: [] });
  const { result } = await runInSandbox({}, caps);
  assert.equal(result.commerceEnabled, true);
  assert.deepEqual(result.summary, {
    activeOffers: 0,
    totalActiveEntitlements: 0,
    withTrustLayer: 0,
  });
  assertUiValid(result.ui);
  assert.deepEqual(
    result.ui.blocks.map((b) => b.type),
    ["heading", "metrics", "empty", "disclosure"]
  );
  const empty = result.ui.blocks[2];
  assert.deepEqual(Object.keys(empty.title).sort(), ["en", "es", "pt", "zh"]);
  assert.deepEqual(Object.keys(empty.body).sort(), ["en", "es", "pt", "zh"]);
});

test("overview: Commerce desactivado (NOT_CONFIGURED) → commerceEnabled false + callout warn + PASS", async () => {
  const caps = makeCommerceCapabilities({ listError: commerceDisabledError() });
  const { result, calls } = await runInSandbox({}, caps);
  assert.equal(result.schema, "portaless-ecom-offer/v1");
  assert.equal(result.commerceEnabled, false);
  assert.equal(result.offers, undefined);
  assert.equal(calls.fetchAllowed, 0);
  assertUiValid(result.ui);
  const callout = result.ui.blocks.find((b) => b.type === "callout");
  assert.equal(callout.tone, "warn");
  for (const locale of ["en", "es", "zh", "pt"]) {
    assert.match(callout.body[locale], /ENABLE_COMMERCE=true/);
  }
});

test("overview: Commerce desactivado (HTTP 501) → commerceEnabled false + callout warn + PASS", async () => {
  const err = new Error("Not Implemented");
  err.statusCode = 501;
  const caps = makeCommerceCapabilities({ listError: err });
  const { result } = await runInSandbox({}, caps);
  assert.equal(result.commerceEnabled, false);
  assertUiValid(result.ui);
  const callout = result.ui.blocks.find((b) => b.type === "callout");
  assert.equal(callout.tone, "warn");
});

test("overview: error de backend no expone mensajes ni stacks (código acotado)", async () => {
  const err = new Error("connect ECONNREFUSED 10.0.0.9:5432 dbpassword=secret");
  err.code = "ECONNREFUSED";
  const caps = makeCommerceCapabilities({ listError: err });
  const { result } = await runInSandbox({}, caps);
  assert.equal(result.error.code, "ECONNREFUSED");
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("10.0.0.9"), false);
  assert.equal(serialized.includes("dbpassword"), false);
  assert.equal(serialized.includes("connect"), false);
  assert.equal("stack" in result, false);
  assertUiValid(result.ui);
});

test("fail-closed: sin métodos commerce inyectados el entry rechaza la ejecución", async () => {
  await assert.rejects(() => runInSandbox({}, {}), /commerce:read y commerce:checkout/);
  await assert.rejects(
    () => runInSandbox({}, { commerceRead: async () => ({ offers: [] }) }),
    /commerce:read y commerce:checkout/
  );
});

// ---------------------------------------------------------------------------
// inspect
// ---------------------------------------------------------------------------

test("inspect: handoff válido — commerceCheckout recibe SOLO { offerSlug, returnPath }", async () => {
  const caps = makeCommerceCapabilities({
    offersBySlug: { pro: PRO_OFFER },
    handoffsBySlug: { pro: PRO_HANDOFF },
  });
  const { result, calls } = await runInSandbox(
    { action: "inspect", slug: "pro", returnPath: "/admin/plugins/app/?id=portaless-ecom-offer" },
    caps
  );

  assert.equal(result.schema, "portaless-ecom-offer/v1");
  assert.equal(result.commerceEnabled, true);
  assert.equal(result.offer.slug, "pro");
  assert.equal(result.handoff.schema, "portaless-commerce-handoff/v1");
  assert.equal(result.handoff.humanReviewRequired, true);

  assert.deepEqual(calls.commerceRead, [{ action: "get_offer", slug: "pro" }]);
  assert.equal(calls.commerceCheckout.length, 1);
  // REGLA DE SECURITY: jamás amount, price, currency ni checkoutUrl.
  assert.deepEqual(Object.keys(calls.commerceCheckout[0]).sort(), ["offerSlug", "returnPath"]);
  assert.deepEqual(calls.commerceCheckout[0], {
    offerSlug: "pro",
    returnPath: "/admin/plugins/app/?id=portaless-ecom-offer",
  });
  assert.equal(calls.fetchAllowed, 0);

  assertUiValid(result.ui);
  assert.deepEqual(
    result.ui.blocks.map((b) => b.type),
    ["heading", "callout", "keyValue", "actions", "disclosure"]
  );
  const callout = result.ui.blocks[1];
  assert.equal(callout.tone, "trust");
  assert.match(callout.body.en, /humanReviewRequired/);

  const actions = result.ui.blocks[3];
  assert.ok(actions.items.length <= 4);
  const hrefs = actions.items.filter((i) => i.href).map((i) => i.href);
  assert.ok(hrefs.length >= 1);
  for (const href of hrefs) {
    assert.match(href, /^https:\/\//);
  }
  assert.equal(actions.items.some((i) => i.actionId === "overview"), true);
  // exactamente uno de actionId/href por item
  for (const item of actions.items) {
    assert.equal(Boolean(item.actionId) !== Boolean(item.href), true);
  }

  const disclosure = result.ui.blocks[4];
  assert.equal(disclosure.tier, "pro");
  const kv = disclosure.blocks[0];
  const kvValues = Object.fromEntries(kv.items.map((i) => [i.label.en, i.value]));
  assert.equal(kvValues["Schema"], "portaless-commerce-handoff/v1");
  assert.equal(kvValues["Return path"], "/admin/plugins/app/?id=portaless-ecom-offer");
});

test("inspect: sin returnPath, commerceCheckout recibe exactamente { offerSlug }", async () => {
  const caps = makeCommerceCapabilities({
    offersBySlug: { pro: PRO_OFFER },
    handoffsBySlug: { pro: PRO_HANDOFF },
  });
  const { result, calls } = await runInSandbox({ action: "inspect", slug: "pro" }, caps);
  assert.deepEqual(calls.commerceCheckout, [{ offerSlug: "pro" }]);
  assert.equal(result.commerceEnabled, true);
  assertUiValid(result.ui);
});

// ---------------------------------------------------------------------------
// F-06: sobre anidado del host { action, params } (applin-app-controller.ts)
// ---------------------------------------------------------------------------

test("F-06: inspect con sobre anidado { action: \"inspect\", params: { slug } } → éxito + PASS", async () => {
  const caps = makeCommerceCapabilities({
    offersBySlug: { pro: PRO_OFFER },
    handoffsBySlug: { pro: PRO_HANDOFF },
  });
  const { result, calls } = await runInSandbox(
    { action: "inspect", params: { slug: "pro" } },
    caps
  );
  assert.equal(result.schema, "portaless-ecom-offer/v1");
  assert.equal(result.commerceEnabled, true);
  assert.equal(result.error, undefined);
  assert.equal(result.offer.slug, "pro");
  assert.equal(result.handoff.humanReviewRequired, true);
  assert.deepEqual(calls.commerceRead, [{ action: "get_offer", slug: "pro" }]);
  assert.deepEqual(calls.commerceCheckout, [{ offerSlug: "pro" }]);
  assertUiValid(result.ui);
});

test("F-06: sobre anidado con returnPath dentro de params → checkout recibe { offerSlug, returnPath }", async () => {
  const caps = makeCommerceCapabilities({
    offersBySlug: { pro: PRO_OFFER },
    handoffsBySlug: { pro: PRO_HANDOFF },
  });
  const { result, calls } = await runInSandbox(
    {
      action: "inspect",
      params: { slug: "pro", returnPath: "/admin/plugins/app/?id=portaless-ecom-offer" },
    },
    caps
  );
  assert.equal(result.commerceEnabled, true);
  assert.deepEqual(calls.commerceCheckout, [
    { offerSlug: "pro", returnPath: "/admin/plugins/app/?id=portaless-ecom-offer" },
  ]);
  assertUiValid(result.ui);
});

test("F-06: sobre anidado sin slug → INVALID_SLUG limpio + PASS", async () => {
  const caps = makeCommerceCapabilities({
    offersBySlug: { pro: PRO_OFFER },
    handoffsBySlug: { pro: PRO_HANDOFF },
  });
  const { result, calls } = await runInSandbox({ action: "inspect", params: {} }, caps);
  assert.equal(result.error.code, "INVALID_SLUG");
  assert.equal(calls.commerceRead.length, 0);
  assertUiValid(result.ui);
});

// ---------------------------------------------------------------------------
// F-12: capacidad denegada → CAPABILITY_DENIED (no BACKEND_ERROR genérico)
// ---------------------------------------------------------------------------

test("F-12: error CAPABILITY_DENIED del backend → código CAPABILITY_DENIED + callout claro + PASS", async () => {
  const err = new Error("capability denied by site policy");
  err.code = "CAPABILITY_DENIED";
  const caps = makeCommerceCapabilities({ getErrors: { pro: err } });
  const { result, calls } = await runInSandbox({ action: "inspect", params: { slug: "pro" } }, caps);
  assert.equal(result.error.code, "CAPABILITY_DENIED");
  assert.equal(calls.commerceCheckout.length, 0);
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("site policy"), false, "no expone el mensaje crudo");
  assertUiValid(result.ui);
  const callout = result.ui.blocks.find((b) => b.type === "callout");
  assert.equal(callout.tone, "warn");
  assert.match(callout.body.es, /no ha concedido las capacidades/);
});

test("F-12: mensaje 'no concedida' → CAPABILITY_DENIED en overview + PASS", async () => {
  const err = new Error("capability commerce:read no concedida al plugin");
  const caps = makeCommerceCapabilities({ listError: err });
  const { result } = await runInSandbox({}, caps);
  assert.equal(result.error.code, "CAPABILITY_DENIED");
  assertUiValid(result.ui);
});

test("F-12: grantedCapabilities sin commerce → CAPABILITY_DENIED fail-closed sin llamar backends", async () => {
  const caps = makeCommerceCapabilities({
    offers: [PRO_OFFER],
    offersBySlug: { pro: PRO_OFFER },
    handoffsBySlug: { pro: PRO_HANDOFF },
  });
  caps.grantedCapabilities = ["content:read"];
  const { result, calls } = await runInSandbox({ action: "inspect", params: { slug: "pro" } }, caps);
  assert.equal(result.error.code, "CAPABILITY_DENIED");
  assert.equal(calls.commerceRead.length, 0);
  assert.equal(calls.commerceCheckout.length, 0);
  assertUiValid(result.ui);
});

test("F-12: grantedCapabilities con commerce concedidas → ejecución normal", async () => {
  const caps = makeCommerceCapabilities({
    offersBySlug: { pro: PRO_OFFER },
    handoffsBySlug: { pro: PRO_HANDOFF },
  });
  caps.grantedCapabilities = { "commerce:read": true, "commerce:checkout": true };
  const { result } = await runInSandbox({ action: "inspect", params: { slug: "pro" } }, caps);
  assert.equal(result.commerceEnabled, true);
  assert.equal(result.offer.slug, "pro");
  assertUiValid(result.ui);
});

test("inspect: slug faltante → INVALID_SLUG limpio, sin llamadas a capabilities, sin stacks", async () => {
  const caps = makeCommerceCapabilities({
    offersBySlug: { pro: PRO_OFFER },
    handoffsBySlug: { pro: PRO_HANDOFF },
  });
  for (const payload of [{ action: "inspect" }, { action: "inspect", slug: "" }, { action: "inspect", slug: 42 }]) {
    const { result, calls } = await runInSandbox(payload, caps);
    assert.equal(result.error.code, "INVALID_SLUG");
    assert.equal(calls.commerceRead.length, 0);
    assert.equal(calls.commerceCheckout.length, 0);
    assert.equal(JSON.stringify(result).includes("stack"), false);
    assertUiValid(result.ui);
  }
});

test("inspect: oferta no encontrada → OFFER_NOT_FOUND + PASS, checkout no llamado", async () => {
  const caps = makeCommerceCapabilities({ offersBySlug: {}, handoffsBySlug: {} });
  const { result, calls } = await runInSandbox({ action: "inspect", slug: "ghost" }, caps);
  assert.equal(result.error.code, "OFFER_NOT_FOUND");
  assert.equal(calls.commerceCheckout.length, 0);
  assertUiValid(result.ui);
});

test("inspect: error de backend en get_offer → código acotado sin mensajes ni stacks", async () => {
  const err = new Error("connect ECONNREFUSED 10.0.0.9:5432 dbpassword=secret");
  err.code = "ECONNREFUSED";
  const caps = makeCommerceCapabilities({ getErrors: { pro: err } });
  const { result } = await runInSandbox({ action: "inspect", slug: "pro" }, caps);
  assert.equal(result.error.code, "ECONNREFUSED");
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("10.0.0.9"), false);
  assert.equal(serialized.includes("dbpassword"), false);
  assertUiValid(result.ui);
});

test("inspect: returnPath inseguro → INVALID_RETURN_PATH y commerceCheckout NO se llama", async () => {
  const caps = makeCommerceCapabilities({
    offersBySlug: { pro: PRO_OFFER },
    handoffsBySlug: { pro: PRO_HANDOFF },
  });
  const badPaths = [
    "//evil.com",
    "https://evil.com/x",
    "/\\evil.com",
    "javascript:alert(1)",
    "http://example.com",
  ];
  for (const returnPath of badPaths) {
    const { result, calls } = await runInSandbox(
      { action: "inspect", slug: "pro", returnPath },
      caps
    );
    assert.equal(result.error.code, "INVALID_RETURN_PATH", `returnPath: ${returnPath}`);
    assert.equal(calls.commerceRead.length, 0, "se valida antes de leer la oferta");
    assert.equal(calls.commerceCheckout.length, 0, "checkout nunca se llama");
    assertUiValid(result.ui);
  }
});

test("inspect: handoff con URLs no-https → hrefs omitidos y validateUiSurface PASS", async () => {
  const unsafeHandoff = {
    ...PRO_HANDOFF,
    reviewAndCheckoutUrl: "http://insecure.example.com/checkout",
    termsUrl: "javascript:alert(1)",
  };
  const caps = makeCommerceCapabilities({
    offersBySlug: { pro: PRO_OFFER },
    handoffsBySlug: { pro: unsafeHandoff },
  });
  const { result } = await runInSandbox({ action: "inspect", slug: "pro" }, caps);
  assert.equal(result.handoff.reviewAndCheckoutUrl, null);
  assert.equal(result.handoff.termsUrl, null);
  assertUiValid(result.ui);
  const actions = result.ui.blocks.find((b) => b.type === "actions");
  const hrefs = actions.items.filter((i) => i.href).map((i) => i.href);
  assert.deepEqual(hrefs, []);
  assert.equal(actions.items.some((i) => i.actionId === "overview"), true);
  const serialized = JSON.stringify(result.ui);
  assert.equal(serialized.includes("http://insecure"), false);
  assert.equal(serialized.includes("javascript:"), false);
});

test("inspect: commerce desactivado en checkout → commerceEnabled false + callout warn + PASS", async () => {
  const caps = makeCommerceCapabilities({
    offersBySlug: { pro: PRO_OFFER },
    checkoutError: commerceDisabledError(),
  });
  const { result } = await runInSandbox({ action: "inspect", slug: "pro" }, caps);
  assert.equal(result.commerceEnabled, false);
  assertUiValid(result.ui);
  const callout = result.ui.blocks.find((b) => b.type === "callout");
  assert.equal(callout.tone, "warn");
});

test("acción desconocida → INVALID_ACTION limpio + PASS", async () => {
  const caps = makeCommerceCapabilities({ offers: [PRO_OFFER] });
  const { result, calls } = await runInSandbox({ action: "delete-everything" }, caps);
  assert.equal(result.error.code, "INVALID_ACTION");
  assert.equal(calls.commerceRead.length, 0);
  assert.equal(calls.commerceCheckout.length, 0);
  assertUiValid(result.ui);
});

// ---------------------------------------------------------------------------
// portaless-ui/v1: idiomas y ausencia de HTML crudo
// ---------------------------------------------------------------------------

test("ui: todas las etiquetas localizadas cubren en|es|zh|pt (overview e inspect)", async () => {
  const caps = makeCommerceCapabilities({
    offers: [PRO_OFFER],
    activeOffersCount: 1,
    activeEntitlementsByOffer: { pro: 3 },
    offersBySlug: { pro: PRO_OFFER },
    handoffsBySlug: { pro: PRO_HANDOFF },
  });
  const { result: overview } = await runInSandbox({}, caps);
  const { result: inspect } = await runInSandbox({ action: "inspect", slug: "pro" }, caps);
  const { result: disabled } = await runInSandbox({}, makeCommerceCapabilities({ listError: commerceDisabledError() }));

  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node && typeof node === "object") {
      for (const [key, value] of Object.entries(node)) {
        if (["label", "text", "subtitle", "title", "body", "summary", "caption"].includes(key)) {
          if (value && typeof value === "object") {
            assert.deepEqual(Object.keys(value).sort(), ["en", "es", "pt", "zh"], `localized ${key}`);
          }
        }
        walk(value);
      }
    }
  };
  walk(overview.ui);
  walk(inspect.ui);
  walk(disabled.ui);
});

test("ui: 0 HTML/CSS/JS crudo en ninguna superficie emitida", async () => {
  const caps = makeCommerceCapabilities({
    offers: [PRO_OFFER],
    activeOffersCount: 1,
    offersBySlug: { pro: PRO_OFFER },
    handoffsBySlug: { pro: PRO_HANDOFF },
  });
  const surfaces = [];
  surfaces.push((await runInSandbox({}, caps)).result.ui);
  surfaces.push((await runInSandbox({ action: "inspect", slug: "pro" }, caps)).result.ui);
  surfaces.push((await runInSandbox({}, makeCommerceCapabilities({ listError: commerceDisabledError() }))).result.ui);
  surfaces.push((await runInSandbox({ action: "inspect" }, caps)).result.ui);

  const rawPatterns = ["<script", "<div", "<form", "<style", "style=", "onerror=", "onclick=", "<iframe", "javascript:"];
  for (const ui of surfaces) {
    const serialized = JSON.stringify(ui).toLowerCase();
    for (const pattern of rawPatterns) {
      assert.equal(serialized.includes(pattern), false, `raw HTML/CSS/JS found: ${pattern}`);
    }
  }
});

// ---------------------------------------------------------------------------
// Principio arquitectónico: 0 pasarelas hardcodeadas
// ---------------------------------------------------------------------------

test("0 referencias a pasarelas de pago en todo el paquete (regex construido por partes)", () => {
  // Construido por partes para que este propio test no autocoincida.
  const parts = ["str" + "ipe", "mercado" + "pago", "lemon" + "squeezy", "pad" + "dle", "pay" + "pal"];
  const gatewayRe = new RegExp(parts.join("|"), "i");

  const files = [];
  const walkDir = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walkDir(full);
      else files.push(full);
    }
  };
  walkDir(PACKAGE_DIR);
  assert.ok(files.length >= 5, "package files found");

  for (const file of files) {
    const content = readFileSync(file, "utf8");
    const match = content.match(gatewayRe);
    assert.equal(match, null, `gateway reference '${match && match[0]}' found in ${file}`);
  }
});

// ---------------------------------------------------------------------------
// Entry real del tarball publicado (wrapper exacto de node-isolated-vm)
// ---------------------------------------------------------------------------

test("el entry real del .tar.gz publicado: 0 import/export y ejecuta bajo el wrapper exacto", async () => {
  const { dir, cleanup } = extractPublishedTarball();
  try {
    const packedManifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
    assert.equal(packedManifest.entry, "index.js");
    const entryCode = readFileSync(join(dir, packedManifest.entry), "utf8");

    // 0 sentencias import / export en el archivo que entra al tarball
    assert.equal(/^\s*import\s/m.test(entryCode), false);
    assert.equal(/^\s*export\s/m.test(entryCode), false);
    assert.equal(/\brequire\s*\(/.test(entryCode), false);

    // ejecución literal bajo el wrapper exacto de node-isolated-vm
    const caps = makeCommerceCapabilities({
      offers: [PRO_OFFER],
      activeOffersCount: 1,
      activeEntitlementsByOffer: { pro: 2 },
      offersBySlug: { pro: PRO_OFFER },
      handoffsBySlug: { pro: PRO_HANDOFF },
    });
    const { result: overview } = await runInSandbox({}, caps, entryCode);
    assert.equal(overview.commerceEnabled, true);
    assert.deepEqual(overview.summary, {
      activeOffers: 1,
      totalActiveEntitlements: 2,
      withTrustLayer: 1,
    });
    assertUiValid(overview.ui);

    const { result: inspect } = await runInSandbox({ action: "inspect", slug: "pro" }, caps, entryCode);
    assert.equal(inspect.handoff.humanReviewRequired, true);
    assertUiValid(inspect.ui);

    // el manifest empaquetado también valida
    const manifestCheck = validateManifest(packedManifest);
    assert.deepEqual(manifestCheck.errors, []);
    assert.equal(manifestCheck.valid, true);
  } finally {
    cleanup();
  }
});
