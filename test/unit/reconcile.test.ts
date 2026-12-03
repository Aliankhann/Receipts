import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type PrismaClient } from "@prisma/client";
import { lastCheckpoint, reconcile, type GraphQL } from "../helpers/app";
import { freshDb, resetDb } from "../helpers/db";
import { SHOP } from "../helpers/deliveries";

let db: PrismaClient;
let cleanup: () => Promise<void>;
beforeAll(async () => ({ db, cleanup } = await freshDb("reconcile")));
afterAll(() => cleanup());
beforeEach(() => resetDb(db));

const P = "gid://shopify/Product/1";
const V = "gid://shopify/ProductVariant/1";
const store = { title: "Mug", price: "10.00", updatedAt: "2026-11-28T12:00:00Z" };

/** A fake Admin API over `store`. Optionally split products into pages or fail a page. */
function fakeApi(opts: { failVariants?: boolean; throttleOnce?: boolean } = {}): GraphQL & { calls: number } {
  let throttled = false;
  const fn = (async (query: string) => {
    fn.calls++;
    if (opts.throttleOnce && !throttled) {
      throttled = true;
      return { errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }] };
    }
    if (query.includes("productVariants")) {
      if (opts.failVariants) throw new Error("network down");
      return { data: { productVariants: { nodes: [{ id: V, price: store.price, compareAtPrice: null, updatedAt: store.updatedAt, product: { id: P, title: store.title } }], pageInfo: { hasNextPage: false, endCursor: null } } } };
    }
    return { data: { products: { nodes: [{ id: P, title: store.title, status: "ACTIVE", tags: [], updatedAt: store.updatedAt }], pageInfo: { hasNextPage: false, endCursor: null } } } };
  }) as GraphQL & { calls: number };
  fn.calls = 0;
  return fn;
}
const noSleep = { sleep: async () => {} };

describe("reconcile", () => {
  it("first run is a baseline: state stored, no change rows, checkpoint set", async () => {
    const r = await reconcile(db, SHOP, fakeApi(), { ...noSleep, now: new Date("2026-11-28T13:00:00Z") });
    expect(r).toMatchObject({ baseline: true, status: "succeeded", checked: 2, recovered: 0 });
    expect(await db.change.count()).toBe(0);
    expect(await db.entityState.count()).toBe(2);
    expect((await lastCheckpoint(db, SHOP))?.toISOString()).toBe("2026-11-28T13:00:00.000Z");
  });

  it("missed delivery, reconciled twice → exactly one recovered change", async () => {
    await reconcile(db, SHOP, fakeApi(), noSleep);
    store.price = "12.00";
    store.updatedAt = "2026-11-28T12:30:00Z";
    const a = await reconcile(db, SHOP, fakeApi(), noSleep);
    const b = await reconcile(db, SHOP, fakeApi(), noSleep);
    expect([a.recovered, b.recovered]).toEqual([1, 0]);
    const rows = await db.change.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ field: "price", oldValue: "10.00", newValue: "12.00", source: "reconcile", reconcileRunId: a.runId });
    store.price = "10.00";
    store.updatedAt = "2026-11-28T12:00:00Z";
  });

  it("a manual --since run is saved as manual and the checkpoint stays where it was", async () => {
    await reconcile(db, SHOP, fakeApi(), { ...noSleep, now: new Date("2026-11-28T13:00:00Z") });
    const r = await reconcile(db, SHOP, fakeApi(), { ...noSleep, since: new Date("2026-11-28T20:00:00Z"), now: new Date("2026-11-28T21:00:00Z") });
    expect(r.status).toBe("succeeded");
    expect((await db.reconcileRun.findUniqueOrThrow({ where: { id: r.runId } })).manual).toBe(true);
    expect((await lastCheckpoint(db, SHOP))?.toISOString()).toBe("2026-11-28T13:00:00.000Z");
  });

  it("a failed page leaves the checkpoint alone", async () => {
    await reconcile(db, SHOP, fakeApi(), { ...noSleep, now: new Date("2026-11-28T13:00:00Z") });
    const r = await reconcile(db, SHOP, fakeApi({ failVariants: true }), { ...noSleep, now: new Date("2026-11-28T14:00:00Z") });
    expect(r.status).toBe("failed");
    expect((await lastCheckpoint(db, SHOP))?.toISOString()).toBe("2026-11-28T13:00:00.000Z");
  });

  it("window starts 5 minutes before the checkpoint", async () => {
    await reconcile(db, SHOP, fakeApi(), { ...noSleep, now: new Date("2026-11-28T13:00:00Z") });
    const r = await reconcile(db, SHOP, fakeApi(), noSleep);
    expect(r.windowFrom?.toISOString()).toBe("2026-11-28T12:55:00.000Z");
  });

  it("backs off and retries when throttled", async () => {
    const api = fakeApi({ throttleOnce: true });
    const r = await reconcile(db, SHOP, api, noSleep);
    expect(r.status).toBe("succeeded");
    expect(api.calls).toBe(3);
  });
});
