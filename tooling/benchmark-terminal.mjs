import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { registerHooks } from "node:module";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import { TerminalViewport } from "./terminal-viewport.mjs";

const clock = () => Number(process.hrtime.bigint()) / 1e6;
const warmup = 40;
const retention = 120;
const marker = (index) => `audit-${String(index).padStart(4, "0")}`;
const sample = "The migration finished at 08:10. Verify shard 12 after the second health check.";
const detail =
  "If latency stays below 75 ms, enable the second route. Otherwise keep the original and notify the reviewer.";
const translation = "Migrasi selesai pukul 08:10. Periksa shard 12 setelah pemeriksaan kedua.";
const condition =
  "Jika latensi tetap di bawah 75 ms, aktifkan rute kedua. Jika tidak, pertahankan rute awal dan beri tahu peninjau.";

function text(id, translated = false) {
  const base = translated ? translation : sample;
  const extra = translated ? condition : detail;
  return id % 9 === 0
    ? `${base} ${extra} ${extra} ${extra}`
    : id % 3 === 0
      ? `${base} ${extra}`
      : base;
}

async function produce(socketPath, rate, count, output) {
  const socket = createConnection(socketPath);
  await once(socket, "connect");
  const start = clock() + 150;
  const offered = [];
  let backpressure = 0;
  let bufferHighWater = 0;
  for (let index = 0; index < count + warmup; index += 1) {
    const scheduled = start + (index * 1000) / rate;
    while (clock() < scheduled) await sleep(Math.max(1, scheduled - clock()));
    const next = { index, scheduled, offered: clock() };
    if (!socket.write(`${JSON.stringify(next)}\n`)) backpressure += 1;
    bufferHighWater = Math.max(bufferHighWater, socket.writableLength);
    offered.push(next);
    if (index >= warmup + 15 && (index - warmup - 15) % 35 === 0) {
      process.stdout.write(`${JSON.stringify({ index, key: "d" })}\n`);
    }
  }
  socket.end();
  await once(socket, "close");
  writeFileSync(output, JSON.stringify({ offered, backpressure, bufferHighWater }));
}

function countMeasurements() {
  globalThis.terminalBenchStats = { ink: 0, estimated: 0 };
  const replacements = { inkRows: "ink", wrappedLines: "estimated" };
  return registerHooks({
    load(url, context, next) {
      const result = next(url, context);
      if (!/\/presentation\/terminal(-surface)?\.js$/.test(url)) return result;
      let source = String(result.source);
      for (const [name, key] of Object.entries(replacements)) {
        source = source.replace(
          new RegExp(`function ${name}\\([^)]*\\) \\{`),
          (start) => `${start}\n    globalThis.terminalBenchStats.${key} += 1;`,
        );
      }
      return { ...result, source };
    },
  });
}

async function drive(root, socketPath, output) {
  const hook = countMeasurements();
  const { openTerminal } = await import(pathToFileURL(join(root, "dist/presentation/terminal.js")));
  const { CaptionHistory } = await import(
    pathToFileURL(join(root, "dist/modules/session/captions.js"))
  );
  hook.deregister();
  const history = new CaptionHistory(true);
  history.setStatus("running", "Synthetic benchmark");
  history.gap("Synthetic capture gap");
  function source(id, revision, final, value) {
    history.accept(
      {
        type: "applied",
        utteranceId: String(id),
        revision,
        kind: final ? "final" : "partial",
        text: value,
      },
      id * 300,
    );
  }
  function commit(id, revision, value) {
    history.publish({
      type: "committed",
      sourceUtteranceId: String(id),
      sourceRevision: revision,
      text: value,
      coverageUncertain: id % 7 === 0,
    });
  }
  for (let id = 1; id <= retention; id += 1) {
    source(id, 1, true, text(id));
    commit(id, 1, text(id, true));
  }
  const terminal = openTerminal(
    {
      snapshot: history.snapshot(),
      history: false,
      selectedId: undefined,
      original: false,
      diagnostics: false,
      expired: false,
      notices: [
        { full: "Synthetic benchmark using local generated data.", compact: "Synthetic benchmark" },
      ],
      translation: { source: "auto", target: "id" },
    },
    () => {},
    () => {},
  );
  const server = createServer();
  server.listen(socketPath);
  const [client] = await once(server, "connection");
  const processed = [];
  const memory = [];
  let startCpu;
  let started;
  const lines = createInterface({ input: client });
  for await (const line of lines) {
    const event = JSON.parse(line);
    assert.equal(event.index, processed.length);
    const began = clock();
    if (event.index === warmup) {
      startCpu = process.cpuUsage();
      started = began;
    }
    if (event.index >= warmup && (event.index - warmup) % 16 === 0)
      memory.push(process.memoryUsage());
    const id = retention + 1 + Math.floor(event.index / 6);
    const phase = event.index % 6;
    const stamp = marker(event.index);
    if (phase === 5) commit(id, 5, `${stamp} ${text(id, true)}`);
    else {
      const body = text(id);
      const prefix = phase === 4 ? body : body.slice(0, Math.ceil((body.length * (phase + 2)) / 6));
      source(id, phase + 1, phase === 4, `${stamp} ${prefix}`);
    }
    const snapshot = history.snapshot();
    assert.equal(snapshot.rows.length, retention);
    Object.assign(globalThis.terminalBenchStats, { ink: 0, estimated: 0 });
    const updateStarted = clock();
    terminal.update(snapshot);
    const ended = clock();
    processed.push({
      ...event,
      began,
      ended,
      update: ended - updateStarted,
      ...globalThis.terminalBenchStats,
    });
  }
  const cpu = process.cpuUsage(startCpu);
  const elapsed = clock() - started;
  memory.push(process.memoryUsage());
  const final = history.snapshot();
  const last = final.rows.at(-1);
  assert.equal(last.translation.state, "committed");
  assert(last.translation.text.startsWith(marker(processed.length - 1)));
  const hash = createHash("sha256").update(JSON.stringify(final)).digest("hex");
  await sleep(120);
  await terminal.close();
  server.close();
  writeFileSync(output, JSON.stringify({ processed, memory, cpu, elapsed, hash }));
}

const relay = String.raw`
import errno, fcntl, os, pty, select, struct, sys, termios
pid, master = pty.fork()
if pid == 0:
    fcntl.ioctl(1, termios.TIOCSWINSZ, struct.pack("HHHH", int(sys.argv[1]), int(sys.argv[2]), 0, 0))
    os.execv(sys.argv[3], sys.argv[3:])
while True:
    ready, _, _ = select.select([master, 0], [], [])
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
    if 0 in ready:
        data = os.read(0, 64)
        if not data:
            break
        os.write(master, data)
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))
`;

function percentiles(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p) => Math.round(sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)] * 100) / 100;
  return Object.fromEntries(
    [
      ["p50", 0.5],
      ["p95", 0.95],
      ["p99", 0.99],
      ["max", 1],
    ].map(([label, atPercentile]) => [label, at(atPercentile)]),
  );
}

function summarize(producer, driver, frames, keys) {
  const work = driver.processed.slice(warmup);
  const observed = work.flatMap((event) => {
    const seen = frames.get(marker(event.index));
    return seen === undefined ? [] : [seen - event.offered];
  });
  const duration = driver.processed.at(-1).ended - work[0].ended;
  const offerSpan = producer.offered.at(-1).offered - producer.offered[warmup].offered;
  const highWater = [];
  let end = warmup;
  for (const event of work) {
    while (end < producer.offered.length && producer.offered[end].offered <= event.began) end += 1;
    highWater.push(end - event.index - 1);
  }
  const memory = (key) => {
    const values = driver.memory.map((sample) => sample[key] / 1048576);
    return { growth: values.at(-1) - values[0], peak: Math.max(...values) };
  };
  return {
    count: work.length,
    offeredPerSecond: ((work.length - 1) * 1000) / offerSpan,
    processedPerSecond: ((work.length - 1) * 1000) / duration,
    updateMs: percentiles(work.map((event) => event.update)),
    scheduledToProcessingMs: percentiles(work.map((event) => event.began - event.scheduled)),
    offerToProcessingMs: percentiles(work.map((event) => event.began - event.offered)),
    producerLateMs: percentiles(work.map((event) => event.offered - event.scheduled)),
    visibleMs: percentiles(observed),
    visible: observed.length,
    keyboardMs: percentiles(keys.map(({ began, ended }) => ended - began)),
    keys: keys.length,
    queueMax: Math.max(...highWater),
    queueLast: highWater.at(-1),
    producerBackpressure: producer.backpressure,
    producerBufferHighWater: producer.bufferHighWater,
    cpuPercentOfCore: (driver.cpu.user + driver.cpu.system) / (driver.elapsed * 10),
    rssMiB: memory("rss"),
    heapMiB: memory("heapUsed"),
    inkCalls: work.reduce((total, event) => total + event.ink, 0),
    estimateCalls: work.reduce((total, event) => total + event.estimated, 0),
    finalState: driver.hash,
  };
}

async function run(label, root, [columns, rows, rate, count], directory) {
  const prefix = join(directory, `${label}-${columns}x${rows}-${rate}`);
  const socketPath = join(directory, "socket");
  if (existsSync(socketPath)) unlinkSync(socketPath);
  const pty = spawn(
    "python3",
    [
      "-c",
      relay,
      String(rows),
      String(columns),
      process.execPath,
      import.meta.filename,
      "driver",
      root,
      socketPath,
      `${prefix}.driver.json`,
    ],
    {
      env: { ...process.env, TERM: "xterm-256color", NO_COLOR: "1" },
      stdio: ["pipe", "pipe", "inherit"],
      timeout: 45000,
    },
  );
  const closed = once(pty, "close");
  const terminal = new TerminalViewport(rows, columns);
  const frames = new Map();
  const keys = [];
  let pending = "";
  let ready = false;
  let raw = "";
  let keyboard;
  let error;
  pty.stdout.setEncoding("utf8").on("data", (chunk) => {
    raw += chunk;
    if (error) return;
    try {
      pending += chunk;
      const end = "\x1b[?2026l";
      const at = clock();
      let index = pending.indexOf(end);
      while (index >= 0) {
        const limit = index + end.length;
        terminal.feed(pending.slice(0, limit));
        pending = pending.slice(limit);
        ready = true;
        for (const id of terminal.frame.text.match(/audit-\d{4}/g) ?? []) {
          if (!frames.has(id)) frames.set(id, at);
        }
        if (
          keyboard &&
          /source gaps?|diag clipped/.test(terminal.frame.text) === keyboard.enabled
        ) {
          keys.push({ ...keyboard, ended: at });
          keyboard = undefined;
        }
        index = pending.indexOf(end);
      }
    } catch (cause) {
      error = cause;
      pty.kill();
    }
  });
  const deadline = clock() + 5000;
  while (!ready || !existsSync(socketPath)) {
    assert(clock() < deadline, `PTY startup failed for ${label}`);
    await sleep(5);
  }
  const producer = spawn(
    process.execPath,
    [
      import.meta.filename,
      "producer",
      socketPath,
      String(rate),
      String(count),
      `${prefix}.producer.json`,
    ],
    { stdio: ["ignore", "pipe", "inherit"], timeout: 40000 },
  );
  const producerClosed = once(producer, "close");
  let enabled = false;
  const keyLines = createInterface({ input: producer.stdout });
  keyLines.on("line", (line) => {
    if (keyboard) {
      error = new Error("Previous diagnostic toggle never became visible");
      return;
    }
    enabled = !enabled;
    keyboard = { enabled, began: clock() };
    pty.stdin.write(JSON.parse(line).key);
  });
  const [producerStatus, ptyStatus] = await Promise.all([producerClosed, closed]);
  writeFileSync(`${prefix}.ansi`, raw);
  if (error) throw error;
  assert.deepEqual(producerStatus, [0, null]);
  assert.deepEqual(ptyStatus, [0, null]);
  assert.equal(keyboard, undefined);
  const offered = JSON.parse(readFileSync(`${prefix}.producer.json`, "utf8"));
  const processed = JSON.parse(readFileSync(`${prefix}.driver.json`, "utf8"));
  assert.equal(offered.offered.length, count + warmup);
  assert.equal(processed.processed.length, offered.offered.length);
  assert(frames.has(marker(count + warmup - 1)), "Final event never became visible");
  const result = {
    candidate: label,
    columns,
    rows,
    rate,
    ...summarize(offered, processed, frames, keys),
  };
  writeFileSync(`${prefix}.visibility.json`, JSON.stringify({ frames: [...frames], keys }));
  console.log(JSON.stringify(result));
  return result;
}

const [mode, ...args] = process.argv.slice(2);
if (mode === "driver") await drive(...args);
else if (mode === "producer") await produce(args[0], Number(args[1]), Number(args[2]), args[3]);
else {
  assert.equal(
    process.argv.length,
    5,
    "Usage: node tooling/benchmark-terminal.mjs MASTER_TREE PR_TREE HYBRID_TREE",
  );
  const candidates = [mode, ...args].map((root) => resolve(root));
  const dir = mkdtempSync(join(tmpdir(), "urbuddy-terminal-bench-"));
  console.log(`Evidence: ${dir}`);
  const results = [];
  const sizes =
    process.env.URBUDDY_BENCH_QUICK === "1"
      ? [[48, 8, 20, 20]]
      : [
          [48, 8, 20, 200],
          [100, 24, 20, 200],
          [240, 70, 20, 200],
          [240, 70, 40, 320],
        ];
  for (const [caseIndex, size] of sizes.entries()) {
    const comparison = [];
    for (let index = 0; index < candidates.length; index += 1) {
      const rotation = (index + caseIndex) % candidates.length;
      comparison.push(await run("ABC"[rotation], candidates[rotation], size, dir));
    }
    assert.equal(new Set(comparison.map((result) => result.finalState)).size, 1);
    results.push(...comparison);
    writeFileSync(join(dir, "summary.json"), `${JSON.stringify(results, null, 2)}\n`);
  }
}
