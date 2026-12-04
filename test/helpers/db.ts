import { mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";

/** A fresh SQLite DB with all migrations applied. One per test file. */
export async function freshDb(name: string): Promise<{ db: PrismaClient; cleanup: () => Promise<void> }> {
  const dir = join(process.cwd(), "test/.tmp");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}-${process.pid}-${Date.now()}.sqlite`);
  const db = new PrismaClient({ datasourceUrl: `file:${file}` });
  const migDir = join(process.cwd(), "prisma/migrations");
  for (const m of readdirSync(migDir).filter((d) => !d.endsWith(".toml")).sort()) {
    const sql = readFileSync(join(migDir, m, "migration.sql"), "utf8");
    for (const stmt of sql.split(/;\s*$/m).map((s) => s.trim()).filter(Boolean)) {
      await db.$executeRawUnsafe(stmt);
    }
  }
  return {
    db,
    cleanup: async () => {
      await db.$disconnect();
      for (const ext of ["", "-journal", "-wal", "-shm"]) rmSync(file + ext, { force: true });
    },
  };
}

export async function resetDb(db: PrismaClient) {
  await db.change.deleteMany();
  await db.delivery.deleteMany();
  await db.entityState.deleteMany();
  await db.reconcileRun.deleteMany();
}

/** Same as clicking "Start tracking": a finished baseline run, so live updates for new products are logged. */
export async function startTracking(db: PrismaClient, shop: string) {
  await db.reconcileRun.create({
    data: { shop, baseline: true, windowTo: new Date("2026-11-01T00:00:00Z"), status: "succeeded", finishedAt: new Date("2026-11-01T00:00:00Z") },
  });
}
