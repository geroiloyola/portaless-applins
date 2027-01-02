import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { validateManifest } from "@portaless/plugin-sdk";
import { validateUiSurface } from "@portaless/plugin-sdk/ui";

const ROOT_DIR = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(ROOT_DIR, "..", "..");

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "manifest.json"), "utf8"));

// Exact node-isolated-vm wrapper: the entry file is inserted verbatim inside
// (async function(payload, console, fetchAllowed, capabilities) { ... }).
const WRAPPER_PREFIX = "(async function(payload, console, fetchAllowed, capabilities) {\n";
const WRAPPER_SUFFIX = "\n})";

/** Extracts the published tarball and returns the extracted dir. */
function extractPublishedTarball(): string {
  const version = manifest.version;
  const tarball = path.join(
    REPO_ROOT,
    "public",
    "packages",
    manifest.id,
    version,
    `${manifest.id}-${version}.tar.gz`
  );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "forms-sandbox-entry-"));
  execFileSync("tar", ["-xzf", tarball, "-C", dir]);
  return dir;
}

/** JSON round-trip: cross-realm vm objects carry a different Object.prototype. */
function norm<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

interface SandboxCall {
  payload: unknown;
  capabilities: Record<string, unknown>;
}

async function runEntryInWrapper(entryCode: string, call: SandboxCall) {
  const factory = vm.runInNewContext(WRAPPER_PREFIX + entryCode + WRAPPER_SUFFIX) as (
    payload: unknown,
    console: Console,
    fetchAllowed: unknown,
    capabilities: unknown
  ) => Promise<unknown>;
  let fetchCalls = 0;
  const result = await factory(call.payload, console, async () => {
    fetchCalls += 1;
    throw new Error("egress forbidden");
  }, call.capabilities);
  return { result: norm(result), fetchCalls };
}

function makeCapabilities(initial: unknown[] = []) {
  const store = new Map<string, unknown>([["forms:submissions:v1", initial]]);
  return {
    storageRead: async ({ key }: { key: string }) => store.get(key) ?? null,
    storageWrite: async ({ key, value }: { key: string; value: unknown }) => {
      store.set(key, value);
    },
    _store: store,
  };
}

describe("sandbox entry (node-isolated-vm wrapper exacto) — dist/plugin-entry.js del tarball", () => {
  it("el entry del .tar.gz publicado tiene 0 sentencias import/export", () => {
    const dir = extractPublishedTarball();
    try {
      const packedManifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
      expect(packedManifest.entry).toBe("dist/plugin-entry.js");
      const entryCode = fs.readFileSync(path.join(dir, packedManifest.entry), "utf8");
      expect(entryCode).not.toMatch(/^\s*import\s/m);
      expect(entryCode).not.toMatch(/^\s*export\s/m);
      expect(entryCode).not.toMatch(/\brequire\s*\(/);
      expect(entryCode.trimEnd().endsWith("return PortalessForms.handleFormsPlugin(payload, { capabilities });")).toBe(true);

      const manifestCheck = validateManifest(packedManifest);
      expect(manifestCheck.errors).toEqual([]);
      expect(manifestCheck.valid).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("renderUiSurface view public devuelve { ok, ui } válida bajo el wrapper", async () => {
    const dir = extractPublishedTarball();
    try {
      const entryCode = fs.readFileSync(path.join(dir, "dist", "plugin-entry.js"), "utf8");
      const { result, fetchCalls } = await runEntryInWrapper(entryCode, {
        payload: {
          action: "renderUiSurface",
          view: "public",
          formOptions: { formId: "contact-us", action: "/api/forms/submit" },
        },
        capabilities: makeCapabilities(),
      });
      const res = result as { ok: boolean; ui: unknown };
      expect(res.ok).toBe(true);
      const validation = validateUiSurface(res.ui);
      expect(validation.errors).toEqual([]);
      expect(validation.valid).toBe(true);
      expect(fetchCalls).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("submitForm persiste y renderUiSurface admin (default) valida con el inbox", async () => {
    const dir = extractPublishedTarball();
    try {
      const entryCode = fs.readFileSync(path.join(dir, "dist", "plugin-entry.js"), "utf8");
      const capabilities = makeCapabilities();

      const submit = await runEntryInWrapper(entryCode, {
        payload: {
          action: "submitForm",
          input: {
            formId: "contact-us",
            name: "Alan Turing",
            email: "alan@example.com",
            message: "Mensaje legítimo",
            elapsedMs: 5000,
          },
        },
        capabilities,
      });
      expect((submit.result as { statusCode: number }).statusCode).toBe(201);

      const admin = await runEntryInWrapper(entryCode, {
        payload: { action: "renderUiSurface" },
        capabilities,
      });
      const res = admin.result as { ok: boolean; ui: { blocks: Array<{ type: string }> } };
      expect(res.ok).toBe(true);
      expect(res.ui.blocks.map((b) => b.type)).toContain("table");
      const validation = validateUiSurface(res.ui);
      expect(validation.errors).toEqual([]);
      expect(validation.valid).toBe(true);

      // listSubmissions con rol viewer sigue funcionando bajo el wrapper
      const list = await runEntryInWrapper(entryCode, {
        payload: { action: "listSubmissions", role: "viewer" },
        capabilities,
      });
      expect((list.result as unknown[]).length).toBe(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sin capacidades storage el modo admin falla closed devolviendo CAPABILITY_DENIED + UI honesta", async () => {
    const dir = extractPublishedTarball();
    try {
      const entryCode = fs.readFileSync(path.join(dir, "dist", "plugin-entry.js"), "utf8");
      const { result } = await runEntryInWrapper(entryCode, {
        payload: { action: "renderUiSurface", view: "admin" },
        capabilities: {},
      });
      const res = result as { ok: boolean; statusCode: number; error: { code: string; capability: string }; ui: unknown };
      expect(res.ok).toBe(false);
      expect(res.statusCode).toBe(403);
      expect(res.error.code).toBe("CAPABILITY_DENIED");
      expect(res.error.capability).toBe("storage:read");
      expect(validateUiSurface(res.ui).valid).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("renderFormContract (acción previa) sigue intacta bajo el wrapper", async () => {
    const dir = extractPublishedTarball();
    try {
      const entryCode = fs.readFileSync(path.join(dir, "dist", "plugin-entry.js"), "utf8");
      const { result } = await runEntryInWrapper(entryCode, {
        payload: {
          action: "renderFormContract",
          options: { formId: "contact-us", action: "/api/forms/submit", startedAtMs: 1700000000000 },
        },
        capabilities: makeCapabilities(),
      });
      const res = result as { statusCode: number; html: string };
      expect(res.statusCode).toBe(200);
      expect(res.html).toContain("<form");
      expect(res.html).toContain('data-portaless-form="contact-us"');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// F-07 / F-12: consola admin sobre dist/plugin-entry.js (working tree) bajo
// el wrapper literal de node-isolated-vm.
// ---------------------------------------------------------------------------

describe("F-07/F-12: acciones de consola admin (dist/plugin-entry.js, wrapper literal)", () => {
  function workingTreeEntryCode(): string {
    return fs.readFileSync(path.join(ROOT_DIR, "dist", "plugin-entry.js"), "utf8");
  }

  function makeSubmission(overrides: Record<string, unknown> = {}) {
    return {
      id: "sub-1",
      formId: "contact-us",
      name: "Ada Lovelace",
      email: "ada@example.com",
      subject: "Consulta",
      message: "Hola equipo de Portaless.",
      extra: {},
      status: "unread",
      spamSignals: [],
      createdAt: "2026-11-28T12:00:00.000Z",
      updatedAt: "2026-11-28T12:00:00.000Z",
      ...overrides,
    };
  }

  it("F-07: renderUiSurface admin emite la columna id (rowParams propaga id a las rowActions)", async () => {
    const capabilities = makeCapabilities([makeSubmission({ id: "sub-9" })]);
    const { result, fetchCalls } = await runEntryInWrapper(workingTreeEntryCode(), {
      payload: { action: "renderUiSurface", view: "admin" },
      capabilities,
    });
    const res = result as { ok: boolean; ui: { blocks: Array<Record<string, unknown>> } };
    expect(res.ok).toBe(true);
    const table = res.ui.blocks.find((b) => b.type === "table") as {
      columns: Array<{ key: string }>;
      rows: Array<Record<string, unknown>>;
    };
    expect(table.columns.map((c) => c.key)).toContain("id");
    expect(table.rows[0].id).toBe("sub-9");
    expect(validateUiSurface(res.ui).valid).toBe(true);
    expect(fetchCalls).toBe(0);
  });

  it("F-12: { action: \"approve-submission\", params: { id } } modera a read sin rol del cliente", async () => {
    const capabilities = makeCapabilities([makeSubmission({ id: "sub-1", status: "unread" })]);
    const { result, fetchCalls } = await runEntryInWrapper(workingTreeEntryCode(), {
      payload: { action: "approve-submission", params: { id: "sub-1" } },
      capabilities,
    });
    const res = result as { statusCode: number; submission: { id: string; status: string } };
    expect(res.statusCode).toBe(200);
    expect(res.submission.id).toBe("sub-1");
    expect(res.submission.status).toBe("read");
    const stored = capabilities._store.get("forms:submissions:v1") as Array<{ status: string }>;
    expect(stored[0].status).toBe("read");
    expect(fetchCalls).toBe(0);
  });

  it("F-12: { action: \"mark-spam\", params: { id } } modera a spam sin rol del cliente", async () => {
    const capabilities = makeCapabilities([makeSubmission({ id: "sub-2", status: "unread" })]);
    const { result } = await runEntryInWrapper(workingTreeEntryCode(), {
      payload: { action: "mark-spam", params: { id: "sub-2" } },
      capabilities,
    });
    const res = result as { statusCode: number; submission: { id: string; status: string } };
    expect(res.statusCode).toBe(200);
    expect(res.submission.status).toBe("spam");
  });

  it("F-12: { action: \"delete-submission\", params: { id } } elimina el envío sin rol del cliente", async () => {
    const capabilities = makeCapabilities([
      makeSubmission({ id: "sub-3" }),
      makeSubmission({ id: "sub-4" }),
    ]);
    const { result } = await runEntryInWrapper(workingTreeEntryCode(), {
      payload: { action: "delete-submission", params: { id: "sub-3" } },
      capabilities,
    });
    const res = result as { statusCode: number; deleted: boolean; id: string };
    expect(res.statusCode).toBe(200);
    expect(res.deleted).toBe(true);
    expect(res.id).toBe("sub-3");
    const stored = capabilities._store.get("forms:submissions:v1") as Array<{ id: string }>;
    expect(stored.map((s) => s.id)).toEqual(["sub-4"]);
  });

  it("F-12: rol explícito sin permiso (viewer) sigue fail-closed con ForbiddenError", async () => {
    const capabilities = makeCapabilities([makeSubmission({ id: "sub-5" })]);
    await expect(
      runEntryInWrapper(workingTreeEntryCode(), {
        payload: { action: "approve-submission", params: { id: "sub-5", role: "viewer" } },
        capabilities,
      })
    ).rejects.toThrow(/viewer/);
    await expect(
      runEntryInWrapper(workingTreeEntryCode(), {
        payload: { action: "delete-submission", params: { id: "sub-5", role: "viewer" } },
        capabilities,
      })
    ).rejects.toThrow(/viewer/);
    // el envío sigue intacto
    const stored = capabilities._store.get("forms:submissions:v1") as Array<{ status: string }>;
    expect(stored[0].status).toBe("unread");
  });

  it("F-12: payload plano canónico (moderateSubmission con rol) sigue funcionando", async () => {
    const capabilities = makeCapabilities([makeSubmission({ id: "sub-6", status: "unread" })]);
    const { result } = await runEntryInWrapper(workingTreeEntryCode(), {
      payload: { action: "moderateSubmission", role: "editor", id: "sub-6", toStatus: "read" },
      capabilities,
    });
    const res = result as { statusCode: number; submission: { status: string } };
    expect(res.statusCode).toBe(200);
    expect(res.submission.status).toBe("read");
  });

  it("F-12 adversarial: con wrapper estilo node-isolated-vm (métodos presentes que cuentan llamadas, granted: []) hace exactamente 0 llamadas al puente y devuelve CAPABILITY_DENIED", async () => {
    let readCalls = 0;
    let writeCalls = 0;
    const isolatedVmStyleCaps = {
      granted: [] as string[],
      storageRead: async () => {
        readCalls += 1;
        throw new Error("Host bridge denied storage:read");
      },
      storageWrite: async () => {
        writeCalls += 1;
        throw new Error("Host bridge denied storage:write");
      },
    };

    const adminRes = await runEntryInWrapper(workingTreeEntryCode(), {
      payload: { action: "renderUiSurface", view: "admin" },
      capabilities: isolatedVmStyleCaps,
    });
    const adminBody = adminRes.result as {
      ok: boolean;
      statusCode: number;
      error: { code: string; capability: string };
      ui: unknown;
    };
    expect(readCalls).toBe(0);
    expect(writeCalls).toBe(0);
    expect(adminBody.ok).toBe(false);
    expect(adminBody.statusCode).toBe(403);
    expect(adminBody.error.code).toBe("CAPABILITY_DENIED");
    expect(adminBody.error.capability).toBe("storage:read");
    expect(validateUiSurface(adminBody.ui).valid).toBe(true);

    // Con solo storage:read concedido, submitForm no invoca storageWrite (0 llamadas write)
    let writeOnlyCalls = 0;
    const readOnlyCaps = {
      granted: ["storage:read"],
      storageRead: async () => [],
      storageWrite: async () => {
        writeOnlyCalls += 1;
        throw new Error("Host bridge denied storage:write");
      },
    };
    const submitRes = await runEntryInWrapper(workingTreeEntryCode(), {
      payload: {
        action: "submitForm",
        input: {
          formId: "contact-us",
          name: "Alan Turing",
          email: "alan@example.com",
          message: "Sin permiso de escritura",
          elapsedMs: 5000,
        },
      },
      capabilities: readOnlyCaps,
    });
    const submitBody = submitRes.result as { ok: boolean; statusCode: number; error: { code: string; capability: string } };
    expect(writeOnlyCalls).toBe(0);
    expect(submitBody.ok).toBe(false);
    expect(submitBody.statusCode).toBe(403);
    expect(submitBody.error.code).toBe("CAPABILITY_DENIED");
    expect(submitBody.error.capability).toBe("storage:write");
  });
});
