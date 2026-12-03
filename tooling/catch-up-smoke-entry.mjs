import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

import { openWavSource } from "../dist/adapters/audio/wav-source.js";
import {
  createMuseProviderFromEnv,
  isLoopbackEndpoint,
  MUSE_TRANSCRIBE_ENDPOINT_ENV,
} from "../dist/adapters/speech/muse.js";
import {
  createTranslationProviderFromEnv,
  isLoopbackTranslationEndpoint,
  TRANSLATE_ENDPOINT_ENV,
} from "../dist/adapters/translation/openai.js";
import { systemClock } from "../dist/kernel/clock.js";
import { openTerminal } from "../dist/presentation/terminal.js";
import { createTranscribePort } from "../dist/presentation/transcribe.js";

import { assertHumanPacedFixture } from "./meeting-fixtures.mjs";
import { respondFixture } from "./respond-fixtures.mjs";
import { catchUpClaims, catchUpEvidence } from "./terminal-loopback.mjs";
import { explainFixture } from "./understand-fixtures.mjs";

const endpoint = process.env[MUSE_TRANSCRIBE_ENDPOINT_ENV];
assert(isLoopbackEndpoint(endpoint));
const file = process.argv[2];
assert(file);
const humanPaced = process.argv[3] === "meeting-human-paced";
const meeting = process.argv[3] === "meeting" || humanPaced;
const baseline = meeting && process.argv.includes("--baseline");
const understand = process.argv[3] === "understand" || (meeting && !baseline);
const respond = process.argv[3] === "respond" || (meeting && !baseline);
const bilingual = process.argv[3] === "id" || meeting || understand || respond;
const translationEndpoint = process.env[TRANSLATE_ENDPOINT_ENV];
if (bilingual) assert(isLoopbackTranslationEndpoint(translationEndpoint));
const cancelled = new AbortController();
const port = createTranscribePort({
  clock: systemClock(),
  sessionId: "catch-up-pty",
  loopbackEndpoint: true,
  translationLoopbackEndpoint: bilingual,
  ...(bilingual
    ? {
        createTranslator: (config) =>
          createTranslationProviderFromEnv(
            { [TRANSLATE_ENDPOINT_ENV]: translationEndpoint },
            config.model,
          ),
      }
    : {}),
  createProvider: (model) =>
    createMuseProviderFromEnv({ [MUSE_TRANSCRIBE_ENDPOINT_ENV]: endpoint }, model),
  openWav: (path) => {
    if (!humanPaced) return openWavSource(path, { pacing: "realtime", smokeFixtureOnly: true });
    assertHumanPacedFixture(path);
    return openWavSource(path, { pacing: "realtime" });
  },
  openTerminal,
  ...(understand
    ? {
        offlineUnderstand: {
          explain: async (request, signal) => {
            await delay(120, undefined, { signal });
            return explainFixture(request);
          },
        },
      }
    : {}),
  ...(respond
    ? {
        offlineRespond: async (request, signal) => {
          await delay(120, undefined, { signal });
          return respondFixture(request);
        },
      }
    : {}),
  offlineCatchUp: baseline
    ? undefined
    : async ({ sessionId, generation, targetLanguage, anchor, cutoff, evidence }, signal) => {
        await delay(120, undefined, { signal });
        const scope = { sessionId, generation, targetLanguage, anchor, cutoff };
        const expectedLanguage = bilingual ? "id" : "en";
        if (targetLanguage !== expectedLanguage) return { ...scope, partial: true, claims: [] };
        const [changes, state, open] = catchUpClaims[expectedLanguage];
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
              text: changes,
              citations: citations.slice(0, 3),
            },
            {
              section: "state",
              text: state,
              citations: citations.slice(2, 3),
            },
            {
              section: "open",
              text: open,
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
  translate: bilingual,
  ...(bilingual ? { translationFlags: { targetLanguage: "id" } } : {}),
  interactive: true,
  signal: cancelled.signal,
  output: { out: () => undefined, errLine: (line) => process.stderr.write(line + "\n") },
});
if (result.isErr()) {
  console.error(result.error);
  process.exitCode = result.error.code === "CANCELLED" ? 130 : 1;
}
