# Receipts

A read-only Shopify catalog change log that handles duplicate, out-of-order and missed deliveries,
and shows the evidence behind every row. Built on Shopify's [Next Gen Events](https://shopify.dev/docs/apps/build/events).

<!-- ![Demo](docs/demo.gif)  — recorded at S12 -->

Every row in the log says where it came from: an Events delivery (with its delivery id, attempts and
duplicates) or a reconcile run that read the store directly. A health strip counts what went wrong:
duplicates dropped, stale updates skipped, failed deliveries and changes recovered. A failure suite
causes each problem on purpose.

**Tracked (v0.1):** product created, product deleted, title, status, tags, and variant price or compare-at price.
**Scope:** `read_products` only. No writes, no revert. CI fails if a GraphQL mutation appears in the code.

## How it works

```
Shopify Events ──POST──▶ /events/products ──▶ Delivery (inbox)     ──▶ worker ──┐
                         verify HMAC (raw body)  unique(shop, webhookId)          │
                         insert or count dup     200 straight away                ▼
                                                                    applyState() in one transaction
npm run reconcile ──▶ Admin API: products + variants updated since checkpoint ──┘   │
                                                                                     ▼
                                                     EntityState (our "before")  +  Change (the log)
```

1. **Verify first.** HMAC-SHA256 of the raw body with the app secret. Invalid → 401, nothing stored.
2. **Dedupe on the delivery id** (`shopify-webhook-id`) with a unique key in the database, not in memory.
3. **Acknowledge fast.** The request only inserts. It makes no API calls and does no diffing.
4. **Apply in one transaction.** Changes, state and delivery status commit together or not at all.
5. **Never go backwards.** An older `updatedAt` is stale. On a tie, compare values. Deleted stays deleted.
6. **One subscription, one entity.** Price deliveries touch variant state only.
7. **Large payloads** (`payload_url`) and failed queries (`errors`) are marked failed with a reason. Reconcile covers them.

Reconcile feeds Admin API results through the **same** `applyState` as the worker, so the two paths
can't disagree. Its first run is a baseline that stores state and writes no change rows.

Layers: middleware → controller → service → repository, with pure rules in `app/domain/`. See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). Start with [`apply-state.ts`](app/domain/apply-state.ts).
Short explainers for each step are in [`docs/learn/`](docs/learn).

## Run it

You need a free Shopify development store, Node 22+, and the [Shopify CLI](https://shopify.dev/docs/api/shopify-cli).

```bash
git clone <this repo> && cd receipts
npm install
npx prisma migrate deploy
npm run doctor                 # checks Node, Shopify CLI 3.92+, link, install, baseline
shopify app config link        # create or pick an app in your Partner account
shopify app dev                # terminal 1: installs the app on your dev store
npm run worker                 # terminal 2: applies deliveries
```

1. Open the app in your store admin and click **Take baseline**.
2. Edit a product's price, title, status or tags. The change shows up in a few seconds, with a source badge.
3. Click the product to see the evidence: delivery id, subscription, attempts, duplicates, Shopify's own
   `fields_changed`, and the stored payload.
4. **Deliveries** (in the app nav) lists every delivery, including stale and failed ones that never became
   a change row, with the reason.

Demo data: `test/fixtures/products.csv` holds 50 fake products for Admin → Products → Import.

| Command | What it does |
| --- | --- |
| `npm test` | Unit and acceptance tests (Vitest, temp SQLite per file) |
| `npm run typecheck` / `npm run lint` | |
| `npm run worker` | Applies pending deliveries. `-- --once` drains and exits |
| `npm run reconcile` | Reads products and variants updated since the checkpoint, recovers missed changes |
| `npm run chaos` | Failure suite (below) |
| `npm run fixtures:export` | Saves one real delivery per subscription to `test/fixtures/events/`, store name removed |
| `npm run doctor` | Checks setup step by step and names the next fix |
| `npm run spike:report` | Answers the open Events questions from real deliveries → `docs/learn/spike-report.md` |

## Failure tests

`npm run chaos` sends signed deliveries over HTTP to the running app, then checks the database.
Stop the worker first, because chaos drives it itself so it can crash it on purpose. It needs
`SHOPIFY_API_SECRET` (`shopify app env pull`). Scenarios 1–5 use a throwaway `chaos-*` shop, so your
real log stays clean. Pass `--shop your-store.myshopify.com` to run scenario 6 against your store.

| Scenario | What it does | Pass condition |
| --- | --- | --- |
| Duplicate | Sends one delivery 5 times | 1 delivery row, duplicate count 4, 1 change |
| Concurrent duplicate | Sends 20 copies in parallel | All 200, 1 row, 1 change |
| Out of order | Sends newer state, then older | State stays new, older marked stale |
| Bad signature | Alters the body, uses the wrong key, drops the HMAC | All 401, nothing stored |
| Worker crash | Throws inside the transaction | No partial changes; retry succeeds |
| Missed delivery | Sets a stored value back, runs reconcile twice | Exactly 1 recovered change |

Output from a local run against the app with a simulated Admin API for scenario 6 (two runs in a row, both 6/6):

```
PASS  1. Duplicate (5 sends)                 1 delivery row, duplicate count 4, 1 change
PASS  2. Concurrent duplicate (20 parallel)  20× 200, 1 row, duplicate count 19, 1 change
PASS  3. Out of order                        state kept 'Newer title', older delivery marked stale
PASS  4. Bad signature                       altered body, wrong key, missing HMAC: all 401, nothing stored
PASS  5. Worker crash mid-transaction        0 changes after crash, row still pending; retry wrote 1
PASS  6. Missed delivery → reconcile twice   exactly 1 recovered change across 2 runs (simulated Admin API)

6/6 passed
```

## Decisions

See [`docs/DECISIONS.md`](docs/DECISIONS.md).

## Known limits

- **Intermediate values.** Events runs the subscription's query when it delivers, so it returns state
  at that moment. A price that goes 10 → 12 → 15 quickly may only show 10 → 15.
- **Missed deletes aren't recovered.** A deleted product never appears in an `updated_at` query.
  Only the Events delete delivery records it.
- **Large payloads.** Deliveries with `payload_url` are marked failed. Reconcile picks up the state.
- **One worker, SQLite.** Fine for one dev store. More traffic needs Postgres and more workers (see Next).
- **Reconcile runs on demand**, from the button or the CLI, not on a schedule.
- **Not yet verified against a live store:** the Events body shape and the delete payload. The parser accepts
  either shape. See [`docs/learn/findings.md`](docs/learn/findings.md).

## How AI was used

<!-- Draft by the lead agent. Recheck it and put it in your own words; add "what surprised me" after the store run. -->

Claude Code agents wrote the code. I set the scope, made the calls and checked the work.

- **Three roles, separate files** (`.claude/agents/`): BA (criteria, demo data, copy), Dev (code, unit tests,
  explainers in `docs/learn/`), QA (acceptance tests, the failure suite, reports in `docs/qa/`). QA isn't allowed to edit app code.
- **Criteria before code:** every step has numbered acceptance criteria (`docs/spec/acceptance.md`), and QA tests against those IDs.
- **QA tried to break it** and found two real bugs: a body of literal `null` was retried 5 times instead of failing
  at once, and a non-numeric evidence id returned 500 instead of 404. A later round found a gap in the CI read-only guard.
  All three were fixed, with tests. See `docs/qa/`.
- **Claims need evidence:** a pass means the command ran and its output was pasted. CI repeats it on every push.
- **What I did:** cut scope, reviewed at three gates, ran the tests and the failure suite against my own store,
  made the edits in admin, and wrote `docs/DECISIONS.md`.

**What surprised me:** <!-- fill in after the store run, from docs/learn/spike-report.md -->

## Next

1. **Close the known gaps:** scheduled reconcile and a delete sweep (compare stored IDs against the store).
2. **Run it for real:** Postgres, several workers with `SKIP LOCKED`, hosting with monitoring.
3. **Test the claim:** compare Events with classic webhooks on the same edits.
