import { describe, expect, it, vi } from "vitest";
import { verifyWebhook, withVerifiedWebhook } from "../../../app/http/verify-webhook.server";
import { createLogger } from "../../../app/http/logger.server";
import { signBody } from "../../../app/http/hmac.server";

const SECRET = "s3cret";
const body = JSON.stringify({ topic: "Product", data: { product: { id: "gid://shopify/Product/1" } } });
function req(opts: { body?: string; sig?: string | null; headers?: Record<string, string>; method?: string; classic?: boolean } = {}) {
  const b = opts.body ?? body;
  const p = opts.classic ? "x-shopify-" : "shopify-";
  const h = new Headers({ [`${p}shop-domain`]: "example.myshopify.com", [`${p}webhook-id`]: "wh-1", [`${p}handle`]: "product_fields", ...opts.headers });
  if (opts.sig !== null) h.set(`${p}hmac-sha256`, opts.sig ?? signBody(b, SECRET));
  return new Request("http://x/events/products", { method: opts.method ?? "POST", headers: h, ...(opts.method === "GET" ? {} : { body: b }) });
}

describe("verifyWebhook (middleware, pure)", () => {
  it("accepts a correctly signed delivery and maps headers", async () => {
    const r = await verifyWebhook(req({ headers: { "shopify-action": "update", "shopify-triggered-at": "2026-11-28T00:00:00Z" } }), SECRET);
    expect(r).toEqual({
      ok: true,
      delivery: { shop: "example.myshopify.com", webhookId: "wh-1", handle: "product_fields", action: "update", topic: null, triggeredAt: "2026-11-28T00:00:00Z", rawBody: body },
    });
  });
  it("accepts classic X-Shopify-* header names", async () => {
    expect((await verifyWebhook(req({ classic: true }), SECRET)).ok).toBe(true);
  });
  it.each([
    ["wrong signature", { sig: signBody(body, "other") }, 401],
    ["missing signature", { sig: null }, 401],
    ["tampered body", { body: body + " ", sig: signBody(body, SECRET) }, 401],
  ])("%s → %i", async (_n, o, status) => {
    expect(await verifyWebhook(req(o), SECRET)).toMatchObject({ ok: false, status });
  });
  it("valid signature but missing webhook-id → 400", async () => {
    const r = req();
    r.headers.delete("shopify-webhook-id");
    expect(await verifyWebhook(r, SECRET)).toMatchObject({ ok: false, status: 400 });
  });
  it("GET → 405", async () => {
    expect(await verifyWebhook(req({ method: "GET" }), SECRET)).toMatchObject({ ok: false, status: 405 });
  });
  it("empty secret never verifies", async () => {
    expect((await verifyWebhook(req({ sig: signBody(body, "") }), "")).ok).toBe(false);
  });
});

describe("withVerifiedWebhook", () => {
  it("rejects without calling the handler, and logs no secrets", async () => {
    const lines: string[] = [];
    const logger = createLogger({}, { write: (l) => lines.push(l) });
    const handler = vi.fn(async () => new Response(null, { status: 200 }));
    const res = await withVerifiedWebhook({ secret: SECRET, logger }, handler)(req({ sig: "bad" }));
    expect(res.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
    expect(JSON.parse(lines[0])).toMatchObject({ level: "warn", event: "webhook.rejected", status: 401, webhookId: "wh-1" });
    expect(lines[0]).not.toContain("bad");
  });
  it("passes the verified delivery to the handler and returns its response", async () => {
    const handler = vi.fn(async () => new Response(null, { status: 200 }));
    const res = await withVerifiedWebhook({ secret: SECRET, logger: createLogger({}, { level: "silent" }) }, handler)(req());
    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ webhookId: "wh-1", rawBody: body }));
  });
});

describe("logger", () => {
  it("redacts secret-looking keys, respects level, merges child fields", () => {
    const lines: string[] = [];
    const log = createLogger({ app: "t" }, { level: "warn", write: (l) => lines.push(l) }).child({ route: "r" });
    log.info("ignored");
    log.warn("x", { apiSecret: "v", accessToken: "v", hmac: "v", shop: "s" });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ event: "x", app: "t", route: "r", apiSecret: "[redacted]", accessToken: "[redacted]", hmac: "[redacted]", shop: "s" });
  });
});

describe("body size cap", () => {
  it("refuses a declared length over 1 MB with 413 before reading the body", async () => {
    const r = req({ headers: { "content-length": String(1024 * 1024 + 1) } });
    expect(await verifyWebhook(r, SECRET)).toMatchObject({ ok: false, status: 413 });
  });
  it("refuses a body that is over 1 MB even if the length header is missing or wrong", async () => {
    const big = "x".repeat(1024 * 1024 + 1);
    expect(await verifyWebhook(req({ body: big }), SECRET)).toMatchObject({ ok: false, status: 413 });
  });
  it("accepts a body at the cap", async () => {
    const edge = "x".repeat(1024 * 1024);
    expect((await verifyWebhook(req({ body: edge }), SECRET)).ok).toBe(true);
  });
});
