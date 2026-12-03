import type { Snapshot } from "../domain/types";
import type { Logger } from "../http/logger.server";
import type { ReconcileRunRepository, UnitOfWork } from "../repositories/index.server";
import { recordSnapshot } from "./change-recorder.server";

/**
 * Reconcile: ask the store what changed since the last checkpoint and feed it
 * through the same recordSnapshot the worker uses, so the two paths can't disagree.
 *
 * - First run (no checkpoint) is a baseline: store state, write no change rows.
 * - The checkpoint only moves once every page succeeded. Re-running a window is safe.
 * - Known gap: deleted products never show up in an updated_at query.
 */

export const OVERLAP_MS = 5 * 60 * 1000;

/** The store, as reconcile sees it. The Shopify Admin API adapter implements it; tests use a fake. */
export interface Catalog {
  /** Pages of snapshots for products and variants updated at or after `since` (everything if null). */
  changedSince(since: Date | null): AsyncIterable<Snapshot[]>;
}

export interface ReconcileOptions {
  /** Override "now" (tests). */
  now?: Date;
  /** Override the window start (chaos script, `--since`). Such a run never becomes the checkpoint. */
  since?: Date | null;
}

export interface ReconcileSummary {
  runId: number;
  baseline: boolean;
  status: "succeeded" | "failed";
  checked: number;
  recovered: number;
  windowFrom: Date | null;
  windowTo: Date;
  error?: string;
}

export interface ReconcileService {
  run(shop: string, catalog: Catalog, opts?: ReconcileOptions): Promise<ReconcileSummary>;
  lastCheckpoint(shop: string): Promise<Date | null>;
}

export function createReconcileService(deps: {
  uow: UnitOfWork;
  runs: ReconcileRunRepository;
  logger: Logger;
}): ReconcileService {
  const { uow, runs, logger } = deps;

  return {
    lastCheckpoint: (shop) => runs.lastCheckpoint(shop),

    async run(shop, catalog, opts = {}) {
      const windowTo = opts.now ?? new Date();
      const checkpoint = opts.since !== undefined ? opts.since : await runs.lastCheckpoint(shop);
      const baseline = checkpoint === null && opts.since === undefined;
      const windowFrom = checkpoint ? new Date(checkpoint.getTime() - OVERLAP_MS) : null;
      const runId = await runs.start({ shop, baseline, manual: opts.since !== undefined, windowFrom, windowTo });
      let checked = 0;
      let recovered = 0;

      try {
        for await (const snaps of catalog.changedSince(windowFrom)) {
          // One transaction per page: a failed page rolls back only itself.
          recovered += await uow.run(async (repos) => {
            let n = 0;
            for (const s of snaps) {
              n += (await recordSnapshot(repos, shop, s, { source: "reconcile", reconcileRunId: runId, baseline })).changes.length;
            }
            return n;
          });
          checked += snaps.length;
        }
        await runs.finish(runId, { status: "succeeded", checked, recovered });
        const summary = { runId, baseline, status: "succeeded", checked, recovered, windowFrom, windowTo } as const;
        logger.info("reconcile.succeeded", { shop, runId, baseline, checked, recovered });
        return summary;
      } catch (err) {
        const error = String((err as Error)?.message ?? err).slice(0, 500);
        await runs.finish(runId, { status: "failed", checked, recovered, error });
        logger.warn("reconcile.failed", { shop, runId, error });
        return { runId, baseline, status: "failed", checked, recovered, windowFrom, windowTo, error };
      }
    },
  };
}
