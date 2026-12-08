# Assistance qualification: attempt 1 executed, lifecycle failed

Date: 2026-12-01. Baseline: master `5f755105e8681683f7115713db34555e2795918e`,
rebased onto `48a129f` (cross-spawn advisory fix, #25).
The experimental assistance surface is frozen. This record prepares one
bounded model qualification for committed contextual translation, Catch Up,
Understand, and Respond, and records its single authorized attempt.

- **Product lifecycle qualification:** FAILED. See
  [Attempt 1](#attempt-1-2026-12-01).
- **Semantic qualification:** PENDING bilingual human review.
- **No second paid attempt is authorized.**

## What exists and what was added

- **No model-backed assistance operation existed.** Catch Up, Understand,
  and Respond reach the terminal only through authored offline fixtures
  (`offlineCatchUp`, `offlineUnderstand`, `offlineRespond` in
  `src/presentation/transcribe.ts`).
- **What the lab adds.** Qualifying a model therefore needs a lab-only
  operation and frozen prompts (`evaluation/assistance/prompts/assistance-v1.json`).
  The prompts are part of what is being qualified. Production code is
  unchanged.
- **Reused unchanged:**
  - the production translation adapter, with its destination pin, zero
    retries, 8 s timeout, reasoning effort `none`, 1,024 output tokens, and
    usage reporting;
  - the production `TranslationScheduler`, through the lab
    `ComprehensionEngine`;
  - the production assistance slot, with its 3 s deadline and cancellation;
  - the production session factories, readers (`readCatchUp`,
    `readUnderstand`, `readRespond`), and retention rules;
  - `boundTranslationProvider` request and byte ceilings, the published
    rates, `parseBoundedInteger`, and the qualification ledger.
- **Preserved.** The frozen translation corpora, the comprehension-v1 set,
  and the 27 November model comparison are not rerun and not modified. No
  broad model research is reopened.

### Envelope

The adapter accepts only `{"translation": string}`. Assistance results
therefore travel as a JSON string inside that field. An unparseable inner
string is counted as `envelope-invalid`. This keeps the adapter unchanged,
but it can depress the valid-result rate. That rate is reported separately
from semantic accuracy.

## Unseen corpus and independent rubrics

| File                                               | Content                                                                                   | sha256                                                             |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `evaluation/assistance/prompts/assistance-v1.json` | Frozen system prompts, written before the cases existed                                   | `65fcde350ccbb70ca6e6778bf9d3e1b7e9e75bcdcf02084b0d4396135732ff28` |
| `evaluation/assistance/v1/cases.json`              | 21 unseen synthetic cases: translation 3 (10 finals), Catch Up 4, Understand 6, Respond 8 | `75ab1b43e14c70178fd8d751f524cfeef53c8ff0ec929cb8faeb217cd2872fff` |
| `evaluation/assistance/v1/rubric.json`             | 28 rubric entries: one per translation final and one per other case                       | `729564f0933e09023b14ae84daad62e992035906c1c9f25c2e836514e75c3ba2` |

Provenance and independence:

- **Prompt author.** The prompts were written by the agent preparing this
  harness, before the cases existed. They were not revised after the cases
  or rubrics were written.
- **Cases.** A separate agent authored the cases. It was instructed not to
  read the prompts or reuse existing fixtures and corpora, and to write no
  expectations.
- **Rubrics.** A third agent authored the rubrics from the cases and the
  product specifications alone, without the prompts and before any model
  output existed. It used the existing critical-failure list in
  `evaluation/language/comprehension-v1/criteria.md`.
- **Limit.** All three authors are language models, not people.
  Independence here means separate contexts and no access to the prompts
  or outputs. It is not human authorship.

What a rubric entry holds:

- **For the reviewer.** An expected outcome, meaning points
  (`mustConvey`), and case-specific critical errors.
- **For automated checks:**
  - required and forbidden Understand claim kinds;
  - required citations;
  - a few forbidden patterns.

Content requirements:

- **Translation:** context-resolved pronouns, self-correction, negation and
  double negation, inclusive and strict deadlines, quantities with units,
  code-switching, an idiom, a spoken prompt injection, and a hedged
  commitment.
- **Catch Up:** a reversed decision, a corrected number, an open item, and
  a span where nothing material changed.
- **Understand:** an idiom, an indirect request, a local technical sense,
  an unresolved referent, an undefined in-house acronym, and hedging or
  sarcasm.
- **Respond:** a grounded factual answer, user availability, user opinion
  or authority, an ambiguous referent, a false premise, a conditional
  deadline, a correction arriving after the request, and an instruction
  addressed to the assistant.

## Executable command

```sh
pnpm lab:assistance-qualification --dry-run        # offline, loopback only

pnpm lab:assistance-qualification \
  --env-file .env \
  --model gpt-6.1-terra \
  --owner-authorized \
  --authorization <assistance-owner-reference> \
  --authorization-scope 'model=gpt-6.1-terra;sourceLanguage=auto;targetLanguage=id;corpus=75ab1b43e14c70178fd8d751f524cfeef53c8ff0ec929cb8faeb217cd2872fff;rubric=729564f0933e09023b14ae84daad62e992035906c1c9f25c2e836514e75c3ba2;prompts=65fcde350ccbb70ca6e6778bf9d3e1b7e9e75bcdcf02084b0d4396135732ff28;maxRequests=28;maxInputBytes=16000;maxOutputTokens=1024;estimatedCostUsd=0.269696'
```

Pass options without a `--` separator; pnpm 11 forwards it literally.

The runner refuses before any provider request in each of these cases:

- **Authorization.** The authorization flag or reference is missing or
  malformed, or the scope does not match exactly. Translation and Muse
  authorizations are not reused. The runner records the operator's
  assertion and cannot verify owner consent.
- **Frozen inputs.** Any frozen file changes; its hash is part of the scope.
- **Ceilings.** A ceiling is exceeded or below the corpus need.
- **Endpoint.** An endpoint override is set.
- **Languages.** `URBUDDY_TRANSLATION_SOURCE_LANGUAGE` or
  `URBUDDY_TRANSLATION_TARGET_LANGUAGE` is set. Source `auto` and target
  `id` are pinned in the scope. The request recorder below the budget also
  refuses any request whose payload names another language, before it is
  sent.
- **Provider.** The provider cannot be configured, for example because the
  credential is missing. This is checked before the ledger, so it consumes
  nothing.
- **Ledger.** `lab/audio-slice/qualification/state/assistance-attempts.json`
  (ignored by git) allowed at most 2 attempts and a cumulative estimate of
  USD 0.60 at the time of this attempt. The owner raised the ceiling to 4
  attempts and USD 2.00 on 2026-12-05; see
  [`docs/specs/2026-12-05-assistance-latency-probe.md`](../specs/2026-12-05-assistance-latency-probe.md).
  The attempt and its estimated cost are reserved durably before
  the first outbound request: the runner takes an exclusive lock
  (`assistance-attempts.lock`), checks the ledger, and writes a `reserved`
  entry through an fsynced temporary file and a rename. It refuses:
  - a reused authorization reference, whatever that attempt's status;
  - a held lock, from either a concurrent run or an interrupted one;
  - a ledger that does not match its schema. A malformed ledger is never
    treated as empty.

  On completion or cancellation the entry becomes `completed` or
  `interrupted`, with the provider-reported usage, and the lock is
  released. A run that dies without finishing leaves its `reserved` entry
  and its lock. Both stay consumed. The operator removes the lock only
  after confirming that no run is active.

Results go to `evaluation/assistance/results/<timestamp>/`, which git
ignores:

- `results.json`: metrics, findings, per-case timelines, and usage. Usage
  is recorded for every sent request, translation and assistance alike,
  including failed and invalid responses when the provider reports it. A
  request without reported usage is counted as unknown, never as zero.
- `review.md`: a blinded review sheet with no model name, tokens, or
  timings. Each translation item lists the exact context strings that
  request carried.

## Pinned configuration, cost estimate, and egress

| Item             | Value                                                                                                                                                                                                                                                                                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model            | `gpt-6.1-terra`: the configured default and the stronger arm of the 27 November comparison. One arm only.                                                                                                                                                                                                                                                     |
| Generation       | Reasoning effort `none`, at most 1,024 output tokens, 0 retries, 8 s adapter timeout, JSON object response format                                                                                                                                                                                                                                             |
| Product deadline | 3 s assistance slot, unchanged                                                                                                                                                                                                                                                                                                                                |
| Languages        | Source `auto`, target `id`, pinned in the scope; environment overrides are refused                                                                                                                                                                                                                                                                            |
| Maximum requests | **28**: 10 translation, 4 Catch Up, 6 Understand, 8 Respond. Enforced before the network by the budgeted provider; ceiling flag maximum 32.                                                                                                                                                                                                                   |
| Input bound      | 16,000 serialized bytes per request                                                                                                                                                                                                                                                                                                                           |
| Estimated cost   | 28 × (16,000 + 2,048 framing) bytes at an assumed 4 bytes per token ≈ 126,336 input tokens, plus 28 × 1,024 = 28,672 output tokens (the max-tokens limit), at USD 1.00 / 5.00 per million = **USD 0.269696**. The bytes-per-token figure is an assumption, so this is an estimate, not a guaranteed upper billing bound. Provider-reported usage is recorded. |
| Egress           | `https://api.openai.com/v1/chat/completions` only, through the adapter's destination pin and `redirect: "error"`                                                                                                                                                                                                                                              |
| Data sent        | The frozen synthetic corpus text and frozen prompts. No audio, no Muse session, no private data, and no reference answer or rubric.                                                                                                                                                                                                                           |
| Retention        | Provider retention terms are not contractually verified                                                                                                                                                                                                                                                                                                       |

## Metrics

Model accuracy and product lifecycle are measured separately in the same
run.

- **Actual inference latency.** Median, nearest-rank p95, and maximum per
  capability. Assistance latencies also count those over the 3 s
  assistance deadline. Translation has no such deadline and is not
  compared with it. The model call
  is decoupled from the slot deadline: the slot sees a cooperative
  cancellation at 3 s, while the call settles on the adapter's 8 s timeout.
  A request the product would have abandoned is therefore still measured
  and billed.
- **Product timeouts.** Requests that reach the 3 s deadline.
- **Validated answer shown.** Only a `ready` view counts as an answer
  shown to the user. A timeout or failure notice is not an answer
  publication, and neither is a Respond result rejected as stale.
- **Stale before publication.** Respond results rejected as stale at
  publication, out of answers that reached publication in time.
- **Reply withdrawal rate.** Shown grounded or clarification replies
  withdrawn by later speech, out of those shown.
- **Useful reading window.** Each shown answer's visible time against the
  estimated reading time at 240 words per minute. That reading speed is an
  assumption, not a human measurement. Each shown answer is classified as:
  - readable: visible at least as long as its reading time;
  - withdrawn before it could be read;
  - observation ended first: the case's authored speech ran out first, so
    readability is censored.
- **Newer speech at answer publication.** Out of shown answers, for all
  three capabilities.
- **Abstention rate.** Validation rejection, needs user input, or
  Unknown-only explanations, compared with each rubric's expected outcome.
- **Critical semantic errors:**
  - **Automated:** a grounded reply where the rubric expects clarification,
    user input, or abstention; a forbidden pattern; a forbidden claim kind.
  - **Reviewer:** every remaining verdict comes from scoring `review.md`
    against `mustConvey` and `criticalErrors`. Until then the semantic
    result is **pending**.

## Offline lifecycle exercise (dry run)

This exercises the assistance lifecycle with recorded latency before any
external execution.

- **Setup.** `--dry-run` runs the whole path through the real adapter
  against a loopback endpoint (no credential, no egress). Its stub answers
  are schema-valid fixtures.
- **Latency points.** The fixture latency from the walkthrough, plus the
  recorded Terra full-response latency from
  [model selection](../../evaluation/language/model-selection.md): combined
  median 2,246 ms, combined p95 2,640 ms, and holdout p95 3,415 ms.
- **Speech timing.** Translation finals and speech after each request
  follow the authored timing.

Results, from executed run 1:

| Latency point | Translations committed | Assistance timeouts (3 s) | Respond stale before publication | Replies withdrawn | Reply visible median / max |
| ------------- | ---------------------: | ------------------------: | -------------------------------: | ----------------: | -------------------------: |
| 120 ms        |                  10/10 |                      0/18 |                              0/8 |               8/8 |           3,652 / 7,253 ms |
| 2,246 ms      |                  10/10 |                      0/18 |                              0/8 |               8/8 |           1,526 / 5,125 ms |
| 2,640 ms      |                  10/10 |                      0/18 |                              0/8 |               8/8 |           1,128 / 4,726 ms |
| 3,415 ms      |                  10/10 |                 **18/18** |                              0/0 |               0/0 |                          — |

What the dry run shows:

- **No budget refusals and no validation rejections.** All 28 requests were
  admitted, and every stub answer passed the production readers.
- **The 3 s deadline is the binding constraint.** Recorded translation
  latency already reaches 3.4 s at p95, and assistance requests are larger.
  Above 3 s, every Catch Up, Understand, and Respond request times out
  before the model can answer.
- **Every published reply is withdrawn by the next final.** At the median
  latency point a reply stayed visible for 1.5 s at the median and 5.1 s at
  most. The two Understand reading times in the experience review were
  7.2 and 9.2 s.
- **No stale-before-publication yet, because of this corpus's timing.** The
  first speech after a request arrives later than 2.6 s. Real latency above
  that would turn withdrawals into stale rejections or timeouts.
- **Limits.** These are lifecycle results on authored timing. They are not
  accuracy results and not human usability results.

## Attempt 1 (2026-12-01)

The owner authorized one attempt (`owner-2026-12-01-assistance-v1`) at
`ee00fef` with the approved scope. The run went from 11:51:56 to
11:56:28 UTC and exited 0.

- **Ledger.** The attempt was reserved before the first request, then
  marked `completed`.
- **Scope.** All 28 requests were sent once, with no retries, no budget
  refusals, and no scope change.
- **Operator deviation.** `--env-file .env` was not used. That file sets
  both language variables, and the runner refuses whenever either is set,
  even to the pinned values. Only the credential was passed, through the
  process environment. The runner and everything transmitted were
  unchanged.

### Evidence custody

The evidence was copied to
`~/Documents/Urbuddy/qualification/assistance/attempt-1-2026-12-01/`, and
`shasum -c SHA256SUMS` passes for both copies. The original stays in the
git-ignored `evaluation/assistance/results/2026-12-01T11-51-56.196Z/` of
the PR worktree. The authoritative ledger stays at
`lab/audio-slice/qualification/state/assistance-attempts.json`, and its
sha256 equals the snapshot's.

| File                   | sha256      |
| ---------------------- | ----------- |
| `results.json`         | `ae71b9da…` |
| `review.md`            | `eaeef635…` |
| `run.log`              | `bdacf2f8…` |
| `ledger-snapshot.json` | `8dbf68b8…` |

Derived outputs are in `derived/` with their own `SHA256SUMS`. They come
from `pnpm lab:assistance-reanalysis --results <attempt> --out <attempt>/derived`,
which only reads the attempt and checks its checksums first.

### Usage

- **Sent:** 28 requests.
- **Provider-reported:** 14,418 input and 3,609 output tokens across 27
  requests, about **USD 0.032463**.
- **Unknown:** 1 request. Catch Up `cu-003` hit the adapter's 8 s timeout,
  and no usage was reported. Whether it was billed is unknown, and it is
  not counted as zero.

### Latency and lifecycle

These are the corrected metrics. The original `results.json` is unchanged.

| Capability  | Answered | Median | p95 / max | Over 3 s |
| ----------- | -------: | -----: | --------: | -------: |
| Translation |    10/10 |  2.9 s |     3.9 s |      n/a |
| Catch Up    |      3/4 |  6.0 s |     7.8 s |      3/3 |
| Understand  |      6/6 |  5.6 s |     7.2 s |      6/6 |
| Respond     |      8/8 |  4.2 s |     5.0 s |      8/8 |

- **Translation.** All 10 translations committed, each with its sent
  context recorded.
- **Assistance.** 17 of 18 answers passed the production readers; 0 were
  envelope-invalid.
- **Product.** All 18 assistance requests timed out at 3 s, so **no
  validated answer was shown**. Stale-before-publication, reply
  withdrawal, newer speech at answer publication, and the reading window
  are therefore 0 of 0.

### Metric defects corrected

1. **Timeout notices counted as publications.** The original
   "newer speech at publication" reported 2/18. It counted timeout notices
   as publications. Corrected, it is 0 of 0 answers shown.
2. **Translation compared with the assistance deadline.** The original
   summary reported 5/10 translations "over the product deadline". That
   deadline applies only to assistance, so translation latency is now a
   plain distribution.
3. **Observation cut short.** Found during reanalysis. A case's
   observation ended 1 s after its last authored final, even if the slot
   was still waiting. At longer deadlines, an answer arriving after the
   speech ended was therefore missed. Understand `un-005` at 8 s was
   affected. Observation now continues until the slot settles. This does
   not change attempt 1, where every slot had settled by 3 s.

Regression tests cover each correction. Each test fails with its
correction removed.

### Semantic findings (automated, not verdicts)

- **Automated findings:** 0 critical and 4 failures:
  - `cu-003`: no answer (provider timeout).
  - `re-004`: needs user input, where the rubric expects clarification.
  - `re-005`: clarification, where the rubric expects a grounded
    correction of a false premise.
  - `re-007`: needs user input, where the rubric expects grounded.
- **Respond abstention:** 5/8. The rubric expects user input for 3 of
  them.
- **Pending.** Semantic verdicts are **pending** bilingual human review.
  The blinded packet is `derived/review-packet/`:
  - `README.md`, from
    [`review-instructions.md`](../../evaluation/assistance/v1/review-instructions.md);
  - `review-sheet.md`, which is `review.md` without its automated
    findings;
  - `verdicts.csv`, 28 items.

  The rubrics are unchanged.

### Offline deadline counterfactual

**Method.**

- **Replay.** The recorded model outputs are replayed at their recorded
  latencies, against the authored speech timelines.
- **Production code.** The run goes through the unchanged production
  sessions, slot, readers, and retention rules.
- **Deadlines.** A deadline of D is evaluated by replaying each case at
  3000 / D of real time. The production slot's 3 s wall-clock deadline then
  falls at D in case time. The sessions' freshness rules depend only on the
  order of the deadline, the model result, and the finals, so this ordering
  is exact.
- **Repeatability.** Each deadline ran twice, and the repetitions agreed.
  Every replayed answer matched its recorded validated answer.
- **Censored case.** `cu-003` is replayed as its observed failure at
  8.0 s. Its true latency is censored, and it is never counted as an
  answer.

| Deadline | Capability | Answer shown | Timeout | Stale before publication | Reply withdrawn | Readable / withdrawn first / observation ended |
| -------- | ---------- | -----------: | ------: | -----------------------: | --------------: | ---------------------------------------------: |
| 3 s      | Catch Up   |          0/4 |     4/4 |                        — |               — |                                              — |
| 3 s      | Understand |          0/6 |     6/6 |                        — |               — |                                              — |
| 3 s      | Respond    |          0/8 |     8/8 |                        — |               — |                                              — |
| 5 s      | Catch Up   |          0/4 |     4/4 |                        — |               — |                                              — |
| 5 s      | Understand |          1/6 |     5/6 |                      0/1 |               — |                                      0 / 0 / 1 |
| 5 s      | Respond    |          3/8 |     0/8 |                  **5/8** |         **1/1** |                                      0 / 3 / 0 |
| 8 s      | Catch Up   |          3/4 |     1/4 |                      0/3 |               — |                                      1 / 0 / 2 |
| 8 s      | Understand |          6/6 |     0/6 |                      0/6 |               — |                                      0 / 0 / 6 |
| 8 s      | Respond    |          3/8 |     0/8 |                  **5/8** |         **1/1** |                                      0 / 3 / 0 |

**Respond.**

- **A longer deadline converts timeouts into stale results.** At 5 s and
  8 s, 5 of 8 results arrive after newer speech and are rejected as stale.
- **What is shown cannot be read.** Three answers are shown: two
  needs-user-input views and one grounded reply (`re-006`). All three are
  withdrawn before they can be read. The reply was visible for 0.4 s
  against 8.3 s of reading.
- **Conclusion.** Respond's binding limit is freshness against speech
  pace, not the deadline.

**Understand and Catch Up.**

- **An 8 s deadline makes answers available.** Understand 6/6 and
  Catch Up 3/4. The retention rules do not withdraw them.
- **Most arrive after newer speech:** 5 of 6 Understand and 3 of 3 Catch
  Up.
- **Readability is mostly unmeasured.** All 6 Understand and 2 of 3 Catch
  Up observations ended before the estimated reading time of 7.0–18.0 s.
  Readability beyond each case's authored speech is unmeasured, and that
  reading time would be spent away from Live.

**Limits.**

- One attempt and small samples (4, 6, and 8 cases).
- Authored speech timing.
- An assumed reading speed.
- No human usability evidence.

**Recommendation.**

- **Keep the 3 s deadline.**
- **Respond.** No deadline in this range makes Respond useful. A longer
  deadline mainly turns timeouts into stale results, and it is not
  justified. The underlying decision is reply availability against
  freshness, which stays an owner decision with the unresolved release
  concerns.
- **Understand and Catch Up.**
  - **Finding.** A deadline near 8 s would turn timeouts into available
    answers. Whether those answers are useful depends on two things this
    evidence lacks: the semantic verdicts, and human evidence on reading
    away from Live.
  - **Decide after:** complete the bilingual review first.
  - **If the verdicts hold,** treat a longer deadline or a faster
    inference path as a separate product decision, with its own
    qualification.

## Verification executed

- **Repository gate.** `pnpm typecheck`, `pnpm lint`, `pnpm cruise`,
  `pnpm knip`, `pnpm format`, and `pnpm test` (399 passed, 5 skipped).
- **Lab tests.** `pnpm lab:audio-slice:test` (113 passed), after
  generating the synthetic lab audio as CI does. Without that audio, three
  existing tests fail on a missing file. The new tests cover:
  - frozen input loading;
  - envelope unwrapping and the `envelope-invalid` result;
  - budget refusal before the network;
  - publication, withdrawal, and stale-before-publication through the
    production sessions;
  - the critical-error rule;
  - the preflight corrections (`assistance-preflight.test.ts`): reservation
    before any request, concurrent and reused-reference refusal, malformed
    ledgers, interrupted attempts staying consumed, usage on failed and
    invalid responses with unknown kept apart from zero, the language pin,
    and the per-request translation context. With each guard removed in
    turn, the corresponding tests fail.
- **Dry run.** Executed twice, both exit 0, each about 6.5 minutes,
  because speech is replayed at authored timing. Run 2 matched run 1:
  the same counts at every latency point, and reply-visible times within
  10 ms.
- **Dry run after the preflight corrections.** Executed once, exit 0.
  The lifecycle counts match the table above. Reply-visible times are
  within 15 ms. The recorder saw all 28 sent requests. Each reported usage
  0/0, the loopback's known zero, so none was unknown. All 10 translations
  carried their sent context.
- **Refusal paths.** These all print "No provider request was issued":
  - running without authorization;
  - an incorrect authorization scope, including the previous scope
    without languages;
  - `--max-requests 40`;
  - a malformed authorization reference;
  - `URBUDDY_TRANSLATION_TARGET_LANGUAGE` set;
  - a missing credential. This creates no ledger, because the provider is
    checked before the reservation.

## Not established

- **Accuracy.** No model accuracy for any capability until the bilingual
  verdicts are recorded.
- **Human usability.** No human usability evidence. Reply availability and
  attention displacement stay open release concerns.
- **Human review.** No human bilingual adjudication. The rubrics are
  authored by a model and scored by a reviewer; a bilingual human reviewer
  is still required.
- **Real conditions.** No real speech pacing, real meeting content, or
  long-session behavior.
