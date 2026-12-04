import { describe, expect, it } from "vitest";
import { createShopifyCatalog, type GraphQL } from "../../../app/clients/shopify-catalog.server";

const noSleep = { sleep: async () => {} };

describe("Shopify catalog client (fake GraphQL)", () => {
  it("pages products then variants, with the updated_at filter, and maps to snapshots", async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const gql: GraphQL = async (q, v = {}) => {
      calls.push([q.includes("productVariants") ? "variants" : "products", v]);
      if (q.includes("productVariants")) {
        return { data: { productVariants: { nodes: [{ id: "gid://shopify/ProductVariant/2", title: "2 L", price: "5", compareAtPrice: null, updatedAt: "x", product: { id: "gid://shopify/Product/1", title: "Mug" } }], pageInfo: { hasNextPage: false, endCursor: null } } } };
      }
      const page2 = v.after === "c1";
      return { data: { products: { nodes: [{ id: `gid://shopify/Product/${page2 ? 3 : 1}`, title: "Mug", status: "ACTIVE", tags: [], updatedAt: "x" }], pageInfo: { hasNextPage: !page2, endCursor: page2 ? null : "c1" } } } };
    };
    const pages = [];
    for await (const p of createShopifyCatalog(gql, noSleep).changedSince(new Date("2026-11-28T12:00:00Z"))) pages.push(p);
    expect(calls.map(([k, v]) => [k, v.after])).toEqual([["products", null], ["products", "c1"], ["variants", null]]);
    expect(calls[0][1].query).toBe("updated_at:>='2026-11-28T12:00:00.000Z'");
    expect(pages.flat().map((s) => s.kind)).toEqual(["product", "product", "variant"]);
    expect(pages[2][0]).toMatchObject({ productGid: "gid://shopify/Product/1", fields: { price: "5.00" }, variantTitle: "2 L" });

  });

  it("no filter for a baseline; retries throttling; surfaces other errors", async () => {
    let n = 0;
    const gql: GraphQL = async (q, v = {}) => {
      if (n++ === 0) return { errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }] };
      if (q.includes("productVariants")) return { errors: [{ message: "Access denied" }] };
      expect(v.query).toBeNull();
      return { data: { products: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } };
    };
    const it = createShopifyCatalog(gql, noSleep).changedSince(null)[Symbol.asyncIterator]();
    expect((await it.next()).value).toEqual([]);
    await expect(it.next()).rejects.toThrow(/Access denied/);
  });
});

describe("Shopify catalog client: delete sweep calls", () => {
  const gidOf = (n: number) => `gid://shopify/Product/${n}`;

  it("lists every product id, paging 250 at a time, with no date filter", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const gql: GraphQL = async (_q, v = {}) => {
      calls.push(v);
      const second = v.after === "c1";
      return { data: { products: { nodes: second ? [{ id: gidOf(3) }] : [{ id: gidOf(1) }, { id: gidOf(2) }], pageInfo: { hasNextPage: !second, endCursor: second ? null : "c1" } } } };
    };
    const pages: string[][] = [];
    for await (const p of createShopifyCatalog(gql, noSleep).listProductIds()) pages.push(p);
    expect(pages).toEqual([[gidOf(1), gidOf(2)], [gidOf(3)]]);
    expect(calls.map((c) => [c.first, c.after])).toEqual([[250, null], [250, "c1"]]);
    expect(calls.every((c) => !("query" in c))).toBe(true);
  });

  it("existing() returns only the ids that still exist (missing ones come back null) and chunks 250 at a time", async () => {
    const sizes: number[] = [];
    const gql: GraphQL = async (_q, v = {}) => {
      const ids = v.ids as string[];
      sizes.push(ids.length);
      return { data: { nodes: ids.map((id) => (Number(id.split("/").pop()) % 2 === 0 ? { id } : null)) } };
    };
    const ids = Array.from({ length: 300 }, (_, i) => gidOf(i + 1));
    const found = await createShopifyCatalog(gql, noSleep).existing(ids);
    expect(sizes).toEqual([250, 50]);
    expect(found.size).toBe(150);
    expect(found.has(gidOf(2))).toBe(true);
    expect(found.has(gidOf(1))).toBe(false);
  });

  it("existing() with nothing to ask makes no call; a throttled look-up is retried; a bad response is an error", async () => {
    let n = 0;
    const gql: GraphQL = async () => {
      if (n++ === 0) return { errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }] };
      return { data: { nodes: [{ id: gidOf(1) }] } };
    };
    const c = createShopifyCatalog(gql, noSleep);
    expect((await c.existing([])).size).toBe(0);
    expect(n).toBe(0);
    expect([...(await c.existing([gidOf(1)]))]).toEqual([gidOf(1)]);
    expect(n).toBe(2);
    await expect(createShopifyCatalog(async () => ({ data: {} }), noSleep).existing([gidOf(1)])).rejects.toThrow(/no nodes/);
  });

  it("existing() refuses answers it can't trust instead of reading them as 'deleted'", async () => {
    const two = [gidOf(1), gidOf(2)];
    const ask = (nodes: unknown) => createShopifyCatalog(async () => ({ data: { nodes } as never }), noSleep).existing(two);
    await expect(ask([])).rejects.toThrow(/asked about 2 products, got 0 answers/); // truncated or filtered response
    await expect(ask([{ id: gidOf(1) }])).rejects.toThrow(/got 1 answers/);
    await expect(ask([{ id: gidOf(1) }, {}])).rejects.toThrow(/unexpected answer for gid:\/\/shopify\/Product\/2/); // a node that isn't a product
    await expect(ask([{ id: gidOf(2) }, { id: gidOf(1) }])).rejects.toThrow(/unexpected answer/); // wrong order or id
    expect([...(await ask([{ id: gidOf(1) }, null]))]).toEqual([gidOf(1)]); // only an explicit null means "not there"
  });

  it("a page that says there is more but gives no cursor is an error, never a quietly short listing", async () => {
    const gql: GraphQL = async () => ({ data: { products: { nodes: [{ id: gidOf(1) }], pageInfo: { hasNextPage: true, endCursor: null } } } });
    const ids = createShopifyCatalog(gql, noSleep).listProductIds()[Symbol.asyncIterator]();
    expect((await ids.next()).value).toEqual([gidOf(1)]);
    await expect(ids.next()).rejects.toThrow(/more but gave no cursor/);
    const changed = createShopifyCatalog(gql, noSleep).changedSince(null)[Symbol.asyncIterator]();
    await changed.next();
    await expect(changed.next()).rejects.toThrow(/more but gave no cursor/);
  });
});
