// npm run fixtures:export
// S3 spike helper: copy the latest real delivery for each subscription handle
// into test/fixtures/events/<handle>.json, with the store domain replaced.
import { mkdirSync, writeFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";

const db = new PrismaClient();
const SAFE = "example.myshopify.com";

async function main() {
  mkdirSync("test/fixtures/events", { recursive: true });
  const rows = await db.delivery.findMany({ where: { NOT: { shop: { startsWith: "chaos-" } } }, orderBy: { id: "desc" } });
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.handle)) continue;
    seen.add(r.handle);
    const store = r.shop.replace(".myshopify.com", "");
    const scrub = (s: string) => s.split(r.shop).join(SAFE).split(store).join("example");
    const fixture = {
      handle: r.handle,
      action: r.action,
      topic: r.topic,
      triggeredAt: r.triggeredAt,
      body: JSON.parse(scrub(r.rawBody)),
    };
    const out = `test/fixtures/events/${r.handle}.json`;
    writeFileSync(out, JSON.stringify(fixture, null, 2) + "\n");
    console.log(`wrote ${out}`);
  }
  if (!seen.size) console.log("No real deliveries yet. Edit products in admin with the app and worker running.");
  await db.$disconnect();
}
main();
