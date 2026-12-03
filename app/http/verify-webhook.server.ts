import type { IncomingDelivery } from "../domain/types";
import { verifyHmac } from "./hmac.server";
import type { Logger } from "./logger.server";

/**
 * Middleware for Shopify Events deliveries: method check, HMAC on the raw body, required headers.
 * Header names come from @shopify/shopify-api (ShopifyEventsHeader); classic X-Shopify-* names
 * are accepted too. Nothing downstream runs unless this passes, so nothing is stored on failure.
 */

export type WebhookCheck =
  | { ok: true; delivery: IncomingDelivery }
  | { ok: false; status: 400 | 401 | 405 | 413; reason: string };

/** Shopify caps delivery bodies at 1 MB (bigger ones arrive as payload_url). Refuse more before reading it. */
export const MAX_BODY_BYTES = 1024 * 1024;

export function header(headers: Headers, name: string): string | null {
  return headers.get(`shopify-${name}`) ?? headers.get(`x-shopify-${name}`);
}

/** Pure check: request in, verified delivery or a rejection out. Reads the body once. */
export async function verifyWebhook(request: Request, secret: string): Promise<WebhookCheck> {
  if (request.method !== "POST") return { ok: false, status: 405, reason: "method not allowed" };
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return { ok: false, status: 413, reason: "body too large" };
  const rawBody = await request.text(); // the raw bytes are what the HMAC covers
  if (Buffer.byteLength(rawBody, "utf8") > MAX_BODY_BYTES) return { ok: false, status: 413, reason: "body too large" };
  const h = request.headers;
  if (!verifyHmac(rawBody, header(h, "hmac-sha256"), secret)) return { ok: false, status: 401, reason: "invalid hmac" };

  const shop = header(h, "shop-domain");
  const webhookId = header(h, "webhook-id");
  const handle = header(h, "handle");
  if (!shop || !webhookId || !handle) {
    return { ok: false, status: 400, reason: "missing shop-domain, webhook-id or handle" };
  }
  return {
    ok: true,
    delivery: {
      shop,
      webhookId,
      handle,
      action: header(h, "action"),
      topic: header(h, "topic"),
      triggeredAt: header(h, "triggered-at"),
      rawBody,
    },
  };
}

/**
 * Wrap a handler so it only ever sees verified deliveries. Rejections are logged
 * (without the body or signature) and answered here.
 */
export function withVerifiedWebhook(
  deps: { secret: string; logger: Logger },
  handler: (delivery: IncomingDelivery) => Promise<Response>,
) {
  return async (request: Request): Promise<Response> => {
    const started = Date.now();
    const check = await verifyWebhook(request, deps.secret);
    if (!check.ok) {
      deps.logger.warn("webhook.rejected", {
        status: check.status,
        reason: check.reason,
        webhookId: header(request.headers, "webhook-id"),
        shop: header(request.headers, "shop-domain"),
      });
      return new Response(null, { status: check.status });
    }
    const response = await handler(check.delivery);
    deps.logger.info("webhook.handled", {
      status: response.status,
      webhookId: check.delivery.webhookId,
      handle: check.delivery.handle,
      ms: Date.now() - started,
    });
    return response;
  };
}
