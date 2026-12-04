import { isProductGid } from "../domain/payload";
import type { Snapshot } from "../domain/types";
import type { Logger } from "../http/logger.server";
import type { EntityStateRepository, ReconcileRunRepository, UnitOfWork } from "../repositories/index.server";
import { recordSnapshot } from "./change-recorder.server";

/**
 * Reconcile: ask the store what changed since the last checkpoint and feed it
 * through the same recordSnapshot the worker uses, so the two paths can't disagree.
 *
 * - First run (no checkpoint) is a baseline: store state, write no change rows.
 * - The checkpoint only moves once every page succeeded. Re-running a window is safe.
 * - Deleted products never show up in an updated_at query, so after the normal pass a delete sweep
 *   compares the products we hold with every product id in the store (see sweepDeleted).
 */

export const OVERLAP_MS = 5 * 60 * 1000;

/** A check that started longer ago than this and never finished is treated as crashed, not as still running. */
export const STALE_RUN_MS = 10 * 60 * 1000;

/**
 * A sweep that would log this many deletes, and more than half of the products we hold, is more likely a bad
 * response (wrong scope, an outage, the wrong store) than a mass delete, so it logs nothing and says so. It never
 * blocks the checkpoint. If they really were deleted: `npm run reconcile -- --allow-mass-delete`.
 */
export const SWEEP_MIN_SUSPICIOUS = 5;

/** The store, as reconcile sees it. The Shopify Admin API adapter implements it; tests use a fake. */
export interface Catalog {
  /** Pages of snapshots for products and variants updated at or after `since` (everything if null). */
  changedSince(since: Date | null): AsyncIterable<Snapshot[]>;
  /** Pages of every product id in the store (ids only). */
  listProductIds(): AsyncIterable<string[]>;
  /** Which of these product ids still exist. A direct look-up, used to double-check before logging a delete. */
  existing(ids: string[]): Promise<Set<string>>;
}

export interface ReconcileOptions {
  /** Override "now" (tests). */
  now?: Date;
  /** Override the window start (chaos script, `--since`). Such a run never becomes the checkpoint. */
  since?: Date | null;
  /** Let the delete sweep log a mass delete (see SWEEP_MIN_SUSPICIOUS). Off by default. */
  allowMassDelete?: boolean;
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
  /** Set when the store check itself worked but the delete check was skipped; says why. */
  sweepNote?: string;
}

export interface ReconcileService {
  run(shop: string, catalog: Catalog, opts?: ReconcileOptions): Promise<ReconcileSummary>;
  lastCheckpoint(shop: string): Promise<Date | null>;
}

export function createReconcileService(deps: {
  uow: UnitOfWork;
  runs: ReconcileRunRepository;
  states: EntityStateRepository;
  logger: Logger;
}): ReconcileService {
  const { uow, runs, states, logger } = deps;

  /**
   * Log products that were deleted in the store while we weren't told. A product we hold that is missing from the
   * store's id list is only a candidate: "deleted stays deleted" can't be undone, so each candidate is looked up
   * directly before it is logged. Returns how many deletes were logged.
   */
  async function sweepDeleted(shop: string, catalog: Catalog, runId: number, allowMassDelete: boolean): Promise<number> {
    const inStore = new Set<string>();
    for await (const ids of catalog.listProductIds()) for (const id of ids) inStore.add(id);

    // Read what we hold only after the listing, so a product created while it ran is a candidate we then confirm.
    const held = await states.liveProductGids(shop);
    // Only well-formed product ids can be asked about; one odd id must not stop the whole look-up.
    const candidates = held.filter((gid) => !inStore.has(gid) && isProductGid(gid));
    if (candidates.length === 0) return 0;

    const stillThere = await catalog.existing(candidates);
    const gone = candidates.filter((gid) => !stillThere.has(gid));
    if (!allowMassDelete && gone.length >= SWEEP_MIN_SUSPICIOUS && gone.length > held.length / 2) {
      throw new Error(`${gone.length} of ${held.length} tracked products look deleted, which is more likely a bad response than a real mass delete. If they really were deleted, run: npm run reconcile -- --allow-mass-delete`);
    }
    if (gone.length === 0) return 0;
    const now = new Date(); // the time the delete is recorded, not when the run started

    return uow.run(async (repos) => {
      let n = 0;
      for (const gid of gone) {
        const snap: Snapshot = { kind: "product", gid, productGid: gid, updatedAt: null, deleted: true, fields: {} };
        n += (await recordSnapshot(repos, shop, snap, { source: "reconcile", reconcileRunId: runId, now })).changes.length;
      }
      return n;
    });
  }

  return {
    lastCheckpoint: (shop) => runs.lastCheckpoint(shop),

    async run(shop, catalog, opts = {}) {
      const windowTo = opts.now ?? new Date();
      // Don't pile a second check onto one that is still running (the schedule, the button, or another worker).
      // Not atomic: two starts in the same instant can both pass. That's harmless, since every step is idempotent,
      // but this stops the usual case of doing the same work twice.
      const running = await runs.latest(shop);
      const runningFor = running ? windowTo.getTime() - running.startedAt.getTime() : -1;
      if (running?.status === "running" && runningFor >= 0 && runningFor < STALE_RUN_MS) {
        return { runId: running.id, baseline: false, status: "failed", checked: 0, recovered: 0, windowFrom: null, windowTo, error: "A store check is already running. Try again in a few minutes." };
      }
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
        // A baseline has nothing older to compare with; every other run also looks for deletes. A problem with the
        // sweep is reported, not fatal: the main pass worked, so the checkpoint still moves, and the next run tries again.
        let sweepNote: string | undefined;
        if (!baseline) {
          try {
            recovered += await sweepDeleted(shop, catalog, runId, opts.allowMassDelete === true);
          } catch (err) {
            sweepNote = `delete check skipped: ${String((err as Error)?.message ?? err).slice(0, 400)}`;
            logger.warn("reconcile.sweep_skipped", { shop, runId, reason: sweepNote });
          }
        }
        await runs.finish(runId, { status: "succeeded", checked, recovered, error: sweepNote });
        const summary = { runId, baseline, status: "succeeded", checked, recovered, windowFrom, windowTo, sweepNote } as const;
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
