import type { EntityKind, StoredState } from "../domain/types";
import type { Db } from "./db.server";

export interface EntityRef {
  gid: string;
  kind: EntityKind;
  productGid: string;
}

export interface EntityStateRepository {
  get(shop: string, gid: string): Promise<StoredState | null>;
  save(shop: string, ref: EntityRef, state: StoredState): Promise<void>;
  /** Last known title of a product, for labelling change rows. */
  titleOf(shop: string, productGid: string): Promise<string | null>;
  /** Test/chaos helper: overwrite one stored state. */
  findRow(shop: string, gid: string): Promise<{ id: number; data: string; sourceUpdatedAt: Date | null } | null>;
}

export function entityStateRepository(db: Db): EntityStateRepository {
  return {
    async get(shop, gid) {
      const row = await db.entityState.findUnique({ where: { shop_gid: { shop, gid } } });
      return row ? { fields: JSON.parse(row.data), sourceUpdatedAt: row.sourceUpdatedAt, deletedAt: row.deletedAt } : null;
    },

    async save(shop, ref, state) {
      const data = {
        kind: ref.kind,
        productGid: ref.productGid,
        data: JSON.stringify(state.fields),
        sourceUpdatedAt: state.sourceUpdatedAt,
        deletedAt: state.deletedAt,
      };
      await db.entityState.upsert({
        where: { shop_gid: { shop, gid: ref.gid } },
        create: { shop, gid: ref.gid, ...data },
        update: data,
      });
    },

    async titleOf(shop, productGid) {
      const row = await db.entityState.findUnique({ where: { shop_gid: { shop, gid: productGid } }, select: { data: true } });
      return row ? ((JSON.parse(row.data).title as string | undefined) ?? null) : null;
    },

    findRow(shop, gid) {
      return db.entityState.findUnique({
        where: { shop_gid: { shop, gid } },
        select: { id: true, data: true, sourceUpdatedAt: true },
      });
    },
  };
}
