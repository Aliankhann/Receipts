// Display helpers shared by the changes, deliveries and evidence pages.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Built by hand (not toLocaleString) so the server render is the same on every machine.
function parts(d: Date | string | null | undefined) {
  if (!d) return null;
  const date = typeof d === "string" ? new Date(d) : d;
  if (Number.isNaN(date.getTime())) return null;
  const hour = date.getUTCHours();
  return {
    year: date.getUTCFullYear(),
    month: MONTHS[date.getUTCMonth()],
    day: date.getUTCDate(),
    h12: hour % 12 || 12,
    ampm: hour < 12 ? "AM" : "PM",
    min: String(date.getUTCMinutes()).padStart(2, "0"),
    sec: String(date.getUTCSeconds()).padStart(2, "0"),
  };
}

/** Table time, UTC: "Nov 29, 7:27 PM UTC". The year shows only when it is not this year. */
export function formatTime(d: Date | string | null | undefined, now: Date = new Date()): string {
  const p = parts(d);
  if (!p) return "—";
  const year = p.year === now.getUTCFullYear() ? "" : `, ${p.year}`;
  return `${p.month} ${p.day}${year}, ${p.h12}:${p.min} ${p.ampm} UTC`;
}

/** Evidence time, exact and UTC: "Nov 29, 2026, 7:27:11 PM UTC". */
export function formatTimeExact(d: Date | string | null | undefined): string {
  const p = parts(d);
  if (!p) return "—";
  return `${p.month} ${p.day}, ${p.year}, ${p.h12}:${p.min}:${p.sec} ${p.ampm} UTC`;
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

/** Friendly names for the Events subscriptions. The raw handle stays visible under them. */
export const SUBSCRIPTION_NAMES: Record<string, string> = {
  product_fields: "Product fields",
  variant_prices: "Variant prices",
  product_created: "Product created",
  product_deleted: "Product deleted",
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
