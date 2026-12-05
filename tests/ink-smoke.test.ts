import { awaitFrameCommit, runInkSmoke } from "@presentation/ink-smoke";
import { describe, expect, it } from "vitest";

describe("awaitFrameCommit", () => {
  it("resolves ok when the frame commits", async () => {
    const result = await awaitFrameCommit(Promise.resolve(), undefined, 1_000);
    expect(result.isOk()).toBe(true);
  });

  it("returns CANCELLED for an already-aborted signal", async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await awaitFrameCommit(Promise.resolve(), controller.signal, 1_000);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe("CANCELLED");
    }
  });

  it("returns CANCELLED when the signal aborts while waiting", async () => {
    const controller = new AbortController();
    const settled = awaitFrameCommit(new Promise<void>(() => undefined), controller.signal, 1_000);
    controller.abort();
    const result = await settled;
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe("CANCELLED");
    }
  });

  it("returns INTERNAL when the frame never commits", async () => {
    const result = await awaitFrameCommit(new Promise<void>(() => undefined), undefined, 5);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe("INTERNAL");
      expect(result.error.message).toBe("ink smoke frame did not commit within its bound");
    }
  });

  it("maps a rejected commit to an app error", async () => {
    const result = await awaitFrameCommit(Promise.reject(new Error("boom")), undefined, 1_000);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe("INTERNAL");
    }
  });
});

describe("runInkSmoke", () => {
  it("announces the committed frame exactly once", async () => {
    let announcements = 0;
    const result = await runInkSmoke({
      version: "0.0.0",
      sessionId: "s-1",
      dwellMs: 10,
      onFrameCommitted: () => {
        announcements += 1;
      },
    });
    expect(result.isOk()).toBe(true);
    expect(announcements).toBe(1);
  });

  it("returns CANCELLED when the announcement fails after an abort", async () => {
    const controller = new AbortController();
    const result = await runInkSmoke({
      version: "0.0.0",
      sessionId: "s-1",
      dwellMs: 10,
      signal: controller.signal,
      onFrameCommitted: () => {
        controller.abort();
        return Promise.reject(new Error("output stream closed"));
      },
    });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe("CANCELLED");
    }
  });
});
