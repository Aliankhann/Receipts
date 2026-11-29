import { applyState } from "../domain/apply-state";
import type { ApplyResult, Provenance, Snapshot } from "../domain/types";
import type { Repositories } from "../repositories/index.server";

/**
 * The one write path for the change log, shared by the Events worker and reconcile.
 * Loads our stored "before", runs the pure applyState rules, then saves state and change rows.
 * Call it inside a unit of work so the read and the writes are atomic.
 */
export async function recordSnapshot(
  repos: Pick<Repositories, "states" | "changes">,
  shop: string,
  snap: Snapshot,
  prov: Provenance,
): Promise<ApplyResult> {
  const stored = await repos.states.get(shop, snap.gid);
  const result = applyState(stored, snap, { baseline: prov.baseline, now: prov.now });

  if (result.next) {
    await repos.states.save(shop, { gid: snap.gid, kind: snap.kind, productGid: snap.productGid }, result.next);
  }
  if (result.changes.length) {
    const productTitle = snap.productTitle ?? (await repos.states.titleOf(shop, snap.productGid));
    await repos.changes.insertMany(
      result.changes.map((c) => ({
        shop,
        gid: snap.gid,
        productGid: snap.productGid,
        productTitle,
        variantTitle: snap.kind === "variant" ? (snap.variantTitle ?? null) : null,
        field: c.field,
        oldValue: c.oldValue,
        newValue: c.newValue,
        source: prov.source,
        deliveryId: prov.deliveryId ?? null,
        reconcileRunId: prov.reconcileRunId ?? null,
        ...(prov.now ? { observedAt: prov.now } : {}),
      })),
    );
  }
  return result;
}
