import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { respondTurns } from "./respond-fixtures.mjs";
import { catchUpAnchor, catchUpEvidence, catchUpTranslationsId } from "./terminal-loopback.mjs";
import { understandTurns } from "./understand-fixtures.mjs";

const caught = (source) => ({ source, translation: catchUpTranslationsId.get(source) });

export const meetingSegments = {
  live: [caught(catchUpAnchor)],
  missed: catchUpEvidence.map(caught),
  understand: understandTurns,
  question: respondTurns.slice(0, 2),
  correction: respondTurns.slice(2),
};

const meetingTurns = Object.values(meetingSegments).flat();

export const meetingTranslation = (source) =>
  meetingTurns.find((turn) => turn.source === source)?.translation ?? "";

export const humanPacedMeeting = {
  seconds: 720,
  fileSha256: "aa6998e69e0cc401dd7c96cd4b0df9187843311f120bf53935b3a439d3b9d370",
  turnIntervalMs: 5_000,
};

export function assertHumanPacedFixture(path) {
  assert.equal(
    createHash("sha256").update(readFileSync(path)).digest("hex"),
    humanPacedMeeting.fileSha256,
    "the human-paced meeting only accepts its hash-pinned synthetic fixture",
  );
}
