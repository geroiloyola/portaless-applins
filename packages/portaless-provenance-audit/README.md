# Portaless Provenance Audit (`portaless-provenance-audit`)

Official Portaless Applin (`v0.2.0`, requires Portaless `^2.3.7`) that produces
**declared-provenance audit reports** over PageStore metadata, with a
**`portaless-ui/v1` admin surface**.

- **Capabilities:** `content:read`, `storage:read`, `storage:write`
- **Network Egress:** `none` (no `network:fetch`, no `email:send`)
- **Runtime:** `javascript` (sandboxed, isolated-vm)
- **Report schema:** `portaless-provenance-audit-report/v1`
- **UI contract:** `portaless-ui/v1` (surface `admin`, 4 locales `en`/`es`/`zh`/`pt`)
- **Signature:** `portaless-plugin-signature/v2` (`Ed25519 + ML-DSA-65`)
- **License:** MIT

## What it does

- **Audit mode (default):** takes `payload.slugs` (non-empty strings,
  deduplicated, hard-capped at 50), reads each page through
  `capabilities.readContent({ slug })`, and summarizes **declared** metadata
  per page: `title`, `publicationId`, `declaredProvenance`
  (`page.provenance.type`), and APWC presence flags (`apwcPresent`,
  `hasContentHash`, `hasPreviousHash`). Pages that fail to load are classified
  as `not_found` (404-style errors) or `backend_error` (with a bounded error
  code only — never stack traces or messages). The report is persisted under
  the storage key `report:last` (serialized well below the 64 KiB per-value
  cap) and returned.
- **Cache mode:** `payload.action === "get_last"` returns
  `{ schema, cached: true, report }` reading `report:last` via
  `capabilities.storageRead` (`report: null` when empty).
- **UI (v0.2.0):** every audit report carries a `ui` field — a
  `portaless-ui/v1` surface (`surface: "admin"`,
  `pluginId: "portaless-provenance-audit"`) with a localized heading +
  honest subtitle, a `neutral` callout explaining the honesty invariant, metrics
  (requested / OK / with declared provenance / with APWC / errors-not-found),
  a bounded table of audited pages (slug, status, provenance, apwc — or a serene
  `empty` block when there are no slugs), and a tier `pro` disclosure with
  keyValue details (`auditedAt`, `schema`, `verified: "false"`). All labels are
  localized in `en`/`es`/`zh`/`pt` and the surface passes the SDK
  `validateUiSurface` fail-closed validator.

## What it does NOT do (honesty invariants)

- **`verified` is always `false`.** The report is a summary of *declared*
  metadata; the Applin does **not** verify cryptographic signatures, DNS
  `_apw` records, or timestamp seals. Every report carries a
  `verificationNote` stating this, and the UI callout repeats it.
- It does **not** render public badges; its UI surface is `admin`-only.
- It does **not** read blog Markdown posts; it only reads PageStore page
  records by slug via `content:read`.
- It has **zero network egress**: `fetchAllowed` is never called.
- Error entries never include error messages or stack traces (bounded
  `errorCode` only), so backend failures cannot leak secrets into the report.

## Sandbox entry contract

`index.js` contains **no `import` and no `export` statements**. The sandbox
(node-isolated-vm) wraps the file verbatim in
`(async function(payload, console, fetchAllowed, capabilities) { ... })`,
calls it with the injected globals, and the top-level `return` yields the
action result (a `Promise`).

## Example payload — `POST /admin/api/plugins/run`

```json
{
  "pluginId": "portaless-provenance-audit",
  "action": "run",
  "payload": {
    "slugs": ["welcome", "about", "missing-page"]
  }
}
```

Cache read:

```json
{
  "pluginId": "portaless-provenance-audit",
  "action": "run",
  "payload": { "action": "get_last" }
}
```

## Tests

```sh
npm test --prefix packages/portaless-provenance-audit
```

The suite runs `index.js` inside the exact node-isolated-vm wrapper
(`node:vm`) with mocked `capabilities` (no network, no real storage),
validates `manifest.json` with `validateManifest` / `isEngineCompatible` and
every `ui` surface with `validateUiSurface` from `@portaless/plugin-sdk`, and
re-executes the entry extracted from the published `.tar.gz`.
