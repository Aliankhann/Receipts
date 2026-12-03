import { describe, expect, it } from "vitest";
import { fieldsChanged, normaliseTags, PayloadError, snapshotsFromDelivery } from "../../app/domain/payload";

describe("snapshotsFromDelivery", () => {
  it("reads product under data", () => {
    const [s] = snapshotsFromDelivery("product_fields", JSON.stringify({
      data: { product: { id: "gid://shopify/Product/1", title: "Mug", status: "ACTIVE", tags: ["b", "a"], updatedAt: "2026-11-28T00:00:00Z" } },
    }));
    expect(s).toMatchObject({ kind: "product", gid: "gid://shopify/Product/1", fields: { title: "Mug", status: "ACTIVE", tags: "a, b" } });
  });

  it("reads product at top level too", () => {
    const [s] = snapshotsFromDelivery("product_created", JSON.stringify({ product: { id: "gid://shopify/Product/1", title: "Mug" } }));
    expect(s.fields.title).toBe("Mug");
  });

  it("variant payload yields only a variant snapshot with normalised money", () => {
    const snaps = snapshotsFromDelivery("variant_prices", JSON.stringify({
      data: { productVariant: { id: "gid://shopify/ProductVariant/9", price: "10", compareAtPrice: null, updatedAt: "x" }, product: { id: "gid://shopify/Product/1", title: "Mug" } },
    }));
    expect(snaps).toHaveLength(1);
    expect(snaps[0]).toMatchObject({ kind: "variant", productGid: "gid://shopify/Product/1", fields: { price: "10.00", compareAtPrice: null } });
  });

  it("variant title is parsed when present and optional when missing", () => {
    const mk = (extra: object) => JSON.stringify({ query_variables: { productId: "gid://shopify/Product/1", variantsId: "gid://shopify/ProductVariant/9" }, data: { productVariant: { id: "gid://shopify/ProductVariant/9", price: "5", compareAtPrice: null, updatedAt: "x", ...extra }, product: { id: "gid://shopify/Product/1", title: "Bottle", updatedAt: "x" } } });
    expect(snapshotsFromDelivery("variant_prices", mk({ title: "2 L" }))[0].variantTitle).toBe("2 L");
    expect(snapshotsFromDelivery("variant_prices", mk({}))[0].variantTitle).toBeNull();
    expect(snapshotsFromDelivery("variant_prices", mk({ title: "2 L" }))[0].fields).toEqual({ price: "5.00", compareAtPrice: null });
  });

  it("delete finds the product GID anywhere, ignoring variant GIDs", () => {
    const [s] = snapshotsFromDelivery("product_deleted", JSON.stringify({ x: { v: "gid://shopify/ProductVariant/5" }, ids: ["gid://shopify/Product/42"] }));
    expect(s).toMatchObject({ gid: "gid://shopify/Product/42", deleted: true });
  });

  it.each([
    ["payload_url", "product_fields", JSON.stringify({ payload_url: "https://x" }), /payload_url/],
    ["not json", "product_fields", "{", /not JSON/],
    ["null product", "product_fields", JSON.stringify({ data: { product: null } }), /no product/],
    ["unknown handle", "nope", "{}", /unknown handle/],
  ])("%s → PayloadError", (_n, handle, body, msg) => {
    expect(() => snapshotsFromDelivery(handle, body)).toThrow(PayloadError);
    expect(() => snapshotsFromDelivery(handle, body)).toThrow(msg);
  });

  it("tags compare as a set", () => {
    expect(normaliseTags(["b", " a", ""])).toBe("a, b");
    expect(normaliseTags("b, a")).toBe("a, b");
  });
});

describe("documented Events envelope", () => {
  const env = (o: Record<string, unknown>) => JSON.stringify({ topic: "Product", action: "update", fields_changed: { added: [], updated: [], removed: [] }, ...o });

  it("delete prefers query_variables.productId over other GIDs in the body", () => {
    const body = env({ action: "delete", fields_changed: { added: [], updated: [], removed: ["product[gid://shopify/Product/7]"] }, query_variables: { productId: "gid://shopify/Product/42" } });
    expect(snapshotsFromDelivery("product_deleted", body)[0].gid).toBe("gid://shopify/Product/42");
  });

  it("query errors without data → PayloadError carrying Shopify's message", () => {
    const body = env({ query_variables: { productId: "gid://shopify/Product/1" }, errors: [{ message: "Field 'nope' doesn't exist" }] });
    expect(() => snapshotsFromDelivery("product_fields", body)).toThrow(/query failed: Field 'nope'/);
  });

  it("variant delivery falls back to query_variables.productId when the query has no product", () => {
    const body = env({ query_variables: { productId: "gid://shopify/Product/3", variantsId: "gid://shopify/ProductVariant/9" }, data: { productVariant: { id: "gid://shopify/ProductVariant/9", price: "5", compareAtPrice: null, updatedAt: "x" } } });
    expect(snapshotsFromDelivery("variant_prices", body)[0].productGid).toBe("gid://shopify/Product/3");
  });

  it("large payload envelope (payload_url, payload_size_bytes, expires_at) → PayloadError", () => {
    const body = JSON.stringify({ payload_url: "https://x", payload_size_bytes: 9_000_000, expires_at: "2026-12-01T00:00:00Z" });
    expect(() => snapshotsFromDelivery("product_fields", body)).toThrow(/payload_url/);
  });

  it("fieldsChanged reads Shopify's changed paths and tolerates junk", () => {
    expect(fieldsChanged(env({ fields_changed: { added: [], updated: ["product[gid://shopify/Product/1].title"], removed: [] } }))).toEqual({ added: [], updated: ["product[gid://shopify/Product/1].title"], removed: [] });
    expect(fieldsChanged("{")).toEqual({ added: [], updated: [], removed: [] });
  });
});

describe("handle must match the signed body", () => {
  const body = (handle: string) => JSON.stringify({ topic: "Product", action: "update", handle, query_variables: { productId: "gid://shopify/Product/1" }, data: { product: { id: "gid://shopify/Product/1", title: "A", status: "ACTIVE", tags: [], updatedAt: "x" } } });
  it("a product update replayed under the delete header is rejected, not applied as a delete", () => {
    expect(() => snapshotsFromDelivery("product_deleted", body("product_fields"))).toThrow(/handle mismatch/);
  });
  it("any other swapped handle is rejected too", () => {
    expect(() => snapshotsFromDelivery("variant_prices", body("product_fields"))).toThrow(PayloadError);
  });
  it("a matching handle is accepted", () => {
    expect(snapshotsFromDelivery("product_fields", body("product_fields"))).toHaveLength(1);
  });
});
