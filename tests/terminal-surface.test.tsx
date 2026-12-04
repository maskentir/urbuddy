import { CaptionHistory, type Caption, type CaptionSnapshot } from "@modules/session/captions";
import type { CatchUpView } from "@modules/session/catch-up";
import type { RespondView } from "@modules/session/respond";
import {
  createCaptionRowMeasure,
  createTerminalFrame,
  type TerminalState,
} from "@presentation/terminal-surface";
import { Text, renderToString } from "ink";
import { render as renderInteractive } from "ink-testing-library";
import { describe, expect, test, vi } from "vitest";

type Translation =
  | { readonly state: "disabled" | "unavailable" | "pending" | "superseded" }
  | { readonly state: "failed"; readonly reason: string }
  | {
      readonly state: "committed" | "provisional";
      readonly text: string;
      readonly uncertain: boolean;
    };

function row(id: string, text: string, translation: Translation, final = true, atMs = 0): Caption {
  return { id, revision: 1, text, final, atMs, translation };
}

function makeState(snapshot: CaptionSnapshot, extra: Partial<TerminalState> = {}): TerminalState {
  return {
    snapshot,
    history: extra.selectedId !== undefined || extra.expired === true,
    selectedId: undefined,
    original: false,
    diagnostics: false,
    expired: false,
    notices: [],
    translation: { source: "auto", target: "id" },
    ...extra,
  };
}

function makeSnapshot(
  rows: readonly Caption[],
  extra: Partial<CaptionSnapshot> = {},
): CaptionSnapshot {
  return { rows, gaps: 0, dropped: 0, status: "running", ...extra };
}

interface View {
  readonly columns: number;
  readonly rows: number;
  readonly lines: readonly string[];
}

function render(state: TerminalState, viewport: View): View {
  const output = renderToString(createTerminalFrame(state, viewport, vi.fn()), {
    columns: viewport.columns,
  });
  const lines = output.split("\n");
  expect(lines.length).toBeLessThanOrEqual(viewport.rows);
  for (const line of lines) {
    expect(
      renderToString(<Text wrap="truncate-end">{line}</Text>, { columns: viewport.columns }),
    ).toBe(line);
  }
  return { ...viewport, lines };
}

const VIEWPORTS: readonly View[] = [
  { columns: 160, rows: 40, lines: [] },
  { columns: 100, rows: 24, lines: [] },
  { columns: 60, rows: 16, lines: [] },
  { columns: 48, rows: 8, lines: [] },
  { columns: 80, rows: 24, lines: [] },
  { columns: 200, rows: 60, lines: [] },
  { columns: 240, rows: 70, lines: [] },
];

const LONG_SOURCE =
  "Do not release the shipment unless the inspector signs. ".repeat(4) +
  "Hold 19 crates at gate Ω.";
const LONG_TRANSLATION =
  "Jangan lepaskan kiriman kecuali pemeriksa sudah menandatangani. ".repeat(4) +
  "Tahan 19 peti di gerbang Ω.";

describe("production terminal surface", () => {
  test("keeps the header, a short completed conversation, and controls together in a tall terminal", () => {
    const view = render(
      makeState(
        makeSnapshot(
          [
            row("one", "First caption", { state: "unavailable" }),
            row("two", "Second caption", { state: "unavailable" }),
          ],
          { status: "completed" },
        ),
      ),
      { columns: 240, rows: 70, lines: [] },
    );
    const title = view.lines.findIndex((line) => line.includes("completed review"));
    const first = view.lines.findIndex((line) => line.includes("First caption"));
    const second = view.lines.findIndex((line) => line.includes("Second caption"));
    const controls = view.lines.findIndex((line) => line.includes("q exit"));
    expect(title).toBe(0);
    expect(first).toBeGreaterThan(title);
    expect(first - title).toBeLessThanOrEqual(2);
    expect(second).toBeGreaterThan(first);
    expect(controls).toBeGreaterThan(second);
    expect(controls - second).toBeLessThanOrEqual(3);
    expect(view.lines.slice(controls + 1).every((line) => !line.trim())).toBe(true);
  });

  test.each(["running", "completed"] as const)(
    "labels unfinished source captions in %s live History",
    (status) => {
      const selected = row(
        "unfinished",
        "Discuss the three remaining items",
        { state: "disabled" },
        false,
      );
      const viewport = { columns: 48, rows: 8, lines: [] };
      const state = makeState(makeSnapshot([selected], { status }), {
        liveCapture: true,
        selectedId: selected.id,
        translation: undefined,
      });
      const unfinished = render(state, viewport).lines.join("\n");
      expect(unfinished).toContain("History · 1/1 · original · partial");
      expect(unfinished).toContain("Discuss the three remaining items");

      const finalized = render(
        { ...state, snapshot: { ...state.snapshot, rows: [{ ...selected, final: true }] } },
        viewport,
      ).lines.join("\n");
      expect(finalized).toContain("History · 1/1 · original · +0:00");
    },
  );

  test("places a short history caption directly above its pagination", () => {
    const view = render(
      makeState(
        makeSnapshot(
          [
            row("one", "First caption", { state: "unavailable" }),
            row("two", "Second caption", { state: "unavailable" }),
          ],
          { status: "completed" },
        ),
        { selectedId: "two" },
      ),
      { columns: 200, rows: 60, lines: [] },
    );
    expect(view.lines.findIndex((line) => /history · 2\/2/i.test(line))).toBeGreaterThanOrEqual(0);
    const content = view.lines.findIndex((line) => line.includes("Second caption"));
    expect(content).toBeGreaterThan(0);
    expect(view.lines[content + 1]).toContain("Lines 1-1/1");
    expect(view.lines.slice(content + 2, content + 5).join(" ")).toContain("q exit");
  });

  test("keeps selected failure and uncertainty readable in constrained History", () => {
    const retained = Array.from({ length: 119 }, (_, index) =>
      row(String(index), "Earlier", { state: "committed", text: "Earlier", uncertain: false }),
    );
    for (const [translation, marker] of [
      [{ state: "failed", reason: "provider-failed" }, /original · failed/i],
      [{ state: "committed", text: "Selected", uncertain: true }, /translation · uncertain/i],
    ] satisfies readonly [Translation, RegExp][]) {
      const selected = row("last", "Selected", translation);
      const view = render(
        makeState(makeSnapshot([...retained, selected]), { selectedId: selected.id }),
        { columns: 48, rows: 8, lines: [] },
      );
      expect(view.lines.find((line) => line.includes("History · 120/120"))).toMatch(marker);
      expect(view.lines.join("\n")).toContain("Selected");
    }
  });

  test("reuses caption height only for the same retained revision, text and width", () => {
    const caption = row("one", "old source", {
      state: "committed",
      text: "translated",
      uncertain: false,
    });
    const measureRows = vi.fn((_text: string, columns: number) => (columns === 40 ? 2 : 1));
    const measured = createCaptionRowMeasure(measureRows);

    expect(measured(caption, "translated", 40)).toBe(2);
    expect(measured(caption, "translated", 40)).toBe(2);
    expect(measureRows).toHaveBeenCalledTimes(1);

    expect(measured(caption, "old source", 40)).toBe(2);
    expect(measured(caption, "old source", 80)).toBe(1);
    const revision = { ...caption, revision: 2 };
    expect(measured(revision, "new source", 80)).toBe(1);
    const replacement = { ...caption };
    expect(measured(replacement, "translated", 40)).toBe(2);
    expect(measureRows.mock.calls).toEqual([
      ["translated", 40],
      ["old source", 40],
      ["old source", 80],
      ["new source", 80],
      ["translated", 40],
    ]);
  });

  test("chooses captions using Ink's grapheme wrapping", () => {
    const text = "👩‍💻 ".repeat(36).trimEnd();
    const view = render(
      makeState(
        makeSnapshot([
          row("earlier", "Earlier caption", {
            state: "committed",
            text: "Earlier caption",
            uncertain: false,
          }),
          row("latest", text, { state: "committed", text, uncertain: false }),
        ]),
      ),
      { columns: 48, rows: 8, lines: [] },
    );
    const live = view.lines.join("\n");
    expect(live).toContain("Earlier caption");
    expect(live.match(/👩‍💻/gu)).toHaveLength(36);
  });

  test("routes pages only to History and keeps session commands available", async () => {
    const viewport = { columns: 48, rows: 8, lines: [] };
    const snapshot = makeSnapshot([
      row("one", LONG_SOURCE, { state: "committed", text: LONG_TRANSLATION, uncertain: false }),
    ]);
    const actions = vi.fn();
    const ui = renderInteractive(createTerminalFrame(makeState(snapshot), viewport, actions));
    try {
      ui.stdin.write("\u001b[6~");
      ui.stdin.write("H");
      await vi.waitFor(() => expect(actions.mock.calls).toEqual([["history"]]));
      ui.rerender(
        createTerminalFrame(makeState(snapshot, { selectedId: "one" }), viewport, actions),
      );
      expect(ui.lastFrame()).toMatch(/Lines 1-/);

      ui.stdin.write("\t");
      ui.stdin.write("\u001b[6~");
      await vi.waitFor(() => expect(ui.lastFrame()).toMatch(/Lines [2-9]-/));
      expect(ui.lastFrame()).toContain("History · 1/1 · translation");

      ui.stdin.write("\u001b[5~");
      await vi.waitFor(() => expect(ui.lastFrame()).toMatch(/Lines 1-/));
      ui.stdin.write("\u001b");
      await vi.waitFor(() => expect(actions.mock.calls).toEqual([["history"], ["live"]]));
    } finally {
      ui.unmount();
    }
  });

  test.each([48, 60, 62, 63, 64])(
    "keeps finish and stop visible in active live History at %i × 8",
    (columns) => {
      const caption = row("one", "Open the review.", {
        state: "committed",
        text: "Buka peninjauan.",
        uncertain: false,
      });
      const state = makeState(makeSnapshot([caption]), {
        liveCapture: true,
        selectedId: caption.id,
        diagnostics: true,
        notices: [{ full: "Synthetic audio disclosure", compact: "Synthetic audio disclosure" }],
      });
      const output = render(state, { columns, rows: 8, lines: [] }).lines.join("\n");
      expect(output).toContain("Buka peninjauan.");
      expect(output).toContain("Synthetic audio disclosure");
      expect(output).toContain("Esc live");
      expect(output).toContain("S finish");
      expect(output).toContain("q stop");
      if (columns >= 63) expect(output).toContain("PgUp/Dn");
    },
  );

  test("routes Home and End only from live capture History", async () => {
    const viewport = { columns: 48, rows: 8 };
    const snapshot = makeSnapshot([row("one", "Opening", { state: "unavailable" })]);
    const actions = vi.fn();
    const ui = renderInteractive(
      createTerminalFrame(makeState(snapshot, { liveCapture: true }), viewport, actions),
    );
    try {
      ui.stdin.write("\u001b[H\u001b[Fh");
      await vi.waitFor(() => expect(actions.mock.calls).toEqual([["history"]]));
      ui.rerender(
        createTerminalFrame(
          makeState(snapshot, { liveCapture: true, selectedId: "one" }),
          viewport,
          actions,
        ),
      );
      ui.stdin.write("\u001b[H\u001b[F");
      await vi.waitFor(() =>
        expect(actions.mock.calls).toEqual([["history"], ["first-caption"], ["last-caption"]]),
      );
      ui.rerender(
        createTerminalFrame(makeState(snapshot, { selectedId: "one" }), viewport, actions),
      );
      ui.stdin.write("\u001b[H\u001b[Fh");
      await vi.waitFor(() =>
        expect(actions.mock.calls).toEqual([
          ["history"],
          ["first-caption"],
          ["last-caption"],
          ["history"],
        ]),
      );
    } finally {
      ui.unmount();
    }
  });

  test("opens caption search only in completed live History", async () => {
    const viewport = { columns: 48, rows: 8 };
    const selected = row("one", "Opening", { state: "unavailable" });
    const snapshot = makeSnapshot([selected]);
    const actions = vi.fn();
    const ui = renderInteractive(
      createTerminalFrame(
        makeState(snapshot, { liveCapture: true, selectedId: selected.id }),
        viewport,
        actions,
      ),
    );
    try {
      ui.stdin.write("/");
      ui.stdin.write("h");
      await vi.waitFor(() => expect(actions.mock.calls).toEqual([["history"]]));
      ui.rerender(
        createTerminalFrame(
          makeState(
            { ...snapshot, status: "completed" },
            { liveCapture: true, selectedId: selected.id },
          ),
          viewport,
          actions,
        ),
      );
      ui.stdin.write("/");
      await vi.waitFor(() => expect(actions.mock.calls).toEqual([["history"], ["history-search"]]));
      ui.stdin.write("p");
      ui.stdin.write("h");
      await vi.waitFor(() =>
        expect(actions.mock.calls).toEqual([["history"], ["history-search"], ["history"]]),
      );
      ui.rerender(
        createTerminalFrame(
          makeState(
            { ...snapshot, status: "completed" },
            {
              liveCapture: true,
              selectedId: selected.id,
              historySearch: {
                query: "Opening",
                status: "ready",
                matches: [{ id: selected.id, original: true, rowIndex: 0 }],
              },
            },
          ),
          viewport,
          actions,
        ),
      );
      ui.stdin.write("p");
      await vi.waitFor(() => expect(actions).toHaveBeenLastCalledWith("history-search-newer"));
    } finally {
      ui.unmount();
    }
  });

  test("accepts q in the search phrase and keeps cancellation available", async () => {
    const viewport = { columns: 48, rows: 8 };
    const selected = row("one", "QA", { state: "unavailable" });
    const snapshot = makeSnapshot([selected], { status: "completed" });
    const history = makeState(snapshot, { liveCapture: true, selectedId: selected.id });
    const actions = vi.fn();
    const ui = renderInteractive(
      createTerminalFrame(
        { ...history, historySearch: { query: "", status: "editing" } },
        viewport,
        actions,
      ),
    );
    try {
      expect(ui.lastFrame()).toContain("Ctrl-C exit");
      ui.stdin.write("q");
      ui.stdin.write("\u0003");
      await vi.waitFor(() =>
        expect(actions.mock.calls).toEqual([
          [{ type: "history-search-input", text: "q" }],
          ["cancel"],
        ]),
      );
      ui.stdin.write("\u001b");
      await vi.waitFor(() => expect(actions).toHaveBeenLastCalledWith("history-search-cancel"));
      ui.rerender(createTerminalFrame(history, viewport, actions));
      ui.stdin.write("q");
      await vi.waitFor(() => expect(actions).toHaveBeenLastCalledWith("stop"));
    } finally {
      ui.unmount();
    }
  });

  test.each([
    [48, "/ find · N/P match · Esc live · D diag · q exit"],
    [61, "/ find · N/P match · Esc live · D diagnostics · q exit"],
    [62, "/ find · N older · P newer · Esc live · D diagnostics · q exit"],
  ] as const)("keeps search and exit controls visible at %i columns", (columns, controls) => {
    const selected = row("one", "Opening", { state: "unavailable" });
    const snapshot = makeSnapshot([selected], { status: "completed" });
    const view = render(
      makeState(snapshot, {
        liveCapture: true,
        selectedId: selected.id,
        historySearch: {
          query: "Opening",
          status: "ready",
          matches: [{ id: selected.id, original: true, rowIndex: 0 }],
        },
      }),
      { columns, rows: 8, lines: [] },
    );
    expect(view.lines.join(" ")).toContain(controls);
  });

  test("shows a match position only on the matching caption and track", () => {
    const older = row("older", "Setup instructions", { state: "unavailable" });
    const other = row("other", "An unrelated caption", { state: "unavailable" });
    const newer = row("newer", "Prepare the room", {
      state: "committed",
      text: "Setup ruangan.",
      uncertain: false,
    });
    const snapshot = makeSnapshot([older, other, newer], { status: "completed" });
    const viewport = { columns: 48, rows: 8, lines: [] };
    const state = makeState(snapshot, {
      liveCapture: true,
      selectedId: older.id,
      original: true,
      historySearch: {
        status: "ready",
        query: "setup",
        matches: [
          { id: newer.id, original: false, rowIndex: 2 },
          { id: older.id, original: true, rowIndex: 0 },
        ],
      },
    });
    expect(render(state, viewport).lines.join(" ")).toContain("Match · 2/2 · original");
    const manuallySelected = { ...state, selectedId: other.id };
    expect(render(manuallySelected, viewport).lines.join(" ")).toContain(
      "History · 2/3 · original",
    );
    const alternateTrack = { ...state, selectedId: newer.id };
    expect(render(alternateTrack, viewport).lines.join(" ")).toContain("History · 3/3 · original");
  });

  test("uses a real smaller viewport with exit controls", () => {
    const view = render(makeState(makeSnapshot([])), { columns: 24, rows: 3, lines: [] });
    expect(view.lines.join(" ")).toMatch(/terminal too small.*q/i);
  });

  test("shows the translation as the primary line and keeps the source reachable", () => {
    const view = render(
      makeState(
        makeSnapshot([
          row("one", "Ready", { state: "committed", text: "Siap", uncertain: false }),
          row("two", "Processing", { state: "pending" }, false),
        ]),
      ),
      VIEWPORTS[1] as View,
    );
    const output = view.lines.join("\n");
    expect(output).toContain("Siap");
    expect(output).not.toContain("Ready");
    expect(output).toContain("Processing …");
  });

  test("shows source-only captions and source gaps without translation warnings", () => {
    const captions = new CaptionHistory(false);
    captions.accept(
      {
        type: "applied",
        sessionId: "session",
        streamId: "speech",
        seq: 0,
        kind: "final",
        utteranceId: "one",
        revision: 1,
        text: "Original caption",
      },
      0,
    );
    captions.gap("Source gap");
    const snapshot = captions.snapshot();
    for (const viewport of [
      { columns: 100, rows: 24, lines: [] },
      { columns: 48, rows: 8, lines: [] },
    ]) {
      for (const selectedId of [undefined, "one"]) {
        const state = makeState(snapshot, { selectedId, translation: undefined });
        const output = render(state, viewport).lines.join("\n");
        expect(output).toContain("source only");
        expect(output).toContain("Original caption");
        expect(output).toContain("1 gap");
        expect(output).not.toMatch(/untranslated|translation unavailable|· unavailable/);
      }
    }
  });

  test("keeps every degradation indicator visible", () => {
    const view = render(
      makeState(
        makeSnapshot([
          row("one", "Ready", { state: "committed", text: "Siap", uncertain: true }),
          row("two", "Broken", { state: "failed", reason: "provider unavailable" }),
          row("three", "Old", { state: "superseded" }),
          row("four", "Untranslated", { state: "unavailable" }),
          row("five", "Waiting", { state: "pending" }),
        ]),
      ),
      VIEWPORTS[1] as View,
    );
    const output = view.lines.join("\n");
    expect(output).toContain("coverage uncertain");
    expect(output).toContain("translation failed: provider unavailable");
    expect(output).toContain("translation superseded");
    expect(output).toContain("translation unavailable");
    expect(output).toContain("translation pending");
  });

  test("summarises degradation in the header so a scrolled caption cannot hide it", () => {
    const view = render(
      makeState(
        makeSnapshot(
          [
            row("one", "Broken", { state: "failed", reason: "provider unavailable" }),
            row("two", "Uncertain", { state: "committed", text: "Tidak pasti", uncertain: true }),
          ],
          { gaps: 2, dropped: 3 },
        ),
      ),
      VIEWPORTS[1] as View,
    );
    const output = view.lines.join("\n");
    expect(output).toContain("2 gaps");
    expect(output).toContain("3 expired");
    expect(output).toContain("1 failed translation");
    expect(output).toContain("1 coverage uncertain");
  });

  test("uses the configured language pair and an intuitive session state", () => {
    const view = render(
      makeState(makeSnapshot([], { status: "completed" }), {
        translation: { source: "en", target: "ja" },
      }),
      VIEWPORTS[1] as View,
    );
    const output = view.lines.join("\n");
    expect(output).toContain("en → ja");
    expect(output).toContain("experimental");
    expect(output).toContain("completed review");
  });

  test("labels every session state", () => {
    const states: readonly [CaptionSnapshot["status"], string][] = [
      ["starting", "starting"],
      ["running", "listening"],
      ["settling", "finishing"],
      ["completed", "completed review"],
      ["stopped", "stopped"],
      ["failed", "failed"],
    ];
    for (const [status, label] of states) {
      const view = render(makeState(makeSnapshot([], { status })), VIEWPORTS[1] as View);
      expect(view.lines.join("\n")).toContain(label);
    }
  });

  test.each([false, true])("diagnoses a live session without captions in History=%s", (history) => {
    const viewport = { columns: 48, rows: 8, lines: [] };
    const state = makeState(
      makeSnapshot([], { gaps: 1, lastGap: "capture gap", status: "running" }),
      {
        history,
        liveCapture: true,
        diagnostics: true,
        notices: [{ full: "Synthetic audio disclosure", compact: "Synthetic audio" }],
      },
    );
    const awaiting = render(state, viewport).lines.join("\n");
    expect(awaiting).toContain("Waiting for captions");
    expect(awaiting).toContain("No provider audio progress reported");
    expect(awaiting).toContain("q stop");

    const review = render(
      {
        ...state,
        snapshot: { ...state.snapshot, audioProgressReported: true, status: "completed" },
      },
      viewport,
    ).lines.join("\n");
    expect(review).toContain("Session ended without captions");
    expect(review).toContain("Provider reported audio processed");
    expect(review).toContain("q exit");
  });

  test("shows relative receipt timestamps rather than provider audio time", () => {
    const view = render(
      makeState(
        makeSnapshot([
          row("one", "Ready", { state: "committed", text: "Siap", uncertain: false }, true, 12_400),
          row(
            "two",
            "Later",
            { state: "committed", text: "Nanti", uncertain: false },
            true,
            65_000,
          ),
        ]),
      ),
      VIEWPORTS[1] as View,
    );
    const output = view.lines.join("\n");
    expect(output).toContain("+0:12");
    expect(output).toContain("+1:05");
  });

  test("opens readable diagnostics in a compact completed live review", async () => {
    const viewport = { columns: 48, rows: 8 };
    const selected = row("one", "Selected caption", { state: "unavailable" });
    const snapshot = makeSnapshot([selected], {
      status: "completed",
      gaps: 2,
      dropped: 3,
      lastGap: "capture gap from sample 48000 to sample 96000",
      detail: "Final: 1 · Partial: 0 " + "drain diagnostic ".repeat(14) + "End of diagnostics",
    });
    const state = makeState(snapshot, {
      liveCapture: true,
      selectedId: selected.id,
      reviewDiagnostics: true,
    });
    const actions = vi.fn();
    const ui = renderInteractive(createTerminalFrame(state, viewport, actions));
    try {
      expect(ui.lastFrame()).toContain("Completed Review · Diagnostics");
      expect(ui.lastFrame()).toContain("2 source gaps · 3 history rows expired");
      expect(ui.lastFrame()).toContain("1 untranslated");
      expect(ui.lastFrame()).toContain("capture gap from sample 48000 to sample 96000");
      expect(ui.lastFrame()).toContain("Final: 1 · Partial: 0");
      expect(ui.lastFrame()).toContain("q exit");
      expect(ui.lastFrame()).not.toContain("End of diagnostics");
      ui.stdin.write("\u001b[6~");
      await vi.waitFor(() => expect(ui.lastFrame()).toContain("Lines 5-9/10"));
      ui.stdin.write("\u001b[6~");
      await vi.waitFor(() => expect(ui.lastFrame()).toMatch(/End\s+of diagnostics/));
      expect(ui.lastFrame()).toContain("q exit");
      ui.stdin.write("h");
      ui.stdin.write("\u001b");
      await vi.waitFor(() => expect(actions.mock.calls).toEqual([["diagnostics"]]));
      ui.rerender(createTerminalFrame(state, { columns: 32, rows: 4 }, actions));
      ui.stdin.write("\u001b");
      await vi.waitFor(() =>
        expect(actions.mock.calls).toEqual([["diagnostics"], ["diagnostics"]]),
      );
    } finally {
      ui.unmount();
    }
  });

  test("renders diagnostics and the expired history marker honestly", () => {
    const view = render(
      makeState(
        makeSnapshot([], {
          gaps: 2,
          dropped: 3,
          lastGap: "capture gap from sample 48000 to sample 96000",
          detail: "Final: 2 · Partial: 1",
        }),
        { diagnostics: true, expired: true },
      ),
      VIEWPORTS[1] as View,
    );
    const output = view.lines.join("\n");
    expect(output).toContain("2 source gaps");
    expect(output).toContain("3 history rows expired");
    expect(output).toContain("capture gap from sample 48000 to sample 96000");
    expect(output).toContain("Final: 2 · Partial: 1");
    expect(output).toContain("History item expired");
  });

  test("keeps the disclosure visible without spending the conversation budget", () => {
    const view = render(
      makeState(
        makeSnapshot([row("one", "Ready", { state: "committed", text: "Siap", uncertain: false })]),
        {
          notices: [
            {
              full: "Disclosure: finalized speech text and context go to local OpenAI test endpoint. Not stored.",
              compact:
                "Disclosure: finalized speech text and context go to local OpenAI test endpoint. Not stored.",
            },
          ],
        },
      ),
      VIEWPORTS[1] as View,
    );
    const output = view.lines.join("\n");
    expect(output).toContain("Disclosure: finalized speech text and context go to local OpenAI");
    expect(output).toContain("Not stored.");
    expect(output).toContain("Siap");
  });

  test("fits every representative viewport and keeps the newest conversation visible", () => {
    const rows = Array.from({ length: 12 }, (_, index) =>
      row(
        `${index}`,
        `Caption ${index} ${LONG_SOURCE}`,
        { state: "committed", text: LONG_TRANSLATION, uncertain: false },
        true,
        index * 4000,
      ),
    );
    for (const viewport of VIEWPORTS) {
      const view = render(makeState(makeSnapshot(rows)), viewport);
      const output = view.lines.join("\n");
      expect(output).toContain("urbuddy");
      expect(output).toContain("h history");
      expect(output).toContain("q");
      expect(output).toContain("Jangan lepaskan kiriman");
    }
  });

  test("keeps a recent finalized caption with an oversized current partial", () => {
    const view = render(
      makeState(
        makeSnapshot([
          row("final", "Completed source", {
            state: "committed",
            text: "Completed translation",
            uncertain: false,
          }),
          row(
            "partial",
            "Latest speech " + LONG_SOURCE.repeat(12),
            { state: "unavailable" },
            false,
          ),
        ]),
      ),
      { columns: 60, rows: 16, lines: [] },
    );
    const output = view.lines.join("\n");
    expect(output).toMatch(/Completed translation[\s\S]*Latest speech/);
  });

  test("keeps the current speech visible at the constrained viewport", () => {
    const view = render(
      makeState(
        makeSnapshot([
          row("one", "Ready", { state: "committed", text: "Siap", uncertain: false }),
          row("two", "Still speaking", { state: "unavailable" }, false),
        ]),
      ),
      VIEWPORTS[3] as View,
    );
    const output = view.lines.join("\n");
    expect(output).toContain("Still speaking …");
  });

  test("reserves controls for long partials, notices, degradation and open diagnostics at 48 × 8", () => {
    const output = render(
      makeState(
        makeSnapshot(
          [
            row("failed", "Failed source", { state: "failed", reason: LONG_SOURCE }),
            row("uncertain", "Early source", {
              state: "committed",
              text: LONG_TRANSLATION,
              uncertain: true,
            }),
            row(
              "speaking",
              "Latest partial " + LONG_SOURCE.repeat(6),
              { state: "unavailable" },
              false,
            ),
          ],
          { gaps: 2, dropped: 3, lastGap: LONG_SOURCE, detail: LONG_TRANSLATION },
        ),
        {
          diagnostics: true,
          notices: [
            { full: LONG_SOURCE, compact: "Speech disclosure" },
            { full: LONG_TRANSLATION, compact: "Translation disclosure" },
          ],
        },
      ),
      { columns: 48, rows: 8, lines: [] },
    ).lines.join("\n");
    expect(output).toContain("live · listening");
    expect(output).toContain("Latest partial");
    expect(output).toContain("1 failed");
    expect(output).toContain("1 uncertain");
    expect(output).toContain("Disclosure · full text on exit");
    expect(output).toContain("detail clipped");
    expect(output).toContain("h history");
    expect(output).toMatch(/q stop\s*$/);
  });

  test("shows the full selected caption with pagination at every viewport", () => {
    const view = render(
      makeState(
        makeSnapshot([
          row("one", LONG_SOURCE, { state: "committed", text: LONG_TRANSLATION, uncertain: false }),
        ]),
        { selectedId: "one" },
      ),
      VIEWPORTS[3] as View,
    );
    const output = view.lines.join(" ").replace(/\s+/g, " ");
    expect(output).toContain("translation");
    expect(output).toMatch(/Lines 1-\d+\/8/);
    expect(output).toContain("Jangan lepaskan kiriman");
  });

  test("keeps an empty History view explicit", () => {
    const view = render(makeState(makeSnapshot([]), { history: true }), VIEWPORTS[1] as View);
    expect(view.lines.join(" ")).toContain("History · No captions yet");
    expect(view.lines.join(" ")).toContain("Esc live");
  });

  test("keeps the selected caption in the original language on request", () => {
    const view = render(
      makeState(
        makeSnapshot([
          row("one", LONG_SOURCE, { state: "committed", text: LONG_TRANSLATION, uncertain: false }),
        ]),
        { selectedId: "one", original: true },
      ),
      VIEWPORTS[2] as View,
    );
    const output = view.lines.join(" ").replace(/\s+/g, " ");
    expect(output).toContain("original");
    expect(output).toContain("Do not release the shipment unless the inspector signs.");
    expect(output).toContain("Hold 19 crates at gate Ω.");
  });

  test("keeps the conversation window on the selected caption", () => {
    const rows = Array.from({ length: 80 }, (_, index) =>
      row(`${index}`, `Source ${index}`, { state: "pending" }),
    );
    const view = render(makeState(makeSnapshot(rows), { selectedId: "10" }), VIEWPORTS[1] as View);
    const output = view.lines.join("\n");
    expect(output).toContain("Source 10");
    expect(output).not.toContain("Source 79");
  });
});

test("keeps a cited Catch Up claim, range and Live controls together at 48 × 8", () => {
  const anchor = { id: "first", revision: 1, sequence: 0, atMs: 1000 };
  const state = makeState(makeSnapshot([], { gaps: 2, status: "completed" }), {
    catchUp: {
      anchor,
      selected: 1,
      citation: undefined,
      view: {
        status: "ready",
        evidence: [{ id: "decision", revision: 2 }],
        range: {
          anchor,
          cutoff: { id: "decision", revision: 2, sequence: 3, atMs: 3000 },
          coveredFrom: 2000,
          targetLanguage: "en",
          anchorAvailable: true,
          partial: true,
          uncertain: true,
        },
        claims: [
          {
            section: "changes",
            text: "Friday was cancelled.",
            citations: [{ id: "decision", revision: 2 }],
          },
          {
            section: "state",
            text: "Pilot only if both tests pass.",
            citations: [{ id: "decision", revision: 2 }],
          },
          {
            section: "open",
            text: "The owner is unconfirmed.",
            citations: [{ id: "decision", revision: 2 }],
          },
        ],
      },
    },
    notices: [{ compact: "Disclosure · full text on exit", full: "Synthetic disclosure" }],
  });
  const view = render(state, { columns: 48, rows: 8, lines: [] });
  expect(view.lines.join("\n")).toContain("Discussion state");
  expect(view.lines.join("\n")).toContain("Pilot only if both tests pass.");
  expect(view.lines.join("\n")).toContain("partial");
  expect(view.lines.join("\n")).toContain("Esc live");
  expect(view.lines.join("\n")).not.toContain("Friday was cancelled.");
  const wide = render(state, { columns: 100, rows: 24, lines: [] }).lines.join("\n");
  expect(wide).toContain("Friday was cancelled.");
  expect(wide).toContain("Pilot only if both tests pass.");
  expect(wide).toContain("The owner is unconfirmed.");
  expect(wide).toContain("› 2/3 · Discussion state");
});

test("shows the explanation cutoff time and keeps the newer and uncertainty notices at 48 × 8", () => {
  const selected = { id: "selected", revision: 1, sequence: 3, atMs: 3000 };
  const state = makeState(
    makeSnapshot([row("selected", "Turn seven", { state: "unavailable" }, true, 3000)], {
      status: "completed",
      highestEvictedFinalSequence: 9,
    }),
    {
      understand: {
        source: selected,
        citation: undefined,
        view: {
          status: "ready",
          range: {
            selected,
            cutoff: 3,
            cutoffAtMs: 7_242_000,
            targetLanguage: "id",
            omitted: true,
            uncertain: true,
          },
          quote: "hold off",
          claims: [
            {
              kind: "stated",
              text: "Pembicara bertanya.",
              citations: [{ id: "selected", revision: 1 }],
            },
          ],
          evidence: [{ id: "selected", revision: 1 }],
        },
      },
    },
  );
  const narrow = render(state, { columns: 48, rows: 8, lines: [] }).lines.join("\n");
  expect(narrow).toContain("as of +120:42");
  expect(narrow).toContain("omitted");
  expect(narrow).toContain("uncertain");
  expect(narrow).toContain("newer");
  const wide = render(state, { columns: 100, rows: 24, lines: [] }).lines.join("\n");
  expect(wide).toContain("+120:42");
  expect(wide).toContain("context omitted");
  expect(wide).toContain("uncertain");
  expect(wide).toContain("newer");
});

const explainView = {
  status: "ready" as const,
  range: {
    selected: { id: "selected", revision: 1, sequence: 3, atMs: 3000 },
    cutoff: 3,
    cutoffAtMs: 3000,
    targetLanguage: "id",
    omitted: false,
    uncertain: false,
  },
  quote: "hold off",
  claims: [
    {
      kind: "stated" as const,
      text: "Pembicara bertanya.",
      citations: [{ id: "selected", revision: 1 }],
    },
  ],
  evidence: [{ id: "selected", revision: 1 }],
};

test("offers the mark action for an eligible History selection", async () => {
  const actions = vi.fn();
  const viewport = { columns: 100, rows: 24 };
  const ui = renderInteractive(
    createTerminalFrame(
      makeState(makeSnapshot([row("selected", "Turn seven", { state: "unavailable" })]), {
        selectedId: "selected",
      }),
      viewport,
      actions,
    ),
  );
  try {
    ui.stdin.write("m\u001b[B");
    await vi.waitFor(() => expect(actions.mock.calls).toEqual([["mark"], ["down"]]));
  } finally {
    ui.unmount();
  }
});

test("withholds the mark action while an Understand citation is inspected", async () => {
  const actions = vi.fn();
  const viewport = { columns: 100, rows: 24 };
  const ui = renderInteractive(
    createTerminalFrame(
      makeState(makeSnapshot([row("selected", "Turn seven", { state: "unavailable" })]), {
        selectedId: "selected",
        understand: {
          source: explainView.range.selected,
          citation: 0,
          view: explainView,
        },
      }),
      viewport,
      actions,
    ),
  );
  try {
    ui.stdin.write("m\u001b[B");
    await vi.waitFor(() => expect(actions.mock.calls).toEqual([["down"]]));
  } finally {
    ui.unmount();
  }
});

function firstBodyLine(lines: readonly string[], header: string): string | undefined {
  const index = lines.findIndex((line) => line.includes(header));
  return lines[index + 1]?.trim();
}

const constrained = { columns: 48, rows: 8, lines: [] };
const notices = [{ compact: "Disclosure · full text on exit", full: "Synthetic disclosure" }];

test("shows the first explanation claim on the first 48 × 8 frame with every qualifier", () => {
  const selected = { id: "selected", revision: 1, sequence: 3, atMs: 3000 };
  const state = makeState(
    makeSnapshot([row("selected", "Could we hold off?", { state: "unavailable" }, true, 3000)], {
      highestEvictedFinalSequence: 9,
    }),
    {
      notices,
      understand: {
        source: selected,
        citation: undefined,
        view: {
          ...explainView,
          range: { ...explainView.range, omitted: true, uncertain: true },
          claims: [
            ...explainView.claims,
            {
              kind: "unknown",
              text: "Belum ada keputusan.",
              citations: [{ id: "selected", revision: 1 }],
            },
          ],
        },
      },
    },
  );
  const lines = render(state, constrained).lines;
  const header = lines.find((line) => line.includes("as of +0:03")) ?? "";
  expect(header).toContain("omitted");
  expect(header).toContain("uncertain");
  expect(header).toContain("newer");
  expect(firstBodyLine(lines, "as of +0:03")).toBe("Dinyatakan · Pembicara bertanya.");
  const common = makeState(
    makeSnapshot([row("selected", "Could we hold off?", { state: "unavailable" }, true, 3000)]),
    { notices, understand: { source: selected, citation: undefined, view: explainView } },
  );
  const commonLines = render(common, constrained).lines;
  expect(commonLines.find((line) => line.includes("as of +0:03"))?.trim()).toBe(
    "as of +0:03 · “hold off”",
  );
  expect(firstBodyLine(commonLines, "as of +0:03")).toBe("Dinyatakan · Pembicara bertanya.");
  const wide = render(state, { columns: 100, rows: 24, lines: [] }).lines.join("\n");
  expect(wide).toContain("hold off");
  expect(wide).toContain("Belum diketahui · Belum ada keputusan.");
});

const question = { id: "question", revision: 1, sequence: 4, atMs: 4000 };
const respondReady = {
  status: "ready" as const,
  selected: question,
  cutoff: 4,
  gaps: 0,
  evidence: [{ id: "question", revision: 1 }],
  omitted: true,
  uncertain: false,
  explanation: "Senin tidak memungkinkan. Selasa hanya jika uji staging lulus.",
  citations: [{ id: "question", revision: 1 }],
};

function respondState(view: RespondView): TerminalState {
  return makeState(
    makeSnapshot([
      row(
        "question",
        "Could the pilot still start on Monday after the review?",
        { state: "unavailable" },
        true,
        4000,
      ),
    ]),
    { notices, respond: { view, citation: undefined } },
  );
}

test("shows the suggested reply on the first 48 × 8 frame", () => {
  const lines = render(
    respondState({
      ...respondReady,
      outcome: "grounded",
      reply: "No. Tuesday only if staging passes.",
    }),
    constrained,
  ).lines;
  expect(lines.join("\n")).toContain("terbatas");
  expect(firstBodyLine(lines, "Jawaban berbasis bukti")).toMatch(
    /^Saran \(EN\) · No\. Tuesday only if staging/,
  );
});

test("shows the needs-input instruction on the first 48 × 8 frame without a reply", () => {
  const lines = render(
    respondState({ ...respondReady, outcome: "needs-user-input" }),
    constrained,
  ).lines;
  expect(firstBodyLine(lines, "Perlu masukan Anda")).toMatch(/^Senin tidak memungkinkan\./);
  expect(lines.join("\n")).not.toContain("Saran (EN)");
});

type CatchUpRange = Extract<CatchUpView, { status: "ready" }>["range"];

function coverageState(range: Partial<CatchUpRange>, snapshot = makeSnapshot([])): TerminalState {
  const anchor = { id: "first", revision: 1, sequence: 0, atMs: 61_000 };
  return makeState(snapshot, {
    catchUp: {
      anchor,
      selected: 0,
      citation: undefined,
      view: {
        status: "ready",
        evidence: [{ id: "decision", revision: 2 }],
        range: {
          anchor,
          cutoff: { id: "decision", revision: 2, sequence: 3, atMs: 125_000 },
          coveredFrom: 62_000,
          targetLanguage: "en",
          anchorAvailable: true,
          partial: false,
          uncertain: false,
          ...range,
        },
        claims: [
          {
            section: "changes",
            text: "Friday was cancelled.",
            citations: [{ id: "decision", revision: 2 }],
          },
        ],
      },
    },
  });
}

function coverageLine(state: TerminalState, viewport: View): string | undefined {
  return render(state, viewport)
    .lines.find((line) => line.includes("covers"))
    ?.trim();
}

test("states Catch Up coverage in words and keeps qualifiers ahead of the times", () => {
  const wide = { columns: 100, rows: 24, lines: [] };
  expect(coverageLine(coverageState({}), wide)).toBe("covers +1:02–+2:05 since mark +1:01");
  expect(coverageLine(coverageState({}), constrained)).toBe("covers +1:02–+2:05");
  const newer = makeSnapshot([], { highestEvictedFinalSequence: 4, gaps: 1 });
  expect(coverageLine(coverageState({ partial: true }, newer), wide)).toBe(
    "partial · gaps? · newer speech · covers +1:02–+2:05 since mark +1:01",
  );
  expect(coverageLine(coverageState({ anchorAvailable: false }, newer), constrained)).toBe(
    "mark lost · gaps? · newer · covers +1:02–+2:05",
  );
  expect(render(coverageState({}), wide).lines.join("\n")).not.toContain("range ·");
});
