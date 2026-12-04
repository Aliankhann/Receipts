/**
 * In-memory repositories implementing the same interfaces as the Prisma ones.
 * The unit of work snapshots the data and restores it if the function throws,
 * so service tests get real transaction semantics with no database.
 */
import type { Change, Delivery, ReconcileRun } from "@prisma/client";
import type { Repositories, UnitOfWork } from "../../app/repositories/index.server";
import { DuplicateKeyError } from "../../app/repositories/db.server";
import type { StoredState } from "../../app/domain/types";

interface Data {
  deliveries: Delivery[];
  states: Map<string, { kind: string; productGid: string; state: StoredState }>;
  changes: Change[];
  runs: ReconcileRun[];
  seq: number;
}

const clone = (d: Data): Data => ({
  deliveries: d.deliveries.map((x) => ({ ...x })),
  states: new Map([...d.states].map(([k, v]) => [k, { ...v, state: { ...v.state, fields: { ...v.state.fields } } }])),
  changes: d.changes.map((x) => ({ ...x })),
  runs: d.runs.map((x) => ({ ...x })),
  seq: d.seq,
});

export function memoryStore(clock: () => Date = () => new Date()) {
  let data: Data = { deliveries: [], states: new Map(), changes: [], runs: [], seq: 0 };
  const id = () => ++data.seq;
  const key = (shop: string, gid: string) => `${shop}|${gid}`;

  const shops: string[] = [];

  const repos: Repositories = {
    deliveries: {
      async findIdByKey(shop, webhookId) {
        return data.deliveries.find((d) => d.shop === shop && d.webhookId === webhookId)?.id ?? null;
      },
      async insert(d) {
        if (data.deliveries.some((x) => x.shop === d.shop && x.webhookId === d.webhookId)) throw new DuplicateKeyError(d.webhookId);
        const row: Delivery = { ...d, id: id(), receivedAt: new Date(), status: "pending", attempts: 0, duplicateCount: 0, lastError: null, processedAt: null };
        data.deliveries.push(row);
        return row.id;
      },
      async incrementDuplicate(i) {
        data.deliveries.find((d) => d.id === i)!.duplicateCount++;
      },
      async oldestPending() {
        return data.deliveries.filter((d) => d.status === "pending").sort((a, b) => a.id - b.id)[0] ?? null;
      },
      async complete(i, status, error = null) {
        Object.assign(data.deliveries.find((d) => d.id === i)!, { status, lastError: error, processedAt: new Date() });
        data.deliveries.find((d) => d.id === i)!.attempts++;
      },
      async recordFailedAttempt(i, attempts, error, giveUp) {
        Object.assign(data.deliveries.find((d) => d.id === i)!, { attempts, lastError: error, ...(giveUp ? { status: "failed" } : {}) });
      },
      async list(shop, { status, take }) {
        return data.deliveries
          .filter((d) => d.shop === shop && (!status || d.status === status))
          .sort((a, b) => b.id - a.id)
          .slice(0, take)
          .map((d) => ({
            id: d.id, webhookId: d.webhookId, handle: d.handle, action: d.action, status: d.status, attempts: d.attempts,
            duplicateCount: d.duplicateCount, lastError: d.lastError, receivedAt: d.receivedAt, processedAt: d.processedAt,
            changeCount: data.changes.filter((c) => c.deliveryId === d.id).length,
          }));
      },
      async stats(shop) {
        const ds = data.deliveries.filter((d) => d.shop === shop);
        return {
          total: ds.length,
          duplicates: ds.reduce((n, d) => n + d.duplicateCount, 0),
          stale: ds.filter((d) => d.status === "stale").length,
          failed: ds.filter((d) => d.status === "failed").length,
          pending: ds.filter((d) => d.status === "pending").length,
        };
      },
    },
    states: {
      async get(shop, gid) {
        const s = data.states.get(key(shop, gid));
        return s ? { ...s.state, fields: { ...s.state.fields } } : null;
      },
      async save(shop, ref, state) {
        data.states.set(key(shop, ref.gid), { kind: ref.kind, productGid: ref.productGid, state: { ...state, fields: { ...state.fields } } });
      },
      async liveProductGids(shop) {
        return [...data.states].filter(([k, v]) => k.startsWith(`${shop}|`) && v.kind === "product" && !v.state.deletedAt).map(([k]) => k.slice(shop.length + 1));
      },
      async titleOf(shop, productGid) {
        return (data.states.get(key(shop, productGid))?.state.fields.title as string | undefined) ?? null;
      },
      async findRow() {
        return null;
      },
    },
    changes: {
      async insertMany(rows) {
        for (const r of rows) data.changes.push({ observedAt: new Date(), ...r, id: id() } as Change);
      },
      async list(shop, { field, source, before, take }) {
        return data.changes
          .filter((c) => c.shop === shop && (!field || c.field === field) && (!source || c.source === source) && (!before || c.id < before))
          .sort((a, b) => b.id - a.id)
          .slice(0, take);
      },
      async findWithEvidence(shop, i) {
        const c = data.changes.find((x) => x.shop === shop && x.id === i);
        if (!c) return null;
        return { ...c, delivery: data.deliveries.find((d) => d.id === c.deliveryId) ?? null, reconcileRun: data.runs.find((r) => r.id === c.reconcileRunId) ?? null };
      },
      async historyFor(shop, gid, exclude, take) {
        return data.changes.filter((c) => c.shop === shop && c.gid === gid && c.id !== exclude).sort((a, b) => b.id - a.id).slice(0, take);
      },
      async countBySource(shop, source) {
        return data.changes.filter((c) => c.shop === shop && c.source === source).length;
      },
    },
    sessions: {
      async installedShops() {
        return [...shops];
      },
    },
    runs: {
      async start(r) {
        const row: ReconcileRun = { ...r, id: id(), startedAt: clock(), finishedAt: null, checked: 0, recovered: 0, status: "running", error: null };
        data.runs.push(row);
        return row.id;
      },
      async finish(i, res) {
        Object.assign(data.runs.find((r) => r.id === i)!, { ...res, error: res.error ?? null, finishedAt: clock() });
      },
      async lastCheckpoint(shop) {
        const ok = data.runs.filter((r) => r.shop === shop && r.status === "succeeded" && !r.manual).sort((a, b) => +b.windowTo - +a.windowTo);
        return ok[0]?.windowTo ?? null;
      },
      async latest(shop) {
        return data.runs.filter((r) => r.shop === shop).sort((a, b) => b.id - a.id)[0] ?? null;
      },
    },
  };

  const uow: UnitOfWork = {
    async run(fn) {
      const before = clone(data);
      try {
        return await fn(repos);
      } catch (err) {
        data = before; // rollback
        throw err;
      }
    },
  };

  /** Same as clicking "Start tracking": a finished baseline run, so live updates for new products are logged. */
  const startTracking = (shop: string) => {
    data.runs.push({ id: id(), shop, baseline: true, manual: false, windowFrom: null, windowTo: new Date("2026-11-01T00:00:00Z"), startedAt: new Date(), finishedAt: new Date(), checked: 0, recovered: 0, status: "succeeded", error: null });
  };

  return { repos, uow, startTracking, shops, get data() { return data; } };
}
