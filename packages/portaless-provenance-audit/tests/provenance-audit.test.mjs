import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import { validateManifest, isEngineCompatible } from "@portaless/plugin-sdk";

const INDEX_PATH = fileURLToPath(new URL("../index.js", import.meta.url));
const MANIFEST_PATH = fileURLToPath(new URL("../manifest.json", import.meta.url));

const indexSource = readFileSync(INDEX_PATH, "utf8");

/**
 * Isolated harness: runs index.js in a fresh vm context with injected
 * globals (payload, capabilities, fetchAllowed, console), mirroring the
 * isolated-vm sandbox contract. The script's completion value is a Promise.
 */
async function runInSandbox(payload, capabilities, options = {}) {
  const calls = { readContent: [], storageRead: [], storageWrite: [], fetchAllowed: 0 };
  // Cross-realm normalization: objects created inside the vm context carry a
  // different Object.prototype, so strict deep-equal would reject them.
  // The report and all call args are pure JSON data, so a JSON round-trip at
  // the harness boundary compares structure, not realm.
  const norm = (value) => JSON.parse(JSON.stringify(value));
  const wrapped = {
    async readContent(args) {
      calls.readContent.push(norm(args));
      return capabilities.readContent(args);
    },
    async storageRead(args) {
      calls.storageRead.push(norm(args));
      return capabilities.storageRead(args);
    },
    async storageWrite(args) {
      const normalized = norm(args);
      calls.storageWrite.push(normalized);
      return capabilities.storageWrite(normalized);
    },
  };
  const context = vm.createContext({
    payload,
    capabilities: wrapped,
    fetchAllowed: async () => {
      calls.fetchAllowed += 1;
      throw new Error("egress forbidden");
    },
    console,
  });
  const completion = vm.runInContext(indexSource, context, { timeout: 5000 });
  const result = norm(await completion);
  return { result, calls };
}

function makeCapabilities(pagesBySlug, storedReport = null) {
  const storage = new Map();
  if (storedReport !== null) storage.set("report:last", storedReport);
  return {
    async readContent({ slug }) {
      if (slug === "backend-down") {
        const err = new Error("connect ECONNREFUSED 10.0.0.9:5432");
        err.code = "ECONNREFUSED";
        throw err;
      }
      if (slug === "gone") {
        const err = new Error("page not found");
        err.statusCode = 404;
        throw err;
      }
      const page = pagesBySlug[slug];
      if (!page) {
        const err = new Error("not found");
        err.code = "NOT_FOUND";
        throw err;
      }
      return page;
    },
    async storageRead({ key }) {
      return storage.has(key) ? storage.get(key) : null;
    },
    async storageWrite({ key, value }) {
      storage.set(key, value);
    },
    _storage: storage,
  };
}

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

test("manifest.json pasa validateManifest del SDK", () => {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  const res = validateManifest(manifest);
  assert.deepEqual(res.errors, []);
  assert.equal(res.valid, true);
  assert.equal(manifest.id, "portaless-provenance-audit");
  assert.equal(manifest.version, "0.1.0");
  assert.equal(manifest.entry, "index.js");
  assert.equal(manifest.runtime, "javascript");
  assert.deepEqual(
    manifest.requestedCapabilities.map((c) => c.id),
    ["content:read", "storage:read", "storage:write"]
  );
  // sin capacidades de red: egress none
  const ids = manifest.requestedCapabilities.map((c) => c.id);
  assert.equal(ids.includes("network:fetch"), false);
  assert.equal(ids.includes("email:send"), false);
});

test("engines ^2.3.7 compatible con 2.3.7, 2.3.8 y 2.4.0 (y no con 2.3.6 ni 3.0.0)", () => {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  const range = manifest.engines.portaless;
  assert.equal(range, "^2.3.7");
  assert.equal(isEngineCompatible(range, "2.3.7"), true);
  assert.equal(isEngineCompatible(range, "2.3.8"), true);
  assert.equal(isEngineCompatible(range, "2.4.0"), true);
  assert.equal(isEngineCompatible(range, "2.3.6"), false);
  assert.equal(isEngineCompatible(range, "3.0.0"), false);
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
// Audit mode
// ---------------------------------------------------------------------------

test("auditoría: páginas con y sin procedencia/APWC → verified false siempre y conteos exactos", async () => {
  const caps = makeCapabilities({
    "with-prov": {
      title: "Declared Page",
      publicationId: "pub-1",
      provenance: { type: "editorial-signed" },
      apwc: { code: "apwc-1", contentHash: "abc", previousHash: "def" },
    },
    "no-prov": {
      title: "Plain Page",
      publicationId: "pub-2",
    },
    "apwc-only": {
      title: "APWC Page",
      apwc: { code: "apwc-2" },
    },
  });
  const { result: report, calls } = await runInSandbox(
    { slugs: ["with-prov", "no-prov", "apwc-only"] },
    caps
  );

  assert.equal(report.schema, "portaless-provenance-audit-report/v1");
  assert.equal(report.verified, false);
  assert.match(report.verificationNote, /No verifica firmas/);
  assert.match(report.auditedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.deepEqual(report.summary, {
    requested: 3,
    ok: 3,
    notFound: 0,
    backendErrors: 0,
    withDeclaredProvenance: 1,
    withApwc: 2,
  });
  assert.equal(report.pages.length, 3);

  const [p1, p2, p3] = report.pages;
  assert.deepEqual(p1, {
    slug: "with-prov",
    status: "ok",
    title: "Declared Page",
    publicationId: "pub-1",
    declaredProvenance: "editorial-signed",
    apwcPresent: true,
    hasContentHash: true,
    hasPreviousHash: true,
  });
  assert.equal(p2.declaredProvenance, null);
  assert.equal(p2.apwcPresent, false);
  assert.equal(p2.hasContentHash, false);
  assert.equal(p3.apwcPresent, true);
  assert.equal(p3.hasContentHash, false);
  assert.equal(p3.hasPreviousHash, false);

  // se persiste bajo report:last y fetchAllowed nunca se llama (egress none)
  assert.equal(calls.storageWrite.length, 1);
  assert.equal(calls.storageWrite[0].key, "report:last");
  assert.deepEqual(calls.storageWrite[0].value, report);
  assert.equal(calls.fetchAllowed, 0);
  assert.deepEqual(
    calls.readContent.map((c) => c.slug),
    ["with-prov", "no-prov", "apwc-only"]
  );
});

test("auditoría: distingue not_found de backend_error sin volcar mensajes ni stacks", async () => {
  const caps = makeCapabilities({});
  const { result: report } = await runInSandbox(
    { slugs: ["gone", "backend-down", "missing"] },
    caps
  );
  assert.equal(report.verified, false);
  assert.deepEqual(report.summary, {
    requested: 3,
    ok: 0,
    notFound: 2,
    backendErrors: 1,
    withDeclaredProvenance: 0,
    withApwc: 0,
  });
  const [gone, down, missing] = report.pages;
  assert.deepEqual(gone, { slug: "gone", status: "not_found" });
  assert.deepEqual(missing, { slug: "missing", status: "not_found" });
  assert.equal(down.status, "backend_error");
  assert.equal(down.errorCode, "ECONNREFUSED");
  // ningún mensaje de error ni stack trace en el informe
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes("ECONNREFUSED 10.0.0.9"), false);
  assert.equal(serialized.includes("connect"), false);
  assert.equal("stack" in down, false);
  assert.equal("message" in down, false);
});

test("auditoría: verified es false incluso cuando todas las páginas declaran procedencia y APWC", async () => {
  const pages = {};
  for (let i = 0; i < 5; i++) {
    pages[`p${i}`] = {
      title: `Page ${i}`,
      provenance: { type: "declared" },
      apwc: { code: `c${i}`, contentHash: "h", previousHash: "p" },
    };
  }
  const caps = makeCapabilities(pages);
  const { result: report } = await runInSandbox(
    { slugs: Object.keys(pages) },
    caps
  );
  assert.equal(report.verified, false);
  assert.equal(report.summary.withDeclaredProvenance, 5);
  assert.equal(report.summary.withApwc, 5);
});

test("auditoría: límite duro de 50 slugs (60 entradas → solo 50 procesadas), dedup y filtrado", async () => {
  const pages = {};
  const slugs = [];
  for (let i = 0; i < 60; i++) {
    const slug = `slug-${i}`;
    pages[slug] = { title: `T${i}` };
    slugs.push(slug);
  }
  // entradas inválidas intercaladas: no-string, vacías, duplicados, over-long
  slugs.splice(2, 0, 42, "", "   ", null, "slug-0", "x".repeat(200));
  const caps = makeCapabilities(pages);
  const { result: report, calls } = await runInSandbox({ slugs }, caps);

  assert.equal(report.pages.length, 50);
  assert.equal(report.summary.requested, 50);
  assert.equal(report.summary.ok, 50);
  assert.equal(calls.readContent.length, 50);
  // dedup: slug-0 aparece una sola vez
  const readSlugs = calls.readContent.map((c) => c.slug);
  assert.equal(new Set(readSlugs).size, 50);
  assert.equal(readSlugs.filter((s) => s === "slug-0").length, 1);
  // over-long ignorado
  assert.equal(readSlugs.some((s) => s.length > 128), false);
});

test("auditoría: slugs ausentes o no-array → informe vacío válido (requested 0)", async () => {
  const caps = makeCapabilities({});
  const { result: report } = await runInSandbox({}, caps);
  assert.equal(report.verified, false);
  assert.deepEqual(report.summary, {
    requested: 0,
    ok: 0,
    notFound: 0,
    backendErrors: 0,
    withDeclaredProvenance: 0,
    withApwc: 0,
  });
  assert.deepEqual(report.pages, []);

  const { result: report2 } = await runInSandbox({ slugs: "not-an-array" }, caps);
  assert.equal(report2.summary.requested, 0);
  assert.deepEqual(report2.pages, []);
});

test("auditoría: el informe serializado queda muy por debajo del tope de 64 KiB", async () => {
  const pages = {};
  const slugs = [];
  for (let i = 0; i < 50; i++) {
    const slug = `slug-${i}`;
    // títulos adversariales: largos y con caracteres que inflan el escape JSON
    pages[slug] = {
      title: '"\\\u0001' + "A".repeat(5000),
      publicationId: "B".repeat(5000),
      provenance: { type: "C".repeat(5000) },
      apwc: { code: "x", contentHash: "D".repeat(5000), previousHash: "E".repeat(5000) },
    };
    slugs.push(slug);
  }
  const caps = makeCapabilities(pages);
  const { result: report, calls } = await runInSandbox({ slugs }, caps);
  const serialized = JSON.stringify(report);
  assert.ok(serialized.length < 64 * 1024, `report too big: ${serialized.length}`);
  assert.ok(serialized.length <= 48 * 1024, `report above internal cap: ${serialized.length}`);
  // lo persistido es exactamente lo devuelto
  assert.equal(JSON.stringify(calls.storageWrite[0].value).length, serialized.length);
  // los campos acotados se truncaron
  assert.ok(report.pages[0].title.length <= 160);
  assert.ok(report.pages[0].publicationId.length <= 128);
});

// ---------------------------------------------------------------------------
// Cache mode (get_last)
// ---------------------------------------------------------------------------

test("get_last: lee storageRead('report:last') y devuelve { schema, cached: true, report }", async () => {
  const stored = {
    schema: "portaless-provenance-audit-report/v1",
    verified: false,
    verificationNote: "nota",
    auditedAt: "2026-12-30T00:00:00.000Z",
    summary: { requested: 1, ok: 1, notFound: 0, backendErrors: 0, withDeclaredProvenance: 0, withApwc: 0 },
    pages: [{ slug: "a", status: "ok", title: "A", publicationId: null, declaredProvenance: null, apwcPresent: false, hasContentHash: false, hasPreviousHash: false }],
  };
  const caps = makeCapabilities({}, stored);
  const { result, calls } = await runInSandbox({ action: "get_last" }, caps);
  assert.deepEqual(result, {
    schema: "portaless-provenance-audit-report/v1",
    cached: true,
    report: stored,
  });
  assert.deepEqual(calls.storageRead, [{ key: "report:last" }]);
  assert.equal(calls.storageWrite.length, 0);
  assert.equal(calls.readContent.length, 0);
});

test("get_last: sin informe previo devuelve report: null", async () => {
  const caps = makeCapabilities({});
  const { result } = await runInSandbox({ action: "get_last" }, caps);
  assert.deepEqual(result, {
    schema: "portaless-provenance-audit-report/v1",
    cached: true,
    report: null,
  });
});

test("flujo completo: auditar persiste y get_last recupera el mismo informe", async () => {
  const caps = makeCapabilities({ welcome: { title: "Welcome", provenance: { type: "demo" } } });
  const { result: report } = await runInSandbox({ slugs: ["welcome"] }, caps);
  const { result: cached } = await runInSandbox({ action: "get_last" }, caps);
  assert.equal(cached.cached, true);
  assert.deepEqual(cached.report, report);
});
