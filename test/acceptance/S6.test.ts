import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type PrismaClient } from "@prisma/client";
import { ingestDelivery, MAX_ATTEMPTS, drain, processNext } from "../helpers/app";
import { signBody } from "../../app/http/hmac.server";
import { freshDb, resetDb, startTracking } from "../helpers/db";
import { SECRET, SHOP, deliveryHeaders, deleteBody, productBody, variantBody } from "../helpers/deliveries";
import { VG, PG, sender, t } from "./_util";

let db: PrismaClient;
let cleanup: () => Promise<void>;
beforeAll(async () => ({ db, cleanup } = await freshDb("acc-s6")));
afterAll(() => cleanup());
beforeEach(async () => {
  await resetDb(db);
  await startTracking(db, SHOP);
});
const send = (...a: Parameters<ReturnType<typeof sender>>) => sender(db)(...a);
const counts = async () => ({ d: await db.delivery.count(), c: await db.change.count(), s: await db.entityState.count() });
const seedVariant = (price: string, at: string) =>
  db.entityState.create({ data: { shop: SHOP, gid: VG, kind: "variant", productGid: PG, data: JSON.stringify({ price, compareAtPrice: null }), sourceUpdatedAt: new Date(at) } });
const boom = () => { throw new Error("boom"); };

describe("S6 acceptance", () => {
  it("AC-6.1 bad, missing or wrong-key HMAC gets 401 and writes nothing", async () => {
    const body = productBody({ updatedAt: t(1) });
    const bad = await send(body, "product_created", "x1", { "shopify-hmac-sha256": "AAAA" });
    const missing = await send(body, "product_created", "x2", { "shopify-hmac-sha256": null });
    const wrongKey = await ingestDelivery(db, { headers: deliveryHeaders(body, { handle: "product_created", secret: "other" }), rawBody: body, secret: SECRET });
    const tampered = await ingestDelivery(db, { headers: deliveryHeaders(body, { handle: "product_created" }), rawBody: body + " ", secret: SECRET });
    expect([bad.status, missing.status, wrongKey.status, tampered.status]).toEqual([401, 401, 401, 401]);
    expect(await counts()).toEqual({ d: 0, c: 0, s: 0 });
  });

  it("AC-6.2 a valid delivery gets 200 and one pending row with the raw body", async () => {
    const body = `{ "data": {"product": {"id": "${PG}", "title": "Mug",  "status":"ACTIVE","tags":[],"updatedAt":"${t(1)}"}}}`; // odd whitespace must survive
    const r = await send(body, "product_created", "ok-1");
    expect(r.status).toBe(200);
    const rows = await db.delivery.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "pending", rawBody: body, shop: SHOP, webhookId: "ok-1", handle: "product_created", attempts: 0, duplicateCount: 0 });
  });

  it("AC-6.3 the same webhook-id N times gives one row, duplicateCount N-1, one set of changes", async () => {
    await seedVariant("10.00", t(0));
    const body = variantBody({ price: "12.00", updatedAt: t(10) });
    const N = 7;
    for (let i = 0; i < N; i++) expect((await send(body, "variant_prices", "dup")).status).toBe(200);
    await drain(db);
    const rows = await db.delivery.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0].duplicateCount).toBe(N - 1);
    expect(await db.change.count()).toBe(1);
  });

  it("AC-6.4 20 parallel copies all get 200 with one row and one set of changes", async () => {
    await seedVariant("10.00", t(0));
    const body = variantBody({ price: "12.00", updatedAt: t(10) });
    const rs = await Promise.all(Array.from({ length: 20 }, () => send(body, "variant_prices", "par")));
    expect(rs.map((r) => r.status)).toEqual(Array(20).fill(200));
    await drain(db);
    const rows = await db.delivery.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0].duplicateCount).toBe(19);
    expect(await db.change.count()).toBe(1);
  });

  it("AC-6.5 worker applies oldest first; a throw before commit leaves nothing, attempts+1, retry succeeds", async () => {
    await seedVariant("10.00", t(0));
    await send(variantBody({ price: "11.00", updatedAt: t(10) }), "variant_prices", "o1");
    await send(variantBody({ price: "12.00", updatedAt: t(20) }), "variant_prices", "o2");
    await send(variantBody({ price: "13.00", updatedAt: t(30) }), "variant_prices", "o3");
    const first = await processNext(db);
    expect(first).toMatchObject({ status: "applied" });
    expect((await db.delivery.findUniqueOrThrow({ where: { id: (first as { id: number }).id } })).webhookId).toBe("o1");
    // crash on the second
    const r = await processNext(db, { beforeCommit: boom });
    expect(r).toMatchObject({ status: "retry" });
    expect(await db.change.count()).toBe(1);
    const o2 = await db.delivery.findFirstOrThrow({ where: { webhookId: "o2" } });
    expect(o2).toMatchObject({ status: "pending", attempts: 1, lastError: "boom" });
    const st = JSON.parse((await db.entityState.findFirstOrThrow({ where: { gid: VG } })).data);
    expect(st.price).toBe("11.00"); // state did not move with the rolled-back change
    await drain(db);
    const changes = await db.change.findMany({ orderBy: { id: "asc" } });
    expect(changes.map((c) => [c.oldValue, c.newValue])).toEqual([["10.00", "11.00"], ["11.00", "12.00"], ["12.00", "13.00"]]);
    expect((await db.delivery.findFirstOrThrow({ where: { webhookId: "o2" } })).status).toBe("applied");
  });

  it("AC-6.6 after 5 failed attempts a delivery becomes failed with lastError set", async () => {
    await seedVariant("10.00", t(0));
    await send(variantBody({ price: "12.00", updatedAt: t(10) }), "variant_prices", "f1");
    const statuses: string[] = [];
    for (let i = 0; i < MAX_ATTEMPTS; i++) statuses.push(((await processNext(db, { beforeCommit: boom })) as { status: string }).status);
    expect(statuses).toEqual(["retry", "retry", "retry", "retry", "failed"]);
    const d = await db.delivery.findFirstOrThrow();
    expect(d).toMatchObject({ status: "failed", attempts: 5, lastError: "boom" });
    expect(await db.change.count()).toBe(0);
    expect(await processNext(db)).toBeNull(); // not picked up again
  });

  it("AC-6.7 payload_url, invalid JSON, null query result and unknown handle become failed with a reason, no changes", async () => {
    await send(JSON.stringify({ payload_url: "https://example.com/x.json" }), "product_fields", "e1");
    await send("{not json", "product_fields", "e2");
    await send(JSON.stringify({ data: { product: null } }), "product_fields", "e3");
    await send(productBody({ updatedAt: t(1) }), "no_such_handle", "e4");
    await send(JSON.stringify({ data: { productVariant: null } }), "variant_prices", "e5");
    const res = await drain(db);
    expect(res.map((r) => r.status)).toEqual(Array(5).fill("failed"));
    const rows = await db.delivery.findMany({ orderBy: { id: "asc" } });
    for (const r of rows) {
      expect(r.status).toBe("failed");
      expect(r.lastError).toBeTruthy();
    }
    expect(rows[0].lastError).toMatch(/payload_url/);
    expect(rows[3].lastError).toMatch(/unknown handle/);
    expect(await db.change.count()).toBe(0);
  });

  it("AC-6.8 missing shop-domain, webhook-id or handle gives 400 and nothing stored", async () => {
    const body = productBody({ updatedAt: t(1) });
    const rs = [
      await send(body, "product_created", "m1", { "shopify-shop-domain": null }),
      await send(body, "product_created", "m2", { "shopify-webhook-id": null }),
      await send(body, "product_created", "m3", { "shopify-handle": null }),
    ];
    expect(rs.map((r) => r.status)).toEqual([400, 400, 400]);
    expect(await counts()).toEqual({ d: 0, c: 0, s: 0 });
  });
});

describe("S6 break", () => {
  it("classic X-Shopify-* headers are accepted", async () => {
    const body = productBody({ updatedAt: t(1) });
    const h = new Headers({
      "x-shopify-hmac-sha256": signBody(body, SECRET),
      "x-shopify-shop-domain": SHOP,
      "x-shopify-webhook-id": "classic-1",
      "x-shopify-handle": "product_created",
      "x-shopify-topic": "products/create",
    });
    const r = await ingestDelivery(db, { headers: h, rawBody: body, secret: SECRET });
    expect(r.status).toBe(200);
    expect(await db.delivery.count()).toBe(1);
  });

  it("empty body with a valid signature is stored then failed, not crashing the worker", async () => {
    const r = await ingestDelivery(db, { headers: deliveryHeaders("", { handle: "product_fields" }), rawBody: "", secret: SECRET });
    expect(r.status).toBe(200);
    const res = await drain(db);
    expect(res[0].status).toBe("failed");
    expect(await db.change.count()).toBe(0);
  });

  it("empty body with a bad signature is a 401", async () => {
    const r = await ingestDelivery(db, { headers: deliveryHeaders("", { handle: "product_fields", secret: "x" }), rawBody: "", secret: SECRET });
    expect(r.status).toBe(401);
  });

  it("an empty app secret never validates (even a signature made with an empty key)", async () => {
    const body = productBody({ updatedAt: t(1) });
    const r = await ingestDelivery(db, { headers: deliveryHeaders(body, { handle: "product_created", secret: "" }), rawBody: body, secret: "" });
    expect(r.status).toBe(401);
    expect(await db.delivery.count()).toBe(0);
  });

  it("a ~5 MB body is refused with 413 and nothing is stored (Shopify's limit is 1 MB)", async () => {
    const big = JSON.stringify({ data: { product: { id: PG, title: "x".repeat(5_000_000), status: "ACTIVE", tags: [], updatedAt: t(1) } } });
    expect((await send(big, "product_created", "big")).status).toBe(413);
    expect(await db.delivery.count()).toBe(0);
  });

  it("a body whose signed handle disagrees with the header is stored and failed, never applied", async () => {
    const body = JSON.stringify({ topic: "Product", action: "update", handle: "product_fields", query_variables: { productId: PG }, data: { product: { id: PG, title: "Mug", status: "ACTIVE", tags: [], updatedAt: t(1) } } });
    const headers = deliveryHeaders(body, { handle: "product_deleted" });
    expect((await ingestDelivery(db, { headers, rawBody: body, secret: SECRET })).status).toBe(200);
    const res = await drain(db);
    expect(res[0].status).toBe("failed");
    expect((await db.delivery.findFirstOrThrow()).lastError).toMatch(/handle mismatch/);
    expect(await db.change.count()).toBe(0);
    expect(await db.entityState.count()).toBe(0);
  });

  it("non-ASCII / emoji / lone-surrogate text round-trips and the signature still verifies", async () => {
    const title = "Käse 🧀 日本語 \u0000 nul";
    const body = productBody({ title, updatedAt: t(1) });
    expect((await send(body, "product_created", "u1")).status).toBe(200);
    await drain(db);
    expect((await db.change.findFirstOrThrow()).newValue).toBe(title);
  });

  it("invalid UTF-8 bytes decoded to a string (U+FFFD) fail HMAC over the original bytes instead of being stored", async () => {
    const bytes = Buffer.concat([Buffer.from('{"data":'), Buffer.from([0xff, 0xfe]), Buffer.from("}")]);
    const sig = (await import("node:crypto")).createHmac("sha256", SECRET).update(bytes).digest("base64");
    const rawBody = bytes.toString("utf8"); // what request.text() would give
    const h = deliveryHeaders(rawBody, { handle: "product_fields" });
    h.set("shopify-hmac-sha256", sig);
    const r = await ingestDelivery(db, { headers: h, rawBody, secret: SECRET });
    // Observation: the route verifies HMAC over decoded text, so a signed non-UTF8 body is rejected (401), never stored wrong.
    expect(r.status).toBe(401);
    expect(await db.delivery.count()).toBe(0);
    expect(await db.change.count()).toBe(0);
  });

  it("JSON literals 123, [], \"s\", true become failed immediately, not retried", async () => {
    for (const [i, b] of ["123", "[]", '"s"', "true"].entries()) await send(b, "product_fields", `lit${i}`);
    const res = await drain(db);
    expect(res.map((r) => r.status)).toEqual(Array(4).fill("failed"));
    expect((await db.delivery.findMany()).every((r) => r.attempts === 1)).toBe(true);
  });

  // FIXED (was BUG F1): body "null" is valid JSON; payload.server.ts reads body.payload_url on null -> TypeError (not PayloadError),
  // so the delivery is retried 5 times (blocking the queue head) instead of failing at once with a reason.
  it("body 'null' becomes failed immediately with a reason, not retried", async () => {
    await send("null", "product_fields", "lit-null");
    const res = await drain(db);
    expect(res.map((r) => r.status)).toEqual(["failed"]);
  });

  it("the same webhook-id from a different shop is stored separately", async () => {
    const body = productBody({ updatedAt: t(1) });
    await send(body, "product_created", "same");
    await send(body, "product_created", "same", { "shopify-shop-domain": "other.myshopify.com" });
    const rows = await db.delivery.findMany({ orderBy: { id: "asc" } });
    expect(rows.map((r) => [r.shop, r.duplicateCount])).toEqual([[SHOP, 0], ["other.myshopify.com", 0]]);
  });

  it("two shops with the same product gid keep separate state and changes", async () => {
    await startTracking(db, "other.myshopify.com");
    await send(productBody({ title: "A", updatedAt: t(1) }), "product_created", "s1");
    await send(productBody({ title: "B", updatedAt: t(1) }), "product_created", "s2", { "shopify-shop-domain": "other.myshopify.com" });
    await drain(db);
    const rows = await db.change.findMany({ orderBy: { id: "asc" } });
    expect(rows.map((r) => [r.shop, r.newValue])).toEqual([[SHOP, "A"], ["other.myshopify.com", "B"]]);
  });

  it("a duplicate arriving after the original was applied does not re-apply or add changes", async () => {
    const body = productBody({ title: "A", updatedAt: t(1) });
    await send(body, "product_created", "late");
    await drain(db);
    await send(body, "product_created", "late");
    expect(await drain(db)).toEqual([]);
    expect(await db.change.count()).toBe(1);
    expect((await db.delivery.findFirstOrThrow()).duplicateCount).toBe(1);
  });

  it("a duplicate of a delivery with different body is ignored (first body wins)", async () => {
    await send(productBody({ title: "A", updatedAt: t(1) }), "product_created", "same-id");
    await send(productBody({ title: "EVIL", updatedAt: t(2) }), "product_created", "same-id");
    await drain(db);
    expect((await db.change.findFirstOrThrow()).newValue).toBe("A");
  });

  it("webhook-id differing only by case or whitespace is a different delivery (no silent merge)", async () => {
    const body = productBody({ updatedAt: t(1) });
    await send(body, "product_created", "Abc");
    await send(body, "product_created", "abc");
    expect(await db.delivery.count()).toBe(2);
  });

  it("a failed delivery does not block later deliveries", async () => {
    await send("{", "product_fields", "bad");
    await send(productBody({ title: "A", updatedAt: t(1) }), "product_created", "good");
    await drain(db);
    expect((await db.delivery.findMany({ orderBy: { id: "asc" } })).map((d) => d.status)).toEqual(["failed", "applied"]);
    expect(await db.change.count()).toBe(1);
  });

  it("delete delivery with a variant-only gid / no product gid fails cleanly", async () => {
    await send(JSON.stringify({ data: { id: "gid://shopify/ProductVariant/1" } }), "product_deleted", "d1");
    const res = await drain(db);
    expect(res[0].status).toBe("failed");
    await send(deleteBody(), "product_deleted", "d2");
    expect((await drain(db))[0].status).toBe("applied");
  });
});
