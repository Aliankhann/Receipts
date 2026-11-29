import type { Prisma } from "@prisma/client";
import { applyState } from "../domain/apply-state";
import type { ApplyResult, Snapshot, StoredState } from "../domain/types";

type Tx = Prisma.TransactionClient;

export interface Provenance {
  source: "events" | "reconcile";
  deliveryId?: number;
  reconcileRunId?: number;
  baseline?: boolean;
  now?: Date;
}

/**
 * Load stored state, run applyState, write changes and new state.
 * Call inside a transaction: the read and the writes must be atomic.
 */
export async function applySnapshot(
  tx: Tx,
  shop: string,
  snap: Snapshot,
  prov: Provenance,
): Promise<ApplyResult> {
  const row = await tx.entityState.findUnique({ where: { shop_gid: { shop, gid: snap.gid } } });
  const stored: StoredState | null = row
    ? { fields: JSON.parse(row.data), sourceUpdatedAt: row.sourceUpdatedAt, deletedAt: row.deletedAt }
    : null;

  const result = applyState(stored, snap, { baseline: prov.baseline, now: prov.now });

  if (result.next) {
    const data = {
      kind: snap.kind,
      productGid: snap.productGid,
      data: JSON.stringify(result.next.fields),
      sourceUpdatedAt: result.next.sourceUpdatedAt,
      deletedAt: result.next.deletedAt,
    };
    await tx.entityState.upsert({
      where: { shop_gid: { shop, gid: snap.gid } },
      create: { shop, gid: snap.gid, ...data },
      update: data,
    });
  }

  if (result.changes.length) {
    const productTitle = snap.productTitle ?? (await titleFor(tx, shop, snap.productGid));
    await tx.change.createMany({
      data: result.changes.map((c) => ({
        shop,
        gid: snap.gid,
        productGid: snap.productGid,
        productTitle,
        field: c.field,
        oldValue: c.oldValue,
        newValue: c.newValue,
        source: prov.source,
        deliveryId: prov.deliveryId ?? null,
        reconcileRunId: prov.reconcileRunId ?? null,
        ...(prov.now ? { observedAt: prov.now } : {}),
      })),
    });
  }
  return result;
}

async function titleFor(tx: Tx, shop: string, productGid: string): Promise<string | null> {
  const row = await tx.entityState.findUnique({ where: { shop_gid: { shop, gid: productGid } } });
  if (!row) return null;
  return (JSON.parse(row.data).title as string | undefined) ?? null;
}
