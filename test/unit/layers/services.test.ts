import { describe, expect, it, vi } from "vitest";
import { createInboxService } from "../../../app/services/inbox.service.server";
import { createDeliveryProcessor, MAX_ATTEMPTS } from "../../../app/services/delivery-processor.service.server";
import { createReconcileService, OVERLAP_MS, type Catalog } from "../../../app/services/reconcile.service.server";
import { createChangesService } from "../../../app/services/changes.service.server";
import { createEventsController } from "../../../app/controllers/events.controller.server";
import { silentLogger } from "../../../app/http/logger.server";
import { DuplicateKeyError, isBusy } from "../../../app/repositories/db.server";
import type { IncomingDelivery, Snapshot } from "../../../app/domain/types";
import { memoryStore } from "../../fakes/memory-repos";
import { productBody, variantBody, deliveryHeaders, SECRET } from "../../helpers/deliveries";

const SHOP = "example.myshopify.com";
const P = "gid://shopify/Product/1001";
const delivery = (rawBody: string, handle: string, webhookId = `wh-${Math.random()}`): IncomingDelivery =>
  ({ shop: SHOP, webhookId, handle, action: "update", topic: "Product", triggeredAt: null, rawBody });

function setup() {
  const m = memoryStore();
  const logger = silentLogger;
  return {
    m,
    inbox: createInboxService({ deliveries: m.repos.deliveries, logger }),
    processor: createDeliveryProcessor({ uow: m.uow, deliveries: m.repos.deliveries, logger }),
    reconcile: createReconcileService({ uow: m.uow, runs: m.repos.runs, logger }),
    changes: createChangesService(m.repos),
  };
}

describe("InboxService (fake repository)", () => {
  it("stores once, then counts duplicates", async () => {
    const { inbox, m } = setup();
    const d = delivery("{}", "product_fields", "same");
    expect(await inbox.receive(d)).toMatchObject({ outcome: "stored" });
    expect(await inbox.receive(d)).toMatchObject({ outcome: "duplicate" });
    expect(m.data.deliveries).toHaveLength(1);
    expect(m.data.deliveries[0].duplicateCount).toBe(1);
  });
  it("a lost insert race (DuplicateKeyError) becomes a duplicate, not an error", async () => {
    const deliveries = { findIdByKey: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(7), insert: vi.fn().mockRejectedValue(new DuplicateKeyError("x")), incrementDuplicate: vi.fn() };
    const inbox = createInboxService({ deliveries: deliveries as never, logger: silentLogger });
    expect(await inbox.receive(delivery("{}", "h"))).toEqual({ outcome: "duplicate", deliveryId: 7 });
    expect(deliveries.incrementDuplicate).toHaveBeenCalledWith(7);
  });
});

describe("DeliveryProcessor (fake repositories + fake unit of work)", () => {
  it("applies, then marks an older delivery stale", async () => {
    const { inbox, processor, m } = setup();
    m.startTracking(SHOP);
    await inbox.receive(delivery(productBody({ title: "A", updatedAt: "2026-11-28T12:00:10Z" }, "product_created"), "product_created"));
    await inbox.receive(delivery(productBody({ title: "Old", updatedAt: "2026-11-28T12:00:00Z" }), "product_fields"));
    expect((await processor.drain()).map((r) => r.status)).toEqual(["applied", "stale"]);
    expect(m.data.changes.map((c) => c.field)).toEqual(["created"]);
  });
  it("a throw before commit rolls back every write; the retry applies once", async () => {
    const { inbox, processor, m } = setup();
    m.startTracking(SHOP);
    await inbox.receive(delivery(variantBody({ price: "12.00", updatedAt: "2026-11-28T12:00:10Z" }), "variant_prices"));
    const [first] = await processor.drain({ beforeCommit: () => { throw new Error("boom"); } });
    expect(first.status).toBe("retry");
    expect(m.data.changes).toHaveLength(0);
    expect(m.data.states.size).toBe(0);
    expect(m.data.deliveries[0]).toMatchObject({ status: "pending", attempts: 1, lastError: "boom" });
    await processor.drain();
    expect(m.data.changes).toHaveLength(1);
  });
  it(`gives up after ${MAX_ATTEMPTS} attempts`, async () => {
    const { inbox, processor, m } = setup();
    await inbox.receive(delivery(productBody({ title: "A", updatedAt: "x" }, "product_created"), "product_created"));
    for (let i = 0; i < MAX_ATTEMPTS; i++) await processor.processNext({ beforeCommit: () => { throw new Error("db down"); } });
    expect(m.data.deliveries[0]).toMatchObject({ status: "failed", attempts: MAX_ATTEMPTS });
  });
  it("an unusable payload fails at once with the reason", async () => {
    const { inbox, processor, m } = setup();
    await inbox.receive(delivery(JSON.stringify({ payload_url: "https://x" }), "product_fields"));
    expect((await processor.drain())[0].status).toBe("failed");
    expect(m.data.deliveries[0].lastError).toMatch(/payload_url/);
  });
});

describe("live updates before and after \"Start tracking\"", () => {
  const rename = (title: string, at: string) => delivery(productBody({ title, updatedAt: at }), "product_fields");

  it("before tracking starts, a rename of a product we haven't seen records its state but writes no row", async () => {
    const { inbox, processor, m } = setup();
    await inbox.receive(rename("Tee", "2026-11-28T12:00:10Z"));
    expect((await processor.drain())[0]).toMatchObject({ status: "applied", changes: 0 });
    expect(m.data.changes).toHaveLength(0);
    expect((await m.repos.states.get(SHOP, P))?.fields.title).toBe("Tee");
  });

  it("the quietly stored state is a correct 'before' for the next edit", async () => {
    const { inbox, processor, m } = setup();
    await inbox.receive(rename("Tee", "2026-11-28T12:00:10Z"));
    await processor.drain();
    m.startTracking(SHOP);
    await inbox.receive(rename("Top", "2026-11-28T12:05:00Z"));
    await processor.drain();
    expect(m.data.changes.map((c) => [c.field, c.oldValue, c.newValue])).toEqual([["title", "Tee", "Top"]]);
  });

  it("after tracking starts, an update for an unseen product (its create was missed) is logged as created", async () => {
    const { inbox, processor, m } = setup();
    m.startTracking(SHOP);
    await inbox.receive(rename("Offline Mug", "2026-11-28T12:00:10Z"));
    await processor.drain();
    expect(m.data.changes.map((c) => [c.field, c.newValue])).toEqual([["created", "Offline Mug"]]);
  });

  it("a delete of a product we never saw, before tracking, writes no row", async () => {
    const { inbox, processor, m } = setup();
    await inbox.receive(delivery(JSON.stringify({ topic: "Product", action: "delete", handle: "product_deleted", query_variables: { productId: P } }), "product_deleted"));
    expect((await processor.drain())[0].status).toBe("applied");
    expect(m.data.changes).toHaveLength(0);
  });

  it("tracking is per shop: another shop's baseline doesn't switch it on", async () => {
    const { inbox, processor, m } = setup();
    m.startTracking("other.myshopify.com");
    await inbox.receive(rename("Tee", "2026-11-28T12:00:10Z"));
    await processor.drain();
    expect(m.data.changes).toHaveLength(0);
  });

  it("a baseline over a product stored quietly by an earlier live update writes no row either", async () => {
    const { inbox, processor, reconcile, m } = setup();
    await inbox.receive(rename("Tee", "2026-11-28T12:00:10Z")); // before tracking: stored quietly
    await processor.drain();
    const catalog: Catalog = { async *changedSince() { yield [{ kind: "product", gid: P, productGid: P, updatedAt: "2026-11-28T12:30:00Z", fields: { title: "Top" }, productTitle: "Top" }]; } };
    const r = await reconcile.run(SHOP, catalog, { now: new Date("2026-11-28T13:00:00Z") });
    expect([r.baseline, r.recovered]).toEqual([true, 0]);
    expect(m.data.changes).toHaveLength(0);
    expect((await m.repos.states.get(SHOP, P))?.fields.title).toBe("Top");
  });

  it("a manual --since store check before any baseline logs nothing as created", async () => {
    const { reconcile, m } = setup();
    const catalog: Catalog = { async *changedSince() { yield [{ kind: "product", gid: P, productGid: P, updatedAt: "2026-11-28T13:30:00Z", fields: { title: "Old product" }, productTitle: "Old product" }]; } };
    const r = await reconcile.run(SHOP, catalog, { since: new Date("2026-11-28T00:00:00Z"), now: new Date("2026-11-28T14:00:00Z") });
    expect(r.status).toBe("succeeded");
    expect(m.data.changes).toHaveLength(0);
    expect((await m.repos.states.get(SHOP, P))?.fields.title).toBe("Old product");
  });

  it("a store check still treats an unseen product as new, once a checkpoint exists", async () => {
    const { reconcile, m } = setup();
    const cat = (title: string): Catalog => ({ async *changedSince() { yield [{ kind: "product", gid: P, productGid: P, updatedAt: "2026-11-28T13:30:00Z", fields: { title }, productTitle: title }]; } });
    await reconcile.run(SHOP, { async *changedSince() { yield []; } }, { now: new Date("2026-11-28T13:00:00Z") }); // baseline with nothing in it
    await reconcile.run(SHOP, cat("Made while offline"));
    expect(m.data.changes.map((c) => [c.field, c.source])).toEqual([["created", "reconcile"]]);
  });
});

describe("ReconcileService (fake Catalog)", () => {
  const product = (title: string, updatedAt: string): Snapshot => ({ kind: "product", gid: P, productGid: P, updatedAt, fields: { title }, productTitle: title });
  const catalog = (pages: Snapshot[][], failAt?: number): Catalog & { since: Array<Date | null> } => {
    const since: Array<Date | null> = [];
    return {
      since,
      async *changedSince(s) {
        since.push(s);
        for (let i = 0; i < pages.length; i++) {
          if (i === failAt) throw new Error("network down");
          yield pages[i];
        }
      },
    };
  };

  it("baseline, then one recovered change, then nothing", async () => {
    const { reconcile, m } = setup();
    const a = await reconcile.run(SHOP, catalog([[product("Mug", "2026-11-28T12:00:00Z")]]), { now: new Date("2026-11-28T13:00:00Z") });
    const b = await reconcile.run(SHOP, catalog([[product("Big Mug", "2026-11-28T13:30:00Z")]]));
    const c = await reconcile.run(SHOP, catalog([[product("Big Mug", "2026-11-28T13:30:00Z")]]));
    expect([a.baseline, a.recovered, b.recovered, c.recovered]).toEqual([true, 0, 1, 0]);
    expect(m.data.changes[0]).toMatchObject({ field: "title", source: "reconcile", reconcileRunId: b.runId });
  });
  it("stores the variant title on variant rows only; a later title-only rename adds no row", async () => {
    const { reconcile, m } = setup();
    const V = "gid://shopify/ProductVariant/5";
    const variant = (price: string, title: string, updatedAt: string): Snapshot => ({ kind: "variant", gid: V, productGid: P, updatedAt, fields: { price }, productTitle: "Mug", variantTitle: title });
    await reconcile.run(SHOP, catalog([[variant("1.00", "2 L", "2026-11-28T12:00:00Z")]]), { now: new Date("2026-11-28T13:00:00Z") });
    await reconcile.run(SHOP, catalog([[variant("2.00", "2 L", "2026-11-28T13:30:00Z")]]));
    await reconcile.run(SHOP, catalog([[variant("2.00", "Two litres", "2026-11-28T13:40:00Z")]]));
    expect(m.data.changes).toHaveLength(1);
    expect(m.data.changes[0]).toMatchObject({ field: "price", newValue: "2.00", variantTitle: "2 L" });
  });
  it("asks the catalog for checkpoint − 5 min", async () => {
    const { reconcile } = setup();
    await reconcile.run(SHOP, catalog([[]]), { now: new Date("2026-11-28T13:00:00Z") });
    const cat = catalog([[]]);
    await reconcile.run(SHOP, cat);
    expect(cat.since[0]?.getTime()).toBe(new Date("2026-11-28T13:00:00Z").getTime() - OVERLAP_MS);
  });
  it("a manual --since run never becomes the checkpoint, so it can't hide a gap", async () => {
    const { reconcile, m } = setup();
    await reconcile.run(SHOP, catalog([[]]), { now: new Date("2026-11-30T00:00:00Z") }); // checkpoint: Monday
    const manual = await reconcile.run(SHOP, catalog([[]]), { since: new Date("2026-12-02T00:00:00Z"), now: new Date("2026-12-03T00:00:00Z") });
    expect(manual.status).toBe("succeeded");
    expect(m.data.runs.find((r) => r.id === manual.runId)?.manual).toBe(true);
    expect((await reconcile.lastCheckpoint(SHOP))?.toISOString()).toBe("2026-11-30T00:00:00.000Z");
    const cat = catalog([[]]);
    await reconcile.run(SHOP, cat);
    expect(cat.since[0]?.toISOString()).toBe("2026-11-29T23:55:00.000Z"); // covers Monday onward, not Wednesday
  });
  it("a failed page fails the run and keeps the checkpoint", async () => {
    const { reconcile } = setup();
    await reconcile.run(SHOP, catalog([[]]), { now: new Date("2026-11-28T13:00:00Z") });
    const r = await reconcile.run(SHOP, catalog([[], []], 1), { now: new Date("2026-11-28T14:00:00Z") });
    expect(r.status).toBe("failed");
    expect((await reconcile.lastCheckpoint(SHOP))?.toISOString()).toBe("2026-11-28T13:00:00.000Z");
  });
});

describe("ChangesService (read side)", () => {
  it("ignores unknown filters and bad cursors", async () => {
    const { inbox, processor, changes, m } = setup();
    m.startTracking(SHOP);
    await inbox.receive(delivery(productBody({ title: "A", updatedAt: "2026-11-28T12:00:00Z" }, "product_created"), "product_created"));
    await processor.drain();
    expect(await changes.list(SHOP, { field: "bogus", source: "' OR 1=1", before: -5 })).toHaveLength(1);
    expect(await changes.evidence(SHOP, Number.NaN)).toBeNull();
  });
});

describe("EventsController (middleware + fake inbox)", () => {
  it("200 and one receive() for a valid delivery; 401 and no receive() for a forged one", async () => {
    const inbox = { receive: vi.fn().mockResolvedValue({ outcome: "stored", deliveryId: 1 }) };
    const controller = createEventsController({ inbox, secret: SECRET, logger: silentLogger });
    const body = productBody({ title: "A", updatedAt: "2026-11-28T12:00:00Z" });
    const ok = await controller(new Request("http://x", { method: "POST", headers: deliveryHeaders(body, { handle: "product_fields" }), body }));
    const bad = await controller(new Request("http://x", { method: "POST", headers: deliveryHeaders(body, { handle: "product_fields", secret: "nope" }), body }));
    expect([ok.status, bad.status]).toEqual([200, 401]);
    expect(inbox.receive).toHaveBeenCalledTimes(1);
  });
});

describe("busy database handling", () => {
  it("a busy read of the queue is retried instead of crashing the worker", async () => {
    const m = memoryStore();
    const real = m.repos.deliveries.oldestPending;
    let calls = 0;
    const flaky = { ...m.repos.deliveries, oldestPending: async () => { if (calls++ === 0) throw new Error("SQLITE_BUSY: database is locked"); return real(); } };
    const processor = createDeliveryProcessor({ uow: m.uow, deliveries: flaky, logger: silentLogger });
    expect(await processor.processNext()).toBeNull();
    expect(calls).toBe(2);
  });

  it.each([["P1008"], ["P2034"], ["P2028"]])("Prisma code %s counts as busy; other codes don't", (code) => {
    expect(isBusy({ code })).toBe(true);
    expect(isBusy({ code: "P2002" })).toBe(false);
  });
});
