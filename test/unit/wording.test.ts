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
