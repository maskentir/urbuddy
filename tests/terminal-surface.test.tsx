import type { Caption, CaptionSnapshot } from "@modules/session/captions";
import { TerminalSurface, type TerminalState } from "@presentation/terminal";
import { renderToString } from "ink";
import { describe, expect, test, vi } from "vitest";

function row(id: string, text: string, translation: Caption["translation"], final = true): Caption {
  return { id, revision: 1, text, final, atMs: 1, translation };
}

function makeState(snapshot: CaptionSnapshot, extra: Partial<TerminalState> = {}): TerminalState {
  return {
    snapshot,
    selectedId: undefined,
    original: false,
    diagnostics: false,
    expired: false,
    ...extra,
  };
}

function makeSnapshot(
  rows: readonly Caption[],
  extra: Partial<CaptionSnapshot> = {},
): CaptionSnapshot {
  return { rows, gaps: 0, dropped: 0, status: "running", ...extra };
}

describe("production terminal surface", () => {
  test("keeps source visible until a committed translation exists", () => {
    const output = renderToString(
      <TerminalSurface
        state={makeState(
          makeSnapshot([
            row("one", "Ready", { state: "committed", text: "Siap", uncertain: false }),
            row("two", "Processing", { state: "pending" }, false),
            row("three", "Failed source", { state: "failed", reason: "provider unavailable" }),
            row("four", "Old source", { state: "superseded" }),
            row("unavailable", "Untranslated source", { state: "unavailable" }),
            row("five", "Maybe", { state: "provisional", text: "Mungkin", uncertain: true }),
          ]),
        )}
        onAction={vi.fn()}
      />,
    );
    expect(output).toContain("Siap");
    expect(output).toContain("Processing …");
    expect(output).toContain("translation failed · Failed source");
    expect(output).toContain("translation superseded · Old source");
    expect(output).toContain("translation unavailable · Untranslated source");
    expect(output).toContain("provisional · coverage uncertain · Mungkin");
    expect(output).not.toContain("Ready");
  });

  test("renders diagnostics, gaps, and expired history honestly", () => {
    const output = renderToString(
      <TerminalSurface
        state={makeState(
          makeSnapshot([], {
            gaps: 2,
            dropped: 3,
            lastGap: "reconnect",
            status: "failed",
            detail: "Muse disconnected",
          }),
          { diagnostics: true, expired: true },
        )}
        onAction={vi.fn()}
      />,
    );
    expect(output).toContain("2 source gaps");
    expect(output).toContain("3 history rows expired");
    expect(output).toContain("reconnect");
    expect(output).toContain("Muse disconnected");
    expect(output).toContain("history item expired");
  });

  test("wraps selected text rather than shortening it to a compact row", () => {
    const source =
      "Do not release the shipment unless the inspector signs. ".repeat(4) +
      "Hold 19 crates at gate Ω.";
    const translation =
      "Jangan lepaskan kiriman kecuali pemeriksa sudah menandatangani. ".repeat(4) +
      "Tahan 19 peti di gerbang Ω.";
    const snapshot = makeSnapshot([
      row("selected", source, { state: "committed", text: translation, uncertain: true }),
    ]);
    for (const [original, tail] of [
      [true, "Hold 19 crates at gate Ω."],
      [false, "Tahan 19 peti di gerbang Ω."],
    ] as const) {
      const output = renderToString(
        <TerminalSurface
          state={makeState(snapshot, { selectedId: "selected", original })}
          onAction={vi.fn()}
        />,
        { columns: 40 },
      );
      expect(output.replace(/\s+/g, " ")).toContain(tail);
      expect(output).toContain("coverage uncertain");
    }
  });

  test("keeps translation status visible ahead of long captions in a narrow terminal", () => {
    const long = "Long source text. ".repeat(20);
    const output = renderToString(
      <TerminalSurface
        state={makeState(
          makeSnapshot([
            row("pending", long, { state: "pending" }),
            row("failed", long, { state: "failed", reason: "provider-failed" }),
            row("unavailable", long, { state: "unavailable" }),
            row("superseded", long, { state: "superseded" }),
            row("uncertain", long, { state: "committed", text: long, uncertain: true }),
          ]),
        )}
        onAction={vi.fn()}
      />,
      { columns: 32 },
    );
    for (const status of [
      "translation pending",
      "translation failed",
      "translation unavailable",
      "translation superseded",
      "coverage uncertain",
    ]) {
      expect(output).toContain(status);
    }
  });

  test("uses a selected history window instead of the live tail", () => {
    const rows = Array.from({ length: 80 }, (_, index) =>
      row(`${index}`, `Source ${index}`, { state: "pending" }),
    );
    const output = renderToString(
      <TerminalSurface
        state={makeState(makeSnapshot(rows), { selectedId: "10" })}
        onAction={vi.fn()}
      />,
    );
    expect(output).toContain("Source 10");
    expect(output).not.toContain("Source 79");
  });
});
