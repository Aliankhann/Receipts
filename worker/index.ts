// npm run worker            → loop forever: apply pending deliveries, and run store checks on a schedule
// npm run worker -- --once  → drain the queue and exit (no schedule)
//
// STORE_CHECK_MINUTES sets how often each tracked shop gets a store check (default 15, 0 turns it off).
import "../app/env.server"; // first: the keys must be set before the Shopify client starts
import prisma from "../app/db.server";
import { services } from "../app/container.server";
import { createShopifyCatalog, graphqlFromAdmin } from "../app/clients/shopify-catalog.server";
import { enableWal } from "../app/repositories/sqlite.server";
import { createStoreCheckScheduler, parseEveryMinutes } from "../app/services/store-check-scheduler.service.server";

const once = process.argv.includes("--once");
const log = services.logger.child({ process: "worker" });
let stopping = false;
process.on("SIGINT", () => (stopping = true));
process.on("SIGTERM", () => (stopping = true));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const interval = parseEveryMinutes(process.env.STORE_CHECK_MINUTES);
if (interval.warning) log.warn("worker.bad_config", { warning: interval.warning });
const everyMs = interval.minutes * 60_000;

const scheduler =
  everyMs > 0 && !once
    ? createStoreCheckScheduler({
        reconcile: services.reconcile,
        runs: services.repos.runs,
        installedShops: () => services.repos.sessions.installedShops(),
        catalogFor: async (shop) => {
          // Loaded only when a check actually needs it: the Shopify client refuses to start without the app keys,
          // and that must never stop the worker from applying deliveries.
          const { unauthenticated } = await import("../app/shopify.server");
          return createShopifyCatalog(graphqlFromAdmin((await unauthenticated.admin(shop)).admin));
        },
        logger: log,
        everyMs,
      })
    : null;
const LOOK_EVERY_MS = 60_000; // how often the scheduler looks at which shops are due

async function main() {
  await enableWal(prisma);
  log.info("worker.started", { once, storeCheckMinutes: scheduler ? interval.minutes : "off" });

  // Store checks run beside the delivery loop, never inside it: a slow or stuck check (a big store, a hung API call)
  // must not hold up applying live updates.
  let tick: Promise<unknown> | null = null;
  let nextLook = Date.now() + 5_000; // first look shortly after start

  while (!stopping) {
    const r = await services.processor.processNext();
    if (r) {
      if (r.status === "retry") await sleep(1000);
      continue;
    }
    if (once) break;
    if (scheduler && !tick && Date.now() >= nextLook) {
      tick = scheduler.tick().finally(() => {
        tick = null;
        nextLook = Date.now() + LOOK_EVERY_MS;
      });
    }
    await sleep(500);
  }

  // Give a store check that is mid-way a few seconds to finish its current step; don't hang on a stuck one.
  if (tick) await Promise.race([tick, sleep(5_000)]);
  log.info("worker.stopped");
  await prisma.$disconnect();
  process.exit(0);
}

main().catch((e) => {
  log.error("worker.crashed", { error: String(e?.stack ?? e) });
  process.exit(1);
});
