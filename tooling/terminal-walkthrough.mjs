import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  assertHumanPacedFixture,
  humanPacedMeeting,
  meetingSegments,
  meetingTranslation,
} from "./meeting-fixtures.mjs";
import { respondTurns } from "./respond-fixtures.mjs";
import {
  catchUpAnchor,
  catchUpEvidence,
  catchUpTranslationsId,
  makeWavFixture,
  mergedSource,
  mergedTranslation,
  startMuse,
  startTranslation,
} from "./terminal-loopback.mjs";
import { understandTurns } from "./understand-fixtures.mjs";

const meeting = process.argv.includes("--meeting");
const baseline = process.argv.includes("--baseline");
assert(!baseline || meeting, "--baseline requires --meeting");
const humanPace = meeting && process.argv.includes("--human-pace");
const understand = process.argv.includes("--understand");
const respond = process.argv.includes("--respond");
const assistanceTurns = respond ? respondTurns : understand ? understandTurns : undefined;
const catchUp = process.argv.includes("--catch-up");
const cli = fileURLToPath(new URL("../dist/bootstrap/main.js", import.meta.url));
const catchUpEntry = fileURLToPath(new URL("./catch-up-smoke-entry.mjs", import.meta.url));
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

const fixture = humanPace
  ? makeWavFixture(root, humanPacedMeeting.seconds, "meeting.wav")
  : makeWavFixture(root, 2, "walkthrough.wav");
if (humanPace) assertHumanPacedFixture(fixture.path);
else
  assert.equal(
    fixture.pcmSha256,
    "f2a7976c8cf240b27df7b8201ae31040a67b319479d25073c83c8d786f1e3a28",
    "the bilingual loopback only accepts the hash-pinned synthetic fixture",
  );
const changes = new EventEmitter();
const muse = startMuse(
  changes,
  meeting
    ? meetingSegments.live[0].source
    : (assistanceTurns?.[0].source ?? (catchUp ? catchUpAnchor : mergedSource)),
);
const translator = startTranslation(
  changes,
  false,
  (source) =>
    meeting
      ? meetingTranslation(source)
      : ((assistanceTurns
          ? assistanceTurns.find((turn) => turn.source === source)?.translation
          : (catchUp ? catchUpTranslationsId : translations).get(source)) ?? ""),
  catchUp ? 1_200 : 600,
);
await Promise.all([muse.listening, translator.listening]);

const speechEndpoint = `ws://127.0.0.1:${muse.server.address().port}`;
const translateEndpoint = `http://127.0.0.1:${translator.server.address().port}/v1`;
const command = [
  `URBUDDY_TRANSCRIBE_ENDPOINT=${speechEndpoint}`,
  `URBUDDY_TRANSLATE_ENDPOINT=${translateEndpoint}`,
  ...[
    process.execPath,
    ...(meeting || catchUp || assistanceTurns
      ? [
          catchUpEntry,
          fixture.path,
          humanPace
            ? "meeting-human-paced"
            : meeting
              ? "meeting"
              : respond
                ? "respond"
                : understand
                  ? "understand"
                  : "id",
          ...(baseline ? ["--baseline"] : []),
        ]
      : [
          cli,
          "--allow-egress",
          "transcribe",
          "--file",
          fixture.path,
          "--translate",
          "--interactive",
        ]),
  ].map((value) => "'" + value.replaceAll("'", "'\\''") + "'"),
].join(" ");

console.log("urbuddy founder walkthrough — synthetic audio and local loopback");
console.log("Run this in a second terminal:");
console.log("");
console.log(`  ${command}`);
console.log("");
if (meeting) {
  console.log("One offline meeting in five segments. Press Enter here to release the next one.");
  if (baseline) {
    console.log("Baseline: bilingual Live, History, and Diagnostics.");
    console.log("Release segments in order after the previous segment finishes.");
    console.log("In the meeting terminal: H for History, O for the other language track,");
    console.log("D for Diagnostics, Esc for Live, and Q to stop or exit review.");
  } else {
    console.log("1 Live: read the opening caption, then H, M to mark it as last understood, Esc.");
    console.log("2 Missed context: four finals arrive. Press C for Catch Up and Enter on a claim");
    console.log("  for its English source. Release segment 3 while the recap is open.");
    console.log("3 Understand: H, select vet, sign off, hold off, it, unless or by noon, then U.");
    console.log("  Enter opens the source, Down the supporting context.");
    console.log(
      "4 Respond: H on the question about Monday, then R while it is the latest caption.",
    );
    console.log(
      "5 Release the correction while the reply is open; it withdraws the reply. R again",
    );
    console.log(
      "  refuses. The later questions are grounded, ambiguous, or about your availability.",
    );
  }
  if (humanPace) {
    console.log("Human pace: one final every 5 s and a 12-minute synthetic source. Take your");
    console.log("time between segments. Q stops the session; after 12 minutes Q exits review.");
  } else {
    console.log("The synthetic source ends after 2 s and speech must drain within 15 s, so the");
    console.log("rest is released automatically after 12 s. Q exits completed review.");
  }
} else if (respond) {
  console.log(
    "Tunggu completed review. Tekan H lalu R untuk pertanyaan terakhir. Ketersediaan Anda perlu dikonfirmasi dan tidak ada saran untuk diucapkan.",
  );
  console.log(
    "Esc kembali ke Live. Tekan H, Up sekali, lalu R untuk klarifikasi. Ulangi dengan Up dua kali untuk jawaban tentang pilot.",
  );
  console.log(
    "Periksa kondisi uji staging dan batas pukul 12.00. Enter membuka sumber Inggris, Down memilih sumber pendukung, R kembali ke saran.",
  );
  console.log(
    "Coba 48 × 8 dan Page Down. Esc kembali ke Live dan Q keluar. Semua saran dan terjemahan disiapkan sebagai fixture offline.",
  );
} else if (understand) {
  console.log(
    "Tunggu completed review, lalu H untuk membuka caption terakhir. Tekan U untuk memeriksa komitmen bersyarat dan batas pukul 12.00.",
  );
  console.log(
    "Enter membuka sumber Inggris. U kembali ke penjelasan. Esc kembali ke Live dalam satu langkah.",
  );
  console.log(
    "Buka H lagi dan gunakan Up untuk memilih contoh unless, it, hold off, sign off, atau vet, lalu U.",
  );
  console.log(
    "Untuk contoh it, Enter membuka kalimat sumber. Down membuka konteks feature flag dan migrasi.",
  );
  console.log(
    "Coba 48 × 8, Page Down sampai akhir, lalu Esc dan Q. Semua penjelasan berasal dari fixture offline.",
  );
} else if (catchUp) {
  console.log(
    "Wait for completed review in the terminal. The Indonesian caption translations arrive one by one.",
  );
  console.log(
    "History comparison: press H, Up four times to the opening caption, then M to mark it.",
  );
  console.log(
    "Use Down to read each retained caption and find the latest rollout decision, condition, and open question.",
  );
  console.log(
    "Catch Up comparison: press C. At 100 × 24, read the three Indonesian claims together.",
  );
  console.log(
    "Press Down to select Status diskusi, then Enter for the exact English original. C returns to the recap.",
  );
  console.log(
    "Resize to 48 × 8. Use PgUp/PgDn as needed. Esc returns to Live. Q exits completed review.",
  );
} else {
  console.log("Expected timeline");
  console.log("  0s    source partial arrives and updates");
  console.log("  1s    first utterance completes and is translated");
  console.log("  1s    second utterance arrives and is translated");
  console.log("  2s    the source ends and the session holds a completed review");
  console.log("");
  console.log("Controls in the terminal: H history, ↑ ↓ select, PgUp PgDn scroll,");
  console.log("O original or translation, D diagnostics, Esc live, Q exit or stop, Ctrl-C cancel.");
  console.log(
    "For a long caption, open History, select the first caption, and page at about 60 columns.",
  );
}
console.log("");
console.log("Press Ctrl-C here to stop the loopback servers.");

let scheduled = false;
let streamed = false;
const segments = Object.values(meetingSegments).slice(1);
const pending = [];
let turnId = 1;
let queued = 0;
let paced;
let ended = false;
const finishMeeting = () => {
  if (streamed || !ended || queued < segments.length || pending.length > 0 || paced) return;
  streamed = true;
  console.log("  [walkthrough] meeting ended, closing the speech stream");
  muse.complete();
};
const deliver = () => {
  const turn = pending.shift();
  const startedAt = muse.events.find((event) => event.type === "first-audio")?.ms ?? 0;
  muse.turn(++turnId, turn.source, undefined, Math.round(performance.now() - startedAt));
};
const deliverPaced = () => {
  paced = undefined;
  deliver();
  if (pending.length > 0) paced = setTimeout(deliverPaced, humanPacedMeeting.turnIntervalMs);
  finishMeeting();
};
const deliverAll = () => {
  clearTimeout(paced);
  paced = undefined;
  while (pending.length > 0) deliver();
  finishMeeting();
};
const releaseSegment = () => {
  if (!scheduled || queued === segments.length) return;
  if (pending.length > 0) {
    console.log("  [walkthrough] the current segment is still being spoken");
    return;
  }
  pending.push(...segments[queued]);
  queued += 1;
  console.log(`  [walkthrough] segment ${queued + 1} of ${segments.length + 1} released`);
  if (humanPace) deliverPaced();
  else deliverAll();
};
if (meeting) process.stdin.setEncoding("utf8").on("data", releaseSegment);
changes.on("change", () => {
  const firstAudio = muse.events.find((event) => event.type === "first-audio");
  if (firstAudio !== undefined && !scheduled) {
    scheduled = true;
    if (meeting) {
      setTimeout(() => muse.final(), 400);
      return;
    }
    if (assistanceTurns) {
      setTimeout(() => muse.final(), 400);
      setTimeout(() => {
        for (const [index, turn] of assistanceTurns.slice(1).entries()) {
          muse.turn(index + 2, turn.source, undefined, 550 + 100 * index);
        }
      }, 1_300);
      return;
    }
    if (catchUp) {
      setTimeout(() => muse.final(), 400);
      setTimeout(() => {
        for (const [index, text] of catchUpEvidence.entries()) {
          muse.turn(index + 2, text, undefined, 650 + 200 * index);
        }
      }, 1_300);
      return;
    }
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
  if (meeting) {
    if (!ended && muse.events.some((event) => event.type === "input-ended")) {
      ended = true;
      setTimeout(() => {
        if (queued === segments.length && pending.length === 0) return;
        console.log("  [walkthrough] the speech drain bound is near; releasing the rest");
        while (queued < segments.length) pending.push(...segments[queued++]);
        deliverAll();
      }, 12_000).unref();
    }
    finishMeeting();
    return;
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
