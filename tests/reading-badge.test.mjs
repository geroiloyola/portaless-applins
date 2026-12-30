import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import run, { computeReadingBadge, countWords } from "../packages/portaless-reading-badge/index.js";
import { validateUiSurface } from "@portaless/plugin-sdk/ui";

const BADGE_PATH = fileURLToPath(
  new URL("../packages/portaless-reading-badge/index.js", import.meta.url)
);

test("reading-badge: ejecución en contexto simulado del sandbox produce { words, minutes, wordsPerMinute, badge, ui }", () => {
  const body = "Portaless is a sovereign CMS. ".repeat(40); // 5 words x 40 = 200 words
  const res = run({ body });
  assert.equal(typeof res.words, "number");
  assert.equal(typeof res.minutes, "number");
  assert.equal(typeof res.wordsPerMinute, "number");
  assert.equal(typeof res.badge, "string");
  assert.equal(typeof res.ui, "object");
  assert.equal(res.words, 200);
  assert.equal(res.wordsPerMinute, 200);
  assert.equal(res.minutes, 1);
  assert.equal(res.badge, "1 min read");
});

test("reading-badge: retrocompatibilidad exacta de las propiedades previas", () => {
  const res = computeReadingBadge({ text: "one two three", wordsPerMinute: 60, lang: "es" });
  assert.deepEqual(
    { words: res.words, minutes: res.minutes, wordsPerMinute: res.wordsPerMinute, badge: res.badge },
    { words: 3, minutes: 1, wordsPerMinute: 60, badge: "1 min de lectura" }
  );
  assert.equal(countWords(""), 0);
  assert.equal(countWords("  "), 0);
  assert.equal(countWords(42), 0);
  // sin texto: minutes = 1 (comportamiento previo intacto)
  const empty = computeReadingBadge({});
  assert.equal(empty.words, 0);
  assert.equal(empty.minutes, 1);
  assert.equal(empty.badge, "1 min read");
});

test("reading-badge: ui es una UiSurface portaless-ui/v1 válida (validateUiSurface del SDK)", () => {
  const res = computeReadingBadge({ body: "hello world ".repeat(100) });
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

test("reading-badge: ui cubre los 4 idiomas (en, es, zh, pt)", () => {
  const res = computeReadingBadge({ body: "word ".repeat(400) }); // 400 words -> 2 min
  const label = res.ui.blocks[0].label;
  assert.deepEqual(Object.keys(label).sort(), ["en", "es", "pt", "zh"]);
  assert.equal(label.en, "2 min read");
  assert.equal(label.es, "2 min de lectura");
  assert.equal(label.zh, "阅读约 2 分钟");
  assert.equal(label.pt, "2 min de leitura");
});

test("reading-badge: index.js no importa módulos externos (regla de sandbox)", () => {
  const source = readFileSync(BADGE_PATH, "utf8");
  assert.equal(/^\s*import\s/m.test(source), false, "index.js must not import modules");
  assert.equal(/\brequire\s*\(/.test(source), false, "index.js must not require modules");
  assert.equal(/from\s*["'][^"']+["']/.test(source), false, "index.js must not re-export external modules");
});

test("reading-badge: ui no contiene HTML/CSS/JS crudo", () => {
  const res = computeReadingBadge({ body: "hello world" });
  const serialized = JSON.stringify(res.ui);
  assert.equal(/<(form|script|div|style|iframe|img|button)\b|\sstyle\s*=|\son\w+\s*=|javascript:/i.test(serialized), false);
});
