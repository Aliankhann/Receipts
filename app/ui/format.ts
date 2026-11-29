// Display helpers shared by the changes, deliveries and evidence pages.

/** Every displayed time is shown in US Eastern time (EST in winter, EDT in summer). */
export const DISPLAY_TIME_ZONE = "America/New_York";

// Intl with an explicit locale and zone gives the same text on the server and in the browser.
function zoned(date: Date, options: Intl.DateTimeFormatOptions): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat("en-US", { timeZone: DISPLAY_TIME_ZONE, ...options }).formatToParts(date)) {
    out[p.type] = p.value;
  }
  return out;
}

function toDate(d: Date | string | null | undefined): Date | null {
  if (!d) return null;
  const date = typeof d === "string" ? new Date(d) : d;
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Table time: "Nov 29, 2:27 PM EST". The year shows only when it is not this year in the display zone. */
export function formatTime(d: Date | string | null | undefined, now: Date = new Date()): string {
  const date = toDate(d);
  if (!date) return "—";
  const p = zoned(date, {
    year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZoneName: "short",
  });
  const thisYear = zoned(now, { year: "numeric" }).year;
  const year = p.year === thisYear ? "" : `, ${p.year}`;
  return `${p.month} ${p.day}${year}, ${p.hour}:${p.minute} ${p.dayPeriod} ${p.timeZoneName}`;
}

/** Evidence time, exact: "Nov 29, 2026, 2:27:11 PM EST". */
export function formatTimeExact(d: Date | string | null | undefined): string {
  const date = toDate(d);
  if (!date) return "—";
  const p = zoned(date, {
    year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true, timeZoneName: "short",
  });
  return `${p.month} ${p.day}, ${p.year}, ${p.hour}:${p.minute}:${p.second} ${p.dayPeriod} ${p.timeZoneName}`;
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

/** Plain names for the kinds of Shopify update. The raw handle stays under them in technical details. */
export const SUBSCRIPTION_NAMES: Record<string, string> = {
  product_fields: "Product edits",
  variant_prices: "Variant price edits",
  product_created: "New product",
  product_deleted: "Deleted product",
};

/** Plain status words for merchants. The stored status (applied, stale...) is unchanged. */
const STATUS_LABELS: Record<string, string> = {
  applied: "Recorded",
  stale: "Skipped (older)",
  failed: "Couldn't process",
  pending: "Waiting",
};
export const statusLabel = (s: string) => STATUS_LABELS[s] ?? cap(s);

/** Plain source names. The stored values (events, reconcile) are unchanged. */
export const sourceLabel = (s: string) => (s === "events" ? "Live update" : "Store check");

/** Plain reason for a delivery we could not process. Callers keep the raw text in a title or technical details. */
export function plainReason(raw: string | null): string | null {
  if (!raw) return null;
  if (raw.includes("payload_url")) return "This update was too large for us to read. The store check covers it.";
  if (raw.includes("not JSON")) return "We couldn't read this update's data.";
  return "Something went wrong while we processed this update.";
}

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
