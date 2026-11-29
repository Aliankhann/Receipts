import { DELIVERY_STATUSES, FIELD_FILTERS, SOURCE_FILTERS } from "../ui/format";
import { presentChanges, type ChangeRow } from "../ui/present";
import type { ChangeRepository, DeliveryRepository, EntityStateRepository, ReconcileRunRepository } from "../repositories/index.server";

/** Read side for the admin pages. Validates filters so repositories only ever see known values. */

export interface Health {
  deliveries: number;
  duplicatesDropped: number;
  stale: number;
  failed: number;
  pending: number;
  recovered: number;
  lastReconcile: { at: Date; status: string; baseline: boolean; recovered: number } | null;
}

export interface ChangeQuery {
  field?: string | null;
  source?: string | null;
  before?: number | null;
}

const pick = <T extends string>(allowed: readonly T[], v: string | null | undefined) => allowed.find((a) => a === v);
const cursor = (v: number | null | undefined) => (v && Number.isSafeInteger(v) && v > 0 ? v : undefined);

export function createChangesService(deps: {
  deliveries: DeliveryRepository;
  changes: ChangeRepository;
  states: EntityStateRepository;
  runs: ReconcileRunRepository;
}) {
  const { deliveries, changes, states, runs } = deps;

  const list = (shop: string, q: ChangeQuery & { take?: number }) =>
    changes.list(shop, {
      field: pick(FIELD_FILTERS, q.field),
      source: pick(SOURCE_FILTERS, q.source),
      before: cursor(q.before),
      take: q.take ?? 100,
    });

  /** Wording and grouping for a page of rows (stored rows stay as they are). */
  const present = async (shop: string, rows: ChangeRow[]) => {
    const gids = [...new Set(rows.filter((r) => r.gid.includes("/ProductVariant/")).map((r) => r.productGid))];
    return presentChanges(rows, await states.variantCounts(shop, gids));
  };

  return {
    async health(shop: string): Promise<Health> {
      const [stats, recovered, last] = await Promise.all([
        deliveries.stats(shop),
        changes.countBySource(shop, "reconcile"),
        runs.latest(shop),
      ]);
      return {
        deliveries: stats.total,
        duplicatesDropped: stats.duplicates,
        stale: stats.stale,
        failed: stats.failed,
        pending: stats.pending,
        recovered,
        lastReconcile: last
          ? { at: last.finishedAt ?? last.startedAt, status: last.status, baseline: last.baseline, recovered: last.recovered }
          : null,
      };
    },

    list,

    /** One page, newest first, plus the cursor for the next (older) page. */
    async page(shop: string, q: ChangeQuery, pageSize = 50) {
      const rows = await list(shop, { ...q, take: pageSize + 1 });
      const more = rows.length > pageSize;
      const page = more ? rows.slice(0, pageSize) : rows;
      return { rows: page, nextBefore: more ? page[page.length - 1].id : null };
    },

    present,

    async evidence(shop: string, id: number) {
      if (!Number.isSafeInteger(id) || id < 1) return null;
      const change = await changes.findWithEvidence(shop, id);
      if (!change) return null;
      const [view] = await present(shop, [change]);
      return { change, view, history: await changes.historyFor(shop, change.gid, id, 10) };
    },

    deliveries(shop: string, q: { status?: string | null; take?: number }) {
      return deliveries.list(shop, { status: pick(DELIVERY_STATUSES, q.status), take: q.take ?? 100 });
    },
  };
}

export type ChangesService = ReturnType<typeof createChangesService>;
