# Portaless Provenance Audit (`portaless-provenance-audit`)

Official Portaless Applin (`v0.1.0`, requires Portaless `^2.3.7`) that produces
**declared-provenance audit reports** over PageStore metadata.

- **Capabilities:** `content:read`, `storage:read`, `storage:write`
- **Network Egress:** `none` (no `network:fetch`, no `email:send`)
- **Runtime:** `javascript` (sandboxed, isolated-vm)
- **Report schema:** `portaless-provenance-audit-report/v1`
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

## What it does NOT do (honesty invariants)

- **`verified` is always `false`.** The report is a summary of *declared*
  metadata; the Applin does **not** verify cryptographic signatures, DNS
  `_apw` records, or timestamp seals. Every report carries a
  `verificationNote` stating this.
- It does **not** render public badges or any UI.
- It does **not** read blog Markdown posts; it only reads PageStore page
  records by slug via `content:read`.
- It has **zero network egress**: `fetchAllowed` is never called.
- Error entries never include error messages or stack traces (bounded
  `errorCode` only), so backend failures cannot leak secrets into the report.

## Sandbox entry contract

`index.js` contains **no `import` and no `export` statements**. The sandbox
injects the globals `payload`, `capabilities`, `fetchAllowed` and `console`,
evaluates the script, and takes the script's completion value (a `Promise`)
as the action result.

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

The suite runs `index.js` inside a `node:vm` context with mocked
`capabilities` (no network, no real storage) and validates `manifest.json`
with `validateManifest` / `isEngineCompatible` from `@portaless/plugin-sdk`.
