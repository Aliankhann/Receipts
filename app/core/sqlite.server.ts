import type { PrismaClient } from "@prisma/client";

/** WAL lets the app keep accepting deliveries while the worker writes. */
export async function enableWal(db: PrismaClient) {
  await db.$queryRawUnsafe("PRAGMA journal_mode=WAL;");
  await db.$queryRawUnsafe("PRAGMA busy_timeout=5000;");
}
