# urbuddy

<p align="center"><img src="assets/brand/hero.svg" width="100%" alt="Urbuddy hero. Break the language barrier. Hear, understand, respond, evolve." /></p>

Personal language intelligence for non-native English-speaking
professionals: follow live meetings in real time, get contextual
English–Indonesian comprehension help, and turn daily conversations
into lasting language progress — with data under the user's control.
See [docs/product.md](./docs/product.md) for the vision,
[docs/roadmap.md](./docs/roadmap.md) for the delivery sequence, and
[docs/architecture.md](./docs/architecture.md) for the system design.
Working conventions live in [AGENTS.md](./AGENTS.md).

## Status

Application Foundation and Core Runtime are merged. Speech Perception
completed its initial implementation gate, including an owner-authorized
Muse run series. Production latency, rotation, endurance, and recognition
accuracy remain open. The Live Language Engine includes opt-in experimental
translation of finalized utterances. Neither Luna nor Terra met the frozen
semantic criteria. Human bilingual review, sustained committed throughput,
end-to-end latency, and useful provisional translation remain open.
See the [roadmap](./docs/roadmap.md) and [translation evaluation guide](./evaluation/language/README.md).

## The problem

Fast, accented, overlapping English in a live meeting leaves no time
to translate, look up a term, or ask for repetition. Subtitles built
for recorded video arrive too late and rewrite themselves while you
read. What a non-native listener needs is not a transcript — it is
understanding, at the speed of the conversation.

## The transformation

<p align="center"><img src="assets/brand/transformation.svg" width="100%" alt="Transformation. Noisy English speech becomes understandable Indonesian context. Illustrative mock, not captured output." /></p>

Urbuddy turns hard-to-follow spoken English into stable, contextual
understanding: provisional captions while speech is in flight,
committed translations that preserve negation, numbers, commitments,
and technical terms. The example above is an illustrative mock, not
captured output.

## Capabilities

<p align="center"><img src="assets/brand/capabilities.svg" width="100%" alt="Capabilities. Initial speech transcription implemented, contextual translation in progress, catch-up and vocabulary planned." /></p>

Four planned capabilities, one per product workflow
([docs/product.md](./docs/product.md)): live bilingual captions,
contextual translation, missed-context catch-up, and a personal
vocabulary that grows from real meetings. What ships today is the
foundation — typed errors, validated configuration, resource
lifecycle, CLI, and smoke paths — plus the first Core Runtime slice:
deterministic offline session replay through the `replay` command.
Core Runtime stays in progress until durable persistence lands.

## Under the hood

<p align="center"><img src="assets/brand/architecture.svg" width="100%" alt="Architecture. Capture to perception to language to terminal and evidence; intelligence, memory, and learning stay off the hot path." /></p>

A real-time data plane (capture → perception → language → terminal,
evidence) that keeps running when intelligence, memory, or learning
fail. Supervisory workflows stay off the hot path; graph memory is
derived and rebuildable. Full design in
[docs/architecture.md](./docs/architecture.md).

## Roadmap

<p align="center"><img src="assets/brand/roadmap.svg" width="100%" alt="Roadmap. Foundation and Core Runtime done, Speech Perception next, six milestones planned." /></p>

Foundation and Core Runtime (offline session replay, durable
persistence) are done; Speech Perception native audio acquisition is
merged and streaming speech recognition is in review. Tracked in
[docs/roadmap.md](./docs/roadmap.md) with acceptance gates per
milestone.

## Getting started

### Requirements

Node >= 24 (repo targets the Node 24 line; `.nvmrc` pins 24).
Audio capture additionally needs macOS with Xcode command line tools
(`swiftc`) and `pnpm native:build`.

### Quickstart

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm smoke
pnpm doctor
pnpm ink-smoke
pnpm exec tsx src/bootstrap/main.ts replay fixtures/replay/basic.ndjson
pnpm native:build # macOS only; builds the audio capture helper
pnpm exec tsx src/bootstrap/main.ts capture --synthetic-frames 200 --duration 10 --allow-child
# Streaming transcription needs a credential and explicit egress. WAV
# input is paced as a live stream; live capture also needs --allow-child.
pnpm exec tsx src/bootstrap/main.ts --env-file .env transcribe --file sample.wav --allow-egress
```

### Scripts

| script                    | purpose                                                     |
| ------------------------- | ----------------------------------------------------------- |
| `check`                   | aggregate gate: typecheck, lint, test, cruise, knip, format |
| `typecheck`               | `tsc --noEmit` under the strict baseline                    |
| `build`                   | emit to `dist/` + `tsc-alias` rewrite + dist verify         |
| `test`                    | vitest, deterministic (seeded properties)                   |
| `test:coverage`           | v8 coverage over `src/`                                     |
| `lint`                    | eslint flat config                                          |
| `format` / `format:write` | prettier check / write                                      |
| `cruise`                  | dependency-cruiser layer rules                              |
| `knip`                    | unused export / file detection                              |
| `smoke` / `doctor`        | run `doctor` via tsx (text / `--json`)                      |
| `ink-smoke`               | run the Ink startup/shutdown path via tsx                   |
| `brand`                   | regenerate the `assets/brand` artwork                       |

### System Anatomy

| Directory                    | Responsibility                                           | Source                                        |
| ---------------------------- | -------------------------------------------------------- | --------------------------------------------- |
| `src/bootstrap`              | Composition root and application entry                   | [bootstrap](./src/bootstrap)                  |
| `src/kernel`                 | Errors, identity, lifecycle, and shared primitives       | [kernel](./src/kernel)                        |
| `src/modules/config`         | Validated session configuration                          | [config](./src/modules/config)                |
| `src/modules/security`       | Default-deny security policy                             | [security](./src/modules/security)            |
| `src/modules/session`        | Session runtime: ordering, revisions, gaps               | [session](./src/modules/session)              |
| `src/modules/perception`     | Audio contracts and capture orchestration                | [perception](./src/modules/perception)        |
| `src/modules/language`       | Translation units, scheduling, glossary                  | —                                             |
| `src/adapters/audio`         | Native helper supervision and frame decoding             | [audio](./src/adapters/audio)                 |
| `src/adapters/speech`        | Muse streaming speech provider (WebSocket)               | [speech](./src/adapters/speech)               |
| `src/adapters/translation`   | OpenAI translation provider (LangChain)                  | —                                             |
| `native/audio-capture-macos` | Swift Core Audio Tap helper (macOS, `pnpm native:build`) | [audio-capture](./native/audio-capture-macos) |
| `src/platform`               | Infrastructure, logging, paths, and output               | [platform](./src/platform)                    |
| `src/presentation`           | Commander CLI and Ink terminal                           | [presentation](./src/presentation)            |
| `tests/`                     | Behavioral verification                                  | [tests](./tests)                              |
| `docs/`                      | Canonical project knowledge and decisions                | [docs](./docs)                                |
| `assets/brand/`              | Generated visual identity                                | [brand](./assets/brand)                       |
| `tooling/`                   | Developer tooling and artwork generation                 | [tooling](./tooling)                          |

Only implemented directories are listed. Planned modules stay out of
this table until they exist. Implemented catalogs live in
[docs/catalogs.md](./docs/catalogs.md); every dependency with rationale
and ownership in [docs/dependencies.md](./docs/dependencies.md).
`tooling/generate-brand.mjs` (Node standard library only,
deterministic) regenerates the artwork via `pnpm brand`.

### Control Panel

Configuration precedence, highest priority last:

built-in defaults → explicitly selected environment file → process environment →
explicit CLI flags. Effective permissions remain subject to the profile ceiling.

A profile can only restrict: no flag, variable, or profile grants a
permission the ceiling denies. Forbidden grants fail fast.

| Environment variable                  | CLI override                                                                                             |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `URBUDDY_PROFILE`                     | `--profile`                                                                                              |
| `URBUDDY_LOG_LEVEL`                   | `--log-level`                                                                                            |
| `URBUDDY_DATA_ROOT`                   | `--data-root`                                                                                            |
| `URBUDDY_ALLOW_EGRESS`                | `--allow-egress`                                                                                         |
| `URBUDDY_ALLOW_CHILD`                 | `--allow-child`                                                                                          |
| `URBUDDY_AUDIO_HELPER`                | (no flag; absolute path override for the native helper binary)                                           |
| `URBUDDY_TRANSCRIBE_ENDPOINT`         | (no flag; loopback-only WebSocket URL for local smoke/test servers; production uses `wss://api.meta.ai`) |
| `URBUDDY_STT_PROVIDER`                | `--provider` (Muse)                                                                                      |
| `URBUDDY_STT_MODEL`                   | `--stt-model` (`muse-voice-transcribe-1.0`)                                                              |
| `URBUDDY_TRANSLATION_PROVIDER`        | `--translation-provider`                                                                                 |
| `URBUDDY_TRANSLATION_MODEL`           | `--translation-model`                                                                                    |
| `URBUDDY_TRANSLATION_SOURCE_LANGUAGE` | `--source-language`                                                                                      |
| `URBUDDY_TRANSLATION_TARGET_LANGUAGE` | `--target-language`                                                                                      |
| `URBUDDY_META_API_KEY`                | Provider credential with no CLI argument                                                                 |
| `URBUDDY_OPENAI_API_KEY`              | Provider credential with no CLI argument                                                                 |
| `URBUDDY_TRANSLATE_ENDPOINT`          | (no flag; loopback-only HTTP URL for local smoke/test servers; production uses `https://api.openai.com`) |

Create the local file only if `.env` is absent.

```sh
cp .env.example .env
chmod 600 .env
```

Supply the provider keys locally. Migrate `MODEL_API_KEY` to
`URBUDDY_META_API_KEY` and `OPENAI_API_KEY` to `URBUDDY_OPENAI_API_KEY`.
Remove the legacy names after migration. An explicitly empty process value
overrides the file value. The local file is plaintext and ignored by Git.
Keep it private. Urbuddy reads it only when named with `--env-file`. The
file accepts the eight variables in [the example](.env.example). Authorization,
endpoint overrides, Node options, and tracing cannot be configured through it.

Translation requires `--translate` and effective egress. The provider and
language values alone leave it off. It sends finalized utterances for
experimental translation with the evaluated v3 prompt and defaults to
`gpt-6.1-terra`. Existing configured model overrides still take
precedence. Original partial transcripts remain visible. Muse
recognition settings are independent of translation source interpretation.

```sh
pnpm build
node dist/bootstrap/main.js --env-file .env transcribe --translate --allow-egress --allow-child
```

Use `--allow-child` for native capture. See [translation contracts](docs/decisions/007-live-language-engine.md)
and the [authored evaluation corpus](evaluation/language/README.md) for model and test scope.

### Experimental terminal captions

On macOS, build the audio helper and the CLI before opening bilingual
captions for a live meeting:

```sh
pnpm native:build
pnpm build
node dist/bootstrap/main.js --env-file .env transcribe --duration 1800 --allow-egress --allow-child --translate --interactive
```

`--duration 1800` requests 30 minutes. Run
`node dist/bootstrap/main.js transcribe --help` for the supported range.
When omitted, the live duration defaults to 30 seconds. Press S to finish
capture early and open review after the pending captions settle. Live mode
sends system audio to Muse and finalized text
with recent context to the configured translation provider.

To use a WAV instead of live capture:

```sh
node dist/bootstrap/main.js --env-file .env --allow-egress transcribe --file sample.wav --translate --interactive
```

This example sends WAV audio to Muse and finalized text with recent context
to the configured translation provider. Use provider-backed runs only with
separate authorization. For synthetic local verification, run
`node tooling/smoke-terminal.mjs` against the compiled app. The smoke runner
starts local speech and translation stubs.

### Interactive layout contract

The terminal uses Ink's alternate screen for the active session. The
centred reading column is at most 96 columns, including timestamps. It
starts at the top of the viewport. The header, notices and degradation
status, content, contextual navigation, and global controls share that
column. Unused space follows the controls. Live view shows retained
captions in chronological order and keeps the newest readable window when
space runs out. A long caption or current speech can show a preview.
Committed translation is the primary track. The source stays visible when
translation is pending, unavailable, or failed.

Press H for History. It opens the latest retained caption at line 1 or
shows an empty state. History labels unfinished captions as partial, even
after capture ends. Up and Down select captions within the retained history.
Page Up and Page Down move through the selected text. The line range
follows the text directly. O switches language tracks and
resets the page. New speech and translation updates preserve selection.
Expired selections are marked, and the arrow keys select available
history. Esc returns to Live in one action. History is bounded and kept in
session memory. Live capture retains up to 600 captions. Home and End jump
to the first or last retained caption in live-session History, including
after capture ends. WAV sessions retain up to 120 captions.

D toggles diagnostics without changing selection or language. The display
identifies clipped diagnostic detail. A session started without `--translate`
shows `source only` and reports source issues such as audio gaps. When a live
session has no captions, the terminal shows whether the speech provider has
reported processing any audio. The report confirms processing progress only.
In a live capture session, S stops audio and lets pending transcription and
translation finish before opening review. Q stops an active session or exits
completed review. Ctrl-C cancels.
History and diagnostics stay available in completed review. After a live
session, D opens a scrollable diagnostics view. Page Up and Page Down move
through the details. D or Esc returns to the previous view and caption.
In live-session History after capture ends, press /, type a phrase, and
press Enter. Search opens the latest match in a final source caption or
committed translation.
The Match heading shows your position in the results, newest first.
Press N for older matches or P for newer matches. Both directions wrap at
the ends of the results. Press / again to start a fresh phrase. Esc cancels
the draft and restores navigation through the last successful search. While
editing, Q enters text and Ctrl-C exits the session. Search runs locally
over retained captions. Plain-text and JSON modes exit when work finishes.

The supported minimum is 48 × 8. Smaller terminals show a resize prompt
and keep Q and Ctrl-C active. On resize the app retains the selected
caption and language, rewraps the text, and clamps the reading position.
The app owns the visible screen, including after launch from a populated
shell. Active navigation stays inside Urbuddy.

The full egress disclosure prints before source admission. Diagnostics
show details when space permits, and the complete preflight notice
remains in the shell after the alternate screen closes. Routine
operational logs go to stderr after Ink teardown. Milestone 4 semantic
qualification and Milestone 5 human validation remain open.

### Ink engineering conventions

Use the Ink release pinned in `package.json`. Compose `TerminalApp` from
the session header, notices, keyboard hints, and Live or History.
Completed Review reuses both views. Presentation receives session
snapshots and emits semantic actions. Providers, translation scheduling,
and authorization stay with the application.
[Ink API](https://github.com/vadimdemedes/ink/blob/v8.0.0/readme.md) ·
[Examples](https://github.com/vadimdemedes/ink/tree/v8.0.0/examples) ·
[Public exports](https://github.com/vadimdemedes/ink/blob/v8.0.0/src/index.ts)

- **Layout and first paint.** Let `Box` handle flex sizing, alignment, and
  clipping. Let `Text` wrap and truncate. Before committing the live
  tree, `renderToString` measures the rows that Ink wraps at the target
  width. Ink exports no pre-layout text counter, and `useBoxMetrics`
  reports zero before layout. This keeps first-frame selection and page
  ranges accurate. Cover joined emoji, wide text, and immediate History
  in component and compiled PTY tests.
- **Viewport priorities.** Urbuddy chooses the newest readable caption
  window and reserves space for essential controls, state, and a preview.
  Yoga provides geometric constraints. The application chooses which
  content remains visible. Assert oversized partials, selected-item
  degradation, and the combined 48 × 8 viewport.
- **Scrolling.** `ScrollViewport` measures the unpadded clipping box and
  separate natural-height content with `useBoxMetrics`. Keep the content
  at `flexShrink={0}` and apply `contentOffsetY` to the box with
  `overflow="hidden"`. Clamp to `max(0, content.height - viewport.clientHeight)`.
  Use the preflight measurement until `hasMeasured` is true.
  Urbuddy owns page keys, ranges, and selection and language resets.
  Test short content, final lines, repeated resize, and stable selection.
  `measureElement` is available for one-time post-layout measurement.
  [Ink scroll example](https://github.com/vadimdemedes/ink/blob/v8.0.0/examples/scroll/scroll.tsx)
- **Input and focus.** Use `useInput` with `isActive`. Use `useStdin` to
  detect raw-input support. Dispatch semantic session actions separately
  from page movement. Tab leaves the current History selection intact
  because the surface has one active interaction. If future controls
  need separate focus, use `useFocus` with stable IDs and
  `useFocusManager`, and test keyboard ownership with
  [ink-testing-library](https://github.com/vadimdemedes/ink-testing-library).
- **Resize and screen ownership.** Ink's `render` owns the alternate
  screen and restores it through `unmount` and `waitUntilExit`. Retain the
  TTY stdout adapter and single resize listener. Ink's TTY resize
  listener can paint the old tree before `useWindowSize` updates the row
  budget. Retain cursor-home and erase within the alternate screen.
  In tmux the native switch alone could inherit the shell cursor, and
  `useCursor` is relative to the Ink output region. A replacement must
  reproduce the compiled PTY containment and no-scroll checks on
  repeated resize plus tmux launch over shell output and restoration.
- **Output and teardown.** Route quit and cancellation through the
  existing session lifecycle, then let Ink tear down. `useApp().exit()`
  exits the renderer without settling the application's session.
  `useStdout` and `useStderr` can write around Ink's frame. Keep the
  disclosure on preflight output and operational logs after teardown.
  Verify that provider settlement, exit codes, and shell output are
  preserved in the compiled smoke.

| Surface                                 | Composition                                                                                                                                  |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Live and Completed Review               | Urbuddy caption views, status, and controls over native `Box` and `Text`.                                                                    |
| History and Diagnostics                 | Reuse Urbuddy selection, the measured viewport, and the session notice and diagnostics area.                                                 |
| Future Catch Up and Understand          | Reuse the reading column and measured viewport for application-supplied content.                                                             |
| Future Respond                          | Reuse the reading column and action hints. Evaluate optional `TextInput` for editing.                                                        |
| Future preferences and authorization    | Native layout and focus, with Urbuddy-owned policy and disclosures. Evaluate `Select`, `MultiSelect`, or `ConfirmInput` for a concrete form. |
| Future vocabulary and adaptive learning | Native layout with Urbuddy-owned content and progress. Evaluate widgets when an actual interaction requires them.                            |

`@inkjs/ui` 2.0.0 declares Ink `>=5`, which admits the pinned Ink 8.
Its development setup uses Ink 5 and React 18, and it declares no React
peer range. Compatibility with React 19.3.1 needs runtime verification.
It adds Chalk, Figures, Deepmerge, and cli-spinners. Its theme provider
allows overrides, and interactive widgets offer disabled input. Verify
keyboard routing, focus, resize, and teardown for any widget on the
pinned pair before seeking adoption approval. Keep current status labels
in native `Text`. Consider `Badge`, `StatusMessage`, or `Alert` when a
specific flow benefits. Use `Spinner` and `ProgressBar` only with actual
pending work or measurable progress.
[Ink UI components](https://github.com/vadimdemedes/ink-ui) ·
[Published manifest](https://registry.npmjs.org/@inkjs%2fui/2.0.0)

### Founder walkthrough

`pnpm terminal:walkthrough` starts a local speech loopback and a local
translation loopback, generates a synthetic WAV under
`evaluation/terminal/walkthrough/`, and prints the command that runs the
compiled terminal against them. Run that command in a second terminal and
drive the surface yourself. No provider request is made and no audio leaves
the machine. The session streams two utterances, then holds a completed
review until you press Q.

In completed review, press H once to inspect the latest caption and its
line range. Press Up to select the first caption and narrow the terminal
to about 60 columns. Use Page Up and Page Down to inspect it end to end.
Press O to start the other language track at its first line. Resize back
to a wide terminal and check that History retains the selected caption.
Press D for diagnostics, Esc for Live, and Q to restore the shell.

`pnpm terminal:walkthrough --meeting` runs one integrated meeting with
Catch Up, Understand, and Respond enabled together. Enter in the
walkthrough terminal releases the next segment, so speech can arrive while
an assistance view is open. The 2-second synthetic source keeps the live
phase within the 15-second speech drain bound. Add `--human-pace` for a
separately hash-pinned 12-minute synthetic source with one final every
5 seconds. `pnpm terminal:meeting-check` drives the same walkthrough
through a PTY and asserts each step (`--human-pace` takes about 13 minutes).
Explanations, recaps, and replies come from offline fixtures, not a model.
Use `pnpm terminal:walkthrough --meeting --human-pace --baseline` to
rehearse the same meeting with bilingual captions, History, and Diagnostics.
See
[the integrated meeting record](docs/qualification/integrated-meeting-walkthrough-2026-11-30.md).

Available profiles: `development`, `simulation`, `evaluation`,
`personal`, `offline`. Forbidden grants return `CONFIG_INVALID` (exit
code 3). Validation rejects bad configuration; runtime enforcement
happens at the operation boundary, not in the parser.

Persistent replay is opt-in per run: `replay <fixture> --persist`
additionally requires the native-module grant (`--allow-native`,
development/personal profiles only) and writes `evidence.sqlite`
(WAL, synchronous FULL) under the data root. Add
`--operation-id <id>` to make a persistent replay an idempotent retry
of the same logical operation.

Audio capture is opt-in per run: `capture --duration 30 --allow-child`
runs the native helper (`native/audio-capture-macos`, macOS only)
through the perception runtime with bounded buffering and explicit
gap accounting. The helper captures system-wide mixdown audio;
without audible content the run reports no signal instead of
pretending silence. `--synthetic-frames N`
exercises the same transport deterministically for tests and is
always labeled as a transport test.

<p align="center"><img src="assets/brand/footer.svg" width="100%" alt="Closing. Hear, understand, respond, evolve." /></p>
