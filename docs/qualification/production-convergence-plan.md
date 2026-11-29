# Milestone 5 production convergence plan

Date: 2026-11-28. Status: experimental implementation authorized.

The project owner approved the implementation-order exception under
`OWNER-M5-2026-11-28`, from master
`ef5e212836de56736380eb4de41b094b42cfdf09`. Milestone 4 semantic
qualification remains open. All existing acceptance criteria and
release gates apply to both milestones. The decision grants permission
to implement Milestone 5 experimentally before Milestone 4 completes.
Verification uses synthetic data and local loopback. Paid requests,
private meeting capture, and private transmission require separate
authorization. This decision confers no qualification or production
readiness status.

The objective is the smallest path that promotes the accepted Adaptive
Single Flow design into the existing production application, without the
final architecture depending on a qualification runner or on fixture driven
lab state.

## Ownership map

| Concern                                                                  | Owner today                                                  | Target owner                     | Action                                                                                        |
| ------------------------------------------------------------------------ | ------------------------------------------------------------ | -------------------------------- | --------------------------------------------------------------------------------------------- |
| Composition root and process lifecycle                                   | `src/bootstrap/composition.ts`                               | unchanged                        | wire the promoted surface there, and nowhere else                                             |
| Domain contracts and lifecycle                                           | `src/modules/*`                                              | unchanged                        | no new module for the surface itself                                                          |
| Speech provider, translation provider, audio source                      | `src/adapters/*`                                             | unchanged                        | reuse as is                                                                                   |
| Evidence store, logging, paths                                           | `src/platform/*`                                             | unchanged                        | reuse as is                                                                                   |
| Terminal rendering and key handling                                      | `src/presentation/*`                                         | **promote the lab surface here** | move the rendering and input concerns, not the runtime                                        |
| Session state projection for the terminal                                | `src/presentation/*` or `src/modules/session/*`              | decide once                      | the projection is domain state and belongs in a module, the rendering belongs in presentation |
| Event-driven runtime integration                                         | `lab/audio-slice/feed.ts`, `projection.ts`                   | `src/modules/session/*`          | promote the canonical event path, not the lab wiring                                          |
| Comprehension engine                                                     | `lab/audio-slice/comprehension.ts`                           | `src/modules/language/*`         | the scheduler already lives there, so the engine becomes a thin module level coordinator      |
| Qualification harness, ledger, evaluator, fixture audio, capture scripts | `lab/audio-slice/qualification/*`, `lab/audio-slice/tools/*` | **stay in the lab**              | never promoted                                                                                |
| Replay fixtures and the authored scenario                                | `lab/audio-slice/scenario.ts`, `lab/audio-slice/fixture.ts`  | **stay in the lab**              | used by tests only                                                                            |
| The frozen semantic corpus and the model comparison                      | `evaluation/language/*`                                      | unchanged                        | evidence, not runtime                                                                         |

## Reusable lab components

| Component                          | Reusable content                                                                                                                             | Not reusable                                                                                            |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `lab/audio-slice/feed.ts`          | the canonical event path: accepted transcript events into the session runtime into a projection                                              | the authored schedule plumbing, the `TurnRegistry` used only for replay turn identity                   |
| `lab/audio-slice/projection.ts`    | the revision-aware translation lifecycle and the evidence resolution rules                                                                   | the authored intelligence events and the question and suggestion model, which are not product scope yet |
| `lab/audio-slice/screen.tsx`       | the comprehension-first layout, the C, R, and Esc interaction, the stable selection, no focus theft, the explicit gap and uncertainty states | the authored question and suggestion content                                                            |
| `lab/audio-slice/comprehension.ts` | the rule that translation follows a runtime accepted event                                                                                   | the lab specific harness wiring                                                                         |
| `lab/audio-slice/qualification/*`  | nothing                                                                                                                                      | the whole directory is qualification tooling                                                            |

## Existing production components to retain

`src/modules/session/runtime.ts`, `src/modules/language/translation.ts`,
`src/modules/perception/speech.ts`, `src/adapters/*`, `src/platform/*`,
and the Commander and Ink presentation wiring in `src/bootstrap` and
`src/presentation`. The convergence must not fork these.

## Duplicated orchestration to eliminate

1. The lab owns a second transcript to screen path. The production path
   must be the only path, and the lab must consume it.
2. The lab owns a second translation wiring. The production composition
   root must own it.
3. The lab owns a second terminal application entry point. The production
   entry point must own it.
4. The lab owns a projection of session state. The projection belongs to a
   production module.

## Lab only artifacts to keep isolated

The qualification harness and its ledger, the evaluator and its
normalisation policy, the trace writers, the fixture generator, the WAV
files, the authored scenario, the captured sequence fixture, the reference
transcript, and the counterfactual suites that depend on those fixtures.

## Required production acceptance tests

1. A production transcript event reaches the surface through the production
   composition root, with no lab module imported.
2. A translation follows an accepted transcript event, and a rejected,
   duplicate, or stale event produces no translation request.
3. A translation for an older revision never overwrites a newer one.
4. A translation failure degrades only the translation, and the source
   speech stays visible.
5. Cancellation during outstanding translation work terminates it and
   leaves no orphaned request.
6. The request, input, and output ceilings are enforced before any
   outbound request, with a negative control.
7. No production module imports anything under `lab/`.
8. The production terminal surface keeps the accepted interaction
   contract: comprehension first, original on demand, explicit pending,
   provisional, committed, failed, and superseded states, stable selection,
   no focus theft, no forced mode transition, and no new panel system.

## Smallest path

1. Move the projection into a production module and express it over the
   production session runtime outputs.
2. Move the rendering and input handling into `src/presentation`, keeping
   the accepted layout and interaction contract.
3. Move the event path into `src/modules/session`, so the terminal consumes
   projected state instead of a lab feed.
4. Wire the promoted surface in `src/bootstrap/composition.ts`, and make
   the production path the only path.
5. Repoint the lab suite at the production modules, so the lab keeps
   testing the product path rather than a parallel one.
6. Run the production acceptance tests, then the repository gate, then the
   existing evidence and qualification suites unchanged.

No new framework, event bus, orchestration layer, provider abstraction,
persistence layer, or dependency is implied by this plan.

## Founder walkthrough findings

The founder reported the following after using the integrated synthetic
meeting walkthrough on master `d40cb0b7c7653e1d94abb831c05a09e64f7e5406`:

- Difficulty remembering previous context.
- Unclear speaker and addressee.
- New captions arriving before previous content is understood.
- Repeated reading to understand intent.
- Difficulty knowing how to respond.
- Unnatural Indonesian translations.
- Difficulty identifying important information.
- Excessive reading volume.

These are qualitative observations from one founder. The walkthrough used
authored Indonesian through an offline provider stub. The naturalness
finding applies to the wording the founder saw. Model naturalness, semantic
accuracy, and full-meeting acceptance remain open. The run recorded no
scored comprehension responses, recovery times, or workload ratings from
the founder. The historical human pilot protocol remains unexecuted.

## Milestone 6 experimental Catch Up

Catch Up recovers the meaning of the discussion after an explicit
last-understood anchor. History remains the place to read the transcript.
The proposed slice adds a short, cited account of what happened, where the
discussion stood, and what remained unresolved. The founder's feedback
above motivates the slice. The owner authorized experimental implementation.

### Reuse map

| Founder finding                       | Reuse and scope                                                                                                                                                        |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Previous context is hard to remember  | Reuse Meeting Convergence's last-understood anchor and its distinction between viewed, understood, retained, and missing evidence.                                     |
| Speaker and addressee are unclear     | Reuse the event-driven lab's evidence and ambiguity rules. Keep speaker identity and targeting claims withheld without qualified evidence.                             |
| New captions arrive too quickly       | Reuse production History's stable focus. Catch Up stays at its requested cutoff while streaming continues.                                                             |
| Intent takes repeated reading         | Reuse Adaptive Single Flow's on-demand Context view. Explain the discussion state with its spoken conditions and observable requests. Leave unstated intent uncertain. |
| A response is hard to formulate       | Recover a cited open question or decision condition. Evaluate response assistance separately when Respond is authorized.                                               |
| Indonesian sounds unnatural           | Keep original inspection, the existing translation labels, and bilingual review of retained model output. Assess naturalness separately from semantic fidelity.        |
| Important information is hard to find | Reuse the lab's range-and-evidence recap contract. Group material developments, the state at cutoff, and open questions, conditions, and uncertainty.                  |
| Reading volume is excessive           | Reuse the single reading column and measured viewport. Collapse repeated information and progressively disclose source.                                                |

Meeting Convergence at `d0e97e1eec9fe30a8697d6a8db3acf0371badac9`
(`evaluation/meeting-lab/convergence/README.md`) demonstrates explicit
recovery marks, partial coverage, and citation inspection. Adaptive
Single Flow at `cb31946da619855a9639dfdb3f189e64afb4c913`
(`lab/adaptive-single-flow/README.md`) demonstrates the C and Esc
interaction and stable selection. The [event-driven integration](../decisions/008-event-driven-runtime-integration.md)
supplies canonical event ownership and invalidation patterns. The lab's
`recap-available` carries a time range, text, and shared turn references.
Retain the range and resolver pattern. Production needs a canonical
occurrence and revision on each material claim's citations, beyond the
lab's recap-wide turn references. The frozen labs remain evidence.

### Interaction and output

1. In History, `M` marks a finalized caption as last understood. The
   anchor is session-local and remains explicit. Reading new text does
   not move it. `C` opens Catch Up and captures a fixed cutoff at the latest
   accepted final. Without a mark, explain how to set one. An expired mark
   keeps its position and shows which prefix is unavailable. Offer the
   retained suffix with explicit partial coverage. With no eligible
   evidence, offer History and show the reason.
2. In the existing Ink reading column show the requested and covered
   range, followed by **Since your mark**, **Discussion state**, and
   **Open questions and conditions**. Keep gaps, omissions, conflicting
   evidence, and unknowns visible. Label a proposal, decision, reversal,
   or unanswered request according to the evidence. Compress repetition
   while preserving negation, modality, owners, commitments, quantities,
   identifiers, deadlines, conditions, and corrections. Distinguish what
   was stated from what remains unverified. Where a gap could contain an
   answer, say it was unconfirmed in available evidence.
3. At viewports that fit the whole recap, show all claims together and
   mark the selected claim. In constrained viewports use the existing
   measured scroll viewport for the selected claim. Arrows select a claim. Enter opens its cited original directly at line
   one in the existing History viewport. For a claim with multiple
   sources, start with the first citation and make the other citations
   accessible in the same flow. `C` from a citation returns to the same
   recap without changing the anchor or cutoff. In Catch Up, `C` requests
   a fresh cutoff. `Esc` returns to current Live from either surface in
   one action. Resize and new events preserve selection. Keep existing
   admission, disclosure, quit, and cancellation behavior, along with the
   [terminal layout contract](../../README.md#interactive-layout-contract).

### Evidence contract and implementation boundary

- **Input and budgets.** Use accepted finalized original captions after
  the anchor through the cutoff in canonical order, up to the existing
  120-caption retention and a proposed 24 KiB UTF-8 evidence payload
  ceiling. Keep whole rows. If the limit binds, use a contiguous retained
  suffix and visibly disclose where coverage starts. History keeps its
  insertion-order retention. Its highest evicted final sequence marks
  coverage partial when a final after the anchor has already expired.
  If the newest eligible
  row cannot fit, offer source inspection and report insufficient usable
  input. Use existing gap tracking. If the snapshot cannot localize a
  discontinuity, show uncertainty for the requested range. Keep the recap
  to at most six claim rows across the three sections. Wrap full claims,
  including their conditions, without silent clipping. If material detail
  cannot fit the scope, mark the recap partial and offer the covered
  original evidence. Do not claim exhaustive recovery.
- **Claims and freshness.** A result names its request generation,
  session, anchor, cutoff, coverage, and ordered claims. Each material
  claim carries one or more in-range original occurrence and revision
  references. The configured translation target is the requested recap
  language, with English for the source-only fixture. The operation
  returns that same language tag. A claim about a reversal cites both the
  earlier position and its correction when available. Resolve them through
  current History at publication and inspection. Missing, changed, evicted, cross-session, or out-of-range
  references withhold the affected claim. Revalidate pending results
  against the evidence snapshot before publication and reject late or
  duplicate generations. New finals keep a visible as-of cutoff and a
  newer-speech notice. They never silently update the recap or establish
  that its state is still current. The anchor, selection, and reading
  position stay under user control.
- **One offline seam.** If authorized, extend the existing transcribe-port
  test seam with one Catch Up-specific asynchronous operation accepting
  the bounded snapshot and an `AbortSignal`. Use deterministic synthetic
  responses keyed to the supplied original evidence. Unknown inputs
  return insufficient evidence. Exercise delay, malformed output, and
  cancellation through the same result path. Accept at most one active
  invocation, with a proposed three-second deadline, cancellation on exit
  or supersession, and no retries. If cancellation has yet to settle, the
  invocation still occupies the slot and Catch Up reports it as busy.
  Ignore a late completion even if the operation does not honor cancellation. The production composition root
  does not wire an external provider under this exception.
- **Ownership.** Keep authoritative evidence in the existing session
  runtime and `CaptionHistory`. Validate the bounded result against that
  evidence before presentation. Reuse `terminal.tsx`, `terminal-surface.tsx`,
  and `terminal-scroll.tsx` for actions, projection, source inspection,
  and layout. Schedule work only on explicit Catch Up. Keep transcript
  admission independent and use the current resource lifecycle. No
  production imports from labs, generic summarization framework,
  multi-agent system, new storage, dependencies, or parallel application.

Structural validation proves reference identity and revision, range, and
lifecycle. Semantic entailment, compression quality, and fluency need
separate review. Label authored or deterministic output as fixture output
in all verification records.

### Speaker and addressee prerequisites

- **Speaker attribution.** [ADR-006](../decisions/006-streaming-speech-recognition.md)
  documents optional Muse diarization and the current reducer's last-label
  approximation for turn spans. Production captions do not carry that
  label today. Before display, qualify label-to-span binding, overlap,
  late labels, and reconnect boundaries with known-speaker evidence. Keep
  labels anonymous and scoped to a provider epoch until reconciliation is
  independently validated. A real name requires a trusted mapping.
- **Addressee awareness.** A speaker label identifies who spoke, within
  its coverage. Determining who was asked needs a grounded question
  anchor, explicit naming or a reliable conversational cue, and a
  validated participant mapping before claiming a named target or “you.”
  Test explicit names, team-directed requests, overlapping and corrected
  questions, and ambiguous or missing context. With insufficient evidence
  show unknown or ambiguous. Never infer an identity from a translation
  or use a guessed target to trigger a response.

### Catch Up acceptance

**Engineering verification.** Reuse the component tests, compiled PTY
smoke, and integrated synthetic walkthrough. Cover one missed interval
with repeated points, a reversed decision, a conditional commitment, a
deadline, an open question, and a capture gap. Check that each material
claim opens the exact original revision and that missing or invalid
citations cannot be shown as current. Use the existing counterfactual
patterns for missing, changed, duplicate, and out-of-order events, stale
or aborted results, anchor eviction, and changed unseen inputs. Verify
that the available evidence determines the result and that fixture
answers cannot leak across inputs. Exercise immediate source inspection,
one-action Live return, constrained resize at 48 × 8, and existing
shutdown behavior. Run repository checks, build, and compiled smoke
after implementation authorization. Engineering fixtures do not measure
model accuracy.

**Formative human pilot.** Compare baseline History with Catch Up for
four target users. Reuse the Friday and unseen cases and observation
method from the frozen kit at
`c618660ab87889bdda931bb9d7d31dcdcc0a83b7`. Counterbalance scenario and
condition, keep source and underlying translations fixed, and score first
answers before feedback. Lock matched Catch Up prompts, critical facts,
scoring, and thresholds in advance. Keep the historical protocol frozen.

| Measure                        | Proposed Catch Up threshold                                                                                                                                                                                                                                                                              |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Comprehension                  | At least 3 of 4 recover 5 of 6 rubric facts on first answer, including the current state and an unresolved condition. Median matched accuracy is at least baseline.                                                                                                                                      |
| Recovery time                  | At least 3 of 4 state the correct missing fact, explain coverage, and open its original within 60 seconds unaided. Median paired recovery time is below baseline.                                                                                                                                        |
| Reading volume                 | Median paired exposure to words during the task is at least 25% lower than baseline. Include opened sources and deliberate revisits. Exclude unchanged redraws. This measures exposure.                                                                                                                  |
| Interaction effort             | Median at most three commands to cited original and below baseline. Require one Esc to Live and record wrong turns and assistance.                                                                                                                                                                       |
| Critical semantic preservation | In every scored recap, preserve all rubric-critical facts within claimed coverage with zero unsupported material claims, lost qualifiers, or false recovery of missing speech. Disclose uncertainty and omitted coverage. Count abstentions and incomplete recoveries separately from successful recaps. |
| Perceived workload             | Median paired improvement of at least one point on the same seven-point mental-effort question, asked immediately after each task.                                                                                                                                                                       |

Report paired and participant-level results, missing data, and prior
scenario familiarity. Four people provide formative evidence about the
tested tasks. Milestone 5 still requires end-to-end full-meeting evidence.

### Respond is a separate acceptance decision

Catch Up can state a sourced open question. It does not propose a reply.
A later, separately authorized Respond slice must test reply correctness
against the selected question and valid evidence, whether uncertainty or
an ambiguous target elicits clarification, whether a changed assumption
invalidates a stale draft, and whether approval is enforced before any
action. Unsafe commitments, false authority, and action without approval
are hard failures. Neither the Catch Up pilot nor authored lab drafts
satisfy Respond acceptance.

### Owner implementation-order exception

**Status: approved by the owner on 2026-11-30.** Baseline
`d40cb0b7c7653e1d94abb831c05a09e64f7e5406`. The owner authorized only
experimental Catch Up with semantic context recovery before Milestones 4
and 5 meet their gates. The earlier `OWNER-M5-2026-11-28` decision
covers Milestone 5 separately.

Implement in the existing runtime and Ink terminal and stop at draft PR
review. Use synthetic fixtures and deterministic offline verification.
The ordinary CLI has no Catch Up provider or access to the test seam by
configuration. No external inference, paid requests, private meeting
capture or transmission, Understand, Respond, Personal Memory, or
Adaptive Learning are authorized. Qualification, release, and merge
require separate decisions.

For engineering review, run `pnpm build` and
`node tooling/smoke-terminal.mjs`. The English and Indonesian Catch Up
cases use the compiled transcribe port, hash-pinned synthetic WAV,
and evidence-matched authored claims. The Indonesian case also uses the
existing translation adapter through local loopback and checks delayed
publication without changing the selected original citation. Its PTY
frames show all three claims together at 100 × 24 and the full rollout
condition at 48 × 8.

### Manual founder walkthrough

Run `pnpm build && node tooling/terminal-walkthrough.mjs --catch-up`.
Keep the loopback server open and paste the printed launch command into a
second terminal. Start around 100 × 24. After completed review, press
`H`, Up four times, then `M` to mark the opening caption. Use History
first to find the cancellation, conditional Monday rollout, and unresolved
test owner. Press `C` to compare the three authored Indonesian claims.
Select **Status diskusi**, then press Enter for the exact English
condition. Use `C` back to the recap, narrow to 48 × 8, and verify the
whole conditional sentence via paging. One `Esc` returns to Live.
Press `Q` to exit and Ctrl-C in the server terminal to close loopback.

Use the walkthrough for descriptive review. Citation checks verify that
the original occurrence and revision still resolve. Semantic entailment
requires reading the cited originals and judging whether they support
the claim. The authored Indonesian wording and loopback translations
provide no model-accuracy or bilingual sign-off evidence.

**Gates that remain open.** In parallel, run the structured baseline
follow, review, and diagnosis workflow for Milestone 5. Its gate remains
following, reviewing, and diagnosing a full meeting from the terminal
alone. For Milestone 4, use the
[retained bilingual review packet](../../evaluation/language/human-review.md),
preserve frozen scores, adjudicate source ambiguity separately, and grade
naturalness separately from fidelity. Zero critical semantic errors on the
mandatory corpus and outstanding real-time language requirements remain
in force. The Catch Up fixture run and formative pilot count for their
specific scope and do not confer qualification, model approval, or
production readiness. The canonical nine-milestone roadmap stays in force.
