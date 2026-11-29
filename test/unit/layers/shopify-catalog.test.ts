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
