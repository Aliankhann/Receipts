// Display helpers shared by the changes page and evidence page.

export function formatTime(d: Date | string | null | undefined): string {
  if (!d) return "—";
  const date = typeof d === "string" ? new Date(d) : d;
  if (Number.isNaN(date.getTime())) return "—";
  // UTC and labelled, so server render and browser agree and nobody guesses the zone.
  const text = date.toLocaleString("en-US", {
    timeZone: "UTC", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit",
  });
  return `${text} UTC`;
}

export function formatValue(field: string, v: string | null): string {
  if (v === null || v === "") return field === "tags" ? "(no tags)" : "—";
  if (field === "price" || field === "compareAtPrice") return `$${v}`;
  if (field === "status") return v.charAt(0) + v.slice(1).toLowerCase();
  return v;
}

export function shortGid(gid: string): string {
  return gid.replace("gid://shopify/", "").replace("/", " #");
}

export const FIELD_FILTERS = ["created", "deleted", "title", "status", "tags", "price", "compareAtPrice"] as const;
export const SOURCE_FILTERS = ["events", "reconcile"] as const;
export const DELIVERY_STATUSES = ["pending", "applied", "stale", "failed"] as const;

/** Human-readable field names, shared by table and evidence page. */
export const FIELD_LABELS: Record<string, string> = {
  created: "Product created",
  deleted: "Product deleted",
  title: "Title",
  status: "Status",
  tags: "Tags",
  price: "Price",
  compareAtPrice: "Compare-at price",
};

/** Read-only link to the product in Shopify admin (App Bridge resolves shopify://admin). */
export function adminProductUrl(productGid: string): string {
  return `shopify://admin/products/${productGid.split("/").pop()}`;
}

export const STATUS_TONE: Record<string, "success" | "caution" | "critical" | "info"> = {
  applied: "success",
  stale: "caution",
  failed: "critical",
  pending: "info",
};

export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
