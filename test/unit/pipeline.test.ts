import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type PrismaClient } from "@prisma/client";
import { ingestDelivery, drain } from "../helpers/app";
import { verifyHmac, signBody } from "../../app/http/hmac.server";
import { freshDb, resetDb, startTracking } from "../helpers/db";
import { SECRET, SHOP, V, deliveryHeaders, productBody, variantBody, deleteBody, withHandle } from "../helpers/deliveries";

let db: PrismaClient;
let cleanup: () => Promise<void>;
beforeAll(async () => ({ db, cleanup } = await freshDb("pipeline")));
afterAll(() => cleanup());
beforeEach(async () => {
  await resetDb(db);
  await startTracking(db, SHOP);
});

async function send(body: string, handle: string, webhookId?: string) {
  const rawBody = withHandle(body, handle);
  return ingestDelivery(db, { headers: deliveryHeaders(rawBody, { handle, webhookId }), rawBody, secret: SECRET });
}
async function seedVariant(price: string, at: string) {
  await db.entityState.create({
    data: { shop: SHOP, gid: V, kind: "variant", productGid: "gid://shopify/Product/1001", data: JSON.stringify({ price, compareAtPrice: null }), sourceUpdatedAt: new Date(at) },
  });
}

describe("hmac", () => {
  it("accepts a correct signature and rejects a wrong one", () => {
    expect(verifyHmac("abc", signBody("abc", "s"), "s")).toBe(true);
    expect(verifyHmac("abd", signBody("abc", "s"), "s")).toBe(false);
    expect(verifyHmac("abc", null, "s")).toBe(false);
    expect(verifyHmac("abc", "not-base64!!", "s")).toBe(false);
  });
});

describe("ingest + worker", () => {
  it("bad signature → 401 and nothing stored", async () => {
    const body = variantBody({ price: "12.00", updatedAt: "2026-11-28T12:00:10Z" });
    const r = await ingestDelivery(db, { headers: deliveryHeaders(body, { handle: "variant_prices", secret: "wrong" }), rawBody: body, secret: SECRET });
    expect(r.status).toBe(401);
    expect(await db.delivery.count()).toBe(0);
  });

  it("price edit → one change row with old and new values", async () => {
    await seedVariant("10.00", "2026-11-28T12:00:00Z");
    await send(variantBody({ price: "12.00", updatedAt: "2026-11-28T12:00:10Z" }), "variant_prices");
    await drain(db);
    const rows = await db.change.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ field: "price", oldValue: "10.00", newValue: "12.00", source: "events", productTitle: "Alpine Mug" });
    expect(rows[0].deliveryId).not.toBeNull();
  });

  it("same delivery 5 times → 1 row, duplicateCount 4, 1 change", async () => {
    await seedVariant("10.00", "2026-11-28T12:00:00Z");
    const body = variantBody({ price: "12.00", updatedAt: "2026-11-28T12:00:10Z" });
    for (let i = 0; i < 5; i++) expect((await send(body, "variant_prices", "dup-1")).status).toBe(200);
    await drain(db);
    const d = await db.delivery.findMany();
    expect(d).toHaveLength(1);
    expect(d[0].duplicateCount).toBe(4);
    expect(await db.change.count()).toBe(1);
  });

  it("20 parallel copies → single effect, no errors", async () => {
    await seedVariant("10.00", "2026-11-28T12:00:00Z");
    const body = variantBody({ price: "12.00", updatedAt: "2026-11-28T12:00:10Z" });
    const rs = await Promise.all(Array.from({ length: 20 }, () => send(body, "variant_prices", "par-1")));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    await drain(db);
    const d = await db.delivery.findMany();
    expect(d).toHaveLength(1);
    expect(d[0].duplicateCount).toBe(19);
    expect(await db.change.count()).toBe(1);
  });

  it("newer then older → state stays new, older marked stale", async () => {
    await seedVariant("10.00", "2026-11-28T12:00:00Z");
    await send(variantBody({ price: "15.00", updatedAt: "2026-11-28T12:00:20Z" }), "variant_prices");
    await send(variantBody({ price: "12.00", updatedAt: "2026-11-28T12:00:10Z" }), "variant_prices");
    await drain(db);
    const statuses = (await db.delivery.findMany({ orderBy: { id: "asc" } })).map((d) => d.status);
    expect(statuses).toEqual(["applied", "stale"]);
    const state = await db.entityState.findUniqueOrThrow({ where: { shop_gid: { shop: SHOP, gid: V } } });
    expect(JSON.parse(state.data).price).toBe("15.00");
  });

  it("crash inside the transaction → no partial changes; retry succeeds", async () => {
    await seedVariant("10.00", "2026-11-28T12:00:00Z");
    await send(variantBody({ price: "12.00", updatedAt: "2026-11-28T12:00:10Z" }), "variant_prices");
    const first = await drain(db, { beforeCommit: () => { throw new Error("boom"); } });
    expect(first[0].status).toBe("retry");
    expect(await db.change.count()).toBe(0);
    const d = await db.delivery.findFirstOrThrow();
    expect(d).toMatchObject({ status: "pending", attempts: 1, lastError: "boom" });
    await drain(db);
    expect(await db.change.count()).toBe(1);
    expect((await db.delivery.findFirstOrThrow()).status).toBe("applied");
  });

  it("create, edit, delete, late update → created, title, deleted; late update stale", async () => {
    await send(productBody({ title: "Mug", updatedAt: "2026-11-28T12:00:00Z" }), "product_created");
    await send(productBody({ title: "Big Mug", updatedAt: "2026-11-28T12:00:10Z" }), "product_fields");
    await send(deleteBody(), "product_deleted");
    await send(productBody({ title: "Zombie", updatedAt: "2026-11-28T12:00:20Z" }), "product_fields");
    await drain(db);
    expect((await db.change.findMany({ orderBy: { id: "asc" } })).map((c) => c.field)).toEqual(["created", "title", "deleted"]);
    expect((await db.delivery.findMany({ orderBy: { id: "asc" } })).map((d) => d.status)).toEqual(["applied", "applied", "applied", "stale"]);
  });

  it("payload_url → failed with reason, no changes", async () => {
    await send(JSON.stringify({ payload_url: "https://example.com/big.json" }), "product_fields");
    await drain(db);
    expect(await db.delivery.findFirstOrThrow()).toMatchObject({ status: "failed" });
    expect((await db.delivery.findFirstOrThrow()).lastError).toMatch(/payload_url/);
    expect(await db.change.count()).toBe(0);
  });
});

describe("before and after Start tracking (real database)", () => {
  async function untracked() {
    await db.reconcileRun.deleteMany(); // no baseline yet
  }

  it("a rename of an unseen product before tracking records state, writes no row, and the delivery is applied", async () => {
    await untracked();
    await send(productBody({ title: "Tee", updatedAt: "2026-11-28T12:00:10Z" }), "product_fields");
    expect((await drain(db))[0]).toMatchObject({ status: "applied", changes: 0 });
    expect(await db.change.count()).toBe(0);
    expect(JSON.parse((await db.entityState.findFirstOrThrow()).data).title).toBe("Tee");
  });

  it("an unseen variant's price before tracking is stored quietly too, and is the 'before' for the next edit", async () => {
    await untracked();
    await send(variantBody({ price: "9.00", updatedAt: "2026-11-28T12:00:10Z" }), "variant_prices");
    await drain(db);
    expect(await db.change.count()).toBe(0);
    await startTracking(db, SHOP);
    await send(variantBody({ price: "12.00", updatedAt: "2026-11-28T12:05:00Z" }), "variant_prices");
    await drain(db);
    const rows = await db.change.findMany();
    expect(rows.map((c) => [c.field, c.oldValue, c.newValue])).toEqual([["price", "9.00", "12.00"]]);
  });

  it("once a baseline has finished, an update for an unseen product (create missed) is logged as created", async () => {
    await send(productBody({ title: "Made offline", updatedAt: "2026-11-28T12:00:10Z" }), "product_fields");
    await drain(db);
    expect((await db.change.findMany()).map((c) => [c.field, c.newValue])).toEqual([["created", "Made offline"]]);
  });

  it("another shop's finished baseline doesn't switch tracking on, and a manual run doesn't either", async () => {
    await untracked();
    await startTracking(db, "other.myshopify.com");
    await db.reconcileRun.create({ data: { shop: SHOP, baseline: false, manual: true, windowTo: new Date(), status: "succeeded" } });
    await send(productBody({ title: "Tee", updatedAt: "2026-11-28T12:00:10Z" }), "product_fields");
    await drain(db);
    expect(await db.change.count()).toBe(0);
  });
});

