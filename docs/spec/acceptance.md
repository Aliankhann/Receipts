# Acceptance criteria (S3–S9)

Every criterion is observable: a test, a command's output or a DB row. "Local" means it can be checked
in this repo without a Shopify store. "Store" needs the dev store and is checked by the human.

## S3 Spike: real deliveries (store)

- **AC-3.1** Each of the six tracked edits (create, delete, title, status, tags, variant price/compare-at) produces a delivery row, or is recorded in `docs/learn/findings.md` as "does not fire".
- **AC-3.2** `npm run fixtures:export` writes one fixture per handle to `test/fixtures/events/`, and `grep -ri "<store name>" test/fixtures` finds nothing.
- **AC-3.3** Every open question in `docs/learn/findings.md` is answered or marked unknown.
- **AC-3.4** The offline session row has a non-null `refreshToken` and `expires` (expiring offline tokens).

## S4 Contracts and CI (local)

- **AC-4.1** `npx prisma migrate deploy` runs on an empty DB.
- **AC-4.2** `Delivery` has a unique key on `(shop, webhookId)`.
- **AC-4.3** CI runs typecheck, lint, tests and build, plus the read-only and scope guards, and is green.

## S5 Core logic: applyState (local)

- **AC-5.1** A product seen for the first time outside a baseline gives exactly one `created` change.
- **AC-5.2** A first sighting during a baseline stores state and gives no change rows.
- **AC-5.3** A changed field gives one change with the correct old and new values. Unchanged fields give none.
- **AC-5.4** An older `updatedAt` than stored is `stale`, and stored state is untouched.
- **AC-5.5** Tied `updatedAt`: same values → `unchanged`, different values → applied.
- **AC-5.6** A delete gives one `deleted` change. A second delete, or any later update (older or newer), gives nothing and the entity stays deleted.
- **AC-5.7** A variant snapshot never adds, removes or changes product fields (title, status, tags).
- **AC-5.8** Tags compare as a set (order and whitespace don't create changes). Prices compare numerically ("10" = "10.00").
- **AC-5.9** Applying the same snapshot twice gives changes only the first time.

## S6 Ingest, worker and baseline (local + store)

- **AC-6.1** A delivery with a bad, missing or wrong-key HMAC gets 401 and writes nothing to the DB.
- **AC-6.2** A valid delivery gets 200 and creates one `Delivery` row with `status = pending` and the raw body.
- **AC-6.3** The same `shopify-webhook-id` sent N times gives one row with `duplicateCount = N-1` and one set of changes.
- **AC-6.4** 20 parallel copies of one delivery all get 200, with one row and one set of changes.
- **AC-6.5** The worker applies deliveries oldest first. Changes, state and status commit together. A throw before commit leaves no changes, the row stays `pending` with `attempts` incremented, and a retry succeeds.
- **AC-6.6** After 5 failed attempts a delivery becomes `failed` with `lastError` set.
- **AC-6.7** A body with `payload_url`, invalid JSON, a null query result or an unknown handle becomes `failed` with a reason, and gives no changes.
- **AC-6.8** Missing `shop-domain`, `webhook-id` or `handle` headers give 400 and nothing stored.
- **AC-6.9 (store)** A real price edit in admin gives exactly one `price` change with the right old and new values.

## S7 Reconciliation (local + store)

- **AC-7.1** The first run with no checkpoint is a baseline: state is stored, no change rows, and the run is `succeeded`.
- **AC-7.2** A missed change found by reconcile gives exactly one change with `source = reconcile` and `reconcileRunId` set. A second run gives none.
- **AC-7.3** If any page fails, the run is `failed` and the checkpoint does not move.
- **AC-7.4** The window starts 5 minutes before the last checkpoint.
- **AC-7.5** A throttled response is retried with backoff and the run still succeeds.
- **AC-7.6** Both products and variants are queried by `updated_at`, so a variant-only price change is found.
- **AC-7.7** Reconcile and the worker write through the same `applySnapshot` and `applyState`.

## S8 Changes page and evidence (local + store)

- **AC-8.1** The health strip shows deliveries, duplicates dropped, stale skipped, failed, recovered and last reconcile. All are 0 or "Never" on an empty DB.
- **AC-8.2** The changes table shows product, field, before, after, observed time and a source badge, newest first.
- **AC-8.3** Field and source filters narrow the table. Unknown filter values are ignored.
- **AC-8.4** Empty states: "No changes yet" with guidance, and "No changes match these filters".
- **AC-8.5** The evidence page shows the delivery ID, subscription, received and applied times, attempts, duplicate count and the stored payload. For a reconcile change, it shows the run, the window and the counts instead.
- **AC-8.6** A change from another shop gives 404.
- **AC-8.7 (store)** An admin edit appears in the table with its source, and its evidence page opens.

## S9 Failure suite (local)

- **AC-9.1** `npm run chaos` runs the six scenarios over HTTP against the running app and prints a pass/fail table.
- **AC-9.2** It passes 6/6 twice in a row.
- **AC-9.3** It refuses to run (exit 2) if a worker is running, the app is unreachable, or the secret doesn't match.
- **AC-9.4** Scenarios 1–5 use a throwaway `chaos-*` shop, so the real changes page is unaffected.
