// Shared shapes for the ingest → apply → change pipeline.

export type EntityKind = "product" | "variant";

/** Tracked fields. Values are normalised strings so diffs are exact. */
export const PRODUCT_FIELDS = ["title", "status", "tags"] as const;
export const VARIANT_FIELDS = ["price", "compareAtPrice"] as const;
export type TrackedField =
  | (typeof PRODUCT_FIELDS)[number]
  | (typeof VARIANT_FIELDS)[number];
export type ChangeField = TrackedField | "created" | "deleted";

export type FieldValues = Partial<Record<TrackedField, string | null>>;

/** What one source (an Events delivery or a reconcile page) says about one entity. */
export interface Snapshot {
  kind: EntityKind;
  gid: string;
  productGid: string;
  /** Shopify's updatedAt for this entity, ISO string. null if the source didn't include it. */
  updatedAt: string | null;
  deleted?: boolean;
  /** Only fields present here are compared. Missing means "this source says nothing". */
  fields: FieldValues;
  /** Display only. Never compared, never advances the version. */
  productTitle?: string | null;
  /** Display only (variants): which variant. Never compared, never creates a change. */
  variantTitle?: string | null;
}

/** What we have stored for one entity. */
export interface StoredState {
  fields: FieldValues;
  sourceUpdatedAt: Date | null;
  deletedAt: Date | null;
}

export interface FieldChange {
  field: ChangeField;
  oldValue: string | null;
  newValue: string | null;
}

export type Outcome =
  | "baseline" // first sighting during a baseline snapshot: store, no change rows
  | "created" // first sighting outside a baseline
  | "changed"
  | "unchanged"
  | "stale" // older than what we hold, or an update after a delete
  | "deleted";

export interface ApplyResult {
  outcome: Outcome;
  changes: FieldChange[];
  /** New state to store, or null to leave stored state untouched. */
  next: StoredState | null;
}

export type ChangeSource = "events" | "reconcile";
export type DeliveryStatus = "pending" | "applied" | "stale" | "failed";

/** A delivery that passed verification, ready to store. Produced by the webhook middleware. */
export interface IncomingDelivery {
  shop: string;
  webhookId: string;
  handle: string;
  action: string | null;
  topic: string | null;
  triggeredAt: string | null;
  rawBody: string;
}

/** Where a change came from: the evidence behind a row. */
export interface Provenance {
  source: ChangeSource;
  deliveryId?: number;
  reconcileRunId?: number;
  baseline?: boolean;
  now?: Date;
}
