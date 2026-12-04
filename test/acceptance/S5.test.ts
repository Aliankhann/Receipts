import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type PrismaClient } from "@prisma/client";
import { applyState } from "../../app/domain/apply-state";
import { normaliseTags, snapshotsFromDelivery } from "../../app/domain/payload";
import { applySnapshot, drain } from "../helpers/app";
import { type Snapshot, type StoredState } from "../../app/domain/types";
import { freshDb, resetDb, startTracking } from "../helpers/db";
import { SHOP, deleteBody, productBody, variantBody } from "../helpers/deliveries";
import { PG, VG, sender, t } from "./_util";

let db: PrismaClient;
let cleanup: () => Promise<void>;
beforeAll(async () => ({ db, cleanup } = await freshDb("acc-s5")));
afterAll(() => cleanup());
beforeEach(async () => {
  await resetDb(db);
  await startTracking(db, SHOP);
});
const send = (...a: Parameters<ReturnType<typeof sender>>) => sender(db)(...a);

const prod = (fields: Snapshot["fields"], updatedAt: string | null = t(10)): Snapshot => ({ kind: "product", gid: PG, productGid: PG, updatedAt, fields });
const stored = (fields: StoredState["fields"], at: string | null = t(10), deletedAt: Date | null = null): StoredState => ({
  fields, sourceUpdatedAt: at ? new Date(at) : null, deletedAt,
});
const apply = (snap: Snapshot, opts: { baseline?: boolean } = {}) => db.$transaction((tx) => applySnapshot(tx, SHOP, snap, { source: "events", ...opts }));
const state = async (gid = PG) => db.entityState.findUniqueOrThrow({ where: { shop_gid: { shop: SHOP, gid } } });

describe("S5 acceptance", () => {
  it("AC-5.1 first sighting outside a baseline gives exactly one created change", async () => {
    const r = applyState(null, prod({ title: "Mug", status: "ACTIVE", tags: "a" }));
    expect(r.outcome).toBe("created");
    expect(r.changes).toEqual([{ field: "created", oldValue: null, newValue: "Mug" }]);
    await apply(prod({ title: "Mug", status: "ACTIVE", tags: "a" }));
    expect(await db.change.count()).toBe(1);
  });

  it("AC-5.2 first sighting during a baseline stores state and gives no change rows", async () => {
    const r = applyState(null, prod({ title: "Mug" }), { baseline: true });
    expect(r.changes).toEqual([]);
    expect(r.next?.fields.title).toBe("Mug");
    await apply(prod({ title: "Mug" }), { baseline: true });
    expect(await db.change.count()).toBe(0);
    expect((await state()).data).toContain("Mug");
  });

  it("AC-5.3 a changed field gives one change with correct old/new; unchanged fields none", () => {
    const r = applyState(stored({ title: "A", status: "ACTIVE", tags: "x" }), prod({ title: "B", status: "ACTIVE", tags: "x" }, t(20)));
    expect(r.changes).toEqual([{ field: "title", oldValue: "A", newValue: "B" }]);
    const none = applyState(stored({ title: "A" }), prod({ title: "A" }, t(20)));
    expect(none.changes).toEqual([]);
    const two = applyState(stored({ title: "A", status: "ACTIVE" }), prod({ title: "B", status: "DRAFT" }, t(20)));
    expect(two.changes.map((c) => c.field).sort()).toEqual(["status", "title"]);
  });

  it("AC-5.4 older updatedAt is stale and stored state is untouched", async () => {
    await apply(prod({ title: "New" }, t(20)));
    const before = await state();
    const r = await apply(prod({ title: "Old" }, t(10)));
    expect(r.outcome).toBe("stale");
    expect(r.next).toBeNull();
    const after = await state();
    expect(after.data).toBe(before.data);
    expect(after.sourceUpdatedAt).toEqual(before.sourceUpdatedAt);
    expect(await db.change.count()).toBe(1); // only the created row
  });

  it("AC-5.5 tied updatedAt: same values unchanged, different values applied", () => {
    expect(applyState(stored({ title: "A" }, t(10)), prod({ title: "A" }, t(10))).outcome).toBe("unchanged");
    const r = applyState(stored({ title: "A" }, t(10)), prod({ title: "B" }, t(10)));
    expect(r.outcome).toBe("changed");
    expect(r.changes).toEqual([{ field: "title", oldValue: "A", newValue: "B" }]);
  });

  it("AC-5.6 delete gives one deleted change; second delete and later updates give nothing", async () => {
    await apply(prod({ title: "Mug" }, t(5)));
    const d1 = await apply({ kind: "product", gid: PG, productGid: PG, updatedAt: null, deleted: true, fields: {} });
    expect(d1.outcome).toBe("deleted");
    const d2 = await apply({ kind: "product", gid: PG, productGid: PG, updatedAt: null, deleted: true, fields: {} });
    expect(d2.changes).toEqual([]);
    const older = await apply(prod({ title: "Older" }, t(1)));
    const newer = await apply(prod({ title: "Newer" }, t(500)));
    expect(older.changes).toEqual([]);
    expect(newer.changes).toEqual([]);
    expect((await state()).deletedAt).not.toBeNull();
    const rows = await db.change.findMany({ orderBy: { id: "asc" } });
    expect(rows.map((c) => c.field)).toEqual(["created", "deleted"]);
  });

  it("AC-5.7 a variant snapshot never touches product fields", async () => {
    await apply(prod({ title: "Mug", status: "ACTIVE", tags: "a" }, t(5)));
    const snaps = snapshotsFromDelivery("variant_prices", variantBody({ price: "11.00", updatedAt: t(10) }));
    expect(snaps).toHaveLength(1);
    expect(Object.keys(snaps[0].fields).sort()).toEqual(["compareAtPrice", "price"]);
    for (const s of snaps) await apply(s);
    expect(JSON.parse((await state()).data)).toEqual({ title: "Mug", status: "ACTIVE", tags: "a" });
    expect((await state(VG)).kind).toBe("variant");
  });

  it("AC-5.8 tags compare as a set and prices compare numerically", () => {
    expect(normaliseTags(["b", " a "])).toBe(normaliseTags(["a", "b"]));
    expect(normaliseTags("b, a")).toBe(normaliseTags(["a", "b"]));
    const tagsA = snapshotsFromDelivery("product_fields", productBody({ tags: ["b", " a"], updatedAt: t(20) }))[0];
    const r = applyState(stored({ title: "Alpine Mug", status: "ACTIVE", tags: normaliseTags(["a", "b"]) }), tagsA);
    expect(r.changes).toEqual([]);
    const p10 = snapshotsFromDelivery("variant_prices", variantBody({ price: "10", updatedAt: t(20) }))[0];
    const p1000 = snapshotsFromDelivery("variant_prices", variantBody({ price: "10.00", updatedAt: t(20) }))[0];
    expect(p10.fields.price).toBe(p1000.fields.price);
    expect(applyState(stored({ price: "10.00", compareAtPrice: null }), p10).changes).toEqual([]);
  });

  it("AC-5.9 applying the same snapshot twice gives changes only the first time", async () => {
    const s = prod({ title: "Mug", status: "ACTIVE", tags: "a" }, t(10));
    await apply(s);
    const n1 = await db.change.count();
    await apply(s);
    expect(n1).toBe(1);
    expect(await db.change.count()).toBe(1);
    const edit = prod({ title: "Mug2", status: "ACTIVE", tags: "a" }, t(20));
    await apply(edit);
    await apply(edit);
    expect(await db.change.count()).toBe(2);
  });
});

describe("S5 break", () => {
  it("a variant payload whose JSON also carries product title/status does not change product fields", async () => {
    await apply(prod({ title: "Mug", status: "ACTIVE", tags: "a" }, t(5)));
    const body = JSON.stringify({
      data: {
        productVariant: { id: VG, price: "12.00", compareAtPrice: null, updatedAt: t(10), title: "HACK", status: "ARCHIVED", tags: ["z"] },
        product: { id: PG, title: "HACK2", status: "ARCHIVED", tags: ["z"], updatedAt: t(999) },
      },
    });
    for (const s of snapshotsFromDelivery("variant_prices", body)) await apply(s);
    expect(JSON.parse((await state()).data)).toEqual({ title: "Mug", status: "ACTIVE", tags: "a" });
    expect((await state()).sourceUpdatedAt?.toISOString()).toBe(t(5));
    expect((await db.change.findMany()).filter((c) => ["title", "status", "tags"].includes(c.field))).toEqual([]);
  });

  it("a product payload missing title does not blank the stored title", async () => {
    await apply(prod({ title: "Mug", status: "ACTIVE", tags: "a" }, t(5)));
    const body = JSON.stringify({ data: { product: { id: PG, status: "DRAFT", updatedAt: t(10) } } });
    for (const s of snapshotsFromDelivery("product_fields", body)) await apply(s);
    expect(JSON.parse((await state()).data).title).toBe("Mug");
    const rows = await db.change.findMany({ where: { field: { not: "created" } } });
    expect(rows.map((r) => r.field)).toEqual(["status"]);
  });

  it("tags with different order, whitespace and duplicate spaces produce no change; empty tags variants agree", () => {
    const a = snapshotsFromDelivery("product_fields", productBody({ tags: ["x", "y", "z"], updatedAt: t(1) }))[0];
    const b = snapshotsFromDelivery("product_fields", productBody({ tags: ["  z", "x ", " y "], updatedAt: t(2) }))[0];
    expect(a.fields.tags).toBe(b.fields.tags);
    const e1 = snapshotsFromDelivery("product_fields", productBody({ tags: [], updatedAt: t(1) }))[0];
    const e2 = snapshotsFromDelivery("product_fields", JSON.stringify({ data: { product: { id: PG, title: "Alpine Mug", status: "ACTIVE", tags: "", updatedAt: t(1) } } }))[0];
    expect(e1.fields.tags).toBe(e2.fields.tags);
  });

  it("price '10' vs '10.00' vs '10.0' via the DB gives no change row", async () => {
    await apply(snapshotsFromDelivery("variant_prices", variantBody({ price: "10.00", updatedAt: t(1) }))[0]);
    for (const [i, p] of ["10", "10.0", "10.000"].entries()) {
      await apply(snapshotsFromDelivery("variant_prices", variantBody({ price: p, updatedAt: t(10 + i) }))[0]);
    }
    expect(await db.change.count()).toBe(1); // only the first sighting
  });

  it("compareAtPrice null vs empty string vs '0' are handled without a spurious change for null/empty", () => {
    const nul = snapshotsFromDelivery("variant_prices", variantBody({ price: "1", compareAtPrice: null, updatedAt: t(1) }))[0];
    const empty = snapshotsFromDelivery("variant_prices", variantBody({ price: "1", compareAtPrice: "", updatedAt: t(1) }))[0];
    expect(nul.fields.compareAtPrice).toBe(empty.fields.compareAtPrice);
  });

  it("a delete delivery arriving before the create leaves the product deleted and the create stale", async () => {
    await send(deleteBody(), "product_deleted");
    await send(productBody({ title: "Mug", updatedAt: t(10) }), "product_created");
    const res = await drain(db);
    expect(res.map((r) => r.status)).toEqual(["applied", "stale"]);
    const rows = await db.change.findMany({ orderBy: { id: "asc" } });
    expect(rows.map((r) => r.field)).toEqual(["deleted"]);
    expect((await state()).deletedAt).not.toBeNull();
  });

  it("two different deliveries for one entity with identical updatedAt and identical values give one change", async () => {
    await send(productBody({ title: "Mug", updatedAt: t(1) }), "product_created");
    await send(productBody({ title: "Mug v2", updatedAt: t(10) }), "product_fields");
    await send(productBody({ title: "Mug v2", updatedAt: t(10) }), "product_fields");
    await drain(db);
    const rows = await db.change.findMany({ where: { field: "title" } });
    expect(rows).toHaveLength(1);
  });

  it("identical updatedAt with different values: both orders converge on the later-processed value, one change per real difference", async () => {
    await send(productBody({ title: "Mug", updatedAt: t(1) }), "product_created");
    await send(productBody({ title: "B", updatedAt: t(10) }), "product_fields");
    await send(productBody({ title: "C", updatedAt: t(10) }), "product_fields");
    await drain(db);
    const rows = await db.change.findMany({ where: { field: "title" }, orderBy: { id: "asc" } });
    expect(rows.map((r) => [r.oldValue, r.newValue])).toEqual([["Mug", "B"], ["B", "C"]]);
  });

  it("an update with no updatedAt never moves the version guard backwards", async () => {
    await apply(prod({ title: "A" }, t(50)));
    await apply(prod({ title: "B" }, null));
    expect((await state()).sourceUpdatedAt?.toISOString()).toBe(t(50));
    const stale = await apply(prod({ title: "Z" }, t(20)));
    expect(stale.outcome).toBe("stale");
  });

  it("a delete of a never-seen product is recorded once and later create is stale", async () => {
    const d = await apply({ kind: "product", gid: PG, productGid: PG, updatedAt: null, deleted: true, fields: {} });
    expect(d.changes).toHaveLength(1);
    const c = await apply(prod({ title: "Mug" }, t(10)));
    expect(c.outcome).toBe("stale");
    expect(await db.change.count()).toBe(1);
  });
});
