import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { plainReason, sourceLabel, statusLabel } from "../../app/ui/format";

describe("merchant wording", () => {
  it("names the stored statuses in plain words", () => {
    expect(statusLabel("applied")).toBe("Recorded");
    expect(statusLabel("stale")).toBe("Skipped (older)");
    expect(statusLabel("failed")).toBe("Couldn't process");
    expect(statusLabel("pending")).toBe("Waiting");
  });

  it("names the sources in plain words", () => {
    expect(sourceLabel("events")).toBe("Live update");
    expect(sourceLabel("reconcile")).toBe("Store check");
  });

  it("turns raw failure reasons into plain sentences, and nothing for no reason", () => {
    expect(plainReason(null)).toBeNull();
    expect(plainReason("payload_url: large payload not downloaded in v0.1; reconcile covers it")).toMatch(/too large/);
    expect(plainReason("body is not JSON")).toMatch(/couldn't read/);
    expect(plainReason("boom")).toBe("Something went wrong while we processed this update.");
  });
});

describe("evidence wording for a delete found by a store check", () => {
  const src = readFileSync("app/routes/app.changes.$id.tsx", "utf8");
  it("explains the product-list comparison and the direct look-up, and keeps the generic text for other changes", () => {
    expect(src).toMatch(/run && !d && c\.field === "deleted"/);
    expect(src).toContain("product list with our records");
    expect(src).toContain("direct look-up confirmed");
    expect(src).toMatch(/run && !d && c\.field !== "deleted"/);
  });
});
