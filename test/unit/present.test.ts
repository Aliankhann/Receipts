import { describe, expect, it } from "vitest";
import { diffTags, presentChanges, type ChangeRow } from "../../app/ui/present";
import { formatTime } from "../../app/ui/format";

const P = "gid://shopify/Product/1";
const V = (n: number) => `gid://shopify/ProductVariant/${n}`;
let n = 0;
const row = (o: Partial<ChangeRow>): ChangeRow => ({
  id: ++n, gid: P, productGid: P, productTitle: "Bottle", source: "events", field: "title", oldValue: null, newValue: null,
  observedAt: new Date("2026-11-29T07:00:00Z"), ...o,
});

describe("presentChanges", () => {
  it("a price row with no before is 'Variant added'", () => {
    const [r] = presentChanges([row({ gid: V(68190860837229), field: "price", newValue: "34.00" })], {});
    expect(r).toMatchObject({ label: "Variant added", before: "—", after: "$34.00", variant: "Variant …837229" });
  });

  it("names the variant on price edits only when the product has several", () => {
    const edit = row({ gid: V(5300), field: "price", oldValue: "24.00", newValue: "26.00" });
    expect(presentChanges([edit], { [P]: 1 })[0].variant).toBeNull();
    expect(presentChanges([edit], { [P]: 2 })[0]).toMatchObject({ label: "Price", variant: "Variant …5300" });
  });

  it("folds the default variant into 'Product created' when born in the same moment", () => {
    const created = row({ field: "created", newValue: "Tarp", observedAt: new Date("2026-11-29T07:00:00.004Z") });
    const variant = row({ gid: V(1), field: "price", newValue: "0.00" });
    const out = presentChanges([created, variant], {});
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ label: "Product created", after: "Tarp", note: "with 1 variant ($0.00)" });
  });

  it("keeps a later added variant as its own row", () => {
    const created = row({ field: "created", newValue: "Tarp" });
    const later = row({ gid: V(2), field: "price", newValue: "9.00", observedAt: new Date("2026-11-29T08:00:00Z") });
    expect(presentChanges([created, later], {})).toHaveLength(2);
  });

  it("shows tag additions and removals instead of full lists", () => {
    const [r] = presentChanges([row({ field: "tags", oldValue: "a, b", newValue: "a, c, d" })], {});
    expect(r).toMatchObject({ before: "− b", after: "+ c, + d" });
  });
});

describe("diffTags / formatTime", () => {
  it("diffs sets and handles empties", () => {
    expect(diffTags(null, "x")).toEqual({ added: ["x"], removed: [] });
    expect(diffTags("x, y", "")).toEqual({ added: [], removed: ["x", "y"] });
  });
  it("formats in labelled UTC", () => {
    expect(formatTime("2026-11-29T07:06:30Z")).toBe("Nov 29, 2026, 7:06:30 AM UTC");
    expect(formatTime("garbage")).toBe("—");
  });
});
