import type { PrismaClient } from "@prisma/client";
import { FIELD_FILTERS, SOURCE_FILTERS } from "./format";

/** Read models for the changes page. Kept here so they're unit-tested. */

export interface Health {
  deliveries: number;
  duplicatesDropped: number;
  stale: number;
  failed: number;
  pending: number;
  recovered: number;
  lastReconcile: { at: Date; status: string; baseline: boolean; recovered: number } | null;
}

export async function getHealth(db: PrismaClient, shop: string): Promise<Health> {
  const [deliveries, dup, stale, failed, pending, recovered, last] = await Promise.all([
    db.delivery.count({ where: { shop } }),
    db.delivery.aggregate({ where: { shop }, _sum: { duplicateCount: true } }),
    db.delivery.count({ where: { shop, status: "stale" } }),
    db.delivery.count({ where: { shop, status: "failed" } }),
    db.delivery.count({ where: { shop, status: "pending" } }),
    db.change.count({ where: { shop, source: "reconcile" } }),
    db.reconcileRun.findFirst({ where: { shop }, orderBy: { id: "desc" } }),
  ]);
  return {
    deliveries,
    duplicatesDropped: dup._sum.duplicateCount ?? 0,
    stale,
    failed,
    pending,
    recovered,
    lastReconcile: last
      ? { at: last.finishedAt ?? last.startedAt, status: last.status, baseline: last.baseline, recovered: last.recovered }
      : null,
  };
}

export async function listChanges(
  db: PrismaClient,
  shop: string,
  filter: { field?: string | null; source?: string | null; before?: number | null; take?: number },
) {
  const field = FIELD_FILTERS.find((f) => f === filter.field);
  const source = SOURCE_FILTERS.find((s) => s === filter.source);
  const before = filter.before && Number.isSafeInteger(filter.before) && filter.before > 0 ? filter.before : null;
  return db.change.findMany({
    where: { shop, ...(field ? { field } : {}), ...(source ? { source } : {}), ...(before ? { id: { lt: before } } : {}) },
    orderBy: { id: "desc" },
    take: filter.take ?? 100,
  });
}

/** One page of changes, newest first, plus the cursor for the next (older) page. */
export async function pageChanges(
  db: PrismaClient,
  shop: string,
  filter: { field?: string | null; source?: string | null; before?: number | null },
  pageSize = 50,
) {
  const rows = await listChanges(db, shop, { ...filter, take: pageSize + 1 });
  const more = rows.length > pageSize;
  const page = more ? rows.slice(0, pageSize) : rows;
  return { rows: page, nextBefore: more ? page[page.length - 1].id : null };
}

export const DELIVERY_STATUSES = ["pending", "applied", "stale", "failed"] as const;

/** Every delivery, including the ones that produced no change row (stale, failed). */
export async function listDeliveries(
  db: PrismaClient,
  shop: string,
  filter: { status?: string | null; take?: number },
) {
  const status = DELIVERY_STATUSES.find((s) => s === filter.status);
  return db.delivery.findMany({
    where: { shop, ...(status ? { status } : {}) },
    orderBy: { id: "desc" },
    take: filter.take ?? 100,
    select: {
      id: true, webhookId: true, handle: true, action: true, status: true, attempts: true,
      duplicateCount: true, lastError: true, receivedAt: true, processedAt: true,
      _count: { select: { changes: true } },
    },
  });
}

export async function getEvidence(db: PrismaClient, shop: string, id: number) {
  if (!Number.isSafeInteger(id) || id < 1) return null;
  const change = await db.change.findFirst({
    where: { id, shop },
    include: { delivery: true, reconcileRun: true },
  });
  if (!change) return null;
  // Everything else we've recorded for this entity, newest first: context for the row.
  const history = await db.change.findMany({
    where: { shop, gid: change.gid, NOT: { id } },
    orderBy: { id: "desc" },
    take: 10,
  });
  return { change, history };
}
