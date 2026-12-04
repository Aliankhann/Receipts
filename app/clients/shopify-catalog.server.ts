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
const ID_PAGE_SIZE = 250; // ids only, so the largest page the API allows

/** Every product id in the store (read-only). Used by the delete sweep. */
const PRODUCT_IDS_QUERY = `#graphql
  query SweepProductIds($first: Int!, $after: String) {
    products(first: $first, after: $after) {
      nodes { id }
      pageInfo { hasNextPage endCursor }
    }
  }`;

/** Which of these ids still exist: missing ones come back as null. */
const CONFIRM_PRODUCTS_QUERY = `#graphql
  query SweepConfirm($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Product { id }
    }
  }`;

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

  /** One GraphQL call with throttle backoff. Returns the `data` object. */
  async function call(query: string, variables: Record<string, unknown>): Promise<Record<string, unknown>> {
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
      if (!res.data) throw new Error("GraphQL: no data in response");
      return res.data;
    }
  }

  /** The cursor for the next page, or null at the end. A page that says "more" but gives no cursor is an error: ending quietly would look like a complete listing. */
  function nextCursor(conn: Connection): string | null {
    if (!conn.pageInfo.hasNextPage) return null;
    if (!conn.pageInfo.endCursor) throw new Error("GraphQL: a page says there is more but gave no cursor");
    return conn.pageInfo.endCursor;
  }

  async function fetchPage(query: string, key: string, variables: Record<string, unknown>): Promise<Connection> {
    const conn = (await call(query, variables))[key] as Connection | undefined;
    if (!conn) throw new Error(`GraphQL: no ${key} in response`);
    return conn;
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
          after = nextCursor(conn);
        } while (after);
      }
    },

    async *listProductIds() {
      let after: string | null = null;
      do {
        const conn = await fetchPage(PRODUCT_IDS_QUERY, "products", { first: ID_PAGE_SIZE, after });
        yield conn.nodes.map((n) => String(n.id));
        after = nextCursor(conn);
      } while (after);
    },

    async existing(ids) {
      const found = new Set<string>();
      for (let i = 0; i < ids.length; i += ID_PAGE_SIZE) {
        const chunk = ids.slice(i, i + ID_PAGE_SIZE);
        const nodes = (await call(CONFIRM_PRODUCTS_QUERY, { ids: chunk })).nodes;
        if (!Array.isArray(nodes)) throw new Error("GraphQL: no nodes in response");
        // One answer per id, in order. Only an explicit null means "not there". A short list, or a node that
        // isn't a product, is a bad answer: treating it as "deleted" would be permanent.
        if (nodes.length !== chunk.length) throw new Error(`GraphQL: asked about ${chunk.length} products, got ${nodes.length} answers`);
        nodes.forEach((n, k) => {
          if (n === null) return;
          const id = n && typeof n === "object" ? (n as Node).id : undefined;
          if (typeof id !== "string" || id !== chunk[k]) throw new Error(`GraphQL: unexpected answer for ${chunk[k]}`);
          found.add(id);
        });
      }
      return found;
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
