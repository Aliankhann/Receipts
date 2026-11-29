import type { PrismaClient } from "@prisma/client";
import { withBusyRetry } from "./db-retry.server";
import { productSnapshot, variantSnapshot } from "../domain/payload";
import { applySnapshot } from "./store.server";
import type { Snapshot } from "../domain/types";

/**
 * Reconcile: ask the Admin API what changed since the last checkpoint and feed
 * it through the same applySnapshot the worker uses, so the two can't disagree.
 *
 * - First run (no checkpoint) is a baseline: store state, write no change rows.
 * - Products AND variants are queried by updated_at, so a variant-only price
 *   edit is caught whether or not it moves the product's updatedAt.
 * - The checkpoint (windowTo of the last succeeded run) only moves once every
 *   page succeeded. Re-running a window is safe: applyState is idempotent.
 * - Known gap: a deleted product never shows up in an updated_at query.
 */

export type GraphQL = (query: string, variables?: Record<string, unknown>) => Promise<GraphQLResult>;
export interface GraphQLResult {
  data?: Record<string, unknown> | null;
  errors?: Array<{ message: string; extensions?: { code?: string } }>;
}

export const OVERLAP_MS = 5 * 60 * 1000;
const PAGE_SIZE = 100;

const PRODUCTS_QUERY = `#graphql
  query ReconcileProducts($first: Int!, $after: String, $query: String) {
    products(first: $first, after: $after, query: $query, sortKey: UPDATED_AT) {
      nodes { id title status tags updatedAt }
      pageInfo { hasNextPage endCursor }
    }
  }`;

const VARIANTS_QUERY = `#graphql
  query ReconcileVariants($first: Int!, $after: String, $query: String) {
    productVariants(first: $first, after: $after, query: $query) {
      nodes { id price compareAtPrice updatedAt product { id title } }
      pageInfo { hasNextPage endCursor }
    }
  }`;

export interface ReconcileOptions {
  /** Override "now" (tests). */
  now?: Date;
  /** Override the window start (chaos script). */
  since?: Date | null;
  sleep?: (ms: number) => Promise<void>;
  maxThrottleRetries?: number;
}

export interface ReconcileSummary {
  runId: number;
  baseline: boolean;
  status: "succeeded" | "failed";
  checked: number;
  recovered: number;
  windowFrom: Date | null;
  windowTo: Date;
  error?: string;
}

export async function lastCheckpoint(db: PrismaClient, shop: string): Promise<Date | null> {
  const run = await db.reconcileRun.findFirst({
    where: { shop, status: "succeeded" },
    orderBy: { windowTo: "desc" },
  });
  return run?.windowTo ?? null;
}

export async function reconcile(
  db: PrismaClient,
  shop: string,
  gql: GraphQL,
  opts: ReconcileOptions = {},
): Promise<ReconcileSummary> {
  const windowTo = opts.now ?? new Date();
  const checkpoint = opts.since !== undefined ? opts.since : await lastCheckpoint(db, shop);
  const baseline = checkpoint === null && opts.since === undefined;
  const windowFrom = checkpoint ? new Date(checkpoint.getTime() - OVERLAP_MS) : null;
  const filter = windowFrom ? `updated_at:>='${windowFrom.toISOString()}'` : null;

  const run = await withBusyRetry(() =>
    db.reconcileRun.create({ data: { shop, baseline, windowFrom, windowTo } }),
  );
  let checked = 0;
  let recovered = 0;

  try {
    const pages: Array<[string, string, (n: Record<string, unknown>) => Snapshot[]]> = [
      [PRODUCTS_QUERY, "products", (n) => [productSnapshot(n)]],
      [
        VARIANTS_QUERY,
        "productVariants",
        (n) => {
          const p = n.product as { id: string; title?: string } | undefined;
          return p ? [variantSnapshot(n, p.id, p.title ?? null)] : [];
        },
      ],
    ];

    for (const [query, key, toSnaps] of pages) {
      let after: string | null = null;
      do {
        const conn = await fetchPage(gql, query, key, { first: PAGE_SIZE, after, query: filter }, opts);
        const snaps = conn.nodes.flatMap(toSnaps);
        const pageRecovered = await withBusyRetry(() =>
          db.$transaction(async (tx) => {
            let n = 0;
            for (const s of snaps) {
              const r = await applySnapshot(tx, shop, s, {
                source: "reconcile",
                reconcileRunId: run.id,
                baseline,
              });
              n += r.changes.length;
            }
            return n;
          }),
        );
        checked += snaps.length;
        recovered += pageRecovered;
        after = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null;
      } while (after);
    }

    await withBusyRetry(() =>
      db.reconcileRun.update({
        where: { id: run.id },
        data: { status: "succeeded", checked, recovered, finishedAt: new Date() },
      }),
    );
    return { runId: run.id, baseline, status: "succeeded", checked, recovered, windowFrom, windowTo };
  } catch (err) {
    const error = String((err as Error)?.message ?? err).slice(0, 500);
    await withBusyRetry(() =>
      db.reconcileRun.update({
        where: { id: run.id },
        data: { status: "failed", checked, recovered, error, finishedAt: new Date() },
      }),
    );
    return { runId: run.id, baseline, status: "failed", checked, recovered, windowFrom, windowTo, error };
  }
}

interface Connection {
  nodes: Record<string, unknown>[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

async function fetchPage(
  gql: GraphQL,
  query: string,
  key: string,
  variables: Record<string, unknown>,
  opts: ReconcileOptions,
): Promise<Connection> {
  const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const max = opts.maxThrottleRetries ?? 5;
  for (let attempt = 0; ; attempt++) {
    let res: GraphQLResult;
    try {
      res = await gql(query, variables);
    } catch (err) {
      if (attempt < max && isThrottle(String((err as Error)?.message ?? err))) {
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      throw err;
    }
    const throttled = res.errors?.some(
      (e) => e.extensions?.code === "THROTTLED" || isThrottle(e.message),
    );
    if (throttled && attempt < max) {
      await sleep(1000 * 2 ** attempt);
      continue;
    }
    if (res.errors?.length) throw new Error(`GraphQL: ${res.errors.map((e) => e.message).join("; ")}`);
    const conn = res.data?.[key] as Connection | undefined;
    if (!conn) throw new Error(`GraphQL: no ${key} in response`);
    return conn;
  }
}

function isThrottle(msg: string) {
  return /throttl|429|too many requests/i.test(msg);
}
