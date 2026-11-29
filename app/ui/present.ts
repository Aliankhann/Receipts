// Presentation of stored Change rows. Stored rows are never altered (they are the evidence);
// this only decides how the table and evidence page word and group them.
import { formatValue } from "./format";

export interface ChangeRow {
  id: number;
  gid: string;
  productGid: string;
  productTitle: string | null;
  variantTitle?: string | null;
  field: string;
  oldValue: string | null;
  newValue: string | null;
  observedAt: Date | string;
  source: string;
}

export interface PresentedChange {
  id: number;
  productGid: string;
  productTitle: string | null;
  /** "2 L" for variant rows; null when absent or "Default Title". */
  variantLabel: string | null;
  observedAt: Date | string;
  source: string;
  /** Field cell text: "Price", "Variant added", "Product created"... */
  label: string;
  before: string;
  after: string;
  /** Extra subdued line under the After value, e.g. "with 1 variant ($0.00)" or "+ spike, − sale". */
  note: string | null;
}

const FIELD_LABELS: Record<string, string> = {
  created: "Product created",
  deleted: "Product deleted",
  title: "Title",
  status: "Status",
  tags: "Tags",
  price: "Price",
  compareAtPrice: "Compare-at price",
};

/** Created together = observed within this many ms of the product's created row. */
const SAME_MOMENT_MS = 10_000;

const isVariant = (gid: string) => gid.includes("/ProductVariant/");
/** A price with no "before" means we had never seen this variant: it was added. */
export const isVariantAdded = (c: Pick<ChangeRow, "gid" | "field" | "oldValue">) =>
  isVariant(c.gid) && c.field === "price" && c.oldValue === null;

/** Shown under the product name for variant rows only. Shopify's placeholder is hidden. */
export function variantLabel(c: Pick<ChangeRow, "gid" | "variantTitle">): string | null {
  const t = c.variantTitle?.trim();
  return isVariant(c.gid) && t && t !== "Default Title" ? t : null;
}

export function diffTags(oldValue: string | null, newValue: string | null) {
  const split = (v: string | null) => (v ? v.split(",").map((t) => t.trim()).filter(Boolean) : []);
  const before = split(oldValue);
  const after = split(newValue);
  return {
    added: after.filter((t) => !before.includes(t)),
    removed: before.filter((t) => !after.includes(t)),
  };
}

/** Before and After show the full tag lists. The note under After shows what moved. */
function tagCells(c: ChangeRow): Pick<PresentedChange, "before" | "after" | "note"> {
  const { added, removed } = diffTags(c.oldValue, c.newValue);
  const diff = [...added.map((t) => `+ ${t}`), ...removed.map((t) => `− ${t}`)].join(", ");
  return { before: formatValue("tags", c.oldValue), after: formatValue("tags", c.newValue), note: diff || null };
}

/**
 * Turns a page of stored rows into display rows. Variants born with their product are folded
 * into its "Product created" row. Nothing here changes the rows themselves.
 */
export function presentChanges(rows: ChangeRow[]): PresentedChange[] {
  const ms = (d: Date | string) => new Date(d).getTime();
  const created = rows.filter((r) => r.field === "created");
  const createdFor = (r: ChangeRow) =>
    created.find((c) => c.productGid === r.productGid && Math.abs(ms(c.observedAt) - ms(r.observedAt)) <= SAME_MOMENT_MS);
  const folded = new Map<number, ChangeRow[]>();
  const hidden = new Set<number>();
  for (const r of rows) {
    if (!isVariantAdded(r)) continue;
    const parent = createdFor(r);
    if (!parent) continue;
    hidden.add(r.id);
    folded.set(parent.id, [...(folded.get(parent.id) ?? []), r]);
  }

  return rows
    .filter((r) => !hidden.has(r.id))
    .map((r): PresentedChange => {
      const base = { id: r.id, productGid: r.productGid, productTitle: r.productTitle, variantLabel: variantLabel(r), observedAt: r.observedAt, source: r.source };
      if (r.field === "created") {
        const vs = folded.get(r.id) ?? [];
        const note = vs.length
          ? `with ${vs.length} variant${vs.length > 1 ? "s" : ""} (${vs.map((v) => formatValue("price", v.newValue)).join(", ")})`
          : null;
        return { ...base, label: FIELD_LABELS.created, before: "—", after: formatValue("created", r.newValue), note };
      }
      // Deleted products keep their name in oldValue; Before shows it, After has nothing.
      if (r.field === "deleted") {
        return { ...base, label: FIELD_LABELS.deleted, before: r.oldValue ?? r.productTitle ?? "—", after: "—", note: null };
      }
      if (isVariantAdded(r)) {
        return { ...base, label: "Variant added", before: "—", after: formatValue("price", r.newValue), note: null };
      }
      if (r.field === "tags") {
        return { ...base, label: FIELD_LABELS.tags, ...tagCells(r) };
      }
      return {
        ...base,
        label: FIELD_LABELS[r.field] ?? r.field,
        before: formatValue(r.field, r.oldValue),
        after: formatValue(r.field, r.newValue),
        note: null,
      };
    });
}
