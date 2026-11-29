# Decisions

> **Draft written by the lead agent.** Recheck each one, then rewrite it in your own words before an
> interview. If you can't defend a choice, change it or drop it from your claims.

### 1. A durable inbox and a worker, not processing in the request
- **Choice:** the route verifies, inserts a `Delivery` row and returns 200. A separate worker applies it.
- **Why:** Shopify gives a delivery a few seconds. Diffing and DB writes inside the request risk timeouts, and
  a timeout means a retry. A stored row also survives a crash and can be retried safely.
- **Rejected:** processing inline (simpler, but fragile), and a separate queue like Redis (an extra service for no gain at this size).

### 2. Dedupe on the delivery id, not the event id
- **Choice:** unique key on `(shop, shopify-webhook-id)`. Repeats bump `duplicateCount`.
- **Why:** the delivery id is what repeats when Shopify retries. Events deliveries have no event-id header,
  and two subscriptions matching one save get *different* ids, so they're separate deliveries by design.
- **Rejected:** dedupe in memory (lost on restart, not shared between instances).

### 3. A version guard on `updatedAt`, and the tie rule
- **Choice:** an older `updatedAt` than stored is stale. Equal timestamps → compare values: same means unchanged, different means apply.
- **Why:** dedupe can't catch two *different* deliveries arriving out of order. The tie rule also lets
  reconcile recover a missed edit whose timestamp equals the one we stored.
- **Rejected:** last-write-wins (lets an old delivery overwrite newer state), and ordering by received time (says nothing about Shopify's order).

### 4. One subscription, one entity
- **Choice:** `variant_prices` updates variant state only. The product title in that payload is display-only.
- **Why:** if a price delivery advanced the product's version, a later title delivery with a slightly older
  `updatedAt` would be wrongly marked stale.
- **Rejected:** one merged "product" record holding everything.

### 5. Reconcile through the same `applyState`
- **Choice:** reconcile turns Admin API results into the same snapshots and calls the same function as the worker.
- **Why:** the two paths can't disagree. If Events already delivered an edit, reconcile sees `unchanged`.
- **Rejected:** a separate "sync" diff (two sources of truth to keep in line).

### 6. SQLite and one worker for v0.1
- **Choice:** the template's SQLite with WAL, a busy timeout and a retry. One worker.
- **Why:** anyone can clone and run it with no services. 20 parallel copies still all get 200 (chaos scenario 2).
- **Rejected:** Postgres now. It's the first change at real traffic (SKIP LOCKED for several workers).

### 7. Our own HMAC check instead of `authenticate.webhook`
- **Choice:** a 10-line HMAC-SHA256 check with a constant-time compare, using the header names from Shopify's SDK.
- **Why:** `authenticate.webhook` also loads and may refresh the offline session inside the request (slower
  acknowledgement), and it needs a real install, so the failure suite couldn't run locally.
- **Rejected:** skipping verification in development (that's exactly the habit that ships bugs).

### 8. Gaps we accept and say out loud
- **Missed deletes** aren't recovered: deleted products don't appear in `updated_at` queries. Next: a delete sweep.
- **Intermediate values:** Events and reconcile both report state *now*, so 10 → 12 → 15 can show as 10 → 15.
- **`payload_url`:** marked failed, and reconcile covers the state. Downloading it comes later.
