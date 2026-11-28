// npm run worker            → loop forever, applying pending deliveries
// npm run worker -- --once  → drain the queue and exit
import { PrismaClient } from "@prisma/client";
import { processNext } from "../app/core/processor.server";
import { enableWal } from "../app/core/sqlite.server";

const db = new PrismaClient();
const once = process.argv.includes("--once");
let stopping = false;
process.on("SIGINT", () => (stopping = true));
process.on("SIGTERM", () => (stopping = true));

async function main() {
  await enableWal(db);
  console.log(`[worker] started${once ? " (once)" : ""}`);
  while (!stopping) {
    const r = await processNext(db);
    if (r) {
      console.log(`[worker] delivery ${r.id} → ${r.status}${"changes" in r ? ` (${r.changes} changes)` : ` (${r.error})`}`);
      if (r.status === "retry") await sleep(1000);
      continue;
    }
    if (once) break;
    await sleep(500);
  }
  await db.$disconnect();
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
