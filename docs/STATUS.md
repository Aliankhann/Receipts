# Status

Lead updates this after every step. The plan is `docs/private/PLAN.md` (local only, not committed).

**Now (2026-11-29, local Mac):** app installed on `receipts-dev`, `shopify app dev` + worker running. Baseline taken
(50 products, 66 variants). S3 spike done: 7 edits → 10 deliveries, all applied; fixtures exported; findings filled.
Chaos against the real store: 6/6 twice.
**Waiting on you:** click-through (HUMAN_TODO step 5), Gate A/B quiz, missed-delivery demo by hand, recheck of drafts, release.

## Progress: 87% (last milestone reported: 80%)

Each step is weighted by the plan's hour estimate (25.75 h in total). Credit = weight × the share of
that step that is done. The lead reports every time progress crosses a 10% line.

| Step | Weight (h) | Done | Credit |
| --- | --- | --- | --- |
| S0 | 0.75 | 100% | 0.75 |
| S1 | 1 | 100% | 1 |
| S2 | 0.5 | 90% (CSV imported: 50 products, 66 variants; left: your review) | 0.45 |
| S3 | 1.5 | 100% (7 edits, 10 deliveries, fixtures, findings; Q9 answered by an offline edit) | 1.5 |
| S4 | 1.5 | 100% | 1.5 |
| S5 | 2 | 100% | 2 |
| S6 | 2.5 | 100% (AC-6.9: price 27.00 → 29.00, one row) | 2.5 |
| Gate A | 0.5 | 40% (real price edit → 1 row, tests pass; left: your replay check, quiz) | 0.2 |
| S7 | 2.5 | 100% (baseline + chaos #6 against the real Admin API) | 2.5 |
| S8 | 3 | 85% (deliveries page, paging, admin links, QA PASS; left: click-through) | 2.55 |
| S9 | 2.5 | 100% (6/6 twice with `--shop`) | 2.5 |
| Gate B | 1 | 50% (chaos on store done; left: your recheck of DECISIONS.md, explain each protection) | 0.5 |
| S10 | 2.5 | 85% (2 rounds, checked by local screenshots: deleted-row fix, no id fragments, tag diff, short times, calm badges, big health numbers, friendly delivery names; left: your look in admin, variant-title decision) | 2.13 |
| S11 | 1.5 | 85% (QA PASS on fresh clone, secrets, read-only, README claims: `docs/qa/S11.md`; left: screenshots, your fresh install) | 1.28 |
| S12 | 2 | 50% (README rewritten simple, no AI section; left: screenshots, recording, tag) | 1 |
| Gate C | 0.5 | 0% | 0 |
| **Total** | **25.75** | | **22.36 → 87%** |

## Checklist

| Step | State | Evidence / what's left |
| --- | --- | --- |
| S0 Your prep | ✅ | Shopify account + org AlianTests, dev store `receipts-dev.myshopify.com`, CLI 5.1.0 logged in |
| S1 Repo and agents | ✅ | app installed on `receipts-dev` and opens in admin (offline session stored, `read_products` only) |
| S2 Scope and acceptance criteria | ✅ · ⏳ you | `docs/spec/acceptance.md` (AC-3.1 to AC-9.4), `test/fixtures/products.csv` (50 products, 66 variants). Left: cut what you don't want, import the CSV |
| S3 Spike: real deliveries | ✅ | `docs/learn/spike-report.md`, `test/fixtures/events/` (4 handles, store name scrubbed), `docs/learn/findings.md` all 9 questions answered (Q9: offline edit not redelivered in 28 min, reconcile recovered it once) |
| S4 Contracts and CI | ✅ | Prisma models + migration, payload types, `test`/`typecheck`/`lint`, `.github/workflows/ci.yml`. CI green on GitHub (typecheck, lint, tests, build, read-only + scope guards) |
| S5 Core logic: applyState | ✅ | `app/domain/apply-state.ts`, 15 unit tests + QA acceptance and break tests (`docs/qa/S5-S8.md`: PASS; 2 bugs found and fixed) |
| S6 Ingest, worker and baseline | ✅ | baseline run 1: checked 116; real price edit → delivery 1 applied, 1 price row |
| **Gate A** | 🟡 you | price edit → 1 row ✅, tests ✅; left: replay check, quiz |
| S7 Reconciliation | ✅ | baseline against the store; chaos #6 recovered exactly 1 change over 2 runs (real Admin API) |
| S8 Changes page and evidence | ✅ local · ⏳ store | `app/routes/app._index.tsx`, `app/routes/app.changes.$id.tsx`, query tests. Left: click through in admin, list what looks wrong |
| S9 Failure suite | ✅ | `npm run chaos -- --shop receipts-dev.myshopify.com` 6/6 twice, logged in `docs/qa/chaos-runs.md` |
| **Gate B** | 🟡 you | chaos on store ✅ twice; left: explain each protection, recheck `docs/DECISIONS.md` |
| S10 Polish | 🟡 | `app/ui/present.ts`, 173 tests, `docs/learn/S10.md`. Pages rendered locally with real data and screenshotted (headless Chrome, `.preview/`, not committed); admin frame and title-bar button still need your look |
| S11 Release check | 🟡 | QA PASS (`docs/qa/S11.md`): fresh clone installs, 162 tests, typecheck/lint/build clean, no secrets in history, read-only. Left: `docs/images/*.png`, your install from the README |
| S12 README, demo and tag | 🟡 | README is what it is + how to use + 2 screenshots (your call: no "How AI was used"). Left: screenshots, recording, `v0.1` tag |
| **Gate C** | ⏳ you | |

## Last verified run (local Mac, 2026-11-29)

```
npm test           → 12 files, 162 tests passed
npm run typecheck  → clean
npm run lint       → clean
npm run build      → built
npm run reconcile  → run 1 succeeded (baseline): checked 116, recovered 0
npm run spike:report → 10 deliveries, 0 failed, 0 stale, 0 duplicates
npm run chaos -- --shop receipts-dev.myshopify.com → 6/6 passed (run 1), 6/6 passed (run 2)
```

## Decisions made by the lead (for your review)

- Project name follows the repo: **Receipts** (the plan's working name was Shiftlog).
- HMAC is verified in our own 10-line function instead of `authenticate.webhook`. That function also
  loads or refreshes the offline session inside the request, which breaks "ack fast" and makes chaos
  need a real install. Header names are taken from `@shopify/shopify-api` (`ShopifyEventsHeader`).
- The spike didn't get a throwaway logging route. The real route stores every raw body, so
  `npm run fixtures:export` gives the same result.
- Reconcile queries **products and variants** by `updated_at`. That closes the open question about
  variant edits moving the product's `updatedAt` either way.
- Baseline = the first reconcile run (no separate script). It's also a button in the app.
- Tie rule: same `updatedAt` with different values → apply. This is what lets reconcile recover a
  missed edit whose timestamp equals our stored one.
- `package-lock.json` is committed (the template ignored it) so a clean clone installs the same versions.
- Spike edits were made with `shopify store execute --allow-mutations` under the CLI's own store auth
  (`write_products`), never through the app. The app's only scope is still `read_products`. The mutations
  lived in a scratch script outside the repo, so `app/`, `worker/` and `scripts/` have no mutations.
- `shopify app dev` must start before `npm run worker`: a running worker locks SQLite and `prisma migrate deploy`
  fails ("database is locked"). Documented in README and HUMAN_TODO rather than changed in code.
- Deleted the two chaos-made "Bamboo Utensil Set Pro (old)" change rows from the dev DB (human said yes, 2026-11-29).
  Chaos scenario 6 with `--shop` writes a real recovered row each run; QA could make it clean up after itself.
