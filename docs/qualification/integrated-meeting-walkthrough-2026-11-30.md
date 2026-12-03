# Integrated meeting walkthrough — 2026-11-30

Status: deterministic offline evidence. No human usability session, model
qualification, paid inference, or private audio is part of this record.

## Scope

One terminal session runs the compiled production runtime with offline
Catch Up, Understand, and Respond operations enabled together, a local
speech loopback, and a local translation loopback. The meeting reuses the
existing Catch Up, Understand, and Respond fixtures in five segments:

| Segment | Content                                                    | Exercises                                        |
| ------- | ---------------------------------------------------------- | ------------------------------------------------ |
| 1       | Opening caption                                            | Live bilingual captions, History mark            |
| 2       | Four finals spoken while the user was away                 | Catch Up after missed context                    |
| 3       | Thirteen finals with `vet`, `sign off`, `hold off`, `it` … | Understand expressions and pragmatic intent      |
| 4       | A condition and a question about Monday                    | Respond, grounded reply                          |
| 5       | A correction and three later questions                     | Reply invalidation, recovery, ambiguity, consent |

Each segment is released from the walkthrough terminal, so speech arrives
while an assistance view is open.

| Command                                            | Source                                                               | Pacing                                            |
| -------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------- |
| `pnpm terminal:walkthrough --meeting`              | the existing hash-pinned 2 s synthetic WAV                           | each segment arrives at once                      |
| `pnpm terminal:walkthrough --meeting --human-pace` | a separately hash-pinned 12-minute synthetic WAV (440 Hz sine, mono) | one final every 5 s; segments wait for the user   |
| `pnpm terminal:meeting-check [--human-pace]`       | drives the same walkthrough through a PTY and asserts every step     | as above; evidence in `URBUDDY_TERMINAL_EVIDENCE` |

The production fixture policy is unchanged: the bilingual loopback
composition still requires the 2-second smoke WAV. The 12-minute fixture is
accepted only by the tooling entry, after its whole-file SHA-256 matches
`tooling/meeting-fixtures.mjs`. The 15-second speech drain bound is
unchanged. With the 2-second source, the walkthrough releases any segments
still pending 12 s after the source ends, so it cannot reach that bound.

## Bilingual baseline rehearsal

Build with `pnpm build`, then start the facilitator terminal with
`pnpm terminal:walkthrough --meeting --human-pace --baseline`. Run its
printed command in the participant terminal. Use the same fixture,
segment order, and pacing as the assistance walkthrough. The baseline
provides Live, History, source and translation inspection, and
Diagnostics. Catch Up, Understand, and Respond are disabled.

1. Start at 100 × 24. After the opening caption, release each segment
   with Enter in the facilitator terminal. Wait for the current segment
   to finish before releasing the next. Let the participant follow in
   Live and recover missed details independently.
2. After the correction segment, ask what changed in the rollout plan
   and which conditions still apply. Record the first answer before any
   feedback. Ask the participant to locate the supporting English
   caption from History and return to Live. Record time, commands, and
   any facilitator prompts.
3. Ask the participant to open Diagnostics and report the source gap
   count and the translation status. Record the displayed values
   alongside the answer. At the end of the source, check completed
   review, then have the participant exit with Q. Stop the loopback with
   Ctrl-C in the facilitator terminal.

Use `pnpm terminal:meeting-check --baseline` for the compiled
machine-paced rehearsal check. Add `--human-pace` to exercise completion
with the 12-minute synthetic fixture. Keep participant observations
local and record prior exposure to the fixture. This rehearsal is one
input to the Milestone 5 follow, review, and diagnosis gate. It uses
authored speech and translations and does not provide a counterbalanced
comparison or full-meeting evidence from real conversation.

## Fixture behavior and product behavior

Fixture behavior is what the offline operations return. Product behavior is
what the production runtime and terminal do with any operation result.

| Observation                                                                              | Kind    |
| ---------------------------------------------------------------------------------------- | ------- |
| Recap claims, explanations, and replies (their wording and correctness)                  | fixture |
| A second Catch Up after newer speech returns `Insufficient verified evidence`            | fixture |
| Refreshing the corrected Monday question returns `Bukti tidak cukup`                     | fixture |
| Recovery after invalidation can only be shown with a later question                      | fixture |
| Withdrawal of a published reply when a new final arrives (`Konteks berubah`)             | product |
| `newer` disclosure on an open recap or explanation while speech continues                | product |
| Frozen `as of` cutoff on Understand                                                      | product |
| The last-understood mark does not move while a citation is inspected                     | product |
| Availability question: `Perlu masukan Anda` with no suggested reply                      | product |
| Citation navigation to the exact English source and the supporting correction            | product |
| Translation runs one request at a time with at most 16 pending before `backlog-overflow` | product |
| The loopback translation latency (600 ms) and instant segment delivery                   | fixture |

## Machine-paced runs

`pnpm terminal:meeting-check` at `1ee0a4d`, four consecutive runs: 124 of
124 checks passed in each, exit 0, about 17 s each.

The exploratory driver that preceded the committed check passed 118 of 118
checks in four consecutive runs. The 48 × 8 assertions were tightened
before the fourth run, which waits for a re-rendered narrow frame instead
of any frame containing the label. The committed check adds assertions for
the fixture refusals, the availability outcome, and the grounded reply's
supporting correction.

## Routine CI

The machine-paced check runs in the macOS `native-verify` job after the
compiled PTY smoke, under the `.nvmrc` Node 24 runtime. The step has a
3-minute timeout, and its evidence uploads as `meeting-walkthrough-evidence`.
The driver bounds walkthrough startup (15 s) and each check (5 s). It fails
at once when the walkthrough or the PTY exits early, including when
`python3` cannot be spawned. It stops both processes with a 5-second grace
before SIGKILL, and writes `manifest.json`, `walkthrough.log`, `pty.ansi`,
and `pty.stderr.txt` whether the check passes or fails. The human-paced
check stays outside routine CI.

## Human-paced run

`pnpm terminal:meeting-check --human-pace` at `1ee0a4d`: 126 of 126 checks
passed, exit 0, 720.5 s. The driver finished every interaction in the first
102 s while the session stayed live, well past the 15-second drain bound.
The session then kept listening until the 12-minute source ended and
settled into completed review with all 24 finals in History. The driver
presses keys immediately, so this shows the session sustains human pacing;
it is not a human usability result.

## Translation backlog

Samples come from complete terminal frames (the `N untranslated` counter).

| Run          | Delivery                         | Peak | Drain                                                                                                                                    |
| ------------ | -------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| machine pace | 13 finals delivered in one burst | 13   | drains serially at about one caption per 600 ms; later segments refill it; empty at 15.9 s                                               |
| human pace   | one final every 5 s              | 2    | each final translated about 620 ms after arrival; 2 only once, when a released segment's first final followed the previous one by 0.24 s |

The machine-paced burst is not representative of meeting speech. It
shows the queue draining serially; it does not show a backlog a real meeting
would produce. The translation latency is the loopback's fixed 600 ms, not
a provider measurement. Provider latency under real pacing remains
unqualified.

## Resolved anomaly: final delivery in the meeting fixture

**Symptom.** The first exploratory runs recorded 21 of 24 finals. The last
three Respond questions never reached History.

**Mechanism.** `muse.turn()` in `tooling/terminal-loopback.mjs` emits a
`change` event synchronously. The walkthrough's change handler closed the
speech stream as soon as it saw every segment released, and the release
counter was incremented before the last segment's turns were sent. The
stream therefore closed after the first turn of the last segment, and the
remaining sends went to a closing socket.

**Ruled out.** Isolated reproductions delivered every final in the compiled
Muse adapter, the non-interactive transcription port with and without a
translation backlog, and the interactive terminal in a PTY with immediate
and delayed close.

**Correction.** Turns now leave one queue, and the stream closes only when
every segment has been queued and the queue is empty.

**Verification.** The release timing that reproduced the loss (2.5 s,
0.4 s, 3 s, 0.2 s) keeps 24 of 24 finals after the fix. At `1ee0a4d`,
reintroducing the early close makes `pnpm terminal:meeting-check` fail at
`5 correction segment delivered`.

## Resolved anomaly: a stale-frame race in the driver

**Symptom.** One human-paced run of an earlier driver revision failed at
`2 back to recap`: `C` produced no change for 90 s.

**Mechanism.** The preceding check pressed `M`, which renders nothing
while a citation is open, and accepted the frame already on screen. The
driver then wrote `c` at once, Ink read both bytes as the single input
`mc`, and ignored it. The machine-paced runs had passed only because the two
writes happened to arrive in separate reads.

**Correction.** Every key press now waits for a frame rendered after that
key. The inert `M` is followed by Down, which renders `Citation 2/3`. That
shows `M` was consumed and left citation inspection open. The unchanged mark
itself is covered by the existing interaction tests in
`tests/terminal-surface.test.tsx`.

## Product limitations

Tracked in one consolidated issue (see the pull request):

1. Every Understand view shows `context omitted` and every Respond view
   `terbatas` once the session has more finals than the bounded evidence
   window, so the flag no longer distinguishes missing relevant evidence.
2. At 48 × 8, Understand shows only the quoted phrase and Respond only the
   question; the claim and the suggested reply need Page Down.
3. The Catch Up range line `range · newer · +0:00 / +0:01–+0:01` is not
   understandable without knowing the implementation.

Status: issue #22 corrects all three. The machine-paced check now asserts
the coverage line, the first explanation claim, and the suggested reply on
the first 48 × 8 frame.

## Not verified

- Human usability of the walkthrough.
- Model behavior: recaps, explanations, and replies come from fixtures.
- Real speech, real provider latency, and translation backlog under them.
