# portaless-ecom-offer

Official Portaless Applin — **gateway-agnostic commerce offers** on top of Core **M-20B** (`commerce:read` + `commerce:checkout`, Core `>= 2.4.0`).

`portaless-ecom-offer` lets a node operator expose a public catalog of offers (direct offers, subscriptions, digital products, affiliate / external payment links) and request a **secure handoff envelope** (`portaless-commerce-handoff/v1`) for human review. It renders everything as a declarative **`portaless-ui/v1`** surface (4 languages: `en`, `es`, `zh`, `pt`) — no raw HTML/CSS/JS.

## What it does

- **`overview`** (default action): lists active offers via `capabilities.commerceRead({ action: "list_offers" })` and renders an admin UI surface with heading, metrics (active offers, aggregate active entitlements, offers with Trust Layer), a bounded table (slug / name / kind / price / trustMode, ≤ 6 columns, ≤ 100 rows) with a symbolic per-row `inspect` action, and a `tier: "pro"` disclosure with policy metadata.
- **`inspect`** (`payload.slug`, optional `payload.returnPath`): fetches one offer via `commerceRead({ action: "get_offer", slug })` and requests a handoff via `commerceCheckout({ offerSlug, returnPath? })`. The UI shows the offer details, a `trust` callout stating `humanReviewRequired: true`, safe `https://` action links (review & checkout, terms) and a symbolic back action.
- If commerce is disabled on the Core (`NOT_CONFIGURED` / `commerce_disabled` / HTTP 501), it returns `commerceEnabled: false` with a `warn` callout explaining (in 4 languages) that the administrator must set `ENABLE_COMMERCE=true` in Node Mode.

## What it does NOT do

- **No embedded payment processor.** Zero gateway-specific code or references: the Applin never sees amounts, prices, currencies or checkout URLs being *sent* — it only receives public display data and hands off to the Core.
- **No PII.** It consumes only `commerce:read` and `commerce:checkout`; no customer identity, email or personal data is read or stored.
- **No network egress.** `egress: "none"` — no `network:fetch`, no `storage:*`, no `email:send`. It cannot phone home.
- **No cryptographic verification.** It does not verify signatures, DNS or timestamps; `humanReviewRequired` is always `true` and the final payment or external link happens **outside** the Core, after human review.
- **No persistence.** Nothing is written to storage; each run is stateless.

## Capabilities

| Capability | Reason |
| --- | --- |
| `commerce:read` | Reads the public catalog of active offers and aggregate entitlement counts (no PII). |
| `commerce:checkout` | Requests a secure handoff envelope (`portaless-commerce-handoff/v1`) from the Core for human review and external purchase or affiliate link. |

`egress: "none"`. Requires Core `>= 2.4.0` (M-20B).

## Payload examples

Run from the admin plugin app: `POST /admin/api/plugins/run` with `pluginId: "portaless-ecom-offer"`, or open `/admin/plugins/app/?id=portaless-ecom-offer`.

```json
// List offers (default action)
{}

// Inspect one offer and request a handoff envelope
{
  "action": "inspect",
  "slug": "pro",
  "returnPath": "/admin/plugins/app/?id=portaless-ecom-offer"
}
```

`returnPath` is optional and must be a safe same-origin relative path (validated by the Core); it is never an absolute URL.

## Return shape

```json
{
  "schema": "portaless-ecom-offer/v1",
  "commerceEnabled": true,
  "offers": [ { "slug": "pro", "name": "Pro", "kind": "subscription", "displayPrice": "10", "currency": "USD", "billingInterval": "month", "trustMode": "required" } ],
  "summary": { "activeOffers": 1, "activeEntitlements": 3, "withTrustLayer": 1 },
  "ui": { "schema": "portaless-ui/v1", "surface": "admin", "pluginId": "portaless-ecom-offer", "blocks": [ "..." ] }
}
```

On `inspect` the result also includes `offer` and `handoff` (the `portaless-commerce-handoff/v1` envelope). Errors are returned as a clean result with a bounded error `code` — never raw stack traces.

## Sandbox contract

`index.js` is a **classic script** for `node-isolated-vm`: **0 `import`, 0 `export`**. The sandbox wraps it as:

```js
(async function (payload, console, fetchAllowed, capabilities) {
  "use strict";
  // ...index.js source...
  return main();
})
```

It uses only the injected globals (`payload`, `capabilities`) and fails closed if `capabilities.commerceRead` / `capabilities.commerceCheckout` are missing.

## Tests

```bash
npm test --prefix packages/portaless-ecom-offer
```

The suite executes the literal entry inside the exact `node-isolated-vm` wrapper (`vm.runInNewContext`), validates every emitted UI surface with `validateUiSurface` from `@portaless/plugin-sdk/ui`, checks the manifest with `validateManifest`, asserts engine compatibility, and verifies zero gateway references, zero raw HTML and 4-language coverage.

## License

MIT — see [LICENSE](./LICENSE).
