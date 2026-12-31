/**
 * portaless-ecom-offer — Official Applin (egress: none), v0.1.1.
 * Primera Applin de comercio sobre M-20 (Core v2.4.0+, M-20B).
 *
 * PRINCIPIO ARQUITECTÓNICO: 0 pasarelas hardcodeadas y 0 PII. Este Applin
 * consume únicamente commerce:read y commerce:checkout del Core y devuelve
 * superficies declarativas portaless-ui/v1 limpias y agnósticas — ideal para
 * ofertas directas, suscripciones, productos digitales o mini tiendas de
 * enlaces afiliados / links de pago externos. El Core NUNCA procesa pagos:
 * commerceCheckout devuelve un sobre portaless-commerce-handoff/v1 para
 * revisión humana; el pago o enlace externo ocurre FUERA del Core.
 *
 * SANDBOX ENTRY CONTRACT: NO import / NO export statements. node-isolated-vm
 * wraps this file in
 *   (async function(payload, console, fetchAllowed, capabilities) { ... })
 * and calls it with the injected globals; the top-level `return main();`
 * yields the action result (a Promise).
 *
 * Capabilities injected by the Core (M-20B, capability-backends.ts):
 *   - capabilities.commerceRead(payload)   — allowlist { action?, slug? }
 *       action "list_offers" (default) → { offers, activeOffersCount,
 *         activeEntitlementsByOffer }  (public offer fields + aggregate
 *         counts only, never member PII)
 *       action "get_offer" + slug       → { offer }
 *   - capabilities.commerceCheckout(payload) — allowlist { offerSlug,
 *       returnPath? } ONLY. Any amount/price/currency/checkoutUrl is
 *       rejected by the Core with INVALID_ARGS. Returns a
 *       portaless-commerce-handoff/v1 envelope with
 *       humanReviewRequired: true and a re-validated public https
 *       reviewAndCheckoutUrl.
 *   Errors are CapabilityError with .code: NOT_CONFIGURED (commerce
 *   disabled), INVALID_ARGS, OFFER_NOT_FOUND, UNSAFE_CHECKOUT_URL.
 *
 * SECURITY RULES enforced here:
 *   - commerceCheckout is called with { offerSlug, returnPath? } ONLY —
 *     never amount, price, currency or checkoutUrl (the site fixes those).
 *   - hrefs are emitted only for safe public https:// URLs.
 *   - returnPath is passed only if it is a safe same-origin relative path.
 *   - error results never include messages or stack traces (bounded codes).
 *   - only normalized public offer fields are returned (no PII, no metadata).
 *
 * Licensed under MIT.
 */
"use strict";

const RESULT_SCHEMA = "portaless-ecom-offer/v1";
const UI_SCHEMA = "portaless-ui/v1";
const HANDOFF_SCHEMA = "portaless-commerce-handoff/v1";
const PLUGIN_ID = "portaless-ecom-offer";
const AGENT_CATALOG_PATH = "/.well-known/portaless-commerce.json";

const MAX_OFFERS = 100;
const MAX_SLUG_LEN = 128;
const MAX_TEXT_LEN = 200;
const MAX_LABEL_LEN = 160; // portaless-ui/v1 short-text limit (labels/titles)
const MAX_RETURN_PATH_LEN = 2048;
const MAX_ERROR_CODE_LEN = 64;

/** Localized text in the 4 portaless-ui/v1 locales (en, es, zh, pt). */
function L(en, es, zh, pt) {
  return { en, es, zh, pt };
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

/** Strips ASCII control characters and truncates; null when empty. */
function cleanText(value, max) {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, "").trim();
  if (cleaned.length === 0) return null;
  return cleaned.length > max ? cleaned.slice(0, max) : cleaned;
}

/** Bounded error code: never messages, never stacks. */
function boundedCode(err, fallback) {
  if (err && typeof err === "object" && typeof err.code === "string" && err.code.length > 0) {
    return err.code.replace(/[\u0000-\u001F\u007F]/g, "").slice(0, MAX_ERROR_CODE_LEN);
  }
  return fallback;
}

/** True when the Core reports commerce disabled / not configured (M-20B). */
function isCommerceDisabled(err) {
  if (err && typeof err === "object") {
    const code = err.code ?? err.statusCode ?? err.status;
    if (code === "NOT_CONFIGURED" || code === "commerce_disabled" || code === 501 || code === "501") {
      return true;
    }
  }
  const message = err && typeof err.message === "string" ? err.message : String(err ?? "");
  return /NOT_CONFIGURED|commerce_disabled|\b501\b/i.test(message);
}

/** True when the Core reports the offer as missing / inactive. */
function isOfferNotFound(err) {
  if (err && typeof err === "object" && err.code === "OFFER_NOT_FOUND") return true;
  const message = err && typeof err.message === "string" ? err.message : String(err ?? "");
  return /OFFER_NOT_FOUND|no existe o esta inactiva|not[ _-]?found/i.test(message);
}

/** True when the Core reports a denied capability grant (F-12). */
function isCapabilityDenied(err) {
  if (err && typeof err === "object") {
    const code = err.code ?? err.statusCode ?? err.status;
    if (code === "CAPABILITY_DENIED" || code === "capability_denied") return true;
  }
  const message = err && typeof err.message === "string" ? err.message : String(err ?? "");
  return /CAPABILITY_DENIED|capability[ _-]?denied|no concedida|not[ _-]?granted/i.test(message);
}

/**
 * Granted capability ids when the Core injects capabilities.grantedCapabilities
 * (array of ids or map id → truthy). Null when the host does not provide it.
 */
function grantedCapabilityIds(caps) {
  const granted = caps && typeof caps === "object" ? caps.grantedCapabilities : undefined;
  if (Array.isArray(granted)) {
    return granted.filter((id) => typeof id === "string");
  }
  if (granted && typeof granted === "object") {
    return Object.keys(granted).filter((id) => granted[id]);
  }
  return null;
}

/**
 * Safe public https:// URL (string checks only — no URL constructor, which is
 * not guaranteed inside the isolated-vm sandbox). No credentials, no control
 * chars, no spaces, no backslashes.
 */
function isSafePublicHttps(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_RETURN_PATH_LEN) return false;
  if (/[\u0000-\u0020\u007f-\u009f\\]/.test(value)) return false;
  if (!value.toLowerCase().startsWith("https://")) return false;
  const authority = value.slice("https://".length).split(/[/?#]/)[0];
  if (!authority || authority.includes("@")) return false;
  return /^[a-z0-9.-]+(?::\d{1,5})?$/i.test(authority);
}

/**
 * Safe same-origin return path (mirrors the Core isSafeSameOriginReturnPath
 * string rules): starts with "/" and not "//", no scheme, no backslashes or
 * control chars. Resolved-origin tricks like "/\\host" are covered by the
 * backslash rejection.
 */
function isSafeReturnPath(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_RETURN_PATH_LEN) return false;
  if (!value.startsWith("/") || value.startsWith("//")) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) return false;
  if (/[\\\n\r\t\u0000-\u001F\u007F]/.test(value)) return false;
  return true;
}

/** Fail-closed: the Core must inject both commerce handlers (M-20B). */
function requireCommerceCapabilities(caps) {
  if (
    !caps ||
    typeof caps.commerceRead !== "function" ||
    typeof caps.commerceCheckout !== "function"
  ) {
    throw new Error(
      "portaless-ecom-offer requiere las capacidades commerce:read y commerce:checkout (Core v2.4.0+ M-20B)."
    );
  }
}

/**
 * Normalized PUBLIC offer view — picked fields only, control-stripped and
 * bounded. Never passes through raw Core rows, metadata, or PII.
 */
function normalizeOffer(raw) {
  if (!raw || typeof raw !== "object") return null;
  const slug = cleanText(raw.slug, MAX_SLUG_LEN);
  if (!slug) return null;
  const offer = {
    slug,
    name: cleanText(raw.name, MAX_LABEL_LEN),
    summary: cleanText(raw.summary, MAX_TEXT_LEN),
    kind: cleanText(raw.kind, MAX_TEXT_LEN),
    trustMode: cleanText(raw.trustMode, MAX_TEXT_LEN) ?? "optional",
  };
  const displayPrice = cleanText(raw.displayPrice, MAX_TEXT_LEN);
  const currency = cleanText(raw.currency, MAX_TEXT_LEN);
  const billingInterval = cleanText(raw.billingInterval, MAX_TEXT_LEN);
  if (displayPrice) offer.displayPrice = displayPrice;
  if (currency) offer.currency = currency;
  if (billingInterval) offer.billingInterval = billingInterval;
  const fulfillmentSummary = cleanText(raw.fulfillmentSummary, MAX_TEXT_LEN);
  if (fulfillmentSummary) offer.fulfillmentSummary = fulfillmentSummary;
  // termsUrl solo si es https público seguro (nunca URLs crudas del catálogo).
  if (isSafePublicHttps(raw.termsUrl)) offer.termsUrl = raw.termsUrl;
  return offer;
}

/** Composed display price: displayPrice + currency + billingInterval. */
function priceDisplay(offer) {
  if (!offer || typeof offer !== "object") return "—";
  const parts = [offer.displayPrice, offer.currency, offer.billingInterval].filter(
    (part) => typeof part === "string" && part.length > 0
  );
  return parts.length > 0 ? parts.join(" ") : "—";
}

/** True when the offer has a Trust Layer mode configured (not "none"/"off"). */
function hasTrustLayer(offer) {
  const mode = offer && typeof offer.trustMode === "string" ? offer.trustMode.toLowerCase() : "";
  return mode.length > 0 && mode !== "none" && mode !== "off" && mode !== "disabled";
}

function overviewHeading() {
  return {
    type: "heading",
    level: 2,
    text: L("Commerce offers", "Ofertas de comercio", "商业优惠", "Ofertas de comércio"),
    subtitle: L(
      "Gateway-agnostic catalog — no embedded payment processor",
      "Catálogo agnóstico — sin pasarela de pago embebida",
      "不可知目录——不内嵌支付处理器",
      "Catálogo agnóstico — sem processador de pagamento embutido"
    ),
  };
}

function overviewAction() {
  return {
    label: L("Back to offers", "Volver a ofertas", "返回优惠列表", "Voltar às ofertas"),
    actionId: "overview",
  };
}

/** UI surface for the disabled-commerce state (ENABLE_COMMERCE off). */
function disabledUi() {
  return {
    schema: UI_SCHEMA,
    surface: "admin",
    pluginId: PLUGIN_ID,
    title: L("Commerce offers", "Ofertas de comercio", "商业优惠", "Ofertas de comércio"),
    blocks: [
      overviewHeading(),
      {
        type: "callout",
        tone: "warn",
        title: L("Commerce disabled", "Comercio desactivado", "商业功能已禁用", "Comércio desativado"),
        body: L(
          "The administrator must enable ENABLE_COMMERCE=true in Node Mode and configure a persistent commerce store (D1/SQLite) before offers can be listed or checked out.",
          "El administrador debe activar ENABLE_COMMERCE=true en Modo Nodo y configurar un store de comercio persistente (D1/SQLite) antes de listar ofertas o solicitar checkout.",
          "管理员必须在节点模式下启用 ENABLE_COMMERCE=true 并配置持久化商业存储（D1/SQLite），才能列出优惠或请求结账。",
          "O administrador deve ativar ENABLE_COMMERCE=true no Modo Nó e configurar uma loja de comércio persistente (D1/SQLite) antes de listar ofertas ou solicitar checkout."
        ),
      },
    ],
  };
}

/** Clean error result: bounded code + valid UI, never messages or stacks. */
function errorResult(code, calloutBody) {
  return {
    schema: RESULT_SCHEMA,
    commerceEnabled: true,
    error: { code },
    ui: {
      schema: UI_SCHEMA,
      surface: "admin",
      pluginId: PLUGIN_ID,
      title: L("Commerce offers", "Ofertas de comercio", "商业优惠", "Ofertas de comércio"),
      blocks: [
        overviewHeading(),
        {
          type: "callout",
          tone: "warn",
          title: L("Cannot complete request", "No se pudo completar la solicitud", "无法完成请求", "Não foi possível concluir a solicitação"),
          body: calloutBody,
        },
        { type: "actions", items: [overviewAction()] },
      ],
    },
  };
}

function errorBodyFor(code) {
  switch (code) {
    case "INVALID_SLUG":
      return L(
        "Provide a valid, non-empty offer slug in the payload.",
        "Indica un slug de oferta válido y no vacío en el payload.",
        "请在 payload 中提供有效的非空优惠 slug。",
        "Forneça um slug de oferta válido e não vazio no payload."
      );
    case "INVALID_RETURN_PATH":
      return L(
        "returnPath must be a safe same-origin relative path (starts with / and not //).",
        "returnPath debe ser una ruta relativa same-origin segura (empieza por / y no por //).",
        "returnPath 必须是安全的同源相对路径（以 / 开头且不是 //）。",
        "returnPath deve ser um caminho relativo same-origin seguro (começa com / e não com //)."
      );
    case "OFFER_NOT_FOUND":
      return L(
        "The requested offer does not exist or is inactive.",
        "La oferta solicitada no existe o está inactiva.",
        "请求的优惠不存在或已停用。",
        "A oferta solicitada não existe ou está inativa."
      );
    case "UNSAFE_CHECKOUT_URL":
      return L(
        "The site configured an unsafe checkout URL for this offer; the site must fix it before checkout can be handed off.",
        "El sitio configuró una URL de cobro no segura para esta oferta; debe corregirla antes de poder entregar el handoff.",
        "站点为此优惠配置了不安全的结账 URL；站点必须先修复才能移交结账。",
        "O site configurou uma URL de checkout insegura para esta oferta; deve corrigi-la antes de entregar o handoff."
      );
    case "CAPABILITY_DENIED":
      return L(
        "The site has not granted the commerce capabilities (commerce:read / commerce:checkout) to this Applin. The administrator must grant them in the site settings.",
        "El sitio no ha concedido las capacidades de comercio (commerce:read / commerce:checkout) a este Applin. El administrador debe concederlas en la configuración del sitio.",
        "站点尚未向此 Applin 授予商业能力（commerce:read / commerce:checkout）。管理员必须在站点设置中授予这些能力。",
        "O site não concedeu as capacidades de comércio (commerce:read / commerce:checkout) a este Applin. O administrador deve concedê-las nas configurações do site."
      );
    default:
      return L(
        "The commerce backend returned an error (code: " + code + "). No details are exposed.",
        "El backend de comercio devolvió un error (código: " + code + "). No se exponen detalles.",
        "商业后端返回错误（代码：" + code + "）。不公开详细信息。",
        "O backend de comércio retornou um erro (código: " + code + "). Nenhum detalhe é exposto."
      );
  }
}

/** Overview UI: metrics + table (or empty) + pro disclosure. */
function overviewUi(offers, summary) {
  const blocks = [overviewHeading()];
  blocks.push({
    type: "metrics",
    items: [
      {
        label: L("Active offers", "Ofertas activas", "活跃优惠", "Ofertas ativas"),
        value: String(summary.activeOffers),
        tone: "neutral",
      },
      {
        label: L("Active entitlements", "Derechos activos", "有效权益", "Direitos ativos"),
        value: String(summary.totalActiveEntitlements),
        tone: "ok",
      },
      {
        label: L("With Trust Layer", "Con Trust Layer", "带信任层", "Com Trust Layer"),
        value: String(summary.withTrustLayer),
        tone: "trust",
      },
    ],
  });

  if (offers.length === 0) {
    blocks.push({
      type: "empty",
      title: L("No active offers", "Sin ofertas activas", "暂无活跃优惠", "Sem ofertas ativas"),
      body: L(
        "The site has no active commerce offers yet. Configure one in the Core commerce store.",
        "El sitio aún no tiene ofertas de comercio activas. Configura una en el store de comercio del Core.",
        "站点尚无活跃的商业优惠。请在 Core 商业存储中配置一项。",
        "O site ainda não tem ofertas de comércio ativas. Configure uma na loja de comércio do Core."
      ),
    });
  } else {
    blocks.push({
      type: "table",
      caption: L("Active offers", "Ofertas activas", "活跃优惠", "Ofertas ativas"),
      columns: [
        { key: "slug", label: L("Slug", "Slug", "Slug", "Slug") },
        { key: "name", label: L("Name", "Nombre", "名称", "Nome") },
        { key: "kind", label: L("Kind", "Tipo", "类型", "Tipo") },
        { key: "price", label: L("Price", "Precio", "价格", "Preço") },
        { key: "trust-mode", label: L("Trust mode", "Modo de confianza", "信任模式", "Modo de confiança") },
      ],
      rows: offers.map((offer) => ({
        slug: offer.slug,
        name: offer.name ?? "—",
        kind: offer.kind ?? "—",
        price: priceDisplay(offer),
        "trust-mode": offer.trustMode,
      })),
      // Simbólico: el host resuelve el slug de la fila al despachar
      // actionId "inspect" (params.slug es un placeholder de fila).
      rowActions: [
        {
          label: L("Inspect", "Inspeccionar", "检查", "Inspecionar"),
          actionId: "inspect",
          params: { slug: "*" },
        },
      ],
    });
  }

  blocks.push({
    type: "disclosure",
    summary: L("Commerce rails", "Rieles de comercio", "商业轨道", "Trilhos de comércio"),
    tier: "pro",
    blocks: [
      {
        type: "keyValue",
        items: [
          {
            label: L("Agent catalog", "Catálogo de agentes", "代理目录", "Catálogo de agentes"),
            value: AGENT_CATALOG_PATH,
            mono: true,
          },
          {
            label: L("Core policy", "Política del Core", "核心策略", "Política do Core"),
            value: "gateway-agnostic",
            mono: true,
          },
          {
            label: L("Human review required", "Revisión humana requerida", "需要人工审核", "Revisão humana obrigatória"),
            value: "true",
            mono: true,
          },
        ],
      },
    ],
  });

  return {
    schema: UI_SCHEMA,
    surface: "admin",
    pluginId: PLUGIN_ID,
    title: L("Commerce offers", "Ofertas de comercio", "商业优惠", "Ofertas de comércio"),
    blocks,
  };
}

/** Inspect UI: offer detail + handoff actions + pro disclosure. */
function inspectUi(offer, handoff, returnPath) {
  const actions = [overviewAction()];
  if (handoff && isSafePublicHttps(handoff.reviewAndCheckoutUrl)) {
    actions.unshift({
      label: L("Review & checkout", "Revisar y comprar", "审核并结账", "Revisar e finalizar compra"),
      variant: "primary",
      href: handoff.reviewAndCheckoutUrl,
    });
  }
  if (handoff && isSafePublicHttps(handoff.termsUrl)) {
    actions.push({
      label: L("Terms", "Términos", "条款", "Termos"),
      variant: "ghost",
      href: handoff.termsUrl,
    });
  }

  return {
    schema: UI_SCHEMA,
    surface: "admin",
    pluginId: PLUGIN_ID,
    title: L("Offer detail", "Detalle de oferta", "优惠详情", "Detalhe da oferta"),
    blocks: [
      {
        type: "heading",
        level: 2,
        text: (offer && offer.name) || (offer && offer.slug) || "—",
        subtitle: L(
          "Human review required — payment or external link happens outside the Core",
          "Revisión humana requerida — el pago o enlace externo ocurre fuera del Core",
          "需要人工审核——付款或外部链接在 Core 之外发生",
          "Revisão humana obrigatória — o pagamento ou link externo ocorre fora do Core"
        ),
      },
      {
        type: "callout",
        tone: "trust",
        title: L("Handoff for human review", "Handoff para revisión humana", "移交人工审核", "Handoff para revisão humana"),
        body: L(
          "humanReviewRequired is true. The Core never processes payments: the purchase or external affiliate link happens outside the Core, after human (or agent) review of this handoff envelope.",
          "humanReviewRequired es true. El Core nunca procesa pagos: la compra o el enlace afiliado externo ocurre fuera del Core, tras la revisión humana (o de agente) de este sobre de handoff.",
          "humanReviewRequired 为 true。Core 永不处理付款：购买或外部联盟链接在 Core 之外发生，需先人工（或代理）审核此移交信封。",
          "humanReviewRequired é true. O Core nunca processa pagamentos: a compra ou o link afiliado externo ocorre fora do Core, após revisão humana (ou de agente) deste envelope de handoff."
        ),
      },
      {
        type: "keyValue",
        items: [
          { label: L("Slug", "Slug", "Slug", "Slug"), value: offer.slug, mono: true },
          { label: L("Kind", "Tipo", "类型", "Tipo"), value: offer.kind ?? "—" },
          { label: L("Price", "Precio", "价格", "Preço"), value: priceDisplay(offer), mono: true },
          {
            label: L("Fulfillment", "Cumplimiento", "履行", "Cumprimento"),
            value: offer.fulfillmentSummary ?? "—",
          },
          { label: L("Trust mode", "Modo de confianza", "信任模式", "Modo de confiança"), value: offer.trustMode },
        ],
      },
      { type: "actions", items: actions },
      {
        type: "disclosure",
        summary: L("Handoff envelope", "Sobre de handoff", "移交信封", "Envelope de handoff"),
        tier: "pro",
        blocks: [
          {
            type: "keyValue",
            items: [
              { label: L("Schema", "Esquema", "模式", "Esquema"), value: HANDOFF_SCHEMA, mono: true },
              {
                label: L("Return path", "Ruta de retorno", "返回路径", "Caminho de retorno"),
                value: returnPath ?? "—",
                mono: true,
              },
            ],
          },
        ],
      },
    ],
  };
}

/** Normalized handoff envelope: picked fields, https-only URLs. */
function normalizeHandoff(raw, returnPath) {
  if (!raw || typeof raw !== "object") return null;
  const handoff = {
    schema: typeof raw.schema === "string" ? cleanText(raw.schema, MAX_TEXT_LEN) : HANDOFF_SCHEMA,
    offerSlug: cleanText(raw.offerSlug, MAX_SLUG_LEN),
    name: cleanText(raw.name, MAX_TEXT_LEN),
    summary: cleanText(raw.summary, MAX_TEXT_LEN),
    kind: cleanText(raw.kind, MAX_TEXT_LEN),
    trustMode: cleanText(raw.trustMode, MAX_TEXT_LEN) ?? "optional",
    humanReviewRequired: raw.humanReviewRequired !== false,
    returnPath: returnPath ?? null,
    reviewAndCheckoutUrl: isSafePublicHttps(raw.reviewAndCheckoutUrl) ? raw.reviewAndCheckoutUrl : null,
    termsUrl: isSafePublicHttps(raw.termsUrl) ? raw.termsUrl : null,
  };
  const displayPrice = cleanText(raw.displayPrice, MAX_TEXT_LEN);
  const currency = cleanText(raw.currency, MAX_TEXT_LEN);
  const billingInterval = cleanText(raw.billingInterval, MAX_TEXT_LEN);
  const fulfillmentSummary = cleanText(raw.fulfillmentSummary, MAX_TEXT_LEN);
  if (displayPrice) handoff.displayPrice = displayPrice;
  if (currency) handoff.currency = currency;
  if (billingInterval) handoff.billingInterval = billingInterval;
  if (fulfillmentSummary) handoff.fulfillmentSummary = fulfillmentSummary;
  return handoff;
}

async function overview(caps) {
  let response;
  try {
    response = await caps.commerceRead({ action: "list_offers" });
  } catch (err) {
    if (isCommerceDisabled(err)) {
      return { schema: RESULT_SCHEMA, commerceEnabled: false, ui: disabledUi() };
    }
    if (isCapabilityDenied(err)) {
      return errorResult("CAPABILITY_DENIED", errorBodyFor("CAPABILITY_DENIED"));
    }
    const code = boundedCode(err, "BACKEND_ERROR");
    return errorResult(code, errorBodyFor(code));
  }

  const rawOffers = response && typeof response === "object" && Array.isArray(response.offers)
    ? response.offers
    : [];
  const offers = [];
  for (const raw of rawOffers.slice(0, MAX_OFFERS)) {
    const offer = normalizeOffer(raw);
    if (offer) offers.push(offer);
  }

  // Aggregate counts come from the Core (never member PII).
  const countsBySlug =
    response && typeof response === "object" && response.activeEntitlementsByOffer &&
    typeof response.activeEntitlementsByOffer === "object"
      ? response.activeEntitlementsByOffer
      : {};
  let totalActiveEntitlements = 0;
  for (const offer of offers) {
    const count = countsBySlug[offer.slug];
    if (typeof count === "number" && Number.isFinite(count) && count > 0) {
      totalActiveEntitlements += Math.floor(count);
    }
  }
  const activeOffers =
    response && typeof response.activeOffersCount === "number" && Number.isFinite(response.activeOffersCount)
      ? Math.max(0, Math.floor(response.activeOffersCount))
      : offers.length;
  const summary = {
    activeOffers,
    totalActiveEntitlements,
    withTrustLayer: offers.filter(hasTrustLayer).length,
  };

  return {
    schema: RESULT_SCHEMA,
    commerceEnabled: true,
    offers,
    summary,
    ui: overviewUi(offers, summary),
  };
}

async function inspect(caps, p) {
  const slug = cleanText(p.slug, MAX_SLUG_LEN);
  if (!slug) {
    return errorResult("INVALID_SLUG", errorBodyFor("INVALID_SLUG"));
  }

  let returnPath = null;
  if (p.returnPath !== undefined && p.returnPath !== null) {
    if (!isSafeReturnPath(p.returnPath)) {
      return errorResult("INVALID_RETURN_PATH", errorBodyFor("INVALID_RETURN_PATH"));
    }
    returnPath = p.returnPath;
  }

  let offerResponse;
  try {
    offerResponse = await caps.commerceRead({ action: "get_offer", slug });
  } catch (err) {
    if (isCommerceDisabled(err)) {
      return { schema: RESULT_SCHEMA, commerceEnabled: false, ui: disabledUi() };
    }
    if (isCapabilityDenied(err)) {
      return errorResult("CAPABILITY_DENIED", errorBodyFor("CAPABILITY_DENIED"));
    }
    const code = isOfferNotFound(err) ? "OFFER_NOT_FOUND" : boundedCode(err, "BACKEND_ERROR");
    return errorResult(code, errorBodyFor(code));
  }
  const offer = normalizeOffer(offerResponse && typeof offerResponse === "object" ? offerResponse.offer : null);
  if (!offer) {
    return errorResult("OFFER_NOT_FOUND", errorBodyFor("OFFER_NOT_FOUND"));
  }

  // SECURITY: only { offerSlug, returnPath? } — never amount, price,
  // currency or checkoutUrl (the Core rejects those with INVALID_ARGS; the
  // site fixes price and checkout URL canonically).
  const checkoutArgs = { offerSlug: slug };
  if (returnPath) checkoutArgs.returnPath = returnPath;

  let rawHandoff;
  try {
    rawHandoff = await caps.commerceCheckout(checkoutArgs);
  } catch (err) {
    if (isCommerceDisabled(err)) {
      return { schema: RESULT_SCHEMA, commerceEnabled: false, ui: disabledUi() };
    }
    if (isCapabilityDenied(err)) {
      return errorResult("CAPABILITY_DENIED", errorBodyFor("CAPABILITY_DENIED"));
    }
    const code = isOfferNotFound(err)
      ? "OFFER_NOT_FOUND"
      : boundedCode(err, "BACKEND_ERROR");
    return errorResult(code, errorBodyFor(code));
  }

  const handoff = normalizeHandoff(rawHandoff, returnPath);
  if (!handoff) {
    return errorResult("BACKEND_ERROR", errorBodyFor("BACKEND_ERROR"));
  }

  return {
    schema: RESULT_SCHEMA,
    commerceEnabled: true,
    offer,
    handoff,
    ui: inspectUi(offer, handoff, returnPath),
  };
}

async function main() {
  const p =
    typeof payload !== "undefined" && payload && typeof payload === "object" ? payload : {};
  const caps = typeof capabilities !== "undefined" ? capabilities : {};

  // F-06: the host may send an envelope { action, params: { ... } }
  // (applin-app-controller.ts) or a flat payload; read the action params
  // (slug, returnPath) from either shape.
  const params = p && p.params && typeof p.params === "object" ? p.params : p;

  // F-12: fail-closed when the Core advertises grantedCapabilities and the
  // commerce capabilities were not granted to this Applin.
  const granted = grantedCapabilityIds(caps);
  if (
    granted &&
    (!granted.includes("commerce:read") || !granted.includes("commerce:checkout"))
  ) {
    return errorResult("CAPABILITY_DENIED", errorBodyFor("CAPABILITY_DENIED"));
  }

  requireCommerceCapabilities(caps);

  const action = typeof p.action === "string" ? p.action : "overview";
  if (action === "inspect") {
    return inspect(caps, params);
  }
  if (action !== "overview") {
    return errorResult("INVALID_ACTION", L(
      "Unsupported action. Use \"overview\" (default) or \"inspect\".",
      "Acción no soportada. Usa \"overview\" (default) o \"inspect\".",
      "不支持的操作。请使用 \"overview\"（默认）或 \"inspect\"。",
      "Ação não suportada. Use \"overview\" (padrão) ou \"inspect\"."
    ));
  }
  return overview(caps);
}

return main();
