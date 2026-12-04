import type { Logger } from "../http/logger.server";
import type { ReconcileRunRepository } from "../repositories/index.server";
import { STALE_RUN_MS, type Catalog, type ReconcileService } from "./reconcile.service.server";

/**
 * Runs a store check for every installed shop on a schedule, so a missed update or delete is found without
 * anyone clicking "Check store now". It only decides WHEN; the check itself is the same ReconcileService.
 *
 * A shop is skipped when:
 * - tracking hasn't started (no finished baseline): the scheduler never starts tracking for you;
 * - it was checked less than `everyMs` ago, by this schedule or by the button, whether that check worked or not
 *   (a failing shop is retried at the normal pace, not in a tight loop);
 * - we already tried it less than `everyMs` ago in this process (covers a shop whose Admin API client can't even
 *   be built, such as an uninstalled shop or a revoked token, which leaves no run behind);
 * - a check is still running (started less than STALE_RUN_MS ago; older than that it's treated as crashed).
 * One shop failing, or hanging past `checkTimeoutMs`, never stops the others. Times in the future (a clock that
 * stepped back) never block a shop.
 */

export const DEFAULT_EVERY_MS = 15 * 60 * 1000;
export const DEFAULT_CHECK_TIMEOUT_MS = 10 * 60 * 1000;

export type SkipReason = "tracking not started" | "checked recently" | "tried recently" | "check in progress";
export interface TickResult {
  checked: string[];
  skipped: Array<{ shop: string; reason: SkipReason }>;
  failed: Array<{ shop: string; error: string }>;
}

export interface StoreCheckScheduler {
  /** Look at every installed shop once and check the ones that are due. Never throws. */
  tick(): Promise<TickResult>;
}

/**
 * Reads STORE_CHECK_MINUTES. Unset or empty means the default. "0" means off. A positive number is minutes.
 * Anything else is a typo: it falls back to the default and says so, instead of quietly turning the safety net off.
 */
export function parseEveryMinutes(raw: string | undefined): { minutes: number; warning?: string } {
  const fallback = DEFAULT_EVERY_MS / 60_000;
  if (raw === undefined || raw.trim() === "") return { minutes: fallback };
  const n = Number(raw);
  if (n === 0) return { minutes: 0 };
  if (Number.isFinite(n) && n > 0) return { minutes: n };
  return { minutes: fallback, warning: `STORE_CHECK_MINUTES="${raw}" is not a number of minutes; using ${fallback}. Use 0 to turn scheduled checks off.` };
}

export function createStoreCheckScheduler(deps: {
  reconcile: Pick<ReconcileService, "run" | "lastCheckpoint">;
  runs: Pick<ReconcileRunRepository, "latest">;
  installedShops: () => Promise<string[]>;
  /** The store for a shop: in the app, an Admin API client for its offline session. */
  catalogFor: (shop: string) => Promise<Catalog>;
  logger: Logger;
  everyMs?: number;
  checkTimeoutMs?: number;
  now?: () => Date;
}): StoreCheckScheduler {
  const { reconcile, runs, installedShops, catalogFor, logger } = deps;
  const everyMs = deps.everyMs ?? DEFAULT_EVERY_MS;
  const checkTimeoutMs = deps.checkTimeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS;
  const now = deps.now ?? (() => new Date());
  const lastAttempt = new Map<string, number>();

  /** True only for a time in the past and less than `within` ms ago. A time in the future counts as not recent. */
  const isWithin = (since: Date, within: number) => {
    const age = now().getTime() - since.getTime();
    return age >= 0 && age < within;
  };

  async function skipReason(shop: string): Promise<SkipReason | null> {
    if ((await reconcile.lastCheckpoint(shop)) === null) return "tracking not started";
    const latest = await runs.latest(shop);
    if (latest) {
      if (latest.status === "running" && isWithin(latest.startedAt, STALE_RUN_MS)) return "check in progress";
      if (isWithin(latest.finishedAt ?? latest.startedAt, everyMs)) return "checked recently";
    }
    const tried = lastAttempt.get(shop);
    if (tried !== undefined && isWithin(new Date(tried), everyMs)) return "tried recently";
    return null;
  }

  /** The store check for one shop, given up on (not cancelled) after checkTimeoutMs so a hung call can't hold the loop. */
  async function checkWithTimeout(shop: string) {
    const work = (async () => reconcile.run(shop, await catalogFor(shop), { now: now() }))();
    work.catch(() => {}); // if we stop waiting, a late failure must not become an unhandled rejection
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`store check timed out after ${Math.round(checkTimeoutMs / 1000)} s`)), checkTimeoutMs);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async tick() {
      const result: TickResult = { checked: [], skipped: [], failed: [] };
      let shops: string[];
      try {
        shops = await installedShops();
      } catch (err) {
        logger.warn("schedule.shops_failed", { error: String((err as Error)?.message ?? err) });
        return result;
      }
      for (const shop of shops) {
        try {
          const reason = await skipReason(shop);
          if (reason) {
            result.skipped.push({ shop, reason });
            continue;
          }
          lastAttempt.set(shop, now().getTime()); // before anything that can fail or hang
          const summary = await checkWithTimeout(shop);
          if (summary.status === "failed") {
            result.failed.push({ shop, error: summary.error ?? "failed" });
            logger.warn("schedule.check_failed", { shop, runId: summary.runId, error: summary.error });
          } else {
            result.checked.push(shop);
            logger.info("schedule.checked", { shop, runId: summary.runId, checked: summary.checked, recovered: summary.recovered, note: summary.sweepNote });
          }
        } catch (err) {
          // For example: no usable Admin API session for this shop, or the check timed out. Log it and go on.
          const error = String((err as Error)?.message ?? err).slice(0, 300);
          result.failed.push({ shop, error });
          logger.warn("schedule.check_failed", { shop, error });
        }
      }
      return result;
    },
  };
}
