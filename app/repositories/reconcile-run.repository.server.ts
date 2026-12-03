import type { ReconcileRun } from "@prisma/client";
import type { Db } from "./db.server";

export interface ReconcileRunRepository {
  start(run: { shop: string; baseline: boolean; manual: boolean; windowFrom: Date | null; windowTo: Date }): Promise<number>;
  finish(id: number, result: { status: "succeeded" | "failed"; checked: number; recovered: number; error?: string }): Promise<void>;
  /** windowTo of the latest succeeded run that checked everything since the previous checkpoint. Manual windows are skipped, since they may leave a gap. */
  lastCheckpoint(shop: string): Promise<Date | null>;
  latest(shop: string): Promise<ReconcileRun | null>;
}

export function reconcileRunRepository(db: Db): ReconcileRunRepository {
  return {
    async start(run) {
      const row = await db.reconcileRun.create({ data: run, select: { id: true } });
      return row.id;
    },

    async finish(id, { status, checked, recovered, error }) {
      await db.reconcileRun.update({
        where: { id },
        data: { status, checked, recovered, error: error ?? null, finishedAt: new Date() },
      });
    },

    async lastCheckpoint(shop) {
      const run = await db.reconcileRun.findFirst({ where: { shop, status: "succeeded", manual: false }, orderBy: { windowTo: "desc" } });
      return run?.windowTo ?? null;
    },

    latest(shop) {
      return db.reconcileRun.findFirst({ where: { shop }, orderBy: { id: "desc" } });
    },
  };
}
