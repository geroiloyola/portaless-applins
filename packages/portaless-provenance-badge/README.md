# `portaless-provenance-badge`

Official third-party **MIT** Applin for Portaless (`portaless-ui/v1`, zero network egress).

Keeps Portaless Core minimal by implementing the site cryptographic identity badge (`did:apw` + DNS `_apw` status), honest non-guarantees, step-by-step verification guide, and self-declared `pubDate` disclaimer outside Core.

## Surfaces (`portaless-ui/v1`)

1. **Public slot `site.trust-bar` (or `post.footer`)**:
   - **Hidden (`visible: false`, `ui: null`)** when no valid DID or `did.json` is configured (fail-closed).
   - **3 visible states** (`published`, `verified` with explicit ISO check date, `revoked` without positive marks) in `en`, `es`, `zh`, and `pt`.
   - Native zero-JS `<details>` disclosure explaining what `did:apw` means, what it **never** guarantees (truth, AI detection, APWC checksum disclaimer), and 3-step independent verification (`_apw.<domain>` TXT + `/.well-known/did.json`).
2. **Public slot `post.meta`**:
   - Optional self-declared publication date badge (`"Publicado (según el sitio)"` / `"Published (self-declared by site)"`).
3. **Admin surface (`/admin/plugins/app/?id=portaless-provenance-badge`)**:
   - Live status metrics, technical details, and `refresh-identity` action.
