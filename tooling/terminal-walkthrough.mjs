import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  makeWavFixture,
  mergedSource,
  mergedTranslation,
  startMuse,
  startTranslation,
} from "./terminal-loopback.mjs";

const cli = fileURLToPath(new URL("../dist/bootstrap/main.js", import.meta.url));
const root =
  process.env.URBUDDY_WALKTHROUGH_ROOT ?? join(process.cwd(), "evaluation/terminal/walkthrough");
mkdirSync(root, { recursive: true });

const secondSource = "Call the warehouse before the second gate closes.";
const secondTranslation = "Telepon gudang sebelum gerbang kedua ditutup.";
const secondPartial = "Call the warehouse";
const translations = new Map([
  [mergedSource, mergedTranslation],
  [secondSource, secondTranslation],
]);

const fixture = makeWavFixture(root, 2, "walkthrough.wav");
assert.equal(
  fixture.pcmSha256,
  "f2a7976c8cf240b27df7b8201ae31040a67b319479d25073c83c8d786f1e3a28",
  "the bilingual loopback only accepts the hash-pinned synthetic fixture",
);
const changes = new EventEmitter();
const muse = startMuse(changes, mergedSource);
const translator = startTranslation(
  changes,
  false,
  (source) => translations.get(source) ?? "",
  600,
);
await Promise.all([muse.listening, translator.listening]);

const speechEndpoint = `ws://127.0.0.1:${muse.server.address().port}`;
const translateEndpoint = `http://127.0.0.1:${translator.server.address().port}/v1`;
const command = [
  `URBUDDY_TRANSCRIBE_ENDPOINT=${speechEndpoint}`,
  `URBUDDY_TRANSLATE_ENDPOINT=${translateEndpoint}`,
  "node",
  cli,
  "--allow-egress",
  "transcribe",
  "--file",
  fixture.path,
  "--translate",
  "--interactive",
].join(" ");

console.log("urbuddy founder walkthrough — synthetic audio, local loopback, no provider request");
console.log("");
console.log(`  speech loopback       ${speechEndpoint}`);
console.log(`  translation loopback  ${translateEndpoint}`);
console.log(`  synthetic fixture     ${fixture.path}`);
console.log("");
console.log("Run the compiled terminal in a second terminal:");
console.log("");
console.log(`  ${command}`);
console.log("");
console.log("Expected timeline");
console.log("  0s    source partial arrives and updates");
console.log("  1s    first utterance completes and is translated");
console.log("  1s    second utterance arrives and is translated");
console.log("  2s    the source ends and the session holds a completed review");
console.log("");
console.log("Controls in the terminal: h history, ↑ ↓ select, PgUp PgDn scroll,");
console.log("O original or translation, D diagnostics, Esc live, q exit or stop, Ctrl-C cancel.");
console.log("");
console.log("To read a long caption end to end, press h, press ↑ to select the first");
console.log("caption, then resize the terminal to about 60 columns and page with PgUp and PgDn.");
console.log("");
console.log("Press Ctrl-C here to stop the loopback servers.");

let scheduled = false;
let streamed = false;
changes.on("change", () => {
  const firstAudio = muse.events.find((event) => event.type === "first-audio");
  if (firstAudio !== undefined && !scheduled) {
    scheduled = true;
    setTimeout(() => {
      console.log("  [walkthrough] source partial updates");
      muse.partial("Hold crate nineteen at the second gate.");
    }, 400);
    setTimeout(() => {
      console.log("  [walkthrough] first utterance complete");
      muse.final(mergedSource);
    }, 700);
    setTimeout(() => {
      console.log("  [walkthrough] second utterance complete");
      muse.turn(2, secondSource, secondPartial, 1400);
    }, 1300);
  }
  if (!streamed && muse.events.some((event) => event.type === "input-ended")) {
    streamed = true;
    console.log("  [walkthrough] source ended, closing the speech stream");
    muse.complete();
  }
});

const stop = () => {
  console.log("\nwalkthrough servers stopped");
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
