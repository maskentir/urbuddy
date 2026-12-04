import { appError, type AppError } from "@kernel/errors";
import type { TranslationProvider } from "@modules/language/translation";
import type { CaptureSource, SourceItem } from "@modules/perception/audio";
import type {
  SpeechProvider,
  SpeechProviderEvent,
  SpeechSession,
} from "@modules/perception/speech";
import type { CaptionSnapshot } from "@modules/session/captions";
import type { TerminalState } from "@presentation/terminal";
import { createTranscribePort } from "@presentation/transcribe";
import { err, ok, type Result } from "neverthrow";
import { describe, expect, it } from "vitest";

function wavSource(): CaptureSource {
  return {
    async *items(): AsyncIterable<SourceItem> {
      yield { type: "format", seq: 0, format: { sampleRate: 24_000, channels: 1 } };
      yield {
        type: "audio",
        chunk: { seq: 1, startSample: 0, samples: new Float32Array(480).fill(0.1) },
      };
      yield {
        type: "end",
        seq: 2,
        end: {
          captured: 1,
          delivered: 1,
          dropped: 0,
          reason: "completed",
          sourceFrames: 480,
        },
      };
    },
    async stop(): Promise<void> {},
    async dispose(): Promise<Result<void, AppError>> {
      return ok(undefined);
    },
  };
}

function scriptedSession(events: SpeechProviderEvent[]): SpeechSession {
  return {
    encoding: "PCM_24KHZ",
    providerSessionId: "fake-session",
    async *events(): AsyncIterable<SpeechProviderEvent> {
      for (const event of events) {
        yield event;
      }
    },
    async sendAudio(): Promise<Result<void, AppError>> {
      return ok(undefined);
    },
    async endInput(): Promise<Result<void, AppError>> {
      return ok(undefined);
    },
    async terminate(): Promise<Result<void, AppError>> {
      return ok(undefined);
    },
  };
}

function fakeSpeech(events: SpeechProviderEvent[]): SpeechProvider {
  return {
    providerId: "fake-stt",
    modelId: "fake-stt-1",
    openSession: async () => ok(scriptedSession(events)),
  };
}

function lastSourceBlock(userText: string): string {
  const data = JSON.parse(userText) as { readonly source: string };
  return data.source;
}

function echoTranslator(): TranslationProvider {
  return {
    providerId: "fake",
    modelId: "fake-1",
    translate: async (request) => {
      const userText = request.messages.find((message) => message.role === "user")?.content ?? "";
      const source = lastSourceBlock(userText);
      return ok({ text: `ID: ${source}` });
    },
  };
}

function failingTranslator(): TranslationProvider {
  return {
    providerId: "fake",
    modelId: "fake-1",
    translate: async () =>
      err(
        appError("INTERNAL", "translation request failed", {
          details: { provider: "fixture", category: "transport" },
        }),
      ),
  };
}

describe("transcribe port with translation", () => {
  it("emits bilingual output while keeping English evidence intact", async () => {
    const lines: string[] = [];
    const errLines: string[] = [];
    const port = createTranscribePort({
      clock: { now: () => 0, isoNow: () => "" },
      loopbackEndpoint: false,
      translationLoopbackEndpoint: false,
      createProvider: () =>
        ok(
          fakeSpeech([
            { type: "partial", turnRef: "t1", text: "Do not deploy", audioProcessedMs: 100 },
            {
              type: "completed",
              turnRef: "t1",
              text: "Do not deploy it yet.",
              audioProcessedMs: 200,
            },
          ]),
        ),
      createTranslator: () => ok(echoTranslator()),
      openWav: async () => ok(wavSource()),
    });
    const outcome = await port({
      file: "input.wav",
      mode: "endpointing",
      keywords: [],
      json: false,
      translate: true,
      signal: new AbortController().signal,
      output: {
        out: async (line: string) => {
          lines.push(line);
        },
        errLine: async (line: string) => {
          errLines.push(line);
        },
      },
    });
    expect(outcome.isOk()).toBe(true);
    expect(lines.some((line) => line.includes("[partial] Do not deploy"))).toBe(true);
    expect(outcome.isOk() && outcome.value.translation).toMatchObject({
      requests: 1,
      finalized: 1,
      committed: 1,
      provisionals: 0,
      unresolvedInvocations: 0,
      unresolvedPublication: false,
    });
    expect(lines.some((line) => line.includes("[final] Do not deploy it yet."))).toBe(true);
    expect(
      lines.some(
        (line) =>
          line.startsWith("[translation committed auto → id ") &&
          line.endsWith("ID: Do not deploy it yet."),
      ),
    ).toBe(true);
    expect(lines.some((line) => line.includes("translation complete: committed=1/1"))).toBe(true);
    expect(errLines).toEqual([
      "disclosure: finalized transcript text and recent context will be sent to OpenAI (api.openai.com) for auto → id translation (fake-1). Urbuddy does not store this translation.",
    ]);
    if (outcome.isOk() && outcome.value.translation !== undefined) {
      expect(outcome.value.translation.committed).toBe(1);
      expect(outcome.value.translation.failed).toBe(false);
    } else {
      expect.unreachable();
    }
  });

  it.each([
    { sourceLanguage: "bad_tag" },
    { targetLanguage: "auto" },
    { translationProvider: "unsupported" },
    { translationModel: "unavailable-model" },
  ])(
    "rejects invalid translation configuration before speech construction or WAV acquisition: %j",
    async (translationFlags) => {
      let speechConstructed = false;
      let wavOpened = false;
      const port = createTranscribePort({
        clock: { now: () => 0, isoNow: () => "" },
        loopbackEndpoint: false,
        translationLoopbackEndpoint: false,
        createProvider: () => {
          speechConstructed = true;
          return ok(fakeSpeech([]));
        },
        createTranslator: () => err(appError("CONFIG_INVALID", "unsupported translation model")),
        openWav: async () => {
          wavOpened = true;
          return ok(wavSource());
        },
      });
      const outcome = await port({
        file: "input.wav",
        mode: "endpointing",
        keywords: [],
        json: true,
        translate: true,
        translationFlags,
        signal: new AbortController().signal,
        output: { out: () => {}, errLine: () => {} },
      });
      expect(outcome.isErr() && outcome.error.code).toBe("CONFIG_INVALID");
      expect(speechConstructed).toBe(false);
      expect(wavOpened).toBe(false);
    },
  );

  it.each([
    { speech: false, translation: true, file: "input.wav" },
    { speech: true, translation: false, file: "input.wav" },
    { speech: true, translation: true },
  ])("denies mixed endpoints and native capture before provider creation: %j", async (options) => {
    let providerCreations = 0;
    const port = createTranscribePort({
      clock: { now: () => 0, isoNow: () => "" },
      loopbackEndpoint: options.speech,
      translationLoopbackEndpoint: options.translation,
      createProvider: () => {
        providerCreations += 1;
        return ok(fakeSpeech([]));
      },
      createTranslator: () => {
        providerCreations += 1;
        return ok(echoTranslator());
      },
    });
    const outcome = await port({
      ...("file" in options ? { file: options.file } : {}),
      mode: "endpointing",
      keywords: [],
      json: true,
      translate: true,
      signal: new AbortController().signal,
      output: { out: () => {}, errLine: () => {} },
    });
    expect(outcome.isErr() && outcome.error.code).toBe("CONFIG_INVALID");
    expect(providerCreations).toBe(0);
  });

  it("keeps STT-only runs working without a translator", async () => {
    const lines: string[] = [];
    const port = createTranscribePort({
      clock: { now: () => 0, isoNow: () => "" },
      loopbackEndpoint: false,
      translationLoopbackEndpoint: false,
      createProvider: () =>
        ok(
          fakeSpeech([
            { type: "completed", turnRef: "t1", text: "Deploy on Friday.", audioProcessedMs: 100 },
          ]),
        ),
      openWav: async () => ok(wavSource()),
    });
    const outcome = await port({
      file: "input.wav",
      mode: "endpointing",
      keywords: [],
      json: false,
      translate: false,
      signal: new AbortController().signal,
      output: {
        out: async (line: string) => {
          lines.push(line);
        },
        errLine: async () => {},
      },
    });
    expect(outcome.isOk()).toBe(true);
    expect(lines.some((line) => line.includes("[translation"))).toBe(false);
  });

  it("refuses translation without egress wiring before acquiring the source", async () => {
    let opened = false;
    const port = createTranscribePort({
      clock: { now: () => 0, isoNow: () => "" },
      loopbackEndpoint: false,
      translationLoopbackEndpoint: false,
      openWav: async () => {
        opened = true;
        return ok(wavSource());
      },
    });
    const outcome = await port({
      file: "input.wav",
      mode: "endpointing",
      keywords: [],
      json: false,
      translate: true,
      signal: new AbortController().signal,
      output: { out: async () => {}, errLine: async () => {} },
    });
    expect(outcome.isErr()).toBe(true);
    expect(opened).toBe(false);
  });

  it("surfaces translator creation failure without starting transcription", async () => {
    let opened = false;
    const port = createTranscribePort({
      clock: { now: () => 0, isoNow: () => "" },
      loopbackEndpoint: false,
      translationLoopbackEndpoint: false,
      createProvider: () => ok(fakeSpeech([])),
      createTranslator: () =>
        err(appError("CONFIG_INVALID", "translation credential is not configured")),
      openWav: async () => {
        opened = true;
        return ok(wavSource());
      },
    });
    const outcome = await port({
      file: "input.wav",
      mode: "endpointing",
      keywords: [],
      json: false,
      translate: true,
      signal: new AbortController().signal,
      output: { out: async () => {}, errLine: async () => {} },
    });
    expect(outcome.isErr()).toBe(true);
    expect(opened).toBe(false);
  });

  it("degrades honestly when translation fails while transcription succeeds", async () => {
    const lines: string[] = [];
    const port = createTranscribePort({
      clock: { now: () => 0, isoNow: () => "" },
      loopbackEndpoint: false,
      translationLoopbackEndpoint: false,
      createProvider: () =>
        ok(
          fakeSpeech([
            { type: "completed", turnRef: "t1", text: "Deploy on Friday.", audioProcessedMs: 100 },
          ]),
        ),
      createTranslator: () => ok(failingTranslator()),
      openWav: async () => ok(wavSource()),
    });
    const outcome = await port({
      file: "input.wav",
      mode: "endpointing",
      keywords: [],
      json: true,
      translate: true,
      signal: new AbortController().signal,
      output: {
        out: async (line: string) => {
          lines.push(line);
        },
        errLine: async () => {},
      },
    });
    expect(outcome.isOk()).toBe(true);
    expect(lines.map((line) => JSON.parse(line))).toContainEqual(
      expect.objectContaining({
        type: "degraded",
        details: { provider: "fixture", category: "transport" },
      }),
    );
    if (outcome.isOk() && outcome.value.translation !== undefined) {
      expect(outcome.value.translation.committed).toBe(0);
      expect(outcome.value.translation.degraded).toBe(1);
    } else {
      expect.unreachable();
    }
  });
});

it.each([false, true])(
  "reports audio progress in empty live review only for positive values (%s)",
  async (reported) => {
    const snapshots: CaptionSnapshot[] = [];
    const port = createTranscribePort({
      clock: { now: () => 0, isoNow: () => "" },
      loopbackEndpoint: false,
      translationLoopbackEndpoint: false,
      spawnCapture: () => ok(wavSource()),
      createProvider: () =>
        ok(
          fakeSpeech([
            { type: "progress", audioProcessedMs: 0 },
            { type: "progress", audioProcessedMs: reported ? 20 : 0 },
            { type: "progress", audioProcessedMs: reported ? 40 : 0 },
          ]),
        ),
      openTerminal: (_state, stop) => ({
        update: (snapshot) => {
          snapshots.push(snapshot);
          if (snapshot.status === "completed") stop();
        },
        close: async () => {},
      }),
    });
    const outcome = await port({
      mode: "endpointing",
      keywords: [],
      json: false,
      translate: false,
      interactive: true,
      signal: new AbortController().signal,
      output: { out: async () => {}, errLine: async () => {} },
    });
    expect(outcome.isOk()).toBe(true);
    const firstReport = snapshots.findIndex((snapshot) => snapshot.audioProgressReported === true);
    if (reported) {
      expect(firstReport).toBeGreaterThan(0);
      expect(snapshots.slice(firstReport).every((snapshot) => snapshot.audioProgressReported)).toBe(
        true,
      );
    } else {
      expect(firstReport).toBe(-1);
    }
    expect(snapshots.at(-1)).toMatchObject({
      status: "completed",
      rows: [],
      ...(reported ? { audioProgressReported: true } : {}),
    });
  },
);

it("projects a capture gap and restarts translation context at the discontinuity", async () => {
  const firstCaption = Promise.withResolvers<void>();
  const gapVisible = Promise.withResolvers<void>();
  const reviewing = Promise.withResolvers<() => void>();
  let sourceDisposed = false;
  let speechTerminated = false;
  let terminalClosed = false;
  const snapshots: CaptionSnapshot[] = [];
  const disclosures: string[] = [];
  let disclosedBeforeOpen: string[] = [];
  let initialState: TerminalState | undefined;
  const contexts: string[][] = [];
  const source = wavSource();
  const indexedSource: CaptureSource = {
    ...source,
    dispose: async () => {
      sourceDisposed = true;
      return ok(undefined);
    },
    async *items(): AsyncIterable<SourceItem> {
      yield { type: "format", seq: 0, format: { sampleRate: 24_000, channels: 1 } };
      yield { type: "audio", chunk: { seq: 1, startSample: 0, samples: new Float32Array(480) } };
      await firstCaption.promise;
      yield { type: "audio", chunk: { seq: 2, startSample: 960, samples: new Float32Array(480) } };
      yield {
        type: "end",
        seq: 3,
        end: { captured: 3, delivered: 2, dropped: 1, reason: "completed", sourceFrames: 1_440 },
      };
    },
  };
  const provider = fakeSpeech([]);
  const port = createTranscribePort({
    clock: { now: () => 0, isoNow: () => "" },
    loopbackEndpoint: true,
    translationLoopbackEndpoint: true,
    createProvider: () =>
      ok({
        ...provider,
        openSession: async () =>
          ok({
            ...scriptedSession([]),
            terminate: async () => {
              speechTerminated = true;
              return ok(undefined);
            },
            async *events(): AsyncIterable<SpeechProviderEvent> {
              yield {
                type: "completed",
                turnRef: "before",
                text: "Crate nineteen stays.",
                audioProcessedMs: 10,
              };
              await gapVisible.promise;
              yield {
                type: "completed",
                turnRef: "after",
                text: "Hold the gate.",
                audioProcessedMs: 30,
              };
            },
          }),
      }),
    openWav: async () => {
      disclosedBeforeOpen = [...disclosures];
      return ok(indexedSource);
    },
    createTranslator: () =>
      ok({
        providerId: "loopback",
        modelId: "fixture",
        translate: async ({ messages }) => {
          const payload = JSON.parse(messages[1]?.content ?? "{}") as { context: string[] };
          contexts.push(payload.context);
          return ok({ text: "Terjemahan contoh." });
        },
      }),
    openTerminal: (initial, stop) => {
      initialState = initial;
      return {
        update: (snapshot) => {
          snapshots.push(snapshot);
          if (snapshot.rows.length > 0) firstCaption.resolve();
          if (snapshot.gaps > 0) gapVisible.resolve();
          if (snapshot.status === "completed") reviewing.resolve(stop);
        },
        close: async () => {
          terminalClosed = true;
        },
      };
    },
  });

  const pending = port({
    file: "synthetic.wav",
    mode: "endpointing",
    keywords: [],
    translate: true,
    json: false,
    interactive: true,
    signal: new AbortController().signal,
    output: {
      out: (line) => {
        disclosures.push(line);
      },
      errLine: () => undefined,
    },
  });
  const stopReview = await reviewing.promise;
  try {
    expect(initialState?.notices[0]?.full).toContain(
      "finalized transcript text and recent context will be sent",
    );
    expect(disclosedBeforeOpen).toEqual([
      "disclosure: finalized transcript text and recent context will be sent to local OpenAI test endpoint for auto → id translation (fixture). Urbuddy does not store this translation.",
    ]);
    expect(initialState?.translation).toEqual({ source: "auto", target: "id" });
    expect(sourceDisposed).toBe(true);
    expect(speechTerminated).toBe(true);
    expect(contexts).toHaveLength(2);
    expect(terminalClosed).toBe(false);
  } finally {
    stopReview();
  }
  expect((await pending).isOk()).toBe(true);
  expect(terminalClosed).toBe(true);
  expect(contexts).toEqual([[], []]);
  expect(snapshots.at(-1)).toMatchObject({
    gaps: 1,
    lastGap: expect.stringContaining("capture-gap"),
    status: "completed",
    rows: [
      expect.objectContaining({ text: "Crate nineteen stays." }),
      expect.objectContaining({
        text: "Hold the gate.",
        translation: expect.objectContaining({ uncertain: true }),
      }),
    ],
  });
});

it("finishes live input and translates the final turn before opening completed review", async () => {
  const running = Promise.withResolvers<void>();
  const reviewing = Promise.withResolvers<CaptionSnapshot>();
  const sourceStop = Promise.withResolvers<void>();
  const endInput = Promise.withResolvers<void>();
  const cancel = new AbortController();
  let finish: (() => void) | undefined;
  let exit: (() => void) | undefined;
  let stopCount = 0;
  let released = false;
  const source: CaptureSource = {
    ...wavSource(),
    async *items(): AsyncIterable<SourceItem> {
      for await (const item of wavSource().items(cancel.signal)) {
        if (item.type === "end") await sourceStop.promise;
        yield item;
      }
    },
    async stop() {
      stopCount += 1;
      sourceStop.resolve();
    },
    async dispose() {
      released = true;
      return ok(undefined);
    },
  };
  const port = createTranscribePort({
    clock: { now: () => 0, isoNow: () => "" },
    loopbackEndpoint: false,
    translationLoopbackEndpoint: false,
    spawnCapture: () => ok(source),
    createProvider: () =>
      ok({
        ...fakeSpeech([]),
        openSession: async () =>
          ok({
            ...scriptedSession([]),
            async *events(): AsyncIterable<SpeechProviderEvent> {
              await endInput.promise;
              yield { type: "completed", turnRef: "last", text: "Finish the meeting." };
            },
            async endInput() {
              endInput.resolve();
              return ok(undefined);
            },
          }),
      }),
    createTranslator: () => ok(echoTranslator()),
    openTerminal: (
      _initial,
      quit,
      _cancel,
      _catchUp,
      _understand,
      _respond,
      finishInput?: () => void,
    ) => {
      finish = finishInput;
      exit = quit;
      return {
        update: (snapshot) => {
          if (snapshot.status === "running") running.resolve();
          if (snapshot.status === "completed") reviewing.resolve(snapshot);
        },
        close: async () => {},
      };
    },
  });
  const outcome = port({
    mode: "endpointing",
    keywords: [],
    json: false,
    translate: true,
    interactive: true,
    signal: cancel.signal,
    output: { out: () => {}, errLine: () => {} },
  });
  try {
    await running.promise;
    expect(finish).toBeTypeOf("function");
    finish?.();
    finish?.();
    const snapshot = await reviewing.promise;
    expect(released).toBe(true);
    expect(stopCount).toBe(1);
    expect(snapshot.rows).toMatchObject([
      {
        text: "Finish the meeting.",
        translation: { state: "committed", text: "ID: Finish the meeting." },
      },
    ]);
    if (exit === undefined) throw new Error("review exit is unavailable");
    exit();
    expect(await outcome).toMatchObject({ value: { finals: 1 } });
  } finally {
    cancel.abort();
    sourceStop.resolve();
    endInput.resolve();
    await outcome;
  }
});

it.each([
  { input: "live", file: undefined, retained: 600, expired: 3 },
  { input: "WAV", file: "fixture.wav", retained: 120, expired: 483 },
])(
  "bounds interactive $input caption retention separately",
  async ({ file, retained, expired }) => {
    const snapshots: CaptionSnapshot[] = [];
    const events = Array.from({ length: 603 }, (_, index): SpeechProviderEvent => ({
      type: "completed",
      turnRef: String(index),
      text: `Caption ${index + 1}`,
    }));
    const port = createTranscribePort({
      clock: { now: () => 0, isoNow: () => "" },
      loopbackEndpoint: false,
      translationLoopbackEndpoint: false,
      spawnCapture: () => ok(wavSource()),
      openWav: async () => ok(wavSource()),
      createProvider: () => ok(fakeSpeech(events)),
      openTerminal: (_initial, quit) => ({
        update: (snapshot) => {
          if (snapshot.status !== "completed") return;
          snapshots.push(snapshot);
          quit();
        },
        close: async () => {},
      }),
    });
    const result = await port({
      ...(file === undefined ? {} : { file }),
      mode: "endpointing",
      keywords: [],
      json: false,
      translate: false,
      interactive: true,
      signal: new AbortController().signal,
      output: { out: () => {}, errLine: () => {} },
    });
    expect(result).toMatchObject({ value: { finals: 603 } });
    expect(snapshots).toHaveLength(1);
    const snapshot = snapshots[0];
    expect(snapshot?.dropped).toBe(expired);
    expect(snapshot?.highestEvictedFinalSequence).toBe(expired - 1);
    expect(snapshot?.rows).toHaveLength(retained);
    expect(snapshot?.rows[0]?.text).toBe(`Caption ${expired + 1}`);
    expect(snapshot?.rows.at(-1)?.text).toBe("Caption 603");
  },
);
