import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createRepositories } from "../../../app/repositories/index.server";
import { freshDb, resetDb } from "../../helpers/db";

let db: PrismaClient;
let cleanup: () => Promise<void>;
beforeAll(async () => ({ db, cleanup } = await freshDb("repos")));
afterAll(() => cleanup());
beforeEach(() => resetDb(db));

const state = (title: string, deletedAt: Date | null = null) => ({ fields: { title }, sourceUpdatedAt: null, deletedAt });

describe("EntityStateRepository.liveProductGids (real database)", () => {
  it("returns this shop's live products only: not deleted ones, not variants, not another shop's", async () => {
    const { states } = createRepositories(db);
    await states.save("a.myshopify.com", { gid: "gid://shopify/Product/1", kind: "product", productGid: "gid://shopify/Product/1" }, state("Live"));
    await states.save("a.myshopify.com", { gid: "gid://shopify/Product/2", kind: "product", productGid: "gid://shopify/Product/2" }, state("Gone", new Date()));
    await states.save("a.myshopify.com", { gid: "gid://shopify/ProductVariant/3", kind: "variant", productGid: "gid://shopify/Product/1" }, { fields: { price: "5.00" }, sourceUpdatedAt: null, deletedAt: null });
    await states.save("b.myshopify.com", { gid: "gid://shopify/Product/9", kind: "product", productGid: "gid://shopify/Product/9" }, state("Theirs"));
    expect(await states.liveProductGids("a.myshopify.com")).toEqual(["gid://shopify/Product/1"]);
    expect(await states.liveProductGids("b.myshopify.com")).toEqual(["gid://shopify/Product/9"]);
    expect(await states.liveProductGids("c.myshopify.com")).toEqual([]);
  });
});
