/**
 * Portaless Reading Badge — Reference Applin (zero network egress).
 *
 * Pure, deterministic reading-time estimator and textual badge formatter.
 * Runs inside the Portaless sandbox with only `content:read` capability.
 */

const DEFAULT_WORDS_PER_MINUTE = 200;

export function countWords(text) {
  if (typeof text !== "string") return 0;
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

export function computeReadingBadge(input = {}) {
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

  return {
    words,
    minutes,
    wordsPerMinute: wpm,
    badge: label,
  };
}

export default function run(payload) {
  return computeReadingBadge(payload && typeof payload === "object" ? payload : {});
}
