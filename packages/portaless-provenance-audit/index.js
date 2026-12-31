/**
 * portaless-provenance-audit — Official Applin (egress: none), v0.1.0.
 *
 * SANDBOX ENTRY CONTRACT: this file contains NO import and NO export
 * statements. The Portaless sandbox (isolated-vm) injects the globals
 * `payload`, `capabilities`, `fetchAllowed` and `console`, evaluates this
 * script, and takes the script's completion value — a Promise — as the
 * action result.
 *
 * Modes:
 *   - payload.action === "get_last": read the cached report from
 *     capabilities.storageRead({ key: "report:last" }) and return
 *     { schema, cached: true, report: stored ?? null }.
 *   - default (audit): normalize payload.slugs (non-empty strings,
 *     deduplicated, hard-capped at 50), read each page via
 *     capabilities.readContent({ slug }), build a
 *     "portaless-provenance-audit-report/v1" report, persist it with
 *     capabilities.storageWrite({ key: "report:last", value: report }) and
 *     return it.
 *
 * HONESTY INVARIANT: `verified` is always false. This Applin summarizes
 * DECLARED metadata only; it does not verify cryptographic signatures,
 * DNS _apw records, or timestamp seals, and it never renders public badges.
 *
 * Licensed under MIT.
 */
"use strict";

const REPORT_SCHEMA = "portaless-provenance-audit-report/v1";
const REPORT_STORAGE_KEY = "report:last";
const MAX_SLUGS = 50;
// Field bounds keep the serialized report well below the 64 KiB per-value
// storage cap; the final trim loop below is the hard guarantee.
const MAX_SLUG_LEN = 128;
const MAX_TITLE_LEN = 160;
const MAX_PUBLICATION_ID_LEN = 128;
const MAX_PROVENANCE_LEN = 64;
const MAX_ERROR_CODE_LEN = 64;
const MAX_REPORT_BYTES = 48 * 1024;

const VERIFICATION_NOTE =
  "Resumen de metadatos declarados en PageStore. No verifica firmas criptográficas, DNS _apw ni sellos temporales.";

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

/** Strips ASCII control characters and truncates to `max` characters. */
function cleanText(value, max) {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, "").trim();
  if (cleaned.length === 0) return null;
  return cleaned.length > max ? cleaned.slice(0, max) : cleaned;
}

/**
 * Normalizes payload.slugs: keeps non-empty strings only, trims them,
 * deduplicates (first occurrence wins), ignores over-long entries, and
 * hard-caps the list at MAX_SLUGS.
 */
function normalizeSlugs(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const slugs = [];
  for (const entry of raw) {
    if (!isNonEmptyString(entry)) continue;
    const slug = entry.trim();
    if (slug.length > MAX_SLUG_LEN) continue;
    if (seen.has(slug)) continue;
    seen.add(slug);
    slugs.push(slug);
    if (slugs.length >= MAX_SLUGS) break;
  }
  return slugs;
}

/** True when the error indicates 404 / not found (vs a backend failure). */
function isNotFoundError(err) {
  if (err && typeof err === "object") {
    const code = err.code ?? err.statusCode ?? err.status;
    if (code === 404 || code === "404" || code === "NOT_FOUND" || code === "not_found") {
      return true;
    }
  }
  const message =
    err && typeof err.message === "string" ? err.message : String(err ?? "");
  return /\b404\b|not[ _-]?found|no encontrado/i.test(message);
}

/**
 * Bounded error code for backend_error entries. Never includes messages,
 * stack traces, or any other error payload that could leak secrets.
 */
function boundedErrorCode(err) {
  if (err && typeof err === "object") {
    const code = err.code ?? err.statusCode ?? err.status;
    if (typeof code === "number" && Number.isFinite(code)) return String(code);
    if (typeof code === "string" && code.length > 0) {
      return code.slice(0, MAX_ERROR_CODE_LEN);
    }
  }
  return "unknown";
}

/** Recomputes summary counts from the pages array (single source of truth). */
function summarizePages(pages, requested) {
  const summary = {
    requested,
    ok: 0,
    notFound: 0,
    backendErrors: 0,
    withDeclaredProvenance: 0,
    withApwc: 0,
  };
  for (const page of pages) {
    if (page.status === "ok") {
      summary.ok += 1;
      if (page.declaredProvenance) summary.withDeclaredProvenance += 1;
      if (page.apwcPresent) summary.withApwc += 1;
    } else if (page.status === "not_found") {
      summary.notFound += 1;
    } else if (page.status === "backend_error") {
      summary.backendErrors += 1;
    }
  }
  return summary;
}

async function auditSlugs(slugs, caps) {
  const pages = [];
  for (const slug of slugs) {
    let page;
    try {
      page = await caps.readContent({ slug });
    } catch (err) {
      if (isNotFoundError(err)) {
        pages.push({ slug, status: "not_found" });
      } else {
        pages.push({ slug, status: "backend_error", errorCode: boundedErrorCode(err) });
      }
      continue;
    }
    if (!page || typeof page !== "object") {
      pages.push({ slug, status: "not_found" });
      continue;
    }
    const provenanceType =
      page.provenance && typeof page.provenance === "object"
        ? cleanText(page.provenance.type, MAX_PROVENANCE_LEN)
        : null;
    const apwc = page.apwc && typeof page.apwc === "object" ? page.apwc : null;
    pages.push({
      slug,
      status: "ok",
      title: cleanText(page.title, MAX_TITLE_LEN),
      publicationId: cleanText(page.publicationId, MAX_PUBLICATION_ID_LEN),
      declaredProvenance: provenanceType,
      apwcPresent: Boolean(apwc && apwc.code),
      hasContentHash: Boolean(apwc && apwc.contentHash),
      hasPreviousHash: Boolean(apwc && apwc.previousHash),
    });
  }
  return pages;
}

async function main() {
  const p =
    typeof payload !== "undefined" && payload && typeof payload === "object"
      ? payload
      : {};
  const caps = typeof capabilities !== "undefined" ? capabilities : {};

  if (p.action === "get_last") {
    const stored = await caps.storageRead({ key: REPORT_STORAGE_KEY });
    return { schema: REPORT_SCHEMA, cached: true, report: stored ?? null };
  }

  const slugs = normalizeSlugs(p.slugs);
  const auditedAt = new Date().toISOString();
  const pages = await auditSlugs(slugs, caps);

  const report = {
    schema: REPORT_SCHEMA,
    verified: false,
    verificationNote: VERIFICATION_NOTE,
    auditedAt,
    summary: summarizePages(pages, slugs.length),
    pages,
  };

  // Hard guarantee: the serialized report stays well below the 64 KiB
  // per-value storage cap, even under adversarial escaping. Trailing pages
  // are dropped deterministically and the summary is recomputed.
  while (
    report.pages.length > 0 &&
    JSON.stringify(report).length > MAX_REPORT_BYTES
  ) {
    report.pages.pop();
    report.summary = summarizePages(report.pages, slugs.length);
  }

  await caps.storageWrite({ key: REPORT_STORAGE_KEY, value: report });
  return report;
}

main();
