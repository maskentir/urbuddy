import { CaptionHistory } from "@modules/session/captions";
import {
  captureCatchUp,
  createCatchUpSession,
  readCatchUp,
  retainCatchUp,
  type CatchUpRequest,
  type CatchUpView,
} from "@modules/session/catch-up";
import { describe, expect, test } from "vitest";

const anchor = { id: "anchor", revision: 1, sequence: 0, atMs: 0 };
const decision = { id: "decision", revision: 2 };

function original(history: CaptionHistory, id: string, seq: number, text: string) {
  history.accept(
    {
      type: "applied",
      sessionId: "meeting",
      streamId: "speech",
      seq,
      kind: "final",
      utteranceId: id,
      revision: id === "decision" ? 2 : 1,
      text,
    },
    seq * 1000,
  );
}

function meeting() {
  const history = new CaptionHistory(false);
  original(history, "anchor", 0, "We are discussing the release.");
  original(history, "proposal", 1, "We could release Friday.");
  original(history, "decision", 2, "Cancel Friday. Pilot Monday only if both tests pass.");
  original(history, "question", 3, "Who will verify the second test?");
  return history;
}

describe("Catch Up evidence", () => {
  test("uses accepted final order, original evidence and a fixed cutoff", () => {
    const history = meeting();
    const request = captureCatchUp("meeting", 4, "id", anchor, history.snapshot());
    expect(request?.evidence.map(({ id, revision }) => ({ id, revision }))).toEqual([
      { id: "proposal", revision: 1 },
      decision,
      { id: "question", revision: 1 },
    ]);
    expect(request?.cutoff.sequence).toBe(3);
    expect(request?.partial).toBe(false);
  });

  test("compares generation and scope, and withholds invalid claims without promoting them", () => {
    const history = meeting();
    const request = captureCatchUp("meeting", 4, "id", anchor, history.snapshot());
    if (!request) throw new Error("Expected an eligible request");
    const output = {
      ...scope(request),
      partial: false,
      claims: [
        { section: "state", text: "Monday pilot only if both tests pass.", citations: [decision] },
        {
          section: "open",
          text: "An unsupported assertion.",
          citations: [{ ...decision, revision: 1 }],
        },
      ],
    };
    expect(readCatchUp(request, { ...output, generation: 3 }, history.snapshot())).toBeUndefined();
    expect(readCatchUp(request, output, history.snapshot())).toMatchObject({
      partial: true,
      claims: [{ text: "Monday pilot only if both tests pass." }],
    });
    expect(readCatchUp(request, output, { ...history.snapshot(), rows: [] })?.claims).toEqual([]);
  });

  test("discloses scoped gaps and returns a bounded whole-row suffix after an expired mark", () => {
    const history = meeting();
    history.gap("capture interrupted");
    for (let seq = 4; seq <= 124; seq++) original(history, String(seq), seq, "é".repeat(3000));
    const request = captureCatchUp("meeting", 1, "id", anchor, history.snapshot());
    expect(request?.partial).toBe(true);
    expect(request?.uncertain).toBe(true);
    expect(request?.evidence.map(({ sequence }) => sequence)).toEqual([121, 122, 123, 124]);
    expect(request?.evidence[0]?.text).toHaveLength(3000);
  });
});

function scope({ sessionId, generation, targetLanguage, anchor, cutoff }: CatchUpRequest) {
  return { sessionId, generation, targetLanguage, anchor, cutoff };
}

test("keeps an aborted invocation in its slot and never publishes its late completion", async () => {
  const history = meeting();
  const scopeSignal = new AbortController();
  const work = Promise.withResolvers<unknown>();
  const states: string[] = [];
  let operationSignal: AbortSignal | undefined;
  const session = createCatchUpSession(
    "meeting",
    "id",
    () => history.snapshot(),
    (_request, signal) => {
      operationSignal = signal;
      return work.promise;
    },
    scopeSignal.signal,
  );
  const first = session.request(anchor, (state) => states.push(state.status));
  await Promise.resolve();
  session.cancel();
  const second = session.request(anchor, (state) => states.push(state.status));
  expect(first.status).toBe("pending");
  expect(operationSignal?.aborted).toBe(true);
  expect(second).toEqual({ status: "unavailable", reason: "Catch Up is still settling" });
  work.resolve({});
  await session.close();
  expect(states).toEqual([]);
});

test("marks an evicted anchor and retains only still-current cited claims", async () => {
  const history = meeting();
  const observed = Promise.withResolvers<CatchUpView>();
  const session = createCatchUpSession(
    "meeting",
    "id",
    () => history.snapshot(),
    async (request) => ({
      ...scope(request),
      partial: false,
      claims: [
        { section: "changes", text: "Friday was cancelled.", citations: [decision] },
        { section: "state", text: "Monday pilot is conditional.", citations: [decision] },
        {
          section: "open",
          text: "Test verification remains open.",
          citations: [{ id: "question", revision: 1 }],
        },
      ],
    }),
    new AbortController().signal,
  );
  session.request(anchor, observed.resolve);
  const view = await observed.promise;
  const snapshot = history.snapshot();
  const current = {
    ...snapshot,
    rows: snapshot.rows.filter((row) => row.id !== "anchor" && row.id !== decision.id),
  };
  expect(retainCatchUp(view, current)).toMatchObject({
    status: "ready",
    range: { anchorAvailable: false, partial: true },
    claims: [{ text: "Test verification remains open." }],
  });
  expect(retainCatchUp(view, { ...current, rows: [] })).toMatchObject({ status: "unavailable" });
});

test("rejects malformed or cross-session results even when their citations resolve", () => {
  const history = meeting();
  const request = captureCatchUp("meeting", 4, "id", anchor, history.snapshot());
  if (!request) throw new Error("Expected an eligible request");
  const valid = {
    ...scope(request),
    partial: false,
    claims: [{ section: "state", text: "Monday pilot is conditional.", citations: [decision] }],
  };
  expect(
    readCatchUp(request, { ...valid, sessionId: "other" }, history.snapshot()),
  ).toBeUndefined();
  expect(
    readCatchUp(
      request,
      { ...valid, claims: [{ section: "state", text: "No evidence", citations: [] }] },
      history.snapshot(),
    ),
  ).toBeUndefined();
});

test("orders overlapping captions by accepted final sequence", () => {
  const history = new CaptionHistory(false);
  original(history, "anchor", 0, "Start the release review.");
  history.accept(
    {
      type: "applied",
      sessionId: "meeting",
      streamId: "speech",
      seq: 1,
      utteranceId: "decision",
      revision: 1,
      kind: "partial",
      text: "Probably Friday",
    },
    1000,
  );
  original(history, "question", 2, "Is Friday definite?");
  original(history, "decision", 3, "Cancel Friday.");
  const request = captureCatchUp("meeting", 1, "id", anchor, history.snapshot());
  expect(request?.evidence.map(({ id, text }) => [id, text])).toEqual([
    ["question", "Is Friday definite?"],
    ["decision", "Cancel Friday."],
  ]);
  expect(request?.cutoff).toMatchObject({ sequence: 3, atMs: 3000 });
});

test("reports an evicted final inside the requested span even when the mark remains", () => {
  const history = new CaptionHistory(false);
  history.accept(
    {
      type: "applied",
      sessionId: "meeting",
      streamId: "speech",
      seq: 0,
      utteranceId: "overlap",
      revision: 1,
      kind: "partial",
      text: "Starting before the mark",
    },
    0,
  );
  original(history, "anchor", 1, "Last understood.");
  original(history, "overlap", 2, "Finalized after the mark.");
  for (let seq = 3; seq <= 121; seq++) original(history, String(seq), seq, "Retained final");
  const snapshot = history.snapshot();
  expect(snapshot.rows[0]?.id).toBe("anchor");
  const request = captureCatchUp("meeting", 1, "id", { ...anchor, sequence: 1 }, snapshot);
  expect(request?.evidence).toHaveLength(119);
  expect(request?.partial).toBe(true);
});
