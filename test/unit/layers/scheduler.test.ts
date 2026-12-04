import { describe, expect, it, vi } from "vitest";
import { createReconcileService, type Catalog } from "../../../app/services/reconcile.service.server";
import { createStoreCheckScheduler, parseEveryMinutes } from "../../../app/services/store-check-scheduler.service.server";
import { silentLogger } from "../../../app/http/logger.server";
import { memoryStore } from "../../fakes/memory-repos";

const MIN = 60_000;
const A = "a.myshopify.com";
const B = "b.myshopify.com";
const empty: Catalog = { async *changedSince() { yield []; }, async *listProductIds() { yield []; }, async existing() { return new Set(); } };

/** A clock the test moves, a memory store, a real ReconcileService, and a scheduler that checks every 15 minutes. */
function setup(opts: { catalogFor?: (shop: string) => Promise<Catalog>; everyMs?: number; checkTimeoutMs?: number } = {}) {
  let t = new Date("2026-12-01T12:00:00Z").getTime();
  const now = () => new Date(t);
  const m = memoryStore(now); // run times come from the same clock the scheduler reads
  const reconcile = createReconcileService({ uow: m.uow, runs: m.repos.runs, states: m.repos.states, logger: silentLogger });
  const run = vi.spyOn(reconcile, "run");
  const catalogFor = vi.fn(opts.catalogFor ?? (async () => empty));
  const scheduler = createStoreCheckScheduler({ reconcile, runs: m.repos.runs, installedShops: async () => [...m.shops], catalogFor, logger: silentLogger, everyMs: opts.everyMs ?? 15 * MIN, checkTimeoutMs: opts.checkTimeoutMs, now });
  return { m, scheduler, run, catalogFor, advance: (ms: number) => (t += ms), now, reconcile };
}

/** Tracking started: a finished baseline at the clock's current time. */
async function track(ctx: ReturnType<typeof setup>, shop: string) {
  await ctx.reconcile.run(shop, empty, { now: ctx.now() });
}

describe("StoreCheckScheduler", () => {
  it("never starts tracking for a shop: no baseline yet means skipped", async () => {
    const ctx = setup();
    ctx.m.shops.push(A);
    const r = await ctx.scheduler.tick();
    expect(r.skipped).toEqual([{ shop: A, reason: "tracking not started" }]);
    expect(ctx.run).not.toHaveBeenCalled();
    expect(ctx.catalogFor).not.toHaveBeenCalled();
  });

  it("checks a tracked shop once it's due, not before", async () => {
    const ctx = setup();
    ctx.m.shops.push(A);
    await track(ctx, A);
    ctx.run.mockClear();
    ctx.advance(14 * MIN);
    expect((await ctx.scheduler.tick()).skipped).toEqual([{ shop: A, reason: "checked recently" }]);
    ctx.advance(1 * MIN + 1);
    const r = await ctx.scheduler.tick();
    expect(r.checked).toEqual([A]);
    expect(ctx.run).toHaveBeenCalledTimes(1);
    expect((await ctx.scheduler.tick()).skipped).toEqual([{ shop: A, reason: "checked recently" }]); // and not again straight away
  });

  it("a check from the button counts: the schedule doesn't repeat it", async () => {
    const ctx = setup();
    ctx.m.shops.push(A);
    await track(ctx, A);
    ctx.advance(20 * MIN);
    await ctx.reconcile.run(A, empty, { now: ctx.now() }); // someone clicked "Check store now"
    ctx.run.mockClear();
    ctx.advance(5 * MIN);
    expect((await ctx.scheduler.tick()).skipped).toEqual([{ shop: A, reason: "checked recently" }]);
    expect(ctx.run).not.toHaveBeenCalled();
  });

  it("a check that is still running is left alone; one that never finished counts as an attempt and is retried after the interval", async () => {
    const ctx = setup();
    ctx.m.shops.push(A);
    await track(ctx, A);
    ctx.advance(20 * MIN);
    const id = await ctx.m.repos.runs.start({ shop: A, baseline: false, manual: false, windowFrom: null, windowTo: ctx.now() }); // never finished
    ctx.m.data.runs.find((r) => r.id === id)!.startedAt = ctx.now();
    ctx.advance(5 * MIN);
    expect((await ctx.scheduler.tick()).skipped).toEqual([{ shop: A, reason: "check in progress" }]);
    ctx.advance(6 * MIN); // 11 minutes with no finish: no longer "in progress", but it was an attempt, so wait out the interval
    expect((await ctx.scheduler.tick()).skipped).toEqual([{ shop: A, reason: "checked recently" }]);
    ctx.advance(5 * MIN); // 16 minutes since it started
    expect((await ctx.scheduler.tick()).checked).toEqual([A]);
  });

  it("one shop failing doesn't stop the others", async () => {
    const ctx = setup({ catalogFor: async (shop) => { if (shop === A) throw new Error("no usable session"); return empty; } });
    ctx.m.shops.push(A, B);
    await track(ctx, A);
    await track(ctx, B);
    ctx.advance(16 * MIN);
    const r = await ctx.scheduler.tick();
    expect(r.checked).toEqual([B]);
    expect(r.failed).toEqual([{ shop: A, error: "no usable session" }]);
  });

  it("a store check that itself fails is reported as failed, and not retried in a tight loop", async () => {
    const down: Catalog = { ...empty, changedSince: () => ({ [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new Error("api down")) }) }) };
    const ctx = setup({ catalogFor: async () => down });
    ctx.m.shops.push(A);
    await track(ctx, A);
    ctx.advance(16 * MIN);
    expect((await ctx.scheduler.tick()).failed).toEqual([{ shop: A, error: "api down" }]);
    ctx.advance(1 * MIN);
    expect((await ctx.scheduler.tick()).skipped).toEqual([{ shop: A, reason: "checked recently" }]);
    ctx.advance(15 * MIN);
    expect((await ctx.scheduler.tick()).failed).toHaveLength(1); // tries again after the interval
  });

  it("checks each shop on its own clock: another shop's check doesn't affect it", async () => {
    const ctx = setup();
    ctx.m.shops.push(A, B);
    await track(ctx, A);
    ctx.advance(20 * MIN);
    await track(ctx, B); // B was checked just now, A is overdue
    const r = await ctx.scheduler.tick();
    expect(r.checked).toEqual([A]);
    expect(r.skipped).toEqual([{ shop: B, reason: "checked recently" }]);
  });

  it("never throws, even if listing the shops fails", async () => {
    const m = memoryStore();
    const reconcile = createReconcileService({ uow: m.uow, runs: m.repos.runs, states: m.repos.states, logger: silentLogger });
    const s = createStoreCheckScheduler({ reconcile, runs: m.repos.runs, installedShops: async () => { throw new Error("db down"); }, catalogFor: async () => empty, logger: silentLogger });
    expect(await s.tick()).toEqual({ checked: [], skipped: [], failed: [] });
  });

  it("finds what nobody told us: a scheduled check recovers a rename and a delete", async () => {
    const P1 = "gid://shopify/Product/1";
    const P2 = "gid://shopify/Product/2";
    const snap = (gid: string, title: string, at: string) => ({ kind: "product" as const, gid, productGid: gid, updatedAt: at, fields: { title }, productTitle: title });
    let store = [snap(P1, "Mug", "2026-12-01T11:00:00Z"), snap(P2, "Cup", "2026-12-01T11:00:00Z")];
    const catalog = (): Catalog => ({
      async *changedSince() { yield store; },
      async *listProductIds() { yield store.map((s) => s.gid); },
      async existing(ids) { return new Set(ids.filter((id) => store.some((s) => s.gid === id))); },
    });
    const ctx = setup({ catalogFor: async () => catalog() });
    ctx.m.shops.push(A);
    await ctx.reconcile.run(A, catalog(), { now: ctx.now() }); // baseline: Mug, Cup
    store = [snap(P1, "Big Mug", "2026-12-01T12:10:00Z")]; // Mug renamed, Cup deleted, and no update reached us
    ctx.advance(16 * MIN);
    const r = await ctx.scheduler.tick();
    expect(r.checked).toEqual([A]);
    expect(ctx.m.data.changes.map((c) => [c.field, c.source])).toEqual([["title", "reconcile"], ["deleted", "reconcile"]]);
  });
});

describe("StoreCheckScheduler hardening", () => {
  it("a shop whose Admin API client can't be built is not retried every tick (it leaves no run behind)", async () => {
    let calls = 0;
    const ctx = setup({ catalogFor: async () => { calls++; throw new Error("session revoked"); } });
    ctx.m.shops.push(A);
    await track(ctx, A);
    ctx.advance(16 * MIN);
    expect((await ctx.scheduler.tick()).failed).toEqual([{ shop: A, error: "session revoked" }]);
    for (let i = 0; i < 5; i++) {
      ctx.advance(1 * MIN);
      expect((await ctx.scheduler.tick()).skipped).toEqual([{ shop: A, reason: "tried recently" }]);
    }
    expect(calls).toBe(1);
    ctx.advance(10 * MIN); // 15+ minutes after the attempt
    await ctx.scheduler.tick();
    expect(calls).toBe(2);
  });

  it("a hung store check is given up on after the timeout, and the other shops still get checked", async () => {
    const never = new Promise<Catalog>(() => {});
    const ctx = setup({ checkTimeoutMs: 30, catalogFor: (shop) => (shop === A ? never : Promise.resolve(empty)) });
    ctx.m.shops.push(A, B);
    await track(ctx, A);
    await track(ctx, B);
    ctx.advance(16 * MIN);
    const r = await ctx.scheduler.tick();
    expect(r.failed).toEqual([{ shop: A, error: "store check timed out after 0 s" }]);
    expect(r.checked).toEqual([B]);
  });

  it("passes its own clock to the check, so the checkpoint lines up with the schedule", async () => {
    const ctx = setup();
    ctx.m.shops.push(A);
    await track(ctx, A);
    ctx.advance(16 * MIN);
    ctx.run.mockClear();
    await ctx.scheduler.tick();
    expect(ctx.run).toHaveBeenCalledWith(A, expect.anything(), { now: ctx.now() });
    expect((await ctx.reconcile.lastCheckpoint(A))?.toISOString()).toBe(ctx.now().toISOString());
  });

  it("a run stamped in the future (the clock stepped back) never blocks a shop", async () => {
    const ctx = setup();
    ctx.m.shops.push(A);
    await track(ctx, A);
    ctx.advance(20 * MIN);
    const id = await ctx.m.repos.runs.start({ shop: A, baseline: false, manual: false, windowFrom: null, windowTo: ctx.now() });
    ctx.m.data.runs.find((r) => r.id === id)!.startedAt = new Date(ctx.now().getTime() + 3 * 60 * MIN); // 3 hours ahead, still "running"
    expect((await ctx.scheduler.tick()).checked).toEqual([A]);
  });
});

describe("parseEveryMinutes (STORE_CHECK_MINUTES)", () => {
  it("unset or empty: the default, no warning", () => {
    expect(parseEveryMinutes(undefined)).toEqual({ minutes: 15 });
    expect(parseEveryMinutes("")).toEqual({ minutes: 15 });
    expect(parseEveryMinutes("  ")).toEqual({ minutes: 15 });
  });
  it("0 means off; a positive number is minutes", () => {
    expect(parseEveryMinutes("0")).toEqual({ minutes: 0 });
    expect(parseEveryMinutes("5")).toEqual({ minutes: 5 });
    expect(parseEveryMinutes("0.5")).toEqual({ minutes: 0.5 });
    expect(parseEveryMinutes("1440")).toEqual({ minutes: 1440 });
  });
  it.each(["abc", "-5", "15m", "NaN", "Infinity"])("%s is a typo: back to the default, with a warning, never silently off", (raw) => {
    const r = parseEveryMinutes(raw);
    expect(r.minutes).toBe(15);
    expect(r.warning).toContain(`"${raw}"`);
  });
});

describe("ReconcileService won't start on top of a running check", () => {
  const setupRun = () => {
    let t = new Date("2026-12-01T12:00:00Z").getTime();
    const m = memoryStore(() => new Date(t));
    const reconcile = createReconcileService({ uow: m.uow, runs: m.repos.runs, states: m.repos.states, logger: silentLogger });
    return { m, reconcile, advance: (ms: number) => (t += ms), now: () => new Date(t) };
  };

  it("refuses while another check started under 10 minutes ago is still running, and writes no new run", async () => {
    const { m, reconcile, now } = setupRun();
    const id = await m.repos.runs.start({ shop: A, baseline: false, manual: false, windowFrom: null, windowTo: now() });
    const r = await reconcile.run(A, empty, { now: now() });
    expect(r).toMatchObject({ status: "failed", runId: id, error: "A store check is already running. Try again in a few minutes." });
    expect(m.data.runs).toHaveLength(1);
  });

  it("goes ahead once the running one looks crashed (over 10 minutes), or is dated in the future", async () => {
    const { m, reconcile, advance, now } = setupRun();
    await m.repos.runs.start({ shop: A, baseline: false, manual: false, windowFrom: null, windowTo: now() });
    advance(11 * MIN);
    expect((await reconcile.run(A, empty, { now: now() })).status).toBe("succeeded");
    const id = await m.repos.runs.start({ shop: B, baseline: false, manual: false, windowFrom: null, windowTo: now() });
    m.data.runs.find((x) => x.id === id)!.startedAt = new Date(now().getTime() + 60 * MIN);
    expect((await reconcile.run(B, empty, { now: now() })).status).toBe("succeeded");
  });

  it("only blocks the same shop", async () => {
    const { m, reconcile, now } = setupRun();
    await m.repos.runs.start({ shop: A, baseline: false, manual: false, windowFrom: null, windowTo: now() });
    expect((await reconcile.run(B, empty, { now: now() })).status).toBe("succeeded");
  });
});

