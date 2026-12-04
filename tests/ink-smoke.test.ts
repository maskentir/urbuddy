import { awaitFrameCommit } from "@presentation/ink-smoke";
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
