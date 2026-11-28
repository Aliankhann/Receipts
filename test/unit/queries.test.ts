import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { getEvidence, getHealth, listChanges, listDeliveries, pageChanges } from "../../app/core/queries.server";
import { ingestDelivery } from "../../app/core/inbox.server";
import { drain } from "../../app/core/processor.server";
import { freshDb, resetDb } from "../helpers/db";
import { SECRET, SHOP, deliveryHeaders, productBody } from "../helpers/deliveries";

let db: PrismaClient;
let cleanup: () => Promise<void>;
beforeAll(async () => ({ db, cleanup } = await freshDb("queries")));
afterAll(() => cleanup());
beforeEach(() => resetDb(db));

const send = (rawBody: string, handle: string, webhookId?: string) =>
  ingestDelivery(db, { headers: deliveryHeaders(rawBody, { handle, webhookId }), rawBody, secret: SECRET });

describe("queries", () => {
  it("zero rows → zero health, empty list", async () => {
    expect(await getHealth(db, SHOP)).toEqual({ deliveries: 0, duplicatesDropped: 0, stale: 0, failed: 0, pending: 0, recovered: 0, lastReconcile: null });
    expect(await listChanges(db, SHOP, {})).toEqual([]);
  });

  it("counts deliveries, duplicates, stale and failed", async () => {
    await send(productBody({ title: "A", updatedAt: "2026-11-28T12:00:10Z" }), "product_created", "a");
    await send(productBody({ title: "A", updatedAt: "2026-11-28T12:00:10Z" }), "product_created", "a");
    await send(productBody({ title: "Old", updatedAt: "2026-11-28T12:00:00Z" }), "product_fields", "b");
    await send("{", "product_fields", "c");
    await drain(db);
    const h = await getHealth(db, SHOP);
    expect(h).toMatchObject({ deliveries: 3, duplicatesDropped: 1, stale: 1, failed: 1, pending: 0 });
  });

  it("filters by field and source; evidence includes the delivery", async () => {
    await send(productBody({ title: "A", updatedAt: "2026-11-28T12:00:00Z" }), "product_created");
    await send(productBody({ title: "B", updatedAt: "2026-11-28T12:00:10Z" }), "product_fields");
    await drain(db);
    expect((await listChanges(db, SHOP, { field: "title" })).map((c) => c.newValue)).toEqual(["B"]);
    expect(await listChanges(db, SHOP, { source: "reconcile" })).toEqual([]);
    expect(await listChanges(db, SHOP, { field: "bogus" })).toHaveLength(2); // unknown filter ignored
    const [title] = await listChanges(db, SHOP, { field: "title" });
    const ev = await getEvidence(db, SHOP, title.id);
    expect(ev?.change.delivery?.handle).toBe("product_fields");
    expect(ev?.history.map((c) => c.field)).toEqual(["created"]);
    expect(await getEvidence(db, "other.myshopify.com", title.id)).toBeNull();
  });
});

describe("paging and deliveries", () => {
  it("pageChanges walks older pages with a cursor and ends with null", async () => {
    for (let i = 0; i < 5; i++) {
      await send(productBody({ id: `gid://shopify/Product/${500 + i}`, title: `P${i}`, updatedAt: "2026-11-28T12:00:00Z" }), "product_created");
    }
    await drain(db);
    const p1 = await pageChanges(db, SHOP, {}, 2);
    const p2 = await pageChanges(db, SHOP, { before: p1.nextBefore }, 2);
    const p3 = await pageChanges(db, SHOP, { before: p2.nextBefore }, 2);
    expect([p1.rows, p2.rows, p3.rows].map((r) => r.map((c) => c.newValue))).toEqual([["P4", "P3"], ["P2", "P1"], ["P0"]]);
    expect(p3.nextBefore).toBeNull();
    expect((await pageChanges(db, SHOP, { before: -1 }, 2)).rows.map((c) => c.newValue)).toEqual(["P4", "P3"]);
  });

  it("listDeliveries shows stale and failed deliveries with their reason and change count", async () => {
    await send(productBody({ title: "A", updatedAt: "2026-11-28T12:00:10Z" }), "product_created");
    await send(productBody({ title: "Old", updatedAt: "2026-11-28T12:00:00Z" }), "product_fields");
    await send("{", "product_fields");
    await drain(db);
    const all = await listDeliveries(db, SHOP, {});
    expect(all.map((d) => [d.status, d._count.changes])).toEqual([["failed", 0], ["stale", 0], ["applied", 1]]);
    const failed = await listDeliveries(db, SHOP, { status: "failed" });
    expect(failed).toHaveLength(1);
    expect(failed[0].lastError).toMatch(/not JSON/);
    expect(await listDeliveries(db, SHOP, { status: "bogus" })).toHaveLength(3);
  });
});
