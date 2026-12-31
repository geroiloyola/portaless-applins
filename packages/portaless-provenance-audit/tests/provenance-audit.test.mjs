import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import { validateManifest, isEngineCompatible } from "@portaless/plugin-sdk";
import { validateUiSurface } from "@portaless/plugin-sdk/ui";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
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
 * Object.prototype).
 */
async function runInSandbox(payload, capabilities, code = indexSource) {
  const calls = { readContent: [], storageRead: [], storageWrite: [], fetchAllowed: 0 };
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
  const factory = vm.runInNewContext(WRAPPER_PREFIX + code + WRAPPER_SUFFIX);
  const completion = factory(payload, console, async () => {
    calls.fetchAllowed += 1;
    throw new Error("egress forbidden");
  }, wrapped);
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
  const dir = mkdtempSync(join(tmpdir(), "provenance-audit-tarball-"));
  execFileSync("tar", ["-xzf", tarball, "-C", dir]);
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

test("manifest.json pasa validateManifest del SDK", () => {
  const res = validateManifest(manifest);
  assert.deepEqual(res.errors, []);
  assert.equal(res.valid, true);
  assert.equal(manifest.id, "portaless-provenance-audit");
  assert.equal(manifest.version, "0.2.1");
  assert.equal(manifest.entry, "index.js");
  assert.equal(manifest.runtime, "javascript");
  assert.deepEqual(
    manifest.requestedCapabilities.map((c) => c.id),
    ["content:read", "storage:read", "storage:write"]
  );
  const ids = manifest.requestedCapabilities.map((c) => c.id);
  assert.equal(ids.includes("network:fetch"), false);
  assert.equal(ids.includes("email:send"), false);
});

test("engines ^2.3.7 compatible con 2.3.7, 2.3.8 y 2.4.0 (y no con 2.3.6 ni 3.0.0)", () => {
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
    truncated: false,
    omitted: 0,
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
    truncated: false,
    omitted: 0,
  });
  const [gone, down, missing] = report.pages;
  assert.deepEqual(gone, { slug: "gone", status: "not_found" });
  assert.deepEqual(missing, { slug: "missing", status: "not_found" });
  assert.equal(down.status, "backend_error");
  assert.equal(down.errorCode, "ECONNREFUSED");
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
  // "bad\u0000slug" se limpia a "badslug" (válido) — debe existir en el mock
  pages["badslug"] = { title: "Cleaned" };
  slugs.splice(2, 0, 42, "", "   ", null, "slug-0", "x".repeat(200), "bad\u0000slug");
  const caps = makeCapabilities(pages);
  const { result: report, calls } = await runInSandbox({ slugs }, caps);

  assert.equal(report.pages.length, 50);
  assert.equal(report.summary.requested, 50);
  assert.equal(report.summary.ok, 50);
  assert.equal(calls.readContent.length, 50);
  const readSlugs = calls.readContent.map((c) => c.slug);
  assert.equal(new Set(readSlugs).size, 50);
  assert.equal(readSlugs.filter((s) => s === "slug-0").length, 1);
  assert.equal(readSlugs.some((s) => s.length > 128), false);
  // el slug con NUL se limpia de caracteres de control
  assert.equal(readSlugs.some((s) => s.includes("\u0000")), false);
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
    truncated: false,
    omitted: 0,
  });
  assert.deepEqual(report.pages, []);

  const { result: report2 } = await runInSandbox({ slugs: "not-an-array" }, caps);
  assert.equal(report2.summary.requested, 0);
  assert.deepEqual(report2.pages, []);
});

test("auditoría: el informe serializado (ui incluido) queda por debajo del presupuesto de 60 KiB en bytes UTF-8", async () => {
  const pages = {};
  const slugs = [];
  for (let i = 0; i < 50; i++) {
    const slug = `slug-${i}`;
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
  const bytes = Buffer.byteLength(serialized, "utf8");
  assert.ok(bytes < 64 * 1024, `report too big: ${bytes} bytes`);
  assert.ok(bytes <= 60 * 1024, `report above internal cap: ${bytes} bytes`);
  assert.equal(Buffer.byteLength(JSON.stringify(calls.storageWrite[0].value), "utf8"), bytes);
  assert.ok(report.pages[0].title.length <= 160);
  assert.ok(report.pages[0].publicationId.length <= 128);
});

// ---------------------------------------------------------------------------
// F-10 / F-11: presupuesto real en bytes UTF-8 y poda visible
// ---------------------------------------------------------------------------

/** Adversarial max-size CJK content: every bounded field at its cap. */
function makeCjkPages(count) {
  const pages = {};
  const slugs = [];
  for (let i = 0; i < count; i++) {
    const slug = "界".repeat(120) + "-" + i; // 122 chars, unique, <= 128
    pages[slug] = {
      title: "界".repeat(160),
      publicationId: "界".repeat(128),
      provenance: { type: "界".repeat(64) },
      apwc: { code: "x", contentHash: "h", previousHash: "p" },
    };
    slugs.push(slug);
  }
  return { pages, slugs };
}

test("F-10: 50 slugs con CJK '界' → Buffer.byteLength(JSON.stringify(report)) <= 65536 siempre", async () => {
  const { pages, slugs } = makeCjkPages(50);
  const caps = makeCapabilities(pages);
  const { result: report, calls } = await runInSandbox({ slugs }, caps);
  const bytes = Buffer.byteLength(JSON.stringify(report), "utf8");
  assert.ok(bytes <= 65536, `report exceeds 64 KiB: ${bytes} bytes`);
  assert.ok(bytes <= 60 * 1024, `report exceeds 60 KiB budget: ${bytes} bytes`);
  // lo persistido es exactamente lo devuelto
  assert.equal(
    Buffer.byteLength(JSON.stringify(calls.storageWrite[0].value), "utf8"),
    bytes
  );
  // con texto multibyte la cuenta UTF-16 subestimaría ~3x: la poda debe
  // haber actuar si hace falta (ver test F-11)
  assert.equal(report.summary.requested, 50);
});

test("F-11: poda por límite de almacenamiento → summary.truncated/omitted + callout warn + UI válida", async () => {
  const { pages, slugs } = makeCjkPages(50);
  const caps = makeCapabilities(pages);
  const { result: report } = await runInSandbox({ slugs }, caps);

  // el contenido CJK adversarial supera el presupuesto → hubo poda
  assert.equal(report.summary.truncated, true);
  assert.ok(report.summary.omitted > 0, "expected omitted > 0");
  assert.equal(report.summary.omitted, report.summary.requested - report.pages.length);
  assert.ok(report.pages.length < 50);

  // callout warn indicando cuántas páginas se omitieron
  const warnCallout = report.ui.blocks.find(
    (b) => b.type === "callout" && b.tone === "warn"
  );
  assert.ok(warnCallout, "expected a warn callout");
  assert.match(warnCallout.body.es, new RegExp(String(report.summary.omitted)));
  assert.deepEqual(Object.keys(warnCallout.body).sort(), ["en", "es", "pt", "zh"]);

  // la superficie sigue validando contra el contrato portaless-ui/v1
  const validation = validateUiSurface(report.ui);
  assert.deepEqual(validation.errors, []);
  assert.equal(validation.valid, true);

  // y el informe podado respeta el presupuesto en bytes reales
  assert.ok(Buffer.byteLength(JSON.stringify(report), "utf8") <= 60 * 1024);
});

test("F-11: sin poda → summary.truncated false, omitted 0 y sin callout warn", async () => {
  const caps = makeCapabilities({ a: { title: "A" }, b: { title: "B" } });
  const { result: report } = await runInSandbox({ slugs: ["a", "b"] }, caps);
  assert.equal(report.summary.truncated, false);
  assert.equal(report.summary.omitted, 0);
  const warnCallouts = report.ui.blocks.filter(
    (b) => b.type === "callout" && b.tone === "warn"
  );
  assert.equal(warnCallouts.length, 0);
  assert.equal(validateUiSurface(report.ui).valid, true);
});

// ---------------------------------------------------------------------------
// portaless-ui/v1 admin surface (v0.2.1)
// ---------------------------------------------------------------------------

test("ui: validateUiSurface del SDK pasa en verde (surface admin, con páginas)", async () => {
  const caps = makeCapabilities({
    a: { title: "A", provenance: { type: "editorial" }, apwc: { code: "c1" } },
    b: { title: "B" },
    gone: null,
  });
  const { result: report } = await runInSandbox({ slugs: ["a", "b", "gone"] }, caps);
  const validation = validateUiSurface(report.ui);
  assert.deepEqual(validation.errors, []);
  assert.equal(validation.valid, true);

  assert.equal(report.ui.schema, "portaless-ui/v1");
  assert.equal(report.ui.surface, "admin");
  assert.equal(report.ui.pluginId, "portaless-provenance-audit");
  const types = report.ui.blocks.map((b) => b.type);
  assert.deepEqual(types, ["heading", "callout", "metrics", "table", "disclosure"]);

  // heading con título y subtítulo honesto en 4 idiomas
  const heading = report.ui.blocks[0];
  assert.equal(heading.level, 2);
  for (const key of ["text", "subtitle"]) {
    assert.deepEqual(Object.keys(heading[key]).sort(), ["en", "es", "pt", "zh"]);
  }
  // callout neutral explicando la honestidad
  const callout = report.ui.blocks[1];
  assert.equal(callout.tone, "neutral");
  assert.match(callout.body.en, /does not verify/i);
  assert.deepEqual(Object.keys(callout.body).sort(), ["en", "es", "pt", "zh"]);
  // metrics: solicitadas, OK, con procedencia, con APWC, errores/no encontradas
  const metrics = report.ui.blocks[2];
  assert.equal(metrics.items.length, 5);
  assert.deepEqual(
    metrics.items.map((i) => i.value),
    ["3", "2", "1", "1", "1"]
  );
  // table: slug, status, provenance, apwc (≤6 cols, ≤100 filas)
  const table = report.ui.blocks[3];
  assert.ok(table.columns.length <= 6);
  assert.ok(table.rows.length <= 100);
  assert.deepEqual(
    table.columns.map((c) => c.key),
    ["slug", "status", "provenance", "apwc"]
  );
  assert.equal(table.rows.length, 3);
  assert.equal(table.rows[0].provenance, "editorial");
  assert.equal(table.rows[0].apwc, true);
  assert.equal(table.rows[1].provenance, "—");
  assert.equal(table.rows[2].status, "not_found");
  // disclosure tier pro con keyValue (auditedAt, schema, verified "false")
  const disclosure = report.ui.blocks[4];
  assert.equal(disclosure.tier, "pro");
  const kv = disclosure.blocks[0];
  assert.equal(kv.type, "keyValue");
  const kvValues = Object.fromEntries(kv.items.map((i) => [i.label.en, i.value]));
  assert.equal(kvValues["Schema"], "portaless-provenance-audit-report/v1");
  assert.equal(kvValues["Verified"], "false");
  assert.match(kvValues["Audited at"], /^\d{4}-/);
});

test("ui: sin slugs emite bloque empty sereno y sigue validando", async () => {
  const caps = makeCapabilities({});
  const { result: report } = await runInSandbox({ slugs: [] }, caps);
  const validation = validateUiSurface(report.ui);
  assert.deepEqual(validation.errors, []);
  assert.equal(validation.valid, true);
  const types = report.ui.blocks.map((b) => b.type);
  assert.deepEqual(types, ["heading", "callout", "metrics", "empty", "disclosure"]);
  const empty = report.ui.blocks[3];
  assert.deepEqual(Object.keys(empty.title).sort(), ["en", "es", "pt", "zh"]);
  assert.deepEqual(Object.keys(empty.body).sort(), ["en", "es", "pt", "zh"]);
});

test("ui: todas las etiquetas localizadas cubren en|es|zh|pt", async () => {
  const caps = makeCapabilities({ a: { title: "A", provenance: { type: "t" }, apwc: { code: "c" } } });
  const { result: report } = await runInSandbox({ slugs: ["a"] }, caps);
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node && typeof node === "object") {
      for (const [key, value] of Object.entries(node)) {
        if (key === "label" || key === "text" || key === "subtitle" || key === "title" || key === "body" || key === "summary" || key === "caption") {
          if (value && typeof value === "object") {
            assert.deepEqual(Object.keys(value).sort(), ["en", "es", "pt", "zh"], `localized ${key}`);
          }
        }
        walk(value);
      }
    }
  };
  walk(report.ui);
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

test("flujo completo: auditar persiste (con ui) y get_last recupera el mismo informe válido", async () => {
  const caps = makeCapabilities({ welcome: { title: "Welcome", provenance: { type: "demo" } } });
  const { result: report } = await runInSandbox({ slugs: ["welcome"] }, caps);
  const { result: cached } = await runInSandbox({ action: "get_last" }, caps);
  assert.equal(cached.cached, true);
  assert.deepEqual(cached.report, report);
  assert.equal(validateUiSurface(cached.report.ui).valid, true);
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
    const caps = makeCapabilities({ hello: { title: "Hello", provenance: { type: "demo" } } });
    const { result } = await runInSandbox({ slugs: ["hello"] }, caps, entryCode);
    assert.equal(result.verified, false);
    assert.equal(result.summary.ok, 1);
    const validation = validateUiSurface(result.ui);
    assert.deepEqual(validation.errors, []);
    assert.equal(validation.valid, true);

    // el manifest empaquetado también valida
    const manifestCheck = validateManifest(packedManifest);
    assert.deepEqual(manifestCheck.errors, []);
    assert.equal(manifestCheck.valid, true);
  } finally {
    cleanup();
  }
});
