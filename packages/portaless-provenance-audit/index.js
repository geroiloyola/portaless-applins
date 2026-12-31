/**
 * portaless-provenance-audit — Official Applin (egress: none), v0.2.1.
 *
 * SANDBOX ENTRY CONTRACT: this file contains NO import and NO export
 * statements. The Portaless sandbox (node-isolated-vm) wraps this file in
 *   (async function(payload, console, fetchAllowed, capabilities) { ... })
 * and calls it with the injected globals; the top-level `return` below
 * (legal inside that wrapper) yields the action result — a Promise.
 *
 * Modes:
 *   - payload.action === "get_last": read the cached report from
 *     capabilities.storageRead({ key: "report:last" }) and return
 *     { schema, cached: true, report: stored ?? null }.
 *   - default (audit): normalize payload.slugs (non-empty strings,
 *     deduplicated, hard-capped at 50), read each page via
 *     capabilities.readContent({ slug }), build a
 *     "portaless-provenance-audit-report/v1" report (now including a
 *     portaless-ui/v1 admin `ui` surface), persist it with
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
// F-10: real UTF-8 byte budget for the serialized report (ui included).
// 60 KiB keeps a safe margin under the 64 KiB per-value cap of
// PluginStorageStore; the trim loop below is the hard guarantee.
const MAX_REPORT_BYTES = 60 * 1024;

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
 * F-10: real UTF-8 byte length of a string. Uses TextEncoder when the
 * host provides it, with a pure-JS codepoint/surrogate fallback so the
 * guarantee never depends on external globals (JSON.stringify(...).length
 * counts UTF-16 code units and underestimates multibyte text ~3x).
 * Lone surrogates are counted as U+FFFD (3 bytes), matching both
 * TextEncoder and well-formed JSON.stringify escaping.
 */
function utf8ByteLength(str) {
  if (typeof TextEncoder === "function") {
    try {
      return new TextEncoder().encode(str).length;
    } catch (_err) {
      // Fall through to the pure implementation.
    }
  }
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      // BMP codepoint or lone surrogate (encoded as U+FFFD, 3 bytes).
      bytes += 3;
    }
  }
  return bytes;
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
    // Strip control chars so slugs are safe as UI table cells (no NUL bytes).
    const slug = entry.replace(/[\u0000-\u001F\u007F]/g, "").trim();
    if (slug.length === 0 || slug.length > MAX_SLUG_LEN) continue;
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
    // F-11: storage-limit pruning is surfaced in the summary.
    truncated: pages.length < requested,
    omitted: requested - pages.length,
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

/** Localized text in the 4 portaless-ui/v1 locales (en, es, zh, pt). */
function L(en, es, zh, pt) {
  return { en, es, zh, pt };
}

/**
 * Builds the portaless-ui/v1 admin surface for the audit report.
 * Column keys use SDK-safe identifiers (lowercase): the spec concepts
 * `declaredProvenance` / `apwcPresent` map to `provenance` / `apwc`.
 */
function buildReportUi(report) {
  const s = report.summary;
  const errorCount = s.notFound + s.backendErrors;
  const blocks = [
    {
      type: "heading",
      level: 2,
      text: L("Provenance audit", "Auditoría de procedencia", "来源审计", "Auditoria de proveniência"),
      subtitle: L(
        "Declared metadata summary — no signature or DNS verification",
        "Resumen de metadatos declarados — no verifica firmas ni DNS",
        "声明元数据摘要——不验证签名或 DNS",
        "Resumo de metadados declarados — não verifica assinaturas nem DNS"
      ),
    },
    {
      type: "callout",
      tone: "neutral",
      title: L("Honesty note", "Nota de honestidad", "诚实说明", "Nota de honestidade"),
      body: L(
        "Summarizes declared PageStore metadata only. Does not verify cryptographic signatures, DNS _apw records, or timestamp seals. verified is always false.",
        "Resume solo metadatos declarados de PageStore. No verifica firmas criptográficas, registros DNS _apw ni sellos temporales. verified es siempre false.",
        "仅汇总 PageStore 声明的元数据。不验证加密签名、DNS _apw 记录或时间戳密封。verified 始终为 false。",
        "Resume apenas metadados declarados do PageStore. Não verifica assinaturas criptográficas, registros DNS _apw nem selos temporais. verified é sempre false."
      ),
    },
    {
      type: "metrics",
      items: [
        { label: L("Requested", "Solicitadas", "已请求", "Solicitadas"), value: String(s.requested), tone: "neutral" },
        { label: L("OK", "OK", "正常", "OK"), value: String(s.ok), tone: "ok" },
        {
          label: L("With declared provenance", "Con procedencia declarada", "声明来源", "Com proveniência declarada"),
          value: String(s.withDeclaredProvenance),
          tone: "trust",
        },
        { label: L("With APWC", "Con APWC", "含 APWC", "Com APWC"), value: String(s.withApwc), tone: "ok" },
        {
          label: L("Errors / not found", "Errores / no encontradas", "错误/未找到", "Erros / não encontradas"),
          value: String(errorCount),
          tone: errorCount > 0 ? "warn" : "neutral",
        },
      ],
    },
  ];

  // F-11: warn callout when the storage limit forced page pruning.
  if (s.truncated) {
    blocks.push({
      type: "callout",
      tone: "warn",
      title: L("Report truncated", "Informe truncado", "报告已截断", "Relatório truncado"),
      body: L(
        "Storage limit reached: " + s.omitted + " page(s) were omitted from this report.",
        "Límite de almacenamiento alcanzado: se omitieron " + s.omitted + " página(s) de este informe.",
        "已达到存储限制：本报告省略了 " + s.omitted + " 页。",
        "Limite de armazenamento atingido: " + s.omitted + " página(s) foram omitidas deste relatório."
      ),
    });
  }

  if (report.pages.length === 0) {
    blocks.push({
      type: "empty",
      title: L("No pages audited", "Sin páginas auditadas", "暂无审计页面", "Sem páginas auditadas"),
      body: L(
        "Provide slugs in the payload to run a provenance audit.",
        "Indica slugs en el payload para ejecutar una auditoría de procedencia.",
        "在 payload 中提供 slug 以运行来源审计。",
        "Indique slugs no payload para executar uma auditoria de proveniência."
      ),
    });
  } else {
    blocks.push({
      type: "table",
      caption: L("Audited pages", "Páginas auditadas", "已审计页面", "Páginas auditadas"),
      columns: [
        { key: "slug", label: L("Slug", "Slug", "Slug", "Slug") },
        { key: "status", label: L("Status", "Estado", "状态", "Estado") },
        {
          key: "provenance",
          label: L("Declared provenance", "Procedencia declarada", "声明来源", "Procedência declarada"),
        },
        { key: "apwc", label: L("APWC present", "APWC presente", "存在 APWC", "APWC presente") },
      ],
      rows: report.pages.map((page) => ({
        slug: page.slug,
        status: page.status,
        provenance: page.status === "ok" ? (page.declaredProvenance ?? "—") : "—",
        apwc: page.status === "ok" ? Boolean(page.apwcPresent) : false,
      })),
    });
  }

  blocks.push({
    type: "disclosure",
    summary: L("Report details", "Detalles del informe", "报告详情", "Detalhes do relatório"),
    tier: "pro",
    blocks: [
      {
        type: "keyValue",
        items: [
          { label: L("Audited at", "Auditado el", "审计时间", "Auditado em"), value: report.auditedAt, mono: true },
          { label: L("Schema", "Esquema", "模式", "Esquema"), value: REPORT_SCHEMA, mono: true },
          { label: L("Verified", "Verificado", "已验证", "Verificado"), value: "false", mono: true },
        ],
      },
    ],
  });

  return {
    schema: "portaless-ui/v1",
    surface: "admin",
    pluginId: "portaless-provenance-audit",
    title: L("Provenance audit", "Auditoría de procedencia", "来源审计", "Auditoria de proveniência"),
    blocks,
  };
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
  report.ui = buildReportUi(report);

  // Hard guarantee (F-10): the serialized report (ui included) stays within
  // the 60 KiB UTF-8 byte budget — a safe margin under the 64 KiB per-value
  // storage cap — even under adversarial multibyte text. Trailing pages are
  // dropped deterministically; summary and ui are recomputed (F-11 surfaces
  // the pruning as summary.truncated/omitted plus a warn callout).
  while (
    report.pages.length > 0 &&
    utf8ByteLength(JSON.stringify(report)) > MAX_REPORT_BYTES
  ) {
    report.pages.pop();
    report.summary = summarizePages(report.pages, slugs.length);
    report.ui = buildReportUi(report);
  }

  await caps.storageWrite({ key: REPORT_STORAGE_KEY, value: report });
  return report;
}

return main();
