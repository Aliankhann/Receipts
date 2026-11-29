// Presentation of stored Change rows. Stored rows are never altered (they are the evidence);
// this only decides how the table and evidence page word and group them.
import { formatValue } from "./format";

export interface ChangeRow {
  id: number;
  gid: string;
  productGid: string;
  productTitle: string | null;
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
  observedAt: Date | string;
  source: string;
  /** Field cell text: "Price", "Variant added", "Product created"... */
  label: string;
  /** Which variant, when it is useful to say so. */
  variant: string | null;
  before: string;
  after: string;
  /** Extra line under the After value, e.g. "with 1 variant ($0.00)". */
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

/** Last 6 digits of the variant id. Variant titles are not in the delivery query, so this is what we have. */
export function variantName(gid: string): string {
  return `Variant …${gid.split("/").pop()!.slice(-6)}`;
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

function tagCells(c: ChangeRow): [string, string] {
  const { added, removed } = diffTags(c.oldValue, c.newValue);
  return [removed.length ? removed.map((t) => `− ${t}`).join(", ") : "—", added.length ? added.map((t) => `+ ${t}`).join(", ") : "—"];
}

/**
 * variantCounts: how many variants we hold per product gid. Used to say which variant a
 * price row is about, only when the product has more than one.
 */
export function presentChanges(rows: ChangeRow[], variantCounts: Record<string, number>): PresentedChange[] {
  const ms = (d: Date | string) => new Date(d).getTime();
  const created = rows.filter((r) => r.field === "created");
  const createdFor = (r: ChangeRow) =>
    created.find((c) => c.productGid === r.productGid && Math.abs(ms(c.observedAt) - ms(r.observedAt)) <= SAME_MOMENT_MS);
  // Variants born with their product fold into its "Product created" row.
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
      const base = { id: r.id, productGid: r.productGid, productTitle: r.productTitle, observedAt: r.observedAt, source: r.source, variant: null, note: null };
      if (r.field === "created") {
        const vs = folded.get(r.id) ?? [];
        const note = vs.length
          ? `with ${vs.length} variant${vs.length > 1 ? "s" : ""} (${vs.map((v) => formatValue("price", v.newValue)).join(", ")})`
          : null;
        return { ...base, label: FIELD_LABELS.created, before: "—", after: formatValue("created", r.newValue), note };
      }
      if (r.field === "deleted") return { ...base, label: FIELD_LABELS.deleted, before: "—", after: "—" };
      if (isVariantAdded(r)) {
        return { ...base, label: "Variant added", variant: variantName(r.gid), before: "—", after: formatValue("price", r.newValue) };
      }
      const variant = isVariant(r.gid) && (variantCounts[r.productGid] ?? 0) > 1 ? variantName(r.gid) : null;
      const label = FIELD_LABELS[r.field] ?? r.field;
      if (r.field === "tags") {
        const [before, after] = tagCells(r);
        return { ...base, label, before, after };
      }
      return { ...base, label, variant, before: formatValue(r.field, r.oldValue), after: formatValue(r.field, r.newValue) };
    });
}
