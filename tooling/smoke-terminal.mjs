import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import stripAnsi from "strip-ansi";

import { respondTurns } from "./respond-fixtures.mjs";
import {
  catchUpAnchor,
  catchUpClaims,
  catchUpEvidence,
  catchUpNewer,
  catchUpTranslationsId,
  makeWavFixture,
  mergedSource,
  mergedTranslation,
  partialText,
  shortSource,
  shortTranslation,
  startMuse,
  startTranslation,
} from "./terminal-loopback.mjs";
import { TerminalViewport } from "./terminal-viewport.mjs";
import { understandTurns } from "./understand-fixtures.mjs";

const cli = fileURLToPath(new URL("../dist/bootstrap/main.js", import.meta.url));
const catchUpEntry = fileURLToPath(new URL("./catch-up-smoke-entry.mjs", import.meta.url));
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
    if os.environ["URBUDDY_PTY_PREFILL"] == "1":
        for index in range(90):
            print(f"prior shell output {index}", flush=True)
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
  const understand = name === "understand-id";
  const respond = name === "respond-id";
  const assistanceTurns = respond ? respondTurns : understand ? understandTurns : undefined;
  const bilingualCatchUp = name === "catch-up-id";
  const catchUp = name === "catch-up" || bilingualCatchUp;
  const secondSource = "Call the warehouse before the second gate closes.";
  const secondTranslation = "Telepon gudang sebelum gerbang kedua ditutup.";
  const sourceText = name === "normal" || name === "provider-failure" ? mergedSource : shortSource;
  const translatedText = name === "normal" ? mergedTranslation : shortTranslation;
  const muse = startMuse(changes, sourceText);
  const translator = startTranslation(
    changes,
    name === "provider-failure",
    assistanceTurns
      ? (source) => assistanceTurns.find((turn) => turn.source === source)?.translation
      : bilingualCatchUp
        ? (source) => catchUpTranslationsId.get(source)
        : walkthrough
          ? (source) => (source === secondSource ? secondTranslation : shortTranslation)
          : translatedText,
    assistanceTurns ? 100 : undefined,
  );
  await Promise.all([muse.listening, translator.listening]);
  const child = spawn(
    "python3",
    [
      "-c",
      relay,
      process.execPath,
      ...(catchUp || assistanceTurns
        ? [
            catchUpEntry,
            fixture.path,
            respond ? "respond" : understand ? "understand" : bilingualCatchUp ? "id" : "en",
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
    ],
    {
      env: {
        PATH: process.env.PATH,
        TERM: "xterm-256color",
        FORCE_COLOR: "1",
        URBUDDY_PTY_ROWS: walkthrough ? "8" : "24",
        URBUDDY_PTY_COLUMNS: walkthrough ? "48" : "100",
        URBUDDY_PTY_PREFILL: walkthrough || name === "reconnect" ? "1" : "0",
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
  const screen = new TerminalViewport(walkthrough ? 8 : 24, walkthrough ? 48 : 100);
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    output += chunk;
    screen.feed(chunk);
    changes.emit("change");
  });
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    errors += chunk;
  });
  const command = (data) => {
    if (Array.isArray(data)) screen.resize(...data);
    child.stdin.write(`${JSON.stringify(data)}\n`);
  };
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
  const frame = (stage) => {
    writeFileSync(join(evidenceRoot, `${name}-${stage}.ansi`), output);
    writeFileSync(join(evidenceRoot, `${name}-${stage}.txt`), screen.frame.text + "\n");
  };
  const plain = () => stripAnsi(output);
  const latestFrame = (offset = 0) => screen.after(offset);
  const commandAndWait = async (data, required) => {
    const offset = output.length;
    command(data);
    await wait(required, () => latestFrame(offset).includes(required));
  };
  const commandAndWaitGone = async (data, gone) => {
    const offset = output.length;
    command(data);
    await wait(`gone ${gone}`, () => {
      const current = latestFrame(offset);
      return current.length > 0 && !current.includes(gone);
    });
  };
  const resize = async (rows, columns, required) => {
    const offset = output.length;
    command([rows, columns]);
    await wait(`${columns} × ${rows}: ${required}`, () => {
      const current = latestFrame(offset);
      const left = Math.floor((columns - Math.min(columns, 96)) / 2);
      return current.includes(required) && current.split("\n")[0]?.indexOf("urbuddy") === left;
    });
  };
  const page = () => {
    const lines = latestFrame().split("\n");
    const end = lines.findIndex((line) => /^\s*Lines \d+-\d+\/\d+\s*$/.test(line));
    if (end < 0) return;
    const [first, last, total] = lines[end].match(/\d+/g).map(Number);
    if (first === undefined || last === undefined || total === undefined) return;
    const text = lines.slice(end - (last - first + 1), end);
    if (text.every((line) => line.trim().length > 0)) return { first, last, total, text };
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
      if (last === 0) frame(`${label}-first`);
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
    await wait("source partial rendered", () => latestFrame().includes(`${partialText} …`));
    assert.equal(translator.requests.length, 0);
    if (respond) {
      const [opening, firstQuestion, correction, revisedQuestion, ambiguity, personal] =
        respondTurns;
      const current = () => latestFrame().replace(/\s+/g, " ");
      muse.final(opening.source);
      muse.turn(2, firstQuestion.source, undefined, 150);
      await wait("first question in live", () =>
        [firstQuestion.source, firstQuestion.translation].some((text) => current().includes(text)),
      );
      await commandAndWait("h", "History · 2/2");
      command("r");
      await wait("grounded answer and Indonesian explanation", () =>
        [firstQuestion.source, firstQuestion.reply, firstQuestion.explanation].every((text) =>
          current().includes(text),
        ),
      );
      frame("grounded");
      muse.turn(3, correction.source, undefined, 250);
      await wait(
        "new final withdraws reply and keeps question",
        () =>
          current().includes("Konteks berubah") &&
          current().includes(firstQuestion.source) &&
          !current().includes(firstQuestion.reply),
      );
      frame("stale");
      await commandAndWait("r", "Bukti tidak cukup");
      assert(current().includes(firstQuestion.source));
      assert(!current().includes(firstQuestion.reply));
      frame("refresh-without-outdated-reply");
      await commandAndWait("\r", "Respond source 1/1 · original");
      assert(current().includes(firstQuestion.source));
      await commandAndWait("\x1b", "live · listening");
      for (const [index, turn] of [revisedQuestion, ambiguity, personal].entries())
        muse.turn(index + 4, turn.source, undefined, 350 + 100 * index);
      await wait("WAV source settled", () =>
        muse.events.some((event) => event.type === "input-ended"),
      );
      muse.complete();
      await wait(
        "completed bilingual review",
        () =>
          latestFrame().includes("completed review") &&
          translator.disconnected === respondTurns.length,
      );
      for (const [distance, turn] of [personal, ambiguity, revisedQuestion].entries()) {
        await commandAndWait("h", "History · 6/6 · translation");
        for (let index = 0; index < distance; index += 1)
          await commandAndWait("\x1b[A", `History · ${5 - index}/6 · translation`);
        command("r");
        await wait(
          "Indonesian response outcome " + turn.outcome,
          () =>
            current().includes(turn.explanation) &&
            (turn.reply === undefined || current().includes(turn.reply)),
        );
        assert(current().includes(turn.source));
        if (turn === revisedQuestion) assert(current().includes("paling lambat pukul 12.00"));
        if (turn.outcome === "needs-user-input") {
          assert(current().includes("Perlu masukan Anda"));
          assert(!current().includes("Saran (EN) ·"));
        }
        frame(turn.outcome);
        await commandAndWait("\r", "Respond source 1/");
        assert(current().includes(turn.source));
        if (turn === revisedQuestion) {
          await commandAndWait("\x1b[B", "Respond source 2/2");
          assert(current().includes(correction.source));
          await commandAndWait("r", "Respond · completed review");
          await resize(8, 48, "q exit");
          const body = `Pertanyaan · ${turn.source} Saran (EN) · ${turn.reply} Makna · ${turn.explanation}`;
          await inspect("narrow-condition", body);
          assert(current().includes("Esc live") && current().includes("q exit"));
          await resize(24, 100, "Respond · completed review");
          await commandAndWait("h", "History · 4/6 · translation");
          await commandAndWait("\x1b[A", "History · 3/6 · translation");
          assert(current().includes("paling lambat pukul 12.00"));
          frame("inclusive-caption-deadline");
        }
        await commandAndWait("\x1b", "live · completed review");
      }
      command("q");
      assert.deepEqual(await close, [0, null]);
      assert(!screen.alternate && screen.cursorVisible);
      assert.equal(screen.alternateScrolls, 0);
      assert.equal(muse.server.clients.size, 0);
      return { name, checked, status: child.exitCode, sourceEvents: muse.events };
    }
    if (understand) {
      const [opening, vet, ...remaining] = understandTurns;
      muse.final(opening.source);
      muse.turn(2, vet.source, undefined, 150);
      await wait("live vet caption", () => {
        const current = latestFrame();
        return current.includes(vet.source) || current.includes(vet.translation);
      });
      await commandAndWait("h", "History · 2/2 ·");
      await commandAndWait("\x1b[A", "History · 1/2 ·");
      await commandAndWait("m", "History · last understood");
      await commandAndWait("\x1b[B", "History · 2/2 ·");
      command("u");
      await wait("Understand opens on the live selected final", () => {
        const current = latestFrame();
        return current.includes("Understand · listening") && current.includes("Periksa kelayakan");
      });
      const cutoff = latestFrame().match(/as of \+\d+:\d{2}/)?.[0];
      assert(cutoff, "Understand shows the frozen cutoff time");
      for (const [index, turn] of remaining.entries()) {
        muse.turn(index + 3, turn.source, undefined, 250 + 100 * index);
      }
      await wait("live explanation stays selected when newer finals arrive", () => {
        const current = latestFrame();
        return (
          current.includes("Understand · listening") &&
          current.includes(" · newer") &&
          current.includes(cutoff) &&
          current.includes("Periksa kelayakan")
        );
      });
      frame("live-newer");
      await commandAndWait("\r", "Understand source 1/2 · original");
      assert(latestFrame().includes(vet.source));
      await commandAndWait("m\x1b", "live · listening");
      await wait("synthetic WAV settled", () =>
        muse.events.some((event) => event.type === "input-ended"),
      );
      muse.complete();
      await wait(
        "completed bilingual review",
        () =>
          latestFrame().includes("completed review") &&
          translator.disconnected === understandTurns.length,
      );
      const normalize = (text) => text.replace(/\s+/g, " ").trim();
      const latest = understandTurns.length;
      for (const [index, turn] of [...understandTurns.entries()].reverse()) {
        if (!turn.quote) continue;
        await commandAndWait("h", `History · ${latest}/${latest} · translation`);
        for (let position = latest - 1; position > index; position -= 1) {
          await commandAndWait("\x1b[A", `History · ${position}/${latest} · translation`);
        }
        command("u");
        await wait(
          "Indonesian explanation: " + turn.quote,
          () =>
            latestFrame().includes("Understand · completed review") &&
            turn.claims.every(([kind, text]) =>
              normalize(latestFrame()).includes(
                { stated: "Dinyatakan", inferred: "Inferensi", unknown: "Belum diketahui" }[kind] +
                  " · " +
                  text,
              ),
            ),
        );
        frame("explain-" + index);
        await commandAndWait("\r", "Understand source 1/");
        assert(normalize(latestFrame()).includes(turn.source));
        const supporting = turn.claims.find((claim) => claim[2])?.[2];
        if (supporting) {
          await commandAndWait("\x1b[B", "Understand source 2/");
          assert(normalize(latestFrame()).includes(supporting));
          await commandAndWait("u", "Understand · completed review");
        }
        if (index === latest - 1) {
          await resize(8, 48, "Understand source 1/");
          assert(latestFrame().includes("Esc live") && latestFrame().includes("q exit"));
          await commandAndWait("u", "Understand · completed review");
          assert.match(latestFrame(), /as of \+\d+:\d{2}/);
          await inspect("narrow-condition", "by noon Dinyatakan · " + turn.claims[0][1]);
          assert(latestFrame().includes("Esc live") && latestFrame().includes("q exit"));
          await resize(24, 100, "Understand · completed review");
        }
        await commandAndWait("\x1b", "live · completed review");
      }
      command("q");
      assert.deepEqual(await close, [0, null]);
      assert(!screen.alternate && screen.cursorVisible);
      assert.equal(screen.alternateScrolls, 0);
      return { name, checked, status: child.exitCode, sourceEvents: muse.events };
    }
    if (catchUp) {
      const [change, decision, open] = catchUpClaims[bilingualCatchUp ? "id" : "en"];
      const stateHeading = bilingualCatchUp ? "Status diskusi" : "Discussion state";
      const changeHeading = bilingualCatchUp ? "Perubahan sejak penanda" : "Since your mark";
      const openHeading = bilingualCatchUp
        ? "Pertanyaan dan syarat terbuka"
        : "Open questions and conditions";
      const current = () => latestFrame().replace(/\s+/g, " ");
      await commandAndWait("c", "M mark last understood");
      await commandAndWait("\x1b", "live · listening");
      muse.final(catchUpAnchor);
      await wait("anchor final rendered", () => latestFrame().includes(catchUpAnchor));
      if (bilingualCatchUp) {
        await wait("anchor translation outstanding", () => translator.requests.length === 1);
        const body = translator.requests[0].messages.find(
          (message) => message.role === "user",
        ).content;
        assert.equal(JSON.parse(body).targetLanguage, "id");
      }
      await commandAndWait("h", "History · 1/1 · original");
      await commandAndWait("m", "last understood");
      for (const [index, text] of catchUpEvidence.entries()) {
        muse.turn(index + 2, text, undefined, 150 + 100 * index);
      }
      await wait("all new finals arrive without moving the mark", () => {
        const current = latestFrame();
        return current.includes("last understood") && current.includes("5 untranslated");
      });
      await commandAndWait("c", "Recovering context");
      await wait("all three recap claims fit at 100 × 24", () =>
        [change, decision, open].every((claim) => current().includes(claim)),
      );
      assert(latestFrame().includes("› 1/3 · " + changeHeading));
      frame("wide-recap");
      if (bilingualCatchUp) {
        assert.equal(translator.disconnected, 0);
        translator.release();
        await wait(
          "translation settles while recap keeps its selection",
          () =>
            translator.requests.length === 2 && latestFrame().includes("› 1/3 · " + changeHeading),
        );
      }
      await commandAndWait("\r", "Citation 1/3 · original");
      assert(latestFrame().includes(catchUpEvidence[0]));
      if (bilingualCatchUp) {
        assert(latestFrame().includes("translation pending"));
        const rendered = output.length;
        translator.release();
        await wait("delayed translation leaves exact original selected", () => {
          const visible = latestFrame(rendered);
          return (
            visible.includes("Citation 1/3 · original") &&
            visible.includes(catchUpEvidence[0]) &&
            !visible.includes("translation pending")
          );
        });
        frame("delayed-original");
      }
      await commandAndWait("\x1b[B", "Citation 2/3 · original");
      assert(latestFrame().includes(catchUpEvidence[1]));
      await commandAndWait("c", "› 1/3 · " + changeHeading);
      await commandAndWait("\x1b[B", "› 2/3 · " + stateHeading);
      await commandAndWait("\r", "Citation 1/1 · original");
      assert(current().includes(catchUpEvidence[2]));
      await commandAndWait("c", "› 2/3 · " + stateHeading);
      await resize(8, 48, "2/3 · " + stateHeading);
      assert(latestFrame().includes("Esc live") && latestFrame().includes("q stop"));
      await inspect("narrow-catch-up", decision);
      await commandAndWait("\x1b[B", openHeading);
      muse.turn(6, catchUpNewer, undefined, 600);
      await wait("newer speech is disclosed", () => latestFrame().includes("newer"));
      assert(latestFrame().includes(openHeading));
      frame("newer-coverage");
      await commandAndWait("\x1b", "live · listening");
      await wait("live returns to newest source", () => current().includes(catchUpNewer));
      await commandAndWait("c", "Insufficient verified evidence");
      if (bilingualCatchUp) {
        for (let count = 3; count <= 6; count += 1) {
          await wait("queued translation " + count, () => translator.requests.length === count);
          translator.release();
        }
      }
      await wait("source input ended", () =>
        muse.events.some((event) => event.type === "input-ended"),
      );
      muse.complete();
      await wait("completed review", () => latestFrame().includes("completed review"));
      await commandAndWait(
        "h",
        "History · 6/6 · " + (bilingualCatchUp ? "translation" : "original"),
      );
      if (bilingualCatchUp) {
        assert(latestFrame().includes(catchUpTranslationsId.get(catchUpNewer)));
        frame("translated-history");
      }
      command("q");
      assert.deepEqual(await close, [0, null]);
      assert(!screen.alternate && screen.cursorVisible);
      assert.equal(screen.alternateScrolls, 0);
      assert.equal(translator.requests.length, bilingualCatchUp ? 6 : 0);
      return { name, checked, status: child.exitCode, sourceEvents: muse.events };
    }
    if (walkthrough) {
      assert.equal(
        latestFrame().split("\n")[0]?.indexOf("urbuddy"),
        0,
        "launch after shell output must start at the visible origin",
      );
      await resize(70, 240, partialText);
      frame("wide-live");
      assert(screen.alternate);
      assert(
        latestFrame()
          .split("\n")
          .findIndex((line) => line.includes(partialText)) <= 3,
      );
      assert(!latestFrame().includes("prior shell output"));
      await resize(8, 48, partialText);
      await commandAndWait("d", "source gaps");
      const longPartial = "Latest long partial " + mergedSource.repeat(2);
      const longAt = output.length;
      muse.partial(longPartial);
      await wait("long partial rendered", () =>
        latestFrame(longAt).includes("Latest long partial"),
      );
      frame("48x8");
      assert(latestFrame().includes("source gaps") && latestFrame().includes("q stop"));

      await resize(70, 240, "Latest long partial");
      await commandAndWaitGone("d", "source gaps");
      muse.final();
      await wait("first walkthrough request", () => translator.requests.length === 1);
      await commandAndWait("h", "History · 1/1 · original");
      assert(latestFrame().includes(shortSource) && latestFrame().includes("translation pending"));
      translator.release();
      await wait("first delayed translation in History", () =>
        latestFrame().includes("History · 1/1 · translation"),
      );
      muse.turn(2, secondSource, "Call the warehouse", 1400);
      await wait("second walkthrough request", () => translator.requests.length === 2);
      await wait("new speech leaves History selection intact", () =>
        latestFrame().includes("History · 1/2 · translation"),
      );
      assert(latestFrame().includes(shortTranslation));
      translator.release();
      await commandAndWait("\x1b", "live · listening");
      await wait("second translation in live view", () =>
        latestFrame().includes(secondTranslation),
      );
      await wait("source input ended", () =>
        muse.events.some((event) => event.type === "input-ended"),
      );
      muse.complete();
      await wait(
        "walkthrough review",
        () =>
          latestFrame().includes("completed review") &&
          translator.disconnected === 2 &&
          muse.server.clients.size === 0,
      );
      frame("wide-completed");
      const completed = latestFrame().split("\n");
      const first = completed.findIndex((line) => line.includes(shortTranslation));
      const second = completed.findIndex((line) => line.includes(secondTranslation));
      const controls = completed.findIndex((line) => line.includes("q exit"));
      assert(first > 0 && first <= 3 && second > first && controls === second + 1);
      assert(completed.slice(controls + 1).every((line) => line === ""));

      await commandAndWait("h", "history · completed review");
      frame("history-entry");
      const history = latestFrame().split("\n");
      const selected = history.findIndex((line) => line.includes(secondTranslation));
      assert(selected > 0 && history[selected - 1].includes("History · 2/2 · translation"));
      assert.match(history[selected + 1], /Lines 1-1\/1/);
      assert(history[selected + 3].includes("q exit"));
      await commandAndWait("o", "History · 2/2 · original");
      assert(latestFrame().includes(secondSource));
      await commandAndWait("d", "gpt-6.1-terra");
      assert(latestFrame().includes("History · 2/2 · original"));
      frame("diagnostics");
      await commandAndWaitGone("d", "source gaps");
      await resize(60, 200, "History · 2/2 · original");
      await resize(24, 80, "History · 2/2 · original");
      await resize(8, 48, "History · 2/2 · original");
      assert(latestFrame().includes("Lines 1-") && latestFrame().includes("q exit"));
      frame("history-constrained");
      await commandAndWait([4, 32], "Terminal too small");
      assert(latestFrame().includes("q"));
      await resize(70, 240, "History · 2/2 · original");
      frame("resize-recovery");
      await commandAndWait("\x1b[A", "History · 1/2 · original");
      await commandAndWait("\x1b[B", "History · 2/2 · original");
      await commandAndWait("\x1b", "live · completed review");

      const preflight = output.slice(0, output.indexOf("\x1b[?1049h"));
      assert.match(
        stripAnsi(preflight).replace(/\s+/g, " "),
        /local OpenAI test endpoint.*auto → id.*gpt-6\.1-terra/,
      );
      assert(!output.includes('"msg":"app started"'), "operational log reached an active surface");
      await commandAndWait([4, 32], "Terminal too small");
      command("q");
      assert.deepEqual(await close, [0, null]);
      assert(!screen.alternate && screen.cursorVisible);
      assert(!screen.text.includes("completed review"));
      assert(output.indexOf('"msg":"app started"') > output.indexOf("\x1b[?1049l"));
      assert.equal(
        screen.alternateScrolls,
        0,
        "active frames must not scroll the alternate screen",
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
    if (name === "provider-failure") await resize(8, 48, "q stop");
    const finalized = output.length;
    muse.final();
    await wait("exactly one final request", () => translator.requests.length === 1);
    if (name !== "provider-failure") {
      await wait("pending source and translation", () =>
        latestFrame(finalized).includes("translation pending"),
      );
    }
    const [request] = translator.requests;
    assert.equal(request.max_completion_tokens, 1024);
    const payload = JSON.parse(request.messages.find((message) => message.role === "user").content);
    assert.equal(payload.source, sourceText);

    if (name === "q" || name === "ctrl-c") {
      assert.equal(translator.disconnected, 0);
      await resize(8, 48, "q stop");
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
        await wait("failure with source and counter visible", () => {
          const current = latestFrame();
          return (
            current.includes("Hold crate nineteen") &&
            /translation failed: provider-failed/i.test(current) &&
            /\b1 failed\b/.test(current)
          );
        });
      } else {
        const released = output.length;
        translator.release();
        await wait("delayed independent translation publication", () =>
          latestFrame(released).includes(shortTranslation),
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
        await resize(8, 48, "q exit");
        await commandAndWait("h", "Lines 1-");
        await inspect("review-original-narrow", sourceText);
        const finalPage = page();
        const previousPage = output.length;
        command("\x1b[5~");
        await wait(
          "PgUp returns to previous visible lines",
          () => latestFrame(previousPage) !== "" && page()?.first < finalPage.first,
        );
        await commandAndWait("o", "History · 1/1 · translation");
        assert.equal(page()?.first, 1);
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
          await resize(rows, columns, "History · 1/1 · translation");
          const current = page();
          assert(current !== undefined && current.last <= current.total);
          assert(latestFrame().includes("q exit"));
          frame(label);
        }
        await resize(24, 100, "History · 1/1 · translation");
      }
      frame("completed-review");
      command(name === "reconnect" ? "\x03" : "q");
    }
    assert.deepEqual(await close, [name === "ctrl-c" || name === "reconnect" ? 130 : 0, null]);
    assert(!screen.alternate && screen.cursorVisible);
    assert.equal(screen.alternateScrolls, 0, "active frames must not scroll the alternate screen");
    if (name === "reconnect") {
      assert(screen.text.includes("prior shell output 89"));
      assert(screen.text.replace(/\s+/g, " ").includes("gpt-6.1-terra"));
      assert(!screen.text.includes("completed review"));
    }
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
const cases = [
  "walkthrough",
  "normal",
  "provider-failure",
  "q",
  "ctrl-c",
  "reconnect",
  "catch-up",
  "catch-up-id",
  "understand-id",
  "respond-id",
];
for (const name of cases) {
  results.push(await runCase(name, fixture));
}
writeFileSync(join(evidenceRoot, "manifest.json"), `${JSON.stringify({ results }, null, 2)}\n`);
console.log(`smoke-terminal: PASS evidence=${evidenceRoot}`);
