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
  if (!formId || !KEBAB_CASE_RE.test(formId)) {
    throw new Error('renderFormContract requiere un "formId" v\xE1lido en kebab-case.');
  }
  const action = stripControlChars(options.action).trim();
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

// src/plugin-entry.ts
var SUBMISSIONS_STORAGE_KEY = "forms:submissions:v1";
function hasCapability(ctx, cap) {
  if (ctx.grantedCapabilities instanceof Set) {
    return ctx.grantedCapabilities.has(cap);
  }
  return Array.isArray(ctx.grantedCapabilities) && ctx.grantedCapabilities.includes(cap);
}
function requireStorageRead(ctx) {
  if (!hasCapability(ctx, "storage:read") || !ctx.storage) {
    throw new ForbiddenError('Capacidad requerida no concedida: "storage:read".');
  }
  return ctx.storage;
}
function requireStorageWrite(ctx) {
  if (!hasCapability(ctx, "storage:write") || !ctx.storage) {
    throw new ForbiddenError('Capacidad requerida no concedida: "storage:write".');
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
export {
  ALLOWED_STATUS_TRANSITIONS,
  ForbiddenError,
  InvalidTransitionError,
  RBAC_MATRIX,
  assertRolePermission,
  canPerformAction,
  canTransitionStatus,
  plugin_entry_default as default,
  escapeHtml,
  evaluateSpamSignals,
  exportSubmissionsToCsv,
  handlePluginAction,
  neutralizeCsvCell,
  renderFormContract,
  renderSubmissionPreviewHtml,
  stripControlChars,
  transitionSubmissionStatus,
  validateSubmission
};
