# @portaless/plugin-forms

**Bandeja de Formularios oficial para Portaless** (`MIT`), diseñada para ejecutarse en el sandbox aislado de Portaless con capacidades mínimas (`storage:read`, `storage:write`, **sin** `network:fetch` → `egress: none`), contrato HTML compatible con CSP `A-07` y firma criptográfica híbrida **`portaless-plugin-signature/v2` (`Ed25519 + ML-DSA-65`)**.

Este paquete vive absorbido en el monorepo [geroiloyola/portaless-applins](https://github.com/geroiloyola/portaless-applins) (`packages/portaless-plugin-forms/`) y se distribuye firmado dentro del catálogo oficial `portaless-applins-index/v1`.

- **Publisher DID:** `did:key:z6MknibY3iSEvSVBheenayX18xrx2zvQrEM67XL5XP1TV1Ew`
- **Key ID (`kid`):** `did:key:z6MknibY3iSEvSVBheenayX18xrx2zvQrEM67XL5XP1TV1Ew#hybrid-1`
- **TOFU Fingerprint (SHA-256):** `sha256:ff3246f5c915f6f15440f113456025df38057b9ee3f3b22b4074e424dc452e1f`

## Seguridad y capacidades

- **Capacidades mínimas:** únicamente `storage:read` y `storage:write` (cero `network:fetch`).
- **Validación estricta (`validateSubmission`):** `formId` en `kebab-case`, `name` (1–120), `email` (`<= 254`), `subject` (0–160), `message` (1–5000), `extra` acotado y limpieza de caracteres de control ASCII.
- **Anti-spam sin CAPTCHA (`evaluateSpamSignals`):**
  - Honeypot (`website` / `_hp`) → respuesta silenciosa `202`.
  - Llenado `< 2000ms` → señal `too_fast`.
  - Más de `3` URLs → señal `excessive_links`.
- **XSS y CSV Formula Injection:**
  - `renderSubmissionPreviewHtml` escapa todo contenido HTML sin `<script>`, `<style>` ni `on*=`.
  - `exportSubmissionsToCsv` neutraliza celdas que inicien con `=`, `+`, `-`, `@`, `\t` o `\r` prefijando `'`.
- **RBAC y máquina de estados:**
  - Estados: `unread` | `read` | `archived` | `spam`.
  - `editor` y `admin` moderan; **solo `admin`** puede borrar envíos o exportar CSV.
- **CSP `A-07` (`renderFormContract`):** `0` `<script>`, `0` `on*=`, `0` `<style>` inline y campo honeypot con `aria-hidden="true"` y `tabindex="-1"`.

## Build y tests

```bash
npm ci
npm run build
npm test
```

## Verificación offline de la firma

La firma `portaless-plugin-signature/v2` (híbrida `Ed25519 + ML-DSA-65`) de este paquete se emite y verifica desde la raíz del monorepo `portaless-applins` con el CLI `@portaless/plugin-sdk`:

```bash
# Desde la raíz de portaless-applins
npx portaless-applins verify \
  --file public/packages/portaless-plugin-forms/0.2.3/plugin-signature.json \
  --fingerprint sha256:ff3246f5c915f6f15440f113456025df38057b9ee3f3b22b4074e424dc452e1f
```

También se verifica junto con todo el catálogo con `npm run verify:catalog` (fail-closed).

## Integración en Portaless

1. Suscribe el catálogo `https://geroiloyola.github.io/portaless-applins/index.json` desde `/admin/plugins` → Applins Repositories.
2. Verifica la firma offline antes de habilitar el Applin.
3. Concede únicamente `storage:read` y `storage:write` en el Centro de Permisos.
4. Inserta el HTML devuelto por `renderFormContract({ formId, action })` en tus páginas públicas (100 % compatible con CSP `A-07`).

## Licencia

MIT — ver [LICENSE](./LICENSE). Copyright (c) 2026 Gerardo Loyola.
