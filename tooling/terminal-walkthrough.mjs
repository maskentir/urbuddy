import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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

const fixture = makeWavFixture(root, 2, "walkthrough.wav");
assert.equal(
  fixture.pcmSha256,
  "f2a7976c8cf240b27df7b8201ae31040a67b319479d25073c83c8d786f1e3a28",
  "the bilingual loopback only accepts the hash-pinned synthetic fixture",
);
const changes = new EventEmitter();
const muse = startMuse(
  changes,
  assistanceTurns?.[0].source ?? (catchUp ? catchUpAnchor : mergedSource),
);
const translator = startTranslation(
  changes,
  false,
  (source) =>
    (assistanceTurns
      ? assistanceTurns.find((turn) => turn.source === source)?.translation
      : (catchUp ? catchUpTranslationsId : translations).get(source)) ?? "",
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
    ...(catchUp || assistanceTurns
      ? [catchUpEntry, fixture.path, respond ? "respond" : understand ? "understand" : "id"]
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
if (respond) {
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
changes.on("change", () => {
  const firstAudio = muse.events.find((event) => event.type === "first-audio");
  if (firstAudio !== undefined && !scheduled) {
    scheduled = true;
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
