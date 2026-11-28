import { describe, expect, it } from "vitest";
import { normaliseTags, PayloadError, snapshotsFromDelivery } from "../../app/core/payload.server";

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
