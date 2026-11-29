# Receipts: rules for every agent

Receipts (plan working name: Shiftlog) is a **read-only** Shopify app that records catalog
changes from Next Gen Events and shows the evidence behind every row.
The plan lives in `docs/private/PLAN.md` (never committed). Progress lives in `docs/STATUS.md`.

## Hard rules

1. **Read-only.** The only scope is `read_products`. No GraphQL mutations anywhere in `app/`, `worker/`, `scripts/`.
2. **Never print or commit secrets.** Don't `cat`, `echo`, `grep` or log `.env`, tokens (`shpat_`, `shpss_`, `shpca_`) or the app secret. Fixtures must have the store domain replaced with `example.myshopify.com`.
3. **Ship to `main` in small increments.** Before every push to `main`: `npm run typecheck && npm run lint && npm test && npm run build` on that exact commit. After it: check CI on `main` is green; if it isn't, fix forward first. Tag `v0.1` only after Gate C.
4. **Stay in your lane.** Edit only the files your role owns (table below). QA never edits app code.
5. **Human-only work goes to `docs/HUMAN_TODO.md`**, then keep going on unblocked work. Don't wait.
6. **No scope creep.** Not building: revert, write scopes, LLM summaries, other stores. Say no even if it seems helpful.
7. **Claims need evidence.** A pass means you ran the command and saw the output. Paste the command and the last lines.

## Who owns what

| Role | Owns | Model, effort |
| --- | --- | --- |
| Lead (main session) | `docs/STATUS.md`, `docs/HUMAN_TODO.md`, git | the session you type into |
| BA (`.claude/agents/ba.md`) | `docs/spec/`, `README.md`, `docs/demo-script.md`, `test/fixtures/products.csv` | haiku |
| Dev (`.claude/agents/dev.md`) | `app/`, `worker/`, `prisma/`, `scripts/reconcile.ts`, `test/unit/`, `docs/learn/` | sonnet |
| QA (`.claude/agents/qa.md`) | `test/acceptance/`, `scripts/chaos.ts`, `docs/qa/` | sonnet |
| Human | `docs/DECISIONS.md`, accounts, store edits, approvals, gate reviews | |

## Commands

```bash
npm test              # unit + acceptance tests (vitest, temp SQLite per file)
npm run typecheck     # react-router typegen + tsc
npm run lint
npm run worker        # applies pending deliveries
npm run reconcile     # pages products updated since checkpoint, recovers missed changes
npm run chaos         # six failure scenarios against a running app (needs SHOPIFY_API_SECRET)
npx prisma migrate dev
```

## Architecture in one breath

`POST /events/products` → verify HMAC on raw body → insert `Delivery` (unique shop+webhookId; duplicate
bumps `duplicateCount`) → 200. `worker/` takes the oldest pending row → `applyState()` in one
transaction → writes `Change` rows, updates `EntityState`, marks the delivery. `scripts/reconcile.ts`
feeds Admin API results through the **same** `applyState()`.

Layers (see `docs/ARCHITECTURE.md`; each depends only on the one below, and dependencies are passed in):
`app/http/` middleware (verify, log) → `app/controllers/` thin → `app/services/` business logic, no Prisma →
`app/repositories/` the only Prisma code. Pure rules live in `app/domain/` (no I/O). Shopify Admin API: `app/clients/`.
Wiring happens only in `app/composition.server.ts`. New code goes in the right layer, with a test at that layer.

## Processing rules (don't break these)

1. Verify HMAC before touching the DB. Invalid → 401, nothing stored.
2. Dedupe on the delivery id (`shopify-webhook-id`), never on the event id.
3. Ack fast: insert and return 200. No API calls in the request.
4. Apply in one transaction; retry `SQLITE_BUSY`.
5. Never go backwards: older `updatedAt` → stale. Tie → compare values. Deleted stays deleted.
6. One subscription, one entity: variant payloads only touch variant state.
7. `payload_url` present → mark failed with that reason; reconcile covers it.

## Working style

- Lead: after each step, update the Progress table in `docs/STATUS.md` and tell the human whenever it crosses a 10% line (10%, 20%, ...).
- One step per delegation. Pass step IDs and paths, not pasted content.
- Reply in a few lines: what changed, command run, result, open questions.
- Each step's acceptance criteria are in `docs/spec/acceptance.md` (IDs like AC-5.1).
- Dev writes a short learn note per step in `docs/learn/S<n>.md`: what, why, one worked example.
- Keep it simple enough that the human can explain it without notes. If it needs a diagram to explain, simplify.
- Use the Shopify AI Toolkit / dev MCP for Shopify API questions instead of guessing.
