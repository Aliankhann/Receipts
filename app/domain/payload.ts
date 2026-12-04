import type { FieldValues, Snapshot } from "./types";

/**
 * Turn one Events delivery body into snapshots, one per entity.
 *
 * Documented body (Events reference, see docs/learn/findings.md):
 *   { topic, action, handle, fields_changed: {added, updated, removed},
 *     query_variables: { productId, variantsId? },
 *     data?: <our query result>, errors?: [...] }
 * Large payloads replace the body with { payload_url, payload_size_bytes, expires_at }.
 * Still tolerant until real fixtures confirm it: `data` may be missing (top level
 * is tried), and a delete falls back to any Product GID in the body.
 */

export class PayloadError extends Error {}

type Json = Record<string, unknown>;

const PRODUCT_GID = /gid:\/\/shopify\/Product\/\d+/;

/** A well-formed product id, the only kind worth asking the store about. */
export const isProductGid = (gid: string): boolean => /^gid:\/\/shopify\/Product\/\d+$/.test(gid);

export function snapshotsFromDelivery(handle: string, rawBody: string): Snapshot[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new PayloadError("body is not JSON");
  }
  if (!isObj(parsed)) throw new PayloadError("body is not a JSON object");
  const body = parsed;
  // The signature covers the body, not the headers. The handle in the body is what Shopify signed, so it
  // must agree with the header we routed on. Otherwise a captured body could be replayed as another event
  // (for example a product update resent as a delete).
  if (typeof body.handle === "string" && body.handle !== handle) {
    throw new PayloadError(`handle mismatch: header "${handle}" but signed body says "${body.handle}"`);
  }
  if (typeof body.payload_url === "string" || typeof body.payloadUrl === "string") {
    throw new PayloadError("payload_url: large payload not downloaded in v0.1; reconcile covers it");
  }
  if (Array.isArray(body.errors) && body.errors.length && !isObj(body.data)) {
    const msg = body.errors.map((e) => (isObj(e) ? String(e.message) : String(e))).join("; ");
    throw new PayloadError(`query failed: ${msg}`.slice(0, 300));
  }
  const data = (isObj(body.data) ? body.data : body) as Json;
  const vars = isObj(body.query_variables) ? body.query_variables : {};
  const varProductId = typeof vars.productId === "string" ? vars.productId : null;

  switch (handle) {
    case "product_created":
    case "product_fields": {
      const product = data.product;
      if (!isObj(product) || typeof product.id !== "string") {
        // Query returned null: the product is gone by the time Events ran the query.
        throw new PayloadError("query returned no product");
      }
      return [productSnapshot(product)];
    }
    case "product_deleted": {
      const gid = varProductId ?? findProductGid(body);
      if (!gid) throw new PayloadError("delete delivery has no product GID");
      return [{ kind: "product", gid, productGid: gid, updatedAt: null, deleted: true, fields: {} }];
    }
    case "variant_prices": {
      const variant = data.productVariant;
      const product = isObj(data.product) ? data.product : null;
      if (!isObj(variant) || typeof variant.id !== "string") {
        throw new PayloadError("query returned no productVariant");
      }
      const productGid =
        (product && typeof product.id === "string" && product.id) ||
        varProductId ||
        (isObj(variant.product) && typeof variant.product.id === "string" && variant.product.id) ||
        findProductGid(body);
      if (!productGid) throw new PayloadError("variant delivery has no product GID");
      return [
        variantSnapshot(variant, productGid, product ? str(product.title) : null),
      ];
    }
    default:
      throw new PayloadError(`unknown handle: ${handle}`);
  }
}

export function productSnapshot(p: Json): Snapshot {
  const fields: FieldValues = {};
  if ("title" in p) fields.title = str(p.title);
  if ("status" in p) fields.status = str(p.status);
  if ("tags" in p) fields.tags = normaliseTags(p.tags);
  return {
    kind: "product",
    gid: String(p.id),
    productGid: String(p.id),
    updatedAt: str(p.updatedAt),
    fields,
    productTitle: str(p.title),
  };
}

export function variantSnapshot(v: Json, productGid: string, productTitle: string | null): Snapshot {
  const fields: FieldValues = {};
  if ("price" in v) fields.price = money(v.price);
  if ("compareAtPrice" in v) fields.compareAtPrice = money(v.compareAtPrice);
  return {
    kind: "variant",
    gid: String(v.id),
    productGid,
    updatedAt: str(v.updatedAt),
    fields,
    productTitle,
    variantTitle: str(v.title),
  };
}

/** Tags compare as a set: sorted, trimmed, comma-joined. */
export function normaliseTags(tags: unknown): string {
  const list = Array.isArray(tags) ? tags : typeof tags === "string" ? tags.split(",") : [];
  return list
    .map((t) => String(t).trim())
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b))
    .join(", ");
}

/** "10", "10.0" and "10.00" are the same price. */
function money(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(isObj(v) && "amount" in v ? v.amount : v);
  return Number.isFinite(n) ? n.toFixed(2) : String(v);
}

function str(v: unknown): string | null {
  return v === null || v === undefined ? null : String(v);
}

function isObj(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function findProductGid(v: unknown): string | null {
  if (typeof v === "string") return PRODUCT_GID.exec(v)?.[0] ?? null;
  if (Array.isArray(v)) {
    for (const x of v) {
      const hit = findProductGid(x);
      if (hit) return hit;
    }
  } else if (isObj(v)) {
    for (const x of Object.values(v)) {
      const hit = findProductGid(x);
      if (hit) return hit;
    }
  }
  return null;
}

/** Shopify's own list of changed paths, shown on the evidence page. Empty if absent. */
export function fieldsChanged(rawBody: string): { added: string[]; updated: string[]; removed: string[] } {
  const empty = { added: [], updated: [], removed: [] };
  try {
    const fc = (JSON.parse(rawBody) as Json)?.fields_changed;
    if (!isObj(fc)) return empty;
    const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
    return { added: list(fc.added), updated: list(fc.updated), removed: list(fc.removed) };
  } catch {
    return empty;
  }
}
