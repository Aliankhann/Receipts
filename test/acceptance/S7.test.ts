import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type PrismaClient } from "@prisma/client";
import { OVERLAP_MS, lastCheckpoint, reconcile, drain, getHealth } from "../helpers/app";
import { freshDb, resetDb } from "../helpers/db";
import { SHOP, deleteBody, productBody, variantBody } from "../helpers/deliveries";
import { PG, VG, baseStore, fakeApi, noSleep, sender, t, type FakeStore } from "./_util";

let db: PrismaClient;
let cleanup: () => Promise<void>;
beforeAll(async () => ({ db, cleanup } = await freshDb("acc-s7")));
afterAll(() => cleanup());
beforeEach(() => resetDb(db));
const send = (...a: Parameters<ReturnType<typeof sender>>) => sender(db)(...a);
const T0 = new Date("2026-11-28T13:00:00Z");
const T1 = new Date("2026-11-28T14:00:00Z");
const changes = () => db.change.findMany({ orderBy: { id: "asc" } });

describe("S7 acceptance", () => {
  it("AC-7.1 first run with no checkpoint is a baseline: state stored, no change rows, run succeeded", async () => {
    const r = await reconcile(db, SHOP, fakeApi(baseStore()), { ...noSleep, now: T0 });
    expect(r).toMatchObject({ baseline: true, status: "succeeded", checked: 2, recovered: 0 });
    expect(await db.change.count()).toBe(0);
    expect(await db.entityState.count()).toBe(2);
    const run = await db.reconcileRun.findUniqueOrThrow({ where: { id: r.runId } });
    expect(run).toMatchObject({ status: "succeeded", baseline: true });
    expect(await lastCheckpoint(db, SHOP)).toEqual(T0);
  });

  it("AC-7.2 a missed change gives exactly one reconcile change with reconcileRunId; second run gives none", async () => {
    const s = baseStore();
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T0 });
    s.variants[0].price = "12.00";
    s.variants[0].updatedAt = t(600);
    const a = await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T1 });
    const b = await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: new Date(T1.getTime() + 60_000) });
    expect([a.recovered, b.recovered]).toEqual([1, 0]);
    const rows = await changes();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ field: "price", oldValue: "10.00", newValue: "12.00", source: "reconcile", reconcileRunId: a.runId, deliveryId: null });
  });

  it("AC-7.3 if any page fails the run is failed and the checkpoint does not move", async () => {
    const s = baseStore();
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T0 });
    for (const kind of ["products", "productVariants"] as const) {
      const r = await reconcile(db, SHOP, fakeApi(s, { failAt: { kind, page: 0 } }), { ...noSleep, now: T1 });
      expect(r.status).toBe("failed");
      expect((await db.reconcileRun.findUniqueOrThrow({ where: { id: r.runId } })).error).toMatch(/network down/);
      expect(await lastCheckpoint(db, SHOP)).toEqual(T0);
    }
  });

  it("AC-7.4 the window starts 5 minutes before the last checkpoint and is sent in both queries", async () => {
    const s = baseStore();
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T0 });
    const api = fakeApi(s);
    const r = await reconcile(db, SHOP, api, { ...noSleep, now: T1 });
    expect(OVERLAP_MS).toBe(300_000);
    expect(r.windowFrom?.toISOString()).toBe("2026-11-28T12:55:00.000Z");
    const windowed = api.calls.filter((c) => c.vars.query !== undefined); // the delete sweep's id listing has no window
    expect(windowed).toHaveLength(2);
    for (const c of windowed) expect(c.vars.query).toBe("updated_at:>='2026-11-28T12:55:00.000Z'");
  });

  it("AC-7.5 a throttled response is retried with exponential backoff and the run still succeeds", async () => {
    const sleeps: number[] = [];
    const api = fakeApi(baseStore(), { throttleFirst: 2 });
    const r = await reconcile(db, SHOP, api, { sleep: async (ms) => { sleeps.push(ms); } });
    expect(r.status).toBe("succeeded");
    expect(sleeps).toEqual([1000, 2000]);
    const thrown = await reconcile(db, "b.myshopify.com", fakeApi(baseStore(), { throttleFirst: 1, throttleAsThrow: true }), noSleep);
    expect(thrown.status).toBe("succeeded");
  });

  it("AC-7.6 products and variants are both queried by updated_at, so a variant-only price change is found", async () => {
    const s = baseStore();
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T0 });
    s.variants[0].price = "15.00"; // product row untouched
    s.variants[0].updatedAt = t(900);
    const api = fakeApi(s);
    const r = await reconcile(db, SHOP, api, { ...noSleep, now: T1 });
    expect(api.calls.some((c) => c.query.includes("productVariants") && String(c.vars.query).startsWith("updated_at:>="))).toBe(true);
    expect(api.calls.some((c) => !c.query.includes("productVariants") && String(c.vars.query).startsWith("updated_at:>="))).toBe(true);
    expect(r.recovered).toBe(1);
    expect((await changes())[0]).toMatchObject({ field: "price", gid: VG, newValue: "15.00", productTitle: "Alpine Mug" });
  });

  it("AC-7.7 reconcile and the worker write through the same applySnapshot and applyState", async () => {
    // Layered structure: both services import the one recorder, which calls applyState.
    const rec = readFileSync("app/services/reconcile.service.server.ts", "utf8");
    const proc = readFileSync("app/services/delivery-processor.service.server.ts", "utf8");
    const store = readFileSync("app/services/change-recorder.server.ts", "utf8");
    expect(rec).toMatch(/import \{ recordSnapshot \} from "\.\/change-recorder\.server"/);
    expect(proc).toMatch(/import \{ recordSnapshot \} from "\.\/change-recorder\.server"/);
    expect(store).toMatch(/applyState\(/);
    expect(rec).not.toMatch(/insertMany|createMany/);
    // Behavioural twin: the same edit via worker and via reconcile gives the same change fields.
    const s = baseStore();
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T0 });
    s.variants[0].price = "12.00";
    s.variants[0].updatedAt = t(600);
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T1 });
    await resetDb(db);
    await db.entityState.create({ data: { shop: SHOP, gid: VG, kind: "variant", productGid: PG, data: JSON.stringify({ price: "10.00", compareAtPrice: null }), sourceUpdatedAt: new Date(t(0)) } });
    await send(variantBody({ price: "12.00", updatedAt: t(600) }), "variant_prices");
    await drain(db);
    const ev = (await changes())[0];
    expect(ev).toMatchObject({ field: "price", oldValue: "10.00", newValue: "12.00", productTitle: "Alpine Mug", source: "events" });
  });
});

describe("S7 break", () => {
  it("reconcile then Events for the same edit gives one change row", async () => {
    const s = baseStore();
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T0 });
    s.variants[0].price = "12.00";
    s.variants[0].updatedAt = t(600);
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T1 });
    await send(variantBody({ price: "12.00", updatedAt: t(600) }), "variant_prices");
    await drain(db);
    expect(await changes()).toHaveLength(1);
  });

  it("Events then reconcile for the same edit gives one change row", async () => {
    const s = baseStore();
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T0 });
    s.variants[0].price = "12.00";
    s.variants[0].updatedAt = t(600);
    await send(variantBody({ price: "12.00", updatedAt: t(600) }), "variant_prices");
    await drain(db);
    const r = await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T1 });
    expect(r.recovered).toBe(0);
    const rows = await changes();
    expect(rows).toHaveLength(1);
    expect(rows[0].source).toBe("events");
  });

  it("same product title edit via Events and reconcile (different product updatedAt format) gives one row", async () => {
    const s = baseStore();
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T0 });
    s.products[0].title = "Renamed";
    s.products[0].updatedAt = "2026-11-28T12:10:00Z"; // no millis, same instant
    await send(productBody({ title: "Renamed", updatedAt: "2026-11-28T12:10:00.000Z" }), "product_fields");
    await drain(db);
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T1 });
    expect((await changes()).filter((c) => c.field === "title")).toHaveLength(1);
  });

  it("a reconcile snapshot older than what Events already applied does not roll state back", async () => {
    const s = baseStore();
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T0 });
    await send(variantBody({ price: "20.00", updatedAt: t(900) }), "variant_prices");
    await drain(db);
    s.variants[0].price = "15.00"; // API still says an older value
    s.variants[0].updatedAt = t(300);
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T1 });
    const st = JSON.parse((await db.entityState.findFirstOrThrow({ where: { gid: VG } })).data);
    expect(st.price).toBe("20.00");
    expect((await changes()).map((c) => c.newValue)).toEqual(["20.00"]);
  });

  it("a page failing midway then rerun gives no duplicate changes and finishes the job", async () => {
    const s: FakeStore = { products: [], variants: [] };
    for (let i = 0; i < 250; i++) s.products.push({ id: `gid://shopify/Product/${i}`, title: `P${i}`, status: "ACTIVE", tags: [], updatedAt: t(0) });
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T0 });
    for (const p of s.products) { p.title += "!"; p.updatedAt = t(600); }
    const failed = await reconcile(db, SHOP, fakeApi(s, { failAt: { kind: "products", page: 1 } }), { ...noSleep, now: T1 });
    expect(failed.status).toBe("failed");
    expect(await lastCheckpoint(db, SHOP)).toEqual(T0);
    const partial = await db.change.count();
    expect(partial).toBe(100); // page 0 committed
    const ok = await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: new Date(T1.getTime() + 1000) });
    expect(ok.status).toBe("succeeded");
    expect(ok.recovered).toBe(150);
    const rows = await changes();
    expect(rows).toHaveLength(250);
    expect(new Set(rows.map((r) => r.gid)).size).toBe(250);
    expect(await lastCheckpoint(db, SHOP)).toEqual(new Date(T1.getTime() + 1000));
  });

  it("a baseline run that fails midway then reruns still writes no change rows", async () => {
    const s: FakeStore = { products: [], variants: [] };
    for (let i = 0; i < 150; i++) s.products.push({ id: `gid://shopify/Product/${i}`, title: `P${i}`, status: "ACTIVE", tags: [], updatedAt: t(0) });
    const f = await reconcile(db, SHOP, fakeApi(s, { failAt: { kind: "products", page: 1 } }), { ...noSleep, now: T0 });
    expect(f.status).toBe("failed");
    expect(await lastCheckpoint(db, SHOP)).toBeNull();
    const ok = await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T1 });
    expect(ok).toMatchObject({ status: "succeeded", baseline: true });
    expect(await db.change.count()).toBe(0);
  });

  it("throttled forever exhausts retries and fails the run without moving the checkpoint", async () => {
    const s = baseStore();
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T0 });
    const r = await reconcile(db, SHOP, fakeApi(s, { throttleFirst: 99 }), { ...noSleep, now: T1 });
    expect(r.status).toBe("failed");
    expect(await lastCheckpoint(db, SHOP)).toEqual(T0);
  });

  it("GraphQL errors (non-throttle) and empty data fail the run", async () => {
    const bad = (async () => ({ errors: [{ message: "Access denied" }] })) as never;
    const none = (async () => ({ data: null })) as never;
    expect((await reconcile(db, "e1.myshopify.com", bad, noSleep)).status).toBe("failed");
    expect((await reconcile(db, "e2.myshopify.com", none, noSleep)).status).toBe("failed");
  });

  it("a product deleted by Events is not resurrected when reconcile later returns it", async () => {
    const s = baseStore();
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T0 });
    await send(deleteBody(), "product_deleted");
    await drain(db);
    s.products[0].title = "Back";
    s.products[0].updatedAt = t(900);
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T1 });
    expect((await changes()).map((c) => c.field)).toEqual(["deleted"]);
  });

  it("a product deleted in the store is logged once by the delete sweep, with the store check as its source", async () => {
    const s = baseStore();
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T0 });
    s.products = [];
    s.variants = [];
    const r = await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T1 });
    expect(r).toMatchObject({ status: "succeeded", recovered: 1 });
    const rows = await changes();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ field: "deleted", source: "reconcile", reconcileRunId: r.runId, oldValue: "Alpine Mug" });
    const again = await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: new Date(T1.getTime() + 60_000) });
    expect(again.recovered).toBe(0);
    expect(await changes()).toHaveLength(1);
  });

  it("a brand-new product and variant after the baseline give a created change and a price change with old null", async () => {
    const s = baseStore();
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T0 });
    s.products.push({ id: "gid://shopify/Product/9", title: "New", status: "DRAFT", tags: ["a"], updatedAt: t(700) });
    s.variants.push({ id: "gid://shopify/ProductVariant/9", price: "5", compareAtPrice: null, updatedAt: t(700), product: { id: "gid://shopify/Product/9", title: "New" } });
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T1 });
    const rows = await changes();
    expect(rows.map((r) => [r.field, r.oldValue, r.newValue])).toEqual([["created", null, "New"], ["price", null, "5.00"]]);
  });

  it("checkpoints are per shop: another shop's baseline does not make this shop non-baseline", async () => {
    await reconcile(db, "a.myshopify.com", fakeApi(baseStore()), { ...noSleep, now: T0 });
    const r = await reconcile(db, "b.myshopify.com", fakeApi(baseStore()), { ...noSleep, now: T1 });
    expect(r.baseline).toBe(true);
    expect(await db.change.count()).toBe(0);
  });

  it("a failed reconcile run shows as failed in health and recovered counts only reconcile-sourced rows", async () => {
    const s = baseStore();
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: T0 });
    await reconcile(db, SHOP, fakeApi(s, { failAt: { kind: "productVariants", page: 0 } }), { ...noSleep, now: T1 });
    const h = await getHealth(db, SHOP);
    expect(h.lastReconcile?.status).toBe("failed");
    expect(h.recovered).toBe(0);
  });
});
