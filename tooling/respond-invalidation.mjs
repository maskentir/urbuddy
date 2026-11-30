import assert from "node:assert/strict";

import { createAssistanceSlot } from "../dist/modules/session/assistance.js";
import { CaptionHistory } from "../dist/modules/session/captions.js";
import { catchUpPosition } from "../dist/modules/session/catch-up.js";
import { createRespondSession, retainRespond } from "../dist/modules/session/respond.js";

import { respondFixture, respondTurns } from "./respond-fixtures.mjs";

const [support, question, correction] = respondTurns;
const schedules = {
  quiet: ["after-close", "after-close", "after-close"],
  paced: ["before-completion", "after-publication", "after-close"],
  bursty: ["before-completion", "before-completion", "before-completion"],
};
const changes = {
  "new finals": (admit) => {
    admit("correction", correction.source);
    admit("next", "Tuesday has not been approved.");
  },
  "support correction": (admit) => admit("support", correction.source, "final", 2),
  "support eviction": (admit) => {
    for (let index = 0; index < 119; index += 1)
      admit(`partial-${index}`, "Continuing discussion.", "partial");
  },
};

for (const [schedule, timings] of Object.entries(schedules)) {
  const totals = {
    started: 0,
    completed: 0,
    repliesPublished: 0,
    staleBeforePublication: 0,
    withdrawnAfterPublication: 0,
    cancelled: 0,
    insufficient: 0,
  };
  const trace = [];
  for (const [index, [change, mutate]] of Object.entries(changes).entries()) {
    const history = new CaptionHistory(false);
    const sessionId = `meeting-${index + 1}`;
    let seq = 0;
    function admit(utteranceId, text, kind = "final", revision = 1) {
      history.accept(
        {
          type: "applied",
          sessionId,
          streamId: "speech",
          seq: seq++,
          utteranceId,
          revision,
          kind,
          text,
        },
        seq * 1000,
      );
    }
    admit("support", support.source);
    admit("question", question.source);
    const selected = catchUpPosition(history.snapshot().rows[1]);
    assert(selected);
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const result = Promise.withResolvers();
    const slot = createAssistanceSlot(new AbortController().signal);
    const respond = createRespondSession(
      sessionId,
      () => history.snapshot(),
      async (request) => {
        entered.resolve();
        await release.promise;
        return respondFixture(request);
      },
      slot,
    );
    const view = respond.request(selected, result.resolve);
    assert.equal(view.status, "pending");
    totals.started++;
    await entered.promise;
    const timing = timings[index];
    if (timing === "before-completion") mutate(admit);
    release.resolve();
    const published = await result.promise;
    totals.completed++;
    assert.deepEqual(published.selected, selected);
    if (published.status === "stale") totals.staleBeforePublication++;
    else if (published.status === "unavailable") totals.insufficient++;
    else if (published.status === "ready" && published.outcome !== "needs-user-input")
      totals.repliesPublished++;
    if (timing === "after-publication") mutate(admit);
    const visible = retainRespond(published, history.snapshot());
    assert.deepEqual(visible.selected, selected);
    if (published.status === "ready" && visible.status === "stale")
      totals.withdrawnAfterPublication++;
    assert.equal(await slot.close(), true);
    if (timing === "after-close") mutate(admit);
    trace.push({
      sessionId,
      question: selected,
      change,
      timing,
      completion: published.status,
      visible: visible.status,
    });
  }
  assert.equal(
    totals.staleBeforePublication,
    schedule === "quiet" ? 0 : schedule === "paced" ? 1 : 3,
  );
  assert.equal(totals.withdrawnAfterPublication, schedule === "paced" ? 1 : 0);
  console.log(JSON.stringify({ schedule, ...totals, trace }));
}
