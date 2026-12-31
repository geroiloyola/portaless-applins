import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import { validateManifest } from "@portaless/plugin-sdk";
import { validateUiSurface } from "@portaless/plugin-sdk/ui";

const REPO_ROOT = fileURLToPath(new URL("../", import.meta.url));
const BADGE_DIR = join(REPO_ROOT, "packages", "portaless-reading-badge");
const BADGE_PATH = join(BADGE_DIR, "index.js");
const MANIFEST_PATH = join(BADGE_DIR, "manifest.json");

const entrySource = readFileSync(BADGE_PATH, "utf8");
const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));

// Exact node-isolated-vm wrapper: the entry file is inserted verbatim inside
// (async function(payload, console, fetchAllowed, capabilities) { ... }).
const WRAPPER_PREFIX = "(async function(payload, console, fetchAllowed, capabilities) {\n";
const WRAPPER_SUFFIX = "\n})";

/**
 * Runs the entry literal inside the exact isolated-vm wrapper and calls it
 * with the injected globals. Results are JSON-normalized at the boundary
 * (what a host does when serializing sandbox output before validating it).
 */
async function runInSandbox(payload, code = entrySource) {
  const norm = (value) => JSON.parse(JSON.stringify(value));
  let fetchCalls = 0;
  const factory = vm.runInNewContext(WRAPPER_PREFIX + code + WRAPPER_SUFFIX);
  const completion = factory(payload, console, async () => {
    fetchCalls += 1;
    throw new Error("egress forbidden");
  }, {});
  const result = norm(await completion);
  return { result, fetchCalls };
}

test("reading-badge: manifest v1.1.0 pasa validateManifest del SDK", () => {
  const res = validateManifest(manifest);
  assert.deepEqual(res.errors, []);
  assert.equal(res.valid, true);
  assert.equal(manifest.id, "portaless-reading-badge");
  assert.equal(manifest.version, "1.1.0");
  assert.equal(manifest.entry, "index.js");
  assert.deepEqual(
    manifest.requestedCapabilities.map((c) => c.id),
    ["content:read"]
  );
});

test("reading-badge: entry sin sentencias import/export (script clásico de sandbox)", () => {
  assert.equal(/^\s*import\s/m.test(entrySource), false, "no import statements");
  assert.equal(/^\s*export\s/m.test(entrySource), false, "no export statements");
  assert.equal(/\brequire\s*\(/.test(entrySource), false, "no require()");
  assert.equal(/\bfrom\s*["'][^"']+["']/.test(entrySource), false, "no from '...'");
});

test("reading-badge: ejecución bajo el wrapper exacto produce { words, minutes, wordsPerMinute, badge, ui }", async () => {
  const body = "Portaless is a sovereign CMS. ".repeat(40); // 5 words x 40 = 200 words
  const { result: res, fetchCalls } = await runInSandbox({ body });
  assert.equal(typeof res.words, "number");
  assert.equal(typeof res.minutes, "number");
  assert.equal(typeof res.wordsPerMinute, "number");
  assert.equal(typeof res.badge, "string");
  assert.equal(typeof res.ui, "object");
  assert.equal(res.words, 200);
  assert.equal(res.wordsPerMinute, 200);
  assert.equal(res.minutes, 1);
  assert.equal(res.badge, "1 min read");
  assert.equal(fetchCalls, 0, "egress none: fetchAllowed nunca se llama");
});

test("reading-badge: retrocompatibilidad exacta de las propiedades previas", async () => {
  const { result: res } = await runInSandbox({ text: "one two three", wordsPerMinute: 60, lang: "es" });
  assert.deepEqual(
    { words: res.words, minutes: res.minutes, wordsPerMinute: res.wordsPerMinute, badge: res.badge },
    { words: 3, minutes: 1, wordsPerMinute: 60, badge: "1 min de lectura" }
  );
  // sin texto: minutes = 1 (comportamiento previo intacto)
  const { result: empty } = await runInSandbox({});
  assert.equal(empty.words, 0);
  assert.equal(empty.minutes, 1);
  assert.equal(empty.badge, "1 min read");
  // payload no-objeto → tratado como {}
  const { result: weird } = await runInSandbox(42);
  assert.equal(weird.words, 0);
  assert.equal(weird.minutes, 1);
});

test("reading-badge: ui es una UiSurface portaless-ui/v1 válida (validateUiSurface del SDK)", async () => {
  const { result: res } = await runInSandbox({ body: "hello world ".repeat(100) });
  const validation = validateUiSurface(res.ui);
  assert.deepEqual(validation.errors, []);
  assert.equal(validation.valid, true);

  assert.equal(res.ui.schema, "portaless-ui/v1");
  assert.equal(res.ui.surface, "slot");
  assert.equal(res.ui.slot, "post.meta");
  assert.equal(res.ui.pluginId, "portaless-reading-badge");
  assert.equal(res.ui.blocks.length, 1);
  assert.equal(res.ui.blocks[0].type, "badge");
  assert.equal(res.ui.blocks[0].tone, "neutral");
});

test("reading-badge: ui cubre los 4 idiomas (en, es, zh, pt)", async () => {
  const { result: res } = await runInSandbox({ body: "word ".repeat(400) }); // 400 words -> 2 min
  const label = res.ui.blocks[0].label;
  assert.deepEqual(Object.keys(label).sort(), ["en", "es", "pt", "zh"]);
  assert.equal(label.en, "2 min read");
  assert.equal(label.es, "2 min de lectura");
  assert.equal(label.zh, "阅读约 2 分钟");
  assert.equal(label.pt, "2 min de leitura");
});

test("reading-badge: ui no contiene HTML/CSS/JS crudo", async () => {
  const { result: res } = await runInSandbox({ body: "hello world" });
  const serialized = JSON.stringify(res.ui);
  assert.equal(/<(form|script|div|style|iframe|img|button)\b|\sstyle\s*=|\son\w+\s*=|javascript:/i.test(serialized), false);
});

test("reading-badge: el entry real del .tar.gz publicado ejecuta bajo el wrapper exacto", async () => {
  const version = manifest.version;
  const tarball = join(
    REPO_ROOT,
    "public",
    "packages",
    manifest.id,
    version,
    `${manifest.id}-${version}.tar.gz`
  );
  const dir = mkdtempSync(join(tmpdir(), "reading-badge-tarball-"));
  try {
    execFileSync("tar", ["-xzf", tarball, "-C", dir]);
    const packedManifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
    assert.equal(packedManifest.entry, "index.js");
    const entryCode = readFileSync(join(dir, packedManifest.entry), "utf8");

    assert.equal(/^\s*import\s/m.test(entryCode), false);
    assert.equal(/^\s*export\s/m.test(entryCode), false);
    assert.equal(/\brequire\s*\(/.test(entryCode), false);

    const { result } = await runInSandbox({ body: "one two three four five" }, entryCode);
    assert.equal(result.words, 5);
    assert.equal(result.minutes, 1);
    assert.equal(result.badge, "1 min read");
    const validation = validateUiSurface(result.ui);
    assert.deepEqual(validation.errors, []);
    assert.equal(validation.valid, true);

    const manifestCheck = validateManifest(packedManifest);
    assert.deepEqual(manifestCheck.errors, []);
    assert.equal(manifestCheck.valid, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
