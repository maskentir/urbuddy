# Integrated assistance experience review

Date: 2026-12-01. Baseline: master `5f755105e8681683f7115713db34555e2795918e`
(PR #23 merged; issue #22 closed).

**This is an agent-driven exploratory review.** An automated participant
drove the compiled terminal through the existing human-paced meeting
walkthrough (`pnpm terminal:walkthrough --meeting --human-pace`). It
establishes neither human usability nor model accuracy. Every recap,
explanation, and reply came from authored fixtures.

## Method

- **Meeting.** Built master in a separate worktree and ran
  `--meeting --human-pace` (one final every 5 s) in a 100 × 24 PTY.
- **Reading.** The participant stayed on each assistance view for an
  estimated reading time at 240 words per minute. That reading speed is
  an assumption, not a measurement.
- **Away period.** The participant set a mark, stepped away during the
  missed-context segment, then used Catch Up.
- **Lookups and replies.** It looked up expressions in Understand as they
  arrived, and requested Respond for each question as it arrived.
- **Records.** Every timestamp, keystroke, and frame was recorded over a
  118 s session.

## Observations

| Moment                                 | Observation                                                                                                                                                                                                                                                                                        |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Live opening                           | The first caption was translated on screen at 2.0 s.                                                                                                                                                                                                                                               |
| Catch Up without a mark                | Shows only `H history · M mark last understood`. The mark must be set before the user knows they will miss something (3 keys: H, M, Esc).                                                                                                                                                          |
| Away, then back                        | 17 s away, 4 finals missed. C returned the recap in 0.15 s: `covers +0:01–+0:16 since mark +0:00`, three claims.                                                                                                                                                                                   |
| Reading the recap and one cited source | 62 words, about 15.5 s, plus 7.8 s on the cited source. In total 24.1 s and 5 keys. During that time **5 new finals arrived unseen** (+0:18 to +0:38), so catching up created new missed context.                                                                                                  |
| Understand `vet`, `hold off`, `it`     | Each explanation was visible about 0.2 s after the request. Navigating to the phrase took 5–6 keys (H, Up × 2–3, U, Esc). The views stayed open 7.2, 11.7, and 9.2 s; explanations were 28–46 words. `newer` showed on every view: 1–3 finals arrived per view. `it` gave an honest Unknown claim. |
| Looking up an expression 4 finals back | 10 keys (H, Up repeatedly, U).                                                                                                                                                                                                                                                                     |
| Header `as of +0:38` on `vet`          | `vet` was spoken at +0:23. The header shows the explanation cutoff, not when the phrase was said.                                                                                                                                                                                                  |
| Respond, first question                | Grounded reply visible 0.20 s after the question, with 2 keys. **Withdrawn 4.8 s later** by the next final, a correction (`Konteks berubah · R untuk meminta ulang`).                                                                                                                              |
| Refresh after withdrawal               | `Bukti tidak cukup · H riwayat`. This is the fixture's authored refusal.                                                                                                                                                                                                                           |
| Revised question                       | Grounded reply after 0.18 s, then **withdrawn about 4.8 s later by an unrelated next question**. Reading the view needs about 14.5 s (58 words, including the repeated question).                                                                                                                  |
| Answering an earlier question          | By the time reading finished, two more questions had arrived and H selected the newest. The participant had to navigate back. The sequencing was the driver's, but it shows the pace.                                                                                                              |
| Needs user input                       | Clean and distinct: `Perlu masukan Anda / Konfirmasi dulu apakah Anda tersedia besok.`                                                                                                                                                                                                             |
| Time away from Live                    | About 87 of 118 s (≈ 74 %) were spent in an assistance view that replaces the Live column. The only signal of new speech in that time is `newer`.                                                                                                                                                  |
| Translation                            | About 0.6 s per final, with at most one caption waiting.                                                                                                                                                                                                                                           |

## Classification

**Product defects:** none. Freshness, qualifiers, the cutoff, the mark,
and the 48 × 8 layout behaved as specified.

**Usability hypotheses.** These are unresolved and need human evidence.

1. **Reply availability.** A reply lives only until the next accepted
   final. At a 5 s pace it was withdrawn before it could be read, both
   times, including by an unrelated question. This is the deliberate
   freshness rule, which never leaves an outdated reply on screen, so
   relaxing it is an owner decision, not a correction.
2. **Attention displacement.** Every assistance view replaces Live, so
   reading help costs new missed speech. Catch Up itself produced 5 new
   missed finals.
3. **Mark in advance.** Catch Up needs a mark that the user sets before
   they know they will drift.
4. **Linear look-back.** Each earlier caption costs one more key, under
   time pressure.
5. **Reading volume.** The Respond body repeats the question, and
   `as of` shows the cutoff rather than when the phrase was said.

**Fixture limitations.**

- Every assistance result arrives in about 0.15 s.
- Every recap, explanation, reply, and the refused refresh is authored.
- The meeting pacing is fixed at 5 s per final.

**Qualification gaps.**

- **Model latency.** At real latency, replies may go stale before they
  are even shown.
- **Accuracy.** Explanation, recap, and reply accuracy, and the
  Indonesian wording, are untested.
- **Speech and reading.** Real speech rhythm and real human reading speed
  are unmeasured.

## Decision

The owner froze the experimental assistance surface on 2026-12-01. There
is no further speculative UX polishing or architecture change. Reply
availability and attention displacement are recorded as unresolved
release concerns in the [roadmap](../roadmap.md#6-communication-intelligence--planned).
They are measured by the [assistance qualification](./assistance-qualification-2026-12-01.md)
and are carried into the human usability protocol.
