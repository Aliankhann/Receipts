import type { Delivery } from "@prisma/client";
import type { DeliveryStatus, IncomingDelivery } from "../domain/types";
import { DuplicateKeyError, isUniqueViolation, type Db } from "./db.server";

export interface DeliveryStats {
  total: number;
  duplicates: number;
  stale: number;
  failed: number;
  pending: number;
}

export type DeliveryListItem = Omit<Delivery, "rawBody" | "shop" | "topic" | "triggeredAt"> & { changeCount: number };

export interface DeliveryRepository {
  findIdByKey(shop: string, webhookId: string): Promise<number | null>;
  /** @throws DuplicateKeyError when (shop, webhookId) already exists */
  insert(d: IncomingDelivery): Promise<number>;
  incrementDuplicate(id: number): Promise<void>;
  oldestPending(): Promise<Delivery | null>;
  /** Final status for this attempt; counts the attempt and stamps processedAt. */
  complete(id: number, status: Exclude<DeliveryStatus, "pending">, error?: string | null): Promise<void>;
  /** Counts a failed attempt. Leaves it pending unless `giveUp`. */
  recordFailedAttempt(id: number, attempts: number, error: string, giveUp: boolean): Promise<void>;
  list(shop: string, filter: { status?: DeliveryStatus; take: number }): Promise<DeliveryListItem[]>;
  stats(shop: string): Promise<DeliveryStats>;
}

export function deliveryRepository(db: Db): DeliveryRepository {
  return {
    async findIdByKey(shop, webhookId) {
      const row = await db.delivery.findUnique({ where: { shop_webhookId: { shop, webhookId } }, select: { id: true } });
      return row?.id ?? null;
    },

    async insert(d) {
      try {
        const row = await db.delivery.create({ data: d, select: { id: true } });
        return row.id;
      } catch (err) {
        if (isUniqueViolation(err)) throw new DuplicateKeyError(`delivery ${d.shop}/${d.webhookId}`);
        throw err;
      }
    },

    async incrementDuplicate(id) {
      await db.delivery.update({ where: { id }, data: { duplicateCount: { increment: 1 } } });
    },

    oldestPending() {
      return db.delivery.findFirst({ where: { status: "pending" }, orderBy: { id: "asc" } });
    },

    async complete(id, status, error = null) {
      await db.delivery.update({
        where: { id },
        data: { status, lastError: error, attempts: { increment: 1 }, processedAt: new Date() },
      });
    },

    async recordFailedAttempt(id, attempts, error, giveUp) {
      await db.delivery.update({
        where: { id },
        data: { attempts, lastError: error, ...(giveUp ? { status: "failed", processedAt: new Date() } : {}) },
      });
    },

    async list(shop, { status, take }) {
      const rows = await db.delivery.findMany({
        where: { shop, ...(status ? { status } : {}) },
        orderBy: { id: "desc" },
        take,
        select: {
          id: true, webhookId: true, handle: true, action: true, status: true, attempts: true,
          duplicateCount: true, lastError: true, receivedAt: true, processedAt: true,
          _count: { select: { changes: true } },
        },
      });
      return rows.map(({ _count, ...d }) => ({ ...d, changeCount: _count.changes }));
    },

    async stats(shop) {
      const [total, dup, stale, failed, pending] = await Promise.all([
        db.delivery.count({ where: { shop } }),
        db.delivery.aggregate({ where: { shop }, _sum: { duplicateCount: true } }),
        db.delivery.count({ where: { shop, status: "stale" } }),
        db.delivery.count({ where: { shop, status: "failed" } }),
        db.delivery.count({ where: { shop, status: "pending" } }),
      ]);
      return { total, duplicates: dup._sum.duplicateCount ?? 0, stale, failed, pending };
    },
  };
}
