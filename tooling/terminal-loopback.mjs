import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { WebSocketServer } from "ws";

export const shortSource = "Hold crate nineteen at the second gate.";
export const shortTranslation = "Tahan peti sembilan belas di gerbang kedua.";
export const partialText = "Hold crate nineteen";
export const mergedSource = [
  shortSource,
  "María will count 19 sealed crates before 08:30, and I will verify her totals.",
  "If the inspector signs the form, move only the blue crates to bay four.",
  "If the scale reports more than 24 kilograms, leave that crate on the pallet.",
  "The driver agreed to wait until the green flag is visible from the south gate.",
  "Record each discrepancy, including any seal marked café or Ω, in the paper ledger.",
  "Do not reopen the quarantine lane after the inspector leaves.",
  "The final commitment is to hold the shipment unless both signatures are present.",
].join(" ");
export const mergedTranslation = [
  shortTranslation,
  "María akan menghitung 19 peti tersegel sebelum pukul 08:30, dan saya akan memeriksa jumlahnya.",
  "Jika pemeriksa menandatangani formulir, pindahkan hanya peti biru ke ruang empat.",
  "Jika timbangan menunjukkan lebih dari 24 kilogram, biarkan peti itu di atas palet.",
  "Pengemudi setuju menunggu hingga bendera hijau terlihat dari gerbang selatan.",
  "Catat setiap selisih, termasuk segel bertanda café atau Ω, di buku catatan.",
  "Jangan buka kembali jalur karantina setelah pemeriksa pergi.",
  "Komitmen terakhir adalah menahan kiriman kecuali kedua tanda tangan tersedia.",
].join(" ");

export function makeWavFixture(root, seconds = 2, name = "fixture.wav") {
  const sampleRate = 24_000;
  const frames = sampleRate * seconds;
  const pcm = Buffer.alloc(frames * 2);
  for (let index = 0; index < frames; index += 1) {
    pcm.writeInt16LE(
      Math.round(0.3 * 32767 * Math.sin((2 * Math.PI * 440 * index) / sampleRate)),
      index * 2,
    );
  }
  const fmt = Buffer.alloc(24);
  fmt.write("fmt ");
  fmt.writeUInt32LE(16, 4);
  fmt.writeUInt16LE(1, 8);
  fmt.writeUInt16LE(1, 10);
  fmt.writeUInt32LE(sampleRate, 12);
  fmt.writeUInt32LE(sampleRate * 2, 16);
  fmt.writeUInt16LE(2, 20);
  fmt.writeUInt16LE(16, 22);
  const data = Buffer.alloc(8);
  data.write("data");
  data.writeUInt32LE(pcm.length, 4);
  const body = Buffer.concat([fmt, data, pcm]);
  const riff = Buffer.alloc(8);
  riff.write("RIFF");
  riff.writeUInt32LE(4 + body.length, 4);
  const path = join(root, name);
  writeFileSync(path, Buffer.concat([riff, Buffer.from("WAVE"), body]));
  return { path, pcmSha256: createHash("sha256").update(pcm).digest("hex") };
}

export function startMuse(changes, sourceText) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  const events = [];
  let socket;
  let activeTurn = 0;
  let inputEnded = false;
  const note = (type, detail = {}) => {
    events.push({ type, ms: performance.now(), ...detail });
    changes.emit("change");
  };
  const send = (payload) => socket.send(JSON.stringify(payload));
  server.on("connection", (client) => {
    socket = client;
    activeTurn += 1;
    let bytes = 0;
    client.on("close", () => note("socket-closed"));
    client.once("message", () => {
      send({ sessionId: `terminal-smoke-${activeTurn}` });
      note("handshake");
      client.on("message", (data, binary) => {
        if (binary) {
          if (bytes === 0) {
            note("first-audio");
            send({ type: "speechStart", turnId: activeTurn, audioProcessedMs: 0 });
            send({
              type: "transcript",
              transcript: partialText,
              final: false,
              audioProcessedMs: 50,
            });
          }
          bytes += data.length;
        } else if (data.toString().includes("endStream")) {
          inputEnded = true;
          note("input-ended", { bytes });
        }
      });
    });
  });
  return {
    server,
    events,
    listening: once(server, "listening"),
    partial: (text, audioProcessedMs = 50) => {
      send({ type: "transcript", transcript: text, final: false, audioProcessedMs });
      note("partial", { turnId: activeTurn });
    },
    final: (text = sourceText) => {
      const final = {
        type: "speechComplete",
        turnId: activeTurn,
        transcript: text,
        audioProcessedMs: 100,
      };
      send(final);
      send(final);
      note("final");
    },
    turn: (turnId, text, partial, audioProcessedMs) => {
      send({ type: "speechStart", turnId, audioProcessedMs });
      if (partial !== undefined) {
        send({ type: "transcript", transcript: partial, final: false, audioProcessedMs });
      }
      send({
        type: "speechComplete",
        turnId,
        transcript: text,
        audioProcessedMs: audioProcessedMs + 100,
      });
      note("turn", { turnId });
    },
    reconnect: () => socket.close(1011, "synthetic reconnect"),
    complete: () => {
      assert.equal(inputEnded, true);
      socket.close(1000);
    },
  };
}

export function startTranslation(changes, fail, translatedText, releaseAfterMs) {
  const requests = [];
  let disconnected = 0;
  let pending;
  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    response.on("close", () => {
      disconnected += 1;
      changes.emit("change");
    });
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString());
      requests.push(body);
      pending = { response, body };
      if (fail) {
        response.writeHead(503, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "synthetic provider failure" } }));
      } else if (releaseAfterMs !== undefined) {
        setTimeout(() => {
          if (pending?.body === body) release();
        }, releaseAfterMs).unref();
      }
      changes.emit("change");
    });
  });
  server.listen(0, "127.0.0.1");
  function sourceOf(body) {
    const message = body.messages.find((entry) => entry.role === "user");
    return message === undefined ? "" : JSON.parse(message.content).source;
  }
  function release() {
    if (pending === undefined) return;
    const { response, body } = pending;
    pending = undefined;
    const text =
      typeof translatedText === "function" ? translatedText(sourceOf(body)) : translatedText;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        id: "terminal-smoke",
        object: "chat.completion",
        model: "gpt-6.1-terra",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: JSON.stringify({ translation: text }),
            },
            finish_reason: "stop",
          },
        ],
      }),
    );
  }
  return {
    server,
    requests,
    listening: once(server, "listening"),
    get disconnected() {
      return disconnected;
    },
    release: () => {
      if (pending === undefined || pending.response.destroyed) {
        throw new Error("no translation request is pending");
      }
      release();
    },
  };
}

export const catchUpEvidence = [
  "Tentatively Friday at 18:00 WIB.",
  "Friday at 18:00 WIB was tentative.",
  "Cancel Friday. Pilot Monday at 10:00 WIB only if the two-worker staging test passes.",
  "Who will verify the two-worker test? The owner hasn't been confirmed.",
];

export const catchUpAnchor = "We are discussing the release.";
export const catchUpNewer = "The test result still has not arrived.";
export const catchUpTranslationsId = new Map([
  [catchUpAnchor, "Kita sedang membahas rilis."],
  [catchUpEvidence[0], "Untuk sementara, rilis dijadwalkan Jumat pukul 18.00 WIB."],
  [catchUpEvidence[1], "Jadwal Jumat pukul 18.00 WIB masih tentatif."],
  [
    catchUpEvidence[2],
    "Batalkan jadwal Jumat. Pilot Senin pukul 10.00 WIB hanya jika uji staging dengan dua worker lulus.",
  ],
  [
    catchUpEvidence[3],
    "Siapa yang akan memverifikasi uji dengan dua worker? Penanggung jawabnya belum dikonfirmasi.",
  ],
  [catchUpNewer, "Hasil uji belum tersedia."],
]);

export const catchUpClaims = {
  en: [
    "Friday's tentative release was cancelled.",
    "Monday 10:00 WIB pilot only if the two-worker staging test passes.",
    "Who will verify the test? The owner is unconfirmed.",
  ],
  id: [
    "Rencana rilis Jumat dibatalkan.",
    "Pilot hari Senin pukul 10.00 WIB hanya boleh dimulai jika uji staging dengan dua worker lulus.",
    "Siapa yang akan memverifikasi hasil uji? Penanggung jawabnya belum dikonfirmasi.",
  ],
};
