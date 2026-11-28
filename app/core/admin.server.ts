import type { GraphQL } from "./reconcile.server";

/** Adapt the template's admin client (admin.graphql) to the GraphQL function reconcile expects. */
export function graphqlFromAdmin(admin: {
  graphql: (q: string, o?: { variables?: Record<string, unknown> }) => Promise<Response>;
}): GraphQL {
  return async (query, variables) => {
    const res = await admin.graphql(query, { variables });
    return res.json();
  };
}
