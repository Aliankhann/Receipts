import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { getEvidence, getHealth, listChanges } from "../../app/core/queries.server";
import { reconcile } from "../../app/core/reconcile.server";
import { drain } from "../../app/core/processor.server";
import { FIELD_FILTERS, SOURCE_FILTERS, formatValue } from "../../app/core/format";
import { freshDb, resetDb } from "../helpers/db";
import { SHOP, productBody, variantBody } from "../helpers/deliveries";
import { VG, PG, baseStore, fakeApi, noSleep, sender, t } from "./_util";

let db: PrismaClient;
let cleanup: () => Promise<void>;
beforeAll(async () => ({ db, cleanup } = await freshDb("acc-s8")));
afterAll(() => cleanup());
beforeEach(() => resetDb(db));
const send = (...a: Parameters<ReturnType<typeof sender>>) => sender(db)(...a);
const OTHER = "other.myshopify.com";
const indexSrc = () => readFileSync("app/routes/app._index.tsx", "utf8");
const evidenceSrc = () => readFileSync("app/routes/app.changes.$id.tsx", "utf8");

async function seedEvents() {
  await send(productBody({ title: "Mug", updatedAt: t(1) }), "product_created", "e-1");
  await send(productBody({ title: "Mug 2", updatedAt: t(10) }), "product_fields", "e-2");
  await send(productBody({ title: "Mug 2", updatedAt: t(10) }), "product_fields", "e-2"); // dup
  await drain(db);
}

describe("S8 acceptance", () => {
  it("AC-8.1 health on an empty DB is all zeros and Never; it counts deliveries, duplicates, stale, failed, recovered", async () => {
    expect(await getHealth(db, SHOP)).toEqual({ deliveries: 0, duplicatesDropped: 0, stale: 0, failed: 0, pending: 0, recovered: 0, lastReconcile: null });
    // UI wiring (route needs Shopify auth, so checked in source): all six tiles and the "Never" fallback.
    const src = indexSrc();
    for (const label of ["Deliveries", "Duplicates dropped", "Stale skipped", "Failed", "Recovered", "Last reconcile"]) expect(src).toContain(`"${label}"`);
    expect(src).toContain('"Never"');
    // populated
    await seedEvents();
    await send(productBody({ title: "Old", updatedAt: t(0) }), "product_fields", "e-3");
    await send("{", "product_fields", "e-4");
    await drain(db);
    const s = baseStore();
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: new Date("2026-11-28T13:00:00Z") });
    s.variants[0].price = "9.00";
    s.variants[0].updatedAt = t(900);
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: new Date("2026-11-28T14:00:00Z") });
    const h = await getHealth(db, SHOP);
    expect(h).toMatchObject({ deliveries: 4, duplicatesDropped: 1, stale: 1, failed: 1, pending: 0, recovered: 1 });
    expect(h.lastReconcile).toMatchObject({ status: "succeeded", baseline: false, recovered: 1 });
  });

  it("AC-8.2 the table lists product, field, before, after, observed time and source, newest first", async () => {
    await seedEvents();
    const s = baseStore();
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: new Date("2026-11-28T13:00:00Z") });
    await db.change.create({ data: { shop: SHOP, gid: VG, productGid: PG, productTitle: "Mug 2", field: "price", oldValue: "1.00", newValue: "2.00", source: "reconcile" } });
    const rows = await listChanges(db, SHOP, {});
    expect(rows.map((r) => r.id)).toEqual([...rows.map((r) => r.id)].sort((a, b) => b - a));
    expect(rows[0]).toMatchObject({ field: "price", source: "reconcile", productTitle: "Mug 2", oldValue: "1.00", newValue: "2.00" });
    expect(rows[0].observedAt).toBeInstanceOf(Date);
    expect(rows.map((r) => r.field)).toEqual(["price", "title", "created"]);
    const src = indexSrc();
    for (const col of ["Product", "Field", "Before", "After", "Observed", "Source"]) expect(src).toContain(`>${col}<`);
    expect(formatValue("price", "1.00")).toBe("$1.00");
  });

  it("AC-8.3 field and source filters narrow the table; unknown values are ignored", async () => {
    await seedEvents();
    await reconcile(db, SHOP, fakeApi(baseStore()), { ...noSleep, now: new Date("2026-11-28T13:00:00Z") });
    await db.change.create({ data: { shop: SHOP, gid: VG, productGid: PG, field: "price", oldValue: "1.00", newValue: "2.00", source: "reconcile" } });
    expect((await listChanges(db, SHOP, { field: "title" })).map((c) => c.field)).toEqual(["title"]);
    expect((await listChanges(db, SHOP, { source: "reconcile" })).map((c) => c.field)).toEqual(["price"]);
    expect((await listChanges(db, SHOP, { source: "events" })).length).toBe(2);
    expect(await listChanges(db, SHOP, { field: "title", source: "reconcile" })).toEqual([]);
    expect(await listChanges(db, SHOP, { field: "bogus" })).toHaveLength(3);
    expect(await listChanges(db, SHOP, { source: "bogus", field: null })).toHaveLength(3);
    expect(await listChanges(db, SHOP, { field: "' OR 1=1 --" })).toHaveLength(3);
    expect(FIELD_FILTERS).toContain("compareAtPrice");
    expect(SOURCE_FILTERS).toEqual(["events", "reconcile"]);
  });

  it("AC-8.4 empty states: 'No changes yet' with guidance, and 'No changes match these filters'", async () => {
    expect(await listChanges(db, SHOP, {})).toEqual([]);
    await seedEvents();
    expect(await listChanges(db, SHOP, { source: "reconcile" })).toEqual([]);
    const src = indexSrc();
    expect(src).toContain("No changes yet");
    expect(src).toContain("No changes match these filters");
    expect(src).toMatch(/Edit a product's title/);
    expect(src).toMatch(/Try another filter, or clear them/);
  });

  it("AC-8.5 evidence shows delivery id, subscription, received/applied times, attempts, duplicates and payload; reconcile shows run, window and counts", async () => {
    const body = productBody({ title: "Mug", updatedAt: t(1) });
    await send(body, "product_created", "ev-1");
    await send(body, "product_created", "ev-1");
    await drain(db);
    const ch = (await listChanges(db, SHOP, {}))[0];
    const ev = await getEvidence(db, SHOP, ch.id);
    const d = ev!.change.delivery!;
    expect(d).toMatchObject({ webhookId: "ev-1", handle: "product_created", attempts: 1, duplicateCount: 1, status: "applied", rawBody: body });
    expect(d.receivedAt).toBeInstanceOf(Date);
    expect(d.processedAt).toBeInstanceOf(Date);
    expect(ev!.change.reconcileRun).toBeNull();

    const s = baseStore();
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: new Date("2026-11-28T13:00:00Z") });
    s.variants[0].price = "9.00";
    s.variants[0].updatedAt = t(900);
    const run = await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: new Date("2026-11-28T14:00:00Z") });
    const rc = (await listChanges(db, SHOP, { source: "reconcile" }))[0];
    const rev = await getEvidence(db, SHOP, rc.id);
    expect(rev!.change.delivery).toBeNull();
    expect(rev!.change.reconcileRun).toMatchObject({ id: run.runId, checked: 2, recovered: 1, status: "succeeded" });
    expect(rev!.change.reconcileRun!.windowFrom?.toISOString()).toBe("2026-11-28T12:55:00.000Z");
    expect(rev!.change.reconcileRun!.windowTo.toISOString()).toBe("2026-11-28T14:00:00.000Z");
    const src = evidenceSrc();
    for (const label of ["Delivery ID", "Subscription", "Received at", "Applied at", "Attempts", "Duplicates dropped", "Window", "Items checked", "Changes recovered"]) expect(src).toContain(`"${label}"`);
  });

  it("AC-8.6 a change from another shop is not returned (route turns null into 404)", async () => {
    await seedEvents();
    const ch = (await listChanges(db, SHOP, {}))[0];
    expect(await getEvidence(db, OTHER, ch.id)).toBeNull();
    expect(await listChanges(db, OTHER, {})).toEqual([]);
    expect(await getEvidence(db, SHOP, 999999)).toBeNull();
    expect(evidenceSrc()).toMatch(/if \(!evidence\) throw new Response\("Change not found", \{ status: 404 \}\)/);
  });
});

describe("S8 break", () => {
  it("shop isolation: health, list and evidence history never leak another shop's rows", async () => {
    await seedEvents();
    await send(productBody({ title: "Theirs", updatedAt: t(1) }), "product_created", "o-1", { "shopify-shop-domain": OTHER });
    await drain(db);
    expect((await getHealth(db, OTHER)).deliveries).toBe(1);
    expect((await getHealth(db, SHOP)).deliveries).toBe(2);
    expect((await listChanges(db, OTHER, {})).map((c) => c.newValue)).toEqual(["Theirs"]);
    const mine = (await listChanges(db, SHOP, { field: "title" }))[0];
    const ev = await getEvidence(db, SHOP, mine.id);
    expect(ev!.history.every((h) => h.shop === SHOP)).toBe(true);
  });

  it("evidence history for a variant never includes another entity's changes", async () => {
    await seedEvents();
    await db.entityState.create({ data: { shop: SHOP, gid: VG, kind: "variant", productGid: PG, data: JSON.stringify({ price: "10.00", compareAtPrice: null }), sourceUpdatedAt: new Date(t(0)) } });
    await send(variantBody({ price: "11.00", updatedAt: t(20) }), "variant_prices", "v-1");
    await drain(db);
    const price = (await listChanges(db, SHOP, { field: "price" }))[0];
    const ev = await getEvidence(db, SHOP, price.id);
    expect(ev!.history).toEqual([]);
  });

  it("negative, zero and out-of-range evidence ids give null (404), not an error", async () => {
    for (const id of [-1, 0, 2 ** 31, Number.MAX_SAFE_INTEGER]) expect(await getEvidence(db, SHOP, id)).toBeNull();
  });

  // FIXED (was BUG F2): /app/changes/abc -> Number("abc") = NaN -> Prisma validation error (HTTP 500) instead of 404.
  it("a non-numeric evidence id (NaN from Number('abc')) gives null (404), not a thrown error", async () => {
    expect(await getEvidence(db, SHOP, Number("abc"))).toBeNull();
  });

  it("list is capped (take) and stays newest first with more than 100 rows", async () => {
    await db.change.createMany({ data: Array.from({ length: 130 }, (_, i) => ({ shop: SHOP, gid: PG, productGid: PG, field: "title", oldValue: `${i}`, newValue: `${i + 1}`, source: "events" })) });
    const rows = await listChanges(db, SHOP, {});
    expect(rows).toHaveLength(100);
    expect(rows[0].newValue).toBe("130");
  });

  it("a payload with script tags is stored verbatim as data and exposed only as text (no raw HTML rendering in the route)", async () => {
    await send(productBody({ title: "<script>alert(1)</script>", updatedAt: t(1) }), "product_created", "xss");
    await drain(db);
    expect((await listChanges(db, SHOP, {}))[0].newValue).toBe("<script>alert(1)</script>");
    expect(indexSrc() + evidenceSrc()).not.toMatch(/dangerouslySetInnerHTML/);
  });

  it("health stale/failed counts are not inflated by duplicates of a failed delivery", async () => {
    await send("{", "product_fields", "bad");
    await send("{", "product_fields", "bad");
    await drain(db);
    expect(await getHealth(db, SHOP)).toMatchObject({ deliveries: 1, failed: 1, duplicatesDropped: 1 });
  });

  it("health shows pending deliveries before the worker runs", async () => {
    await send(productBody({ updatedAt: t(1) }), "product_created", "p1");
    expect((await getHealth(db, SHOP)).pending).toBe(1);
  });
});
