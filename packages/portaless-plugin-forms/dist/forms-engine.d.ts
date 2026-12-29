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
    action: string;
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
