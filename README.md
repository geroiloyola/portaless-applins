# Portaless Applins Catalog

Official hybrid-signed (`Ed25519 + ML-DSA-65`) Applins catalog (`portaless-applins-index/v1`) for [Portaless](https://github.com/geroiloyola/portaless).

## Subscribe from `/admin/plugins`

In any Portaless node (`v1.3.0` / `v2.3.0+`), open **`/admin/plugins` → Applins Repositories** and add:

- **Catalog HTTPS URL:** `https://geroiloyola.github.io/portaless-applins/index.json`
- **Publisher DID:** `did:key:z6MkhbYyH6U1tGsHieGguwiZ9pxmpNGg3AYPmK7rcHbEaiv3`
- **Key ID (`kid`):** `did:key:z6MkhbYyH6U1tGsHieGguwiZ9pxmpNGg3AYPmK7rcHbEaiv3#hybrid-1`
- **TOFU Fingerprint (SHA-256):** `sha256:150e65061ee56ff4aa89aa22d41598527c4badef0f544b1ba2f0aba301424dca`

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
  --fingerprint sha256:150e65061ee56ff4aa89aa22d41598527c4badef0f544b1ba2f0aba301424dca
rm -f /tmp/index.json
```

## License

MIT — see [LICENSE](./LICENSE).
