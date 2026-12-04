# Receipts

[![CI](https://github.com/Aliankhann/receipts-shopify-app/actions/workflows/ci.yml/badge.svg)](https://github.com/Aliankhann/receipts-shopify-app/actions/workflows/ci.yml)

Receipts is a read-only Shopify app that keeps a change log of your product catalog. It records
product created, product deleted, title, status, tags, and variant price or compare-at price changes.
Every row shows its evidence: the Shopify update it came from (**Live update**), or the store check
that found it (**Store check**). A store check also finds changes that a live update missed.

It uses one scope, `read_products`. It never writes to the store. It is built on Shopify
[Next Gen Events](https://shopify.dev/docs/apps/build/events).

## At a glance

| | |
| --- | --- |
| **What** | A Shopify app that logs product changes (created, deleted, title, status, tags, price) and shows the proof behind each entry |
| **The hard part** | Shopify can send the same update twice, send updates out of order, or miss one. The log stays correct in all three cases. |
| **Proof** | 187 automated tests, a failure suite that passed 6/6 twice against a real development store, and CI on every push |
| **Safety** | Read-only: one permission (`read_products`), no writes. CI fails if that ever changes. |
| **Stack** | TypeScript, React Router (Shopify app template), Prisma + SQLite, Shopify Next Gen Events and Admin GraphQL API, Vitest, GitHub Actions |

![How Receipts keeps a change log you can trust](docs/images/architecture.png)

## Screenshots

![Changes page](docs/images/changes.png)

*Changes: a health summary, then each change with its source, Live update or Store check.*

![Evidence for one change](docs/images/evidence.png)

*Evidence: what changed and how the app knows, with technical details on demand.*

![Updates from Shopify](docs/images/deliveries.png)

*Updates from Shopify: every delivery received, with its status, attempts and repeats ignored.*

## How to use it

You need a free Shopify Partner account with a development store, Node 22.12 or newer, and the Shopify CLI 3.92 or newer.

```bash
npm install -g @shopify/cli@latest      # Events need CLI 3.92+
git clone https://github.com/Aliankhann/receipts-shopify-app.git
cd receipts-shopify-app
npm install
npx prisma migrate deploy
shopify app config link                 # see below
npm run doctor                          # tells you what's still missing
shopify app dev                         # terminal 1: installs the app on your dev store. Wait until it is ready
npm run worker                          # terminal 2: start only after the app is ready. Reads the project's .env file for the app keys
```

Start the app first and wait for it to be ready, then start the worker. Starting the worker first
makes `shopify app dev` fail at `prisma migrate deploy` with "database is locked". If you restart the
app, stop the worker first.

`shopify.app.toml` holds the author's app `client_id`. Run `shopify app config link` before `shopify app dev`
so the project points at your own app. On a fresh clone, `npm run doctor` will show some
failures. Each one names the next step.

Then, in your store admin, open the Receipts app:

1. On the **Changes** page, click **Start tracking**. The app saves how your products look now. It writes no change rows. From then on the worker also runs a store check every 15 minutes, so anything Shopify failed to tell us, including deleted products, shows up on its own.
2. Change a product's price, title, status or tags. The change appears in a few seconds. Its **Source** says **Live update**.
3. Click a row to open its evidence page. It has **What changed**, **How we know**, and **Technical details**
   (collapsed: delivery id, subscription, attempts, repeats ignored, and the stored payload).
4. Open **Updates from Shopify** to see every update Shopify sent. Each one is marked **Recorded**, **Waiting**,
   **Skipped (older)** or **Couldn't process**, with a short note.
5. Click **Check store now**. The app compares your store with its records. Changes it finds show **Store check** as the source.

Demo data: `test/fixtures/products.csv` holds 50 fake products for Admin → Products → Import.

## How it works

A **store check** compares your store with the app's records. From the terminal it is `npm run reconcile`.

Shopify sends a delivery to `POST /events/products`. The app checks the HMAC signature on the raw body
first. A bad signature gets a 401 and nothing is stored. A good delivery is saved, keyed on its
`shopify-webhook-id`, so a repeat only raises a duplicate count. The app then answers 200 right away.
The worker takes the oldest pending delivery and applies it in one database transaction. That writes
the change rows and the new state, and marks the delivery done. An older `updatedAt` counts as stale,
and a deleted product stays deleted. A store check feeds Admin API results through the same apply step,
so both paths give the same answer. A store check also catches deletes that Shopify never told us about: it
compares every product ID in the store with the products we hold, then looks up each missing one directly
before logging it as deleted. The rules live in [`app/domain/apply-state.ts`](app/domain/apply-state.ts).
More detail is in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) and [`docs/learn/`](docs/learn).

## Proving it works

- `npm test` runs the unit and acceptance tests against a temporary SQLite file.
- `npm run chaos` sends six kinds of failure to the running app and checks the database after each one.
  Stop the worker first, because chaos runs it itself. It needs `SHOPIFY_API_SECRET`, which you get
  from `shopify app env pull` (that writes `.env`). Only chaos needs this. Pass `--shop your-store.myshopify.com`
  to run scenario 6 against your own store.

Latest run against the real store (`docs/qa/chaos-runs.md`):

![Failure suite: 6 of 6 scenarios pass against the real store](docs/images/chaos-run.png)

<details><summary>Same output as text</summary>

```
PASS  1. Duplicate (5 sends)                 1 delivery row, duplicate count 4, 1 change
PASS  2. Concurrent duplicate (20 parallel)  20× 200, 1 row, duplicate count 19, 1 change
PASS  3. Out of order                        state kept 'Newer title', older delivery marked stale
PASS  4. Bad signature                       altered body, wrong key, missing HMAC: all 401, nothing stored
PASS  5. Worker crash mid-transaction        0 changes after crash, row still pending; retry wrote 1
PASS  6. Missed delivery → reconcile twice   exactly 1 recovered change across 2 runs (real Admin API)

6/6 passed
```

</details>

The Events body shape and the delete payload were checked against live deliveries
(`docs/learn/findings.md`, `docs/learn/spike-report.md`).

## Known limits

- **Fast edits can merge.** Shopify's live update reads the product when it sends the update. If a price goes 10 → 12 → 15 quickly, the log may show only 10 → 15. Not tested here.
- **Two edits in the same second can be applied out of order.** Shopify's timestamps are whole seconds. If two edits to one item land in the same second and their updates arrive in the wrong order, the log can end one step behind. A later store check corrects the stored value. Ordering ties by delivery time would remove this.
- **The first baseline has a small gap.** A product created in the few seconds while "Start tracking" is still running may not get a "Product created" row.
- **Deletes found by a store check are double-checked, and capped.** A store check lists every product ID and looks up each missing one directly, because a wrong "deleted" can't be undone. If more than half of your products (and at least 5) look deleted at once, it logs nothing and says so, since that is more likely a bad response than a real mass delete; the rest of the store check still counts. If they really were deleted, run `npm run reconcile -- --allow-mass-delete`. A problem with the delete check never blocks the rest of the store check, and the next one tries again. Only whole products are swept: a variant removed on its own isn't tracked.
- **Large payloads are marked failed.** An update with `payload_url` is not read. A store check picks up the state later.
- **Scheduled store checks run inside the worker.** They need the worker to be running, they only start for shops where you've clicked "Start tracking", and they run every 15 minutes (`STORE_CHECK_MINUTES`, `0` turns them off). A check runs beside the delivery queue, so a slow one never holds up live updates, and each check is given up on after 10 minutes. A mistyped value falls back to 15 with a warning instead of switching checks off.
- **One worker, SQLite.** Fine for one dev store. More traffic would need Postgres and more workers.
- **Limited browser testing.** The three pages shown above were opened in a real store admin. Paging and the admin links were not tested there.

## What's next

Everything above works today. This is what I'd build next, in order, and why. Each item comes from a limit
listed above or something the live tests showed. None of it is built yet.

1. **Read large updates.** Updates that arrive with a `payload_url` are marked failed today. Downloading and
   applying them, with a size limit, would make those updates normal.
2. **Run it for real.** Postgres instead of SQLite, several workers claiming rows with `SKIP LOCKED`, and hosting
   with monitoring. The layers in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) are built so this swap
   touches only the repository layer.
3. **Test the claim against classic webhooks.** Send the same edits through Events and classic webhooks and
   compare how often each duplicates, reorders or drops an update. That would turn "Events needs a store check as
   a safety net" from a design choice into a measured result.
4. **Spot bulk edits.** Flag when many products change at once (for example 10 or more in a minute), which is the
   moment a merchant most wants a trustworthy log.
5. **Order same-second edits by delivery time.** Closes the same-second limit above: today two edits in one second
   can be applied out of order until the next store check.

**Not planned:** revert or any write access, and crawling other stores. The app stays read-only on purpose.

## Decisions

See [`docs/DECISIONS.md`](docs/DECISIONS.md).
