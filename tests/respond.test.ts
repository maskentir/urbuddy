import { createAssistanceSlot } from "@modules/session/assistance";
import { CaptionHistory } from "@modules/session/captions";
import { catchUpPosition } from "@modules/session/catch-up";
import {
  captureRespond,
  createRespondSession,
  readRespond,
  retainRespond,
} from "@modules/session/respond";
import { expect, test } from "vitest";

function meeting() {
  const history = new CaptionHistory(false);
  const final = (seq: number, text: string) =>
    history.accept(
      {
        type: "applied",
        sessionId: "meeting",
        streamId: "speech",
        seq,
        utteranceId: String(seq),
        revision: 1,
        kind: "final",
        text,
      },
      seq * 1000,
    );
  final(0, "Staging has not passed.");
  final(1, "Can we roll out the pilot?");
  const row = history.snapshot().rows[1];
  const selected = row && catchUpPosition(row);
  if (!selected) throw new Error("fixture has no selected question");
  return { history, final, selected };
}

test("rejects an in-flight reply before publication when a newer final arrives", async () => {
  const { history, final, selected } = meeting();
  const slot = createAssistanceSlot(new AbortController().signal);
  const release = Promise.withResolvers<unknown>();
  const received = Promise.withResolvers<string>();
  const respond = createRespondSession(
    "meeting",
    () => history.snapshot(),
    () => release.promise,
    slot,
  );
  expect(respond.request(selected, (view) => received.resolve(view.status)).status).toBe("pending");
  await Promise.resolve();
  final(2, "Correction: staging just passed.");
  release.resolve({});
  expect(await received.promise).toBe("stale");
  expect(slot.busy).toBe(false);
});

test("withdraws a valid reply on newer speech without changing question identity", () => {
  const { history, final, selected } = meeting();
  const request = captureRespond("meeting", 1, selected, history.snapshot());
  if (!request) throw new Error("fixture has no request");
  const response = {
    sessionId: request.sessionId,
    generation: 1,
    selected,
    cutoff: request.cutoff,
    outcome: "grounded",
    reply: "Staging has not passed, so the pilot should wait.",
    explanation: "Uji staging belum lulus, jadi pilot sebaiknya ditunda.",
    citations: [
      { id: "0", revision: 1 },
      { id: "1", revision: 1 },
    ],
  };
  const view = readRespond(request, response, history.snapshot());
  expect(view).toMatchObject({ status: "ready", outcome: "grounded" });
  final(2, "Staging passed.");
  expect(retainRespond(view, history.snapshot())).toMatchObject({ status: "stale", selected });
});

test("keeps missing personal facts separate and rejects a speakable answer in that outcome", () => {
  const { history, selected } = meeting();
  const request = captureRespond("meeting", 1, selected, history.snapshot());
  if (!request) throw new Error("fixture has no request");
  const response = {
    sessionId: request.sessionId,
    generation: 1,
    selected,
    cutoff: request.cutoff,
    outcome: "needs-user-input",
    explanation: "Konfirmasi dulu apakah Anda tersedia besok.",
    citations: [{ id: "1", revision: 1 }],
  };
  expect(readRespond(request, response, history.snapshot())).toMatchObject({
    status: "ready",
    outcome: "needs-user-input",
  });
  expect(
    readRespond(request, { ...response, reply: "I am available tomorrow." }, history.snapshot()),
  ).toMatchObject({ status: "unavailable" });
});

test("fails closed on cross-session and incorrect-revision evidence", () => {
  const { history, selected } = meeting();
  const current = history.snapshot();
  const request = captureRespond("meeting", 1, selected, current);
  if (!request) throw new Error("fixture has no request");
  const reply = {
    sessionId: request.sessionId,
    generation: request.generation,
    selected,
    cutoff: request.cutoff,
    outcome: "grounded",
    reply: "The pilot should wait for staging.",
    explanation: "Tunggu sampai uji staging lulus.",
    citations: [{ id: selected.id, revision: selected.revision }],
  };
  expect(readRespond(request, reply, current).status).toBe("ready");
  for (const altered of [
    { sessionId: "other" },
    { generation: 2 },
    { citations: [{ id: selected.id, revision: selected.revision + 1 }] },
    {
      citations: [
        { id: selected.id, revision: selected.revision },
        { id: "0", revision: 2 },
      ],
    },
    { reply: "We will ship tomorrow." },
  ]) {
    expect(readRespond(request, { ...reply, ...altered }, current).status).toBe("unavailable");
  }
});

test("shares the existing slot and discards a completion after leaving the view", async () => {
  const { history, selected } = meeting();
  const slot = createAssistanceSlot(new AbortController().signal);
  const held = Promise.withResolvers();
  const started = Promise.withResolvers();
  let published = 0;
  slot.start(
    () => {
      started.resolve(undefined);
      return held.promise;
    },
    () => published++,
  );
  await started.promise;
  const respond = createRespondSession(
    "meeting",
    () => history.snapshot(),
    () => held.promise,
    slot,
  );
  expect(respond.request(selected, () => published++).status).toBe("unavailable");
  expect(slot.busy).toBe(true);
  const done = slot.close();
  held.resolve(undefined);
  expect(await done).toBe(true);
  expect(published).toBe(0);

  const reply = Promise.withResolvers();
  const invoked = Promise.withResolvers();
  const active = createRespondSession(
    "meeting",
    () => history.snapshot(),
    () => {
      invoked.resolve(undefined);
      return reply.promise;
    },
    slot,
  );
  expect(active.request(selected, () => published++).status).toBe("pending");
  await invoked.promise;
  active.cancel();
  const drained = slot.close();
  reply.resolve({});
  expect(await drained).toBe(true);
  expect(published).toBe(0);
});

test("a new gap withdraws a reply even when its original evidence remains retained", () => {
  const { history, selected } = meeting();
  const current = history.snapshot();
  const request = captureRespond("meeting", 1, selected, current);
  if (!request) throw new Error("fixture has no request");
  const value = {
    sessionId: request.sessionId,
    generation: request.generation,
    selected,
    cutoff: request.cutoff,
    outcome: "clarification",
    reply: "Does the pilot depend on all staging checks?",
    explanation: "Tanyakan apakah pilot bergantung pada semua pemeriksaan staging.",
    citations: [{ id: selected.id, revision: selected.revision }],
  };
  const visible = readRespond(request, value, current);
  expect(visible.status).toBe("ready");
  const disconnected = { ...current, gaps: current.gaps + 1 };
  expect(retainRespond(visible, disconnected)).toMatchObject({ status: "stale", selected });
  expect(readRespond(request, value, disconnected)).toMatchObject({ status: "stale", selected });
});

test("includes a later correction beyond the first following final in the request", async () => {
  const { history, final, selected } = meeting();
  final(2, "The deploy dashboard is open.");
  const correction = "Correction: staging passed and the pilot is approved.";
  final(3, correction);
  const respond = createRespondSession(
    "meeting",
    () => history.snapshot(),
    async ({ sessionId, generation, cutoff, evidence }) => {
      const latestDecision = evidence.find((row) => row.text === correction);
      return {
        sessionId,
        generation,
        selected,
        cutoff,
        outcome: "grounded",
        reply: latestDecision ? "The pilot is approved." : "The pilot should wait.",
        explanation: latestDecision ? "Pilot sudah disetujui." : "Pilot sebaiknya ditunda.",
        citations: [
          { id: selected.id, revision: selected.revision },
          latestDecision
            ? { id: latestDecision.id, revision: latestDecision.revision }
            : { id: "0", revision: 1 },
        ],
      };
    },
    createAssistanceSlot(new AbortController().signal),
  );
  const result = Promise.withResolvers<unknown>();
  expect(respond.request(selected, result.resolve).status).toBe("pending");
  expect(await result.promise).toMatchObject({
    status: "ready",
    selected,
    reply: "The pilot is approved.",
    citations: expect.arrayContaining([{ id: "3", revision: 1 }]),
  });
});

test.each(["support count", "byte budget"])(
  "cannot revive an outdated reply when later context exceeds the %s",
  async (limit) => {
    const { history, final, selected } = meeting();
    const respond = createRespondSession(
      "meeting",
      () => history.snapshot(),
      async ({ sessionId, generation, cutoff }) => {
        return {
          sessionId,
          generation,
          selected,
          cutoff,
          outcome: "grounded",
          reply: "The pilot should wait.",
          explanation: "Pilot sebaiknya ditunda.",
          citations: [{ id: selected.id, revision: selected.revision }],
        };
      },
      createAssistanceSlot(new AbortController().signal),
    );
    const request = async () => {
      const result = Promise.withResolvers<ReturnType<typeof respond.request>>();
      expect(respond.request(selected, result.resolve).status).toBe("pending");
      return await result.promise;
    };
    const initial = await request();
    expect(initial).toMatchObject({ status: "ready", reply: "The pilot should wait." });
    if (limit === "support count") {
      for (let seq = 2; seq <= 6; seq++) final(seq, "Deployment dashboard update.");
    } else {
      final(2, "é".repeat(4_096));
    }
    final(7, "Correction: staging passed and the pilot is approved.");
    const snapshot = history.snapshot();
    const refresh = captureRespond("meeting", 2, selected, snapshot);
    if (!refresh) throw new Error("fixture has no refresh");
    expect(refresh.evidence.length).toBeLessThanOrEqual(6);
    expect(Buffer.byteLength(JSON.stringify(refresh.evidence))).toBeLessThanOrEqual(8 * 1024);
    expect(retainRespond(initial, snapshot)).toMatchObject({ status: "stale", selected });
    expect(await request()).toMatchObject({ status: "unavailable", selected });
  },
);

test("reports the designed context bound as complete and later speech beyond it as uncertain", () => {
  const { history, final } = meeting();
  for (let seq = 2; seq <= 12; seq++) final(seq, `Status update ${seq}.`);
  final(13, "Can the pilot start on Tuesday?");
  const rows = history.snapshot().rows;
  const last = rows.at(-1);
  const latest = last && catchUpPosition(last);
  const earlier = rows[6] && catchUpPosition(rows[6]);
  if (!latest || !earlier) throw new Error("fixture has no questions");
  expect(captureRespond("meeting", 1, latest, history.snapshot())).toMatchObject({
    omitted: false,
    uncertain: false,
  });
  expect(captureRespond("meeting", 1, earlier, history.snapshot())).toMatchObject({
    omitted: false,
    uncertain: true,
  });
});
