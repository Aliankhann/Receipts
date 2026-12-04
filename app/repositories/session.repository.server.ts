import type { Db } from "./db.server";

export interface SessionRepository {
  /** Shops the app is installed on: those with an offline session (the kind that can call the Admin API without a user). */
  installedShops(): Promise<string[]>;
}

export function sessionRepository(db: Db): SessionRepository {
  return {
    async installedShops() {
      const rows = await db.session.findMany({ where: { isOnline: false }, select: { shop: true }, distinct: ["shop"] });
      return rows.map((r) => r.shop);
    },
  };
}
