import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { getEvidence, getHealth, listChanges } from "../../app/core/queries.server";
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
