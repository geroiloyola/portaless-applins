# Portaless Applins Catalog

[![CI](https://github.com/geroiloyola/portaless-applins/actions/workflows/ci.yml/badge.svg)](https://github.com/geroiloyola/portaless-applins/actions/workflows/ci.yml)

Official hybrid-signed (`Ed25519 + ML-DSA-65`) Applins catalog (`portaless-applins-index/v1`) for [Portaless](https://github.com/geroiloyola/portaless).

## Official Applins

| Applin | Version | Capabilities | Egress | License | Signature |
|---|---|---|---|---|---|
| `portaless-reading-badge` | `1.1.0` | `content:read` | `none` | MIT | `portaless-plugin-signature/v2` (Ed25519 + ML-DSA-65) |
| `portaless-plugin-forms` | `0.2.1` | `storage:read`, `storage:write` | `none` | MIT | `portaless-plugin-signature/v2` (Ed25519 + ML-DSA-65) |
| `portaless-provenance-audit` | `0.2.1` | `content:read`, `storage:read`, `storage:write` | `none` | MIT | `portaless-plugin-signature/v2` (Ed25519 + ML-DSA-65) |
| `portaless-ecom-offer` | `0.1.1` | `commerce:read`, `commerce:checkout` | `none` | MIT | `portaless-plugin-signature/v2` (Ed25519 + ML-DSA-65) |
| `portaless-provenance-badge` | `0.1.0` | `site:identity:read` | `none` | MIT | `portaless-plugin-signature/v2` (Ed25519 + ML-DSA-65) |

All five packages live in this monorepo under [`packages/`](./packages) and are distributed as deterministic tarballs from `public/packages/`. Their sandbox entries are classic scripts (0 `import`/`export` statements) executed inside the node-isolated-vm wrapper `(async function(payload, console, fetchAllowed, capabilities) { ... })`; `portaless-plugin-forms`, `portaless-provenance-audit` and `portaless-ecom-offer` also emit `portaless-ui/v1` declarative UI surfaces. `portaless-ecom-offer` requires Core `>= 2.4.0` (M-20B commerce) and is gateway-agnostic: zero embedded payment processors, zero PII.

## Subscribe from `/admin/plugins`

In any Portaless node (`v1.3.0` / `v2.3.0+`), open **`/admin/plugins` → Applins Repositories** and add:

- **Catalog HTTPS URL:** `https://geroiloyola.github.io/portaless-applins/index.json`
- **Publisher DID:** `did:key:z6MknibY3iSEvSVBheenayX18xrx2zvQrEM67XL5XP1TV1Ew`
- **Key ID (`kid`):** `did:key:z6MknibY3iSEvSVBheenayX18xrx2zvQrEM67XL5XP1TV1Ew#hybrid-1`
- **TOFU Fingerprint (SHA-256):** `sha256:ff3246f5c915f6f15440f113456025df38057b9ee3f3b22b4074e424dc452e1f`

The public key metadata is also published at `https://geroiloyola.github.io/portaless-applins/publisher.json`.

## Offline Verification

Every release in this catalog is signed in **`portaless-plugin-signature/v2`** (`Ed25519 + ML-DSA-65`) and indexed in **`portaless-applins-index/v1`**.

```bash
npm ci
npm run verify:catalog
```

Or verify the live index directly with `@portaless/plugin-sdk`:

```bash
curl -fsSL https://geroiloyola.github.io/portaless-applins/index.json -o /tmp/index.json
npx portaless-applins verify \
  --file /tmp/index.json \
  --fingerprint sha256:ff3246f5c915f6f15440f113456025df38057b9ee3f3b22b4074e424dc452e1f
rm -f /tmp/index.json
```

## Development

```bash
npm ci                                   # root: SDK + offline verifier
npm --prefix packages/portaless-plugin-forms ci    # package dev deps
npm --prefix packages/portaless-plugin-forms test  # unit tests (vitest)
npm run verify:catalog                   # fail-closed catalog verification
```

## License

MIT — see [LICENSE](./LICENSE).
