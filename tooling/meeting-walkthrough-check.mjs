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
const baseline = process.argv.includes("--baseline");
const evidenceRoot =
  process.env.URBUDDY_TERMINAL_EVIDENCE ?? mkdtempSync(join(tmpdir(), "urbuddy-meeting-"));
mkdirSync(evidenceRoot, { recursive: true });
const walkthroughScript = fileURLToPath(new URL("./terminal-walkthrough.mjs", import.meta.url));
const timeoutMs = humanPace ? 90_000 : 5_000;
const phase = humanPace ? "listening" : "completed review";

const startupMs = humanPace ? 60_000 : 15_000;
const stopGraceMs = 5_000;

const changes = new EventEmitter();
const evidence = { log: "", output: "", errors: "" };
const startedAt = performance.now();
const elapsed = () => Math.round(performance.now() - startedAt);

function track(name, proc) {
  const tracked = { name, proc, exit: undefined };
  tracked.settled = new Promise((resolve) => {
    const settle = (exit) => {
      if (tracked.exit !== undefined) return;
      tracked.exit = exit;
      changes.emit("change");
      resolve(exit);
    };
    proc.once("error", (error) => settle({ error: error.message }));
    proc.once("close", (code, signal) => settle({ code, signal }));
  });
  proc.stdin.on("error", (error) => (evidence.errors += `${name} stdin: ${error.message}\n`));
  return tracked;
}

async function stop(tracked, signal) {
  if (tracked.exit !== undefined) return;
  tracked.proc.kill(signal);
  const grace = AbortSignal.timeout(stopGraceMs);
  const stopped = await Promise.race([
    tracked.settled.then(() => true),
    once(grace, "abort").then(() => false),
  ]);
  if (stopped) return;
  evidence.errors += `${tracked.name} ignored ${signal} for ${stopGraceMs} ms; sending SIGKILL\n`;
  tracked.proc.kill("SIGKILL");
  await tracked.settled;
}

const walkthrough = track(
  "walkthrough",
  spawn(
    process.execPath,
    [
      walkthroughScript,
      "--meeting",
      ...(humanPace ? ["--human-pace"] : []),
      ...(baseline ? ["--baseline"] : []),
    ],
    {
      env: { ...process.env, URBUDDY_WALKTHROUGH_ROOT: join(evidenceRoot, "fixture") },
    },
  ),
);
for (const stream of [walkthrough.proc.stdout, walkthrough.proc.stderr]) {
  stream.setEncoding("utf8").on("data", (chunk) => {
    evidence.log += chunk;
    changes.emit("change");
  });
}
let pty;
const screen = new TerminalViewport(24, 100);
const backlog = [];
let sampledAt = 0;

function unexpectedExit() {
  const exited = [walkthrough, pty].find((tracked) => tracked?.exit !== undefined);
  return exited && `${exited.name} exited early: ${JSON.stringify(exited.exit)}`;
}

async function waitFor(label, condition, limitMs) {
  const signal = AbortSignal.timeout(limitMs);
  try {
    while (!condition()) {
      const exit = unexpectedExit();
      if (exit) throw new Error(exit);
      await once(changes, "change", { signal });
    }
  } catch (error) {
    const cause = signal.aborted ? new Error(`timed out after ${limitMs} ms`) : error;
    throw new Error(`meeting walkthrough: ${label} failed`, { cause });
  }
}

function startPty() {
  const shell = evidence.log
    .split("\n")
    .find((line) => line.includes("URBUDDY_TRANSCRIBE_ENDPOINT"))
    ?.trim();
  assert(shell, "the walkthrough prints the terminal command");
  pty = track(
    "pty",
    spawn("python3", ["-c", ptyRelay, "/bin/sh", "-c", shell], {
      env: {
        PATH: process.env.PATH,
        TERM: "xterm-256color",
        FORCE_COLOR: "1",
        URBUDDY_PTY_ROWS: "24",
        URBUDDY_PTY_COLUMNS: "100",
        URBUDDY_PTY_PREFILL: "0",
      },
    }),
  );
  pty.proc.stdout.setEncoding("utf8").on("data", (chunk) => {
    evidence.output += chunk;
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
  pty.proc.stderr.setEncoding("utf8").on("data", (chunk) => (evidence.errors += chunk));
}

const checks = [];
const flat = (text) => text.replace(/\s+/g, " ");
const frame = () => screen.after(0);
const key = (data) => {
  if (Array.isArray(data)) screen.resize(...data);
  pty.proc.stdin.write(`${JSON.stringify(data)}\n`);
};
const release = () => walkthrough.proc.stdin.write("\n");
async function expect(label, predicate, limitMs = timeoutMs, after = 0) {
  const name = `${String(checks.length + 1).padStart(3, "0")}-${label.replace(/[^a-z0-9]+/gi, "-").slice(0, 60)}.txt`;
  try {
    await waitFor(label, () => predicate(flat(screen.after(after))), limitMs);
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
const narrow =
  (...requirements) =>
  (current) => {
    const lines =
      current === ""
        ? []
        : frame()
            .split("\n")
            .filter((line) => line.trim());
    if (
      !lines[0]?.includes("urbuddy") ||
      lines.length > 8 ||
      lines.some((line) => line.length > 48)
    )
      return false;
    const visible = flat(lines.join("\n"));
    for (const requirement of requirements) {
      const met =
        typeof requirement === "string" ? visible.includes(requirement) : requirement.test(visible);
      assert(met, `first 48 × 8 frame lacks ${requirement.label ?? requirement}`);
    }
    return true;
  };
const elapsedSeconds = (minutes, seconds) => Number(minutes) * 60 + Number(seconds);
const newerCoverage = {
  label: "newer · covers +m:ss–+m:ss with a start no later than its end",
  test: (visible) => {
    const match = visible.match(/(?:^| )newer · covers \+(\d+):([0-5]\d)–\+(\d+):([0-5]\d)(?: |$)/);
    return (
      match !== null && elapsedSeconds(match[1], match[2]) <= elapsedSeconds(match[3], match[4])
    );
  },
};
const press = async (data, label, predicate) => {
  const after = evidence.output.length;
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

async function checkBaseline() {
  await expect("baseline live has no Catch Up shortcut", (current) => {
    assert(!current.includes("catch up"), "baseline exposes Catch Up");
    return mode("live · listening")(current);
  });
  for (const [name, segment] of Object.entries(meetingSegments).slice(1)) {
    release();
    await expect(
      `baseline translates the final caption of the ${name} segment`,
      has(segment.at(-1).translation),
      humanPace ? timeoutMs : 15_000,
    );
  }
  await expect(
    "baseline meeting completes",
    mode("live · completed review"),
    humanPace ? (humanPacedMeeting.seconds + 60) * 1_000 : 15_000,
  );
  await press(
    "h",
    "baseline history retains every final with no assistance shortcuts",
    (current) => {
      if (!current.includes(`History · ${total}/${total} · translation`)) return false;
      assert.doesNotMatch(
        frame()
          .split("\n")
          .find((line) => line.includes("↑↓ select")) ?? "",
        /(?:^|\s)[MCUR](?:\s|$)/,
        "baseline history exposes assistance shortcuts",
      );
      return true;
    },
  );
  const original = has(`History · ${total}/${total} · original`, personal.source);
  await press("o", "baseline history opens the English original", original);
  await press(
    "d",
    "baseline diagnostics preserves History selection",
    (current) => original(current) && current.includes("source gaps"),
  );
  await press("\x1b", "baseline returns to Live", mode("live · completed review"));
}

async function checkAssistance() {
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
  await press(
    [8, 48],
    "2 recap at 48x8 shows coverage and the first claim",
    narrow(newerCoverage, "Rencana rilis Jumat dibatalkan."),
  );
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
  await press(
    [8, 48],
    "4 understand at 48x8 shows the claim first",
    narrow("as of", "“by noon”", "Dinyatakan · Saya akan mengirim"),
  );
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
      await press(
        [8, 48],
        "5 respond at 48x8 shows the reply first",
        narrow("Jawaban berbasis bukti", "Saran (EN) · No. Tuesday is possible"),
      );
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
}

let failure;
try {
  await waitFor("walkthrough startup", () => evidence.log.includes("Ctrl-C here"), startupMs);
  startPty();
  await expect("1 live bilingual opening caption", has(anchor.translation));
  if (baseline) await checkBaseline();
  else await checkAssistance();
  key("q");
  const exit = await Promise.race([
    pty.settled,
    once(AbortSignal.timeout(timeoutMs), "abort").then(() => undefined),
  ]);
  assert.deepEqual(exit, { code: 0, signal: null }, "q restores the shell and exits 0");
  assert(!screen.alternate && screen.cursorVisible);
} catch (error) {
  failure = error;
} finally {
  if (pty !== undefined) await stop(pty, "SIGTERM");
  await stop(walkthrough, "SIGINT");
  const peak = Math.max(0, ...backlog.map((sample) => sample.untranslated));
  writeFileSync(join(evidenceRoot, "pty.ansi"), evidence.output);
  writeFileSync(join(evidenceRoot, "pty.stderr.txt"), evidence.errors);
  writeFileSync(join(evidenceRoot, "walkthrough.log"), evidence.log);
  writeFileSync(
    join(evidenceRoot, "manifest.json"),
    `${JSON.stringify(
      {
        status: failure === undefined ? "pass" : "fail",
        ...(failure === undefined
          ? {}
          : { failure: failure.message, cause: String(failure.cause ?? "") }),
        humanPace,
        baseline,
        exits: { walkthrough: walkthrough.exit, pty: pty?.exit },
        checks,
        backlog,
        peak,
      },
      null,
      2,
    )}\n`,
  );
  const summary =
    `pace=${humanPace ? "human" : "machine"}${baseline ? " baseline" : ""} checks=${checks.length} ` +
    `untranslated-peak=${peak} elapsed=${elapsed()}ms evidence=${evidenceRoot}`;
  if (failure === undefined) console.log(`meeting-walkthrough: PASS ${summary}`);
  else {
    console.error(`meeting-walkthrough: FAIL ${summary}`);
    console.error(failure);
    process.exitCode = 1;
  }
}
