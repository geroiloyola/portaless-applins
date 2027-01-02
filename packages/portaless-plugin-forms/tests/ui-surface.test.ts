import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { validateUiSurface } from "@portaless/plugin-sdk/ui";
import { validateManifest } from "@portaless/plugin-sdk";
import {
  buildAdminInboxUiSurface,
  buildPublicFormUiSurface,
  computeInboxSummary,
  evaluateSpamSignals,
  handlePluginAction,
  renderFormContract,
  type NormalizedSubmission,
} from "../src/plugin-entry.js";

const ROOT_DIR = path.resolve(import.meta.dirname, "..");

function makeMemoryStorage(initial: unknown[] = []) {
  const store = new Map<string, unknown>([["forms:submissions:v1", initial]]);
  return {
    async read(key: string) {
      return store.get(key);
    },
    async write(key: string, value: unknown) {
      store.set(key, value);
    },
  };
}

function makeSubmission(overrides: Partial<NormalizedSubmission> = {}): NormalizedSubmission {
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

function makeCtx(submissions: NormalizedSubmission[] = []) {
  return {
    grantedCapabilities: new Set(["storage:read", "storage:write"]),
    storage: makeMemoryStorage(submissions),
    now: () => new Date("2026-11-28T15:00:00.000Z"),
    generateId: () => "sub-fixed-1",
  };
}

const NO_RAW_HTML_RE = /<(form|script|div|style|iframe|img|button)\b|\sstyle\s*=|\son\w+\s*=|javascript:/i;

describe("buildPublicFormUiSurface (portaless-ui/v1, slot post.footer)", () => {
  it("emite una UiSurface válida según validateUiSurface del SDK v0.3.1", () => {
    const ui = buildPublicFormUiSurface({
      formId: "contact-us",
      action: "/api/forms/submit",
    });
    const res = validateUiSurface(ui);
    expect(res.errors).toEqual([]);
    expect(res.valid).toBe(true);
    expect(ui.schema).toBe("portaless-ui/v1");
    expect(ui.surface).toBe("slot");
    expect(ui.slot).toBe("post.footer");
    expect(ui.pluginId).toBe("portaless-plugin-forms");
  });

  it("mapea los campos tipados con etiquetas en los 4 idiomas y sin actionId", () => {
    const ui = buildPublicFormUiSurface({
      formId: "contact-us",
      action: "/api/forms/submit",
      submitLabel: "Send us a note",
      includeSubject: true,
    });
    const form = ui.blocks[0];
    expect(form.type).toBe("form");
    if (form.type !== "form") throw new Error("expected form block");
    expect(form.actionId).toBeUndefined();
    expect(form.action).toBe("/api/forms/submit");
    expect(form.formId).toBe("contact-us");
    expect(form.honeypotField).toBe("website");

    const names = form.fields.map((f) => f.name);
    expect(names).toEqual(["name", "email", "subject", "message", "website"]);
    const types = form.fields.map((f) => f.type);
    expect(types).toEqual(["text", "email", "text", "textarea", "hidden"]);

    for (const field of form.fields) {
      expect(typeof field.label).toBe("object");
      const label = field.label as Record<string, string>;
      expect(Object.keys(label).sort()).toEqual(["en", "es", "pt", "zh"]);
      for (const locale of ["en", "es", "zh", "pt"]) {
        expect(label[locale].length).toBeGreaterThan(0);
      }
    }
    const honeypot = form.fields.find((f) => f.name === "website");
    expect(honeypot?.honeypot).toBe(true);

    // sin subject cuando includeSubject: false y action por defecto /api/forms/submit
    const noSubject = buildPublicFormUiSurface({
      formId: "contact-us",
      includeSubject: false,
    });
    const noSubjectForm = noSubject.blocks[0];
    if (noSubjectForm.type !== "form") throw new Error("expected form block");
    expect(noSubjectForm.action).toBe("/api/forms/submit");
    expect(noSubjectForm.fields.map((f) => f.name)).not.toContain("subject");
    expect(validateUiSurface(noSubject).valid).toBe(true);
  });

  it("el honeypot declarativo (website) sigue disparando la detección anti-spam", () => {
    const ui = buildPublicFormUiSurface({ formId: "contact-us", action: "/api/forms/submit" });
    const form = ui.blocks[0];
    if (form.type !== "form") throw new Error("expected form block");
    const honeypotName = form.honeypotField as string;
    const spam = evaluateSpamSignals({
      formId: "contact-us",
      name: "Bot",
      email: "bot@example.com",
      message: "spam",
      [honeypotName]: "filled-by-bot",
      elapsedMs: 5000,
    });
    expect(spam.signals).toContain("honeypot_triggered");
    expect(spam.silentAccept).toBe(true);
    expect(spam.statusCode).toBe(202);
  });

  it("F-08: rechaza actions externas https://, esquemas inseguros y formId inválidos (fail-closed)", () => {
    for (const badAction of [
      "https://example.invalid/collect",
      "https://example.com/forms/submit",
      "javascript:alert(1)",
      "http://example.com/submit",
      "//evil.com/submit",
      "/\\evil.com/submit",
      "https://user:pass@example.com/submit",
      "data:text/html,abc",
    ]) {
      expect(() =>
        buildPublicFormUiSurface({ formId: "contact-us", action: badAction })
      ).toThrow();
    }
    expect(() =>
      buildPublicFormUiSurface({ formId: "Not_Kebab", action: "/ok" })
    ).toThrow();
    expect(() =>
      buildPublicFormUiSurface({ formId: "a".repeat(65), action: "/api/forms/submit" })
    ).toThrow();
  });

  it("no contiene HTML/CSS/JS crudo en ninguna parte de la superficie", () => {
    const ui = buildPublicFormUiSurface({
      formId: "contact-us",
      action: "/api/forms/submit",
      submitLabel: "Send us a note",
    });
    expect(JSON.stringify(ui)).not.toMatch(NO_RAW_HTML_RE);
  });
});

describe("buildAdminInboxUiSurface (portaless-ui/v1, surface admin)", () => {
  it("inbox vacío: bloque empty sereno y superficie válida", () => {
    const ui = buildAdminInboxUiSurface([]);
    const res = validateUiSurface(ui);
    expect(res.errors).toEqual([]);
    expect(res.valid).toBe(true);
    const types = ui.blocks.map((b) => b.type);
    expect(types).toContain("heading");
    expect(types).toContain("metrics");
    expect(types).toContain("empty");
    expect(types).not.toContain("table");
  });

  it("con envíos: metrics + table acotada + rowActions simbólicos + disclosure tier pro", () => {
    const submissions = [
      makeSubmission({ id: "s1", status: "unread" }),
      makeSubmission({ id: "s2", status: "read", name: "Grace Hopper" }),
      makeSubmission({ id: "s3", status: "spam", spamSignals: ["too_fast", "excessive_links"] }),
      makeSubmission({ id: "s4", status: "archived" }),
    ];
    const summary = computeInboxSummary(submissions);
    expect(summary).toEqual({ total: 4, pending: 1, approved: 2, spam: 1 });

    const ui = buildAdminInboxUiSurface(submissions, summary);
    const res = validateUiSurface(ui);
    expect(res.errors).toEqual([]);
    expect(res.valid).toBe(true);

    const types = ui.blocks.map((b) => b.type);
    expect(types).toEqual(["heading", "metrics", "table", "disclosure"]);

    const table = ui.blocks.find((b) => b.type === "table");
    if (!table || table.type !== "table") throw new Error("expected table block");
    expect(table.columns.length).toBeLessThanOrEqual(6);
    expect(table.rows.length).toBeLessThanOrEqual(100);
    // F-07: la columna id propaga rowParams.id a cada acción de fila.
    expect(table.columns.map((c) => c.key)).toEqual([
      "id",
      "name",
      "email",
      "subject",
      "status",
      "received",
    ]);
    expect(table.rows[0].id).toBe("s1");
    expect(table.rowActions?.map((a) => a.actionId)).toEqual([
      "approve-submission",
      "mark-spam",
      "delete-submission",
    ]);

    const disclosure = ui.blocks.find((b) => b.type === "disclosure");
    if (!disclosure || disclosure.type !== "disclosure") throw new Error("expected disclosure");
    expect(disclosure.tier).toBe("pro");
    expect(disclosure.blocks[0].type).toBe("keyValue");

    // límite de filas respetado
    const many = Array.from({ length: 120 }, (_, i) => makeSubmission({ id: `s${i}` }));
    const limited = buildAdminInboxUiSurface(many, undefined, { limit: 10 });
    const limitedTable = limited.blocks.find((b) => b.type === "table");
    if (!limitedTable || limitedTable.type !== "table") throw new Error("expected table");
    expect(limitedTable.rows).toHaveLength(10);
    expect(validateUiSurface(limited).valid).toBe(true);

    // nunca más de 100 filas aunque se pida más
    const capped = buildAdminInboxUiSurface(many, undefined, { limit: 500 });
    const cappedTable = capped.blocks.find((b) => b.type === "table");
    if (!cappedTable || cappedTable.type !== "table") throw new Error("expected table");
    expect(cappedTable.rows).toHaveLength(100);
    expect(validateUiSurface(capped).valid).toBe(true);
  });

  it("no contiene HTML/CSS/JS crudo en el markup emitido por el builder", () => {
    const ui = buildAdminInboxUiSurface([
      makeSubmission({ name: "Ada Lovelace", subject: "Consulta" }),
    ]);
    expect(JSON.stringify(ui)).not.toMatch(NO_RAW_HTML_RE);
    expect(validateUiSurface(ui).valid).toBe(true);
  });

  it("los datos de usuario se transportan como datos JSON, no como markup", () => {
    const ui = buildAdminInboxUiSurface([
      makeSubmission({
        name: '<script>alert("xss")</script>',
        subject: '<img src=x onerror="alert(1)">',
      }),
    ]);
    // La superficie sigue siendo válida: el contenido viaja como string JSON
    // (el renderer del host lo escapa), no como etiquetas interpretadas.
    expect(validateUiSurface(ui).valid).toBe(true);
    expect(JSON.stringify(ui)).toContain('"<script>alert(\\"xss\\")</script>"');
  });
});

describe("handlePluginAction renderUiSurface", () => {
  it("view public devuelve { ok: true, ui } válida sin pedir storage", async () => {
    const ctx = { grantedCapabilities: new Set<string>() };
    const res = (await handlePluginAction(
      {
        action: "renderUiSurface",
        view: "public",
        formOptions: { formId: "contact-us", action: "/api/forms/submit" },
      },
      ctx
    )) as { ok: boolean; ui: unknown };
    expect(res.ok).toBe(true);
    const validation = validateUiSurface(res.ui);
    expect(validation.errors).toEqual([]);
    expect(validation.valid).toBe(true);
  });

  it("view admin (default) lee el inbox desde storage:read y valida", async () => {
    const res = (await handlePluginAction(
      { action: "renderUiSurface" },
      makeCtx([makeSubmission()])
    )) as { ok: boolean; ui: { blocks: Array<{ type: string }> } };
    expect(res.ok).toBe(true);
    const validation = validateUiSurface(res.ui);
    expect(validation.errors).toEqual([]);
    expect(validation.valid).toBe(true);
    expect(res.ui.blocks.map((b) => b.type)).toContain("table");
  });

  it("view admin sin capacidad storage:read falla closed", async () => {
    const ctx = { grantedCapabilities: new Set<string>() };
    await expect(
      handlePluginAction({ action: "renderUiSurface", view: "admin" }, ctx)
    ).rejects.toThrow(/storage:read/);
  });

  it("view admin con inbox vacío emite bloque empty válido", async () => {
    const res = (await handlePluginAction(
      { action: "renderUiSurface", view: "admin" },
      makeCtx([])
    )) as { ok: boolean; ui: { blocks: Array<{ type: string }> } };
    expect(res.ok).toBe(true);
    expect(res.ui.blocks.map((b) => b.type)).toContain("empty");
    expect(validateUiSurface(res.ui).valid).toBe(true);
  });
});

describe("Retrocompatibilidad y manifiestos", () => {
  it("renderFormContract y las acciones previas siguen intactas", async () => {
    const html = renderFormContract({
      formId: "contact-us",
      action: "/api/forms/submit",
      startedAtMs: 1700000000000,
    });
    expect(html).toContain("<form");
    expect(html).toContain('data-portaless-form="contact-us"');

    const ctx = makeCtx([]);
    const submit = (await handlePluginAction(
      {
        action: "submitForm",
        input: {
          formId: "contact-us",
          name: "Alan Turing",
          email: "alan@example.com",
          message: "Mensaje legítimo",
          elapsedMs: 5000,
        },
      },
      ctx
    )) as { statusCode: number; accepted: boolean };
    expect(submit.statusCode).toBe(201);
    expect(submit.accepted).toBe(true);

    const list = (await handlePluginAction(
      { action: "listSubmissions", role: "viewer" },
      ctx
    )) as NormalizedSubmission[];
    expect(list).toHaveLength(1);
  });

  it("validateManifest del SDK pasa en verde para manifest.json", () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, "manifest.json"), "utf8")
    );
    const res = validateManifest(manifest);
    expect(res.errors).toEqual([]);
    expect(res.valid).toBe(true);
  });

  it("el entry dist/plugin-entry.js es script clásico autocontenido (0 import/export) con return de sandbox", () => {
    const bundle = fs.readFileSync(path.join(ROOT_DIR, "dist", "plugin-entry.js"), "utf8");
    expect(bundle).not.toMatch(/^\s*import\s/m);
    expect(bundle).not.toMatch(/^\s*export\s/m);
    expect(bundle).not.toMatch(/\brequire\s*\(/);
    expect(bundle).toContain("renderUiSurface");
    // última línea: return del wrapper de node-isolated-vm
    expect(bundle.trimEnd().endsWith("return PortalessForms.handleFormsPlugin(payload, { capabilities });")).toBe(true);
  });

  it("el módulo ESM separado dist/plugin-entry.esm.js conserva los exports para consumidores", () => {
    const esm = fs.readFileSync(path.join(ROOT_DIR, "dist", "plugin-entry.esm.js"), "utf8");
    expect(esm).toMatch(/^\s*export\s/m);
    expect(esm).toContain("handleFormsPlugin");
    expect(esm).toContain("renderUiSurface");
  });
});
