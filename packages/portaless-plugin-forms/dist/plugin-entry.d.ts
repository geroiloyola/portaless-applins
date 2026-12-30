import { ALLOWED_STATUS_TRANSITIONS, ForbiddenError, InvalidTransitionError, RBAC_MATRIX, assertRolePermission, buildAdminInboxUiSurface, buildPublicFormUiSurface, canPerformAction, canTransitionStatus, computeInboxSummary, escapeHtml, evaluateSpamSignals, exportSubmissionsToCsv, isSafeFormsUiAction, neutralizeCsvCell, renderFormContract, renderSubmissionPreviewHtml, stripControlChars, transitionSubmissionStatus, validateSubmission, type ExtraFieldValue, type FormContractOptions, type FormsAction, type FormsInboxSummary, type FormsRole, type FormsUiSurface, type NormalizedSubmission, type RawSubmissionInput, type SpamEvaluationResult, type SpamSignal, type SubmissionStatus, type SubmissionValidationResult } from "./forms-engine.js";
export { ALLOWED_STATUS_TRANSITIONS, ForbiddenError, InvalidTransitionError, RBAC_MATRIX, assertRolePermission, buildAdminInboxUiSurface, buildPublicFormUiSurface, canPerformAction, canTransitionStatus, computeInboxSummary, escapeHtml, evaluateSpamSignals, exportSubmissionsToCsv, isSafeFormsUiAction, neutralizeCsvCell, renderFormContract, renderSubmissionPreviewHtml, stripControlChars, transitionSubmissionStatus, validateSubmission, };
export type { ExtraFieldValue, FormContractOptions, FormsAction, FormsInboxSummary, FormsRole, FormsUiSurface, NormalizedSubmission, RawSubmissionInput, SpamEvaluationResult, SpamSignal, SubmissionStatus, SubmissionValidationResult, };
export type PluginCapability = "storage:read" | "storage:write";
export interface PluginStorageAdapter {
    read(key: string): Promise<unknown>;
    write(key: string, value: unknown): Promise<void>;
}
export interface PluginExecutionContext {
    grantedCapabilities: ReadonlySet<string> | readonly string[];
    storage?: PluginStorageAdapter;
    now?: () => Date;
    generateId?: () => string;
}
export type PluginActionPayload = {
    action: "renderFormContract";
    options: FormContractOptions;
} | {
    action: "renderUiSurface";
    view?: "public" | "admin";
    formOptions?: FormContractOptions;
    limit?: number;
} | {
    action: "submitForm";
    input: RawSubmissionInput;
} | {
    action: "listSubmissions";
    role: FormsRole;
    formId?: string;
    status?: SubmissionStatus;
} | {
    action: "moderateSubmission";
    role: FormsRole;
    id: string;
    toStatus: SubmissionStatus;
} | {
    action: "deleteSubmission";
    role: FormsRole;
    id: string;
} | {
    action: "exportCsv";
    role: FormsRole;
    formId?: string;
} | {
    action: "renderPreview";
    role: FormsRole;
    id: string;
};
export declare function handlePluginAction(payload: PluginActionPayload, ctx: PluginExecutionContext): Promise<unknown>;
declare const _default: {
    handlePluginAction: typeof handlePluginAction;
};
export default _default;
