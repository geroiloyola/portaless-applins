/**
 * Portaless Reading Badge — Reference Applin (zero network egress), v1.1.0.
 *
 * SANDBOX ENTRY CONTRACT: this file contains NO import and NO export
 * statements. The Portaless sandbox (node-isolated-vm) wraps this file in
 *   (async function(payload, console, fetchAllowed, capabilities) { ... })
 * and calls it with the injected globals; the top-level `return` below
 * (legal inside that wrapper) yields the action result:
 *   { words, minutes, wordsPerMinute, badge, ui }
 * with the badge/ui labels localized in en | es | zh | pt.
 *
 * Pure, deterministic reading-time estimator and textual badge formatter.
 * Runs inside the Portaless sandbox with only `content:read` capability.
 *
 * Licensed under MIT.
 */
"use strict";

const DEFAULT_WORDS_PER_MINUTE = 200;

function countWords(text) {
  if (typeof text !== "string") return 0;
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

function computeReadingBadge(input) {
  const text = typeof input.body === "string"
    ? input.body
    : typeof input.text === "string"
      ? input.text
      : "";
  const wpm =
    typeof input.wordsPerMinute === "number" &&
    Number.isFinite(input.wordsPerMinute) &&
    input.wordsPerMinute >= 50 &&
    input.wordsPerMinute <= 1000
      ? Math.round(input.wordsPerMinute)
      : DEFAULT_WORDS_PER_MINUTE;

  const words = countWords(text);
  const minutes = words === 0 ? 1 : Math.max(1, Math.ceil(words / wpm));
  const lang = typeof input.lang === "string" ? input.lang.toLowerCase() : "en";

  const label = lang.startsWith("es")
    ? `${minutes} min de lectura`
    : lang.startsWith("pt")
      ? `${minutes} min de leitura`
      : lang.startsWith("zh")
        ? `阅读约 ${minutes} 分钟`
        : `${minutes} min read`;

  // portaless-ui/v1 declarative surface (slot post.meta). Pure JSON, no
  // imports: runs inside the sandbox with only the injected globals.
  const ui = {
    schema: "portaless-ui/v1",
    surface: "slot",
    slot: "post.meta",
    pluginId: "portaless-reading-badge",
    blocks: [
      {
        type: "badge",
        tone: "neutral",
        label: {
          en: `${minutes} min read`,
          es: `${minutes} min de lectura`,
          zh: `阅读约 ${minutes} 分钟`,
          pt: `${minutes} min de leitura`,
        },
      },
    ],
  };

  return {
    words,
    minutes,
    wordsPerMinute: wpm,
    badge: label,
    ui,
  };
}

return computeReadingBadge(
  typeof payload !== "undefined" && payload && typeof payload === "object"
    ? payload
    : {}
);
