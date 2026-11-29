# Status

Lead updates this after every step. The plan is `docs/private/PLAN.md` (local only, not committed).

**Now:** Shopify account, partner org, dev store `receipts-dev` and the linked **Receipts** app are set up (cloud session, 2026-11-29). `shopify app dev` can't run in the cloud container: the Cloudflare tunnel can't connect out, so Shopify can't deliver events to it.
**Blocked on you:** run `shopify app dev` + `npm run worker` on your own computer (or connect it via Remote Control), then the store half of S3/S6/S7/S8 (see `docs/HUMAN_TODO.md`).

## Progress: 69% (last milestone reported: 60%)

Each step is weighted by the plan's hour estimate (25.75 h in total). Credit = weight × the share of
that step that is done. The lead reports every time progress crosses a 10% line.

| Step | Weight (h) | Done | Credit |
| --- | --- | --- | --- |
| S0 | 0.75 | 100% | 0.75 |
| S1 | 1 | 85% (config linked; left: app opens in store) | 0.85 |
| S2 | 0.5 | 90% (CSV imported: 50 products, 66 variants; left: your review) | 0.45 |
| S3 | 1.5 | 45% (docs answers recorded, parser aligned, `spike:report` auto-answers; left: real edits) | 0.68 |
| S4 | 1.5 | 100% | 1.5 |
| S5 | 2 | 100% | 2 |
| S6 | 2.5 | 85% (left: AC-6.9 real price edit) | 2.13 |
| Gate A | 0.5 | 0% | 0 |
| S7 | 2.5 | 85% (left: run against store) | 2.13 |
| S8 | 3 | 85% (deliveries page, paging, admin links, QA PASS; left: click-through) | 2.55 |
| S9 | 2.5 | 95% (AC-9.1 to 9.4 all PASS locally; left: `--shop` run) | 2.38 |
| Gate B | 1 | 20% (DECISIONS.md drafted; left: your recheck, chaos on store) | 0.2 |
| S10 | 2.5 | 20% (paging, links, deliveries page done ahead; left: your ranked list) | 0.5 |
| S11 | 1.5 | 55% (fresh clone passes, QA claim audit, CI guard, `doctor`; left: store install from README) | 0.83 |
| S12 | 2 | 40% (demo script, How AI was used drafted; left: surprise, recording, GIF, tag) | 0.8 |
| Gate C | 0.5 | 0% | 0 |
| **Total** | **25.75** | | **17.74 → 69%** |

## Checklist

| Step | State | Evidence / what's left |
| --- | --- | --- |
| S0 Your prep | ✅ | Shopify account + org AlianTests, dev store `receipts-dev.myshopify.com`, CLI 5.1.0 logged in |
| S1 Repo and agents | ✅ code · ⏳ you | template scaffolded, `CLAUDE.md`, `.claude/agents/{ba,dev,qa}.md`, `.claude/settings.json`; secrets search clean. `shopify app config link` done (app **Receipts**). Left: app opens in your store |
| S2 Scope and acceptance criteria | ✅ · ⏳ you | `docs/spec/acceptance.md` (AC-3.1 to AC-9.4), `test/fixtures/products.csv` (50 products, 66 variants). Left: cut what you don't want, import the CSV |
| S3 Spike: real deliveries | 🟡 ready | subscriptions in `shopify.app.toml`; the real route stores raw bodies, so no throwaway route is needed; `npm run fixtures:export`. Left: your edits in admin, then fill `docs/learn/findings.md` |
| S4 Contracts and CI | ✅ | Prisma models + migration, payload types, `test`/`typecheck`/`lint`, `.github/workflows/ci.yml`. CI green on GitHub (typecheck, lint, tests, build, read-only + scope guards) |
| S5 Core logic: applyState | ✅ | `app/core/apply-state.server.ts`, 15 unit tests + QA acceptance and break tests (`docs/qa/S5-S8.md`: PASS; 2 bugs found and fixed) |
| S6 Ingest, worker and baseline | ✅ local · ⏳ store | `/events/products`, `npm run worker`, baseline = first reconcile. Left: AC-6.9 real price edit |
| **Gate A** | ⏳ you | real price edit → 1 row; replay → still 1 row; run tests; quiz |
| S7 Reconciliation | ✅ local · ⏳ store | `npm run reconcile` + "Run reconcile" button, 5 unit tests. Left: run against your store |
| S8 Changes page and evidence | ✅ local · ⏳ store | `app/routes/app._index.tsx`, `app/routes/app.changes.$id.tsx`, query tests. Left: click through in admin, list what looks wrong |
| S9 Failure suite | ✅ local | `npm run chaos` 6/6 twice in a row against the app running locally with a simulated Admin API. Left: rerun with `--shop` against your store |
| **Gate B** | ⏳ you | run chaos yourself, explain each protection, write `docs/DECISIONS.md` |
| S10 Polish | ⬜ | waits for your ranked list from the click-through |
| S11 Release check | 🟡 | README drafted from verified claims. Left: fresh-clone install, QA pass, final secrets search |
| S12 README, demo and tag | 🟡 | `docs/demo-script.md` drafted. Left: your "How AI was used", recording, GIF, `v0.1` tag |
| **Gate C** | ⏳ you | |

## Last verified run (local, in the cloud session)

```
npm test           → 9 files, 138 tests passed (fresh clone of the branch: 125 at that commit, all passed)
npm run typecheck  → clean
npm run lint       → clean
npm run build      → built
npm run chaos      → 6/6 passed (run 1), 6/6 passed (run 2)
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
