import type { Change, Delivery, ReconcileRun } from "@prisma/client";
import type { ChangeField, ChangeSource } from "../domain/types";
import type { Db } from "./db.server";

export interface NewChange {
  shop: string;
  gid: string;
  productGid: string;
  productTitle: string | null;
  variantTitle?: string | null;
  field: ChangeField;
  oldValue: string | null;
  newValue: string | null;
  source: ChangeSource;
  deliveryId: number | null;
  reconcileRunId: number | null;
  observedAt?: Date;
}

export interface ChangeFilter {
  field?: ChangeField;
  source?: ChangeSource;
  /** Only rows with id < before (cursor paging, newest first). */
  before?: number;
  take: number;
}

export type ChangeWithEvidence = Change & { delivery: Delivery | null; reconcileRun: ReconcileRun | null };

export interface ChangeRepository {
  insertMany(rows: NewChange[]): Promise<void>;
  list(shop: string, filter: ChangeFilter): Promise<Change[]>;
  findWithEvidence(shop: string, id: number): Promise<ChangeWithEvidence | null>;
  historyFor(shop: string, gid: string, excludeId: number, take: number): Promise<Change[]>;
  countBySource(shop: string, source: ChangeSource): Promise<number>;
}

export function changeRepository(db: Db): ChangeRepository {
  return {
    async insertMany(rows) {
      if (rows.length) await db.change.createMany({ data: rows });
    },

    list(shop, { field, source, before, take }) {
      return db.change.findMany({
        where: { shop, ...(field ? { field } : {}), ...(source ? { source } : {}), ...(before ? { id: { lt: before } } : {}) },
        orderBy: { id: "desc" },
        take,
      });
    },

    findWithEvidence(shop, id) {
      return db.change.findFirst({ where: { id, shop }, include: { delivery: true, reconcileRun: true } });
    },

    historyFor(shop, gid, excludeId, take) {
      return db.change.findMany({ where: { shop, gid, NOT: { id: excludeId } }, orderBy: { id: "desc" }, take });
    },

    countBySource(shop, source) {
      return db.change.count({ where: { shop, source } });
    },
  };
}
