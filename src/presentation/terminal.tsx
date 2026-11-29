import { Writable } from "node:stream";

import type { CaptionSnapshot } from "@modules/session/captions";
import { render } from "ink";
import type { JSX } from "react";

import {
  createCaptionRowMeasure,
  createTerminalFrame,
  type TerminalAction,
  type TerminalState,
} from "./terminal-surface.js";

export type { Disclosure, TerminalState } from "./terminal-surface.js";

export interface TerminalHandle {
  update(snapshot: CaptionSnapshot): void;
  close(): Promise<void>;
}

export function openTerminal(
  initial: TerminalState,
  stop: () => void,
  cancel: () => void,
): TerminalHandle {
  let state = initial;
  let closed = false;
  const measureCaption = createCaptionRowMeasure();

  const onAction = (action: TerminalAction): void => {
    if (action === "stop") stop();
    if (action === "cancel") cancel();
    if (action === "live")
      state = { ...state, history: false, selectedId: undefined, expired: false };
    if (action === "original") state = { ...state, original: !state.original };
    if (action === "diagnostics") state = { ...state, diagnostics: !state.diagnostics };
    if (action === "history")
      state = {
        ...state,
        history: true,
        selectedId: state.expired
          ? state.snapshot.rows.at(-1)?.id
          : (state.selectedId ?? state.snapshot.rows.at(-1)?.id),
        expired: false,
      };
    if (action === "up" || action === "down") {
      const rows = state.snapshot.rows;
      if (rows.length > 0) {
        const current =
          state.selectedId === undefined || state.expired
            ? action === "up"
              ? rows.length
              : -1
            : rows.findIndex((row) => row.id === state.selectedId);
        const next = Math.max(0, Math.min(rows.length - 1, current + (action === "up" ? -1 : 1)));
        state = { ...state, history: true, selectedId: rows[next]?.id, expired: false };
      }
    }
    repaint();
  };

  const frame = (): JSX.Element =>
    createTerminalFrame(
      state,
      { columns: process.stdout.columns ?? 0, rows: process.stdout.rows ?? 0 },
      onAction,
      measureCaption,
    );
  const enterAlternateScreen = Buffer.from("\u001b[?1049h");
  const homeAndErase = "\u001b[H\u001b[J";
  const enterAtOrigin = Buffer.concat([enterAlternateScreen, Buffer.from(homeAndErase)]);
  const stdout = new Writable({
    write(chunk: Buffer, encoding, callback) {
      process.stdout.write(
        chunk.equals(enterAlternateScreen) ? enterAtOrigin : chunk,
        encoding,
        callback,
      );
    },
  });
  Object.defineProperties(stdout, {
    isTTY: { get: () => process.stdout.isTTY },
    columns: { get: () => process.stdout.columns },
    rows: { get: () => process.stdout.rows },
  });
  const instance = render(frame(), {
    stdout,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: true,
    alternateScreen: true,
  });
  const repaint = (): void => instance.rerender(frame());
  const resize = (): void => {
    instance.clear();
    stdout.write(homeAndErase);
    repaint();
  };
  process.stdout.on("resize", resize);
  return {
    update(snapshot): void {
      const selectedId = state.history ? (state.selectedId ?? snapshot.rows.at(-1)?.id) : undefined;
      const expired =
        selectedId !== undefined && !snapshot.rows.some((row) => row.id === selectedId);
      state = { ...state, snapshot, selectedId, expired };
      repaint();
    },
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      process.stdout.off("resize", resize);
      instance.unmount();
      await instance.waitUntilExit();
    },
  };
}
