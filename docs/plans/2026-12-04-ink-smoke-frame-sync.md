# Ink Smoke Frame Synchronization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` (recommended) or `executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the Ink smoke path await and announce its first committed frame so the shutdown-signal test synchronizes on observable state instead of a fixed sleep.

**Architecture:** `runInkSmoke` passes an Ink `onRender` callback that resolves a first-frame promise, awaits it through a bounded abort-aware helper, then invokes a caller-supplied `onFrameCommitted` hook before the dwell. The CLI wires that hook to one stderr diagnostic line. The signal test waits for that line instead of sleeping, and asserts the cancellation diagnostic in addition to the existing exit-code and frame assertions.

**Tech Stack:** Node 24 (`.nvmrc` pin; local machine runs Node 26), strict TypeScript 5.9.3, Ink 8.0.0, neverthrow 8.2.0, Vitest 5.1.2, Commander 15.1.0.

**Spec:** `docs/specs/2026-12-04-ink-smoke-frame-synchronization.md`

**Evidence location:** `docs/qualification/evidence/ink-smoke-frame-sync/`

**Execution record:** this plan records intent. Executed steps, deviations,
and measured results are recorded in "Deviations recorded during execution"
below and in the pull request body; the checkboxes stay as written.

## File structure

| File                                                | Responsibility                                                   | Change |
| --------------------------------------------------- | ---------------------------------------------------------------- | ------ |
| `src/presentation/ink-smoke.tsx`                    | bounded frame-commit wait, first-frame await, announcement hook  | modify |
| `src/presentation/cli.ts`                           | wire the announcement hook to one stderr diagnostic line         | modify |
| `tests/ink-smoke.test.ts`                           | unit coverage for the bounded wait and the announcement contract | create |
| `tests/cli-signal.test.ts`                          | synchronize on the marker, strengthen assertions                 | modify |
| `docs/qualification/evidence/ink-smoke-frame-sync/` | before/after frame captures                                      | create |

No new dependency, no new module, no change to cancellation semantics or exit codes.

---

### Task 1: Bounded frame-commit wait

**Files:**

- Modify: `src/presentation/ink-smoke.tsx`
- Test: `tests/ink-smoke.test.ts`

- [ ] **Step 1: Write the failing test**

Create `tests/ink-smoke.test.ts`:

```ts
import { awaitFrameCommit } from "@presentation/ink-smoke";
import { describe, expect, it } from "vitest";

describe("awaitFrameCommit", () => {
  it("resolves ok when the frame commits", async () => {
    const result = await awaitFrameCommit(Promise.resolve(), undefined, 1_000);
    expect(result.isOk()).toBe(true);
  });

  it("returns CANCELLED for an already-aborted signal", async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await awaitFrameCommit(Promise.resolve(), controller.signal, 1_000);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe("CANCELLED");
    }
  });

  it("returns CANCELLED when the signal aborts while waiting", async () => {
    const controller = new AbortController();
    const settled = awaitFrameCommit(new Promise<void>(() => undefined), controller.signal, 1_000);
    controller.abort();
    const result = await settled;
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe("CANCELLED");
    }
  });

  it("returns INTERNAL when the frame never commits", async () => {
    const result = await awaitFrameCommit(new Promise<void>(() => undefined), undefined, 5);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe("INTERNAL");
      expect(result.error.message).toBe("ink smoke frame did not commit within its bound");
    }
  });

  it("maps a rejected commit to an app error", async () => {
    const result = await awaitFrameCommit(Promise.reject(new Error("boom")), undefined, 1_000);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe("INTERNAL");
    }
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm exec vitest run tests/ink-smoke.test.ts`

Expected: FAIL — `awaitFrameCommit` is not exported from `@presentation/ink-smoke`.

- [ ] **Step 3: Implement the bounded wait**

In `src/presentation/ink-smoke.tsx`, add after the `StartupMessage` component:

```tsx
const FRAME_COMMIT_TIMEOUT_MS = 5_000;

export function awaitFrameCommit(
  committed: Promise<void>,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<Result<void, AppError>> {
  if (signal?.aborted === true) {
    return Promise.resolve(err(appError("CANCELLED", "ink smoke cancelled")));
  }
  return new Promise<Result<void, AppError>>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (result: Result<void, AppError>): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onAbort = (): void => {
      settle(err(appError("CANCELLED", "ink smoke cancelled")));
    };
    timer = setTimeout(() => {
      settle(err(appError("INTERNAL", "ink smoke frame did not commit within its bound")));
    }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    void committed.then(
      () => {
        settle(ok(undefined));
      },
      (thrown: unknown) => {
        settle(err(toAppError(thrown, "ink smoke frame commit failed")));
      },
    );
  });
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm exec vitest run tests/ink-smoke.test.ts`

Expected: PASS — 5 tests.

- [ ] **Step 5: Typecheck**

Run: `pnpm typecheck`

Expected: no output, exit 0.

- [ ] **Step 6: Commit**

```bash
git add src/presentation/ink-smoke.tsx tests/ink-smoke.test.ts
git commit -m "feat(ink-smoke): add a bounded frame commit wait"
```

---

### Task 2: Await the first committed frame and announce it

**Files:**

- Modify: `src/presentation/ink-smoke.tsx`
- Test: `tests/ink-smoke.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `tests/ink-smoke.test.ts` (and extend the import to include `runInkSmoke`):

```ts
import { awaitFrameCommit, runInkSmoke } from "@presentation/ink-smoke";

describe("runInkSmoke", () => {
  it("announces the committed frame exactly once", async () => {
    let announcements = 0;
    const result = await runInkSmoke({
      version: "0.0.0",
      sessionId: "s-1",
      dwellMs: 10,
      onFrameCommitted: () => {
        announcements += 1;
      },
    });
    expect(result.isOk()).toBe(true);
    expect(announcements).toBe(1);
  });

  it("returns CANCELLED when the announcement fails after an abort", async () => {
    const controller = new AbortController();
    const result = await runInkSmoke({
      version: "0.0.0",
      sessionId: "s-1",
      dwellMs: 10,
      signal: controller.signal,
      onFrameCommitted: () => {
        controller.abort();
        return Promise.reject(new Error("output stream closed"));
      },
    });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe("CANCELLED");
    }
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm exec vitest run tests/ink-smoke.test.ts`

Expected: FAIL — `onFrameCommitted` is not part of `InkSmokeOptions` (type error) or the announcement count is 0.

- [ ] **Step 3: Implement the await and the hook**

Replace `InkSmokeOptions` and `runInkSmoke` in `src/presentation/ink-smoke.tsx`:

```tsx
export interface InkSmokeOptions {
  readonly version: string;
  readonly sessionId: string;
  readonly dwellMs?: number;
  readonly signal?: AbortSignal;
  readonly onFrameCommitted?: () => void | Promise<void>;
}

export async function runInkSmoke(options: InkSmokeOptions): Promise<Result<void, AppError>> {
  if (options.signal !== undefined && options.signal.aborted) {
    return err(appError("CANCELLED", "ink smoke cancelled"));
  }
  try {
    let commitFrame: (() => void) | undefined;
    const frameCommitted = new Promise<void>((resolve) => {
      commitFrame = resolve;
    });
    const app = render(<StartupMessage version={options.version} sessionId={options.sessionId} />, {
      onRender: () => {
        commitFrame?.();
      },
    });
    try {
      const committed = await awaitFrameCommit(
        frameCommitted,
        options.signal,
        FRAME_COMMIT_TIMEOUT_MS,
      );
      if (committed.isErr()) {
        return committed;
      }
      if (options.onFrameCommitted !== undefined) {
        try {
          await options.onFrameCommitted();
        } catch (thrown: unknown) {
          if (options.signal?.aborted === true) {
            return err(appError("CANCELLED", "ink smoke cancelled"));
          }
          return err(toAppError(thrown, "ink smoke frame announcement failed"));
        }
      }
      await delay(options.dwellMs ?? 50, undefined, { signal: options.signal });
      return ok(undefined);
    } catch (thrown: unknown) {
      if (options.signal !== undefined && options.signal.aborted) {
        return err(appError("CANCELLED", "ink smoke cancelled"));
      }
      return err(toAppError(thrown, "ink smoke dwell failed"));
    } finally {
      app.unmount();
    }
  } catch (thrown: unknown) {
    return err(toAppError(thrown, "ink smoke render failed"));
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm exec vitest run tests/ink-smoke.test.ts tests/cli.test.ts`

Expected: PASS — 7 tests in `tests/ink-smoke.test.ts`, plus the existing `ink smoke` cases in `tests/cli.test.ts` (including "refuses to start on an already-aborted signal").

- [ ] **Step 5: Typecheck and lint**

Run: `pnpm typecheck && pnpm lint`

Expected: no output, exit 0.

- [ ] **Step 6: Commit**

```bash
git add src/presentation/ink-smoke.tsx tests/ink-smoke.test.ts
git commit -m "feat(ink-smoke): await the first committed frame before the dwell"
```

---

### Task 3: Announce the frame from the CLI

**Files:**

- Modify: `src/presentation/cli.ts:411-416`

- [ ] **Step 1: Write the failing test**

Append to the `describe("ink smoke", ...)` block in `tests/cli.test.ts`:

```ts
it("announces the committed frame on stderr", async () => {
  const deps = testDeps();
  const captured = capture();
  const program = createProgram(deps, captured.output);
  await program.parseAsync(["node", "urbuddy", "--ink-smoke", "--ink-dwell-ms", "10"]);
  expect(captured.errors).toContain("ink smoke frame committed");
  expect(captured.lines).toContain(`ink smoke ok (session ${deps.sessionId})`);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm exec vitest run tests/cli.test.ts -t "announces the committed frame"`

Expected: FAIL — `captured.errors` is empty because the CLI does not pass `onFrameCommitted`.

- [ ] **Step 3: Wire the hook**

In `src/presentation/cli.ts`, change the `runInkSmoke` call in the `--ink-smoke` action:

```ts
const result = await runInkSmoke({
  version: deps.version,
  sessionId: deps.sessionId,
  ...(Number.isSafeInteger(dwellRaw) && dwellRaw > 0 ? { dwellMs: dwellRaw } : {}),
  signal: deps.signal,
  onFrameCommitted: () => output.errLine(stripFormatting("ink smoke frame committed")),
});
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm exec vitest run tests/cli.test.ts`

Expected: PASS — all cases in `tests/cli.test.ts`, including the new one.

- [ ] **Step 5: Typecheck and lint**

Run: `pnpm typecheck && pnpm lint`

Expected: no output, exit 0.

- [ ] **Step 6: Commit**

```bash
git add src/presentation/cli.ts tests/cli.test.ts
git commit -m "feat(cli): announce the committed ink smoke frame"
```

---

### Task 4: Synchronize the signal test on the marker

**Files:**

- Modify: `tests/cli-signal.test.ts:39-49` and `tests/cli-signal.test.ts:84-92`

- [ ] **Step 1: Replace the sleep with a state wait**

In `runUntilSignalled`, replace:

```ts
await waitForOutput(() => output, /app started/, 20000);
await new Promise((resolve) => setTimeout(resolve, 500));
child.kill(signal);
```

with:

```ts
await waitForOutput(() => output, /app started/, 20000);
await waitForOutput(() => output, /ink smoke frame committed/, 20000);
child.kill(signal);
```

- [ ] **Step 2: Strengthen the assertions**

In the `it.each` case, replace:

```ts
expect(code).toBe(130);
expect(output).toContain("ready");
```

with:

```ts
expect(code).toBe(130);
expect(output).toContain("ready");
expect(output).toContain("ink smoke cancelled");
```

- [ ] **Step 3: Run the signal tests**

Run: `pnpm exec vitest run tests/cli-signal.test.ts`

Expected: PASS — 3 tests.

- [ ] **Step 4: Negative control — prove the synchronization is what fixes it**

Temporarily restore the sleep in `runUntilSignalled`:

```ts
await waitForOutput(() => output, /app started/, 20000);
await new Promise((resolve) => setTimeout(resolve, 500));
child.kill(signal);
```

Then run under induced load and observe the failure:

```bash
for i in 1 2 3 4 5 6 7 8; do yes > /dev/null & done
pnpm exec vitest run tests/cli-signal.test.ts
pkill -f "^yes$"
```

Expected: FAIL on at least one signal case with `expected '...' to contain 'ready'` or `to contain 'ink smoke cancelled'`. Record the exact output in the PR. If it does not fail, repeat up to three times; if it still does not fail, stop and report that the negative control did not reproduce — do not claim the fix is proven.

- [ ] **Step 5: Restore the state wait**

Restore the `waitForOutput(() => output, /ink smoke frame committed/, 20000)` line from Step 1.

- [ ] **Step 6: Stability run under load**

```bash
for i in 1 2 3 4 5 6 7 8; do yes > /dev/null & done
for run in 1 2 3 4 5; do pnpm exec vitest run tests/cli-signal.test.ts || break; done
pkill -f "^yes$"
```

Expected: 5 consecutive passes with 3 tests each. Record the observed result.

- [ ] **Step 7: Commit**

```bash
git add tests/cli-signal.test.ts
git commit -m "test(cli-signal): synchronize on the frame marker instead of a sleep"
```

---

### Task 5: Repository gate, build, and compiled smoke

**Files:** none modified.

- [ ] **Step 1: Run the canonical gate**

Run: `pnpm check`

Expected: `tsc --noEmit`, `eslint .`, `vitest run`, `depcruise`, `knip`, `prettier --check .` all exit 0. Record the vitest totals verbatim.

- [ ] **Step 2: Build**

Run: `pnpm build`

Expected: `tsc -p tsconfig.build.json`, `tsc-alias`, migrations copy, and `tooling/verify-dist.mjs` all exit 0.

- [ ] **Step 3: Compiled smoke**

Run: `node dist/bootstrap/main.js --ink-smoke`

Expected: exit 0, stdout contains `urbuddy 0.1.0 ready (session …)` and `ink smoke ok (session …)`, stderr contains `ink smoke frame committed`.

- [ ] **Step 4: Compiled signal behavior**

Run:

```bash
node dist/bootstrap/main.js --ink-smoke --ink-dwell-ms 30000 &
pid=$!
sleep 2
kill -INT "$pid"
wait "$pid"
echo "exit=$?"
```

Expected: `exit=130`, stderr contains `[CANCELLED] ink smoke cancelled`, stdout contains `ready`.

- [ ] **Step 5: Commit any formatting fallout**

Only if `pnpm format` reported changes:

```bash
pnpm format:write
git add -A
git commit -m "style: apply prettier to the touched files"
```

---

### Task 6: Manual TUI evidence, before and after

**Files:**

- Create: `docs/qualification/evidence/ink-smoke-frame-sync/before.txt`
- Create: `docs/qualification/evidence/ink-smoke-frame-sync/before.png`
- Create: `docs/qualification/evidence/ink-smoke-frame-sync/after.txt`
- Create: `docs/qualification/evidence/ink-smoke-frame-sync/after.png`

The "before" capture must be taken **before** Task 2 and Task 3 are implemented; if those tasks are already done, capture "before" from `master` in a temporary worktree with its own `pnpm install --frozen-lockfile`.

- [ ] **Step 1: Capture a frame through a PTY**

Create `/private/var/folders/yb/8sth77yd3xxdmkkcr7mns48c0000gn/T/opencode/capture-ink-smoke.mjs`:

```js
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

import {
  ptyRelay,
  TerminalViewport,
} from "/Users/pushmove/Desktop/side_projects/tools/urbuddy/tooling/terminal-viewport.mjs";

const [label, outDir] = process.argv.slice(2);
const root = "/Users/pushmove/Desktop/side_projects/tools/urbuddy";
const viewport = new TerminalViewport(24, 100);

const child = spawn(
  "python3",
  [
    "-c",
    ptyRelay,
    process.execPath,
    `${root}/node_modules/tsx/dist/cli.mjs`,
    `${root}/src/bootstrap/main.ts`,
    "--ink-smoke",
    "--ink-dwell-ms",
    "400",
  ],
  {
    cwd: root,
    env: {
      ...process.env,
      URBUDDY_PTY_ROWS: "24",
      URBUDDY_PTY_COLUMNS: "100",
      URBUDDY_PTY_PREFILL: "0",
    },
    stdio: ["pipe", "pipe", "pipe"],
  },
);

child.stdout.setEncoding("utf8").on("data", (chunk) => viewport.feed(chunk));
child.on("exit", (code) => {
  const text = viewport.text;
  writeFileSync(`${outDir}/${label}.txt`, `${text}\n`);
  const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const lines = escaped.split("\n");
  const height = 40 + lines.length * 24;
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="${height}">`,
    `<rect width="1200" height="${height}" fill="#101418"/>`,
    ...lines.map(
      (line, index) =>
        `<text x="24" y="${48 + index * 24}" font-family="Menlo, monospace" font-size="18" fill="#e6e6e6" xml:space="preserve">${line}</text>`,
    ),
    "</svg>",
  ].join("\n");
  writeFileSync(`${outDir}/${label}.svg`, svg);
  process.stdout.write(`${label}: exit=${code}\n`);
});
```

- [ ] **Step 2: Capture "before"**

```bash
mkdir -p docs/qualification/evidence/ink-smoke-frame-sync
node /private/var/folders/yb/8sth77yd3xxdmkkcr7mns48c0000gn/T/opencode/capture-ink-smoke.mjs before docs/qualification/evidence/ink-smoke-frame-sync
```

Expected: `before: exit=0`; `before.txt` contains `urbuddy 0.1.0 ready (session …)` and `ink smoke ok (session …)` and **no** `ink smoke frame committed`.

- [ ] **Step 3: Render "before" to PNG**

```bash
qlmanage -t -s 1400 -o docs/qualification/evidence/ink-smoke-frame-sync docs/qualification/evidence/ink-smoke-frame-sync/before.svg
mv docs/qualification/evidence/ink-smoke-frame-sync/before.svg.png docs/qualification/evidence/ink-smoke-frame-sync/before.png
rm docs/qualification/evidence/ink-smoke-frame-sync/before.svg
```

Expected: `before.png` exists and shows the frame without the marker line.

- [ ] **Step 4: Capture and render "after"**

Repeat Steps 2 and 3 with the label `after`.

Expected: `after.txt` contains `ink smoke frame committed` in addition to the frame and `ink smoke ok`; `after.png` shows the marker line.

- [ ] **Step 5: Inspect both images**

Open both PNGs and confirm they are comparable: same viewport size, same frame text, difference is the marker line only. No private data (no credentials, no transcript content) may appear.

- [ ] **Step 6: Commit**

```bash
git add docs/qualification/evidence/ink-smoke-frame-sync
git commit -m "docs(evidence): capture ink smoke frames before and after"
```

---

### Task 7: Draft pull request, review, merge

**Files:** none modified.

- [ ] **Step 1: Push the branch**

```bash
git push -u origin fix/ink-smoke-frame-sync
```

- [ ] **Step 2: Open the draft pull request**

```bash
gh pr create --draft --base master --head fix/ink-smoke-frame-sync \
  --title "fix(ink-smoke): synchronize the smoke frame before the dwell" \
  --body-file /private/var/folders/yb/8sth77yd3xxdmkkcr7mns48c0000gn/T/opencode/pr-body.md
```

The body must follow `.github/pull_request_template.md` exactly, in this order: Summary, Implementation map, Engineering decisions, Test evidence, Security and reliability, Known limitations, Reviewer guidance, Documentation impact.

Content requirements:

- **Summary:** the signal test synchronized on a fixed 500 ms sleep and asserted an Ink frame that non-interactive Ink writes only at unmount; the smoke path now awaits and announces the first committed frame; link `docs/specs/2026-12-04-ink-smoke-frame-synchronization.md`.
- **Implementation map:** the five rows from the File structure table, with test paths.
- **Engineering decisions:** rejected PTY-based test and rejected assertion weakening, with the `AGENTS.md` rules they follow.
- **Test evidence:** verbatim `pnpm check` output totals, the negative-control output from Task 4 Step 4, the 5-run stability result from Task 4 Step 6, `pnpm build`, compiled smoke output, and the compiled signal exit code from Task 5 Step 4. Embed `before.png` and `after.png`.
- **Security and reliability:** no egress, no credential handling, no new dependency; cancellation semantics and exit codes unchanged; the frame wait is bounded at 5 s and abort-aware.
- **Known limitations:** Node 24 gate is verified by CI (`.nvmrc`); the local run used Node v26.5.1 and is reported as an environment deviation. In a TTY the marker line can appear next to the frame.
- **Reviewer guidance:** start at `src/presentation/ink-smoke.tsx`, then `tests/cli-signal.test.ts`; verify the negative control independently; `pnpm check` must stay green.
- **Documentation impact:** new spec and evidence only; no canonical doc, README section, or artwork affected.

- [ ] **Step 3: Wait for CI on the pushed head**

```bash
gh pr checks --watch
```

Expected: `verify` and `native-verify` pass on the reviewed head SHA. If a check fails, fix it, push, and re-run.

- [ ] **Step 4: Review the draft**

Invoke the `requesting-code-review` skill against the PR diff. Classify every material finding as ACCEPT, PARTIALLY ACCEPT, CHALLENGE, DEFER, or BLOCKED with evidence, and resolve accepted findings in a follow-up commit.

- [ ] **Step 5: Merge**

Only after the reviewed head passes all checks and no blocking finding remains:

```bash
gh pr merge --squash --delete-branch
```

Expected: the PR merges into `master`. Do not self-approve and do not dismiss findings.

---

## Deviations recorded during execution

1. **`patchConsole: false` in `runInkSmoke`.** Ink patches the global console
   by default and `patch-console@2.0.0` throws `console.Console is not a
constructor` under Vitest. The smoke path has no `console.*` consumer:
   logging writes to `process.stderr` and CLI output writes to the stream
   directly. Disabling the patch removes a global side effect and makes the
   path testable in process.
2. **`FRAME_COMMIT_TIMEOUT_MS` moved to Task 2.** Declaring it in Task 1 left
   an unused symbol and failed `tsc --noEmit`.
3. **The signal test spawns `node --import tsx` instead of the `tsx` CLI.**
   The `tsx` wrapper relays a signal, waits about 30 ms twice, then sends
   `SIGKILL` to the child and exits with `128 + signum`. Under load this
   truncated the app's shutdown before Ink wrote its final frame and
   substituted exit `143` for `SIGTERM`, so the test measured the wrapper's
   policy instead of the app's contract.

### Harness and product matrix

Eight runs each under 16 busy processes, `tests/cli-signal.test.ts` only:

| Product | Harness                                              | Result                              |
| ------- | ---------------------------------------------------- | ----------------------------------- |
| master  | master (tsx wrapper, 500 ms sleep)                   | 2 of 8 failed, `to contain 'ready'` |
| branch  | master (tsx wrapper, 500 ms sleep)                   | 0 of 8 failed                       |
| branch  | branch (direct spawn, marker wait, cancelled assert) | 0 of 8 failed                       |
| master  | branch                                               | 8 of 8 failed, marker never emitted |

The baseline symptom is reproduced only with the master product and master
harness. A wrapper run with the branch product also produced exit `143` once
in twelve runs, which the direct spawn removes.

## Self-review

**Spec coverage**

| Spec requirement                                  | Task |
| ------------------------------------------------- | ---- |
| `onFrameCommitted` option                         | 2    |
| Await first committed frame via `onRender`        | 2    |
| Bounded 5 s wait, `INTERNAL` on timeout           | 1    |
| Abort-aware wait, `CANCELLED`                     | 1    |
| Announcement failure mapping                      | 2    |
| Exported `awaitFrameCommit` for unit tests        | 1    |
| CLI writes `ink smoke frame committed` to stderr  | 3    |
| Signal test waits for the marker                  | 4    |
| Strengthened assertions (130, `ready`, cancelled) | 4    |
| Unit tests for callback and bounded wait          | 1, 2 |
| Negative control                                  | 4    |
| `pnpm check` on Node 24 and local line            | 5, 7 |
| Stability under load                              | 4    |
| Build and compiled smoke                          | 5    |
| Before/after evidence                             | 6    |
| Draft PR, review, merge                           | 7    |

**Placeholder scan:** no TBD, TODO, or "similar to Task N" steps; every code step carries full code.

**Type consistency:** `awaitFrameCommit(committed, signal, timeoutMs)` is used with the same signature in Tasks 1 and 2; `onFrameCommitted?: () => void | Promise<void>` matches the `CliOutput.errLine` return type in Task 3; `FRAME_COMMIT_TIMEOUT_MS` is declared in Task 1 and consumed in Task 2.
