import type { PrismaClient } from "@prisma/client";
import { createRepositories, prismaUnitOfWork } from "./repositories/index.server";
import { createInboxService } from "./services/inbox.service.server";
import { createDeliveryProcessor } from "./services/delivery-processor.service.server";
import { createReconcileService } from "./services/reconcile.service.server";
import { createChangesService } from "./services/changes.service.server";
import { createLogger, type Logger } from "./http/logger.server";

/**
 * Composition root: the only place layers are wired together.
 * Routes, the worker, scripts and tests all get their services from here.
 */
export function createServices(db: PrismaClient, opts: { logger?: Logger } = {}) {
  const logger = opts.logger ?? createLogger({ app: "receipts" });
  const repos = createRepositories(db);
  const uow = prismaUnitOfWork(db);
  return {
    logger,
    repos,
    inbox: createInboxService({ deliveries: repos.deliveries, logger }),
    processor: createDeliveryProcessor({ uow, deliveries: repos.deliveries, logger }),
    reconcile: createReconcileService({ uow, runs: repos.runs, states: repos.states, logger }),
    changes: createChangesService(repos),
  };
}

export type Services = ReturnType<typeof createServices>;
