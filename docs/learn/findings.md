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
Test bodies and chaos use this envelope. **Confirmed by the spike (2026-11-29):** real bodies match
this envelope exactly, and a delete carries `query_variables.productId`. See `test/fixtures/events/`.

## The spike (2026-11-29, dev store, API version 2026-10)

Seven edits made through `shopify store execute` (CLI store auth with `write_products`; the app itself
stays `read_products`), with `shopify app dev` and `npm run worker` running. Result: **10 deliveries,
10 applied, 0 failed, 0 stale, 0 duplicates.** Full numbers: `docs/learn/spike-report.md`.

| Edit | Deliveries | Change rows |
| --- | --- | --- |
| Variant price 27.00 → 29.00 | 1 `variant_prices` | price 27.00 → 29.00 |
| Title | 1 `product_fields` | title |
| Status Active → Draft | 1 `product_fields` | status ACTIVE → DRAFT |
| Tags + `spike` | 1 `product_fields` | tags (stored sorted) |
| Add a variant (Size 2 L) | 1 `variant_prices` (`fields_changed.added`) | price ∅ → 34.00 |
| Create a product | 1 `product_created` + 1 `variant_prices` (same triggered-at) | created, price ∅ → 0.00 |
| Delete that product | 1 `product_deleted` (no `data`) | deleted |
| Title + price in one `productSet` | 1 `variant_prices` + 1 `product_fields` (same triggered-at) | price, title |

Worked example: the one-save edit. `productSet` changed the title and the price at 07:07:33. Shopify sent
delivery 9 (`variant_prices`) and delivery 10 (`product_fields`), each with its own webhook id but the
same `shopify-triggered-at`. Each touched only its own entity (rule 6), so we got exactly one price row
and one title row, not four.

## Open questions

| # | Question | Assumed in code | Answer | Evidence |
| --- | --- | --- | --- | --- |
| 1 | Body shape: is the query result under `data`, or at the top level? | `data`, top level as fallback | **`data`** on every delivery with a query; deletes have no `data` | `test/fixtures/events/*.json`; report: 9/10 (the 1 is the delete) |
| 2 | Delete body: what identifies the product? | `query_variables.productId`, then any Product GID | **`query_variables.productId`**, also `fields_changed.removed` | `product_deleted.json` |
| 3 | Does a variant price edit move the product's `updatedAt`? | doesn't matter: reconcile queries variants too | **yes**: in 4/4 price deliveries the product's `updatedAt` equals the variant's | report Q3 |
| 4 | Does adding a variant fire `variant_prices`, or only reconcile catch it? | unknown | **fires `variant_prices`**, with the variant in `fields_changed.added`; no `product_fields` delivery | delivery 5 |
| 5 | Which header carries trigger time? | `shopify-triggered-at` | **`shopify-triggered-at`**, on 10/10 | report Q5 |
| 6 | Does the CLI version matter for `[events]` in the toml? | latest CLI | yes, 3.92+ (docs); ran on CLI 5.1.0 | `shopify version` |
| 7 | Does one admin save that changes title and price send one delivery or two? | either works | **two**, one per subscription, different webhook ids, same triggered-at | deliveries 9 + 10 |
| 8 | Does the template store expiring offline tokens? | yes (`expiringOfflineAccessTokens: true` in `app/shopify.server.ts`) | **yes**: the offline Session row has a refresh token and an expiry | report Q8 |
| 9 | Do deliveries arrive while `shopify app dev` restarts, or are they retried later? | retried | **not within 28 min.** App stopped, title edited at 18:58:42, app back at 19:01 on a new tunnel URL: no delivery by 19:26. `npm run reconcile` recovered it (1 change, `source = reconcile`); a second run recovered 0 | reconcile runs 6 and 7, change 25 |

## Surprises

(Anything that behaved differently from the docs. These go in the README and the pitch.)

- **Creating a product sends two deliveries**, not one: `product_created` and a `variant_prices` for the
  default variant, both with the same triggered-at. The default variant shows up as a price change from nothing to 0.00.
- **Adding a variant has no product-level event.** It arrives only as `variant_prices` with the variant
  under `fields_changed.added`, so the Changes page shows it as a price going from nothing to 34.00.
- **A variant edit moves the product's `updatedAt` to the same second.** Our "never go backwards" check is
  per entity, so this doesn't make a later product edit look stale, but it's worth knowing.
- Each delivery arrived and was applied within a few seconds over the dev tunnel; nothing was retried.
- **A delivery sent while the app is down didn't come back** within 28 minutes, even after the app was back on a
  new tunnel URL. Shopify may still retry later; if it does, the values already match, so it writes no new row.
  Reconcile is what actually closed the gap, which is the reason it exists.
