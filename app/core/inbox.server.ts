import { createHmac, timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { withBusyRetry } from "./db-retry.server";

/**
 * Ingest: verify, insert once, acknowledge. No API calls, no diffing here,
 * so we answer well inside Shopify's delivery timeout.
 *
 * Header names come from @shopify/shopify-api (ShopifyEventsHeader). Classic
 * webhook names (X-Shopify-*) are accepted too so fixtures from either work.
 */

export type IngestResult =
  | { status: 200; outcome: "stored" | "duplicate"; deliveryId: number }
  | { status: 400 | 401; outcome: "rejected"; reason: string };

export function header(headers: Headers, name: string): string | null {
  return headers.get(`shopify-${name}`) ?? headers.get(`x-shopify-${name}`);
}

/** HMAC-SHA256 of the raw body with the app secret, base64, constant-time compare. */
export function verifyHmac(rawBody: string, hmacHeader: string | null, secret: string): boolean {
  if (!hmacHeader || !secret) return false;
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest();
  const given = Buffer.from(hmacHeader, "base64");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function signBody(rawBody: string, secret: string): string {
  return createHmac("sha256", secret).update(rawBody, "utf8").digest("base64");
}

export async function ingestDelivery(
  db: PrismaClient,
  input: { headers: Headers; rawBody: string; secret: string },
): Promise<IngestResult> {
  const { headers, rawBody, secret } = input;

  // 1. Verify first. Nothing touches the DB before this passes.
  if (!verifyHmac(rawBody, header(headers, "hmac-sha256"), secret)) {
    return { status: 401, outcome: "rejected", reason: "invalid hmac" };
  }

  const shop = header(headers, "shop-domain");
  const webhookId = header(headers, "webhook-id");
  const handle = header(headers, "handle");
  if (!shop || !webhookId || !handle) {
    return { status: 400, outcome: "rejected", reason: "missing shop-domain, webhook-id or handle" };
  }

  // 2. Dedupe on the delivery id via the unique key. The DB decides, not memory,
  //    so it holds across restarts and parallel requests.
  return withBusyRetry(async () => {
    const existing = await db.delivery.findUnique({
      where: { shop_webhookId: { shop, webhookId } },
      select: { id: true },
    });
    if (existing) return bumpDuplicate(db, existing.id);
    try {
      const row = await db.delivery.create({
        data: {
          shop,
          webhookId,
          handle,
          action: header(headers, "action"),
          topic: header(headers, "topic"),
          triggeredAt: header(headers, "triggered-at"),
          rawBody,
        },
        select: { id: true },
      });
      return { status: 200, outcome: "stored", deliveryId: row.id } as const;
    } catch (err) {
      // Lost a race with a parallel copy of the same delivery.
      if ((err as { code?: string }).code === "P2002") {
        const row = await db.delivery.findUniqueOrThrow({
          where: { shop_webhookId: { shop, webhookId } },
          select: { id: true },
        });
        return bumpDuplicate(db, row.id);
      }
      throw err;
    }
  });
}

async function bumpDuplicate(db: PrismaClient, id: number) {
  await db.delivery.update({ where: { id }, data: { duplicateCount: { increment: 1 } } });
  return { status: 200, outcome: "duplicate", deliveryId: id } as const;
}
