"use strict";
var PortalessForms = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // src/plugin-entry.ts
  var plugin_entry_exports = {};
  __export(plugin_entry_exports, {
    ALLOWED_STATUS_TRANSITIONS: () => ALLOWED_STATUS_TRANSITIONS,
    CapabilityDeniedError: () => CapabilityDeniedError,
    ForbiddenError: () => ForbiddenError,
    InvalidTransitionError: () => InvalidTransitionError,
    RBAC_MATRIX: () => RBAC_MATRIX,
    assertRolePermission: () => assertRolePermission,
    buildAdminInboxUiSurface: () => buildAdminInboxUiSurface,
    buildCapabilityDeniedUiSurface: () => buildCapabilityDeniedUiSurface,
    buildPublicFormUiSurface: () => buildPublicFormUiSurface,
    canPerformAction: () => canPerformAction,
    canTransitionStatus: () => canTransitionStatus,
    computeInboxSummary: () => computeInboxSummary,
    default: () => plugin_entry_default,
    escapeHtml: () => escapeHtml,
    evaluateSpamSignals: () => evaluateSpamSignals,
    exportSubmissionsToCsv: () => exportSubmissionsToCsv,
    handleFormsPlugin: () => handleFormsPlugin,
    handlePluginAction: () => handlePluginAction,
    isSafeFormsUiAction: () => isSafeFormsUiAction,
    neutralizeCsvCell: () => neutralizeCsvCell,
    renderFormContract: () => renderFormContract,
    renderSubmissionPreviewHtml: () => renderSubmissionPreviewHtml,
    stripControlChars: () => stripControlChars,
    transitionSubmissionStatus: () => transitionSubmissionStatus,
    validateSubmission: () => validateSubmission
  });

  // src/forms-engine.ts
  var KEBAB_CASE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  var URL_RE = /(?:https?:\/\/|www\.)[^\s<>"']+/gi;
  var MAX_FORM_ID_LEN = 64;
  var MAX_NAME_LEN = 120;
  var MAX_EMAIL_LEN = 254;
  var MAX_SUBJECT_LEN = 160;
  var MAX_MESSAGE_LEN = 5e3;
  var MAX_EXTRA_KEYS = 16;
  var MAX_EXTRA_KEY_LEN = 64;
  var MAX_EXTRA_VALUE_LEN = 500;
  var MIN_HUMAN_FILL_MS = 2e3;
  var MAX_ALLOWED_URLS = 3;
  var ALLOWED_STATUS_TRANSITIONS = {
    unread: ["read", "archived", "spam"],
    read: ["unread", "archived", "spam"],
    archived: ["unread", "read", "spam"],
    spam: ["unread", "read", "archived"]
  };
  var RBAC_MATRIX = {
    viewer: ["list", "read"],
    editor: ["list", "read", "moderate"],
    admin: ["list", "read", "moderate", "delete", "export_csv"]
  };
  var ForbiddenError = class extends Error {
    statusCode = 403;
    constructor(message) {
      super(message);
      this.name = "ForbiddenError";
    }
  };
  var CapabilityDeniedError = class extends ForbiddenError {
    code = "CAPABILITY_DENIED";
    capability;
    constructor(capability, message) {
      super(message ?? `Capacidad requerida no concedida: "${capability}".`);
      this.name = "CapabilityDeniedError";
      this.capability = capability;
    }
  };
  var InvalidTransitionError = class extends Error {
    statusCode = 409;
    constructor(message) {
      super(message);
      this.name = "InvalidTransitionError";
    }
  };
  function stripControlChars(value, preserveMultiline = false) {
    if (preserveMultiline) {
      return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
    }
    return value.replace(/[\u0000-\u001F\u007F]/g, "");
  }
  function escapeHtml(value) {
    return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;").replace(/\//g, "&#x2F;");
  }
  function validateSubmission(input) {
    const errors = [];
    if (!input || typeof input !== "object") {
      return { valid: false, errors: ["El cuerpo del env\xEDo debe ser un objeto."] };
    }
    const formId = typeof input.formId === "string" ? stripControlChars(input.formId).trim() : "";
    if (!formId || formId.length > MAX_FORM_ID_LEN || !KEBAB_CASE_RE.test(formId)) {
      errors.push('El campo "formId" debe estar en formato kebab-case (1-64 caracteres).');
    }
    const name = typeof input.name === "string" ? stripControlChars(input.name).trim() : "";
    if (name.length < 1 || name.length > MAX_NAME_LEN) {
      errors.push(`El campo "name" debe tener entre 1 y ${MAX_NAME_LEN} caracteres.`);
    }
    const email = typeof input.email === "string" ? stripControlChars(input.email).trim() : "";
    if (!email || email.length > MAX_EMAIL_LEN || !EMAIL_RE.test(email)) {
      errors.push(`El campo "email" debe ser un correo v\xE1lido de hasta ${MAX_EMAIL_LEN} caracteres.`);
    }
    let subject = "";
    if (input.subject !== void 0 && input.subject !== null) {
      if (typeof input.subject !== "string") {
        errors.push('El campo "subject" debe ser texto.');
      } else {
        subject = stripControlChars(input.subject).trim();
        if (subject.length > MAX_SUBJECT_LEN) {
          errors.push(`El campo "subject" no puede exceder ${MAX_SUBJECT_LEN} caracteres.`);
        }
      }
    }
    const message = typeof input.message === "string" ? stripControlChars(input.message, true).trim() : "";
    if (message.length < 1 || message.length > MAX_MESSAGE_LEN) {
      errors.push(`El campo "message" debe tener entre 1 y ${MAX_MESSAGE_LEN} caracteres.`);
    }
    const normalizedExtra = {};
    if (input.extra !== void 0 && input.extra !== null) {
      if (typeof input.extra !== "object" || Array.isArray(input.extra)) {
        errors.push('El campo "extra" debe ser un objeto clave-valor plano.');
      } else {
        const entries = Object.entries(input.extra);
        if (entries.length > MAX_EXTRA_KEYS) {
          errors.push(`El campo "extra" admite como m\xE1ximo ${MAX_EXTRA_KEYS} propiedades.`);
        } else {
          for (const [rawKey, rawVal] of entries) {
            const cleanKey = stripControlChars(rawKey).trim();
            if (!cleanKey || cleanKey.length > MAX_EXTRA_KEY_LEN) {
              errors.push(`Clave inv\xE1lida en "extra": longitud permitida 1-${MAX_EXTRA_KEY_LEN}.`);
              continue;
            }
            if (typeof rawVal === "string") {
              const cleanVal = stripControlChars(rawVal, true).trim();
              if (cleanVal.length > MAX_EXTRA_VALUE_LEN) {
                errors.push(`El valor de "extra.${cleanKey}" excede ${MAX_EXTRA_VALUE_LEN} caracteres.`);
                continue;
              }
              normalizedExtra[cleanKey] = cleanVal;
            } else if (typeof rawVal === "number") {
              if (!Number.isFinite(rawVal)) {
                errors.push(`El valor num\xE9rico de "extra.${cleanKey}" debe ser finito.`);
                continue;
              }
              normalizedExtra[cleanKey] = rawVal;
            } else if (typeof rawVal === "boolean") {
              normalizedExtra[cleanKey] = rawVal;
            } else {
              errors.push(`Tipo no permitido en "extra.${cleanKey}" (solo string, number o boolean).`);
            }
          }
        }
      }
    }
    if (errors.length > 0) {
      return { valid: false, errors };
    }
    return {
      valid: true,
      errors: [],
      data: {
        formId,
        name,
        email,
        subject,
        message,
        extra: normalizedExtra
      }
    };
  }
  function evaluateSpamSignals(input) {
    const signals = [];
    const hpWebsite = typeof input.website === "string" ? input.website.trim() : "";
    const hpUnderscore = typeof input._hp === "string" ? input._hp.trim() : "";
    const honeypotTriggered = hpWebsite.length > 0 || hpUnderscore.length > 0;
    if (honeypotTriggered) {
      signals.push("honeypot_triggered");
    }
    let elapsedMs;
    if (typeof input.elapsedMs === "number" && Number.isFinite(input.elapsedMs)) {
      elapsedMs = input.elapsedMs;
    } else if (typeof input.startedAtMs === "number" && Number.isFinite(input.startedAtMs)) {
      const submittedAt = typeof input.submittedAtMs === "number" && Number.isFinite(input.submittedAtMs) ? input.submittedAtMs : Date.now();
      elapsedMs = submittedAt - input.startedAtMs;
    }
    if (elapsedMs !== void 0 && elapsedMs < MIN_HUMAN_FILL_MS) {
      signals.push("too_fast");
    }
    const combinedText = [
      typeof input.name === "string" ? input.name : "",
      typeof input.subject === "string" ? input.subject : "",
      typeof input.message === "string" ? input.message : ""
    ].join(" ");
    const urls = combinedText.match(URL_RE) ?? [];
    const urlCount = urls.length;
    if (urlCount > MAX_ALLOWED_URLS) {
      signals.push("excessive_links");
    }
    return {
      isSpam: signals.length > 0,
      silentAccept: honeypotTriggered,
      statusCode: honeypotTriggered ? 202 : 200,
      signals,
      urlCount
    };
  }
  function canPerformAction(role, action) {
    const allowed = RBAC_MATRIX[role];
    return Array.isArray(allowed) && allowed.includes(action);
  }
  function assertRolePermission(role, action) {
    if (!canPerformAction(role, action)) {
      throw new ForbiddenError(
        `El rol "${role}" no tiene permiso para ejecutar la acci\xF3n "${action}".`
      );
    }
  }
  function canTransitionStatus(from, to) {
    return ALLOWED_STATUS_TRANSITIONS[from].includes(to);
  }
  function transitionSubmissionStatus(submission, to, actorRole, nowIso = (/* @__PURE__ */ new Date()).toISOString()) {
    assertRolePermission(actorRole, "moderate");
    if (!canTransitionStatus(submission.status, to)) {
      throw new InvalidTransitionError(
        `Transici\xF3n de estado no permitida: "${submission.status}" -> "${to}".`
      );
    }
    return {
      ...submission,
      status: to,
      updatedAt: nowIso
    };
  }
  function renderSubmissionPreviewHtml(submission) {
    const extraItems = Object.entries(submission.extra).map(
      ([k, v]) => `<li><strong>${escapeHtml(k)}:</strong> <span>${escapeHtml(String(v))}</span></li>`
    ).join("");
    const extraSection = extraItems ? `<ul class="portaless-submission-extra">${extraItems}</ul>` : "";
    return [
      `<article class="portaless-submission-preview" data-submission-id="${escapeHtml(submission.id)}" data-form-id="${escapeHtml(submission.formId)}" data-status="${escapeHtml(submission.status)}">`,
      `  <header class="portaless-submission-header">`,
      `    <h3>${escapeHtml(submission.subject || "(Sin asunto)")}</h3>`,
      `    <p class="portaless-submission-meta">De: <span>${escapeHtml(submission.name)}</span> &lt;<span>${escapeHtml(submission.email)}</span>&gt; \xB7 Estado: <span>${escapeHtml(submission.status)}</span></p>`,
      `  </header>`,
      `  <div class="portaless-submission-body">`,
      `    <p>${escapeHtml(submission.message)}</p>`,
      `  </div>`,
      extraSection ? `  ${extraSection}` : "",
      `  <footer class="portaless-submission-footer">`,
      `    <time datetime="${escapeHtml(submission.createdAt)}">${escapeHtml(submission.createdAt)}</time>`,
      `  </footer>`,
      `</article>`
    ].filter(Boolean).join("\n");
  }
  var FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
  function neutralizeCsvCell(value) {
    const raw = value === null || value === void 0 ? "" : String(value);
    const safe = FORMULA_PREFIX_RE.test(raw) ? `'${raw}` : raw;
    if (/[",\n\r]/.test(safe)) {
      return `"${safe.replace(/"/g, '""')}"`;
    }
    return safe;
  }
  function exportSubmissionsToCsv(submissions) {
    const header = [
      "id",
      "formId",
      "status",
      "name",
      "email",
      "subject",
      "message",
      "createdAt",
      "spamSignals"
    ].join(",");
    const rows = submissions.map(
      (s) => [
        neutralizeCsvCell(s.id),
        neutralizeCsvCell(s.formId),
        neutralizeCsvCell(s.status),
        neutralizeCsvCell(s.name),
        neutralizeCsvCell(s.email),
        neutralizeCsvCell(s.subject),
        neutralizeCsvCell(s.message),
        neutralizeCsvCell(s.createdAt),
        neutralizeCsvCell(s.spamSignals.join(";"))
      ].join(",")
    );
    return [header, ...rows].join("\n");
  }
  function renderFormContract(options) {
    const formId = stripControlChars(options.formId).trim();
    if (!formId || formId.length > MAX_FORM_ID_LEN || !KEBAB_CASE_RE.test(formId)) {
      throw new Error('renderFormContract requiere un "formId" v\xE1lido en kebab-case.');
    }
    const action = stripControlChars(options.action ?? "/api/forms/submit").trim();
    if (!action || /^\s*javascript:/i.test(action)) {
      throw new Error('renderFormContract requiere un "action" seguro.');
    }
    const submitLabel = escapeHtml(options.submitLabel?.trim() || "Enviar");
    const includeSubject = options.includeSubject ?? true;
    const honeypotField = options.honeypotField === "website" ? "website" : "_hp";
    const startedAtMs = typeof options.startedAtMs === "number" && Number.isFinite(options.startedAtMs) ? Math.floor(options.startedAtMs) : Date.now();
    const subjectBlock = includeSubject ? [
      `  <div class="portaless-form-field">`,
      `    <label for="${escapeHtml(formId)}-subject">Asunto</label>`,
      `    <input id="${escapeHtml(formId)}-subject" name="subject" type="text" maxlength="${MAX_SUBJECT_LEN}">`,
      `  </div>`
    ].join("\n") : "";
    return [
      `<form class="portaless-form" method="POST" action="${escapeHtml(action)}" data-portaless-form="${escapeHtml(formId)}">`,
      `  <input type="hidden" name="formId" value="${escapeHtml(formId)}">`,
      `  <input type="hidden" name="startedAtMs" value="${escapeHtml(String(startedAtMs))}">`,
      `  <div class="portaless-hp-field" aria-hidden="true">`,
      `    <label for="${escapeHtml(formId)}-${honeypotField}">No completar este campo</label>`,
      `    <input id="${escapeHtml(formId)}-${honeypotField}" name="${honeypotField}" type="text" value="" tabindex="-1" autocomplete="off" aria-hidden="true">`,
      `  </div>`,
      `  <div class="portaless-form-field">`,
      `    <label for="${escapeHtml(formId)}-name">Nombre</label>`,
      `    <input id="${escapeHtml(formId)}-name" name="name" type="text" required maxlength="${MAX_NAME_LEN}">`,
      `  </div>`,
      `  <div class="portaless-form-field">`,
      `    <label for="${escapeHtml(formId)}-email">Correo electr\xF3nico</label>`,
      `    <input id="${escapeHtml(formId)}-email" name="email" type="email" required maxlength="${MAX_EMAIL_LEN}">`,
      `  </div>`,
      subjectBlock,
      `  <div class="portaless-form-field">`,
      `    <label for="${escapeHtml(formId)}-message">Mensaje</label>`,
      `    <textarea id="${escapeHtml(formId)}-message" name="message" required maxlength="${MAX_MESSAGE_LEN}"></textarea>`,
      `  </div>`,
      `  <button class="portaless-form-submit" type="submit">${submitLabel}</button>`,
      `</form>`
    ].filter(Boolean).join("\n");
  }
  function L(en, es, zh, pt) {
    return { en, es, zh, pt };
  }
  var UI_SHORT_TEXT_MAX = 160;
  var UI_STRING_MAX = 1e3;
  var UI_MAX_TABLE_ROWS = 100;
  var FORBIDDEN_UI_ACTION_SCHEMES = ["http:", "https:", "javascript:", "data:", "vbscript:", "file:", "blob:"];
  function isSafeFormsUiAction(value) {
    if (typeof value !== "string" || value.length === 0 || value.length > UI_STRING_MAX) return false;
    if (/[\u0000-\u0020\u007f-\u009f\\]/.test(value)) return false;
    const lower = value.toLowerCase();
    for (const scheme of FORBIDDEN_UI_ACTION_SCHEMES) {
      if (lower.startsWith(scheme)) return false;
    }
    if (!value.startsWith("/") || value.startsWith("//")) {
      return false;
    }
    return true;
  }
  function uiCell(value) {
    const text = stripControlChars(typeof value === "string" ? value : String(value ?? ""));
    return text.slice(0, UI_STRING_MAX);
  }
  function buildPublicFormUiSurface(options) {
    const formId = stripControlChars(options.formId).trim();
    if (!formId || formId.length > MAX_FORM_ID_LEN || !KEBAB_CASE_RE.test(formId)) {
      throw new Error('buildPublicFormUiSurface requiere un "formId" v\xE1lido en kebab-case (1..64 caracteres).');
    }
    const action = stripControlChars(options.action ?? "/api/forms/submit").trim() || "/api/forms/submit";
    if (!isSafeFormsUiAction(action)) {
      throw new Error('buildPublicFormUiSurface requiere un "action" same-origin relativo seguro (ej. /api/forms/submit).');
    }
    const includeSubject = options.includeSubject ?? true;
    const rawSubmitLabel = options.submitLabel?.trim() || "";
    const submitLabel = rawSubmitLabel ? rawSubmitLabel.slice(0, UI_SHORT_TEXT_MAX) : L("Send", "Enviar", "\u53D1\u9001", "Enviar");
    const fields = [
      {
        name: "name",
        type: "text",
        label: L("Name", "Nombre", "\u59D3\u540D", "Nome"),
        required: true,
        maxLength: MAX_NAME_LEN
      },
      {
        name: "email",
        type: "email",
        label: L("Email", "Correo electr\xF3nico", "\u7535\u5B50\u90AE\u7BB1", "E-mail"),
        required: true,
        maxLength: MAX_EMAIL_LEN
      }
    ];
    if (includeSubject) {
      fields.push({
        name: "subject",
        type: "text",
        label: L("Subject", "Asunto", "\u4E3B\u9898", "Assunto"),
        maxLength: MAX_SUBJECT_LEN
      });
    }
    fields.push({
      name: "message",
      type: "textarea",
      label: L("Message", "Mensaje", "\u7559\u8A00", "Mensagem"),
      required: true,
      // The declarative contract caps field maxLength at 1000 (SDK limit).
      maxLength: Math.min(MAX_MESSAGE_LEN, UI_STRING_MAX)
    });
    fields.push({
      name: "website",
      type: "hidden",
      label: L(
        "Leave this field empty",
        "No completar este campo",
        "\u8BF7\u52FF\u586B\u5199\u6B64\u5B57\u6BB5",
        "N\xE3o preencha este campo"
      ),
      honeypot: true
    });
    return {
      schema: "portaless-ui/v1",
      surface: "slot",
      slot: "post.footer",
      pluginId: "portaless-plugin-forms",
      blocks: [
        {
          type: "form",
          formId,
          action,
          fields,
          submitLabel,
          honeypotField: "website"
        }
      ]
    };
  }
  function computeInboxSummary(submissions) {
    let pending = 0;
    let approved = 0;
    let spam = 0;
    for (const s of submissions) {
      if (s.status === "unread") pending += 1;
      else if (s.status === "spam") spam += 1;
      else approved += 1;
    }
    return { total: submissions.length, pending, approved, spam };
  }
  function buildAdminInboxUiSurface(submissions, summary, options) {
    const stats = summary ?? computeInboxSummary(submissions);
    const rawLimit = options?.limit;
    const limit = typeof rawLimit === "number" && Number.isFinite(rawLimit) ? Math.min(UI_MAX_TABLE_ROWS, Math.max(1, Math.floor(rawLimit))) : 50;
    const shown = submissions.slice(0, limit);
    const blocks = [
      {
        type: "heading",
        level: 2,
        text: L("Forms inbox", "Bandeja de formularios", "\u8868\u5355\u6536\u4EF6\u7BB1", "Caixa de formul\xE1rios")
      },
      {
        type: "metrics",
        items: [
          { label: L("Total", "Total", "\u603B\u6570", "Total"), value: String(stats.total), tone: "neutral" },
          { label: L("Pending", "Pendientes", "\u5F85\u5904\u7406", "Pendentes"), value: String(stats.pending), tone: "warn" },
          { label: L("Approved", "Aprobados", "\u5DF2\u6279\u51C6", "Aprovados"), value: String(stats.approved), tone: "ok" },
          { label: L("Spam", "Spam", "\u5783\u573E\u90AE\u4EF6", "Spam"), value: String(stats.spam), tone: "err" }
        ]
      }
    ];
    if (submissions.length === 0) {
      blocks.push({
        type: "empty",
        title: L("No submissions yet", "A\xFAn no hay env\xEDos", "\u6682\u65E0\u63D0\u4EA4", "Ainda sem envios"),
        body: L(
          "New form submissions will appear here.",
          "Los nuevos env\xEDos de formularios aparecer\xE1n aqu\xED.",
          "\u65B0\u7684\u8868\u5355\u63D0\u4EA4\u5C06\u663E\u793A\u5728\u8FD9\u91CC\u3002",
          "Novos envios de formul\xE1rios aparecer\xE3o aqui."
        )
      });
    } else {
      const totalSignals = submissions.reduce(
        (n, s) => n + (Array.isArray(s.spamSignals) ? s.spamSignals.length : 0),
        0
      );
      blocks.push({
        type: "table",
        caption: L("Recent submissions", "Env\xEDos recientes", "\u6700\u8FD1\u63D0\u4EA4", "Envios recentes"),
        columns: [
          // F-07: the id column makes the admin renderer propagate the submission
          // id into every rowAction dispatch (rowParams are built from column keys).
          { key: "id", label: L("ID", "ID", "ID", "ID"), mono: true },
          { key: "name", label: L("Name", "Nombre", "\u59D3\u540D", "Nome") },
          { key: "email", label: L("Email", "Correo", "\u7535\u5B50\u90AE\u7BB1", "E-mail") },
          { key: "subject", label: L("Subject", "Asunto", "\u4E3B\u9898", "Assunto") },
          { key: "status", label: L("Status", "Estado", "\u72B6\u6001", "Estado") },
          { key: "received", label: L("Received", "Recibido", "\u6536\u5230", "Recebido") }
        ],
        rows: shown.map((s) => ({
          id: uiCell(s.id),
          name: uiCell(s.name),
          email: uiCell(s.email),
          subject: uiCell(s.subject) || "\u2014",
          status: uiCell(s.status),
          received: uiCell(s.createdAt)
        })),
        rowActions: [
          {
            label: L("Approve", "Aprobar", "\u6279\u51C6", "Aprovar"),
            variant: "primary",
            actionId: "approve-submission"
          },
          {
            label: L("Mark as spam", "Marcar como spam", "\u6807\u8BB0\u4E3A\u5783\u573E\u90AE\u4EF6", "Marcar como spam"),
            variant: "ghost",
            actionId: "mark-spam"
          },
          {
            label: L("Delete", "Eliminar", "\u5220\u9664", "Eliminar"),
            variant: "danger",
            actionId: "delete-submission"
          }
        ]
      });
      blocks.push({
        type: "disclosure",
        summary: L("Anti-spam details", "Detalles anti-spam", "\u53CD\u5783\u573E\u90AE\u4EF6\u8BE6\u60C5", "Detalhes anti-spam"),
        tier: "pro",
        blocks: [
          {
            type: "keyValue",
            items: [
              {
                label: L("UI schema", "Esquema UI", "UI \u6A21\u5F0F", "Esquema de UI"),
                value: "portaless-ui/v1",
                mono: true
              },
              {
                label: L("Anti-spam signals", "Se\xF1ales anti-spam", "\u53CD\u5783\u573E\u90AE\u4EF6\u4FE1\u53F7", "Sinais anti-spam"),
                value: String(totalSignals)
              },
              {
                label: L("Shown", "Mostrados", "\u5DF2\u663E\u793A", "Mostrados"),
                value: `${shown.length} / ${submissions.length}`
              }
            ]
          }
        ]
      });
    }
    return {
      schema: "portaless-ui/v1",
      surface: "admin",
      pluginId: "portaless-plugin-forms",
      title: L("Forms inbox", "Bandeja de formularios", "\u8868\u5355\u6536\u4EF6\u7BB1", "Caixa de formul\xE1rios"),
      blocks
    };
  }
  function buildCapabilityDeniedUiSurface(capability) {
    const safeCap = stripControlChars(capability).slice(0, 64) || "storage:read";
    return {
      schema: "portaless-ui/v1",
      surface: "admin",
      pluginId: "portaless-plugin-forms",
      title: L("Forms inbox", "Bandeja de formularios", "\u8868\u5355\u6536\u4EF6\u7BB1", "Caixa de formul\xE1rios"),
      blocks: [
        {
          type: "heading",
          level: 2,
          text: L("Forms inbox", "Bandeja de formularios", "\u8868\u5355\u6536\u4EF6\u7BB1", "Caixa de formul\xE1rios")
        },
        {
          type: "callout",
          tone: "warn",
          title: L("Permission required", "Permiso requerido", "\u9700\u8981\u6743\u9650", "Permiss\xE3o necess\xE1ria"),
          body: L(
            `Grant "${safeCap}" in Permissions Center to use the Forms inbox.`,
            `Concede "${safeCap}" en el Centro de Permisos para usar la bandeja de formularios.`,
            `\u8BF7\u5728\u6743\u9650\u4E2D\u5FC3\u6388\u4E88 "${safeCap}" \u4EE5\u4F7F\u7528\u8868\u5355\u6536\u4EF6\u7BB1\u3002`,
            `Conceda "${safeCap}" na Central de Permiss\xF5es para usar a caixa de formul\xE1rios.`
          )
        }
      ]
    };
  }

  // src/plugin-entry.ts
  var SANDBOX_CAPABILITY_METHODS = [
    ["storageRead", "storage:read"],
    ["storageWrite", "storage:write"]
  ];
  var SUBMISSIONS_STORAGE_KEY = "forms:submissions:v1";
  function hasCapability(ctx, cap) {
    if (ctx.grantedCapabilities instanceof Set) {
      return ctx.grantedCapabilities.has(cap);
    }
    return Array.isArray(ctx.grantedCapabilities) && ctx.grantedCapabilities.includes(cap);
  }
  function requireStorageRead(ctx) {
    if (!hasCapability(ctx, "storage:read") || !ctx.storage) {
      throw new CapabilityDeniedError("storage:read");
    }
    return ctx.storage;
  }
  function requireStorageWrite(ctx) {
    if (!hasCapability(ctx, "storage:write") || !ctx.storage) {
      throw new CapabilityDeniedError("storage:write");
    }
    return ctx.storage;
  }
  async function loadSubmissions(storage) {
    const raw = await storage.read(SUBMISSIONS_STORAGE_KEY);
    return Array.isArray(raw) ? raw : [];
  }
  function defaultId() {
    if (typeof globalThis.crypto?.randomUUID === "function") {
      return globalThis.crypto.randomUUID();
    }
    return `sub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
  async function handlePluginAction(payload, ctx) {
    const nowIso = (ctx.now ? ctx.now() : /* @__PURE__ */ new Date()).toISOString();
    switch (payload.action) {
      case "renderFormContract": {
        return {
          statusCode: 200,
          html: renderFormContract(payload.options)
        };
      }
      case "renderUiSurface": {
        const view = payload.view ?? "admin";
        if (view === "public") {
          const formOptions = payload.formOptions ?? {
            formId: "contact-form",
            action: "/api/forms/submit"
          };
          return { ok: true, ui: buildPublicFormUiSurface(formOptions) };
        }
        const storage = requireStorageRead(ctx);
        const submissions = await loadSubmissions(storage);
        return {
          ok: true,
          ui: buildAdminInboxUiSurface(submissions, void 0, { limit: payload.limit })
        };
      }
      case "submitForm": {
        const spam = evaluateSpamSignals(payload.input);
        if (spam.silentAccept) {
          return {
            statusCode: 202,
            accepted: true,
            silent: true
          };
        }
        const validation = validateSubmission(payload.input);
        if (!validation.valid || !validation.data) {
          return {
            statusCode: 400,
            accepted: false,
            errors: validation.errors
          };
        }
        const storageRead = requireStorageRead(ctx);
        const storageWrite = requireStorageWrite(ctx);
        const submissions = await loadSubmissions(storageRead);
        const entry = {
          id: ctx.generateId ? ctx.generateId() : defaultId(),
          formId: validation.data.formId,
          name: validation.data.name,
          email: validation.data.email,
          subject: validation.data.subject,
          message: validation.data.message,
          extra: validation.data.extra,
          status: spam.isSpam ? "spam" : "unread",
          spamSignals: spam.signals,
          createdAt: nowIso,
          updatedAt: nowIso
        };
        submissions.push(entry);
        await storageWrite.write(SUBMISSIONS_STORAGE_KEY, submissions);
        return {
          statusCode: 201,
          accepted: true,
          submission: entry
        };
      }
      case "listSubmissions": {
        assertRolePermission(payload.role, "list");
        const storage = requireStorageRead(ctx);
        const submissions = await loadSubmissions(storage);
        return submissions.filter((item) => {
          if (payload.formId && item.formId !== payload.formId) return false;
          if (payload.status && item.status !== payload.status) return false;
          return true;
        });
      }
      case "moderateSubmission": {
        assertRolePermission(payload.role, "moderate");
        const storageRead = requireStorageRead(ctx);
        const storageWrite = requireStorageWrite(ctx);
        const submissions = await loadSubmissions(storageRead);
        const idx = submissions.findIndex((item) => item.id === payload.id);
        if (idx === -1) {
          return { statusCode: 404, error: "Env\xEDo no encontrado." };
        }
        const updated = transitionSubmissionStatus(
          submissions[idx],
          payload.toStatus,
          payload.role,
          nowIso
        );
        submissions[idx] = updated;
        await storageWrite.write(SUBMISSIONS_STORAGE_KEY, submissions);
        return { statusCode: 200, submission: updated };
      }
      case "deleteSubmission": {
        assertRolePermission(payload.role, "delete");
        const storageRead = requireStorageRead(ctx);
        const storageWrite = requireStorageWrite(ctx);
        const submissions = await loadSubmissions(storageRead);
        const next = submissions.filter((item) => item.id !== payload.id);
        if (next.length === submissions.length) {
          return { statusCode: 404, error: "Env\xEDo no encontrado." };
        }
        await storageWrite.write(SUBMISSIONS_STORAGE_KEY, next);
        return { statusCode: 200, deleted: true, id: payload.id };
      }
      case "exportCsv": {
        assertRolePermission(payload.role, "export_csv");
        const storage = requireStorageRead(ctx);
        const submissions = await loadSubmissions(storage);
        const filtered = payload.formId ? submissions.filter((item) => item.formId === payload.formId) : submissions;
        return {
          statusCode: 200,
          contentType: "text/csv; charset=utf-8",
          csv: exportSubmissionsToCsv(filtered)
        };
      }
      case "renderPreview": {
        assertRolePermission(payload.role, "read");
        const storage = requireStorageRead(ctx);
        const submissions = await loadSubmissions(storage);
        const found = submissions.find((item) => item.id === payload.id);
        if (!found) {
          return { statusCode: 404, error: "Env\xEDo no encontrado." };
        }
        return {
          statusCode: 200,
          html: renderSubmissionPreviewHtml(found)
        };
      }
      default: {
        throw new Error(`Acci\xF3n desconocida en @portaless/plugin-forms`);
      }
    }
  }
  var plugin_entry_default = {
    handlePluginAction
  };
  var CONSOLE_ACTION_MAP = {
    "approve-submission": { action: "moderateSubmission", toStatus: "read" },
    "mark-spam": { action: "moderateSubmission", toStatus: "spam" },
    "delete-submission": { action: "deleteSubmission" }
  };
  function normalizeConsolePayload(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new Error(`Acci\xF3n desconocida en @portaless/plugin-forms`);
    }
    const envelope = payload;
    const action = typeof envelope.action === "string" ? envelope.action : "";
    const params = envelope.params && typeof envelope.params === "object" && !Array.isArray(envelope.params) ? envelope.params : envelope;
    const mapped = CONSOLE_ACTION_MAP[action];
    if (mapped) {
      const role = typeof params.role === "string" ? params.role : "admin";
      const id = typeof params.id === "string" ? params.id : "";
      if (mapped.action === "moderateSubmission") {
        return { action: "moderateSubmission", role, id, toStatus: mapped.toStatus };
      }
      return { action: "deleteSubmission", role, id };
    }
    return { ...params, action };
  }
  function resolveExplicitGrantedCapabilities(capabilities) {
    if (Array.isArray(capabilities.granted)) {
      return capabilities.granted.filter((c) => typeof c === "string");
    }
    if (Array.isArray(capabilities.grantedCapabilities)) {
      return capabilities.grantedCapabilities.filter((c) => typeof c === "string");
    }
    return null;
  }
  function isHostCapabilityDeniedError(err) {
    if (err && typeof err === "object") {
      const code = err.code;
      if (code === "CAPABILITY_DENIED" || code === "capability_denied") return true;
    }
    const msg = err instanceof Error ? err.message : String(err ?? "");
    return /CAPABILITY_DENIED|capability[ _-]?denied|no concedida|not[ _-]?granted/i.test(msg);
  }
  async function handleFormsPlugin(payload, deps) {
    const capabilities = deps?.capabilities ?? {};
    const capsRecord = capabilities;
    const explicitGranted = resolveExplicitGrantedCapabilities(capsRecord);
    const grantedCapabilities = explicitGranted !== null ? explicitGranted : SANDBOX_CAPABILITY_METHODS.filter(
      ([method]) => typeof capsRecord[method] === "function"
    ).map(([, capability]) => capability);
    const hasExplicitGrant = (cap) => explicitGranted === null || explicitGranted.includes(cap);
    const ctx = {
      grantedCapabilities,
      storage: {
        read: async (key) => {
          if (!hasExplicitGrant("storage:read") || typeof capabilities.storageRead !== "function") {
            throw new CapabilityDeniedError("storage:read");
          }
          const res = await capabilities.storageRead({ key });
          if (res && typeof res === "object" && !Array.isArray(res) && "found" in res && "value" in res) {
            const env = res;
            return env.found ? env.value : null;
          }
          return res;
        },
        write: (key, value) => {
          if (!hasExplicitGrant("storage:write") || typeof capabilities.storageWrite !== "function") {
            throw new CapabilityDeniedError("storage:write");
          }
          return capabilities.storageWrite({ key, value });
        }
      }
    };
    try {
      return await handlePluginAction(normalizeConsolePayload(payload), ctx);
    } catch (err) {
      if (err instanceof CapabilityDeniedError) {
        return {
          ok: false,
          statusCode: 403,
          error: {
            code: "CAPABILITY_DENIED",
            capability: err.capability,
            message: err.message
          },
          ui: buildCapabilityDeniedUiSurface(err.capability)
        };
      }
      if (isHostCapabilityDeniedError(err)) {
        const msg = err instanceof Error ? err.message : String(err);
        const capability = msg.includes("storage:write") ? "storage:write" : "storage:read";
        return {
          ok: false,
          statusCode: 403,
          error: {
            code: "CAPABILITY_DENIED",
            capability,
            message: msg
          },
          ui: buildCapabilityDeniedUiSurface(capability)
        };
      }
      throw err;
    }
  }
  return __toCommonJS(plugin_entry_exports);
})();
return PortalessForms.handleFormsPlugin(payload, { capabilities });
