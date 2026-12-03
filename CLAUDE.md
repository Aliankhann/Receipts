# Receipts

A **read-only** Shopify app that records product changes from Next Gen Events and shows the evidence
behind every row. Live updates and store checks both go through one set of rules.

## Hard rules

1. **Read-only.** The only scope is `read_products`. No GraphQL mutations in `app/`, `worker/`, `scripts/`. CI enforces both.
2. **Never print or commit secrets.** No `.env`, tokens (`shpat_`, `shpss_`, `shpca_`) or the app secret in commands, logs or chat.
   A hook blocks the obvious ways. If a step needs `shopify app env pull`, ask the user to run it. Fixtures use `example.myshopify.com`.
3. **Ship with `./scripts/ship.sh`.** It tests the exact commit (typecheck, lint, test, build), pushes `main`, and waits for CI.
   Don't `git push` by hand. If CI fails, fix forward before anything else. Tagging a release waits for the user.
4. **No scope creep.** Not building: revert or any write access, LLM summaries, other stores.
5. **Claims need evidence.** A pass means you ran the command and saw the output.

## How we work

- The user writes no code. Give exact click or run steps and the expected result.
- **Feature:** write a short plan and go. Stop and ask only if it changes scope, adds a dependency or permission, or touches secrets.
  Build with tests at the right layer, review if risky, ship.
- **Bug:** failing test first, smallest fix, ship.
- **Review** (only for changes to signature checking, ingest, processing, the store check or the database):
  `git add -A && git diff --cached > .claude/review.diff`, then run the `reviewer` agent on that file. Fix real findings before shipping.
- Keep code simple enough that the user can explain it without notes.
- For Shopify API questions use the Shopify dev MCP, not memory.

## Commands

```bash
npm test              # vitest, temp SQLite per file
npm run typecheck     # react-router typegen + tsc
npm run lint
npm run build
npm run worker        # applies pending deliveries
npm run reconcile     # store check: pages products updated since the checkpoint
npm run chaos         # six failure scenarios against a running app (needs SHOPIFY_API_SECRET in .env)
npm run doctor        # checks setup, names the next fix
npx prisma migrate dev
./scripts/ship.sh     # test the commit, push main, wait for CI
```

## Architecture

`POST /events/products` → verify HMAC on the raw body → insert `Delivery` (unique shop + webhookId; a repeat
bumps `duplicateCount`) → 200. The worker takes the oldest pending row → `applyState()` in one transaction →
`Change` rows, `EntityState`, delivery status. A store check feeds Admin API results through the **same**
recorder and `applyState()`.

Layers (`docs/ARCHITECTURE.md`). Each depends only on the one below; dependencies are passed in:
`app/http/` middleware (verify, log) → `app/controllers/` thin → `app/services/` logic, no Prisma →
`app/repositories/` the only Prisma code. Pure rules in `app/domain/` (no I/O). Admin API in `app/clients/`.
Wiring only in `app/composition.server.ts`. New code goes in the right layer with a test at that layer
(fakes in `test/fakes/`). CI fails if Prisma leaks out of the repositories.

## Processing rules (don't break these)

1. Verify the HMAC before touching the DB. Invalid → 401, nothing stored.
2. Dedupe on the delivery id (`shopify-webhook-id`), never the event id.
3. Acknowledge fast: insert and return 200. No API calls in the request.
4. Apply in one transaction; retry `SQLITE_BUSY`.
5. Never go backwards: older `updatedAt` → stale. Tie → compare values. Deleted stays deleted.
6. One subscription, one entity: variant payloads only touch variant state.
7. `payload_url` present → mark failed with that reason; a store check covers it.
