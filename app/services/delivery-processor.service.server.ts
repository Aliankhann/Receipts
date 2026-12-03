import { PayloadError, snapshotsFromDelivery } from "../domain/payload";
import type { Logger } from "../http/logger.server";
import { withBusyRetry, type DeliveryRepository, type Repositories, type UnitOfWork } from "../repositories/index.server";
import { recordSnapshot } from "./change-recorder.server";

export const MAX_ATTEMPTS = 5;

export interface ProcessOptions {
  /** Test hook: runs inside the transaction after changes are written, before commit. */
  beforeCommit?: (repos: Repositories) => Promise<void> | void;
}

export type ProcessResult =
  | { id: number; status: "applied" | "stale" | "failed"; changes: number }
  | { id: number; status: "retry"; error: string };

export interface DeliveryProcessor {
  /** Apply the oldest pending delivery in one transaction. Null when the queue is empty. */
  processNext(opts?: ProcessOptions): Promise<ProcessResult | null>;
  /** Process until empty, or until a row needs a retry (don't spin on it). */
  drain(opts?: ProcessOptions): Promise<ProcessResult[]>;
}

export function createDeliveryProcessor(deps: {
  uow: UnitOfWork;
  deliveries: DeliveryRepository;
  logger: Logger;
}): DeliveryProcessor {
  const { uow, deliveries, logger } = deps;

  async function processNext(opts: ProcessOptions = {}): Promise<ProcessResult | null> {
    const next = await withBusyRetry(() => deliveries.oldestPending());
    if (!next) return null;

    try {
      const result = await uow.run(async (repos): Promise<ProcessResult> => {
        let snaps;
        try {
          snaps = snapshotsFromDelivery(next.handle, next.rawBody);
        } catch (err) {
          if (!(err instanceof PayloadError)) throw err;
          // Permanent: retrying won't help. Reconcile is the safety net.
          await repos.deliveries.complete(next.id, "failed", err.message);
          return { id: next.id, status: "failed", changes: 0 };
        }

        let changes = 0;
        let allStale = snaps.length > 0;
        for (const snap of snaps) {
          const r = await recordSnapshot(repos, next.shop, snap, { source: "events", deliveryId: next.id });
          changes += r.changes.length;
          if (r.outcome !== "stale") allStale = false;
        }
        await opts.beforeCommit?.(repos);

        const status = allStale ? "stale" : "applied";
        await repos.deliveries.complete(next.id, status);
        return { id: next.id, status, changes };
      });
      logger.info("delivery.processed", { ...result, handle: next.handle });
      return result;
    } catch (err) {
      // The transaction rolled back: no partial changes. Count the attempt outside it.
      const error = String((err as Error)?.message ?? err).slice(0, 500);
      const attempts = next.attempts + 1;
      const giveUp = attempts >= MAX_ATTEMPTS;
      await withBusyRetry(() => deliveries.recordFailedAttempt(next.id, attempts, error, giveUp));
      logger.warn("delivery.attempt_failed", { deliveryId: next.id, attempts, giveUp, error });
      return giveUp ? { id: next.id, status: "failed", changes: 0 } : { id: next.id, status: "retry", error };
    }
  }

  return {
    processNext,
    async drain(opts = {}) {
      const results: ProcessResult[] = [];
      for (;;) {
        const r = await processNext(opts);
        if (!r) return results;
        results.push(r);
        if (r.status === "retry") return results;
      }
    },
  };
}
