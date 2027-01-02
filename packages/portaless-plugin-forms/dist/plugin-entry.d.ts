import { ALLOWED_STATUS_TRANSITIONS, CapabilityDeniedError, ForbiddenError, InvalidTransitionError, RBAC_MATRIX, assertRolePermission, buildAdminInboxUiSurface, buildCapabilityDeniedUiSurface, buildPublicFormUiSurface, canPerformAction, canTransitionStatus, computeInboxSummary, escapeHtml, evaluateSpamSignals, exportSubmissionsToCsv, isSafeFormsUiAction, neutralizeCsvCell, renderFormContract, renderSubmissionPreviewHtml, stripControlChars, transitionSubmissionStatus, validateSubmission, type ExtraFieldValue, type FormContractOptions, type FormsAction, type FormsInboxSummary, type FormsRole, type FormsUiSurface, type NormalizedSubmission, type RawSubmissionInput, type SpamEvaluationResult, type SpamSignal, type SubmissionStatus, type SubmissionValidationResult } from "./forms-engine.js";
export { ALLOWED_STATUS_TRANSITIONS, CapabilityDeniedError, ForbiddenError, InvalidTransitionError, RBAC_MATRIX, assertRolePermission, buildAdminInboxUiSurface, buildCapabilityDeniedUiSurface, buildPublicFormUiSurface, canPerformAction, canTransitionStatus, computeInboxSummary, escapeHtml, evaluateSpamSignals, exportSubmissionsToCsv, isSafeFormsUiAction, neutralizeCsvCell, renderFormContract, renderSubmissionPreviewHtml, stripControlChars, transitionSubmissionStatus, validateSubmission, };
export type { ExtraFieldValue, FormContractOptions, FormsAction, FormsInboxSummary, FormsRole, FormsUiSurface, NormalizedSubmission, RawSubmissionInput, SpamEvaluationResult, SpamSignal, SubmissionStatus, SubmissionValidationResult, };
export type PluginCapability = "storage:read" | "storage:write";
export interface PluginStorageAdapter {
    read(key: string): Promise<unknown>;
    write(key: string, value: unknown): Promise<void>;
}
/**
 * Capabilities object as injected by the Portaless sandbox
 * (node-isolated-vm wrapper). When `granted` or `grantedCapabilities` is
 * present, it is the authoritative source of granted capabilities (F-12);
 * method presence is never treated as proof of a grant.
 */
export interface SandboxCapabilities {
    readonly granted?: readonly string[];
    readonly grantedCapabilities?: readonly string[];
    storageRead?(args: {
        key: string;
    }): Promise<unknown>;
    storageWrite?(args: {
        key: string;
        value: unknown;
    }): Promise<void>;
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
/**
 * Admin-console envelope dispatched by applin-app-controller.ts:
 *   runPlugin({ action: dispatch.actionId, params: dispatch.params })
 * where `params` are the rowParams the renderer builds from the
 * portaless-ui/v1 table column keys (F-07: the inbox table includes `id`).
 */
export interface FormsConsoleEnvelope {
    action: string;
    params?: Record<string, unknown>;
}
/**
 * Sandbox entry point (v0.2.2): the built `dist/plugin-entry.js` is a classic
 * script (0 import / 0 export statements) whose last line is
 *   return PortalessForms.handleFormsPlugin(payload, { capabilities });
 * inside the node-isolated-vm wrapper
 *   (async function(payload, console, fetchAllowed, capabilities) { ... }).
 * It reads explicit granted capability lists (`capabilities.granted` /
 * `capabilities.grantedCapabilities`) first so missing grants result in 0 host
 * bridge calls and a clean `CAPABILITY_DENIED` result with an honest UI
 * surface (F-12).
 */
export declare function handleFormsPlugin(payload: PluginActionPayload | FormsConsoleEnvelope, deps: {
    capabilities: SandboxCapabilities;
}): Promise<unknown>;
