import { signBody } from "../../app/http/hmac.server";

export const SECRET = "test-secret";
export const SHOP = "example.myshopify.com";

/** Make a body's own "handle" agree with the header it will be sent under (bodies that have none are unchanged). */
export function withHandle(rawBody: string, handle: string): string {
  try {
    const b = JSON.parse(rawBody);
    if (b && typeof b === "object" && !Array.isArray(b) && "handle" in b) return JSON.stringify({ ...b, handle });
  } catch {
    /* not JSON: leave it */
  }
  return rawBody;
}

let seq = 0;
export function deliveryHeaders(rawBody: string, opts: { handle: string; webhookId?: string; secret?: string; action?: string }) {
  return new Headers({
    "content-type": "application/json",
    "shopify-hmac-sha256": signBody(rawBody, opts.secret ?? SECRET),
    "shopify-shop-domain": SHOP,
    "shopify-webhook-id": opts.webhookId ?? `wh-${++seq}-${Date.now()}`,
    "shopify-handle": opts.handle,
    "shopify-action": opts.action ?? "update",
    "shopify-topic": "Product",
    "shopify-api-version": "2026-10",
    "shopify-triggered-at": new Date().toISOString(),
  });
}

export const P = "gid://shopify/Product/1001";
export const V = "gid://shopify/ProductVariant/2001";

/** Body shaped like the Events reference: envelope + query_variables + data. */
function envelope(handle: string, action: string, vars: Record<string, string>, updated: string[], data?: unknown) {
  return JSON.stringify({
    topic: "Product",
    action,
    handle,
    fields_changed: { added: [], updated, removed: [] },
    query_variables: vars,
    ...(data === undefined ? {} : { data }),
  });
}

export function productBody(p: { title?: string; status?: string; tags?: string[]; updatedAt: string; id?: string }, handle = "product_fields") {
  const id = p.id ?? P;
  return envelope(handle, handle === "product_created" ? "create" : "update", { productId: id }, [`product[${id}].title`], {
    product: { id, title: p.title ?? "Alpine Mug", status: p.status ?? "ACTIVE", tags: p.tags ?? ["mug"], updatedAt: p.updatedAt },
  });
}

export function variantBody(v: { price: string; compareAtPrice?: string | null; updatedAt: string; id?: string }) {
  const id = v.id ?? V;
  return envelope("variant_prices", "update", { productId: P, variantsId: id }, [`product[${P}].variants[${id}].price`], {
    productVariant: { id, price: v.price, compareAtPrice: v.compareAtPrice ?? null, updatedAt: v.updatedAt },
    product: { id: P, title: "Alpine Mug" },
  });
}

export function deleteBody(id = P) {
  return envelope("product_deleted", "delete", { productId: id }, []);
}
