import type { Services } from "../composition.server";
import { createShopifyCatalog, type GraphQL } from "../clients/shopify-catalog.server";
import { fieldsChanged } from "../domain/payload";

/**
 * Controllers for the embedded admin pages. Routes authenticate, then call these.
 * Each one parses input, calls services, and shapes the result for the page.
 */
export function createAdminController(services: Pick<Services, "changes" | "reconcile">) {
  return {
    async changesPage(shop: string, url: URL) {
      const field = url.searchParams.get("field");
      const source = url.searchParams.get("source");
      const before = Number(url.searchParams.get("before")) || null;
      const [health, page] = await Promise.all([
        services.changes.health(shop),
        services.changes.page(shop, { field, source, before }),
      ]);
      return { health, changes: await services.changes.present(shop, page.rows), nextBefore: page.nextBefore, paged: Boolean(before), field, source };
    },

    /** Null means 404. */
    async evidencePage(shop: string, idParam: string | undefined) {
      const evidence = await services.changes.evidence(shop, Number(idParam));
      if (!evidence) return null;
      const body = evidence.change.delivery?.rawBody ?? null;
      let payload = body;
      try {
        if (body) payload = JSON.stringify(JSON.parse(body), null, 2);
      } catch {
        /* show raw */
      }
      const fc = body ? fieldsChanged(body) : null;
      const shopifySays = fc
        ? [...fc.added.map((p) => `added ${p}`), ...fc.updated.map((p) => `updated ${p}`), ...fc.removed.map((p) => `removed ${p}`)]
        : [];
      return { ...evidence, payload, shopifySays };
    },

    async deliveriesPage(shop: string, url: URL) {
      const status = url.searchParams.get("status");
      return { deliveries: await services.changes.deliveries(shop, { status }), status };
    },

    runReconcile(shop: string, gql: GraphQL) {
      return services.reconcile.run(shop, createShopifyCatalog(gql));
    },
  };
}
