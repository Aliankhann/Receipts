import { productSnapshot, variantSnapshot } from "../domain/payload";
import type { Snapshot } from "../domain/types";
import type { Catalog } from "../services/reconcile.service.server";

/**
 * Shopify Admin API adapter for reconcile. Read-only queries (validated against the
 * 2026-10 schema; they need read_products only). Handles paging and throttle backoff.
 * Products AND variants are queried, so a variant-only edit is caught either way.
 */

export type GraphQL = (query: string, variables?: Record<string, unknown>) => Promise<GraphQLResult>;
export interface GraphQLResult {
  data?: Record<string, unknown> | null;
  errors?: Array<{ message: string; extensions?: { code?: string } }>;
}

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
      nodes { id title price compareAtPrice updatedAt product { id title } }
      pageInfo { hasNextPage endCursor }
    }
  }`;

type Node = Record<string, unknown>;
interface Connection {
  nodes: Node[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

export function createShopifyCatalog(
  gql: GraphQL,
  opts: { sleep?: (ms: number) => Promise<void>; maxThrottleRetries?: number } = {},
): Catalog {
  const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const max = opts.maxThrottleRetries ?? 5;

  async function fetchPage(query: string, key: string, variables: Record<string, unknown>): Promise<Connection> {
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
      const throttled = res.errors?.some((e) => e.extensions?.code === "THROTTLED" || isThrottle(e.message));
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

  const sources: Array<[string, string, (n: Node) => Snapshot[]]> = [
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

  return {
    async *changedSince(since) {
      const filter = since ? `updated_at:>='${since.toISOString()}'` : null;
      for (const [query, key, toSnaps] of sources) {
        let after: string | null = null;
        do {
          const conn = await fetchPage(query, key, { first: PAGE_SIZE, after, query: filter });
          yield conn.nodes.flatMap(toSnaps);
          after = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null;
        } while (after);
      }
    },
  };
}

/** Adapt the template's admin client (admin.graphql) to the GraphQL function above. */
export function graphqlFromAdmin(admin: {
  graphql: (q: string, o?: { variables?: Record<string, unknown> }) => Promise<Response>;
}): GraphQL {
  return async (query, variables) => (await admin.graphql(query, { variables })).json();
}

function isThrottle(msg: string) {
  return /throttl|429|too many requests/i.test(msg);
}
