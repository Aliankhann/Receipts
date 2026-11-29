import { withVerifiedWebhook } from "../http/verify-webhook.server";
import type { Logger } from "../http/logger.server";
import type { InboxService } from "../services/inbox.service.server";

/**
 * POST /events/products. Every Product Events subscription delivers here.
 * Middleware verifies; the controller stores once and acknowledges. No API calls,
 * no diffing in the request, so we answer well inside Shopify's timeout.
 */
export function createEventsController(deps: { inbox: InboxService; secret: string; logger: Logger }) {
  return withVerifiedWebhook(deps, async (delivery) => {
    await deps.inbox.receive(delivery);
    return new Response(null, { status: 200 });
  });
}
