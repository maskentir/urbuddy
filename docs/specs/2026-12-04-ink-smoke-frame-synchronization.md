# Ink smoke frame synchronization

Date: 2026-12-04. Status: design accepted, implemented in
[PR #40](https://github.com/maskentir/urbuddy/pull/40).

## Context

`pnpm check` on `master` (`67be770`) fails one test:
`tests/cli-signal.test.ts` → "exits cancelled on SIGINT during a run".
Typecheck and lint pass; 429 tests pass, 1 fails, 2 skip.

The product is correct. The harness synchronizes on time instead of state.

### Evidence

1. Ink 8 in non-interactive mode (piped stdout, or CI) writes **only the
   final frame at unmount**. Source: `node_modules/ink/build/render.d.ts`
   (`interactive` option note) and `node_modules/ink/build/ink.js`
   `renderFrame()` — the `!this.interactive` branch records
   `lastOutputToRender` and returns without writing.
2. The test waits for the `app started` log, sleeps a fixed 500 ms, sends
   the signal, then asserts the captured output contains `ready`. If the
   signal lands before Ink commits its first frame, `lastOutputToRender` is
   empty, unmount writes nothing, and the assertion fails.
3. Negative control, signal sent at a fixed delay after `app started`
   (measured with a throwaway spawn harness, Node v26.5.1):

   | signal delay | exit code | `ready` in output | `CANCELLED` logged |
   | ------------ | --------- | ----------------- | ------------------ |
   | 0 ms         | 130       | no                | no                 |
   | 50 ms        | 130       | no                | no                 |
   | 500 ms       | 130       | yes               | yes                |

   Cancellation behavior is identical in every case; only frame visibility
   changes. In the failing full-suite run, SIGINT landed before the first
   commit and SIGTERM after it, so only SIGINT failed.

### Environment deviation

The repository pins Node 24 (`.nvmrc`; CI uses `node-version-file: .nvmrc`).
This machine runs Node v26.5.1. The race is version independent, but the
canonical gate must also be verified on Node 24 before acceptance.

## Decision

Make first-frame commitment an awaited, observable state in the smoke path,
and synchronize the signal test on that state instead of a sleep.

Rejected alternatives:

- **PTY-based test.** The repository already has `ptyRelay`
  (`tooling/terminal-viewport.mjs`) and a PTY pattern in
  `lab/audio-slice/qualification/shutdown.test.ts`. It removes the product
  change but stops covering the non-interactive shutdown path and adds
  signal forwarding to a grandchild process.
- **Drop the `ready` assertion.** Weakening an assertion to obtain a pass is
  forbidden by `AGENTS.md`.
- **Lengthen the sleep or add retries.** Treats the symptom and keeps the
  uncontrolled assumption.

## Design

### `src/presentation/ink-smoke.tsx`

- `InkSmokeOptions` gains `onFrameCommitted?: () => void | Promise<void>`.
- `render()` receives an `onRender` callback that resolves a first-frame
  promise exactly once.
- `runInkSmoke` awaits first-frame commitment before the dwell:
  - bounded by `FRAME_COMMIT_TIMEOUT_MS` (5 s) → `INTERNAL`
    "ink smoke frame did not commit within its bound";
  - abort-aware → `CANCELLED`;
  - then invokes and awaits `onFrameCommitted`, mapping a rejection to
    `CANCELLED` when the signal is aborted and to an app error otherwise.
- Dwell, unmount in `finally`, and the existing already-aborted guard are
  unchanged.
- The bounded wait is a small function in the same module, exported so its
  timeout and cancellation paths are unit-testable without Ink:
  `awaitFrameCommit(committed: Promise<void>, signal: AbortSignal | undefined, timeoutMs: number): Promise<Result<void, AppError>>`.
  The single production caller passes `FRAME_COMMIT_TIMEOUT_MS`.

### `src/presentation/cli.ts`

- The `--ink-smoke` action passes
  `onFrameCommitted: () => output.errLine(stripFormatting("ink smoke frame committed"))`.
- Diagnostics stay on stderr; stdout keeps the Ink frame and the
  `ink smoke ok` line. `output.errLine` resolves on the stream write
  callback, so awaiting it guarantees the marker is flushed before the dwell
  starts.
- Known cosmetic effect: in a TTY the marker line can appear next to the
  frame. Acceptable for a diagnostic path.

### `tests/cli-signal.test.ts`

- `runUntilSignalled` replaces the fixed 500 ms sleep with a bounded wait for
  `ink smoke frame committed` (20 s, same helper as `app started`).
- Assertions are preserved and strengthened: exit code `130`, output
  contains `ready`, and output contains `ink smoke cancelled` — the stable
  substring of the `[CANCELLED]` diagnostic, which proves the signal arrived
  while the smoke run was in flight rather than before it.

### `tests/ink-smoke.test.ts`

- `onFrameCommitted` is invoked exactly once on a successful run.
- The exported bounded wait returns `CANCELLED` on an aborted signal and
  `INTERNAL` on timeout.

### `tests/cli.test.ts`

- The `--ink-smoke` action writes `ink smoke frame committed` to stderr and
  `ink smoke ok` to stdout.

## Deviations from this design

Recorded during implementation; each is justified in the pull request.

1. **`patchConsole: false` in `render()`.** Ink patches the global console by
   default and `patch-console@2.0.0` throws
   `console.Console is not a constructor` under Vitest. The smoke path has no
   `console.*` consumer: logging writes to `process.stderr` and CLI output
   writes to the stream directly. `src/presentation/terminal.tsx` already
   uses the same option.
2. **The signal test spawns `node --import tsx <entry>` with `cwd: root`**
   instead of the `tsx` CLI. The wrapper relays a signal, waits about 30 ms
   twice, then `SIGKILL`s the child and exits with `128 + signum`; under load
   it truncated shutdown before Ink wrote its final frame and reported exit
   `143` for `SIGTERM`. The test now measures the app's own contract.

## Acceptance criteria

1. Negative control first: the recorded measurement already shows that a
   signal before the first commit produces no frame. Before merging, also
   restore the fixed 500 ms sleep temporarily and confirm the signal test
   fails under induced load, then restore the synchronization.
2. `pnpm check` passes on Node 24 (repository pin).
3. `pnpm check` passes on the local Node line, reported as an environment
   deviation.
4. The signal tests pass repeatedly under induced CPU load (8 busy
   processes), not once by luck.
5. `pnpm build` plus `node dist/bootstrap/main.js --ink-smoke` still exits 0
   and prints `ink smoke ok`.

## Non-goals

- No change to cancellation semantics, exit codes, or shutdown ordering.
- No change to the interactive terminal experience.
- No new dependency.
