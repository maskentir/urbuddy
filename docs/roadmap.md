# Canonical roadmap

Capability milestones in dependency order. Each milestone ships a
product capability with an acceptance gate; reliability, security, and
observability are built into every integration, not deferred to the
end. Milestone names describe capabilities, not internal phases.

Status values: `done`, `next`, `planned`.

## 1. Application Foundation — done

Product outcome: a coherent engineering platform (kernel, contracts,
toolkit, toolchain, governance) that makes each subsequent milestone
faster and safer without becoming a framework of its own.

Dependencies: none (greenfield).

Scope: typed errors, identities, lifecycle, configuration, security
policy, CLI, terminal smoke path, architecture enforcement,
deterministic tests, contributor conventions.

Non-goals: speech recognition, translation, memory, learning.

Acceptance gate: reviewed foundation merged. Met by
[PR #1](https://github.com/maskentir/urbuddy/pull/1), squash-merged as
`cd4e350`.

## 2. Core Runtime — done

Product outcome: an executable offline session replay that proves the
runtime's streaming semantics before any live provider is involved,
followed by durable persistence for session evidence.

Dependencies: Application Foundation.

Scope: session lifecycle, streaming contracts, deterministic replay,
ordering, bounded processing, backpressure, cancellation.

Non-goals: live audio capture, provider integration, translation.

Acceptance gates, in order, each through a separate implementation
PR:

1. Executable offline session replay with recorded ordering, gap
   accounting, and cancellation behavior. This first replay PR is
   not expanded with persistence work. Met by
   [PR #6](https://github.com/maskentir/urbuddy/pull/6).
2. Durable persistence: SQLite evidence durability (per-database WAL
   and synchronous policy, commit acknowledgement, crash recovery)
   and transactional outbox semantics (enqueue, claim, retry without
   loss or duplication). Met by
   [PR #7](https://github.com/maskentir/urbuddy/pull/7).

## 3. Speech Perception — done

Product outcome: real-time English transcription of live meetings,
including accented and fast speech, with reconnect and gap accounting.

Dependencies: Core Runtime.

Scope: native macOS audio acquisition, streaming STT integration,
technical vocabulary handling, reconnect and gap accounting.

Non-goals: translation, meeting recording for its own sake.

Acceptance gates, in order, each through a separate implementation
PR:

1. Native macOS audio acquisition with explicit continuity and
   lifecycle semantics. Met by
   [PR #8](https://github.com/maskentir/urbuddy/pull/8).
2. Streaming speech recognition: real-time English transcription
   within the latency and loss budgets defined in
   [architecture](./architecture.md). Met by
   [PR #10](https://github.com/maskentir/urbuddy/pull/10), including
   owner-authorized live qualification (3/3 runs exit 0, zero reported
   discontinuities). Retained limitations: rotation, long-session
   endurance, production latency distribution, accuracy benchmarks.

## 4. Live Language Engine — next

Product outcome: contextual translation between configured languages that
stays readable while speech is still in flight. Automatic source interpretation
and Indonesian output are the initial personalized defaults. The owner
accepted the initial experimental implementation. Neither comparison
model met the frozen semantic gate.

Dependencies: Speech Perception, Core Runtime.

Scope: contextual translation, semantic units, provisional and
committed outputs, revision control, glossary handling.

**Approved experimental implementation scope.** Provide opt-in contextual
translation of finalized source utterances using the evaluated v3 prompt
and Terra as the configurable model default. Continue displaying
original partial transcripts. Provisional translation and snapshot
policies remain experimental.

The owner approved an exception to allow merging the experimental
implementation before qualification. PR #11 was merged as `ad7ca4a`; the
semantic acceptance gate and real-time product outcome still apply.
Human bilingual adjudication, sustained committed throughput, end-to-end
latency, and useful provisional translation remain outstanding release
requirements. [Model selection and evidence](../evaluation/language/model-selection.md)

Non-goals: general-purpose chat, summarization.

Acceptance gate: committed translations preserve negation, numbers,
commitments, and technical terms on the mandatory regression corpus
with zero critical semantic errors.

## 5. Terminal Experience — planned

Product outcome: a usable real-time meeting assistant in the
terminal: live captions, comprehension help, session controls, and
honest degradation indicators.

Dependencies: Live Language Engine.

The owner approved experimental implementation before Milestone 4
semantic qualification completes under `OWNER-M5-2026-11-28`. Both
milestones retain their acceptance gates. See the
[production convergence plan](./qualification/production-convergence-plan.md).

Scope: bilingual streaming panels, keyboard navigation, history,
session diagnostics.

Non-goals: a web dashboard, mobile clients.

Acceptance gate: a full meeting can be followed, reviewed, and
diagnosed from the terminal alone.

## 6. Communication Intelligence — planned

Product outcome: practical help responding in meetings: reply
assistance, technical explanations, missed-context recovery.

Dependencies: Terminal Experience, Live Language Engine.

The owner approved an implementation-order exception on 2026-11-30 for
experimental Catch Up with semantic context recovery. The exception is
limited to the existing production terminal and deterministic offline
verification. Milestones 4 and 5 retain their open acceptance gates.
See the [Catch Up owner decision](./qualification/production-convergence-plan.md#owner-implementation-order-exception).

The owner separately authorized experimental Understand before
Milestones 4 and 5 qualify, using the exact reviewed specification
`373213b91c3010eda85dbaf919c2de16b3bc4c71` and the existing production
terminal with deterministic offline verification. This exception changes
implementation order only. Respond, paid inference, private capture or
transmission, and production release remain outside scope. See the
[Understand owner decision](./specs/2026-11-30-understand.md#understand-implementation-order-exception).

On 2026-11-30 the owner separately authorized experimental Respond under
the [Respond implementation-order exception](./specs/2026-11-30-respond.md#respond-implementation-order-exception).
The approval covers deterministic offline implementation and draft review.
Milestone 4 and 5 acceptance criteria, model and human qualification, and
release gates remain in force.

**Experimental state (2026-12-01).** Experimental Catch Up
([PR #18](https://github.com/maskentir/urbuddy/pull/18), `53ea77e`),
Understand ([PR #19](https://github.com/maskentir/urbuddy/pull/19),
`4e18ce0`), and Respond ([PR #20](https://github.com/maskentir/urbuddy/pull/20),
`2f00104`) are merged. They are verified only offline and against authored
fixtures. The integrated meeting walkthrough
([PR #21](https://github.com/maskentir/urbuddy/pull/21), `a6ca1bd`) runs in
CI, and its evidence-signal and constrained-layout correction
([PR #23](https://github.com/maskentir/urbuddy/pull/23), `5f75510`) is
merged. The owner froze the experimental assistance surface on 2026-12-01:
no further speculative UX polishing or architecture change before model
and human qualification.

The surface has no model-backed operation in production; every result
comes from authored fixtures.

The single authorized
[assistance qualification](./qualification/assistance-qualification-2026-12-01.md)
attempt ran on 2026-12-01:

- **Product lifecycle failed.** At real latency all 18 assistance
  requests exceeded the 3 s deadline, so no answer was shown.
- **Semantic qualification is pending** bilingual human review.
- **Deadline counterfactual.** A longer deadline would turn Respond
  timeouts mostly into stale results. For Understand and Catch Up it would
  make answers available, but their usefulness is unestablished.

**Unresolved release concerns.** Both come from the
[experience review](./qualification/assistance-experience-review-2026-12-01.md).

1. **Reply availability.** A suggested reply is withdrawn at the next
   accepted final, including an unrelated one. At meeting pace it can be
   withdrawn before it can be read.
2. **Attention displacement.** Assistance views replace Live, so reading
   help costs new missed speech.

Neither is relaxed by the freeze. Each needs measured evidence and an owner
decision before release.

Scope: catch-up over session evidence, contextual explanations,
response drafting the user approves before sending.

Non-goals: autonomous participation, auto-sent messages.

Acceptance gate: assistance is always grounded in session evidence
and never acts without user approval.

## 7. Personal Memory — planned

Product outcome: context continuity across sessions from durable,
user-authorized evidence and personal vocabulary knowledge.

Dependencies: Core Runtime persistence, Speech Perception.

Scope: authorized durable evidence, contextual retrieval, personal
vocabulary tracking, deletion propagation.

Non-goals: cloud-synced knowledge, shared team memory.

Acceptance gate: deletion of a source removes or reconciles all
derived knowledge from it; indexes rebuild from authorized sources.

## 8. Adaptive Learning — planned

Product outcome: personalized learning generated from real
conversations, scheduled for retention.

Dependencies: Personal Memory, Live Language Engine.

Scope: difficulty modeling from observed (not inferred) performance,
contextual exercises, FSRS scheduling, measured progression.

Non-goals: generic courses, CEFR certification, passive-exposure
mastery claims.

Acceptance gate: reported progress reflects measured unaided
comprehension, not exposure time.

## 9. Production Qualification — planned

Product outcome: evidence-backed production readiness across the
integrated system.

Dependencies: all of the above.

Scope: reliability, privacy, latency, resource consumption, endurance,
and distribution evidence; reproducible packaging and upgrades.

Non-goals: SaaS operations, fleet management.

Acceptance gate: every mandatory release gate in
[architecture](./architecture.md) is measured green; aspirational
performance targets may remain open only with an owner and a plan.
