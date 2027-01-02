export type SubmissionStatus = "unread" | "read" | "archived" | "spam";
export type FormsRole = "viewer" | "editor" | "admin";
export type FormsAction = "list" | "read" | "moderate" | "delete" | "export_csv";
export type SpamSignal = "honeypot_triggered" | "too_fast" | "excessive_links";

export interface RawSubmissionInput {
  formId: unknown;
  name: unknown;
  email: unknown;
  subject?: unknown;
  message: unknown;
  extra?: unknown;
  website?: unknown;
  _hp?: unknown;
  elapsedMs?: unknown;
  startedAtMs?: unknown;
  submittedAtMs?: unknown;
}

export type ExtraFieldValue = string | number | boolean;

export interface NormalizedSubmission {
  id: string;
  formId: string;
  name: string;
  email: string;
  subject: string;
  message: string;
  extra: Record<string, ExtraFieldValue>;
  status: SubmissionStatus;
  spamSignals: SpamSignal[];
  createdAt: string;
  updatedAt: string;
}

export interface SubmissionValidationResult {
  valid: boolean;
  errors: string[];
  data?: {
    formId: string;
    name: string;
    email: string;
    subject: string;
    message: string;
    extra: Record<string, ExtraFieldValue>;
  };
}

export interface SpamEvaluationResult {
  isSpam: boolean;
  silentAccept: boolean;
  statusCode: 200 | 202;
  signals: SpamSignal[];
  urlCount: number;
}

export interface FormContractOptions {
  formId: string;
  action?: string;
  submitLabel?: string;
  includeSubject?: boolean;
  honeypotField?: "_hp" | "website";
  startedAtMs?: number;
}

const KEBAB_CASE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URL_RE = /(?:https?:\/\/|www\.)[^\s<>"']+/gi;

const MAX_FORM_ID_LEN = 64;
const MAX_NAME_LEN = 120;
const MAX_EMAIL_LEN = 254;
const MAX_SUBJECT_LEN = 160;
const MAX_MESSAGE_LEN = 5000;
const MAX_EXTRA_KEYS = 16;
const MAX_EXTRA_KEY_LEN = 64;
const MAX_EXTRA_VALUE_LEN = 500;
const MIN_HUMAN_FILL_MS = 2000;
const MAX_ALLOWED_URLS = 3;

export const ALLOWED_STATUS_TRANSITIONS: Record<SubmissionStatus, readonly SubmissionStatus[]> = {
  unread: ["read", "archived", "spam"],
  read: ["unread", "archived", "spam"],
  archived: ["unread", "read", "spam"],
  spam: ["unread", "read", "archived"],
};

export const RBAC_MATRIX: Record<FormsRole, readonly FormsAction[]> = {
  viewer: ["list", "read"],
  editor: ["list", "read", "moderate"],
  admin: ["list", "read", "moderate", "delete", "export_csv"],
};

export class ForbiddenError extends Error {
  readonly statusCode = 403;
  constructor(message: string) {
    super(message);
    this.name = "ForbiddenError";
  }
}

export class CapabilityDeniedError extends ForbiddenError {
  readonly code = "CAPABILITY_DENIED";
  readonly capability: string;
  constructor(capability: string, message?: string) {
    super(message ?? `Capacidad requerida no concedida: "${capability}".`);
    this.name = "CapabilityDeniedError";
    this.capability = capability;
  }
}

export class InvalidTransitionError extends Error {
  readonly statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = "InvalidTransitionError";
  }
}

/**
 * Strips ASCII control characters.
 * When `preserveMultiline` is true, keeps `\n` (0x0A) and `\t` (0x09).
 */
export function stripControlChars(value: string, preserveMultiline = false): string {
  if (preserveMultiline) {
    return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  }
  return value.replace(/[\u0000-\u001F\u007F]/g, "");
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/\//g, "&#x2F;");
}

export function validateSubmission(input: RawSubmissionInput): SubmissionValidationResult {
  const errors: string[] = [];

  if (!input || typeof input !== "object") {
    return { valid: false, errors: ["El cuerpo del envío debe ser un objeto."] };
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
    errors.push(`El campo "email" debe ser un correo válido de hasta ${MAX_EMAIL_LEN} caracteres.`);
  }

  let subject = "";
  if (input.subject !== undefined && input.subject !== null) {
    if (typeof input.subject !== "string") {
      errors.push('El campo "subject" debe ser texto.');
    } else {
      subject = stripControlChars(input.subject).trim();
      if (subject.length > MAX_SUBJECT_LEN) {
        errors.push(`El campo "subject" no puede exceder ${MAX_SUBJECT_LEN} caracteres.`);
      }
    }
  }

  const message =
    typeof input.message === "string" ? stripControlChars(input.message, true).trim() : "";
  if (message.length < 1 || message.length > MAX_MESSAGE_LEN) {
    errors.push(`El campo "message" debe tener entre 1 y ${MAX_MESSAGE_LEN} caracteres.`);
  }

  const normalizedExtra: Record<string, ExtraFieldValue> = {};
  if (input.extra !== undefined && input.extra !== null) {
    if (typeof input.extra !== "object" || Array.isArray(input.extra)) {
      errors.push('El campo "extra" debe ser un objeto clave-valor plano.');
    } else {
      const entries = Object.entries(input.extra as Record<string, unknown>);
      if (entries.length > MAX_EXTRA_KEYS) {
        errors.push(`El campo "extra" admite como máximo ${MAX_EXTRA_KEYS} propiedades.`);
      } else {
        for (const [rawKey, rawVal] of entries) {
          const cleanKey = stripControlChars(rawKey).trim();
          if (!cleanKey || cleanKey.length > MAX_EXTRA_KEY_LEN) {
            errors.push(`Clave inválida en "extra": longitud permitida 1-${MAX_EXTRA_KEY_LEN}.`);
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
              errors.push(`El valor numérico de "extra.${cleanKey}" debe ser finito.`);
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
      extra: normalizedExtra,
    },
  };
}

export function evaluateSpamSignals(input: RawSubmissionInput): SpamEvaluationResult {
  const signals: SpamSignal[] = [];

  const hpWebsite = typeof input.website === "string" ? input.website.trim() : "";
  const hpUnderscore = typeof input._hp === "string" ? input._hp.trim() : "";
  const honeypotTriggered = hpWebsite.length > 0 || hpUnderscore.length > 0;

  if (honeypotTriggered) {
    signals.push("honeypot_triggered");
  }

  let elapsedMs: number | undefined;
  if (typeof input.elapsedMs === "number" && Number.isFinite(input.elapsedMs)) {
    elapsedMs = input.elapsedMs;
  } else if (
    typeof input.startedAtMs === "number" &&
    Number.isFinite(input.startedAtMs)
  ) {
    const submittedAt =
      typeof input.submittedAtMs === "number" && Number.isFinite(input.submittedAtMs)
        ? input.submittedAtMs
        : Date.now();
    elapsedMs = submittedAt - input.startedAtMs;
  }

  if (elapsedMs !== undefined && elapsedMs < MIN_HUMAN_FILL_MS) {
    signals.push("too_fast");
  }

  const combinedText = [
    typeof input.name === "string" ? input.name : "",
    typeof input.subject === "string" ? input.subject : "",
    typeof input.message === "string" ? input.message : "",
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
    urlCount,
  };
}

export function canPerformAction(role: FormsRole, action: FormsAction): boolean {
  const allowed = RBAC_MATRIX[role];
  return Array.isArray(allowed) && allowed.includes(action);
}

export function assertRolePermission(role: FormsRole, action: FormsAction): void {
  if (!canPerformAction(role, action)) {
    throw new ForbiddenError(
      `El rol "${role}" no tiene permiso para ejecutar la acción "${action}".`
    );
  }
}

export function canTransitionStatus(from: SubmissionStatus, to: SubmissionStatus): boolean {
  return ALLOWED_STATUS_TRANSITIONS[from].includes(to);
}

export function transitionSubmissionStatus(
  submission: NormalizedSubmission,
  to: SubmissionStatus,
  actorRole: FormsRole,
  nowIso: string = new Date().toISOString()
): NormalizedSubmission {
  assertRolePermission(actorRole, "moderate");
  if (!canTransitionStatus(submission.status, to)) {
    throw new InvalidTransitionError(
      `Transición de estado no permitida: "${submission.status}" -> "${to}".`
    );
  }
  return {
    ...submission,
    status: to,
    updatedAt: nowIso,
  };
}

export function renderSubmissionPreviewHtml(submission: NormalizedSubmission): string {
  const extraItems = Object.entries(submission.extra)
    .map(
      ([k, v]) =>
        `<li><strong>${escapeHtml(k)}:</strong> <span>${escapeHtml(String(v))}</span></li>`
    )
    .join("");

  const extraSection = extraItems
    ? `<ul class="portaless-submission-extra">${extraItems}</ul>`
    : "";

  return [
    `<article class="portaless-submission-preview" data-submission-id="${escapeHtml(submission.id)}" data-form-id="${escapeHtml(submission.formId)}" data-status="${escapeHtml(submission.status)}">`,
    `  <header class="portaless-submission-header">`,
    `    <h3>${escapeHtml(submission.subject || "(Sin asunto)")}</h3>`,
    `    <p class="portaless-submission-meta">De: <span>${escapeHtml(submission.name)}</span> &lt;<span>${escapeHtml(submission.email)}</span>&gt; · Estado: <span>${escapeHtml(submission.status)}</span></p>`,
    `  </header>`,
    `  <div class="portaless-submission-body">`,
    `    <p>${escapeHtml(submission.message)}</p>`,
    `  </div>`,
    extraSection ? `  ${extraSection}` : "",
    `  <footer class="portaless-submission-footer">`,
    `    <time datetime="${escapeHtml(submission.createdAt)}">${escapeHtml(submission.createdAt)}</time>`,
    `  </footer>`,
    `</article>`,
  ]
    .filter(Boolean)
    .join("\n");
}

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

export function neutralizeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const safe = FORMULA_PREFIX_RE.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function exportSubmissionsToCsv(submissions: readonly NormalizedSubmission[]): string {
  const header = [
    "id",
    "formId",
    "status",
    "name",
    "email",
    "subject",
    "message",
    "createdAt",
    "spamSignals",
  ].join(",");

  const rows = submissions.map((s) =>
    [
      neutralizeCsvCell(s.id),
      neutralizeCsvCell(s.formId),
      neutralizeCsvCell(s.status),
      neutralizeCsvCell(s.name),
      neutralizeCsvCell(s.email),
      neutralizeCsvCell(s.subject),
      neutralizeCsvCell(s.message),
      neutralizeCsvCell(s.createdAt),
      neutralizeCsvCell(s.spamSignals.join(";")),
    ].join(",")
  );

  return [header, ...rows].join("\n");
}

/**
 * Generates an HTML form contract strictly compatible with Portaless CSP A-07:
 * - 0 <script> tags
 * - 0 inline on*= event handlers
 * - 0 inline <style> tags or style= attributes
 * - Honeypot field with aria-hidden="true" and tabindex="-1"
 */
export function renderFormContract(options: FormContractOptions): string {
  const formId = stripControlChars(options.formId).trim();
  if (!formId || formId.length > MAX_FORM_ID_LEN || !KEBAB_CASE_RE.test(formId)) {
    throw new Error('renderFormContract requiere un "formId" válido en kebab-case.');
  }
  const action = stripControlChars(options.action ?? "/api/forms/submit").trim();
  if (!action || /^\s*javascript:/i.test(action)) {
    throw new Error('renderFormContract requiere un "action" seguro.');
  }

  const submitLabel = escapeHtml(options.submitLabel?.trim() || "Enviar");
  const includeSubject = options.includeSubject ?? true;
  const honeypotField = options.honeypotField === "website" ? "website" : "_hp";
  const startedAtMs =
    typeof options.startedAtMs === "number" && Number.isFinite(options.startedAtMs)
      ? Math.floor(options.startedAtMs)
      : Date.now();

  const subjectBlock = includeSubject
    ? [
        `  <div class="portaless-form-field">`,
        `    <label for="${escapeHtml(formId)}-subject">Asunto</label>`,
        `    <input id="${escapeHtml(formId)}-subject" name="subject" type="text" maxlength="${MAX_SUBJECT_LEN}">`,
        `  </div>`,
      ].join("\n")
    : "";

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
    `    <label for="${escapeHtml(formId)}-email">Correo electrónico</label>`,
    `    <input id="${escapeHtml(formId)}-email" name="email" type="email" required maxlength="${MAX_EMAIL_LEN}">`,
    `  </div>`,
    subjectBlock,
    `  <div class="portaless-form-field">`,
    `    <label for="${escapeHtml(formId)}-message">Mensaje</label>`,
    `    <textarea id="${escapeHtml(formId)}-message" name="message" required maxlength="${MAX_MESSAGE_LEN}"></textarea>`,
    `  </div>`,
    `  <button class="portaless-form-submit" type="submit">${submitLabel}</button>`,
    `</form>`,
  ]
    .filter(Boolean)
    .join("\n");
}

// ---------------------------------------------------------------------------
// portaless-ui/v1 declarative surfaces (v0.3.0 SDK contract)
//
// Pure JSON constructors — no HTML, no CSS, no external imports. The bundle
// stays self-contained for isolated-vm. Validation against the normative
// contract happens in tests via `@portaless/plugin-sdk/ui` validateUiSurface.
// ---------------------------------------------------------------------------

export type FormsUiLocale = "en" | "es" | "zh" | "pt";
export type FormsUiLocalizedText = string | Partial<Record<FormsUiLocale, string>>;

export interface FormsUiFieldSchema {
  name: string;
  type: "text" | "email" | "textarea" | "select" | "checkbox" | "number" | "hidden";
  label: FormsUiLocalizedText;
  required?: boolean;
  maxLength?: number;
  placeholder?: FormsUiLocalizedText;
  honeypot?: boolean;
}

export interface FormsUiActionItem {
  label: FormsUiLocalizedText;
  variant?: "primary" | "ghost" | "danger";
  actionId?: string;
  href?: string;
}

export type FormsUiBlock =
  | {
      type: "heading";
      level: 2 | 3;
      text: FormsUiLocalizedText;
      subtitle?: FormsUiLocalizedText;
      tier?: string;
    }
  | {
      type: "form";
      formId: string;
      action?: string;
      fields: FormsUiFieldSchema[];
      submitLabel: FormsUiLocalizedText;
      honeypotField?: string;
      tier?: string;
    }
  | {
      type: "metrics";
      items: Array<{
        label: FormsUiLocalizedText;
        value: string;
        unit?: string;
        tone?: string;
      }>;
      tier?: string;
    }
  | {
      type: "empty";
      title: FormsUiLocalizedText;
      body: FormsUiLocalizedText;
      tier?: string;
    }
  | {
      type: "table";
      caption?: FormsUiLocalizedText;
      columns: Array<{ key: string; label: FormsUiLocalizedText; numeric?: boolean; mono?: boolean }>;
      rows: Array<Record<string, string | number | boolean | null>>;
      rowActions?: FormsUiActionItem[];
      tier?: string;
    }
  | {
      type: "keyValue";
      items: Array<{ label: FormsUiLocalizedText; value: string; mono?: boolean }>;
      tier?: string;
    }
  | {
      type: "callout";
      tone: "neutral" | "ok" | "warn" | "err" | "trust";
      title?: FormsUiLocalizedText;
      body: FormsUiLocalizedText;
      tier?: string;
    }
  | {
      type: "disclosure";
      summary: FormsUiLocalizedText;
      blocks: FormsUiBlock[];
      defaultOpen?: boolean;
      tier?: string;
    };

export interface FormsUiSurface {
  schema: "portaless-ui/v1";
  surface: "admin" | "slot";
  slot?: string;
  pluginId?: string;
  title?: FormsUiLocalizedText;
  blocks: FormsUiBlock[];
}

export interface FormsInboxSummary {
  total: number;
  pending: number;
  approved: number;
  spam: number;
}

/** Localized text in the 4 contract locales (en, es, zh, pt). */
function L(en: string, es: string, zh: string, pt: string): FormsUiLocalizedText {
  return { en, es, zh, pt };
}

/** portaless-ui/v1 short-text limit for labels/titles (SDK UI_LIMITS). */
const UI_SHORT_TEXT_MAX = 160;
/** portaless-ui/v1 max string length (SDK UI_LIMITS.maxStringLength). */
const UI_STRING_MAX = 1000;
/** portaless-ui/v1 max table rows (SDK UI_LIMITS.maxTableRows). */
const UI_MAX_TABLE_ROWS = 100;

const FORBIDDEN_UI_ACTION_SCHEMES = ["http:", "https:", "javascript:", "data:", "vbscript:", "file:", "blob:"];

/**
 * Local pure mirror of SDK v0.3.2 `isSafeUiFormAction` fail-closed default
 * (F-08): this Applin declares `egress: none` (no `network:fetch`), so form
 * actions MUST be same-origin single-`/` relative paths (e.g.
 * `/api/forms/submit`), bounded to `UI_STRING_MAX`, with zero spaces, control
 * characters, backslashes, or protocol-relative `//` prefixes.
 */
export function isSafeFormsUiAction(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > UI_STRING_MAX) return false;
  // Control chars, spaces and backslashes are never allowed.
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

/** Defensive table-cell normalizer: no control chars, bounded length. */
function uiCell(value: unknown): string {
  const text = stripControlChars(typeof value === "string" ? value : String(value ?? ""));
  return text.slice(0, UI_STRING_MAX);
}

/**
 * Builds the public `portaless-ui/v1` surface (slot `post.footer`) for a form,
 * mapping `FormContractOptions`. Emits a single declarative `form` block with
 * localized labels in en/es/zh/pt. Never uses `actionId` (forbidden in slot
 * surfaces); `action` defaults to `/api/forms/submit` and MUST be a same-origin
 * single-`/` relative path (F-08, `isSafeUiFormAction`).
 *
 * Honeypot note: `_hp` is not a valid portaless-ui/v1 identifier (identifiers
 * must start with [a-z0-9]), so the declarative surface uses the `website`
 * honeypot field — `evaluateSpamSignals` treats `website` and `_hp`
 * identically (honeypot_triggered + silentAccept), so anti-spam behavior is
 * preserved. `startedAtMs` is likewise not representable (camelCase), so the
 * declarative form relies on honeypot + link analysis; hosts may still append
 * timing out-of-band.
 */
export function buildPublicFormUiSurface(options: FormContractOptions): FormsUiSurface {
  const formId = stripControlChars(options.formId).trim();
  if (!formId || formId.length > MAX_FORM_ID_LEN || !KEBAB_CASE_RE.test(formId)) {
    throw new Error('buildPublicFormUiSurface requiere un "formId" válido en kebab-case (1..64 caracteres).');
  }
  const action = stripControlChars(options.action ?? "/api/forms/submit").trim() || "/api/forms/submit";
  if (!isSafeFormsUiAction(action)) {
    throw new Error('buildPublicFormUiSurface requiere un "action" same-origin relativo seguro (ej. /api/forms/submit).');
  }

  const includeSubject = options.includeSubject ?? true;
  const rawSubmitLabel = options.submitLabel?.trim() || "";
  const submitLabel: FormsUiLocalizedText = rawSubmitLabel
    ? rawSubmitLabel.slice(0, UI_SHORT_TEXT_MAX)
    : L("Send", "Enviar", "发送", "Enviar");

  const fields: FormsUiFieldSchema[] = [
    {
      name: "name",
      type: "text",
      label: L("Name", "Nombre", "姓名", "Nome"),
      required: true,
      maxLength: MAX_NAME_LEN,
    },
    {
      name: "email",
      type: "email",
      label: L("Email", "Correo electrónico", "电子邮箱", "E-mail"),
      required: true,
      maxLength: MAX_EMAIL_LEN,
    },
  ];
  if (includeSubject) {
    fields.push({
      name: "subject",
      type: "text",
      label: L("Subject", "Asunto", "主题", "Assunto"),
      maxLength: MAX_SUBJECT_LEN,
    });
  }
  fields.push({
    name: "message",
    type: "textarea",
    label: L("Message", "Mensaje", "留言", "Mensagem"),
    required: true,
    // The declarative contract caps field maxLength at 1000 (SDK limit).
    maxLength: Math.min(MAX_MESSAGE_LEN, UI_STRING_MAX),
  });
  fields.push({
    name: "website",
    type: "hidden",
    label: L(
      "Leave this field empty",
      "No completar este campo",
      "请勿填写此字段",
      "Não preencha este campo"
    ),
    honeypot: true,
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
        honeypotField: "website",
      },
    ],
  };
}

/** Computes inbox metrics. `pending` = unread, `approved` = read + archived. */
export function computeInboxSummary(
  submissions: readonly NormalizedSubmission[]
): FormsInboxSummary {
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

/**
 * Builds the admin `portaless-ui/v1` surface for /admin/plugins/portaless-plugin-forms:
 * localized heading, metrics (total/pending/approved/spam), a serene `empty`
 * block when there are no submissions, or a bounded `table` (max 6 columns /
 * 100 rows) with symbolic rowActions plus a tier "pro" `disclosure` with
 * anti-spam keyValue metadata.
 */
export function buildAdminInboxUiSurface(
  submissions: readonly NormalizedSubmission[],
  summary?: FormsInboxSummary,
  options?: { limit?: number }
): FormsUiSurface {
  const stats = summary ?? computeInboxSummary(submissions);
  const rawLimit = options?.limit;
  const limit =
    typeof rawLimit === "number" && Number.isFinite(rawLimit)
      ? Math.min(UI_MAX_TABLE_ROWS, Math.max(1, Math.floor(rawLimit)))
      : 50;
  const shown = submissions.slice(0, limit);

  const blocks: FormsUiBlock[] = [
    {
      type: "heading",
      level: 2,
      text: L("Forms inbox", "Bandeja de formularios", "表单收件箱", "Caixa de formulários"),
    },
    {
      type: "metrics",
      items: [
        { label: L("Total", "Total", "总数", "Total"), value: String(stats.total), tone: "neutral" },
        { label: L("Pending", "Pendientes", "待处理", "Pendentes"), value: String(stats.pending), tone: "warn" },
        { label: L("Approved", "Aprobados", "已批准", "Aprovados"), value: String(stats.approved), tone: "ok" },
        { label: L("Spam", "Spam", "垃圾邮件", "Spam"), value: String(stats.spam), tone: "err" },
      ],
    },
  ];

  if (submissions.length === 0) {
    blocks.push({
      type: "empty",
      title: L("No submissions yet", "Aún no hay envíos", "暂无提交", "Ainda sem envios"),
      body: L(
        "New form submissions will appear here.",
        "Los nuevos envíos de formularios aparecerán aquí.",
        "新的表单提交将显示在这里。",
        "Novos envios de formulários aparecerão aqui."
      ),
    });
  } else {
    const totalSignals = submissions.reduce(
      (n, s) => n + (Array.isArray(s.spamSignals) ? s.spamSignals.length : 0),
      0
    );
    blocks.push({
      type: "table",
      caption: L("Recent submissions", "Envíos recientes", "最近提交", "Envios recentes"),
      columns: [
        // F-07: the id column makes the admin renderer propagate the submission
        // id into every rowAction dispatch (rowParams are built from column keys).
        { key: "id", label: L("ID", "ID", "ID", "ID"), mono: true },
        { key: "name", label: L("Name", "Nombre", "姓名", "Nome") },
        { key: "email", label: L("Email", "Correo", "电子邮箱", "E-mail") },
        { key: "subject", label: L("Subject", "Asunto", "主题", "Assunto") },
        { key: "status", label: L("Status", "Estado", "状态", "Estado") },
        { key: "received", label: L("Received", "Recibido", "收到", "Recebido") },
      ],
      rows: shown.map((s) => ({
        id: uiCell(s.id),
        name: uiCell(s.name),
        email: uiCell(s.email),
        subject: uiCell(s.subject) || "—",
        status: uiCell(s.status),
        received: uiCell(s.createdAt),
      })),
      rowActions: [
        {
          label: L("Approve", "Aprobar", "批准", "Aprovar"),
          variant: "primary",
          actionId: "approve-submission",
        },
        {
          label: L("Mark as spam", "Marcar como spam", "标记为垃圾邮件", "Marcar como spam"),
          variant: "ghost",
          actionId: "mark-spam",
        },
        {
          label: L("Delete", "Eliminar", "删除", "Eliminar"),
          variant: "danger",
          actionId: "delete-submission",
        },
      ],
    });
    blocks.push({
      type: "disclosure",
      summary: L("Anti-spam details", "Detalles anti-spam", "反垃圾邮件详情", "Detalhes anti-spam"),
      tier: "pro",
      blocks: [
        {
          type: "keyValue",
          items: [
            {
              label: L("UI schema", "Esquema UI", "UI 模式", "Esquema de UI"),
              value: "portaless-ui/v1",
              mono: true,
            },
            {
              label: L("Anti-spam signals", "Señales anti-spam", "反垃圾邮件信号", "Sinais anti-spam"),
              value: String(totalSignals),
            },
            {
              label: L("Shown", "Mostrados", "已显示", "Mostrados"),
              value: `${shown.length} / ${submissions.length}`,
            },
          ],
        },
      ],
    });
  }

  return {
    schema: "portaless-ui/v1",
    surface: "admin",
    pluginId: "portaless-plugin-forms",
    title: L("Forms inbox", "Bandeja de formularios", "表单收件箱", "Caixa de formulários"),
    blocks,
  };
}

/**
 * Honest admin UI surface returned when a required capability (`storage:read`
 * or `storage:write`) has not been granted in the Permissions Center (F-12).
 */
export function buildCapabilityDeniedUiSurface(capability: string): FormsUiSurface {
  const safeCap = stripControlChars(capability).slice(0, 64) || "storage:read";
  return {
    schema: "portaless-ui/v1",
    surface: "admin",
    pluginId: "portaless-plugin-forms",
    title: L("Forms inbox", "Bandeja de formularios", "表单收件箱", "Caixa de formulários"),
    blocks: [
      {
        type: "heading",
        level: 2,
        text: L("Forms inbox", "Bandeja de formularios", "表单收件箱", "Caixa de formulários"),
      },
      {
        type: "callout",
        tone: "warn",
        title: L("Permission required", "Permiso requerido", "需要权限", "Permissão necessária"),
        body: L(
          `Grant "${safeCap}" in Permissions Center to use the Forms inbox.`,
          `Concede "${safeCap}" en el Centro de Permisos para usar la bandeja de formularios.`,
          `请在权限中心授予 "${safeCap}" 以使用表单收件箱。`,
          `Conceda "${safeCap}" na Central de Permissões para usar a caixa de formulários.`
        ),
      },
    ],
  };
}
