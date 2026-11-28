import type {
  ApplyResult,
  FieldChange,
  FieldValues,
  Snapshot,
  StoredState,
  TrackedField,
} from "./types";

/**
 * The one function both paths (Events worker and reconcile) use to turn
 * "what a source says now" into change rows. Pure: no DB, no clock.
 *
 * Rules, in order:
 *  1. A delete always wins, and a deleted entity stays deleted.
 *  2. Never go backwards: an older updatedAt than we hold is stale.
 *  3. Equal updatedAt: compare values. Same → unchanged. Different → apply
 *     (two edits inside one timestamp tick; the later-processed one wins).
 *  4. Only fields the snapshot includes are compared, so a variant payload
 *     can never touch product fields.
 */
export function applyState(
  stored: StoredState | null,
  incoming: Snapshot,
  opts: { baseline?: boolean; now?: Date } = {},
): ApplyResult {
  // 1. Deletes
  if (incoming.deleted) {
    if (stored?.deletedAt) return { outcome: "unchanged", changes: [], next: null };
    const deletedAt = incoming.updatedAt ? new Date(incoming.updatedAt) : (opts.now ?? new Date());
    return {
      outcome: "deleted",
      changes: [{ field: "deleted", oldValue: stored?.fields.title ?? null, newValue: null }],
      next: {
        fields: stored?.fields ?? {},
        sourceUpdatedAt: stored?.sourceUpdatedAt ?? null,
        deletedAt,
      },
    };
  }
  if (stored?.deletedAt) return { outcome: "stale", changes: [], next: null };

  const incomingAt = incoming.updatedAt ? new Date(incoming.updatedAt) : null;

  // First sighting
  if (!stored) {
    const next = { fields: { ...incoming.fields }, sourceUpdatedAt: incomingAt, deletedAt: null };
    if (opts.baseline) return { outcome: "baseline", changes: [], next };
    const changes: FieldChange[] =
      incoming.kind === "product"
        ? [{ field: "created", oldValue: null, newValue: incoming.fields.title ?? null }]
        : // A variant we've never seen: record its values with no "before".
          diff({}, incoming.fields);
    return { outcome: "created", changes, next };
  }

  // 2. Version guard
  const storedAt = stored.sourceUpdatedAt;
  if (incomingAt && storedAt && incomingAt.getTime() < storedAt.getTime()) {
    return { outcome: "stale", changes: [], next: null };
  }

  // 3/4. Diff only the fields this snapshot carries
  const changes = diff(stored.fields, incoming.fields);
  const newerAt =
    incomingAt && (!storedAt || incomingAt.getTime() > storedAt.getTime()) ? incomingAt : storedAt;

  if (changes.length === 0) {
    // Nothing changed, but a newer version still moves the guard forward.
    const moved = newerAt?.getTime() !== storedAt?.getTime();
    return {
      outcome: "unchanged",
      changes: [],
      next: moved ? { ...stored, sourceUpdatedAt: newerAt } : null,
    };
  }

  return {
    outcome: "changed",
    changes,
    next: {
      fields: { ...stored.fields, ...incoming.fields },
      sourceUpdatedAt: newerAt,
      deletedAt: null,
    },
  };
}

function diff(before: FieldValues, after: FieldValues): FieldChange[] {
  const out: FieldChange[] = [];
  for (const key of Object.keys(after) as TrackedField[]) {
    const newValue = after[key] ?? null;
    const oldValue = before[key] ?? null;
    if (newValue !== oldValue) out.push({ field: key, oldValue, newValue });
  }
  return out;
}
