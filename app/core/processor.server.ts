import type { Prisma, PrismaClient } from "@prisma/client";
import { withBusyRetry } from "./db-retry.server";
import { PayloadError, snapshotsFromDelivery } from "../domain/payload";
import { applySnapshot } from "./store.server";

export const MAX_ATTEMPTS = 5;

export interface ProcessOptions {
  /** Test hook: runs inside the transaction after changes are written, before commit. */
  beforeCommit?: (tx: Prisma.TransactionClient) => Promise<void> | void;
}

export type ProcessResult =
  | { id: number; status: "applied" | "stale" | "failed"; changes: number }
  | { id: number; status: "retry"; error: string };

/**
 * Apply the oldest pending delivery. Everything for one delivery (changes,
 * state, status) commits together or not at all.
 * Returns null when the queue is empty.
 */
export async function processNext(
  db: PrismaClient,
  opts: ProcessOptions = {},
): Promise<ProcessResult | null> {
  const next = await db.delivery.findFirst({
    where: { status: "pending" },
    orderBy: { id: "asc" },
  });
  if (!next) return null;

  try {
    return await withBusyRetry(() =>
      db.$transaction(async (tx) => {
        let snaps;
        try {
          snaps = snapshotsFromDelivery(next.handle, next.rawBody);
        } catch (err) {
          if (!(err instanceof PayloadError)) throw err;
          // Permanent: retrying won't help. Reconcile is the safety net.
          await tx.delivery.update({
            where: { id: next.id },
            data: { status: "failed", lastError: err.message, attempts: { increment: 1 }, processedAt: new Date() },
          });
          return { id: next.id, status: "failed", changes: 0 } as const;
        }

        let changes = 0;
        let allStale = snaps.length > 0;
        for (const snap of snaps) {
          const r = await applySnapshot(tx, next.shop, snap, { source: "events", deliveryId: next.id });
          changes += r.changes.length;
          if (r.outcome !== "stale") allStale = false;
        }
        await opts.beforeCommit?.(tx);

        const status = allStale ? "stale" : "applied";
        await tx.delivery.update({
          where: { id: next.id },
          data: { status, attempts: { increment: 1 }, lastError: null, processedAt: new Date() },
        });
        return { id: next.id, status, changes } as const;
      }),
    );
  } catch (err) {
    // Transaction rolled back: no partial changes. Count the attempt outside it.
    const message = String((err as Error)?.message ?? err).slice(0, 500);
    const attempts = next.attempts + 1;
    await withBusyRetry(() =>
      db.delivery.update({
        where: { id: next.id },
        data: {
          attempts,
          lastError: message,
          ...(attempts >= MAX_ATTEMPTS ? { status: "failed", processedAt: new Date() } : {}),
        },
      }),
    );
    if (attempts >= MAX_ATTEMPTS) return { id: next.id, status: "failed", changes: 0 };
    return { id: next.id, status: "retry", error: message };
  }
}

/** Drain the queue. Used by tests and `npm run worker -- --once`. */
export async function drain(db: PrismaClient, opts: ProcessOptions = {}): Promise<ProcessResult[]> {
  const results: ProcessResult[] = [];
  for (;;) {
    const r = await processNext(db, opts);
    if (!r) return results;
    results.push(r);
    if (r.status === "retry") return results; // don't spin on a failing row
  }
}
