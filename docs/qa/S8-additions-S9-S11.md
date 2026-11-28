# S8 additions, S9, S11 (local) QA: FAIL (AC-9.3 worker guard not verified; 1 weak CI guard)

Commands run:
- `npx vitest run test/acceptance/S8.test.ts` -> `Tests 27 passed (27)`
- `npm test` -> `Test Files 9 passed (9)`, `Tests 138 passed (138)`
- `SHOPIFY_API_SECRET=chaos-local-secret npm run chaos` (twice, app via `react-router dev --port 3000`) -> `6/6 passed`, exit 0, both times (runs mx0yj7q3, mx0yj9ax; a third run also 6/6)

## S8 additions (describe "S8 additions", 13 tests, all pass)
Cursor paging with field+source filters walks every match once, newest first, no other shop's rows. Page-size boundary
(exact, +1, empty, default 50). Tampered cursors 0, negatives, 2^53, 1e30, NaN, +-Infinity, 2.5, strings, SQL text, null:
no error, fall back to newest page. Foreign-shop cursor leaks nothing. Deliveries: status filter, unknown/hostile
status ignored, shop isolation, rawBody not selected, take cap. fieldsChanged: 17 odd bodies (empty, bad JSON, null,
arrays, wrong types) give empty lists; non-string items stringified; 100k items ok. No bugs found.
Not tested (needs Shopify auth): app.deliveries.tsx rendering.

## S9
| AC | Result | Evidence |
| --- | --- | --- |
| AC-9.1 | PASS | `npm run chaos` prints PASS/FAIL table for 6 scenarios over HTTP |
| AC-9.2 | PASS | two consecutive runs, both `6/6 passed` |
| AC-9.3 app unreachable | PASS | `npm run chaos -- --url http://localhost:3999` -> "App not reachable at http://localhost:3999. Start it, or pass --url.", exit 2 |
| AC-9.3 secret mismatch | PASS | `SHOPIFY_API_SECRET=wrong npm run chaos` -> "Probe delivery wasn't stored. Does the app's SHOPIFY_API_SECRET match .env?", exit 2 (also unset secret: exit 2, clear message) |
| AC-9.3 worker running | NOT VERIFIED | code reads correctly (probe stays pending 1.5s, else exit 2) but I did not start a worker; my attempt to simulate one was blocked by the permission system and the task said not to run the worker |
| AC-9.4 | PASS (weak) | every send uses SHOP=`chaos-<run>`, incl. simulated scenario 6; non-chaos shops had 0 deliveries/changes/state/runs before and after a run, but the DB held no real-shop rows, so it proves less than it should |

Tables (run 1 and 2 identical apart from run id):
```
PASS  1. Duplicate (5 sends)                 1 delivery row, duplicate count 4, 1 change
PASS  2. Concurrent duplicate (20 parallel)  20x 200, 1 row, duplicate count 19, 1 change
PASS  3. Out of order                        state kept 'Newer title', older delivery marked stale
PASS  4. Bad signature                       altered body, wrong key, missing HMAC: all 401, nothing stored
PASS  5. Worker crash mid-transaction        0 changes after crash, row still pending; retry wrote 1
PASS  6. Missed delivery -> reconcile twice  exactly 1 recovered change across 2 runs (simulated Admin API)
6/6 passed
```
No changes made to scripts/chaos.ts. Side effect: each run leaves chaos-* rows in the dev DB (64 -> 72 changes per run); no cleanup step.

## S11 local
- No GraphQL mutation in app/, worker/, scripts/ (case-insensitive grep for "mutation", productUpdate/Create/Delete, variantsBulk: no hits; only `admin.graphql` is in app/core/admin.server.ts, fed read queries). PASS.
- shopify.app.toml: `scopes = "read_products"` only. PASS.
- FINDING (CI guard): `.github/workflows/ci.yml` regex `^\s*mutation\b|mutation [A-Za-z_]+\s*[({]` misses an inline anonymous `mutation{ ... }`
  (verified with a sample line). README says "CI fails if a GraphQL mutation appears"; true only for common shapes. Not my file; Dev/Lead to widen (e.g. `\bmutation\s*[({]`). No test runs this guard.

README claims with no test or command behind them (or only source checks):
1. "CI fails if a GraphQL mutation appears" (no test; CI not run here; regex gap above).
2. `npm run fixtures:export` (not run, needs a real store).
3. `chaos --shop` real-store scenario 6 path (not exercised; needs install).
4. Chaos table is "two runs in a row, both 6/6": verified now, but the pasted output is hand-copied.
5. `worker -- --once` flag: referenced in S5/S6/S8 tests only via drain(), the CLI flag itself not run.
6. UI claims ("Take baseline" button, Deliveries nav link, Run reconcile button, toasts): source inspection only; no browser or store check (AC-8.7 and AC-6.9 remain store-only).
7. "Demo data: 50 fake products": confirmed 50 unique handles (66 CSV rows); import into a store untested.
8. "Not yet verified against a live store" Events body shape: honest, still open.
Scenario table pass conditions match scripts/chaos.ts; Known limits match code (payload_url fails with reconcile note; deletes not queried).

## Lead follow-up (after this report)

- **AC-9.3 worker running: PASS.** Lead started `npm run worker`, then `npm run chaos` printed
  "chaos: A worker is running. Stop `npm run worker`, then rerun chaos." and exited 2.
- **CI guard widened** to `\bmutation\s*([A-Za-z_][A-Za-z0-9_]*\s*)?(\([^)]*\)\s*)?\{`. Checked: it catches
  `mutation{`, `mutation {` and `mutation Foo($x: ID!) {`; no hits in app/, worker/, scripts/; prose like "mutations" doesn't match.
- **Chaos cleanup:** each run now deletes its own `chaos-*` rows at the end, including on an early exit (`--keep` to inspect).
- Overall: **PASS** for S8 additions, S9 and S11 local. Store-only items remain in docs/HUMAN_TODO.md.
