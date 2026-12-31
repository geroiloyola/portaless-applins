# Portaless Reading Badge (`portaless-reading-badge`)

Minimal, deterministic reference Applin for Portaless (`v1.3.0+` / `v2.3.0+`), `v1.1.0`.

- **Capabilities:** `content:read` only
- **Network Egress:** `none`
- **Runtime:** `javascript` (sandboxed)
- **Entry contract:** `index.js` is a classic script with **no `import`/`export` statements**; the sandbox (node-isolated-vm) wraps it in `(async function(payload, console, fetchAllowed, capabilities) { ... })` and the top-level `return` yields `{ words, minutes, wordsPerMinute, badge, ui }` (labels in `en`/`es`/`zh`/`pt`, `ui` follows `portaless-ui/v1`, slot `post.meta`).
- **Signature:** `portaless-plugin-signature/v2` (`Ed25519 + ML-DSA-65`)
- **License:** MIT
