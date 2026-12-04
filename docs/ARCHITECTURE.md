# Architecture

Receipts is split into layers. Each layer has one job, depends only on the layer below it, and can be
tested on its own. Dependencies are passed in as arguments (no hidden singletons), so a test can swap any of them.

```
HTTP request
   │
   ▼
┌───────────────┐  app/http/            verify-webhook (method, HMAC, headers), logger
│  Middleware   │  Rejects bad requests before anything else runs. Logs every outcome.
└──────┬────────┘
       ▼
┌───────────────┐  app/controllers/     events.controller, admin.controller
│  Controller   │  Thin: read the input, call one service, shape the response.
└──────┬────────┘
       ▼
┌───────────────┐  app/services/        inbox, delivery-processor, reconcile, changes, change-recorder
│   Services    │  Business logic and orchestration. No Prisma, no HTTP. Talks to interfaces.
└──┬─────────┬──┘
   │         ▼
   │   ┌───────────────┐  app/domain/   apply-state, payload, types
   │   │    Domain     │  Pure rules: diff, version guard, payload parsing. No I/O at all.
   │   └───────────────┘
   ▼
┌───────────────┐  app/repositories/    delivery, entity-state, change, reconcile-run, unit of work
│ Repositories  │  The only code that imports Prisma. Maps rows to domain types.
└───────────────┘
                   app/clients/         shopify-catalog: the Admin API behind the Catalog interface
```

**Wiring** happens in one place: `app/composition.server.ts` (`createServices(db)`). `app/container.server.ts`
binds that to the app's database for routes, the worker and the scripts. Tests call `createServices` with a temp DB,
or build a single service with fakes.

`app/routes/*` are React Router glue only: authenticate, call a controller, render.

## One delivery, layer by layer

| Step | Layer | File |
| --- | --- | --- |
| POST arrives, body read once, HMAC checked, headers mapped to `IncomingDelivery` | Middleware | `http/verify-webhook.server.ts` |
| Hand the delivery to the inbox, answer 200 | Controller | `controllers/events.controller.server.ts` |
| Insert once; a repeat (or a lost race) bumps `duplicateCount` | Service | `services/inbox.service.server.ts` |
| `INSERT` under a unique key; a violation becomes `DuplicateKeyError` | Repository | `repositories/delivery.repository.server.ts` |
| Worker: take the oldest pending row, open a unit of work | Service | `services/delivery-processor.service.server.ts` |
| Parse the body into snapshots | Domain | `domain/payload.ts` |
| Load "before", run the rules, save state and change rows | Service + Domain | `services/change-recorder.server.ts` → `domain/apply-state.ts` |
| Commit everything or nothing | Repository | `repositories/index.server.ts` (`prismaUnitOfWork`) |

A scheduler (`services/store-check-scheduler.service.server.ts`, started by the worker) decides when each installed
shop is due and calls the same reconcile service. It never starts tracking for a shop, and it skips one that was
checked recently, by the schedule or by the button.

Reconcile follows the same path from `services/reconcile.service.server.ts`, with `clients/shopify-catalog.server.ts`
providing the snapshots. It ends in the same `change-recorder`, so the two paths can't disagree.

## Testing each layer

| Layer | How it's tested | Where |
| --- | --- | --- |
| Domain | Plain function calls | `test/unit/apply-state.test.ts`, `payload.test.ts` |
| Middleware | A real `Request` object | `test/unit/layers/middleware.test.ts` |
| Controller | Middleware + a fake service | `test/unit/layers/services.test.ts` |
| Services | In-memory repositories and a unit of work with real rollback (no database) | `test/fakes/memory-repos.ts`, `test/unit/layers/services.test.ts` |
| Client | A fake GraphQL function | `test/unit/layers/shopify-catalog.test.ts` |
| Repositories + wiring | A temp SQLite database per file | `test/unit/pipeline.test.ts`, `reconcile.test.ts`, `queries.test.ts` |
| Acceptance (per AC ID) | Real layers, temp SQLite | `test/acceptance/` |
| Whole system over HTTP | The running app | `npm run chaos` |

## Scaling path

The seams are where the next steps plug in, without touching business logic:

- **Postgres:** change the Prisma datasource. Repositories keep their interfaces, and `withBusyRetry` becomes a no-op.
- **Several workers:** `DeliveryRepository.oldestPending` becomes a `SELECT … FOR UPDATE SKIP LOCKED` claim.
- **A real queue** (SQS, Pub/Sub, or Shopify's EventBridge delivery): a new controller feeds the same `InboxService`.
- **Log shipping:** the logger already writes JSON lines; point stdout at a collector.
- **Another tracked entity** (e.g. inventory): a parser in `domain/payload.ts` and fields in `domain/types.ts`. The pipeline is unchanged.
