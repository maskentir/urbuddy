import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

import { openWavSource } from "../dist/adapters/audio/wav-source.js";
import {
  createMuseProviderFromEnv,
  isLoopbackEndpoint,
  MUSE_TRANSCRIBE_ENDPOINT_ENV,
} from "../dist/adapters/speech/muse.js";
import { systemClock } from "../dist/kernel/clock.js";
import { openTerminal } from "../dist/presentation/terminal.js";
import { createTranscribePort } from "../dist/presentation/transcribe.js";

import { catchUpEvidence } from "./terminal-loopback.mjs";

const endpoint = process.env[MUSE_TRANSCRIBE_ENDPOINT_ENV];
assert(isLoopbackEndpoint(endpoint));
const file = process.argv[2];
assert(file);
const cancelled = new AbortController();
const port = createTranscribePort({
  clock: systemClock(),
  sessionId: "catch-up-pty",
  loopbackEndpoint: true,
  translationLoopbackEndpoint: false,
  createProvider: (model) =>
    createMuseProviderFromEnv({ [MUSE_TRANSCRIBE_ENDPOINT_ENV]: endpoint }, model),
  openWav: (path) => openWavSource(path, { pacing: "realtime", smokeFixtureOnly: true }),
  openTerminal,
  offlineCatchUp: async ({ sessionId, generation, anchor, cutoff, evidence }, signal) => {
    await delay(120, undefined, { signal });
    const scope = { sessionId, generation, anchor, cutoff };
    if (JSON.stringify(evidence.map((row) => row.text)) !== JSON.stringify(catchUpEvidence)) {
      return { ...scope, partial: true, claims: [] };
    }
    const citations = evidence.map(({ id, revision }) => ({ id, revision }));
    return {
      ...scope,
      partial: false,
      claims: [
        {
          section: "changes",
          text: "Friday's tentative release was cancelled.",
          citations: citations.slice(0, 3),
        },
        {
          section: "state",
          text: "Monday 10:00 WIB pilot only if the two-worker staging test passes.",
          citations: citations.slice(2, 3),
        },
        {
          section: "open",
          text: "Who will verify the test? The owner is unconfirmed.",
          citations: citations.slice(3),
        },
      ],
    };
  },
});
const result = await port({
  file,
  mode: "endpointing",
  keywords: [],
  json: false,
  translate: false,
  interactive: true,
  signal: cancelled.signal,
  output: { out: () => undefined, errLine: (line) => process.stderr.write(line + "\n") },
});
if (result.isErr()) {
  console.error(result.error);
  process.exitCode = result.error.code === "CANCELLED" ? 130 : 1;
}
