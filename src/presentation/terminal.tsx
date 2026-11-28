import type { Caption, CaptionSnapshot } from "@modules/session/captions";
import { stripFormatting } from "@platform/output";
import { Box, Text, measureElement, render, useInput, useWindowSize } from "ink";
import { useLayoutEffect, useRef, useState, type JSX } from "react";

export interface TerminalState {
  readonly snapshot: CaptionSnapshot;
  readonly selectedId: string | undefined;
  readonly original: boolean;
  readonly diagnostics: boolean;
  readonly expired: boolean;
}

export interface TerminalHandle {
  update(snapshot: CaptionSnapshot): void;
  close(): Promise<void>;
}

function captionText(text: string): string {
  return stripFormatting(text.replace(/[\t\r\n]+/g, " "));
}

function translationStatus(row: Caption): string {
  switch (row.translation.state) {
    case "committed":
      return row.translation.uncertain ? "coverage uncertain" : "";
    case "provisional":
      return row.translation.uncertain ? "provisional · coverage uncertain" : "provisional";
    default:
      return row.final || row.translation.state === "superseded"
        ? `translation ${row.translation.state}`
        : "";
  }
}

function captionTrack(row: Caption, original: boolean): { label: string; text: string } {
  if (
    !original &&
    (row.translation.state === "committed" || row.translation.state === "provisional")
  ) {
    return { label: "translation", text: captionText(row.translation.text) };
  }
  return { label: "original", text: captionText(row.text) };
}

function rowText(row: Caption, original: boolean): string {
  const { label, text } = captionTrack(row, original);
  const status = translationStatus(row);
  const source = original && label === "original" ? `original: ${text}` : text;
  return `${status === "" ? "" : `${status} · `}${source}${row.final ? "" : " …"}`;
}

function HistoryCaption({
  row,
  label,
  text,
  width,
  height,
}: {
  readonly row: Caption;
  readonly label: string;
  readonly text: string;
  readonly width: number;
  readonly height: number;
}): JSX.Element {
  const content = useRef<Parameters<typeof measureElement>[0]>(null);
  const [lineCount, setLineCount] = useState(1);
  const [offset, setOffset] = useState(0);
  const lastOffset = Math.max(0, lineCount - height);
  const first = Math.min(offset, lastOffset);
  useLayoutEffect(() => {
    if (content.current === null) return;
    const lines = Math.max(1, measureElement(content.current).height);
    setLineCount(lines);
    setOffset((previous) => Math.min(previous, Math.max(0, lines - height)));
  }, [text, width, height]);
  useInput(
    (_input, key) => {
      const step = Math.max(1, height - 1);
      if (key.pageUp) setOffset((previous) => Math.max(0, previous - step));
      if (key.pageDown) setOffset((previous) => Math.min(lastOffset, previous + step));
    },
    { isActive: process.stdin.isTTY === true },
  );

  const status = translationStatus(row);
  const reason =
    row.translation.state === "failed" ? `: ${captionText(row.translation.reason)}` : "";
  return (
    <>
      <Text bold wrap="truncate-end">
        {status === "" ? label : `${status} · ${label}${reason}`}
      </Text>
      <Box width={width} height={height} flexDirection="column" flexShrink={0} overflow="hidden">
        <Box width={width} flexShrink={0} ref={content} contentOffsetY={first}>
          <Text>{text}</Text>
        </Box>
      </Box>
      <Text dimColor wrap="truncate-end">
        Lines {first + 1}-{Math.min(lineCount, first + height)}/{lineCount}
      </Text>
    </>
  );
}

function statusText(snapshot: CaptionSnapshot): string {
  const detail =
    snapshot.status === "failed" && snapshot.detail !== undefined
      ? ` — ${captionText(snapshot.detail)}`
      : "";
  return `${snapshot.status}${detail}`;
}

export function TerminalSurface({
  state,
  onAction,
}: {
  readonly state: TerminalState;
  readonly onAction: (action: string) => void;
}): JSX.Element {
  const { columns, rows: terminalRows } = useWindowSize();
  useInput(
    (input, key) => {
      const letter = input.toLowerCase();
      if (key.ctrl && letter === "c") {
        onAction("cancel");
      } else if (letter === "q") {
        onAction("stop");
      } else if (key.escape) {
        onAction("live");
      } else if (letter === "o") {
        onAction("original");
      } else if (letter === "d") {
        onAction("diagnostics");
      } else if (letter === "h") {
        onAction("history");
      } else if (key.upArrow) {
        onAction("up");
      } else if (key.downArrow) {
        onAction("down");
      }
    },
    { isActive: process.stdin.isTTY === true },
  );

  const rows = state.snapshot.rows;
  const selectedIndex =
    state.selectedId === undefined ? -1 : rows.findIndex((row) => row.id === state.selectedId);
  const compact = columns < 64 || terminalRows < 12;
  const title = state.selectedId === undefined ? "Live" : "History";
  const selected = rows[selectedIndex];
  const track = selected === undefined ? undefined : captionTrack(selected, state.original);
  const diagnosticRows = state.diagnostics
    ? 1 + Number(state.snapshot.lastGap !== undefined) + Number(state.snapshot.detail !== undefined)
    : 0;
  const available = terminalRows - 3 - diagnosticRows - Number(state.expired);
  const visible = rows.slice(-Math.max(1, Math.min(20, available)));
  const exitLabel = state.snapshot.status === "completed" ? "q exit" : "q stop";

  return (
    <Box flexDirection="column" width={Math.max(1, columns)}>
      <Text bold wrap="truncate-end">
        urbuddy · {title} · experimental
      </Text>
      <Text color={state.snapshot.status === "failed" ? "red" : "cyan"} wrap="truncate-end">
        {statusText(state.snapshot)}
        {state.snapshot.status === "completed" ? " review" : ""} · {state.snapshot.gaps} gap
        {state.snapshot.gaps === 1 ? "" : "s"}
      </Text>
      {state.expired ? <Text color="yellow">history item expired</Text> : undefined}
      {selected !== undefined && track !== undefined ? (
        <HistoryCaption
          key={`${selected.id}:${track.label}`}
          row={selected}
          label={track.label}
          text={track.text}
          width={Math.max(1, columns)}
          height={Math.max(1, available - 2)}
        />
      ) : visible.length === 0 ? (
        <Text dimColor>No transcript yet.</Text>
      ) : (
        visible.map((row) => (
          <Text key={row.id} wrap="truncate-end">
            {rowText(row, state.original)}
          </Text>
        ))
      )}
      {state.diagnostics ? (
        <Box flexDirection="column">
          <Text dimColor wrap="truncate-end">
            {state.snapshot.gaps} source gap{state.snapshot.gaps === 1 ? "" : "s"} ·{" "}
            {state.snapshot.dropped} history rows expired
          </Text>
          {state.snapshot.lastGap === undefined ? undefined : (
            <Text dimColor wrap="truncate-end">
              {captionText(state.snapshot.lastGap)}
            </Text>
          )}
          {state.snapshot.detail === undefined ? undefined : (
            <Text dimColor wrap="truncate-end">
              {captionText(state.snapshot.detail)}
            </Text>
          )}
        </Box>
      ) : undefined}
      <Text dimColor wrap="truncate-end">
        {selected !== undefined
          ? compact
            ? `PgUp/PgDn · O text · Esc · ${exitLabel}`
            : `PgUp/PgDn scroll · ↑↓ history · O original · D diagnostics · Esc live · ${exitLabel}`
          : compact
            ? `h history · Esc live · ${exitLabel}`
            : `↑↓/h history · Esc live · O original · D diagnostics · ${exitLabel}`}
      </Text>
    </Box>
  );
}

export function openTerminal(
  initial: CaptionSnapshot,
  stop: () => void,
  cancel: () => void,
): TerminalHandle {
  let state: TerminalState = {
    snapshot: initial,
    selectedId: undefined,
    original: false,
    diagnostics: false,
    expired: false,
  };
  let closed = false;

  const onAction = (action: string): void => {
    if (action === "stop") stop();
    if (action === "cancel") cancel();
    if (action === "live") state = { ...state, selectedId: undefined, expired: false };
    if (action === "original") state = { ...state, original: !state.original };
    if (action === "diagnostics") state = { ...state, diagnostics: !state.diagnostics };
    if (action === "history")
      state = {
        ...state,
        selectedId: state.selectedId ?? state.snapshot.rows.at(-1)?.id,
        expired: false,
      };
    if (action === "up" || action === "down") {
      const rows = state.snapshot.rows;
      if (rows.length > 0) {
        const current =
          state.selectedId === undefined
            ? rows.length
            : rows.findIndex((row) => row.id === state.selectedId);
        const next = Math.max(0, Math.min(rows.length - 1, current + (action === "up" ? -1 : 1)));
        state = { ...state, selectedId: rows[next]?.id, expired: false };
      }
    }
    instance.rerender(<TerminalSurface state={state} onAction={onAction} />);
  };

  const instance = render(<TerminalSurface state={state} onAction={onAction} />, {
    exitOnCtrlC: false,
    patchConsole: false,
  });
  return {
    update(snapshot): void {
      const expired =
        state.selectedId !== undefined && !snapshot.rows.some((row) => row.id === state.selectedId);
      state = { ...state, snapshot, expired };
      instance.rerender(<TerminalSurface state={state} onAction={onAction} />);
    },
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      instance.unmount();
      await instance.waitUntilExit();
    },
  };
}
