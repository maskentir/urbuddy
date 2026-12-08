# Assistance Latency Probe Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` (recommended) or `executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Measure time-to-first-token and full-response latency for four assistance configurations on a fixed subset of the frozen corpus, then recompute the deadline counterfactual offline from the recorded latencies.

**Architecture:** Lab-only. A shared ledger policy governs both lab runners. A pure probe definition fixes arms, cases, ceilings, scope, and estimate. A lab-only streaming provider satisfies the production `TranslationProvider` port and records measurements. The runner mirrors the qualification runner's refusals and supports a loopback dry run. An offline analysis replays recorded latencies through the production scenario path at scaled deadlines, with no further provider request.

**Tech Stack:** Node 24 (`.nvmrc`), strict TypeScript, `@langchain/openai` 1.8.5 (`model.stream`, `streamUsage`), `@langchain/core` 1.5.1, Vitest 5.1.2 (lab config), neverthrow, zod.

**Spec:** `docs/specs/2026-12-05-assistance-latency-probe.md`

**Contract-level plan:** this plan fixes contracts, invariants, tests, and commands. Bodies are written during implementation and must satisfy the named tests.

## File structure

| File                                                        | Responsibility                                          | Change |
| ----------------------------------------------------------- | ------------------------------------------------------- | ------ |
| `lab/audio-slice/qualification/assistance-ledger-policy.ts` | shared ledger paths and limits                          | create |
| `lab/audio-slice/qualification/latency-probe.ts`            | arms, case selection, scope, estimate, summaries        | create |
| `lab/audio-slice/qualification/latency-provider.ts`         | lab-only streaming provider with measurements           | create |
| `lab/audio-slice/qualification/latency-analysis.ts`         | recorded-latency replay at scaled deadlines             | create |
| `lab/audio-slice/qualification/run-latency-probe.ts`        | CLI entry: preflight, refusals, dry run, authorized run | create |
| `lab/audio-slice/qualification/run-assistance.ts`           | use the shared ledger policy                            | modify |
| `package.json`                                              | `lab:assistance-latency` script                         | modify |
| `lab/audio-slice/qualification/*.test.ts`                   | unit coverage for the four new modules                  | create |

No production module changes. No new dependency.

---

### Task 1: Shared ledger policy

**Files:**

- Create: `lab/audio-slice/qualification/assistance-ledger-policy.ts`
- Create: `lab/audio-slice/qualification/assistance-ledger-policy.test.ts`
- Modify: `lab/audio-slice/qualification/run-assistance.ts:64-68`

- [ ] **Step 1: Write the failing test**

`assistance-ledger-policy.test.ts` asserts:

- `ASSISTANCE_LEDGER_LIMITS` equals `{ maxAttempts: 4, maxCostUsd: 2 }`.
- `ASSISTANCE_LEDGER_PATHS.ledger` ends with `state/assistance-attempts.json` and `.lock` ends with `state/assistance-attempts.lock`.
- With a temporary ledger seeded with one completed attempt at `reservedCostUsd: 0.269696`, `reserveAttempt` accepts an attempt of `0.231168` (cumulative `0.500864`), and refuses an attempt of `1.8` (cumulative above `2`).
- With three seeded attempts, a fourth reservation is accepted; with four seeded attempts, a fifth is refused by the attempt ceiling.

- [ ] **Step 2: Run it and verify it fails**

Run: `pnpm exec vitest run --config lab/audio-slice/vitest.config.ts lab/audio-slice/qualification/assistance-ledger-policy.test.ts`

Expected: FAIL, module not found.

- [ ] **Step 3: Implement the policy module**

```ts
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));

export const ASSISTANCE_LEDGER_PATHS = {
  ledger: join(here, "state", "assistance-attempts.json"),
  lock: join(here, "state", "assistance-attempts.lock"),
} as const;

/** [governance] Owner decision 2026-12-05: 4 attempts, USD 2.00 cumulative reserved estimate. */
export const ASSISTANCE_LEDGER_LIMITS = { maxAttempts: 4, maxCostUsd: 2 } as const;
```

- [ ] **Step 4: Switch the qualification runner to the shared policy**

In `run-assistance.ts`, delete `LEDGER_PATHS` and `LEDGER_LIMITS` and import
both from `./assistance-ledger-policy.js`, keeping the same usages.

- [ ] **Step 5: Run the lab suite and the repository gate**

Run: `pnpm lab:audio-slice:test` then `pnpm typecheck && pnpm lint`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add lab/audio-slice/qualification/assistance-ledger-policy.ts lab/audio-slice/qualification/assistance-ledger-policy.test.ts lab/audio-slice/qualification/run-assistance.ts
git commit -m "refactor(lab): share one assistance ledger policy"
```

---

### Task 2: Probe definition

**Files:**

- Create: `lab/audio-slice/qualification/latency-probe.ts`
- Create: `lab/audio-slice/qualification/latency-probe.test.ts`

- [ ] **Step 1: Write the failing test**

Assert:

- `PROBE_ARMS` has ids `terra-nonstream`, `terra-stream`, `luna-nonstream`, `luna-stream`, with models `gpt-6.1-terra`, `gpt-6.1-terra`, `gpt-6-luna`, `gpt-6-luna` and `streaming` `false`, `true`, `false`, `true`.
- `selectProbeCases(corpus)` returns exactly `["cu-001","cu-002","un-001","un-002","re-001","re-002"]` in that order and never a translation case.
- `probeRequestCount(arms, cases)` is `24`.
- `probeEstimateUsd(...)` is `0.231168` for 24 requests at 16,000 input bytes and 1,024 output tokens, using the worst published rate across the arms.
- `probeScope(...)` contains `mode=latency-probe`, the arm ids, the case ids, `maxRequests=24`, `maxInputBytes=16000`, `maxOutputTokens=1024`, and `estimatedCostUsd=0.231168`, and the frozen corpus, rubric, and prompt hashes.
- `summarizeLatencies([100, 200, 300, 400])` returns median `250`, nearest-rank p95 `400`, max `400`.

- [ ] **Step 2: Run it and verify it fails**

Run: `pnpm exec vitest run --config lab/audio-slice/vitest.config.ts lab/audio-slice/qualification/latency-probe.test.ts`

Expected: FAIL, module not found.

- [ ] **Step 3: Implement the module**

Contracts:

```ts
export const PROBE_ARMS: readonly {
  readonly id: string;
  readonly model: string;
  readonly streaming: boolean;
}[];
export const PROBE_CASES_PER_CAPABILITY = 2;
export const PROBE_CAPABILITIES = ["catch-up", "understand", "respond"] as const;
export const PROBE_MAX_INPUT_BYTES = 16_000;
export const PROBE_MAX_OUTPUT_TOKENS = 1_024;
export const PROBE_MAX_REQUESTS_CEILING = 32;

export function selectProbeCases(corpus: AssistanceCorpus): readonly ScenarioCase[];
export function probeRequestCount(
  arms: readonly ProbeArm[],
  cases: readonly ScenarioCase[],
): number;
export function probeEstimateUsd(
  arms: readonly ProbeArm[],
  requests: number,
  maxInputBytes: number,
  maxOutputTokens: number,
): number;
export function probeScope(input: {
  readonly arms: readonly ProbeArm[];
  readonly cases: readonly ScenarioCase[];
  readonly corpus: string;
  readonly rubric: string;
  readonly prompts: string;
  readonly requests: number;
  readonly maxInputBytes: number;
  readonly maxOutputTokens: number;
  readonly estimatedCostUsd: number;
}): string;
export function summarizeLatencies(values: readonly number[]): {
  readonly median: number;
  readonly p95: number;
  readonly max: number;
};
```

`probeEstimateUsd` uses `estimateCostUsd` from `./translation-budget.js` with
the highest published input and output rates among the arm models, so the
reservation covers every arm.

- [ ] **Step 4: Run the test and verify it passes**

Run: `pnpm exec vitest run --config lab/audio-slice/vitest.config.ts lab/audio-slice/qualification/latency-probe.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lab/audio-slice/qualification/latency-probe.ts lab/audio-slice/qualification/latency-probe.test.ts
git commit -m "feat(lab): define the assistance latency probe matrix"
```

---

### Task 3: Streaming probe provider

**Files:**

- Create: `lab/audio-slice/qualification/latency-provider.ts`
- Create: `lab/audio-slice/qualification/latency-provider.test.ts`

- [ ] **Step 1: Write the failing test**

The test starts a local HTTP server that answers `POST /v1/chat/completions`
with OpenAI-style SSE: `data: {"choices":[{"delta":{"content":"..."}}]}`,
a final chunk carrying `usage`, and `data: [DONE]`. The first content chunk
is delayed 120 ms and the completion 320 ms.

Assert:

- `createStreamingProbeProvider` returns a `TranslationProvider` whose
  `translate` resolves `ok` with the envelope's `translation` text.
- One measurement is recorded with `ttftMs` at least 100 and below
  `totalMs`, and `totalMs` at least 300.
- Usage is read from the final chunk: `inputTokens` and `outputTokens` match
  the stub.
- A stub that returns a non-JSON body yields `VALIDATION_FAILED`.
- A request to any destination other than the pinned
  `${baseURL}/chat/completions` is refused before the network, with
  `CONFIG_INVALID`.
- An aborted signal yields `CANCELLED`.

- [ ] **Step 2: Run it and verify it fails**

Run: `pnpm exec vitest run --config lab/audio-slice/vitest.config.ts lab/audio-slice/qualification/latency-provider.test.ts`

Expected: FAIL, module not found.

- [ ] **Step 3: Implement the provider**

Contracts:

```ts
export interface ProbeMeasurement {
  readonly armId: string;
  readonly ttftMs?: number;
  readonly totalMs: number;
  readonly usage?: TranslationUsage;
  readonly status: "ok" | "failed" | "cancelled";
}

export interface StreamingProbeOptions {
  readonly armId: string;
  readonly apiKey: string;
  readonly modelId: string;
  readonly baseURL: string;
  readonly timeoutMs?: number;
  readonly maxTokens?: number;
  readonly now?: () => number;
}

export function createStreamingProbeProvider(options: StreamingProbeOptions): {
  readonly provider: TranslationProvider;
  readonly measurements: readonly ProbeMeasurement[];
};
```

Implementation requirements:

- `new ChatOpenAI({ apiKey, model, timeout, maxTokens, maxRetries: 0, useResponsesApi: false, streaming: true, streamUsage: true, verbose: false, reasoning: { effort: "none" }, modelKwargs: { response_format: { type: "json_object" } }, configuration: { baseURL, organization: null, project: null, logLevel: "off", fetch } })`.
- `fetch` throws `CONFIG_INVALID` for any URL other than
  `${baseURL}/chat/completions` and calls `fetch(url, { ...init, redirect: "error" })`.
- `translate` iterates `model.stream(messages, { signal, callbacks: [] })`,
  records `ttftMs` at the first chunk whose content is a non-empty string,
  accumulates content, records `totalMs` after the loop, and reads
  `usage_metadata` from the last chunk that has it.
- Envelope: `JSON.parse(content)` must be an object with a `translation`
  string of 1 to 4,000 characters after trimming; otherwise
  `VALIDATION_FAILED`.
- Cancellation: an aborted signal returns `CANCELLED` and records a
  `cancelled` measurement.

- [ ] **Step 4: Run the test and verify it passes**

Run: `pnpm exec vitest run --config lab/audio-slice/vitest.config.ts lab/audio-slice/qualification/latency-provider.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lab/audio-slice/qualification/latency-provider.ts lab/audio-slice/qualification/latency-provider.test.ts
git commit -m "feat(lab): measure streaming assistance latency"
```

---

### Task 4: Probe runner

**Files:**

- Create: `lab/audio-slice/qualification/run-latency-probe.ts`
- Modify: `package.json`

- [ ] **Step 1: Add the script**

```json
"lab:assistance-latency": "tsx --tsconfig lab/audio-slice/tsconfig.json lab/audio-slice/qualification/run-latency-probe.ts"
```

- [ ] **Step 2: Implement the runner**

Requirements:

- `parseArgs` options: `help`, `dry-run`, `env-file`, `owner-authorized`,
  `authorization`, `authorization-scope`.
- Preflight prints arms, cases, request count, ceilings, estimate, egress, and
  the required authorization scope.
- `--dry-run` starts two loopback stubs on `127.0.0.1`: a non-streaming
  responder and an SSE responder with a 120 ms first chunk and a 320 ms
  completion, both returning the same schema-valid fixture answers as
  `run-assistance.ts`. It runs all four arms over the six cases through
  `runScenario`, prints per-arm `summarizeLatencies` for time-to-first-token
  and total latency, and exits 0 without touching the ledger.
- The authorized path refuses, with no provider request, when: the
  authorization flag or reference is missing or malformed; the scope does not
  match exactly; `URBUDDY_TRANSLATE_ENDPOINT` is set; either language
  environment override is set; or the ledger refuses.
- The authorized path reserves through `reserveAttempt` with
  `ASSISTANCE_LEDGER_PATHS` and `ASSISTANCE_LEDGER_LIMITS`, runs the arms
  sequentially, and finishes the reservation as `completed` or
  `interrupted` with `usageTotals`.
- Non-streaming arms wrap `createTranslationProviderFromEnv` with
  `recordSentRequests` and `createBudgetedProvider`; streaming arms wrap
  `createStreamingProbeProvider` the same way, with the budget's `modelId` set
  to the arm model.
- Results: `evaluation/assistance/latency/<timestamp>/results.json` with
  scope, authorization, per-arm measurements, scenario records, usage, and
  refusals; and `summary.md` with the per-arm latency table and the statement
  that the run establishes no accuracy claim.

- [ ] **Step 3: Verify the dry run**

Run: `pnpm lab:assistance-latency --dry-run`

Expected: exit 0, no egress, four arms reported, time-to-first-token below
total latency for both streaming arms, and no ledger file created.

- [ ] **Step 4: Verify the refusals**

Run: `pnpm lab:assistance-latency`

Expected: exit 2 with the authorization requirement and the line
`No provider request was issued.`

Run: `pnpm lab:assistance-latency --owner-authorized --authorization owner-test --authorization-scope wrong`

Expected: exit 2 with the expected scope printed and no provider request.

- [ ] **Step 5: Commit**

```bash
git add lab/audio-slice/qualification/run-latency-probe.ts package.json
git commit -m "feat(lab): add the assistance latency probe runner"
```

---

### Task 5: Offline deadline analysis

**Files:**

- Create: `lab/audio-slice/qualification/latency-analysis.ts`
- Create: `lab/audio-slice/qualification/latency-analysis.test.ts`

- [ ] **Step 1: Write the failing test**

Using a synthetic measurement set and a loopback stub that replays recorded
latency, assert:

- `replayAtDeadline` with `timeScale = 3000 / D` reports an answer as shown
  when the recorded latency is below `D` and no authored final arrives before
  publication, and reports a timeout when the recorded latency exceeds `D`.
- The reported `publishedAtMs` is in case time, not wall time.
- No provider request is made: the stub counts requests and the test asserts
  the count equals the number of replays.

- [ ] **Step 2: Run it and verify it fails**

Run: `pnpm exec vitest run --config lab/audio-slice/vitest.config.ts lab/audio-slice/qualification/latency-analysis.test.ts`

Expected: FAIL, module not found.

- [ ] **Step 3: Implement the analysis**

Contracts:

```ts
export interface RecordedAnswer {
  readonly caseId: string;
  readonly armId: string;
  readonly totalMs: number;
  readonly ttftMs?: number;
  readonly translation: string; // the envelope text returned by the provider
}

export function createRecordedLatencyProvider(
  answers: readonly RecordedAnswer[],
  now?: () => number,
): { readonly provider: TranslationProvider; readonly requests: () => number };

export async function replayAtDeadline(input: {
  readonly entry: ScenarioCase;
  readonly answer: RecordedAnswer;
  readonly deadlineMs: number;
  readonly signal: AbortSignal;
}): Promise<ScenarioRecord>;
```

`replayAtDeadline` calls `runScenario(entry, PINNED_LANGUAGES.targetLanguage,
invoke, signal, 3000 / deadlineMs)` where `invoke` uses
`invokeAssistance` over the recorded-latency provider.

- [ ] **Step 4: Run the test and verify it passes**

Run: `pnpm exec vitest run --config lab/audio-slice/vitest.config.ts lab/audio-slice/qualification/latency-analysis.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lab/audio-slice/qualification/latency-analysis.ts lab/audio-slice/qualification/latency-analysis.test.ts
git commit -m "feat(lab): replay recorded latency at scaled deadlines"
```

---

### Task 6: Gate, pull request, merge

**Files:** none modified.

- [ ] **Step 1: Run the lab suite and the repository gate**

Run: `pnpm lab:audio-slice:test`

Expected: PASS.

Run: `pnpm check`

Expected: typecheck, lint, tests, cruise, knip, and prettier pass. Record the
observed totals.

- [ ] **Step 2: Push and open the draft pull request**

```bash
git push -u origin feat/assistance-latency-probe
gh pr create --draft --base master --head feat/assistance-latency-probe \
  --title "feat(lab): measure assistance latency across four configurations" \
  --body-file <path>
```

The body follows `.github/pull_request_template.md`: Summary, Implementation
map, Engineering decisions, Test evidence, Security and reliability, Known
limitations, Reviewer guidance, Documentation impact. Known limitations must
state that no authorized run is included in this pull request and that the
probe establishes no accuracy claim.

- [ ] **Step 3: Wait for CI on the reviewed head**

Run: `gh pr checks --watch`

Expected: `verify`, `native-verify`, `trufflehog`, and `body` pass.

- [ ] **Step 4: Review and resolve findings**

Invoke `requesting-code-review` against the diff, classify each finding, and
resolve accepted ones.

- [ ] **Step 5: Merge**

```bash
gh pr merge --squash --delete-branch
```

---

### Task 7: Operational run (not part of the pull request)

**Files:** none committed except the findings document in a follow-up pull request.

- [ ] **Step 1: Reconcile the ledger**

Verify the attempt-1 snapshot checksum against
`~/Documents/Urbuddy/qualification/assistance/attempt-1-2026-12-01/SHA256SUMS`,
then install it as
`lab/audio-slice/qualification/state/assistance-attempts.json`. Confirm the
ledger reports one consumed attempt and USD 0.269696.

- [ ] **Step 2: Print the required scope**

Run: `pnpm lab:assistance-latency --help` and the preflight to obtain the exact
`required authorization scope` string.

- [ ] **Step 3: Obtain the owner authorization reference and run once**

```bash
pnpm lab:assistance-latency \
  --owner-authorized \
  --authorization <owner reference> \
  --authorization-scope '<printed scope>'
```

Expected: exit 0, 24 sent requests, per-arm latency table, results under
`evaluation/assistance/latency/<timestamp>/`.

- [ ] **Step 4: Analyze and report**

Run the offline replay at 3 s, 5 s, and 8 s for every arm, compare with
attempt 1, and open a follow-up pull request with the findings document and
the semantics options for the owner.

## Self-review

**Spec coverage**

| Spec requirement                                       | Task |
| ------------------------------------------------------ | ---- |
| Shared ledger policy, 4 attempts, USD 2.00             | 1    |
| Arms, cases, ceilings, estimate, scope                 | 2    |
| Lab-only streaming provider with measurements          | 3    |
| Runner refusals, dry run, authorized path, results     | 4    |
| Offline deadline replay                                | 5    |
| Lab suite and repository gate, draft PR, review, merge | 6    |
| Ledger reconciliation and one authorized run           | 7    |

**Placeholder scan:** no TBD or TODO steps; every task names its files,
contracts, assertions, and commands.

**Type consistency:** `ProbeMeasurement` and `StreamingProbeOptions` are
defined in Task 3 and consumed by Task 4; `RecordedAnswer` and
`replayAtDeadline` are defined in Task 5; `PROBE_ARMS`,
`selectProbeCases`, `probeRequestCount`, `probeEstimateUsd`, `probeScope`, and
`summarizeLatencies` are defined in Task 2 and consumed by Tasks 4 and 5.
