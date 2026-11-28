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

## Open questions

| # | Question | Assumed in code | Answer | Evidence |
| --- | --- | --- | --- | --- |
| 1 | Body shape: is the query result under `data`, or at the top level? | either works | | |
| 2 | Delete body: what identifies the product? | any `gid://shopify/Product/N` in the body | | |
| 3 | Does a variant price edit move the product's `updatedAt`? | doesn't matter: reconcile queries variants too | | |
| 4 | Does adding a variant fire `variant_prices`, or only reconcile catch it? | unknown | | |
| 5 | Which header carries trigger time? | `shopify-triggered-at` | | |
| 6 | Does the CLI version matter for `[events]` in the toml? | latest CLI | | |
| 7 | Does one admin save that changes title and price send one delivery or two? | either works | | |
| 8 | Does the template store expiring offline tokens? | yes (`expiringOfflineAccessTokens: true` in `app/shopify.server.ts`) | | Session row |
| 9 | Do deliveries arrive while `shopify app dev` restarts, or are they retried later? | retried | | |

## Surprises

(Anything that behaved differently from the docs. These go in the README and the pitch.)
