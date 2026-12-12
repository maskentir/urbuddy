import { Writable } from "node:stream";

import type { CaptionSnapshot } from "@modules/session/captions";
import {
  catchUpPosition,
  catchUpSource,
  retainCatchUp,
  type CatchUpSession,
} from "@modules/session/catch-up";
import { respondCitations, retainRespond, type RespondSession } from "@modules/session/respond";
import {
  retainUnderstand,
  understandCitations,
  type UnderstandSession,
} from "@modules/session/understand";
import { render } from "ink";
import type { JSX } from "react";

import {
  findHistoryMatches,
  historySearchText,
  navigateHistoryMatches,
} from "./terminal-history-search.js";
import {
  canMarkLastUnderstood,
  createCaptionRowMeasure,
  createTerminalFrame,
  type TerminalAction,
  type TerminalCatchUp,
  type TerminalState,
  type TerminalRespond,
  type TerminalUnderstand,
} from "./terminal-surface.js";

const searchGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export type { Disclosure, TerminalState } from "./terminal-surface.js";

export interface TerminalHandle {
  update(snapshot: CaptionSnapshot): void;
  close(): Promise<void>;
}

export function openTerminal(
  initial: TerminalState,
  stop: () => void,
  cancel: () => void,
  catchUp?: CatchUpSession,
  understand?: UnderstandSession,
  respond?: RespondSession,
  finish?: () => void,
): TerminalHandle {
  let state: TerminalState = {
    ...initial,
    ...(finish === undefined ? {} : { liveCapture: true }),
    ...(respond === undefined ? {} : { respond: { view: undefined, citation: undefined } }),
    ...(catchUp === undefined
      ? {}
      : { catchUp: { anchor: undefined, view: undefined, selected: 0, citation: undefined } }),
    ...(understand === undefined
      ? {}
      : { understand: { view: undefined, source: undefined, citation: undefined } }),
  };
  let closed = false;
  const measureCaption = createCaptionRowMeasure();

  const setCatchUp = (next: TerminalCatchUp): void => {
    const claim = next.view?.status === "ready" ? next.view.claims[next.selected] : undefined;
    const citation = next.citation === undefined ? undefined : claim?.citations[next.citation];
    const row = citation === undefined ? undefined : catchUpSource(state.snapshot, citation);
    state = {
      ...state,
      catchUp: row === undefined ? { ...next, citation: undefined } : next,
      history: row !== undefined,
      selectedId: row?.id,
      expired: false,
    };
  };

  const onCatchUp = (action: TerminalAction): boolean => {
    const current = state.catchUp;
    if (catchUp === undefined || current === undefined) return false;
    switch (action) {
      case "mark": {
        if (!canMarkLastUnderstood(state)) return true;
        const row = state.snapshot.rows.find((item) => item.id === state.selectedId);
        const anchor = row === undefined ? undefined : catchUpPosition(row);
        if (anchor !== undefined) state = { ...state, catchUp: { ...current, anchor } };
        return true;
      }
      case "catch-up": {
        if (current.citation !== undefined) {
          setCatchUp({ ...current, citation: undefined });
        } else {
          const view =
            current.anchor === undefined
              ? ({ status: "unavailable", reason: "H history · M mark last understood" } as const)
              : catchUp.request(current.anchor, (view) => {
                  if (closed) return;
                  setCatchUp({ ...current, view, selected: 0, citation: undefined });
                  repaint();
                });
          setCatchUp({ ...current, view, selected: 0, citation: undefined });
        }
        return true;
      }
      case "citation":
        if (current.citation === undefined && current.view?.status === "ready") {
          setCatchUp({ ...current, citation: 0 });
        }
        return true;
      case "up":
      case "down": {
        if (current.view?.status !== "ready") return current.view !== undefined;
        const delta = action === "up" ? -1 : 1;
        if (current.citation === undefined) {
          const selected = Math.max(
            0,
            Math.min(current.view.claims.length - 1, current.selected + delta),
          );
          setCatchUp({ ...current, selected });
        } else {
          const count = current.view.claims[current.selected]?.citations.length ?? 0;
          const citation = Math.max(0, Math.min(count - 1, current.citation + delta));
          setCatchUp({ ...current, citation });
        }
        return true;
      }
      case "original":
        return current.citation !== undefined;
      case "history":
      case "live":
        if (current.view !== undefined) {
          catchUp.cancel();
          setCatchUp({ ...current, view: undefined, citation: undefined });
        }
        return false;
      default:
        return false;
    }
  };

  const setUnderstand = (next: TerminalUnderstand): void => {
    const citation =
      next.view?.status === "ready" && next.citation !== undefined
        ? understandCitations(next.view)[next.citation]
        : undefined;
    const row = citation === undefined ? undefined : catchUpSource(state.snapshot, citation);
    state = {
      ...state,
      understand: row === undefined ? { ...next, citation: undefined } : next,
      history: row !== undefined,
      selectedId: row?.id,
      expired: false,
    };
  };

  const onUnderstand = (action: TerminalAction): boolean => {
    const current = state.understand;
    if (!understand || !current) return false;
    if (action === "understand") {
      if (current.citation !== undefined) {
        setUnderstand({ ...current, citation: undefined });
        return true;
      }
      const selected = state.snapshot.rows.find((row) => row.id === state.selectedId);
      const source =
        current.source ?? (selected === undefined ? undefined : catchUpPosition(selected));
      if (!source) return true;
      const recap = state.catchUp;
      if (recap?.view !== undefined) {
        catchUp?.cancel();
        state = { ...state, catchUp: { ...recap, view: undefined, citation: undefined } };
      }
      const view = understand.request(source, (view) => {
        if (closed) return;
        setUnderstand({ source, view, citation: undefined });
        repaint();
      });
      setUnderstand({ source, view, citation: undefined });
      return true;
    }
    if (current.view === undefined) return false;
    if (
      action === "live" ||
      action === "history" ||
      (action === "catch-up" && catchUp !== undefined)
    ) {
      understand.cancel();
      setUnderstand({ source: undefined, view: undefined, citation: undefined });
      return false;
    }
    if (
      action === "citation" &&
      current.view.status === "ready" &&
      current.citation === undefined
    ) {
      setUnderstand({ ...current, citation: 0 });
      return true;
    }
    if (action === "up" || action === "down") {
      if (current.view.status === "ready" && current.citation !== undefined) {
        const maximum = understandCitations(current.view).length - 1;
        setUnderstand({
          ...current,
          citation: Math.max(0, Math.min(maximum, current.citation + (action === "up" ? -1 : 1))),
        });
      }
      return true;
    }
    return action === "original" && current.citation !== undefined;
  };

  const setRespond = (next: TerminalRespond): void => {
    const reference =
      next.view === undefined || next.citation === undefined
        ? undefined
        : respondCitations(next.view)[next.citation];
    const row = reference === undefined ? undefined : catchUpSource(state.snapshot, reference);
    state = {
      ...state,
      respond: row ? next : { ...next, citation: undefined },
      history: row !== undefined,
      selectedId: row?.id,
      expired: false,
    };
  };

  const onRespond = (action: TerminalAction): boolean => {
    const current = state.respond;
    if (respond === undefined || current === undefined) return false;
    if (action === "respond") {
      if (current.citation !== undefined) {
        setRespond({ ...current, citation: undefined });
        return true;
      }
      if (
        state.catchUp?.view !== undefined ||
        state.catchUp?.citation !== undefined ||
        state.understand?.view !== undefined ||
        state.understand?.citation !== undefined
      )
        return true;
      const row = state.history
        ? state.snapshot.rows.find((item) => item.id === state.selectedId)
        : undefined;
      const selected = current.view?.selected ?? (row && catchUpPosition(row));
      if (selected === undefined) return true;
      const view = respond.request(selected, (view) => {
        if (closed) return;
        setRespond({ view, citation: undefined });
        repaint();
      });
      setRespond({ view, citation: undefined });
      return true;
    }
    if (current.view === undefined) return false;
    switch (action) {
      case "live":
      case "history": {
        respond.cancel();
        const question = catchUpSource(state.snapshot, current.view.selected);
        setRespond({ view: undefined, citation: undefined });
        if (action === "live") return false;
        state = {
          ...state,
          history: true,
          selectedId: question?.id ?? state.snapshot.rows.at(-1)?.id,
        };
        return true;
      }
      case "citation":
        if (current.citation === undefined && current.view.status !== "pending")
          setRespond({ ...current, citation: 0 });
        return true;
      case "up":
      case "down":
        if (current.citation !== undefined) {
          const maximum = respondCitations(current.view).length - 1;
          setRespond({
            ...current,
            citation: Math.max(0, Math.min(maximum, current.citation + (action === "up" ? -1 : 1))),
          });
        }
        return true;
      case "mark":
      case "original":
      case "catch-up":
      case "understand":
        return true;
      default:
        return false;
    }
  };

  const onHistorySearch = (action: TerminalAction): boolean => {
    const search = state.historySearch;
    if (action === "history-search") {
      const previous = search?.status === "ready" ? search : undefined;
      state = { ...state, historySearch: { query: "", status: "editing", previous } };
      return true;
    }
    if (search === undefined) return false;
    switch (action) {
      case "history-search-cancel": {
        if (search.status === "ready") return false;
        state = { ...state, historySearch: search.previous };
        return true;
      }
      case "history-search-older":
      case "history-search-newer":
      case "history-search-submit": {
        const submitting = action === "history-search-submit";
        if (submitting === (search.status === "ready")) return false;
        const matches =
          search.status === "ready"
            ? search.matches
            : findHistoryMatches(state.snapshot.rows, search.query);
        const selectedIndex = submitting
          ? -1
          : state.snapshot.rows.findIndex((row) => row.id === state.selectedId);
        const direction = action === "history-search-newer" ? "newer" : "older";
        const match = navigateHistoryMatches(matches, selectedIndex, direction);
        state =
          match === undefined
            ? { ...state, historySearch: { ...search, status: "no-match" } }
            : {
                ...state,
                selectedId: match.id,
                original: match.original,
                expired: false,
                historySearch: { query: search.query, status: "ready", matches },
              };
        return true;
      }
      case "history-search-backspace": {
        const last = Array.from(searchGraphemes.segment(search.query)).at(-1);
        state = {
          ...state,
          historySearch: {
            ...search,
            query: search.query.slice(0, last?.index ?? 0),
            status: "editing",
          },
        };
        return true;
      }
      default:
        if (typeof action !== "object") return false;
        const query = Array.from(search.query + historySearchText(action.text))
          .slice(0, 120)
          .join("");
        state = { ...state, historySearch: { ...search, query, status: "editing" } };
        return true;
    }
  };

  const onAction = (action: TerminalAction): void => {
    if (onHistorySearch(action) || onRespond(action) || onUnderstand(action) || onCatchUp(action)) {
      repaint();
      return;
    }
    if (
      action === "mark" ||
      action === "catch-up" ||
      action === "citation" ||
      action === "understand" ||
      action === "respond"
    )
      return;
    if (action === "stop") stop();
    if (action === "cancel") cancel();
    if (action === "finish") finish?.();
    if (action === "live")
      state = {
        ...state,
        history: false,
        selectedId: undefined,
        expired: false,
        historySearch: undefined,
      };
    if (action === "original") state = { ...state, original: !state.original };
    if (action === "diagnostics") {
      state =
        state.liveCapture === true && state.snapshot.status === "completed"
          ? { ...state, diagnostics: false, reviewDiagnostics: state.reviewDiagnostics !== true }
          : { ...state, diagnostics: !state.diagnostics };
    }
    if (action === "history")
      state = {
        ...state,
        history: true,
        selectedId: state.expired
          ? state.snapshot.rows.at(-1)?.id
          : (state.selectedId ?? state.snapshot.rows.at(-1)?.id),
        expired: false,
      };
    if (action === "first-caption" || action === "last-caption") {
      const selected = state.snapshot.rows.at(action === "first-caption" ? 0 : -1);
      if (selected !== undefined) {
        state = { ...state, selectedId: selected.id, expired: false };
      }
    }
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
      const current = state.catchUp;
      if (current?.view?.status === "ready") {
        const before = current.view.claims[current.selected];
        const view = retainCatchUp(current.view, snapshot);
        if (view !== current.view) {
          const index =
            view.status === "ready" && before !== undefined ? view.claims.indexOf(before) : -1;
          setCatchUp({
            ...current,
            view,
            selected: Math.max(0, index),
            citation: index < 0 ? undefined : current.citation,
          });
        }
      }
      const explanation = state.understand;
      if (explanation?.view !== undefined) {
        const view = retainUnderstand(explanation.view, snapshot);
        if (view !== explanation.view) setUnderstand({ ...explanation, view, citation: undefined });
      }
      const response = state.respond;
      if (response?.view !== undefined) {
        const view = retainRespond(response.view, snapshot);
        if (view !== response.view) setRespond({ view, citation: undefined });
      }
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
