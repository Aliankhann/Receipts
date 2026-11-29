// npm run worker            → loop forever, applying pending deliveries
// npm run worker -- --once  → drain the queue and exit
import prisma from "../app/db.server";
import { services } from "../app/container.server";
import { enableWal } from "../app/repositories/sqlite.server";

const once = process.argv.includes("--once");
const log = services.logger.child({ process: "worker" });
let stopping = false;
process.on("SIGINT", () => (stopping = true));
process.on("SIGTERM", () => (stopping = true));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  await enableWal(prisma);
  log.info("worker.started", { once });
  while (!stopping) {
    const r = await services.processor.processNext();
    if (r) {
      if (r.status === "retry") await sleep(1000);
      continue;
    }
    if (once) break;
    await sleep(500);
  }
  log.info("worker.stopped");
  await prisma.$disconnect();
}

main().catch((e) => {
  log.error("worker.crashed", { error: String(e?.stack ?? e) });
  process.exit(1);
});
