import { describe, expect, it } from "vitest";
import { diffTags, presentChanges, type ChangeRow } from "../../app/ui/present";
import { formatTime, formatTimeExact } from "../../app/ui/format";

const P = "gid://shopify/Product/1";
const V = (n: number) => `gid://shopify/ProductVariant/${n}`;
let n = 0;
const row = (o: Partial<ChangeRow>): ChangeRow => ({
  id: ++n, gid: P, productGid: P, productTitle: "Bottle", source: "events", field: "title", oldValue: null, newValue: null,
  observedAt: new Date("2026-11-29T07:00:00Z"), ...o,
});

describe("variant label", () => {
  const price = (variantTitle: string | null, gid = V(7)) => presentChanges([row({ gid, field: "price", oldValue: "1.00", newValue: "2.00", variantTitle })])[0];
  it("shows the variant title on variant rows", () => expect(price("2 L").variantLabel).toBe("2 L"));
  it("hides Default Title, empty and missing", () => {
    expect(price("Default Title").variantLabel).toBeNull();
    expect(price("").variantLabel).toBeNull();
    expect(price(null).variantLabel).toBeNull();
  });
  it("never labels product rows", () => expect(price("2 L", P).variantLabel).toBeNull());
});

describe("presentChanges", () => {
  it("a price row with no before is 'Variant added' and shows no variant id", () => {
    const [r] = presentChanges([row({ gid: V(68190860837229), field: "price", newValue: "34.00" })]);
    expect(r).toMatchObject({ label: "Variant added", before: "—", after: "$34.00", note: null });
    expect(JSON.stringify(r)).not.toMatch(/837229|Variant …/);
  });

  it("a price edit shows before and after, with no variant id", () => {
    const edit = row({ gid: V(5300), field: "price", oldValue: "24.00", newValue: "26.00" });
    expect(presentChanges([edit])[0]).toMatchObject({ label: "Price", before: "$24.00", after: "$26.00" });
    expect(JSON.stringify(presentChanges([edit]))).not.toMatch(/5300|Variant …/);
  });

  it("folds the default variant into 'Product created' when born in the same moment", () => {
    const created = row({ field: "created", newValue: "Tarp", observedAt: new Date("2026-11-29T07:00:00.004Z") });
    const variant = row({ gid: V(1), field: "price", newValue: "0.00" });
    const out = presentChanges([created, variant]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ label: "Product created", after: "Tarp", note: "with 1 variant ($0.00)" });
  });

  it("keeps a later added variant as its own row", () => {
    const created = row({ field: "created", newValue: "Tarp" });
    const later = row({ gid: V(2), field: "price", newValue: "9.00", observedAt: new Date("2026-11-29T08:00:00Z") });
    expect(presentChanges([created, later])).toHaveLength(2);
  });

  it("shows the full tag lists in Before and After, and the diff as a note under After", () => {
    const [r] = presentChanges([row({ field: "tags", oldValue: "a, b", newValue: "a, c, d" })]);
    expect(r).toMatchObject({ label: "Tags", before: "a, b", after: "a, c, d", note: "+ c, + d, − b" });
  });

  it("a tag added to an empty list reads '(no tags)' before and '+ spike' as the diff", () => {
    const [r] = presentChanges([row({ field: "tags", oldValue: null, newValue: "spike" })]);
    expect(r).toMatchObject({ before: "(no tags)", after: "spike", note: "+ spike" });
  });

  it("a deleted product shows its name in Before (stored oldValue) and nothing in After", () => {
    const [r] = presentChanges([row({ field: "deleted", oldValue: "Spike Test Tarp", newValue: null })]);
    expect(r).toMatchObject({ label: "Product deleted", before: "Spike Test Tarp", after: "—" });
  });

  it("a deleted product with no stored name falls back to the product title", () => {
    const [r] = presentChanges([row({ field: "deleted", oldValue: null, productTitle: "Spike Test Tarp" })]);
    expect(r).toMatchObject({ before: "Spike Test Tarp", after: "—" });
  });
});

describe("diffTags / formatTime", () => {
  it("diffs sets and handles empties", () => {
    expect(diffTags(null, "x")).toEqual({ added: ["x"], removed: [] });
    expect(diffTags("x, y", "")).toEqual({ added: [], removed: ["x", "y"] });
  });

  it("table time is short US Eastern with no seconds, and the year only when it is not this year", () => {
    const now = new Date("2026-06-01T00:00:00Z");
    expect(formatTime("2026-11-29T19:27:30Z", now)).toBe("Nov 29, 2:27 PM EST");
    expect(formatTime("2026-11-29T07:06:30Z", now)).toBe("Nov 29, 2:06 AM EST");
    expect(formatTime("2025-01-04T05:00:00Z", now)).toBe("Jan 4, 2025, 12:00 AM EST");
    expect(formatTime("garbage", now)).toBe("—");
  });

  it("winter instant shows EST", () => {
    expect(formatTime("2026-11-29T19:27:11Z", new Date("2026-06-01T00:00:00Z"))).toBe("Nov 29, 2:27 PM EST");
  });

  it("summer instant shows EDT", () => {
    expect(formatTime("2026-07-04T16:00:00Z", new Date("2026-06-01T00:00:00Z"))).toBe("Jul 4, 12:00 PM EDT");
  });

  it("date crossing uses the Eastern date, not the UTC date", () => {
    expect(formatTime("2026-11-30T03:00:00Z", new Date("2026-06-01T00:00:00Z"))).toBe("Nov 29, 10:00 PM EST");
  });

  it("evidence time keeps the year and seconds, in US Eastern", () => {
    expect(formatTimeExact("2026-11-29T19:27:11Z")).toBe("Nov 29, 2026, 2:27:11 PM EST");
    expect(formatTimeExact("2026-07-04T16:00:00Z")).toBe("Jul 4, 2026, 12:00:00 PM EDT");
    expect(formatTimeExact("garbage")).toBe("—");
  });
});
