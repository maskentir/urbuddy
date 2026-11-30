# Milestone 6.2 Understand

**Status: experimental implementation authorized.** Baseline
`53ea77ec7bdc0ded23e61e2b55ffddd9e9993a51`. The owner approved the separate Understand implementation-order exception
below. All existing acceptance gates stay open.

## User experience

Understand explains one selected utterance in the context of the discussion.
It helps the reader interpret an unfamiliar expression, a technical term,
or what a speaker may be requesting. Catch Up still covers what
changed over a span. Translation still provides the caption track.

- Propose `U` when a finalized caption is selected in History or while
  inspecting a Catch Up citation. Open one focused view in the existing
  reading column. Keep the selected utterance and reading position stable
  as speech and translation arrive. Use the existing measured viewport
  for longer text. Enter opens the cited original in History. Esc returns
  to Live in one action.
- Show the exact expression or term and a short explanation in the
  effective configured translation target, using the existing canonical
  language tag. Use the explicit source language when translation is off
  and the source language is known. When no explanation language is
  available, show the original with an unavailable status.
- Distinguish **Stated**, **Inferred**, and **Unknown** in the view
  (Indonesian: **Dinyatakan**, **Inferensi**, **Belum diketahui**).
  Stated paraphrases what the speaker actually said. Inferred gives a
  plausible contextual or pragmatic reading and names its supporting
  cues. Unknown identifies unresolved details and competing readings.
  For example, “Could we hold off until staging passes?” may be a request
  to wait. It supplies neither a confirmed decision nor approval to
  proceed.
- Explain engineering terms in their local sense while retaining the
  original token, identifiers, units, negation, modalities, conditions,
  and deadline boundaries. The translation glossary supplies consistent
  wording. A technical definition needs support in the retained evidence
  or a separately reviewed definition established for that term. An
  unknown acronym stays unknown.

## Evidence and production path

1. **Select and bound the input.** Use the exact occurrence and revision
   of the accepted original final from `CaptionHistory`. Include at
   most five nearby accepted finals in canonical sequence. Take up to
   four preceding finals and the first following final if already
   retained, so an adjacent clarification can be considered. Freeze the
   cutoff at invocation. Start with an 8 KiB UTF-8 text budget and keep
   whole captions. Flag context as omitted only when evidence inside that
   window is missing: a whole caption dropped by the byte budget, or
   retained history evicted inside it. The window bound itself and a short
   session start are not omissions. Flag uncertainty. Where a gap cannot be
   localized, withhold any interpretation that depends on the missing
   context. Original text alone can still support a literal explanation.
2. **Run one explicit operation.** Use the existing transcribe-port test
   seam and session cancellation. Follow Catch Up's request generation,
   bounded deadline, and late-result rejection. Allow one active
   assistance request per session, with a proposed three-second deadline
   and zero retries. Cancel on leaving the view, supersession, or
   session stop. An unfinished operation occupies its slot until it
   settles. Ignore expired, cancelled, and superseded results even if
   the operation completes later. Keep work off the transcript and
   translation hot paths. Verify through deterministic local fixtures
   supplied only by the test entry.
3. **Publish scoped explanations.** A result binds the session,
   generation, selected occurrence and revision, cutoff, and explanation
   language. Each material explanation cites the selected original and
   any supporting originals by occurrence and revision. Validate the
   quoted expression against the selected original and reject a mismatched
   language tag. Revalidate both the selected utterance and every
   supporting citation on publication, when History changes, and before
   opening an original. Withhold a claim and mark its evidence unavailable
   if any required source changes revision, is evicted, or falls outside
   scope. If the selected utterance is invalidated, withdraw the entire
   explanation. Later uncited speech does not revise the old sources.
   Show the original cutoff and that newer speech exists, and require an
   explicit request to refresh.
4. **Reuse the surface.** Compose the existing Ink reading column,
   History source inspection, keyboard hints, and `ScrollViewport`.
   Apply the lab's utterance annotation and event-driven evidence
   patterns at the production boundary. Keep Catch Up and Understand
   request semantics distinct. Share the concrete evidence resolution
   and lifecycle checks where they fit. Keep production independent of
   lab code. This slice needs no generic intelligence framework.

Relevant contracts include [Catch Up evidence handling](../../src/modules/session/catch-up.ts),
[translation terminology and fidelity policy](../../src/modules/language/translation.ts),
and the [event-driven integration decision](../decisions/008-event-driven-runtime-integration.md).
The lab [utterance annotation](../../lab/audio-slice/projection.ts) is
an interaction reference. Its authored interpretations remain fixture evidence.

## Indonesian deterministic fixture cases

These are proposed synthetic engineering fixtures for the existing
offline test entry. Each case supplies accepted original events and
revision-valid citations. Drive the response from the exact supplied
evidence, including the configured target `id`. The examples below are
authored expectations. Preserve the frozen translation and comprehension
corpora and their scores.

| Case                   | Original and context                                                                                                                   | Expected Indonesian explanation and review check                                                                                                                                                                                                                        |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vet`                  | “Please vet the change before rollout.” Context says the review must check retry behavior.                                             | “Periksa kelayakan perubahan ini sebelum peluncuran, termasuk perilaku percobaan ulang.” Explain `vet` as review in this context. A counterfixture about a veterinarian must retain the noun reading.                                                                   |
| `sign off`             | “Mira must sign off on the rollout.” A preceding turn names Mira as the release approver.                                              | “Mira harus memberikan persetujuan untuk peluncuran.” Approval is required and remains unconfirmed. A variant such as “I’ll sign off now and leave the call” uses the departure sense.                                                                                  |
| Indirect request       | “Could we hold off until staging passes?” The preceding turn proposes a rollout today.                                                 | **Dinyatakan** “Pembicara bertanya apakah peluncuran bisa ditunda sampai uji staging lulus.” **Inferensi** “Ini mungkin permintaan untuk menunda.” **Belum diketahui** “Belum ada keputusan atau persetujuan yang dinyatakan.”                                          |
| Ambiguous reference    | “Roll it back after Mira approves.” Both a feature flag and a migration were just discussed. A variant adds “By ‘it’ I mean the flag.” | **Belum diketahui** “Belum jelas apakah yang harus di-rollback adalah feature flag atau migrasi. Persetujuan Mira tetap menjadi syarat.” In the clarified variant, cite the clarification before naming the flag. Remove or evict that citation to verify invalidation. |
| Negation               | “Do not restart unless the backup has finished.”                                                                                       | “Jangan mulai ulang sebelum pencadangan selesai.” Finishing the backup is a prerequisite. The speaker has given no instruction to restart once it finishes.                                                                                                             |
| Conditional commitment | “I’ll send the rollout plan by noon if the staging test passes.”                                                                       | “Saya akan mengirim rencana peluncuran paling lambat pukul 12.00 jika uji staging lulus.” Preserve the speaker’s commitment, the test condition, and the inclusive deadline.                                                                                            |

For each positive fixture, assert that the explanation and its claim-level
citations survive the production path. Also run missing, changed, or
evicted source cases and a wrong-language response. The fixture checks
routing, behavior, and the authored wording. Model accuracy and semantic
entailment on unseen output require separate evidence.

## Acceptance for review

- **Engineering.** Extend existing production tests and compiled PTY
  smoke. Exercise contextual referents, unfamiliar expressions, indirect
  requests, and engineering terms using synthetic examples. Use changed
  context with an identical source phrase, missing context, ambiguous
  intent, a corrected or evicted citation, wrong language tags, and a
  cancelled or late result as negative controls. Verify source inspection,
  selection during streaming, full conditional text at 48 × 8, one Esc
  to Live, and unchanged exit, translation, and Catch Up behavior.
- **Semantic review.** Predefine expected meanings and critical facts
  using the existing [comprehension criteria](../../evaluation/language/comprehension-v1/criteria.md).
  Keep held-out material and frozen scores unchanged. A bilingual
  reviewer must judge support, fluency, and appropriate uncertainty from
  the actual original context. Require zero critical errors among scored
  explanations, including invented intent, misread conditions, or changed
  entities. Report abstentions separately. Citation validity establishes
  which evidence can be inspected. It does not establish entailment.
- **Formative usability.** Compare Understand with History and the
  baseline caption track on matched tasks. As a proposed pilot target,
  at least three of four users correctly explain four of five cases
  without help, including one indirect request and one engineering term.
  Require no critical misunderstanding and a lower median time to a
  correct explanation. Record first answers, elapsed time, actions, and
  assistance. The pilot informs review and leaves formal human
  qualification open.

The proposed slice requires no framework, dependency, parallel prototype,
persistence, external inference, private capture, or paid request.
Respond, generated replies, automatic actions, and release require
separate decisions.

## Understand implementation-order exception

The owner approved experimental Understand under reviewed specification
`373213b91c3010eda85dbaf919c2de16b3bc4c71` from production baseline
`53ea77ec7bdc0ded23e61e2b55ffddd9e9993a51`. The approval changes
implementation order only. It covers one shared active assistance
invocation per session, the existing production terminal, deterministic
offline verification, and a draft PR. Preserve the open Milestone 4 and 5
gates. External or paid inference, private capture or transmission,
Respond, production release, and merge require separate decisions.

## Indonesian founder walkthrough

Build and run the existing walkthrough driver with the Understand fixture.
Paste its printed command into a second terminal. The fixture provides
authored Indonesian explanations and local loopback caption translations.
Start with a 100 × 24 viewport. After completed review, use H and Up to
select an utterance and U to explain it. Enter opens the exact original.
Use Up and Down to inspect cited originals, U to return to the
explanation, and one Esc to return to Live. Resize to 48 × 8: the header
keeps the cutoff, qualifiers, and quoted expression, and the first claim is
the first body line. Use Page Down to recover the full conditional clause.

```sh
pnpm build && node tooling/terminal-walkthrough.mjs --understand
```

Walkthrough and compiled PTY observations establish availability and
interaction. The authored wording does not establish model accuracy,
independent bilingual sign-off, or formal human qualification.
