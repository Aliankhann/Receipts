# Findings: how Events actually behaves

Fill this in from the S3 spike. "Assumed" means code was written against a guess: confirm it or
correct it. Evidence = a fixture file in `test/fixtures/events/` or a pasted log line.

## Known before the spike (from the installed `@shopify/shopify-api` source, not shopify.dev)

shopify.dev was unreachable from the build environment, so these come from the SDK in `node_modules`:

- Events headers (`ShopifyEventsHeader`): `shopify-hmac-sha256`, `shopify-topic`, `shopify-shop-domain`,
  `shopify-api-version`, `shopify-webhook-id`, `shopify-handle`, `shopify-action`, `shopify-triggered-at`.
  Classic webhooks use the `X-Shopify-*` forms. There is **no event-id header** on Events deliveries.
- The SDK tells Events from classic webhooks by the presence of `shopify-hmac-sha256`.
- The HMAC is HMAC-SHA256 of the raw body with the app secret, base64 encoded (same as classic webhooks).

## From the Events reference (read by the human, summarised, not copied verbatim)

- **Headers:** `Shopify-Hmac-Sha256`, `Shopify-Webhook-Id` (per delivery), `Shopify-Triggered-At`, `Shopify-Topic`,
  `Shopify-Action`, `Shopify-Handle`, `Shopify-Api-Version`, `Shopify-Shop-Domain`, `User-Agent: Shopify-Captain-Hook`.
  No event-id header. This matches the SDK.
- **Body:** `topic`, `action`, `handle`, `fields_changed {added, updated, removed}` (dot paths with GIDs, always present),
  `query_variables` (flat IDs, e.g. `productId`, `variantsId`), `data` (only with a query), `errors` (only if the query fails).
- **Large payloads:** `payload_url`, `payload_size_bytes` and `expires_at` replace the body.
- **Verification:** HMAC-SHA256 with the client secret over the raw body, base64. A rotated secret can take up to an hour to show up in digests.
- **Dedupe:** idempotent processing is preferred, or persist `Shopify-Webhook-Id`. **Two matching subscriptions send
  different IDs for the same change**, so dedupe alone can't merge them. The version guard and value diff do.
- **Config:** Shopify CLI **3.92+**. `triggers` is required when `actions` includes `update`. Query complexity is capped at 100 points.
- **Docs conflict:** the text says `api_version = "2026-10"`, but a sample uses `"unstable"`. We use `2026-10`.

What the code does with it: deletes read `query_variables.productId`; a delivery with `errors` and no
`data` fails with Shopify's message; the evidence page shows `fields_changed` next to our own diff.
Test bodies and chaos use this envelope. **Still to confirm with a real fixture:** the exact field
names, and whether a delete carries `productId` in `query_variables`.

## Open questions

| # | Question | Assumed in code | Answer | Evidence |
| --- | --- | --- | --- | --- |
| 1 | Body shape: is the query result under `data`, or at the top level? | `data`, top level as fallback | `data` (docs) | confirm with fixture |
| 2 | Delete body: what identifies the product? | `query_variables.productId`, then any Product GID | `query_variables` (docs, likely) | confirm with fixture |
| 3 | Does a variant price edit move the product's `updatedAt`? | doesn't matter: reconcile queries variants too | | |
| 4 | Does adding a variant fire `variant_prices`, or only reconcile catch it? | unknown | | |
| 5 | Which header carries trigger time? | `shopify-triggered-at` | `Shopify-Triggered-At` (docs) | |
| 6 | Does the CLI version matter for `[events]` in the toml? | latest CLI | yes, 3.92+ (docs) | `shopify version` |
| 7 | Does one admin save that changes title and price send one delivery or two? | either works | two: one per matching subscription, each with its own ID (docs) | confirm in spike |
| 8 | Does the template store expiring offline tokens? | yes (`expiringOfflineAccessTokens: true` in `app/shopify.server.ts`) | | Session row |
| 9 | Do deliveries arrive while `shopify app dev` restarts, or are they retried later? | retried | | |

## Surprises

(Anything that behaved differently from the docs. These go in the README and the pitch.)
