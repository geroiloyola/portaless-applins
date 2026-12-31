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

  it("sin capacidades storage el modo admin falla closed (ForbiddenError)", async () => {
    const dir = extractPublishedTarball();
    try {
      const entryCode = fs.readFileSync(path.join(dir, "dist", "plugin-entry.js"), "utf8");
      await expect(
        runEntryInWrapper(entryCode, {
          payload: { action: "renderUiSurface", view: "admin" },
          capabilities: {},
        })
      ).rejects.toThrow(/storage:read/);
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
