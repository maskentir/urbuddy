# Assistance latency probe

Date: 2026-12-05. Status: design accepted, implemented in
[PR #41](https://github.com/maskentir/urbuddy/pull/41).

## Context

Milestone 6 (Communication Intelligence) cannot show a single answer.
Attempt 1 (`docs/qualification/assistance-qualification-2026-12-01.md`)
measured real inference latency against the product's 3 s assistance
deadline:

| Capability  | Answered | Median | p95 / max | Over 3 s |
| ----------- | -------: | -----: | --------: | -------: |
| Translation |    10/10 |  2.9 s |     3.9 s |      n/a |
| Catch Up    |      3/4 |  6.0 s |     7.8 s |      3/3 |
| Understand  |      6/6 |  5.6 s |     7.2 s |      6/6 |
| Respond     |      8/8 |  4.2 s |     5.0 s |      8/8 |

All 18 assistance requests timed out, so no validated answer was shown,
although 17 of 18 answers passed the production readers. The deadline
counterfactual (`~/Documents/Urbuddy/qualification/assistance/attempt-1-2026-12-01/derived/counterfactual-deadlines.json`)
shows that a longer deadline alone does not produce usable answers:

| Deadline | Catch Up              | Understand                        | Respond              |
| -------- | --------------------- | --------------------------------- | -------------------- |
| 3 s      | 0/4 shown             | 0/6 shown                         | 0/8 shown            |
| 5 s      | 0/4 shown             | 1/6 shown                         | 3/8 shown, 5/8 stale |
| 8 s      | 3/4 shown, 1 readable | 6/6 shown, 6/6 after speech ended | 3/8 shown, 5/8 stale |

The production adapter is non-streaming (`streaming: false`), with an 8 s
timeout, 1,024 output tokens, `reasoning: none`, and zero retries. The slot
cancels cooperatively at 3 s while the provider call continues to 8 s and is
still billed. Requests are small (about 534 input and 134 output tokens on
average), so latency is dominated by model latency rather than payload size.

Two questions therefore decide the milestone: can any configuration bring
assistance inference under the deadline, and if not, which lifecycle
semantics make a later answer usable. This phase answers the first with
measurement.

## Owner decisions

1. **Ledger ceiling raised to 4 attempts and USD 2.00 cumulative estimate**
   (2026-12-05). The previous ceiling was 2 attempts and USD 0.60, with one
   attempt consumed at a reserved estimate of USD 0.269696. A latency probe
   plus later model qualification and re-qualification cannot fit in one
   remaining attempt. Actual spend per attempt is about USD 0.03, so this is
   headroom, not a spending target.
2. **The probe is authorized as a bounded paid run** within the owner's
   standing budget. It uses one attempt.

## Decision

Add a lab-only latency probe that measures time-to-first-token and
full-response latency for four configurations on a fixed subset of the frozen
corpus, then recompute the deadline counterfactual offline from the recorded
latencies. Production code is unchanged.

Rejected alternatives:

- **Raise the product deadline now.** The counterfactual shows a longer
  deadline mostly converts timeouts into stale results. Changing the deadline
  before measuring configuration latency would hide the real constraint.
- **Change the assistance prompts.** Prompts are part of what is being
  qualified, and attempt 1's semantic review is still pending. A latency
  probe must not change them.
- **Reuse the qualification runner.** It requires `maxRequests` at or above
  the full corpus need (28) and pins a single model and transport, so it
  cannot express a matrix within the ledger budget.
- **Measure with the production adapter only.** It cannot stream, so
  time-to-first-token is unobservable.

## Design

### Ledger policy (`lab/audio-slice/qualification/assistance-ledger-policy.ts`)

Shared ledger paths and limits, imported by both the qualification runner and
the probe, so one ceiling governs both:

- paths: `state/assistance-attempts.json` and `state/assistance-attempts.lock`
- limits: `maxAttempts: 4`, `maxCostUsd: 2`

`run-assistance.ts` switches to the shared policy; its local constants are
removed.

### Probe definition (`lab/audio-slice/qualification/latency-probe.ts`)

Pure functions, unit-tested:

- **Arms:** `terra-nonstream`, `terra-stream`, `luna-nonstream`,
  `luna-stream`.
- **Cases:** the first two cases of each assistance capability in corpus
  order: `cu-001`, `cu-002`, `un-001`, `un-002`, `re-001`, `re-002`.
- **Requests:** 6 cases x 4 arms = 24.
- **Ceilings:** 16,000 serialized input bytes per request, 1,024 output
  tokens, hard request ceiling 32.
- **Estimate:** worst-case published rates (Terra) over all 24 requests:
  `ceil(24 x (16000 + 2048) / 4)` input tokens and `24 x 1024` output tokens
  at USD 1.00 / 5.00 per million = **USD 0.231168**. Cumulative reserved
  estimate after this attempt: USD 0.500864.
- **Scope string:** `mode=latency-probe;arms=...;models=...;cases=...;corpus=<sha>;rubric=<sha>;prompts=<sha>;maxRequests=24;maxInputBytes=16000;maxOutputTokens=1024;estimatedCostUsd=0.231168`.
  The scope binds the arm labels and their models, so remapping an arm to a
  different model invalidates the authorization.
  The authorization scope must match exactly, as in the qualification runner.

### Streaming probe provider (`lab/audio-slice/qualification/latency-provider.ts`)

Lab-only `TranslationProvider` that satisfies the same port as the production
adapter and records measurements:

- `ChatOpenAI` with `streaming: true`, `streamUsage: true`, and otherwise the
  production parameters: model, 1,024 max tokens, zero retries, 8 s timeout,
  `reasoning: { effort: "none" }`, `response_format: { type: "json_object" }`,
  destination pin to `https://api.openai.com/v1/chat/completions`, and
  `redirect: "error"`.
- `translate()` iterates `model.stream(messages, { signal })`, records
  `ttftMs` at the first chunk with non-empty content, accumulates content,
  records `totalMs` at completion, and reads `usage_metadata` from the final
  chunk.
- Envelope validation matches the adapter's contract: the accumulated content
  must parse to `{ translation: string }`; otherwise `VALIDATION_FAILED`.
- Non-streaming arms use the production adapter unchanged, so their
  measurement stays comparable with attempt 1.

This provider is never promoted to production.

### Runner (`lab/audio-slice/qualification/run-latency-probe.ts`)

`pnpm lab:assistance-latency`, mirroring the qualification runner's refusals:

- prints the preflight: arms, cases, ceilings, estimate, egress, and the
  required authorization scope;
- refuses without `--owner-authorized`, `--authorization`, and an exactly
  matching `--authorization-scope`;
- refuses an endpoint override and the two language environment overrides;
- reserves the attempt in the shared ledger before the first request, and
  finishes it as `completed` or `interrupted` with provider-reported usage;
- runs each arm sequentially over the six cases through the production
  scenario path, so lifecycle at the production deadline is recorded too;
- writes `evaluation/assistance/latency/<timestamp>/results.json` and
  `summary.md`;
- `--dry-run` runs the same path against a local stub that streams SSE chunks
  at controlled delays and a non-streaming stub, with no credential, no
  egress, and no ledger entry.

### Offline analysis (`lab/audio-slice/qualification/latency-analysis.ts`)

After a paid run, recorded per-case latencies and answers are replayed
through `runScenario` against a recorded-latency stub with
`timeScale = 3000 / D`, which evaluates deadline `D` without changing
production code and without any further provider request. The analysis
reports, per arm and per deadline (3 s, 5 s, 8 s): answers shown, timeouts,
stale-before-publication, replies withdrawn, and the reading window, next to
attempt 1's numbers.

## Safety and refusals

- No production module changes; the probe lives under `lab/`.
- Egress only to `https://api.openai.com/v1/chat/completions`, through the
  destination pin, with `redirect: "error"`. The probe refuses to run when any
  tracing environment variable (`LANGCHAIN_TRACING`, `LANGCHAIN_TRACING_V2`,
  `LANGSMITH_TRACING`, `LANGSMITH_TRACING_V2`) is set, because tracing would
  send request payloads to a tracing service.
- Payload is the frozen synthetic corpus and the frozen prompts: no audio, no
  Muse session, no private data.
- The ledger reserves before the first request; a reused authorization, a held
  lock, a malformed ledger, the attempt ceiling, and the cumulative cost
  ceiling all refuse before any outbound request.
- The probe establishes no accuracy claim. Its answers are latency evidence
  only; semantic verdicts stay with the frozen rubric and human review.

## Acceptance criteria

1. `pnpm lab:audio-slice:test` passes, including new unit tests for case
   selection, scope and estimate arithmetic, streaming measurement against a
   local SSE stub, envelope validation, destination pinning, and ledger
   policy.
2. `pnpm lab:assistance-latency --dry-run` completes with no egress and
   reports deterministic time-to-first-token and total latency per arm.
3. The runner refuses every unauthorized path with no provider request.
4. The ledger reconciliation test proves the ceiling: with attempt 1
   installed, attempts 2, 3, and 4 are accepted, a fifth is refused, and the
   cumulative reserved estimate cannot exceed USD 2.00.
5. One authorized run produces `results.json` and `summary.md` with per-arm
   median, nearest-rank p95, and maximum for time-to-first-token and total
   latency.
6. The offline analysis reproduces attempt 1's counterfactual shape for the
   recorded arm and reports the same table for the other arms.

## Non-goals

- No change to the production adapter, the assistance slot, the 3 s deadline,
  or the terminal surface.
- No semantic qualification and no accuracy claim.
- No streaming in production; the probe only measures whether it would help.
