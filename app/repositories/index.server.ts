import type { PrismaClient } from "@prisma/client";
import { withBusyRetry, type Db } from "./db.server";
import { changeRepository, type ChangeRepository } from "./change.repository.server";
import { deliveryRepository, type DeliveryRepository } from "./delivery.repository.server";
import { entityStateRepository, type EntityStateRepository } from "./entity-state.repository.server";
import { reconcileRunRepository, type ReconcileRunRepository } from "./reconcile-run.repository.server";
import { sessionRepository, type SessionRepository } from "./session.repository.server";

export interface Repositories {
  deliveries: DeliveryRepository;
  states: EntityStateRepository;
  changes: ChangeRepository;
  runs: ReconcileRunRepository;
  sessions: SessionRepository;
}

export function createRepositories(db: Db): Repositories {
  return {
    deliveries: deliveryRepository(db),
    states: entityStateRepository(db),
    changes: changeRepository(db),
    runs: reconcileRunRepository(db),
    sessions: sessionRepository(db),
  };
}

/** Runs a function against repositories bound to one transaction: all writes commit together or not at all. */
export interface UnitOfWork {
  run<T>(fn: (repos: Repositories) => Promise<T>): Promise<T>;
}

export function prismaUnitOfWork(db: PrismaClient): UnitOfWork {
  return {
    // Wait longer than SQLite's busy timeout (5 s) before giving up on a transaction, so a store check
    // or page request holding the write lock doesn't burn the delivery's attempt budget.
    run: (fn) =>
      withBusyRetry(() => db.$transaction((tx) => fn(createRepositories(tx)), { maxWait: 10_000, timeout: 20_000 })),
  };
}

export { DuplicateKeyError, withBusyRetry } from "./db.server";
export type { ChangeRepository, DeliveryRepository, EntityStateRepository, ReconcileRunRepository, SessionRepository };
