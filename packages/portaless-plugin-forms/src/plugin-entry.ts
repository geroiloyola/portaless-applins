import {
  ALLOWED_STATUS_TRANSITIONS,
  CapabilityDeniedError,
  ForbiddenError,
  InvalidTransitionError,
  RBAC_MATRIX,
  assertRolePermission,
  buildAdminInboxUiSurface,
  buildCapabilityDeniedUiSurface,
  buildPublicFormUiSurface,
  canPerformAction,
  canTransitionStatus,
  computeInboxSummary,
  escapeHtml,
  evaluateSpamSignals,
  exportSubmissionsToCsv,
  isSafeFormsUiAction,
  neutralizeCsvCell,
  renderFormContract,
  renderSubmissionPreviewHtml,
  stripControlChars,
  transitionSubmissionStatus,
  validateSubmission,
  type ExtraFieldValue,
  type FormContractOptions,
  type FormsAction,
  type FormsInboxSummary,
  type FormsRole,
  type FormsUiSurface,
  type NormalizedSubmission,
  type RawSubmissionInput,
  type SpamEvaluationResult,
  type SpamSignal,
  type SubmissionStatus,
  type SubmissionValidationResult,
} from "./forms-engine.js";

export {
  ALLOWED_STATUS_TRANSITIONS,
  CapabilityDeniedError,
  ForbiddenError,
  InvalidTransitionError,
  RBAC_MATRIX,
  assertRolePermission,
  buildAdminInboxUiSurface,
  buildCapabilityDeniedUiSurface,
  buildPublicFormUiSurface,
  canPerformAction,
  canTransitionStatus,
  computeInboxSummary,
  escapeHtml,
  evaluateSpamSignals,
  exportSubmissionsToCsv,
  isSafeFormsUiAction,
  neutralizeCsvCell,
  renderFormContract,
  renderSubmissionPreviewHtml,
  stripControlChars,
  transitionSubmissionStatus,
  validateSubmission,
};

export type {
  ExtraFieldValue,
  FormContractOptions,
  FormsAction,
  FormsInboxSummary,
  FormsRole,
  FormsUiSurface,
  NormalizedSubmission,
  RawSubmissionInput,
  SpamEvaluationResult,
  SpamSignal,
  SubmissionStatus,
  SubmissionValidationResult,
};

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
  storageRead?(args: { key: string }): Promise<unknown>;
  storageWrite?(args: { key: string; value: unknown }): Promise<void>;
}

const SANDBOX_CAPABILITY_METHODS: ReadonlyArray<readonly [string, PluginCapability]> = [
  ["storageRead", "storage:read"],
  ["storageWrite", "storage:write"],
];

export interface PluginExecutionContext {
  grantedCapabilities: ReadonlySet<string> | readonly string[];
  storage?: PluginStorageAdapter;
  now?: () => Date;
  generateId?: () => string;
}

export type PluginActionPayload =
  | { action: "renderFormContract"; options: FormContractOptions }
  | { action: "renderUiSurface"; view?: "public" | "admin"; formOptions?: FormContractOptions; limit?: number }
  | { action: "submitForm"; input: RawSubmissionInput }
  | { action: "listSubmissions"; role: FormsRole; formId?: string; status?: SubmissionStatus }
  | { action: "moderateSubmission"; role: FormsRole; id: string; toStatus: SubmissionStatus }
  | { action: "deleteSubmission"; role: FormsRole; id: string }
  | { action: "exportCsv"; role: FormsRole; formId?: string }
  | { action: "renderPreview"; role: FormsRole; id: string };

const SUBMISSIONS_STORAGE_KEY = "forms:submissions:v1";

function hasCapability(ctx: PluginExecutionContext, cap: PluginCapability): boolean {
  if (ctx.grantedCapabilities instanceof Set) {
    return ctx.grantedCapabilities.has(cap);
  }
  return Array.isArray(ctx.grantedCapabilities) && ctx.grantedCapabilities.includes(cap);
}

function requireStorageRead(ctx: PluginExecutionContext): PluginStorageAdapter {
  if (!hasCapability(ctx, "storage:read") || !ctx.storage) {
    throw new CapabilityDeniedError("storage:read");
  }
  return ctx.storage;
}

function requireStorageWrite(ctx: PluginExecutionContext): PluginStorageAdapter {
  if (!hasCapability(ctx, "storage:write") || !ctx.storage) {
    throw new CapabilityDeniedError("storage:write");
  }
  return ctx.storage;
}

async function loadSubmissions(storage: PluginStorageAdapter): Promise<NormalizedSubmission[]> {
  const raw = await storage.read(SUBMISSIONS_STORAGE_KEY);
  return Array.isArray(raw) ? (raw as NormalizedSubmission[]) : [];
}

function defaultId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `sub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function handlePluginAction(
  payload: PluginActionPayload,
  ctx: PluginExecutionContext
): Promise<unknown> {
  const nowIso = (ctx.now ? ctx.now() : new Date()).toISOString();

  switch (payload.action) {
    case "renderFormContract": {
      return {
        statusCode: 200,
        html: renderFormContract(payload.options),
      };
    }

    case "renderUiSurface": {
      const view = payload.view ?? "admin";
      if (view === "public") {
        const formOptions = payload.formOptions ?? {
          formId: "contact-form",
          action: "/api/forms/submit",
        };
        return { ok: true, ui: buildPublicFormUiSurface(formOptions) };
      }
      const storage = requireStorageRead(ctx);
      const submissions = await loadSubmissions(storage);
      return {
        ok: true,
        ui: buildAdminInboxUiSurface(submissions, undefined, { limit: payload.limit }),
      };
    }

    case "submitForm": {
      const spam = evaluateSpamSignals(payload.input);
      if (spam.silentAccept) {
        return {
          statusCode: 202,
          accepted: true,
          silent: true,
        };
      }

      const validation = validateSubmission(payload.input);
      if (!validation.valid || !validation.data) {
        return {
          statusCode: 400,
          accepted: false,
          errors: validation.errors,
        };
      }

      const storageRead = requireStorageRead(ctx);
      const storageWrite = requireStorageWrite(ctx);
      const submissions = await loadSubmissions(storageRead);

      const entry: NormalizedSubmission = {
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
        updatedAt: nowIso,
      };

      submissions.push(entry);
      await storageWrite.write(SUBMISSIONS_STORAGE_KEY, submissions);

      return {
        statusCode: 201,
        accepted: true,
        submission: entry,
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
        return { statusCode: 404, error: "Envío no encontrado." };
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
        return { statusCode: 404, error: "Envío no encontrado." };
      }
      await storageWrite.write(SUBMISSIONS_STORAGE_KEY, next);
      return { statusCode: 200, deleted: true, id: payload.id };
    }

    case "exportCsv": {
      assertRolePermission(payload.role, "export_csv");
      const storage = requireStorageRead(ctx);
      const submissions = await loadSubmissions(storage);
      const filtered = payload.formId
        ? submissions.filter((item) => item.formId === payload.formId)
        : submissions;
      return {
        statusCode: 200,
        contentType: "text/csv; charset=utf-8",
        csv: exportSubmissionsToCsv(filtered),
      };
    }

    case "renderPreview": {
      assertRolePermission(payload.role, "read");
      const storage = requireStorageRead(ctx);
      const submissions = await loadSubmissions(storage);
      const found = submissions.find((item) => item.id === payload.id);
      if (!found) {
        return { statusCode: 404, error: "Envío no encontrado." };
      }
      return {
        statusCode: 200,
        html: renderSubmissionPreviewHtml(found),
      };
    }

    default: {
      throw new Error(`Acción desconocida en @portaless/plugin-forms`);
    }
  }
}

export default {
  handlePluginAction,
};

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
 * F-12: actionIds emitted by the portaless-ui/v1 inbox rowActions, mapped to
 * the canonical PluginActionPayload actions. run.js already guards these
 * console actions with an admin session, so a missing role defaults to
 * "admin" in this authenticated handler context; an explicit role is
 * preserved and assertRolePermission stays fail-closed (e.g. "viewer"
 * cannot moderate or delete).
 */
const CONSOLE_ACTION_MAP: Record<
  string,
  { action: "moderateSubmission"; toStatus: SubmissionStatus } | { action: "deleteSubmission" }
> = {
  "approve-submission": { action: "moderateSubmission", toStatus: "read" },
  "mark-spam": { action: "moderateSubmission", toStatus: "spam" },
  "delete-submission": { action: "deleteSubmission" },
};

/**
 * Normalizes sandbox payloads to the canonical PluginActionPayload:
 * unpacks { action, params } envelopes sent by the admin console (flat
 * payloads keep working unchanged) and maps the console rowAction
 * actionIds (approve-submission / mark-spam / delete-submission).
 */
function normalizeConsolePayload(payload: unknown): PluginActionPayload {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error(`Acción desconocida en @portaless/plugin-forms`);
  }
  const envelope = payload as Record<string, unknown>;
  const action = typeof envelope.action === "string" ? envelope.action : "";
  const params: Record<string, unknown> =
    envelope.params && typeof envelope.params === "object" && !Array.isArray(envelope.params)
      ? (envelope.params as Record<string, unknown>)
      : envelope;

  const mapped = CONSOLE_ACTION_MAP[action];
  if (mapped) {
    const role = typeof params.role === "string" ? (params.role as FormsRole) : "admin";
    const id = typeof params.id === "string" ? params.id : "";
    if (mapped.action === "moderateSubmission") {
      return { action: "moderateSubmission", role, id, toStatus: mapped.toStatus };
    }
    return { action: "deleteSubmission", role, id };
  }

  return { ...params, action } as unknown as PluginActionPayload;
}

function resolveExplicitGrantedCapabilities(
  capabilities: Record<string, unknown>
): readonly string[] | null {
  if (Array.isArray(capabilities.granted)) {
    return capabilities.granted.filter((c): c is string => typeof c === "string");
  }
  if (Array.isArray(capabilities.grantedCapabilities)) {
    return capabilities.grantedCapabilities.filter((c): c is string => typeof c === "string");
  }
  return null;
}

function isHostCapabilityDeniedError(err: unknown): boolean {
  if (err && typeof err === "object") {
    const code = (err as Record<string, unknown>).code;
    if (code === "CAPABILITY_DENIED" || code === "capability_denied") return true;
  }
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /CAPABILITY_DENIED|capability[ _-]?denied|no concedida|not[ _-]?granted/i.test(msg);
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
export async function handleFormsPlugin(
  payload: PluginActionPayload | FormsConsoleEnvelope,
  deps: { capabilities: SandboxCapabilities }
): Promise<unknown> {
  const capabilities = deps?.capabilities ?? {};
  const capsRecord = capabilities as Record<string, unknown>;
  const explicitGranted = resolveExplicitGrantedCapabilities(capsRecord);
  const grantedCapabilities =
    explicitGranted !== null
      ? explicitGranted
      : SANDBOX_CAPABILITY_METHODS.filter(
          ([method]) => typeof capsRecord[method] === "function"
        ).map(([, capability]) => capability);

  const hasExplicitGrant = (cap: PluginCapability): boolean =>
    explicitGranted === null || explicitGranted.includes(cap);

  const ctx: PluginExecutionContext = {
    grantedCapabilities,
    storage: {
      read: async (key: string) => {
        if (!hasExplicitGrant("storage:read") || typeof capabilities.storageRead !== "function") {
          throw new CapabilityDeniedError("storage:read");
        }
        const res = await capabilities.storageRead({ key });
        if (res && typeof res === "object" && !Array.isArray(res) && "found" in res && "value" in res) {
          const env = res as { found: boolean; value: unknown };
          return env.found ? env.value : null;
        }
        return res;
      },
      write: (key: string, value: unknown) => {
        if (!hasExplicitGrant("storage:write") || typeof capabilities.storageWrite !== "function") {
          throw new CapabilityDeniedError("storage:write");
        }
        return capabilities.storageWrite({ key, value });
      },
    },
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
          message: err.message,
        },
        ui: buildCapabilityDeniedUiSurface(err.capability),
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
          message: msg,
        },
        ui: buildCapabilityDeniedUiSurface(capability),
      };
    }
    throw err;
  }
}
