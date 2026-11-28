import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import stripAnsi from "strip-ansi";

import {
  makeWavFixture,
  mergedSource,
  mergedTranslation,
  partialText,
  shortSource,
  shortTranslation,
  startMuse,
  startTranslation,
} from "./terminal-loopback.mjs";

const cli = fileURLToPath(new URL("../dist/bootstrap/main.js", import.meta.url));
const evidenceRoot =
  process.env.URBUDDY_TERMINAL_EVIDENCE ?? mkdtempSync(join(tmpdir(), "urbuddy-terminal-"));
mkdirSync(evidenceRoot, { recursive: true });

const relay = String.raw`
import errno, fcntl, json, os, pty, select, struct, sys, termios
def resize(fd, rows, columns):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, columns, 0, 0))
pid, master = pty.fork()
if pid == 0:
    resize(1, int(os.environ["URBUDDY_PTY_ROWS"]), int(os.environ["URBUDDY_PTY_COLUMNS"]))
    os.execv(sys.argv[1], sys.argv[1:])
while True:
    ready, _, _ = select.select([master, sys.stdin], [], [])
    if master in ready:
        try:
            data = os.read(master, 65536)
        except OSError as error:
            if error.errno != errno.EIO:
                raise
            break
        if not data:
            break
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()
    if sys.stdin in ready:
        line = sys.stdin.readline()
        if not line:
            os.close(master)
            break
        command = json.loads(line)
        if isinstance(command, str):
            os.write(master, command.encode())
        else:
            resize(master, *command)
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))
`;

async function runCase(name, fixture) {
  const changes = new EventEmitter();
  const walkthrough = name === "walkthrough";
  const secondSource = "Call the warehouse before the second gate closes.";
  const secondTranslation = "Telepon gudang sebelum gerbang kedua ditutup.";
  const sourceText =
    name === "normal" || name === "provider-failure" || walkthrough ? mergedSource : shortSource;
  const translatedText = name === "normal" ? mergedTranslation : shortTranslation;
  const muse = startMuse(changes, sourceText);
  const translator = startTranslation(
    changes,
    name === "provider-failure",
    walkthrough
      ? (source) => (source === secondSource ? secondTranslation : mergedTranslation)
      : translatedText,
  );
  await Promise.all([muse.listening, translator.listening]);
  const child = spawn(
    "python3",
    [
      "-c",
      relay,
      process.execPath,
      cli,
      "--allow-egress",
      "transcribe",
      "--file",
      fixture.path,
      "--translate",
      "--interactive",
    ],
    {
      env: {
        PATH: process.env.PATH,
        TERM: "xterm-256color",
        FORCE_COLOR: "1",
        URBUDDY_PTY_ROWS: walkthrough ? "8" : "24",
        URBUDDY_PTY_COLUMNS: walkthrough ? "48" : "100",
        URBUDDY_TRANSCRIBE_ENDPOINT: `ws://127.0.0.1:${muse.server.address().port}`,
        URBUDDY_TRANSLATE_ENDPOINT: `http://127.0.0.1:${translator.server.address().port}/v1`,
      },
      timeout: 60_000,
    },
  );
  let exited = false;
  const close = once(child, "close").then((result) => {
    exited = true;
    changes.emit("change");
    return result;
  });
  let output = "";
  let errors = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    output += chunk;
    changes.emit("change");
  });
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    errors += chunk;
  });
  const command = (data) => child.stdin.write(`${JSON.stringify(data)}\n`);
  const checked = [];
  const wait = async (label, predicate) => {
    const signal = AbortSignal.timeout(7_000);
    try {
      while (!predicate()) {
        assert(!exited, "PTY exited early");
        await once(changes, "change", { signal });
      }
      checked.push(label);
    } catch (error) {
      throw new Error(`${name}: ${label} failed`, { cause: error });
    }
  };
  const frame = (stage) => writeFileSync(join(evidenceRoot, `${name}-${stage}.ansi`), output);
  const plain = () => stripAnsi(output);
  const latestFrame = (offset = 0) => {
    const end = output.lastIndexOf("\x1b[?2026l");
    const start = output.lastIndexOf("\x1b[?2026h", end);
    return start < offset || end < 0 ? "" : stripAnsi(output.slice(start, end));
  };
  const commandAndWait = async (data, required) => {
    const offset = output.length;
    command(data);
    await wait(required, () => stripAnsi(output.slice(offset)).includes(required));
  };
  const commandAndWaitGone = async (data, gone) => {
    const offset = output.length;
    command(data);
    await wait(`gone ${gone}`, () => {
      const frame = latestFrame(offset);
      return frame.length > 0 && !frame.includes(gone);
    });
  };
  const page = () => {
    const lastTitle = output.lastIndexOf("urbuddy");
    if (lastTitle === -1) return;
    const lines = stripAnsi(output.slice(lastTitle)).split(/\r?\n/);
    const end = lines.findIndex((line) => /^\s*Lines \d+-\d+\/\d+\s*$/.test(line));
    if (end < 0) return;
    const [first, last, total] = lines[end].match(/\d+/g).map(Number);
    if (first === undefined || last === undefined || total === undefined) return;
    const before = lines.slice(0, end).filter((line) => line.trim().length > 0);
    const text = before.slice(-(last - first + 1));
    if (text.length === last - first + 1) return { first, last, total, text };
  };
  const inspect = async (label, expected) => {
    const seen = new Map();
    let last = 0;
    do {
      await wait(`complete ${label} lines after ${last}`, () => {
        const current = page();
        return current !== undefined && current.last > last;
      });
      const current = page();
      for (const [index, line] of current.text.entries()) seen.set(current.first + index, line);
      last = current.last;
      if (last === current.total) {
        assert.equal(seen.size, current.total);
        break;
      }
      command("\x1b[6~");
    } while (true);
    const reconstructed = [...seen]
      .sort(([left], [right]) => left - right)
      .map(([, line]) => line)
      .join(" ");
    assert.equal(reconstructed.replace(/\s+/g, " ").trim(), expected);
    frame(label);
  };
  try {
    await wait("source partial rendered", () => plain().includes(`${partialText} …`));
    assert.equal(translator.requests.length, 0);
    if (walkthrough) {
      await commandAndWait("d", "source gaps");
      const longPartial = "Latest long partial " + mergedSource.repeat(2);
      const longAt = output.length;
      muse.partial(longPartial);
      await wait("long partial rendered", () =>
        latestFrame(longAt).includes("Latest long partial"),
      );
      frame("48x8");
      const narrow = latestFrame();
      await commandAndWait([24, 100], "D diagnostics");
      await commandAndWaitGone("d", "source gaps");
      muse.final();
      await wait("first walkthrough request", () => translator.requests.length === 1);
      translator.release();
      await wait("first walkthrough translation", () =>
        plain().includes("Tahan peti sembilan belas"),
      );
      muse.turn(2, secondSource, "Call the warehouse", 1400);
      await wait("second walkthrough request", () => translator.requests.length === 2);
      translator.release();
      await wait("source input ended", () =>
        muse.events.some((event) => event.type === "input-ended"),
      );
      muse.complete();
      await wait(
        "walkthrough review",
        () => latestFrame().includes("completed review") && translator.disconnected === 2,
      );
      frame("100x24");
      const latest = latestFrame();
      assert(latest.includes("Tahan peti sembilan belas") && latest.includes(secondTranslation));
      assert(
        narrow.includes("source gaps") &&
          narrow.includes("h history") &&
          narrow.includes("Esc · q"),
        "long current speech and diagnostics must leave the controls visible",
      );
      const preflight = output.slice(0, output.indexOf(partialText));
      assert.match(
        stripAnsi(preflight).replace(/\s+/g, " "),
        /local OpenAI test endpoint.*auto → id.*gpt-6\.1-terra/,
      );
      assert(!output.includes('"msg":"app started"'), "operational log reached an active surface");
      command("q");
      assert.deepEqual(await close, [0, null]);
      assert(
        output.includes('"msg":"app started"'),
        "the configured startup log should be delivered after teardown",
      );
      return { name, checked, status: child.exitCode, sourceEvents: muse.events };
    }
    if (name === "reconnect") {
      const reconnected = output.length;
      muse.reconnect();
      await wait("reconnect reported", () =>
        /\b[1-9]\d* gaps?\b/.test(stripAnsi(output.slice(reconnected))),
      );
      await wait(
        "second speech connection",
        () => muse.events.filter((event) => event.type === "first-audio").length === 2,
      );
    }
    if (name === "normal") await commandAndWait("h", "Lines 1-");
    if (name === "provider-failure") await commandAndWait([8, 48], "h history · ↑↓ · PgUp/PgDn");
    const finalized = output.length;
    muse.final();
    await wait("exactly one final request", () => translator.requests.length === 1);
    if (name !== "provider-failure") {
      await wait("pending source and translation", () =>
        stripAnsi(output.slice(finalized)).includes("translation pending"),
      );
    }
    const [request] = translator.requests;
    assert.equal(request.max_completion_tokens, 1024);
    const payload = JSON.parse(request.messages.find((message) => message.role === "user").content);
    assert.equal(payload.source, sourceText);

    if (name === "q" || name === "ctrl-c") {
      assert.equal(translator.disconnected, 0);
      await commandAndWait([8, 48], "h history · ↑↓ · PgUp/PgDn");
      const stopped = output.length;
      command(name === "q" ? "q" : "\x03");
      await wait("translation request settled", () => translator.disconnected === 1);
      await wait("stopped surface", () => output.slice(stopped).includes("stopped"));
      await wait("unavailable indicator and session counter visible", () => {
        const plain = stripAnsi(output.slice(stopped));
        return plain.includes("translation unavailable") && plain.includes("untranslated");
      });
    } else {
      if (name === "provider-failure") {
        await wait("failure with source visible", () => plain().includes("translation failed"));
        await wait("failure indicator and session counter visible", () => {
          const plain = stripAnsi(output);
          return /translation failed: provider-failed/i.test(plain) && /\b1 failed\b/.test(plain);
        });
      } else {
        const released = output.length;
        translator.release();
        await wait("delayed independent translation publication", () =>
          stripAnsi(output.slice(released)).includes(shortTranslation),
        );
      }
      if (name === "normal") {
        assert(
          output.lastIndexOf("Lines 1-") > output.lastIndexOf("translation pending"),
          "translation should preserve the selected history caption",
        );
      }
      await wait("paced WAV stream finished", () =>
        muse.events.some((event) => event.type === "input-ended"),
      );
      if (name !== "reconnect") {
        const first = muse.events.find((event) => event.type === "first-audio");
        const ended = muse.events.find((event) => event.type === "input-ended");
        assert.equal(ended.bytes, 96_000);
        assert(ended.ms - first.ms >= 1_500, "source should stream at normal speed");
      }
      muse.complete();
      await wait(
        "completed review after provider settlement",
        () =>
          stripAnsi(output).includes("completed review") &&
          muse.server.clients.size === 0 &&
          translator.disconnected === 1,
      );
      assert(!exited);
      if (name === "normal") {
        await inspect("review-translation-wide", translatedText);
        await commandAndWait("o", "original");
        await inspect("review-original-wide", sourceText);
        await commandAndWait("d", "history rows expired");
        frame("review-diagnostics");
        await commandAndWaitGone("d", "source gaps");
        await commandAndWait("\x1b", "live · completed review");
        await commandAndWait([8, 48], "h history · ↑↓ · PgUp/PgDn");
        await commandAndWait("h", "Lines 1-");
        await inspect("review-original-narrow", sourceText);
        await commandAndWait("o", "translation");
        await inspect("review-translation-narrow", translatedText);
      } else {
        await commandAndWait("h", "Lines 1-");
      }
      if (name === "normal") {
        for (const [label, rows, columns] of [
          ["viewport-160x40", 40, 160],
          ["viewport-100x24", 24, 100],
          ["viewport-60x16", 16, 60],
          ["viewport-48x8", 8, 48],
        ]) {
          const offset = output.length;
          command([rows, columns]);
          await wait(`${label} rendered`, () => output.length > offset);
          frame(label);
        }
        const restored = output.length;
        command([24, 100]);
        await wait("viewport restored", () => output.length > restored);
      }
      frame("completed-review");
      command(name === "reconnect" ? "\x03" : "q");
    }
    assert.deepEqual(await close, [name === "ctrl-c" || name === "reconnect" ? 130 : 0, null]);
    if (name === "q" || name === "ctrl-c") assert(!plain().includes(translatedText));
    assert.equal(translator.requests.length, 1);
    assert.equal(translator.disconnected, 1);
    assert.equal(muse.server.clients.size, 0);
    return { name, checked, status: child.exitCode, sourceEvents: muse.events };
  } finally {
    writeFileSync(join(evidenceRoot, `${name}.ansi`), output);
    writeFileSync(join(evidenceRoot, `${name}.stderr.txt`), errors);
    child.stdin.end();
    await close;
    for (const socket of muse.server.clients) socket.terminate();
    translator.server.closeAllConnections();
    await Promise.all([
      new Promise((resolve) => muse.server.close(resolve)),
      new Promise((resolve) => translator.server.close(resolve)),
    ]);
  }
}

const fixture = makeWavFixture(evidenceRoot);
assert.equal(fixture.pcmSha256, "f2a7976c8cf240b27df7b8201ae31040a67b319479d25073c83c8d786f1e3a28");
const results = [];
const cases = ["walkthrough", "normal", "provider-failure", "q", "ctrl-c", "reconnect"];
for (const name of cases) {
  results.push(await runCase(name, fixture));
}
writeFileSync(join(evidenceRoot, "manifest.json"), `${JSON.stringify({ results }, null, 2)}\n`);
console.log(`smoke-terminal: PASS evidence=${evidenceRoot}`);
