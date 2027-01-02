/**
 * portaless-provenance-badge — Third-party MIT Applin (egress: none), v0.1.1.
 *
 * SANDBOX ENTRY CONTRACT: zero `import` and zero `export` statements. The
 * Portaless sandbox (node-isolated-vm) wraps this file inside:
 *   (async function(payload, console, fetchAllowed, capabilities) { ... })
 *
 * Responsibilities (kept strictly OUT of Portaless Core):
 * - Evaluate the site's public identity snapshot into 4 honest states:
 *     hidden | published | verified | revoked
 * - Render declarative `portaless-ui/v1` surfaces:
 *     1) `surface: "slot"` (`slot: "site.trust-bar" | "post.footer"`) with
 *        Layer 1 compact badge + Layer 2 `<details>` disclosure ("Cómo comprobarlo",
 *        explicit non-guarantees, DNS `_apw.<domain>` verification steps, and
 *        secondary `/.well-known/did.json` link — 0 client JS).
 *     2) `surface: "slot"` (`slot: "post.meta"`) for honest self-declared `pubDate`
 *        labeling ("Publicado (según el sitio)" / "Published (self-declared by site)").
 *     3) `surface: "admin"` for `/admin/plugins/app/?id=portaless-provenance-badge`.
 *
 * CRYPTOGRAPHIC HONESTY INVARIANTS:
 * - Never claims content truth, AI authorship detection, or content integrity.
 * - Never treats the APWC checksum as proof of site identity or truth.
 * - Fail-closed: missing DID, missing `did.json`, DNS/network errors, missing
 *   check timestamp, or `revoked: true` NEVER yield a positive `verified` mark.
 *
 * Licensed under MIT.
 */
"use strict";

const PLUGIN_ID = "portaless-provenance-badge";
const REPORT_SCHEMA = "portaless-provenance-badge/v1";
const ALLOWED_PUBLIC_SLOTS = new Set(["site.trust-bar", "post.footer", "post.meta"]);

function L(en, es, zh, pt) {
  return { en, es, zh, pt };
}

function cleanStr(value, maxLen) {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!cleaned) return null;
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

function isValidDid(did) {
  const s = cleanStr(did, 256);
  if (!s) return false;
  return /^(did:apw|did:web|did:key):[^\s]+$/.test(s);
}

function extractDomainFromDid(did) {
  if (typeof did !== "string" || !did.startsWith("did:apw:")) return null;
  const host = did.slice("did:apw:".length).split(":")[0];
  return host && /^[a-z0-9.-]+$/i.test(host) && host.includes(".") ? host.toLowerCase() : null;
}

function parseIsoDate(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

function formatDay(iso) {
  return iso.slice(0, 10);
}

function isSafeDocsHref(value) {
  if (typeof value !== "string") return false;
  if (value.startsWith("/") && !value.startsWith("//") && !value.includes("\\")) return true;
  if (/^https:\/\//i.test(value)) {
    try {
      const u = new URL(value);
      return u.protocol === "https:" && !u.username && !u.password && Boolean(u.hostname);
    } catch {
      return false;
    }
  }
  return false;
}

function normalizeSnapshot(raw) {
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const did = isValidDid(obj.did) ? obj.did.trim() : null;
  const domain = cleanStr(obj.domain, 253) || extractDomainFromDid(did);
  const didDocumentPresent = Boolean(obj.didDocumentPresent);
  const txtVerified = Boolean(obj.txtVerified);
  const revoked = Boolean(obj.revoked);
  const checkedAt = parseIsoDate(obj.checkedAt);
  const didDocumentUrl = cleanStr(obj.didDocumentUrl, 512) || "/.well-known/did.json";
  return {
    did,
    domain,
    didDocumentPresent,
    txtVerified,
    revoked,
    checkedAt,
    didDocumentUrl: isSafeDocsHref(didDocumentUrl) ? didDocumentUrl : "/.well-known/did.json",
  };
}

function evaluateBadgeState(snapshot) {
  if (!snapshot.did || !snapshot.didDocumentPresent) {
    return "hidden";
  }
  if (snapshot.revoked) {
    return "revoked";
  }
  if (snapshot.txtVerified && snapshot.checkedAt) {
    return "verified";
  }
  return "published";
}

function buildStateCopy(state, snapshot) {
  const domainText = snapshot.domain || "dominio";
  const domainEn = snapshot.domain || "domain";
  const day = snapshot.checkedAt ? formatDay(snapshot.checkedAt) : null;

  if (state === "revoked") {
    return {
      tone: "err",
      badgeLabel: L(
        "Site cryptographic identity revoked — do not trust",
        "Identidad criptográfica revocada — no confiar",
        "站点加密身份已吊销——请勿信任",
        "Identidade criptográfica revogada — não confiar"
      ),
      title: L(
        "Revoked cryptographic identity",
        "Identidad criptográfica revocada",
        "已吊销的加密身份",
        "Identidade criptográfica revogada"
      ),
      summaryBody: L(
        "This site's did.json declares revoked: true. Treat signatures bound to this DID as invalid until the operator publishes a rotated identity.",
        "El did.json de este sitio declara revoked: true. No confíes en firmas ligadas a este DID hasta que el operador publique una identidad rotada.",
        "此站点的 did.json 声明 revoked: true。在站长发布轮换后的新身份前，请勿信任该 DID。",
        "O did.json deste site declara revoked: true. Não confie em assinaturas ligadas a este DID até que o operador publique uma identidade rotacionada."
      ),
    };
  }

  if (state === "verified") {
    return {
      tone: "trust",
      badgeLabel: L(
        `Domain identity verified (${day})`,
        `Identidad del dominio comprobada (${day})`,
        `域名身份已校验（${day}）`,
        `Identidade do domínio verificada (${day})`
      ),
      title: L(
        `Domain cryptographic identity checked (${day})`,
        `Identidad criptográfica del dominio comprobada el ${day}`,
        `已校验域名加密身份（${day}）`,
        `Identidade criptográfica do domínio verificada em ${day}`
      ),
      summaryBody: L(
        `The domain ${domainEn} publishes a did:apw key matching the _apw.${domainEn} DNS TXT record as of ${day}. In static builds, this check reflects the last build date.`,
        `El dominio ${domainText} publica una clave did:apw coherente con el registro DNS TXT _apw.${domainText} a fecha ${day}. En builds estáticos esta fecha refleja la última comprobación.`,
        `域名 ${domainEn} 发布了与 DNS TXT 记录 _apw.${domainEn} 一致的 did:apw 公钥（检查日期 ${day}）。静态构建中此日期反映上次构建校验时间。`,
        `O domínio ${domainText} publica uma chave did:apw consistente com o registro DNS TXT _apw.${domainText} em ${day}. Em builds estáticos esta data reflete a última verificação.`
      ),
    };
  }

  return {
    tone: "neutral",
    badgeLabel: L(
      "Site identity declared (DNS not verified)",
      "Identidad del sitio declarada (DNS sin comprobar)",
      "已声明站点身份（DNS 未校验）",
      "Identidade do site declarada (DNS não verificado)"
    ),
    title: L(
      "Self-declared site identity (not yet DNS-verified)",
      "Identidad declarada por el sitio (DNS pendiente de comprobar)",
      "站点自声明身份（DNS 尚未校验）",
      "Identidade declarada pelo site (DNS pendente)"
    ),
    summaryBody: L(
      `This site publishes a did.json document, but DNS _apw.${domainEn} verification did not succeed or is not available. Treat this strictly as a self-declared claim.`,
      `Este sitio publica un documento did.json, pero la comprobación contra el registro DNS _apw.${domainText} no pasó o no estuvo disponible. Trátalo solo como una declaración del propio sitio.`,
      `此站点发布了 did.json，但未通过或无法完成 _apw.${domainEn} DNS 校验。请仅将其视为站点自声明信息。`,
      `Este site publica um documento did.json, mas a verificação via DNS _apw.${domainText} não passou ou não está disponível. Trate-o apenas como declaração do próprio site.`
    ),
  };
}

function buildDisclaimersAndGuideBlocks(snapshot, verifyDocsUrl) {
  const domainText = snapshot.domain || "<domain>";
  const actions = [
    {
      label: L(
        "Technical DID document (did.json)",
        "Documento DID técnico (did.json)",
        "技术 DID 文档 (did.json)",
        "Documento DID técnico (did.json)"
      ),
      variant: "ghost",
      href: "/.well-known/did.json",
    },
  ];
  if (verifyDocsUrl && isSafeDocsHref(verifyDocsUrl)) {
    actions.unshift({
      label: L(
        "Full verification guide",
        "Guía completa de comprobación",
        "完整验证指南",
        "Guia completo de verificação"
      ),
      variant: "ghost",
      href: verifyDocsUrl,
    });
  }

  return [
    {
      type: "callout",
      tone: "warn",
      title: L(
        "What this badge does NOT guarantee",
        "Qué NO garantiza esta insignia",
        "此徽章不保证的内容",
        "O que este selo NÃO garante"
      ),
      body: L(
        "It NEVER verifies whether the article text is true, accurate, safe, or written by a human vs AI. The APWC checksum button only checks text formatting/integrity against a self-published code.",
        "NUNCA garantiza que el texto sea verdadero, seguro o escrito por una persona en lugar de una IA. El botón de checksum APWC solo comprueba el formato/integridad frente a un código autopublicado.",
        "从不保证文章内容真实、准确、安全或非 AI 生成。APWC 校验按钮仅核对自发布代码的一致性。",
        "NUNCA garante que o texto seja verdadeiro, seguro ou escrito por uma pessoa em vez de IA. O botão de checksum APWC verifica apenas a integridade contra um código autopublicado."
      ),
    },
    {
      type: "callout",
      tone: "neutral",
      title: L(
        "How to verify independently (3 steps)",
        "Cómo comprobarlo por tu cuenta (3 pasos)",
        "如何独立验证（3 步）",
        "Como verificar de forma independente (3 passos)"
      ),
      body: L(
        `1) Query DNS TXT for _apw.${domainText}. 2) Compare the published key thumbprint against /.well-known/did.json. 3) Confirm revoked is not true.`,
        `1) Consulta el registro DNS TXT _apw.${domainText}. 2) Compara la huella de clave publicada con /.well-known/did.json. 3) Confirma que revoked no sea true.`,
        `1) 查询 DNS TXT 记录 _apw.${domainText}。2) 将公钥指纹与 /.well-known/did.json 比对。3) 确认 revoked 不为 true。`,
        `1) Consulte o registro DNS TXT _apw.${domainText}. 2) Compare a impressão digital da chave com /.well-known/did.json. 3) Confirme que revoked não é true.`
      ),
    },
    {
      type: "keyValue",
      items: [
        {
          label: L("Site DID", "DID del sitio", "站点 DID", "DID do site"),
          value: snapshot.did || "—",
          mono: true,
        },
        {
          label: L("Domain", "Dominio", "域名", "Domínio"),
          value: snapshot.domain || "—",
          mono: true,
        },
        {
          label: L("Last checked", "Última comprobación", "上次校验", "Última verificação"),
          value: snapshot.checkedAt || "—",
          mono: true,
        },
      ],
    },
    {
      type: "actions",
      items: actions,
    },
  ];
}

function buildPublicSlotUi(slotId, state, snapshot, verifyDocsUrl) {
  if (slotId === "post.meta") {
    return {
      schema: "portaless-ui/v1",
      surface: "slot",
      slot: "post.meta",
      pluginId: PLUGIN_ID,
      blocks: [
        {
          type: "badge",
          tone: "neutral",
          label: L(
            "Published (self-declared by site)",
            "Publicado (según el sitio)",
            "发布日期（站点自声明）",
            "Publicado (declarado pelo site)"
          ),
        },
      ],
    };
  }

  if (state === "hidden" || state === "unverified") {
    return null;
  }

  const copy = buildStateCopy(state, snapshot);
  return {
    schema: "portaless-ui/v1",
    surface: "slot",
    slot: slotId,
    pluginId: PLUGIN_ID,
    blocks: [
      {
        type: "badge",
        tone: copy.tone,
        label: copy.badgeLabel,
      },
      {
        type: "disclosure",
        summary: L(
          "Site identity & how to verify",
          "Identidad del sitio y cómo comprobarlo",
          "站点身份与验证方式",
          "Identidade do site e como verificar"
        ),
        blocks: [
          {
            type: "callout",
            tone: copy.tone,
            title: copy.title,
            body: copy.summaryBody,
          },
          ...buildDisclaimersAndGuideBlocks(snapshot, verifyDocsUrl),
        ],
      },
    ],
  };
}

function buildAdminUi(state, snapshot, verifyDocsUrl, errorCode) {
  const copy =
    state === "unverified"
      ? {
          tone: "warn",
          badgeLabel: L(
            "Site identity unverified (permission or check unavailable)",
            "Identidad no verificada (permiso o comprobación no disponible)",
            "站点身份未验证（缺少权限或检查不可用）",
            "Identidade não verificada (permissão ou verificação indisponível)"
          ),
          title:
            errorCode === "CAPABILITY_DENIED"
              ? L(
                  'Grant "site:identity:read" in Permissions Center',
                  'Concede "site:identity:read" en el Centro de Permisos',
                  '请在权限中心授予 "site:identity:read"',
                  'Conceda "site:identity:read" na Central de Permissões'
                )
              : L(
                  "Site identity check failed (fail-closed)",
                  "La comprobación de identidad falló (fail-closed)",
                  "站点身份检查失败（默认拒绝）",
                  "Falha na verificação de identidade (fail-closed)"
                ),
          summaryBody:
            errorCode === "CAPABILITY_DENIED"
              ? L(
                  'This Applin only trusts snapshots returned by the host capability "site:identity:read". Without that grant, the badge remains unverified and hidden.',
                  'Esta Applin solo confía en snapshots devueltos por la capacidad "site:identity:read" del host. Sin ese permiso, la insignia permanece sin verificar y oculta.',
                  '此 Applin 仅信任宿主能力 "site:identity:read" 返回的快照。未授予该权限时，徽章保持未验证并隐藏。',
                  'Este Applin confia apenas em snapshots retornados pela capacidade "site:identity:read" do host. Sem essa permissão, o selo permanece não verificado e oculto.'
                )
              : L(
                  "The host identity snapshot could not be read. The public badge stays hidden (fail-closed) and never claims verified status.",
                  "No se pudo leer el snapshot de identidad del host. La insignia pública permanece oculta (fail-closed) y nunca afirma estado verificado.",
                  "无法读取宿主身份快照。公共徽章保持隐藏，绝不声称已验证。",
                  "Não foi possível ler o snapshot de identidade do host. O selo público permanece oculto (fail-closed) e nunca declara verificado."
                ),
        }
      : state === "hidden"
        ? {
            tone: "neutral",
            badgeLabel: L(
              "No public site identity configured",
              "Sin identidad pública configurada",
              "未配置公共站点身份",
              "Nenhuma identidade pública configurada"
            ),
            title: L(
              "Configure did:apw + did.json first",
              "Configura primero did:apw + did.json",
              "请先配置 did:apw 与 did.json",
              "Configure primeiro did:apw + did.json"
            ),
            summaryBody: L(
              "The public badge stays hidden (fail-closed) until the site has a valid DID and publishes /.well-known/did.json.",
              "La insignia pública permanece oculta (fail-closed) hasta que el sitio tenga un DID válido y publique /.well-known/did.json.",
              "在站点配置有效 DID 并发布 /.well-known/did.json 之前，公共徽章将保持隐藏。",
              "O selo público permanece oculto (fail-closed) até que o site tenha um DID válido e publique /.well-known/did.json."
            ),
          }
        : buildStateCopy(state, snapshot);

  const guideBlocks =
    state === "hidden" || state === "unverified"
      ? []
      : [
          {
            type: "disclosure",
            summary: L(
              "Verification guide & non-guarantees",
              "Guía de comprobación y qué NO garantiza",
              "验证指南与免责说明",
              "Guia de verificação e não garantias"
            ),
            blocks: buildDisclaimersAndGuideBlocks(snapshot, verifyDocsUrl),
          },
        ];

  return {
    schema: "portaless-ui/v1",
    surface: "admin",
    pluginId: PLUGIN_ID,
    title: L(
      "Provenance Badge",
      "Insignia de procedencia",
      "来源徽章",
      "Selo de proveniência"
    ),
    blocks: [
      {
        type: "heading",
        level: 2,
        text: L(
          "Site cryptographic identity status",
          "Estado de identidad criptográfica del sitio",
          "站点加密身份状态",
          "Estado da identidade criptográfica do site"
        ),
        subtitle: L(
          "Third-party MIT Applin running on portaless-ui/v1 (zero Core UI bloat)",
          "Applin MIT de terceros ejecutándose sobre portaless-ui/v1 (Core mínimo)",
          "基于 portaless-ui/v1 运行的第三方 MIT Applin",
          "Applin MIT de terceiros executando via portaless-ui/v1"
        ),
      },
      {
        type: "badge",
        tone: copy.tone,
        label: copy.badgeLabel,
      },
      {
        type: "callout",
        tone: copy.tone,
        title: copy.title,
        body: copy.summaryBody,
      },
      {
        type: "metrics",
        items: [
          {
            label: L("Badge state", "Estado", "状态", "Estado"),
            value: state,
            tone: copy.tone,
          },
          {
            label: L("DNS _apw verified", "DNS _apw comprobado", "DNS _apw 已校验", "DNS _apw verificado"),
            value: snapshot.txtVerified ? "true" : "false",
            tone: snapshot.txtVerified && !snapshot.revoked ? "ok" : "neutral",
          },
          {
            label: L("Revoked", "Revocada", "已吊销", "Revogada"),
            value: snapshot.revoked ? "true" : "false",
            tone: snapshot.revoked ? "err" : "neutral",
          },
        ],
      },
      ...guideBlocks,
      {
        type: "actions",
        items: [
          {
            label: L("Refresh identity check", "Actualizar comprobación", "刷新身份检查", "Atualizar verificação"),
            variant: "primary",
            actionId: "refresh-identity",
            params: { surface: "admin" },
          },
        ],
      },
    ],
  };
}

function getExplicitGrantedCapabilities(caps) {
  if (!caps || typeof caps !== "object") return null;
  if (Array.isArray(caps.granted)) {
    return caps.granted.filter((id) => typeof id === "string");
  }
  if (Array.isArray(caps.grantedCapabilities)) {
    return caps.grantedCapabilities.filter((id) => typeof id === "string");
  }
  return null;
}

function isCapabilityDeniedError(err) {
  if (err && typeof err === "object") {
    const code = err.code ?? err.statusCode ?? err.status;
    if (code === "CAPABILITY_DENIED" || code === "capability_denied") return true;
  }
  const msg = err && typeof err.message === "string" ? err.message : String(err ?? "");
  return /CAPABILITY_DENIED|capability[ _-]?denied|no concedida|not[ _-]?granted/i.test(msg);
}

/**
 * F-18: the ONLY authorized source of site identity data is the host's
 * `capabilities.siteIdentityRead()` bridge after verifying `"site:identity:read"`
 * is granted. Caller-supplied `payload.siteIdentity` is NEVER trusted.
 */
async function resolveSnapshot(caps) {
  const explicitGranted = getExplicitGrantedCapabilities(caps);
  if (explicitGranted !== null && !explicitGranted.includes("site:identity:read")) {
    return {
      ok: false,
      errorCode: "CAPABILITY_DENIED",
      snapshot: normalizeSnapshot({}),
    };
  }
  if (!caps || typeof caps.siteIdentityRead !== "function") {
    return {
      ok: false,
      errorCode: "CAPABILITY_DENIED",
      snapshot: normalizeSnapshot({}),
    };
  }
  try {
    const raw = await caps.siteIdentityRead({});
    return {
      ok: true,
      errorCode: null,
      snapshot: normalizeSnapshot(raw),
    };
  } catch (err) {
    return {
      ok: false,
      errorCode: isCapabilityDeniedError(err) ? "CAPABILITY_DENIED" : "IDENTITY_READ_FAILED",
      snapshot: normalizeSnapshot({}),
    };
  }
}

async function main() {
  const p =
    typeof payload !== "undefined" && payload && typeof payload === "object"
      ? payload
      : {};
  const caps = typeof capabilities !== "undefined" && capabilities ? capabilities : {};

  const requestedSurface = p.surface === "slot" ? "slot" : "admin";
  const slotId = ALLOWED_PUBLIC_SLOTS.has(p.slot) ? p.slot : "site.trust-bar";
  const verifyDocsUrl = cleanStr(p.verifyDocsUrl, 512);

  const resolved = await resolveSnapshot(caps);
  const snapshot = resolved.snapshot;
  const state = resolved.ok ? evaluateBadgeState(snapshot) : "unverified";

  const ui =
    requestedSurface === "slot"
      ? buildPublicSlotUi(slotId, state, snapshot, verifyDocsUrl)
      : buildAdminUi(state, snapshot, verifyDocsUrl, resolved.errorCode);

  const visible =
    requestedSurface === "slot" && slotId === "post.meta"
      ? true
      : state !== "hidden" && state !== "unverified";

  const out = {
    schema: REPORT_SCHEMA,
    state,
    visible,
    snapshot,
    ui,
  };
  if (!resolved.ok) {
    out.error = {
      code: resolved.errorCode,
      capability: "site:identity:read",
    };
  }
  return out;
}

return main();
