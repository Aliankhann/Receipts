/**
 * Test facade over the layered app. Each function wires the real layers
 * (middleware → service → repository) against the given temp DB, so the
 * behaviour tests read the same as before the refactor while exercising the
 * new code paths. Layer-by-layer unit tests live in test/unit/layers/.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { createServices, type Services } from "../../app/composition.server";
import { verifyWebhook } from "../../app/http/verify-webhook.server";
import { silentLogger } from "../../app/http/logger.server";
import { createRepositories } from "../../app/repositories/index.server";
import { recordSnapshot } from "../../app/services/change-recorder.server";
import { createShopifyCatalog, type GraphQL } from "../../app/clients/shopify-catalog.server";
import type { ProcessOptions } from "../../app/services/delivery-processor.service.server";
import type { ReconcileOptions } from "../../app/services/reconcile.service.server";
import type { Provenance, Snapshot } from "../../app/domain/types";

export { MAX_ATTEMPTS } from "../../app/services/delivery-processor.service.server";
export { OVERLAP_MS } from "../../app/services/reconcile.service.server";
export type { GraphQL };

const cache = new WeakMap<PrismaClient, Services>();
export function servicesFor(db: PrismaClient): Services {
  let s = cache.get(db);
  if (!s) cache.set(db, (s = createServices(db, { logger: silentLogger })));
  return s;
}

export type IngestResult =
  | { status: 200; outcome: "stored" | "duplicate"; deliveryId: number }
  | { status: 400 | 401 | 405 | 413; outcome: "rejected"; reason: string };

/** Middleware + inbox service, exactly as the route runs them. */
export async function ingestDelivery(
  db: PrismaClient,
  input: { headers: Headers; rawBody: string; secret: string },
): Promise<IngestResult> {
  const request = new Request("http://test/events/products", { method: "POST", headers: input.headers, body: input.rawBody });
  const check = await verifyWebhook(request, input.secret);
  if (!check.ok) return { status: check.status, outcome: "rejected", reason: check.reason };
  const r = await servicesFor(db).inbox.receive(check.delivery);
  return { status: 200, ...r };
}

export const drain = (db: PrismaClient, opts?: ProcessOptions) => servicesFor(db).processor.drain(opts);
export const processNext = (db: PrismaClient, opts?: ProcessOptions) => servicesFor(db).processor.processNext(opts);

export const reconcile = (
  db: PrismaClient,
  shop: string,
  gql: GraphQL,
  opts: ReconcileOptions & { sleep?: (ms: number) => Promise<void>; maxThrottleRetries?: number } = {},
) => {
  const { sleep, maxThrottleRetries, ...rest } = opts;
  return servicesFor(db).reconcile.run(shop, createShopifyCatalog(gql, { sleep, maxThrottleRetries }), rest);
};
export const lastCheckpoint = (db: PrismaClient, shop: string) => servicesFor(db).reconcile.lastCheckpoint(shop);

/** recordSnapshot against an open transaction. */
export const applySnapshot = (tx: Prisma.TransactionClient, shop: string, snap: Snapshot, prov: Provenance) =>
  recordSnapshot(createRepositories(tx), shop, snap, prov);

type Q = { field?: string | null; source?: string | null; before?: number | null };
export const getHealth = (db: PrismaClient, shop: string) => servicesFor(db).changes.health(shop);
export const listChanges = (db: PrismaClient, shop: string, q: Q & { take?: number }) => servicesFor(db).changes.list(shop, q);
export const pageChanges = (db: PrismaClient, shop: string, q: Q, pageSize?: number) => servicesFor(db).changes.page(shop, q, pageSize);
export const listDeliveries = (db: PrismaClient, shop: string, q: { status?: string | null; take?: number }) =>
  servicesFor(db).changes.deliveries(shop, q);
export const getEvidence = (db: PrismaClient, shop: string, id: number) => servicesFor(db).changes.evidence(shop, id);
