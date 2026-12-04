// npm run chaos [-- --url http://localhost:3000] [-- --shop your-store.myshopify.com] [-- --keep]
//
// Six failure scenarios against the running app. Deliveries are signed with
// SHOPIFY_API_SECRET (from .env) and sent over HTTP to /events/products, then
// the database is checked. Stop `npm run worker` first: chaos drives the worker
// itself so it can crash it on purpose.
//
// Scenarios 1–5 use a fake shop (chaos-<run>.myshopify.com) so your real
// changes page stays clean. Scenario 6 (missed delivery) uses your real store
// through the Admin API when --shop is given and installed, otherwise a
// simulated Admin API. Read-only either way.
import { PrismaClient } from "@prisma/client";
import { signBody } from "../app/http/hmac.server";
import { silentLogger } from "../app/http/logger.server";
import { createServices } from "../app/composition.server";
import { createShopifyCatalog, type GraphQL } from "../app/clients/shopify-catalog.server";

try {
  process.loadEnvFile(".env");
} catch {
  /* fine: env may come from the shell */
}

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const URL_BASE = (arg("url") ?? process.env.CHAOS_URL ?? "http://localhost:3000").replace(/\/$/, "");
const SECRET = process.env.SHOPIFY_API_SECRET ?? "";
const RUN = Date.now().toString(36);
const SHOP = `chaos-${RUN}.myshopify.com`;
const db = new PrismaClient();
const services = createServices(db, { logger: silentLogger });
const drain = services.processor.drain;
const reconcile = (shop: string, gql: GraphQL, opts: { since: Date }) =>
  services.reconcile.run(shop, createShopifyCatalog(gql), opts);

let n = 0;
const gid = (kind: "Product" | "ProductVariant") => `gid://shopify/${kind}/9${Date.now() % 1e8}${++n}`;
const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();

interface Sent { status: number }
async function send(plain: string, handle: string, webhookId: string, opts: { tamper?: "body" | "hmac" | "none" } = {}): Promise<Sent> {
  // Real Events bodies carry their own handle (inside what Shopify signs); the app checks it against the header.
  const body = JSON.stringify({ ...JSON.parse(plain), handle });
  let hmac = signBody(body, SECRET);
  let sentBody = body;
  if (opts.tamper === "body") sentBody = body.replace(/"title":"/, '"title":"X');
  if (opts.tamper === "hmac") hmac = signBody(body, SECRET + "x");
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "shopify-shop-domain": SHOP,
    "shopify-webhook-id": webhookId,
    "shopify-handle": handle,
    "shopify-action": handle === "product_created" ? "create" : "update",
    "shopify-topic": "Product",
    "shopify-api-version": "2026-10",
    "shopify-triggered-at": new Date().toISOString(),
    "user-agent": "Shopify-Captain-Hook (chaos)",
  };
  if (opts.tamper !== "none") headers["shopify-hmac-sha256"] = hmac;
  const res = await fetch(`${URL_BASE}/events/products`, { method: "POST", headers, body: sentBody });
  return { status: res.status };
}
// Shaped like the Events reference: envelope + query_variables + data.
const productBody = (id: string, title: string, updatedAt: string) =>
  JSON.stringify({
    topic: "Product",
    action: "update",
    fields_changed: { added: [], updated: [`product[${id}].title`], removed: [] },
    query_variables: { productId: id },
    data: { product: { id, title, status: "ACTIVE", tags: ["chaos"], updatedAt } },
  });
const wid = (s: string) => `chaos-${RUN}-${s}-${++n}`;

type Result = { name: string; pass: boolean; detail: string };
const results: Result[] = [];
async function scenario(name: string, fn: () => Promise<string>) {
  try {
    results.push({ name, pass: true, detail: await fn() });
  } catch (e) {
    results.push({ name, pass: false, detail: (e as Error).message });
  }
}
function expect(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

async function main() {
  if (!SECRET) throw new Error("SHOPIFY_API_SECRET is not set. Run `shopify app env pull` first.");
  try {
    await fetch(`${URL_BASE}/events/products`, { method: "POST", body: "{}" });
  } catch {
    throw new Error(`App not reachable at ${URL_BASE}. Start it, or pass --url.`);
  }

  // Guard: a running worker would race our crash scenario.
  {
    const p = gid("Product");
    const id = wid("probe");
    await send(productBody(p, "Probe", at(0)), "product_created", id);
    await new Promise((r) => setTimeout(r, 1500));
    const row = await db.delivery.findUnique({ where: { shop_webhookId: { shop: SHOP, webhookId: id } } });
    if (!row) throw new Error("Probe delivery wasn't stored. Does the app's SHOPIFY_API_SECRET match .env?");
    if (row.status !== "pending") throw new Error("A worker is running. Stop `npm run worker`, then rerun chaos.");
    await drain();
  }

  // The throwaway shop acts like a store where "Start tracking" was already clicked, so live updates are logged.
  await db.reconcileRun.create({
    data: { shop: SHOP, baseline: true, windowTo: new Date(), status: "succeeded", finishedAt: new Date() },
  });

  await scenario("1. Duplicate (5 sends)", async () => {
    const p = gid("Product");
    const id = wid("dup");
    const body = productBody(p, "Duplicate Mug", at(10));
    for (let i = 0; i < 5; i++) expect((await send(body, "product_created", id)).status === 200, "non-200 response");
    await drain();
    const rows = await db.delivery.findMany({ where: { shop: SHOP, webhookId: id } });
    const changes = await db.change.count({ where: { shop: SHOP, gid: p } });
    expect(rows.length === 1, `${rows.length} delivery rows`);
    expect(rows[0].duplicateCount === 4, `duplicate count ${rows[0].duplicateCount}`);
    expect(changes === 1, `${changes} changes`);
    return "1 delivery row, duplicate count 4, 1 change";
  });

  await scenario("2. Concurrent duplicate (20 parallel)", async () => {
    const p = gid("Product");
    const id = wid("par");
    const body = productBody(p, "Parallel Mug", at(10));
    const res = await Promise.all(Array.from({ length: 20 }, () => send(body, "product_created", id)));
    const bad = res.filter((r) => r.status !== 200).map((r) => r.status);
    expect(bad.length === 0, `non-200 responses: ${bad.join(",")}`);
    await drain();
    const rows = await db.delivery.findMany({ where: { shop: SHOP, webhookId: id } });
    const changes = await db.change.count({ where: { shop: SHOP, gid: p } });
    expect(rows.length === 1 && rows[0].duplicateCount === 19, `rows ${rows.length}, dup ${rows[0]?.duplicateCount}`);
    expect(changes === 1, `${changes} changes`);
    return "20× 200, 1 row, duplicate count 19, 1 change";
  });

  await scenario("3. Out of order", async () => {
    const p = gid("Product");
    await send(productBody(p, "Original", at(0)), "product_created", wid("ooo"));
    const newer = wid("ooo-new");
    const older = wid("ooo-old");
    await send(productBody(p, "Newer title", at(20)), "product_fields", newer);
    await send(productBody(p, "Older title", at(10)), "product_fields", older);
    await drain();
    const state = await db.entityState.findUniqueOrThrow({ where: { shop_gid: { shop: SHOP, gid: p } } });
    const old = await db.delivery.findUniqueOrThrow({ where: { shop_webhookId: { shop: SHOP, webhookId: older } } });
    expect(JSON.parse(state.data).title === "Newer title", `state title ${JSON.parse(state.data).title}`);
    expect(old.status === "stale", `older delivery status ${old.status}`);
    return "state kept 'Newer title', older delivery marked stale";
  });

  await scenario("4. Bad signature", async () => {
    const p = gid("Product");
    const body = productBody(p, "Forged", at(0));
    const ids = [wid("bad-body"), wid("bad-hmac"), wid("no-hmac")];
    const statuses = [
      (await send(body, "product_created", ids[0], { tamper: "body" })).status,
      (await send(body, "product_created", ids[1], { tamper: "hmac" })).status,
      (await send(body, "product_created", ids[2], { tamper: "none" })).status,
    ];
    const stored = await db.delivery.count({ where: { shop: SHOP, webhookId: { in: ids } } });
    expect(statuses.every((s) => s === 401), `statuses ${statuses.join(",")}`);
    expect(stored === 0, `${stored} rows stored`);
    return "altered body, wrong key, missing HMAC: all 401, nothing stored";
  });

  await scenario("5. Worker crash mid-transaction", async () => {
    const p = gid("Product");
    const id = wid("crash");
    await send(productBody(p, "Crash Mug", at(0)), "product_created", id);
    const first = await drain({ beforeCommit: () => { throw new Error("chaos: simulated crash"); } });
    const afterCrash = await db.change.count({ where: { shop: SHOP, gid: p } });
    const row = await db.delivery.findUniqueOrThrow({ where: { shop_webhookId: { shop: SHOP, webhookId: id } } });
    expect(first[0]?.status === "retry", `first attempt ${first[0]?.status}`);
    expect(afterCrash === 0, `${afterCrash} partial changes after crash`);
    expect(row.status === "pending" && row.attempts === 1, `row ${row.status}/${row.attempts}`);
    await drain();
    const afterRetry = await db.change.count({ where: { shop: SHOP, gid: p } });
    expect(afterRetry === 1, `${afterRetry} changes after retry`);
    return "0 changes after crash, row still pending; retry wrote 1";
  });

  await scenario("6. Missed delivery → reconcile twice", missedDelivery);

  // Report
  const w = Math.max(...results.map((r) => r.name.length));
  console.log(`\nChaos run ${RUN} against ${URL_BASE}\n`);
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name.padEnd(w)}  ${r.detail}`);
  const passed = results.filter((r) => r.pass).length;
  console.log(`\n${passed}/${results.length} passed`);
  // Saved for the README and the gate review, so nobody has to copy the table by hand.
  const table = results.map((r) => `${r.pass ? "PASS" : "FAIL"}  ${r.name.padEnd(w)}  ${r.detail}`).join("\n");
  const { appendFileSync, mkdirSync } = await import("node:fs");
  mkdirSync("docs/qa", { recursive: true });
  appendFileSync(
    "docs/qa/chaos-runs.md",
    `\n## ${new Date().toISOString()} · run ${RUN} · ${arg("shop") ? "real store" : "simulated Admin API"}\n\n\`\`\`\n${table}\n\n${passed}/${results.length} passed\n\`\`\`\n`,
  );
  if (!process.argv.includes("--keep")) await cleanup();
  await db.$disconnect();
  process.exit(passed === results.length ? 0 : 1);
}

async function missedDelivery(): Promise<string> {
  const realShop = arg("shop");
  if (realShop) {
    // Real store: pick a product we hold, pretend we missed its last title edit.
    const { unauthenticated } = await import("../app/shopify.server");
    const { graphqlFromAdmin } = await import("../app/clients/shopify-catalog.server");
    const { admin } = await unauthenticated.admin(realShop);
    const gql = graphqlFromAdmin(admin);
    const row = await db.entityState.findFirst({
      where: { shop: realShop, kind: "product", deletedAt: null },
      orderBy: { sourceUpdatedAt: "desc" },
    });
    if (!row || !row.sourceUpdatedAt) throw new Error("No stored products for that shop. Take a baseline first.");
    return runMissed(realShop, row.gid, row.sourceUpdatedAt, gql, "real Admin API");
  }

  // Simulated store: one product whose title changed while we weren't listening.
  const p = gid("Product");
  await send(productBody(p, "Before title", at(0)), "product_created", wid("miss"));
  await drain();
  const updatedAt = new Date();
  const fake: GraphQL = async (query, vars) =>
    query.includes("nodes(ids")
      ? { data: { nodes: ((vars?.ids as string[]) ?? []).map((id) => ({ id })) } } // the delete sweep's look-up: everything still exists
      : query.includes("productVariants")
        ? { data: { productVariants: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } }
        : { data: { products: { nodes: [{ id: p, title: "Edited while offline", status: "ACTIVE", tags: ["chaos"], updatedAt: updatedAt.toISOString() }], pageInfo: { hasNextPage: false, endCursor: null } } } };
  // The store moved on; our stored state is still "Before title" at an older version.
  return runMissed(SHOP, p, updatedAt, fake, "simulated Admin API");
}

async function runMissed(shop: string, productGid: string, updatedAt: Date, gql: GraphQL, label: string) {
  const state = await db.entityState.findUniqueOrThrow({ where: { shop_gid: { shop, gid: productGid } } });
  const fields = JSON.parse(state.data);
  const real = fields.title;
  // Pretend we missed the last edit: stored title goes back to an "old" value.
  await db.entityState.update({ where: { id: state.id }, data: { data: JSON.stringify({ ...fields, title: `${real} (old)` }) } });
  // Window must cover the product's updatedAt. Never start later than the existing
  // checkpoint, or the checkpoint would skip an unchecked gap.
  const cp = await db.reconcileRun.findFirst({ where: { shop, status: "succeeded" }, orderBy: { windowTo: "desc" } });
  const want = new Date(updatedAt.getTime() - 1000);
  const since = cp && cp.windowTo < want ? cp.windowTo : want;
  const before = await db.change.count({ where: { shop, gid: productGid, field: "title", source: "reconcile" } });
  const a = await reconcile(shop, gql, { since });
  const b = await reconcile(shop, gql, { since });
  expect(a.status === "succeeded" && b.status === "succeeded", `runs ${a.status}/${b.status}: ${a.error ?? b.error ?? ""}`);
  const after = await db.change.count({ where: { shop, gid: productGid, field: "title", source: "reconcile" } });
  expect(after - before === 1, `${after - before} recovered title changes`);
  return `exactly 1 recovered change across 2 runs (${label})`;
}

/** Remove this run's throwaway chaos-* rows (pass --keep to inspect them in prisma studio). */
async function cleanup() {
  await db.change.deleteMany({ where: { shop: SHOP } });
  await db.entityState.deleteMany({ where: { shop: SHOP } });
  await db.delivery.deleteMany({ where: { shop: SHOP } });
  await db.reconcileRun.deleteMany({ where: { shop: SHOP } });
  console.log(`cleaned up ${SHOP} (use --keep to leave it)`);
}

main().catch(async (e) => {
  console.error(`chaos: ${(e as Error).message}`);
  await cleanup().catch(() => {});
  await db.$disconnect();
  process.exit(2);
});
