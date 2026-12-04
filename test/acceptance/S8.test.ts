import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type PrismaClient } from "@prisma/client";
import { getEvidence, getHealth, listChanges, listDeliveries, pageChanges, reconcile, drain } from "../helpers/app";
import { DELIVERY_STATUSES, FIELD_FILTERS, SOURCE_FILTERS, formatValue } from "../../app/ui/format";
import { fieldsChanged } from "../../app/domain/payload";
import { freshDb, resetDb, startTracking } from "../helpers/db";
import { SHOP, productBody, variantBody, withHandle } from "../helpers/deliveries";
import { VG, PG, baseStore, fakeApi, noSleep, sender, t } from "./_util";

let db: PrismaClient;
let cleanup: () => Promise<void>;
beforeAll(async () => ({ db, cleanup } = await freshDb("acc-s8")));
afterAll(() => cleanup());
beforeEach(async () => {
  await resetDb(db);
  await startTracking(db, SHOP);
});
const send = (...a: Parameters<ReturnType<typeof sender>>) => sender(db)(...a);
const OTHER = "other.myshopify.com";
const indexSrc = () => readFileSync("app/routes/app._index.tsx", "utf8");
const evidenceSrc = () => readFileSync("app/routes/app.changes.$id.tsx", "utf8");

/** Live updates logged while tracking is on. Then the run is forgotten, so a later store check in a test is a baseline. */
async function seedEvents() {
  await send(productBody({ title: "Mug", updatedAt: t(1) }), "product_created", "e-1");
  await send(productBody({ title: "Mug 2", updatedAt: t(10) }), "product_fields", "e-2");
  await send(productBody({ title: "Mug 2", updatedAt: t(10) }), "product_fields", "e-2"); // dup
  await drain(db);
  await db.reconcileRun.deleteMany();
}

describe("S8 acceptance", () => {
  it("AC-8.1 health on an empty DB is all zeros and Never; it counts deliveries, duplicates, stale, failed, recovered", async () => {
    await db.reconcileRun.deleteMany(); // truly empty: no "Start tracking" yet
    expect(await getHealth(db, SHOP)).toEqual({ deliveries: 0, duplicatesDropped: 0, stale: 0, failed: 0, pending: 0, recovered: 0, lastReconcile: null });
    // UI wiring (route needs Shopify auth, so checked in source): all six tiles and the "Never" fallback.
    const src = indexSrc();
    for (const label of ["Updates received", "Repeats ignored", "Out-of-date updates skipped", "Couldn't process", "Caught by store check", "Last store check"]) expect(src).toContain(`"${label}"`);
    expect(src).toContain('"Never"');
    // populated
    await seedEvents();
    await send(productBody({ title: "Old", updatedAt: t(0) }), "product_fields", "e-3");
    await send("{", "product_fields", "e-4");
    await drain(db);
    const s = baseStore();
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: new Date("2026-11-28T13:00:00Z") });
    s.variants[0].price = "9.00";
    s.variants[0].updatedAt = t(900);
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: new Date("2026-11-28T14:00:00Z") });
    const h = await getHealth(db, SHOP);
    expect(h).toMatchObject({ deliveries: 4, duplicatesDropped: 1, stale: 1, failed: 1, pending: 0, recovered: 1 });
    expect(h.lastReconcile).toMatchObject({ status: "succeeded", baseline: false, recovered: 1 });
  });

  it("AC-8.2 the table lists product, field, before, after, observed time and source, newest first", async () => {
    await seedEvents();
    const s = baseStore();
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: new Date("2026-11-28T13:00:00Z") });
    await db.change.create({ data: { shop: SHOP, gid: VG, productGid: PG, productTitle: "Mug 2", field: "price", oldValue: "1.00", newValue: "2.00", source: "reconcile" } });
    const rows = await listChanges(db, SHOP, {});
    expect(rows.map((r) => r.id)).toEqual([...rows.map((r) => r.id)].sort((a, b) => b - a));
    expect(rows[0]).toMatchObject({ field: "price", source: "reconcile", productTitle: "Mug 2", oldValue: "1.00", newValue: "2.00" });
    expect(rows[0].observedAt).toBeInstanceOf(Date);
    expect(rows.map((r) => r.field)).toEqual(["price", "title", "created"]);
    const src = indexSrc();
    for (const col of ["Product", "Field", "Before", "After", "Noticed", "Source"]) expect(src).toContain(`>${col}<`);
    expect(formatValue("price", "1.00")).toBe("$1.00");
  });

  it("AC-8.3 field and source filters narrow the table; unknown values are ignored", async () => {
    await seedEvents();
    await reconcile(db, SHOP, fakeApi(baseStore()), { ...noSleep, now: new Date("2026-11-28T13:00:00Z") });
    await db.change.create({ data: { shop: SHOP, gid: VG, productGid: PG, field: "price", oldValue: "1.00", newValue: "2.00", source: "reconcile" } });
    expect((await listChanges(db, SHOP, { field: "title" })).map((c) => c.field)).toEqual(["title"]);
    expect((await listChanges(db, SHOP, { source: "reconcile" })).map((c) => c.field)).toEqual(["price"]);
    expect((await listChanges(db, SHOP, { source: "events" })).length).toBe(2);
    expect(await listChanges(db, SHOP, { field: "title", source: "reconcile" })).toEqual([]);
    expect(await listChanges(db, SHOP, { field: "bogus" })).toHaveLength(3);
    expect(await listChanges(db, SHOP, { source: "bogus", field: null })).toHaveLength(3);
    expect(await listChanges(db, SHOP, { field: "' OR 1=1 --" })).toHaveLength(3);
    expect(FIELD_FILTERS).toContain("compareAtPrice");
    expect(SOURCE_FILTERS).toEqual(["events", "reconcile"]);
  });

  it("AC-8.4 empty states: 'No changes yet' with guidance, and 'No changes match these filters'", async () => {
    expect(await listChanges(db, SHOP, {})).toEqual([]);
    await seedEvents();
    expect(await listChanges(db, SHOP, { source: "reconcile" })).toEqual([]);
    const src = indexSrc();
    expect(src).toContain("No changes yet");
    expect(src).toContain("No changes match these filters");
    expect(src).toMatch(/Edit a product's title/);
    expect(src).toMatch(/Try another filter, or clear them/);
  });

  it("AC-8.5 evidence shows delivery id, subscription, received/applied times, attempts, duplicates and payload; reconcile shows run, window and counts", async () => {
    const body = productBody({ title: "Mug", updatedAt: t(1) });
    await send(body, "product_created", "ev-1");
    await send(body, "product_created", "ev-1");
    await drain(db);
    const ch = (await listChanges(db, SHOP, {}))[0];
    const ev = await getEvidence(db, SHOP, ch.id);
    const d = ev!.change.delivery!;
    expect(d).toMatchObject({ webhookId: "ev-1", handle: "product_created", attempts: 1, duplicateCount: 1, status: "applied", rawBody: withHandle(body, "product_created") });
    expect(d.receivedAt).toBeInstanceOf(Date);
    expect(d.processedAt).toBeInstanceOf(Date);
    expect(ev!.change.reconcileRun).toBeNull();

    const s = baseStore();
    await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: new Date("2026-11-28T13:00:00Z") });
    s.variants[0].price = "9.00";
    s.variants[0].updatedAt = t(900);
    const run = await reconcile(db, SHOP, fakeApi(s), { ...noSleep, now: new Date("2026-11-28T14:00:00Z") });
    const rc = (await listChanges(db, SHOP, { source: "reconcile" }))[0];
    const rev = await getEvidence(db, SHOP, rc.id);
    expect(rev!.change.delivery).toBeNull();
    expect(rev!.change.reconcileRun).toMatchObject({ id: run.runId, checked: 2, recovered: 1, status: "succeeded" });
    expect(rev!.change.reconcileRun!.windowFrom?.toISOString()).toBe("2026-11-28T12:55:00.000Z");
    expect(rev!.change.reconcileRun!.windowTo.toISOString()).toBe("2026-11-28T14:00:00.000Z");
    const src = evidenceSrc();
    for (const label of ["Delivery ID", "Subscription", "Received at", "Applied at", "Attempts", "Duplicates dropped", "Window", "Items checked", "Changes recovered"]) expect(src).toContain(`"${label}"`);
  });

  it("AC-8.6 a change from another shop is not returned (route turns null into 404)", async () => {
    await seedEvents();
    const ch = (await listChanges(db, SHOP, {}))[0];
    expect(await getEvidence(db, OTHER, ch.id)).toBeNull();
    expect(await listChanges(db, OTHER, {})).toEqual([]);
    expect(await getEvidence(db, SHOP, 999999)).toBeNull();
    expect(evidenceSrc()).toMatch(/if \(!page\) throw new Response\("Change not found", \{ status: 404 \}\)/);
  });
});

describe("S8 wording pass", () => {
  it("AC-8.5 technical evidence labels and the stored payload stay inside the collapsed Technical details section", () => {
    const src = evidenceSrc();
    const start = src.indexOf("<details>");
    const end = src.indexOf("</details>");
    expect(start).toBeGreaterThan(-1);
    expect(src.slice(start, end)).toContain("Technical details");
    const inside = src.slice(start, end);
    for (const t of ["rows.map", "Stored payload", "{payload}"]) expect(inside).toContain(t);
  });

  it("AC-8.1 all six health tiles are rendered from one list, each with a value and help line", () => {
    const src = indexSrc();
    expect(src).toMatch(/stats\.map\(\(\[label, value, help, href\]\)/);
    expect(src.match(/^\s+\["[^"]+", (health\.\w+|last \?)/gm)).toHaveLength(6);
  });
});

describe("S8 break", () => {
  it("shop isolation: health, list and evidence history never leak another shop's rows", async () => {
    await seedEvents();
    await startTracking(db, OTHER);
    await send(productBody({ title: "Theirs", updatedAt: t(1) }), "product_created", "o-1", { "shopify-shop-domain": OTHER });
    await drain(db);
    expect((await getHealth(db, OTHER)).deliveries).toBe(1);
    expect((await getHealth(db, SHOP)).deliveries).toBe(2);
    expect((await listChanges(db, OTHER, {})).map((c) => c.newValue)).toEqual(["Theirs"]);
    const mine = (await listChanges(db, SHOP, { field: "title" }))[0];
    const ev = await getEvidence(db, SHOP, mine.id);
    expect(ev!.history.every((h) => h.shop === SHOP)).toBe(true);
  });

  it("evidence history for a variant never includes another entity's changes", async () => {
    await seedEvents();
    await db.entityState.create({ data: { shop: SHOP, gid: VG, kind: "variant", productGid: PG, data: JSON.stringify({ price: "10.00", compareAtPrice: null }), sourceUpdatedAt: new Date(t(0)) } });
    await send(variantBody({ price: "11.00", updatedAt: t(20) }), "variant_prices", "v-1");
    await drain(db);
    const price = (await listChanges(db, SHOP, { field: "price" }))[0];
    const ev = await getEvidence(db, SHOP, price.id);
    expect(ev!.history).toEqual([]);
  });

  it("negative, zero and out-of-range evidence ids give null (404), not an error", async () => {
    for (const id of [-1, 0, 2 ** 31, Number.MAX_SAFE_INTEGER]) expect(await getEvidence(db, SHOP, id)).toBeNull();
  });

  // FIXED (was BUG F2): /app/changes/abc -> Number("abc") = NaN -> Prisma validation error (HTTP 500) instead of 404.
  it("a non-numeric evidence id (NaN from Number('abc')) gives null (404), not a thrown error", async () => {
    expect(await getEvidence(db, SHOP, Number("abc"))).toBeNull();
  });

  it("list is capped (take) and stays newest first with more than 100 rows", async () => {
    await db.change.createMany({ data: Array.from({ length: 130 }, (_, i) => ({ shop: SHOP, gid: PG, productGid: PG, field: "title", oldValue: `${i}`, newValue: `${i + 1}`, source: "events" })) });
    const rows = await listChanges(db, SHOP, {});
    expect(rows).toHaveLength(100);
    expect(rows[0].newValue).toBe("130");
  });

  it("a payload with script tags is stored verbatim as data and exposed only as text (no raw HTML rendering in the route)", async () => {
    await send(productBody({ title: "<script>alert(1)</script>", updatedAt: t(1) }), "product_created", "xss");
    await drain(db);
    expect((await listChanges(db, SHOP, {}))[0].newValue).toBe("<script>alert(1)</script>");
    expect(indexSrc() + evidenceSrc()).not.toMatch(/dangerouslySetInnerHTML/);
  });

  it("health stale/failed counts are not inflated by duplicates of a failed delivery", async () => {
    await send("{", "product_fields", "bad");
    await send("{", "product_fields", "bad");
    await drain(db);
    expect(await getHealth(db, SHOP)).toMatchObject({ deliveries: 1, failed: 1, duplicatesDropped: 1 });
  });

  it("health shows pending deliveries before the worker runs", async () => {
    await send(productBody({ updatedAt: t(1) }), "product_created", "p1");
    expect((await getHealth(db, SHOP)).pending).toBe(1);
  });
});

describe("S8 additions", () => {
  const seedRows = (n: number, field = "title", source = "events", shop = SHOP) =>
    db.change.createMany({ data: Array.from({ length: n }, (_, i) => ({ shop, gid: PG, productGid: PG, field, oldValue: `${i}`, newValue: `${i + 1}`, source })) });

  it("paging: walking nextBefore with a filter visits every matching row once, newest first, never other rows", async () => {
    await seedRows(7, "title", "events");
    await seedRows(6, "price", "reconcile");
    await seedRows(5, "title", "reconcile");
    await seedRows(4, "title", "events", OTHER);
    const seen: number[] = [];
    let before: number | null = null;
    for (let i = 0; i < 10; i++) {
      const pg: Awaited<ReturnType<typeof pageChanges>> = await pageChanges(db, SHOP, { field: "title", source: "reconcile", before }, 2);
      expect(pg.rows.length).toBeLessThanOrEqual(2);
      for (const r of pg.rows) expect(r).toMatchObject({ shop: SHOP, field: "title", source: "reconcile" });
      seen.push(...pg.rows.map((r) => r.id));
      if (pg.nextBefore === null) break;
      before = pg.nextBefore;
    }
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect(seen).toEqual([...seen].sort((a, b) => b - a));
  });

  it("paging: exact page size has no next cursor; one more row does; empty gives none", async () => {
    expect(await pageChanges(db, SHOP, {}, 3)).toEqual({ rows: [], nextBefore: null });
    await seedRows(3);
    expect((await pageChanges(db, SHOP, {}, 3)).nextBefore).toBeNull();
    await seedRows(1);
    const pg = await pageChanges(db, SHOP, {}, 3);
    expect(pg.rows).toHaveLength(3);
    expect(pg.nextBefore).toBe(pg.rows[2].id);
    const next = await pageChanges(db, SHOP, {}, 3);
    expect(next.rows[0].id).toBe(pg.rows[0].id);
    const last = await pageChanges(db, SHOP, { before: pg.nextBefore }, 3);
    expect(last.rows).toHaveLength(1);
    expect(last.nextBefore).toBeNull();
  });

  it("paging: default page size is 50 with a cursor when there are more", async () => {
    await seedRows(51);
    const pg = await pageChanges(db, SHOP, {});
    expect(pg.rows).toHaveLength(50);
    expect(pg.nextBefore).not.toBeNull();
  });

  it("paging: tampered cursors (0, negative, huge, NaN, fraction, Infinity, string) never error, never leak, and fall back to the newest page", async () => {
    await seedRows(5);
    await seedRows(3, "title", "events", OTHER);
    const newest = (await pageChanges(db, SHOP, {}, 50)).rows.map((r) => r.id);
    for (const bad of [0, -1, -999999, Number.MAX_SAFE_INTEGER + 2, 2 ** 53, 1e30, NaN, Infinity, -Infinity, 2.5, "abc" as unknown as number, "1; DROP TABLE Change" as unknown as number, null, undefined]) {
      const pg = await pageChanges(db, SHOP, { before: bad as number | null }, 50);
      expect(pg.rows.map((r) => r.id)).toEqual(newest);
      expect(pg.rows.every((r) => r.shop === SHOP)).toBe(true);
    }
    // a valid but huge-in-range cursor returns everything older (all of them), a cursor of 1 returns nothing
    expect((await pageChanges(db, SHOP, { before: Number.MAX_SAFE_INTEGER }, 50)).rows.map((r) => r.id)).toEqual(newest);
    expect((await pageChanges(db, SHOP, { before: 1 }, 50)).rows).toEqual([]);
  });

  it("paging: a cursor taken from another shop's row cannot expose that shop's rows", async () => {
    await seedRows(3);
    await seedRows(3, "title", "events", OTHER);
    const theirs = (await pageChanges(db, OTHER, {}, 50)).rows[0].id;
    const pg = await pageChanges(db, SHOP, { before: theirs }, 50);
    expect(pg.rows.every((r) => r.shop === SHOP)).toBe(true);
  });

  it("paging: Number('') and Number('abc') as the route computes them (|| null) are treated as no cursor", async () => {
    await seedRows(2);
    for (const raw of ["", "abc", "0", "NaN"]) {
      const before = Number(raw) || null;
      expect((await pageChanges(db, SHOP, { before }, 50)).rows).toHaveLength(2);
    }
  });

  it("deliveries: status filter returns only that status, newest first, with change counts", async () => {
    await seedEvents(); // 2 applied (one duplicated)
    await send(productBody({ title: "Old", updatedAt: t(0) }), "product_fields", "s-1");
    await send("{", "product_fields", "f-1");
    await drain(db);
    await send(productBody({ title: "Pending", updatedAt: t(50) }), "product_fields", "p-1");
    const all = await listDeliveries(db, SHOP, {});
    expect(all).toHaveLength(5);
    expect(all.map((d) => d.id)).toEqual([...all.map((d) => d.id)].sort((a, b) => b - a));
    for (const st of DELIVERY_STATUSES) {
      const rows = await listDeliveries(db, SHOP, { status: st });
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.status === st)).toBe(true);
    }
    const failed = await listDeliveries(db, SHOP, { status: "failed" });
    expect(failed[0].lastError).toBeTruthy();
    expect(failed[0].changeCount).toBe(0);
    expect((await listDeliveries(db, SHOP, { status: "stale" }))[0].changeCount).toBe(0);
    const applied = await listDeliveries(db, SHOP, { status: "applied" });
    expect(applied.reduce((n, d) => n + d.changeCount, 0)).toBeGreaterThan(0);
    expect((await listDeliveries(db, SHOP, { status: "applied" })).find((d) => d.webhookId === "e-2")!.duplicateCount).toBe(1);
  });

  it("deliveries: unknown or hostile status is ignored (all rows), other shops never appear, rawBody is not selected", async () => {
    await seedEvents();
    await send(productBody({ updatedAt: t(1) }), "product_created", "o-1", { "shopify-shop-domain": OTHER });
    for (const bad of ["bogus", "", "APPLIED", "applied' OR '1'='1", null, undefined, "__proto__", "constructor"]) {
      const rows = await listDeliveries(db, SHOP, { status: bad });
      expect(rows).toHaveLength(2);
    }
    expect(await listDeliveries(db, OTHER, { status: "applied" })).toEqual([]);
    expect(await listDeliveries(db, OTHER, { status: "pending" })).toHaveLength(1);
    expect(Object.keys((await listDeliveries(db, SHOP, {}))[0])).not.toContain("rawBody");
  });

  it("deliveries: take caps the list and an empty DB gives []", async () => {
    expect(await listDeliveries(db, SHOP, {})).toEqual([]);
    await db.delivery.createMany({ data: Array.from({ length: 120 }, (_, i) => ({ shop: SHOP, webhookId: `w${i}`, handle: "product_fields", action: "update", rawBody: "{}", status: "applied" })) as never });
    expect(await listDeliveries(db, SHOP, {})).toHaveLength(100);
    expect(await listDeliveries(db, SHOP, { take: 5 })).toHaveLength(5);
  });

  it("fieldsChanged: well-formed lists are returned as-is", () => {
    expect(fieldsChanged(JSON.stringify({ fields_changed: { added: ["a"], updated: ["title", "tags"], removed: ["b"] } }))).toEqual({ added: ["a"], updated: ["title", "tags"], removed: ["b"] });
  });

  it("fieldsChanged: odd bodies give empty lists and never throw", () => {
    const empty = { added: [], updated: [], removed: [] };
    for (const body of ["", "{", "null", "[]", "42", '"str"', "true", "{}", '{"fields_changed":null}', '{"fields_changed":"title"}', '{"fields_changed":[]}', '{"fields_changed":5}', '{"fields_changed":{}}', '{"fields_changed":{"updated":null}}', '{"fields_changed":{"updated":"title"}}', '{"fields_changed":{"updated":{"0":"x"}}}', "\u0000", "{\"fields_changed\":{\"added\":[]}}"]) {
      expect(() => fieldsChanged(body)).not.toThrow();
      expect(fieldsChanged(body)).toEqual(empty);
    }
  });

  it("fieldsChanged: non-string list items are stringified (no objects leak, no throw) and unknown keys are ignored", () => {
    const r = fieldsChanged(JSON.stringify({ fields_changed: { updated: [1, null, true, "x", { a: 1 }, ["n"]], other: ["z"], __proto__: ["p"] } }));
    expect(r.added).toEqual([]);
    expect(r.removed).toEqual([]);
    expect(r.updated.every((x) => typeof x === "string")).toBe(true);
    expect(r.updated).toContain("x");
    expect(Object.keys(r).sort()).toEqual(["added", "removed", "updated"]);
  });

  it("fieldsChanged: a 100k-item list does not throw", () => {
    const body = JSON.stringify({ fields_changed: { updated: Array.from({ length: 100000 }, (_, i) => `f${i}`) } });
    expect(fieldsChanged(body).updated).toHaveLength(100000);
  });
});
