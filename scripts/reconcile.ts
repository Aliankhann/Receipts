// npm run reconcile [-- --shop example.myshopify.com] [-- --since 2026-11-28T00:00:00Z] [-- --allow-mass-delete]
// Read-only: pages products and variants updated since the last checkpoint.
// First run (no checkpoint) is a baseline snapshot that writes no change rows.
import "../app/env.server"; // first: the keys must be set before the Shopify client starts
import prisma from "../app/db.server";
import { unauthenticated } from "../app/shopify.server";
import { services } from "../app/container.server";
import { createShopifyCatalog, graphqlFromAdmin } from "../app/clients/shopify-catalog.server";
import { enableWal } from "../app/repositories/sqlite.server";

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

async function main() {
  await enableWal(prisma);
  const shop = arg("shop") ?? process.env.SHOP ?? (await onlyShop());
  const since = arg("since");
  const { admin } = await unauthenticated.admin(shop); // offline session, refreshes expiring tokens
  const catalog = createShopifyCatalog(graphqlFromAdmin(admin));
  const allowMassDelete = process.argv.includes("--allow-mass-delete");
  const r = await services.reconcile.run(shop, catalog, { ...(since ? { since: new Date(since) } : {}), allowMassDelete });
  console.log(
    `[reconcile] run ${r.runId} ${r.status}${r.baseline ? " (baseline)" : ""}: checked ${r.checked}, recovered ${r.recovered}, window ${r.windowFrom?.toISOString() ?? "start"} → ${r.windowTo.toISOString()}${r.error ? `, error: ${r.error}` : ""}`,
  );
  if (r.sweepNote) console.log(`[reconcile] ${r.sweepNote}`);
  await prisma.$disconnect();
  process.exit(r.status === "succeeded" ? 0 : 1);
}

async function onlyShop(): Promise<string> {
  const shops = await prisma.session.findMany({ where: { isOnline: false }, select: { shop: true }, distinct: ["shop"] });
  if (shops.length !== 1) throw new Error(`Pass --shop: found ${shops.length} installed shops`);
  return shops[0].shop;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
