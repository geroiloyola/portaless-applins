import { ALLOWED_STATUS_TRANSITIONS, ForbiddenError, InvalidTransitionError, RBAC_MATRIX, assertRolePermission, canPerformAction, canTransitionStatus, escapeHtml, evaluateSpamSignals, exportSubmissionsToCsv, neutralizeCsvCell, renderFormContract, renderSubmissionPreviewHtml, stripControlChars, transitionSubmissionStatus, validateSubmission, type ExtraFieldValue, type FormContractOptions, type FormsAction, type FormsRole, type NormalizedSubmission, type RawSubmissionInput, type SpamEvaluationResult, type SpamSignal, type SubmissionStatus, type SubmissionValidationResult } from "./forms-engine.js";
export { ALLOWED_STATUS_TRANSITIONS, ForbiddenError, InvalidTransitionError, RBAC_MATRIX, assertRolePermission, canPerformAction, canTransitionStatus, escapeHtml, evaluateSpamSignals, exportSubmissionsToCsv, neutralizeCsvCell, renderFormContract, renderSubmissionPreviewHtml, stripControlChars, transitionSubmissionStatus, validateSubmission, };
export type { ExtraFieldValue, FormContractOptions, FormsAction, FormsRole, NormalizedSubmission, RawSubmissionInput, SpamEvaluationResult, SpamSignal, SubmissionStatus, SubmissionValidationResult, };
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
