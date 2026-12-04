import { describe, expect, it } from "vitest";
import { applyState } from "../../app/domain/apply-state";
import { type Snapshot, type StoredState } from "../../app/domain/types";

const P = "gid://shopify/Product/1";
const V = "gid://shopify/ProductVariant/1";
const t = (s: number) => new Date(Date.UTC(2026, 10, 28, 12, 0, s)).toISOString();

const product = (fields: Snapshot["fields"], updatedAt: string | null = t(10)): Snapshot => ({
  kind: "product", gid: P, productGid: P, updatedAt, fields,
});
const variant = (fields: Snapshot["fields"], updatedAt: string | null = t(10)): Snapshot => ({
  kind: "variant", gid: V, productGid: P, updatedAt, fields,
});
const stored = (fields: StoredState["fields"], at: string | null = t(10), deletedAt: Date | null = null): StoredState => ({
  fields, sourceUpdatedAt: at ? new Date(at) : null, deletedAt,
});

describe("applyState", () => {
  it("new product outside baseline → one 'created' change", () => {
    const r = applyState(null, product({ title: "Mug", status: "ACTIVE", tags: "a" }));
    expect(r.outcome).toBe("created");
    expect(r.changes).toEqual([{ field: "created", oldValue: null, newValue: "Mug" }]);
    expect(r.next?.fields.title).toBe("Mug");
  });

  it("new product during baseline → stored, no changes", () => {
    const r = applyState(null, product({ title: "Mug" }), { baseline: true });
    expect(r.outcome).toBe("baseline");
    expect(r.changes).toEqual([]);
    expect(r.next).not.toBeNull();
  });

  it("changed field → one change with old and new values", () => {
    const r = applyState(stored({ title: "Mug", status: "ACTIVE" }), product({ title: "Big Mug", status: "ACTIVE" }, t(20)));
    expect(r.outcome).toBe("changed");
    expect(r.changes).toEqual([{ field: "title", oldValue: "Mug", newValue: "Big Mug" }]);
    expect(r.next?.sourceUpdatedAt?.toISOString()).toBe(t(20));
  });

  it("unchanged values → no changes", () => {
    const r = applyState(stored({ title: "Mug" }), product({ title: "Mug" }, t(10)));
    expect(r).toEqual({ outcome: "unchanged", changes: [], next: null });
  });

  it("unchanged values but newer version → guard advances, no changes", () => {
    const r = applyState(stored({ title: "Mug" }), product({ title: "Mug" }, t(30)));
    expect(r.outcome).toBe("unchanged");
    expect(r.changes).toEqual([]);
    expect(r.next?.sourceUpdatedAt?.toISOString()).toBe(t(30));
  });

  it("older updatedAt → stale, state untouched", () => {
    const r = applyState(stored({ title: "New" }, t(20)), product({ title: "Old" }, t(10)));
    expect(r).toEqual({ outcome: "stale", changes: [], next: null });
  });

  it("tied updatedAt with same values → unchanged", () => {
    const r = applyState(stored({ price: "10.00" }), variant({ price: "10.00" }, t(10)));
    expect(r.outcome).toBe("unchanged");
  });

  it("tied updatedAt with different values → applied", () => {
    const r = applyState(stored({ price: "10.00" }), variant({ price: "12.00" }, t(10)));
    expect(r.outcome).toBe("changed");
    expect(r.changes).toEqual([{ field: "price", oldValue: "10.00", newValue: "12.00" }]);
  });

  it("delete → one 'deleted' change carrying the last title", () => {
    const r = applyState(stored({ title: "Mug" }), { ...product({}), deleted: true, updatedAt: null }, { now: new Date(t(40)) });
    expect(r.outcome).toBe("deleted");
    expect(r.changes).toEqual([{ field: "deleted", oldValue: "Mug", newValue: null }]);
    expect(r.next?.deletedAt?.toISOString()).toBe(t(40));
  });

  it("delete twice → second is unchanged", () => {
    const r = applyState(stored({ title: "Mug" }, t(10), new Date(t(40))), { ...product({}), deleted: true });
    expect(r.outcome).toBe("unchanged");
    expect(r.changes).toEqual([]);
  });

  it("delete then an older (or newer) update → stale, stays deleted", () => {
    const s = stored({ title: "Mug" }, t(10), new Date(t(40)));
    expect(applyState(s, product({ title: "Zombie" }, t(5))).outcome).toBe("stale");
    expect(applyState(s, product({ title: "Zombie" }, t(50))).outcome).toBe("stale");
  });

  it("variant-only snapshot never touches product fields", () => {
    const s = stored({ price: "10.00", compareAtPrice: null });
    const r = applyState(s, variant({ price: "15.00" }, t(20)));
    expect(r.changes).toEqual([{ field: "price", oldValue: "10.00", newValue: "15.00" }]);
    expect(Object.keys(r.next!.fields).sort()).toEqual(["compareAtPrice", "price"]);
  });

  it("partial snapshot keeps fields it doesn't mention", () => {
    const r = applyState(stored({ title: "Mug", tags: "a, b" }), product({ title: "Cup" }, t(20)));
    expect(r.next?.fields).toEqual({ title: "Cup", tags: "a, b" });
  });

  it("a variant title difference alone is unchanged and creates no change row", () => {
    const r = applyState(stored({ price: "10.00" }), { ...variant({ price: "10.00" }, t(10)), variantTitle: "Renamed" });
    expect(r).toMatchObject({ outcome: "unchanged", changes: [], next: null });
  });

  it("unseen variant outside baseline → changes with null 'before'", () => {
    const r = applyState(null, variant({ price: "9.00", compareAtPrice: null }));
    expect(r.outcome).toBe("created");
    expect(r.changes).toEqual([{ field: "price", oldValue: null, newValue: "9.00" }]);
  });

  it("missing updatedAt never moves the guard backwards", () => {
    const r = applyState(stored({ title: "Mug" }, t(20)), product({ title: "Cup" }, null));
    expect(r.next?.sourceUpdatedAt?.toISOString()).toBe(t(20));
  });
});

describe("applyState before tracking has started (unseenIsNew: false)", () => {
  it("an unseen product is stored quietly: no 'created' row", () => {
    const r = applyState(null, product({ title: "Tee", status: "ACTIVE" }), { unseenIsNew: false });
    expect(r.outcome).toBe("baseline");
    expect(r.changes).toEqual([]);
    expect(r.next?.fields.title).toBe("Tee");
  });
  it("an unseen variant is stored quietly: no 'Variant added' row", () => {
    const r = applyState(null, variant({ price: "9.00", compareAtPrice: null }), { unseenIsNew: false });
    expect(r.changes).toEqual([]);
    expect(r.next?.fields.price).toBe("9.00");
  });
  it("deleting a product we never saw leaves a tombstone but no row", () => {
    const r = applyState(null, { ...product({}), deleted: true, updatedAt: null }, { unseenIsNew: false, now: new Date(t(40)) });
    expect(r.outcome).toBe("deleted");
    expect(r.changes).toEqual([]);
    expect(r.next?.deletedAt).not.toBeNull();
  });
  it("a product we DO hold still logs changes and deletes normally", () => {
    expect(applyState(stored({ title: "A" }), product({ title: "B" }, t(20)), { unseenIsNew: false }).changes).toHaveLength(1);
    expect(applyState(stored({ title: "A" }), { ...product({}), deleted: true }, { unseenIsNew: false }).changes).toHaveLength(1);
  });
  it("the default is unchanged: unseen means new", () => {
    expect(applyState(null, product({ title: "A" })).outcome).toBe("created");
  });
});

describe("applyState during a baseline over state we already hold", () => {
  it("updates the stored values but writes no change rows", () => {
    const r = applyState(stored({ title: "Tee" }, t(10)), product({ title: "Top" }, t(30)), { baseline: true });
    expect(r.outcome).toBe("baseline");
    expect(r.changes).toEqual([]);
    expect(r.next?.fields.title).toBe("Top");
    expect(r.next?.sourceUpdatedAt?.toISOString()).toBe(t(30));
  });
  it("same values: nothing to do", () => {
    expect(applyState(stored({ title: "Tee" }, t(10)), product({ title: "Tee" }, t(10)), { baseline: true }).outcome).toBe("unchanged");
  });
  it("an older snapshot is still stale, and a deleted product stays deleted", () => {
    expect(applyState(stored({ title: "Top" }, t(30)), product({ title: "Tee" }, t(10)), { baseline: true }).outcome).toBe("stale");
    expect(applyState(stored({ title: "Top" }, t(30), new Date(t(40))), product({ title: "Zombie" }, t(50)), { baseline: true }).outcome).toBe("stale");
  });
  it("outside a baseline the same input still writes the row", () => {
    expect(applyState(stored({ title: "Tee" }, t(10)), product({ title: "Top" }, t(30))).changes).toHaveLength(1);
  });
});
