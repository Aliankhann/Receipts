import { applyState } from "../domain/apply-state";
import type { ApplyResult, Provenance, Snapshot } from "../domain/types";
import type { Repositories } from "../repositories/index.server";

/**
 * The one write path for the change log, shared by the Events worker and reconcile.
 * Loads our stored "before", runs the pure applyState rules, then saves state and change rows.
 * Call it inside a unit of work so the read and the writes are atomic.
 *
 * Before the first baseline has finished ("Start tracking" not clicked yet), a live update for a product we
 * haven't seen only records its state. Logging it as "created" would be wrong: it may be an old product that
 * was just renamed. The same goes for a store check run with an explicit window before any baseline. Once a
 * baseline has finished, an unseen product is new (its create may have been missed).
 * Known gap: a product created while the very first baseline is still running gets no "created" row.
 */
export async function recordSnapshot(
  repos: Pick<Repositories, "states" | "changes" | "runs">,
  shop: string,
  snap: Snapshot,
  prov: Provenance,
): Promise<ApplyResult> {
  const stored = await repos.states.get(shop, snap.gid);
  // Only look up the checkpoint when it matters: something we hold no state for, outside a baseline.
  const unseenIsNew = stored || prov.baseline ? true : (await repos.runs.lastCheckpoint(shop)) !== null;
  const result = applyState(stored, snap, { baseline: prov.baseline, now: prov.now, unseenIsNew });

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
