import { signBody } from "../../app/core/inbox.server";

export const SECRET = "test-secret";
export const SHOP = "example.myshopify.com";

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

export function productBody(p: { title?: string; status?: string; tags?: string[]; updatedAt: string; id?: string }) {
  return JSON.stringify({
    data: { product: { id: p.id ?? P, title: p.title ?? "Alpine Mug", status: p.status ?? "ACTIVE", tags: p.tags ?? ["mug"], updatedAt: p.updatedAt } },
  });
}

export function variantBody(v: { price: string; compareAtPrice?: string | null; updatedAt: string; id?: string }) {
  return JSON.stringify({
    data: {
      productVariant: { id: v.id ?? V, price: v.price, compareAtPrice: v.compareAtPrice ?? null, updatedAt: v.updatedAt },
      product: { id: P, title: "Alpine Mug" },
    },
  });
}

export function deleteBody(id = P) {
  return JSON.stringify({ data: { product: { id } } });
}
