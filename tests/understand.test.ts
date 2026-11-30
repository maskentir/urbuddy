import { createAssistanceSlot } from "@modules/session/assistance";
import { CaptionHistory, type Caption, type CaptionSnapshot } from "@modules/session/captions";
import { catchUpPosition, createCatchUpSession } from "@modules/session/catch-up";
import {
  captureUnderstand,
  createUnderstandSession,
  readUnderstand,
  retainUnderstand,
} from "@modules/session/understand";
import { expect, test, vi } from "vitest";

function caption(id: string, sequence: number, text: string): Caption {
  return {
    id,
    revision: 1,
    text,
    atMs: sequence,
    final: true,
    finalized: { sequence, atMs: sequence },
    translation: { state: "unavailable" },
  };
}

const selected = { id: "selected", revision: 1, sequence: 3, atMs: 3 };
const support = { id: "before", revision: 1 };
const snapshot: CaptionSnapshot = {
  rows: [
    caption("before", 2, "The rollout is still tentative."),
    caption("selected", 3, "Could we hold off until staging passes?"),
    caption("next", 4, "We still need two workers to test it."),
  ],
  gaps: 0,
  dropped: 0,
  status: "running",
};

test("expires an interpretation when its supporting revision changes", () => {
  const request = captureUnderstand("meeting", 1, "id", selected, snapshot);
  if (!request) throw new Error("Expected request");
  const { sessionId, generation, targetLanguage, cutoff } = request;
  const response = {
    sessionId,
    generation,
    targetLanguage,
    cutoff,
    selected,
    quote: "hold off",
    claims: [
      {
        kind: "inferred",
        text: "Ini mungkin permintaan untuk menunda peluncuran.",
        citations: [selected, support].map(({ id, revision }) => ({ id, revision })),
      },
    ],
  };
  const view = readUnderstand(request, response, snapshot);
  expect(
    readUnderstand(request, { ...response, quote: "approve immediately" }, snapshot),
  ).toBeUndefined();
  expect(view).toMatchObject({ status: "ready", quote: "hold off" });
  expect(readUnderstand(request, { ...response, targetLanguage: "en" }, snapshot)).toBeUndefined();
  const changed = {
    ...snapshot,
    rows: snapshot.rows.map((row) => (row.id === "before" ? { ...row, revision: 2 } : row)),
  };
  if (!view) throw new Error("Expected interpretation");
  expect(retainUnderstand(view, changed)).toMatchObject({ status: "unavailable" });
  expect(
    captureUnderstand("meeting", 1, "id", selected, {
      ...snapshot,
      dropped: 1,
      highestEvictedFinalSequence: 1,
    }),
  ).toMatchObject({ uncertain: true });
});

test("Catch Up and Understand cannot overlap, even while cancellation settles", async () => {
  const controller = new AbortController();
  const slot = createAssistanceSlot(controller.signal);
  const work = Promise.withResolvers<unknown>();
  let invoked = false;
  const catchUp = createCatchUpSession(
    "meeting",
    "id",
    () => snapshot,
    () => work.promise,
    controller.signal,
    slot,
  );
  const understand = createUnderstandSession(
    "meeting",
    "id",
    () => snapshot,
    async () => {
      invoked = true;
      return {};
    },
    slot,
  );
  const row = snapshot.rows[0];
  const anchor = row && catchUpPosition(row);
  if (!anchor) throw new Error("Expected anchor");
  expect(catchUp.request(anchor, () => undefined).status).toBe("pending");
  await Promise.resolve();
  expect(understand.request(selected, () => undefined).status).toBe("unavailable");
  expect(invoked).toBe(false);
  work.resolve({});
  await catchUp.close();
  expect(understand.request(selected, () => undefined).status).toBe("pending");
  await slot.close();
});

test("keeps the bounded evidence window and marks a gap as uncertain, not omitted", () => {
  const moreRows = [
    ...Array.from({ length: 5 }, (_, index) => caption("old-" + index, index, "Old")),
    caption("selected", 5, "Roll it back."),
    caption("first-next", 6, "The feature flag, specifically."),
    caption("later", 7, "The migration will remain."),
  ];
  const current = { ...snapshot, rows: moreRows, gaps: 1 };
  const source = moreRows[5] && catchUpPosition(moreRows[5]);
  if (!source) throw new Error("Expected selected original");
  const request = captureUnderstand("meeting", 1, "id", source, current);
  expect(request?.evidence.map((row) => row.id)).toEqual([
    "old-1",
    "old-2",
    "old-3",
    "old-4",
    "selected",
    "first-next",
  ]);
  expect(request).toMatchObject({ omitted: false, uncertain: true });
  const large = {
    ...current,
    rows: current.rows.map((row) =>
      row.id === "selected" ? { ...row, text: "é".repeat(4200) } : row,
    ),
  };
  expect(captureUnderstand("meeting", 1, "id", source, large)).toBeUndefined();
});

function longSession(): CaptionHistory {
  const history = new CaptionHistory(false);
  for (let seq = 0; seq < 130; seq += 1) {
    history.accept(
      {
        type: "applied",
        sessionId: "meeting",
        streamId: "speech",
        seq,
        kind: "final",
        utteranceId: `turn-${seq}`,
        revision: 1,
        text: `Turn ${seq}`,
      },
      seq * 1000,
    );
  }
  return history;
}

test("keeps a long session interpretable when only unrelated old evidence was evicted", () => {
  const snapshot = longSession().snapshot();
  expect(snapshot.rows).toHaveLength(120);
  expect(snapshot.dropped).toBe(10);
  expect(snapshot.highestEvictedFinalSequence).toBe(9);
  const selected = snapshot.rows[60] && catchUpPosition(snapshot.rows[60]);
  const support = snapshot.rows[59];
  if (!selected || !support) throw new Error("Expected selected context");
  const request = captureUnderstand("meeting", 1, "id", selected, snapshot);
  if (!request) throw new Error("Expected request");
  expect(request).toMatchObject({ uncertain: false });
  const response = {
    sessionId: request.sessionId,
    generation: request.generation,
    targetLanguage: request.targetLanguage,
    cutoff: request.cutoff,
    selected,
    quote: "Turn 70",
    claims: [
      {
        kind: "inferred",
        text: "The speaker may be carrying the topic forward.",
        citations: [selected, support].map(({ id, revision }) => ({ id, revision })),
      },
    ],
  };
  const view = readUnderstand(request, response, snapshot);
  if (!view) throw new Error("Expected interpretation");
  expect(view).toMatchObject({ status: "ready", range: { uncertain: false } });
  expect(retainUnderstand(view, snapshot)).toMatchObject({
    status: "ready",
    range: { uncertain: false },
    claims: [{ kind: "inferred" }],
  });
});

test("keeps eviction uncertainty when the window overlaps, the coverage is ambiguous or a gap is unlocalized", () => {
  const snapshot = longSession().snapshot();
  const selected = snapshot.rows[60] && catchUpPosition(snapshot.rows[60]);
  const oldest = snapshot.rows[2] && catchUpPosition(snapshot.rows[2]);
  if (!selected || !oldest) throw new Error("Expected selected context");
  expect(
    captureUnderstand("meeting", 1, "id", selected, {
      ...snapshot,
      highestEvictedFinalSequence: 68,
    }),
  ).toMatchObject({ uncertain: true });
  expect(
    captureUnderstand("meeting", 1, "id", selected, {
      ...snapshot,
      highestEvictedFinalSequence: 66,
    }),
  ).toMatchObject({ uncertain: true });
  expect(captureUnderstand("meeting", 1, "id", oldest, snapshot)).toMatchObject({
    uncertain: true,
  });
  expect(captureUnderstand("meeting", 1, "id", selected, { ...snapshot, gaps: 1 })).toMatchObject({
    uncertain: true,
  });
});

test("withholds a claim whose supporting evidence left the retained history", () => {
  const snapshot = longSession().snapshot();
  const selected = snapshot.rows[60] && catchUpPosition(snapshot.rows[60]);
  const support = snapshot.rows[59];
  if (!selected || !support) throw new Error("Expected selected context");
  const request = captureUnderstand("meeting", 1, "id", selected, snapshot);
  if (!request) throw new Error("Expected request");
  const response = {
    sessionId: request.sessionId,
    generation: request.generation,
    targetLanguage: request.targetLanguage,
    cutoff: request.cutoff,
    selected,
    quote: "Turn 70",
    claims: [
      {
        kind: "inferred",
        text: "The speaker may be carrying the topic forward.",
        citations: [selected, support].map(({ id, revision }) => ({ id, revision })),
      },
    ],
  };
  const view = readUnderstand(request, response, snapshot);
  if (!view) throw new Error("Expected interpretation");
  expect(view).toMatchObject({ status: "ready" });
  const evicted = {
    ...snapshot,
    rows: snapshot.rows.filter((row) => row.id !== support.id),
  };
  expect(retainUnderstand(view, evicted)).toMatchObject({ status: "unavailable" });
});

test("a late Understand result cannot publish or free capacity before settlement", async () => {
  const controller = new AbortController();
  const slot = createAssistanceSlot(controller.signal);
  const pending = Promise.withResolvers<unknown>();
  const received: string[] = [];
  let caughtUp = false;
  const understand = createUnderstandSession(
    "meeting",
    "id",
    () => snapshot,
    () => pending.promise,
    slot,
  );
  const catchUp = createCatchUpSession(
    "meeting",
    "id",
    () => snapshot,
    async () => {
      caughtUp = true;
      return {};
    },
    controller.signal,
    slot,
  );
  const anchor = snapshot.rows[0] && catchUpPosition(snapshot.rows[0]);
  if (!anchor) throw new Error("Expected anchor");
  expect(understand.request(selected, (view) => received.push(view.status)).status).toBe("pending");
  await Promise.resolve();
  understand.cancel();
  expect(catchUp.request(anchor, () => undefined).status).toBe("unavailable");
  expect(caughtUp).toBe(false);
  pending.resolve({});
  await slot.close();
  expect(received).toEqual([]);
});

test("signals the deadline and holds the shared slot until the operation completes", async () => {
  const controller = new AbortController();
  const deadline = new AbortController();
  const timer = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
  const slot = createAssistanceSlot(controller.signal);
  const work = Promise.withResolvers<unknown>();
  const observed: string[] = [];
  let activeSignal: AbortSignal | undefined;
  const understand = createUnderstandSession(
    "meeting",
    "id",
    () => snapshot,
    (_request, signal) => {
      activeSignal = signal;
      return work.promise;
    },
    slot,
  );
  try {
    expect(understand.request(selected, (view) => observed.push(view.status)).status).toBe(
      "pending",
    );
    expect(timer).toHaveBeenCalledWith(3000);
  } finally {
    timer.mockRestore();
  }
  await Promise.resolve();
  deadline.abort();
  expect(activeSignal?.aborted).toBe(true);
  expect(observed).toEqual(["unavailable"]);
  expect(slot.busy).toBe(true);
  expect(await slot.close()).toBe(false);
  work.resolve({});
  await Promise.resolve();
  await Promise.resolve();
  expect(slot.busy).toBe(false);
  expect(observed).toEqual(["unavailable"]);
});

test("does not report the designed context bound of a long session as omitted context", () => {
  const snapshot = longSession().snapshot();
  const selected = snapshot.rows[60] && catchUpPosition(snapshot.rows[60]);
  if (!selected) throw new Error("Expected selected context");
  expect(captureUnderstand("meeting", 1, "id", selected, snapshot)).toMatchObject({
    omitted: false,
    uncertain: false,
  });
});

test("reports omitted context when the byte budget or eviction removes evidence from the window", () => {
  const rows = [
    ...Array.from({ length: 4 }, (_, index) => caption(`before-${index}`, index, "x".repeat(3000))),
    caption("selected", 4, "Could we hold off?"),
    caption("next", 5, "y".repeat(3000)),
  ];
  const truncated = { ...snapshot, rows };
  const source = rows[4] && catchUpPosition(rows[4]);
  if (!source) throw new Error("Expected selected original");
  const request = captureUnderstand("meeting", 1, "id", source, truncated);
  expect(request?.evidence.length).toBeLessThan(rows.length);
  expect(request).toMatchObject({ omitted: true });
  const long = longSession().snapshot();
  const oldest = long.rows[2] && catchUpPosition(long.rows[2]);
  if (!oldest) throw new Error("Expected retained oldest context");
  expect(captureUnderstand("meeting", 1, "id", oldest, long)).toMatchObject({
    omitted: true,
    uncertain: true,
  });
});

test("does not report a session start with fewer preceding finals as omitted context", () => {
  expect(captureUnderstand("meeting", 1, "id", selected, snapshot)).toMatchObject({
    omitted: false,
  });
});
