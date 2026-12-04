import { type PrismaClient } from "@prisma/client";
import { ingestDelivery, type GraphQL } from "../helpers/app";
import { SECRET, deliveryHeaders, withHandle } from "../helpers/deliveries";

export const PG = "gid://shopify/Product/1001";
export const VG = "gid://shopify/ProductVariant/2001";

export function sender(db: PrismaClient) {
  return (body: string, handle: string, webhookId?: string, headerOverrides: Record<string, string | null> = {}) => {
    const rawBody = withHandle(body, handle);
    const headers = deliveryHeaders(rawBody, { handle, webhookId });
    for (const [k, v] of Object.entries(headerOverrides)) {
      if (v === null) headers.delete(k);
      else headers.set(k, v);
    }
    return ingestDelivery(db, { headers, rawBody, secret: SECRET });
  };
}

export const t = (s: number) => new Date(Date.UTC(2026, 10, 28, 12, 0, s)).toISOString();

export interface FakeProduct { id: string; title: string; status: string; tags: string[]; updatedAt: string }
export interface FakeVariant { id: string; price: string; compareAtPrice: string | null; updatedAt: string; product: { id: string; title: string } }
export interface FakeStore { products: FakeProduct[]; variants: FakeVariant[] }

export interface FakeOpts {
  /** Throw when (kind, page index) matches. */
  failAt?: { kind: "products" | "productVariants"; page: number };
  throttleFirst?: number;
  throttleAsThrow?: boolean;
  pageSize?: number;
}
export type FakeApi = GraphQL & { calls: Array<{ query: string; vars: Record<string, unknown> }> };

/** Fake Admin API with real cursor paging (page size 100 like the app asks for). */
export function fakeApi(store: FakeStore, opts: FakeOpts = {}): FakeApi {
  let throttled = 0;
  const fn = (async (query: string, vars: Record<string, unknown> = {}) => {
    fn.calls.push({ query, vars });
    if (throttled < (opts.throttleFirst ?? 0)) {
      throttled++;
      if (opts.throttleAsThrow) throw new Error("429 Too Many Requests");
      return { errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }] };
    }
    if (query.includes("nodes(ids")) {
      // The delete sweep's direct look-up: ids that no longer exist come back as null.
      const known = new Set(store.products.map((p) => p.id));
      return { data: { nodes: (vars.ids as string[]).map((id) => (known.has(id) ? { id } : null)) } };
    }
    const kind = query.includes("productVariants") ? "productVariants" : "products";
    const all = (kind === "products" ? store.products : store.variants) as unknown[];
    const start = vars.after ? Number(vars.after) : 0;
    const size = Number(vars.first ?? 100);
    const page = Math.floor(start / size);
    if (opts.failAt && opts.failAt.kind === kind && opts.failAt.page === page) throw new Error("network down");
    const nodes = all.slice(start, start + size);
    const end = start + size;
    return { data: { [kind]: { nodes, pageInfo: { hasNextPage: end < all.length, endCursor: end < all.length ? String(end) : null } } } };
  }) as FakeApi;
  fn.calls = [];
  return fn;
}

export function baseStore(): FakeStore {
  return {
    products: [{ id: PG, title: "Alpine Mug", status: "ACTIVE", tags: ["mug"], updatedAt: t(0) }],
    variants: [{ id: VG, price: "10.00", compareAtPrice: null, updatedAt: t(0), product: { id: PG, title: "Alpine Mug" } }],
  };
}
export const noSleep = { sleep: async () => {} };
