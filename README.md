# Receipts

Receipts is a read-only Shopify app that keeps a change log of your product catalog. It records
product created, product deleted, title, status, tags, and variant price or compare-at price changes.
Every row shows its evidence: the Shopify Events delivery it came from, or the reconcile run that
found it. A reconcile run also recovers changes that a delivery missed.

It uses one scope, `read_products`. It never writes to the store. It is built on Shopify
[Next Gen Events](https://shopify.dev/docs/apps/build/events).

![Changes page](docs/images/changes.png)

![Evidence for one change](docs/images/evidence.png)

## How to use it

You need a free Shopify Partner account with a development store, Node 22.12 or newer, and the Shopify CLI 3.92 or newer.

```bash
npm install -g @shopify/cli@latest      # Events need CLI 3.92+
git clone https://github.com/Aliankhann/Receipts.git
cd Receipts
npm install
npx prisma migrate deploy
shopify app config link                 # see below
npm run doctor                          # tells you what's still missing
shopify app dev                         # terminal 1: installs the app on your dev store. Wait until it is ready
npm run worker                          # terminal 2: start only after the app is ready
```

Start the app first and wait for it to be ready, then start the worker. Starting the worker first
makes `shopify app dev` fail at `prisma migrate deploy` with "database is locked". If you restart the
app, stop the worker first.

`shopify.app.toml` holds the author's app `client_id`. Run `shopify app config link` before `shopify app dev`
so the project points at your own app. On a fresh clone, `npm run doctor` will show some
failures. Each one names the next step.

Then, in your store admin:

1. Open the Receipts app and click **Take baseline**. This stores the current state and writes no change rows.
2. Change a product's price, title, status or tags. The change appears in a few seconds, with a source badge.
3. Open the **Changes** page. Click a row to see its evidence: delivery id, subscription, attempts,
   duplicates dropped, Shopify's `fields_changed`, and the stored payload.
4. Open **Deliveries** to see every delivery, including stale and failed ones that never became a change row, with the reason.
5. Click **Run reconcile** to read the store for changes since the last run. Changes it finds show the Reconcile source.

Demo data: `test/fixtures/products.csv` holds 50 fake products for Admin → Products → Import.

## How it works

Shopify sends a delivery to `POST /events/products`. The app checks the HMAC signature on the raw body
first. A bad signature gets a 401 and nothing is stored. A good delivery is saved, keyed on its
`shopify-webhook-id`, so a repeat only raises a duplicate count. The app then answers 200 right away.
The worker takes the oldest pending delivery and applies it in one database transaction. That writes
the change rows and the new state, and marks the delivery done. An older `updatedAt` counts as stale,
and a deleted product stays deleted. Reconcile feeds Admin API results through the same apply step,
so both paths give the same answer. The rules live in [`app/domain/apply-state.ts`](app/domain/apply-state.ts).
More detail is in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) and [`docs/learn/`](docs/learn).

## Proving it works

- `npm test` runs the unit and acceptance tests against a temporary SQLite file.
- `npm run chaos` sends six kinds of failure to the running app and checks the database after each one.
  Stop the worker first, because chaos runs it itself. It needs `SHOPIFY_API_SECRET`, which you get
  from `shopify app env pull` (that writes `.env`). Only chaos needs this. Pass `--shop your-store.myshopify.com`
  to run scenario 6 against your own store.

Latest run against the real store (`docs/qa/chaos-runs.md`):

```
PASS  1. Duplicate (5 sends)                 1 delivery row, duplicate count 4, 1 change
PASS  2. Concurrent duplicate (20 parallel)  20× 200, 1 row, duplicate count 19, 1 change
PASS  3. Out of order                        state kept 'Newer title', older delivery marked stale
PASS  4. Bad signature                       altered body, wrong key, missing HMAC: all 401, nothing stored
PASS  5. Worker crash mid-transaction        0 changes after crash, row still pending; retry wrote 1
PASS  6. Missed delivery → reconcile twice   exactly 1 recovered change across 2 runs (real Admin API)

6/6 passed
```

The Events body shape and the delete payload were checked against live deliveries
(`docs/learn/findings.md`, `docs/learn/spike-report.md`).

## Known limits

- **Fast edits can merge.** Events runs the product query when it sends the delivery. If a price goes 10 → 12 → 15 quickly, the log may show only 10 → 15. Not tested here.
- **Deleted products are seen only through Events.** Reconcile reads products updated since the last run, so it can't see a delete. Only the delete delivery records it.
- **Large payloads are marked failed.** A delivery with `payload_url` is not read. Reconcile picks up the state later.
- **Reconcile runs on demand**, from the button or `npm run reconcile`. There is no schedule.
- **One worker, SQLite.** Fine for one dev store. More traffic would need Postgres and more workers.
- **Admin pages were not clicked through in a browser** by QA (`docs/qa/S11.md`). The steps above match the code.
- **No delete sweep yet.** Reconcile doesn't compare stored IDs against the store.

## Decisions

See [`docs/DECISIONS.md`](docs/DECISIONS.md).
