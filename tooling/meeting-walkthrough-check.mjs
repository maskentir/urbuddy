import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { humanPacedMeeting, meetingSegments } from "./meeting-fixtures.mjs";
import { ptyRelay, TerminalViewport } from "./terminal-viewport.mjs";

const humanPace = process.argv.includes("--human-pace");
const evidenceRoot =
  process.env.URBUDDY_TERMINAL_EVIDENCE ?? mkdtempSync(join(tmpdir(), "urbuddy-meeting-"));
mkdirSync(evidenceRoot, { recursive: true });
const walkthroughScript = fileURLToPath(new URL("./terminal-walkthrough.mjs", import.meta.url));
const timeoutMs = humanPace ? 90_000 : 5_000;
const phase = humanPace ? "listening" : "completed review";

const changes = new EventEmitter();
const walkthrough = spawn(
  process.execPath,
  [walkthroughScript, "--meeting", ...(humanPace ? ["--human-pace"] : [])],
  { env: { ...process.env, URBUDDY_WALKTHROUGH_ROOT: join(evidenceRoot, "fixture") } },
);
let log = "";
for (const stream of [walkthrough.stdout, walkthrough.stderr]) {
  stream.setEncoding("utf8").on("data", (chunk) => {
    log += chunk;
    changes.emit("change");
  });
}
while (!log.includes("Ctrl-C here")) await once(changes, "change");
const shell = log
  .split("\n")
  .find((line) => line.includes("URBUDDY_TRANSCRIBE_ENDPOINT"))
  ?.trim();
assert(shell, "the walkthrough prints the terminal command");

const child = spawn("python3", ["-c", ptyRelay, "/bin/sh", "-c", shell], {
  env: {
    PATH: process.env.PATH,
    TERM: "xterm-256color",
    FORCE_COLOR: "1",
    URBUDDY_PTY_ROWS: "24",
    URBUDDY_PTY_COLUMNS: "100",
    URBUDDY_PTY_PREFILL: "0",
  },
});
let exited = false;
const close = once(child, "close").then((result) => {
  exited = true;
  changes.emit("change");
  return result;
});
const startedAt = performance.now();
const elapsed = () => Math.round(performance.now() - startedAt);
const screen = new TerminalViewport(24, 100);
const backlog = [];
let sampledAt = 0;
let output = "";
let errors = "";
child.stdout.setEncoding("utf8").on("data", (chunk) => {
  output += chunk;
  screen.feed(chunk);
  const complete = screen.after(sampledAt);
  if (complete.includes("urbuddy")) {
    sampledAt = screen.frame.offset;
    const untranslated = Number(complete.match(/(\d+) untranslated/)?.[1] ?? 0);
    if (backlog.at(-1)?.untranslated !== untranslated)
      backlog.push({ ms: elapsed(), untranslated });
  }
  changes.emit("change");
});
child.stderr.setEncoding("utf8").on("data", (chunk) => (errors += chunk));

const checks = [];
const flat = (text) => text.replace(/\s+/g, " ");
const frame = () => screen.after(0);
const key = (data) => {
  if (Array.isArray(data)) screen.resize(...data);
  child.stdin.write(`${JSON.stringify(data)}\n`);
};
const release = () => walkthrough.stdin.write("\n");
async function expect(label, predicate, limitMs = timeoutMs, after = 0) {
  const name = `${String(checks.length + 1).padStart(3, "0")}-${label.replace(/[^a-z0-9]+/gi, "-").slice(0, 60)}.txt`;
  try {
    const signal = AbortSignal.timeout(limitMs);
    while (!predicate(flat(screen.after(after)))) {
      assert(!exited, "PTY exited early");
      await once(changes, "change", { signal });
    }
  } catch (error) {
    throw new Error(`meeting walkthrough: ${label} failed`, { cause: error });
  } finally {
    writeFileSync(join(evidenceRoot, name), frame() + "\n");
  }
  checks.push({ ms: elapsed(), label, frame: name });
}
const has =
  (...texts) =>
  (current) =>
    texts.every((text) => current.includes(text));
const either = (turn) => (current) =>
  current.includes(turn.source) || current.includes(turn.translation);
const mode = (text) => (current) => current.slice(0, 140).includes(text);
const narrow = (text) => (current) => {
  const lines = frame()
    .split("\n")
    .filter((line) => line.trim());
  return lines.length <= 8 && lines.every((line) => line.length <= 48) && current.includes(text);
};
const press = async (data, label, predicate) => {
  const after = output.length;
  key(data);
  await expect(label, predicate, timeoutMs, after);
};

const [anchor] = meetingSegments.live;
const missed = meetingSegments.missed;
const understandTurns = meetingSegments.understand;
const [, question] = meetingSegments.question;
const [correction, revised, ambiguity, personal] = meetingSegments.correction;
const understandBase = 1 + missed.length;
const understandLatest = understandBase + understandTurns.length;
const total = Object.values(meetingSegments).flat().length;
const claimLabels = { stated: "Dinyatakan", inferred: "Inferensi", unknown: "Belum diketahui" };

try {
  await expect("1 live bilingual opening caption", has(anchor.translation));
  await press("h", "1 history opens on the opening", has("History · 1/1"));
  await press("m", "1 mark last understood", has("last understood"));
  await press("\x1b", "1 back to live", mode("live · listening"));

  release();
  await expect("2 missed finals arrive live", has(missed[3].translation));
  key("c");
  await expect(
    "2 catch up pending",
    (current) =>
      current.includes("Recovering context") || current.includes("Perubahan sejak penanda"),
  );
  release();
  await expect(
    "2 recap ready while speech continues",
    has("Perubahan sejak penanda", "Rencana rilis Jumat dibatalkan"),
  );
  await expect("2 recap discloses newer speech", has("newer"));
  await press([8, 48], "2 recap at 48x8", narrow("Perubahan"));
  await press([24, 100], "2 recap restored", has("Perubahan sejak penanda"));
  await press(
    "\r",
    "2 recap citation opens its English source",
    has("Citation 1/", missed[0].source),
  );
  await press(
    "m\x1b[B",
    "2 mark is inert during citation inspection",
    has("Citation 2/3", missed[1].source),
  );
  await press("c", "2 back to recap", has("Perubahan sejak penanda"));
  await press("\x1b", "2 back to live", mode("live · listening"));
  await press(
    "c",
    "2 fixture refuses a recap that covers newer speech",
    (current) => mode("Catch Up")(current) && current.includes("Insufficient verified evidence"),
  );
  await press("\x1b", "3 live", mode("live · listening"));

  await expect("3 understand segment delivered", either(understandTurns.at(-1)));
  for (const [index, turn] of understandTurns.entries()) {
    if (!turn.quote) continue;
    const position = understandBase + index + 1;
    await press(
      "h",
      `3 history for ${turn.quote}`,
      has(`History · ${understandLatest}/${understandLatest}`),
    );
    for (let at = understandLatest - 1; at >= position; at -= 1)
      await press("\x1b[A", `3 select ${at}`, has(`History · ${at}/${understandLatest}`));
    await press(
      "u",
      `3 understand ${turn.quote} at ${position}`,
      (current) =>
        mode("Understand")(current) &&
        turn.claims.every(([kind, text]) => current.includes(`${claimLabels[kind]} · ${text}`)),
    );
    await press("\x1b", `3 back to live from ${turn.quote}`, mode("live ·"));
  }

  await press(
    "h",
    "4 history at by noon",
    has(`History · ${understandLatest}/${understandLatest}`),
  );
  await press(
    "u",
    "4 understand by noon",
    (current) => mode("Understand")(current) && current.includes("Dinyatakan"),
  );
  await press([8, 48], "4 understand at 48x8", narrow("as of"));
  await press([24, 100], "4 understand restored", mode("Understand"));
  release();
  await expect(
    "4 understand discloses newer speech while open",
    (current) => mode("Understand")(current) && current.includes("newer"),
  );
  await press("\x1b", "4 back to live", mode("live ·"));
  const questionAt = understandLatest + 2;
  await expect("4 question arrives", either(question));
  await press("h", "4 history at the question", has(`History · ${questionAt}/${questionAt}`));
  await press("r", "4 grounded reply", has(question.reply, question.explanation));
  release();
  await expect(
    "5 correction withdraws the reply",
    (current) => current.includes("Konteks berubah") && !current.includes(question.reply),
  );
  await press("r", "5 fixture refuses the refreshed question", has("Bukti tidak cukup"));
  await press("\x1b", "5 back to live", mode("live ·"));
  await expect("5 correction segment delivered", either(personal));
  if (!humanPace) await expect("5 meeting completes", has("completed review"), 15_000);
  for (const [distance, turn] of [personal, ambiguity, revised].entries()) {
    await press("h", `5 history for ${turn.outcome}`, has(`History · ${total}/${total}`));
    for (let index = 0; index < distance; index += 1)
      await press(
        "\x1b[A",
        `5 select ${total - index - 1}`,
        has(`History · ${total - index - 1}/${total}`),
      );
    await press(
      "r",
      `5 respond ${turn.outcome}`,
      (current) =>
        current.includes(turn.explanation) &&
        (turn.reply === undefined || current.includes(turn.reply)),
    );
    if (turn.outcome === "needs-user-input")
      await expect("5 availability offers no reply", (current) => !current.includes("Saran (EN)"));
    if (turn === revised) {
      await press("\r", "5 grounded source", has("Respond source 1/2"));
      await press("\x1b[B", "5 grounded support is the correction", has(correction.source));
      await press("r", "5 back to the reply", mode("Respond"));
      await press([8, 48], "5 respond at 48x8", narrow("Respond"));
      await press([24, 100], "5 respond restored", mode("Respond"));
    }
    await press("\x1b", `5 back to live from ${turn.outcome}`, mode(`live · ${phase}`));
  }
  if (humanPace) {
    await expect(
      "6 the full synthetic source settles into completed review",
      mode("live · completed review"),
      (humanPacedMeeting.seconds + 60) * 1_000,
    );
    await press("h", "6 history retains every final", has(`History · ${total}/${total}`));
    await press("\x1b", "6 back to live", mode("live · completed review"));
  }
  key("q");
  assert.deepEqual(await close, [0, null]);
  assert(!screen.alternate && screen.cursorVisible);
  const peak = Math.max(...backlog.map((sample) => sample.untranslated));
  writeFileSync(
    join(evidenceRoot, "manifest.json"),
    `${JSON.stringify({ humanPace, checks, backlog, peak, walkthrough: log }, null, 2)}\n`,
  );
  console.log(
    `meeting-walkthrough: PASS pace=${humanPace ? "human" : "machine"} checks=${checks.length} ` +
      `untranslated-peak=${peak} elapsed=${elapsed()}ms evidence=${evidenceRoot}`,
  );
} finally {
  writeFileSync(join(evidenceRoot, "pty.ansi"), output);
  writeFileSync(join(evidenceRoot, "pty.stderr.txt"), errors);
  child.stdin.end();
  if (!exited) child.kill();
  await close;
  walkthrough.kill("SIGINT");
  if (walkthrough.exitCode === null) await once(walkthrough, "close");
}
