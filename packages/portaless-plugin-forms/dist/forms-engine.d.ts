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
export declare const ALLOWED_STATUS_TRANSITIONS: Record<SubmissionStatus, readonly SubmissionStatus[]>;
export declare const RBAC_MATRIX: Record<FormsRole, readonly FormsAction[]>;
export declare class ForbiddenError extends Error {
    readonly statusCode = 403;
    constructor(message: string);
}
export declare class CapabilityDeniedError extends ForbiddenError {
    readonly code = "CAPABILITY_DENIED";
    readonly capability: string;
    constructor(capability: string, message?: string);
}
export declare class InvalidTransitionError extends Error {
    readonly statusCode = 409;
    constructor(message: string);
}
/**
 * Strips ASCII control characters.
 * When `preserveMultiline` is true, keeps `\n` (0x0A) and `\t` (0x09).
 */
export declare function stripControlChars(value: string, preserveMultiline?: boolean): string;
export declare function escapeHtml(value: string): string;
export declare function validateSubmission(input: RawSubmissionInput): SubmissionValidationResult;
export declare function evaluateSpamSignals(input: RawSubmissionInput): SpamEvaluationResult;
export declare function canPerformAction(role: FormsRole, action: FormsAction): boolean;
export declare function assertRolePermission(role: FormsRole, action: FormsAction): void;
export declare function canTransitionStatus(from: SubmissionStatus, to: SubmissionStatus): boolean;
export declare function transitionSubmissionStatus(submission: NormalizedSubmission, to: SubmissionStatus, actorRole: FormsRole, nowIso?: string): NormalizedSubmission;
export declare function renderSubmissionPreviewHtml(submission: NormalizedSubmission): string;
export declare function neutralizeCsvCell(value: unknown): string;
export declare function exportSubmissionsToCsv(submissions: readonly NormalizedSubmission[]): string;
/**
 * Generates an HTML form contract strictly compatible with Portaless CSP A-07:
 * - 0 <script> tags
 * - 0 inline on*= event handlers
 * - 0 inline <style> tags or style= attributes
 * - Honeypot field with aria-hidden="true" and tabindex="-1"
 */
export declare function renderFormContract(options: FormContractOptions): string;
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
export type FormsUiBlock = {
    type: "heading";
    level: 2 | 3;
    text: FormsUiLocalizedText;
    subtitle?: FormsUiLocalizedText;
    tier?: string;
} | {
    type: "form";
    formId: string;
    action?: string;
    fields: FormsUiFieldSchema[];
    submitLabel: FormsUiLocalizedText;
    honeypotField?: string;
    tier?: string;
} | {
    type: "metrics";
    items: Array<{
        label: FormsUiLocalizedText;
        value: string;
        unit?: string;
        tone?: string;
    }>;
    tier?: string;
} | {
    type: "empty";
    title: FormsUiLocalizedText;
    body: FormsUiLocalizedText;
    tier?: string;
} | {
    type: "table";
    caption?: FormsUiLocalizedText;
    columns: Array<{
        key: string;
        label: FormsUiLocalizedText;
        numeric?: boolean;
        mono?: boolean;
    }>;
    rows: Array<Record<string, string | number | boolean | null>>;
    rowActions?: FormsUiActionItem[];
    tier?: string;
} | {
    type: "keyValue";
    items: Array<{
        label: FormsUiLocalizedText;
        value: string;
        mono?: boolean;
    }>;
    tier?: string;
} | {
    type: "callout";
    tone: "neutral" | "ok" | "warn" | "err" | "trust";
    title?: FormsUiLocalizedText;
    body: FormsUiLocalizedText;
    tier?: string;
} | {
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
/**
 * Local pure mirror of SDK v0.3.2 `isSafeUiFormAction` fail-closed default
 * (F-08): this Applin declares `egress: none` (no `network:fetch`), so form
 * actions MUST be same-origin single-`/` relative paths (e.g.
 * `/api/forms/submit`), bounded to `UI_STRING_MAX`, with zero spaces, control
 * characters, backslashes, or protocol-relative `//` prefixes.
 */
export declare function isSafeFormsUiAction(value: unknown): value is string;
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
export declare function buildPublicFormUiSurface(options: FormContractOptions): FormsUiSurface;
/** Computes inbox metrics. `pending` = unread, `approved` = read + archived. */
export declare function computeInboxSummary(submissions: readonly NormalizedSubmission[]): FormsInboxSummary;
/**
 * Builds the admin `portaless-ui/v1` surface for /admin/plugins/portaless-plugin-forms:
 * localized heading, metrics (total/pending/approved/spam), a serene `empty`
 * block when there are no submissions, or a bounded `table` (max 6 columns /
 * 100 rows) with symbolic rowActions plus a tier "pro" `disclosure` with
 * anti-spam keyValue metadata.
 */
export declare function buildAdminInboxUiSurface(submissions: readonly NormalizedSubmission[], summary?: FormsInboxSummary, options?: {
    limit?: number;
}): FormsUiSurface;
/**
 * Honest admin UI surface returned when a required capability (`storage:read`
 * or `storage:write`) has not been granted in the Permissions Center (F-12).
 */
export declare function buildCapabilityDeniedUiSurface(capability: string): FormsUiSurface;
