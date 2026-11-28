import type { Caption, CaptionSnapshot } from "@modules/session/captions";
import { stripFormatting } from "@platform/output";
import { Box, Text, measureElement, render, useInput, useWindowSize } from "ink";
import { useLayoutEffect, useRef, useState, type JSX } from "react";

const MINT = "#7EE2C0";
const CYAN = "#74C7EC";
const AMBER = "#DFA43A";
const RED = "#E2686F";
const MAX_COLUMN = 96;
const GUTTER = 8;

interface TerminalTranslation {
  readonly source: string;
  readonly target: string;
}

export interface TerminalState {
  readonly snapshot: CaptionSnapshot;
  readonly selectedId: string | undefined;
  readonly original: boolean;
  readonly diagnostics: boolean;
  readonly expired: boolean;
  readonly notices: readonly string[];
  readonly translation: TerminalTranslation | undefined;
}

export interface TerminalHandle {
  update(snapshot: CaptionSnapshot): void;
  close(): Promise<void>;
}

export interface Viewport {
  readonly columns: number;
  readonly rows: number;
}

interface Marker {
  readonly label: string;
  readonly color: string;
}

const WIDE_RANGES: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa000, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f300, 0x1f64f],
  [0x1f900, 0x1f9ff],
  [0x20000, 0x3fffd],
];

function charWidth(code: number): number {
  if (code === 0x200d) return 0;
  if (code >= 0x0300 && code <= 0x036f) return 0;
  if (code >= 0xfe00 && code <= 0xfe0f) return 0;
  for (const [start, end] of WIDE_RANGES) {
    if (code >= start && code <= end) return 2;
  }
  return 1;
}

export function displayWidth(text: string): number {
  let width = 0;
  for (const character of text) {
    width += charWidth(character.codePointAt(0) ?? 0);
  }
  return width;
}

/**
 * [correctness] The line count of the greedy wrap with hard breaks that Ink
 * applies to a text node. The viewport budget depends on this matching the
 * rendered height, so the wrap is mirrored instead of estimated.
 */
function wrappedLines(text: string, columns: number): number {
  if (columns <= 0) return 1;
  const normalized = text.normalize("NFC");
  const words = normalized.split(" ");
  let rows = 1;
  let rowLength = 0;
  let first = true;
  for (const word of words) {
    const width = displayWidth(word);
    if (first) {
      first = false;
    } else {
      if (rowLength >= columns) {
        rows += 1;
        rowLength = 0;
      }
      rowLength += 1;
    }
    if (width > columns) {
      const remaining = columns - rowLength;
      const breaksHere = 1 + Math.floor((width - remaining - 1) / columns);
      const breaksNext = Math.floor((width - 1) / columns);
      if (breaksNext < breaksHere) {
        rows += 1;
        rowLength = 0;
      }
      let visible = rowLength;
      let used = 0;
      for (const character of word) {
        const characterWidth = charWidth(character.codePointAt(0) ?? 0);
        if (characterWidth > 0 && visible > 0 && visible + characterWidth > columns) {
          rows += 1;
          visible = 0;
        }
        visible += characterWidth;
        used += 1;
        if (visible === columns && used < width) {
          rows += 1;
          visible = 0;
        }
      }
      rowLength = visible;
      continue;
    }
    if (rowLength + width > columns && rowLength > 0 && width > 0) {
      rows += 1;
      rowLength = 0;
    }
    rowLength += width;
  }
  return rows;
}

function captionText(text: string): string {
  return stripFormatting(text.replace(/[\t\r\n]+/g, " "));
}

function elapsed(atMs: number): string {
  const seconds = Math.max(0, Math.floor(atMs / 1000));
  const minutes = Math.floor(seconds / 60);
  return `+${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

function statusLabel(status: CaptionSnapshot["status"]): string {
  switch (status) {
    case "starting":
      return "starting";
    case "running":
      return "listening";
    case "settling":
      return "finishing";
    case "completed":
      return "completed review";
    case "stopped":
      return "stopped";
    case "failed":
      return "failed";
  }
}

function translationMarker(row: Caption): Marker | undefined {
  switch (row.translation.state) {
    case "committed":
      return row.translation.uncertain ? { label: "coverage uncertain", color: AMBER } : undefined;
    case "provisional":
      return {
        label: row.translation.uncertain ? "provisional · coverage uncertain" : "provisional",
        color: AMBER,
      };
    case "failed":
      return { label: `translation failed: ${captionText(row.translation.reason)}`, color: RED };
    case "superseded":
      return { label: "translation superseded", color: AMBER };
    case "pending":
      return row.final ? { label: "translation pending", color: AMBER } : undefined;
    case "unavailable":
      return row.final ? { label: "translation unavailable", color: AMBER } : undefined;
  }
}

function sessionCounters(snapshot: CaptionSnapshot): string[] {
  const counters: string[] = [];
  if (snapshot.gaps > 0) {
    counters.push(`${snapshot.gaps} gap${snapshot.gaps === 1 ? "" : "s"}`);
  }
  if (snapshot.dropped > 0) {
    counters.push(`${snapshot.dropped} expired`);
  }
  const failed = snapshot.rows.filter((row) => row.translation.state === "failed").length;
  if (failed > 0) {
    counters.push(`${failed} failed translation`);
  }
  const uncertain = snapshot.rows.filter(
    (row) => row.translation.state === "committed" && row.translation.uncertain,
  ).length;
  if (uncertain > 0) {
    counters.push(`${uncertain} coverage uncertain`);
  }
  const untranslated = snapshot.rows.filter(
    (row) =>
      row.final && (row.translation.state === "unavailable" || row.translation.state === "pending"),
  ).length;
  if (untranslated > 0) {
    counters.push(`${untranslated} untranslated`);
  }
  const superseded = snapshot.rows.filter((row) => row.translation.state === "superseded").length;
  if (superseded > 0) {
    counters.push(`${superseded} superseded`);
  }
  return counters;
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

function captionBody(row: Caption, original: boolean): { text: string; committed: boolean } {
  const committed =
    !original && (row.translation.state === "committed" || row.translation.state === "provisional");
  return {
    text: committed ? captionText(row.translation.text) : captionText(row.text),
    committed,
  };
}

function blockHeight(row: Caption, original: boolean, textWidth: number): number {
  return blockContentHeight(row, original, textWidth) + 1;
}

function blockContentHeight(row: Caption, original: boolean, textWidth: number): number {
  const body = captionBody(row, original);
  const marker = translationMarker(row);
  const text = row.final ? body.text : `${body.text} …`;
  const markerLines = marker === undefined ? 0 : wrappedLines(marker.label, textWidth);
  return wrappedLines(text, textWidth) + markerLines;
}

interface Conversation {
  readonly rows: readonly Caption[];
  readonly truncated: boolean;
}

function selectBlocks(
  rows: readonly Caption[],
  original: boolean,
  textWidth: number,
  budget: number,
): Conversation {
  const selected: Caption[] = [];
  let remaining = budget;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index] as Caption;
    const height = blockHeight(row, original, textWidth);
    if (height > remaining) {
      if (selected.length > 0) break;
      return { rows: [row], truncated: true };
    }
    remaining -= height;
    selected.unshift(row);
  }
  return { rows: selected, truncated: false };
}

function CaptionBlock({
  row,
  original,
  truncated,
  margin,
}: {
  readonly row: Caption;
  readonly original: boolean;
  readonly truncated: boolean;
  readonly margin: boolean;
}): JSX.Element {
  const body = captionBody(row, original);
  const marker = translationMarker(row);
  return (
    <Box flexDirection="column" {...(margin ? { marginBottom: 1 } : {})} flexShrink={0}>
      <Box flexShrink={0}>
        <Box width={GUTTER} flexShrink={0}>
          <Text dimColor>{elapsed(row.atMs)}</Text>
        </Box>
        <Box flexDirection="column" flexGrow={1}>
          <Text
            {...(body.committed ? { color: MINT } : {})}
            dimColor={!row.final}
            wrap={truncated ? "truncate-end" : "wrap"}
          >
            {body.text}
            {row.final ? "" : " …"}
          </Text>
          {marker === undefined ? undefined : (
            <Text color={marker.color} wrap="truncate-end">
              {marker.label}
            </Text>
          )}
        </Box>
      </Box>
    </Box>
  );
}

function HistoryCaption({
  row,
  label,
  text,
  width,
  height,
  showLabel,
}: {
  readonly row: Caption;
  readonly label: string;
  readonly text: string;
  readonly width: number;
  readonly height: number;
  readonly showLabel: boolean;
}): JSX.Element {
  const content = useRef<Parameters<typeof measureElement>[0]>(null);
  const [measured, setMeasured] = useState<
    { readonly text: string; readonly width: number; readonly lines: number } | undefined
  >(undefined);
  const [offset, setOffset] = useState(0);
  const bodyWidth = Math.max(1, width - GUTTER);
  const lineCount =
    measured !== undefined && measured.text === text && measured.width === bodyWidth
      ? measured.lines
      : wrappedLines(text, bodyWidth);
  const lastOffset = Math.max(0, lineCount - height);
  const first = Math.min(offset, lastOffset);
  useLayoutEffect(() => {
    if (content.current === null) return;
    const lines = Math.max(1, measureElement(content.current).height);
    setMeasured((previous) =>
      previous?.lines === lines && previous.text === text && previous.width === bodyWidth
        ? previous
        : { text, width: bodyWidth, lines },
    );
    setOffset((previous) => Math.min(previous, Math.max(0, lines - height)));
  }, [text, width, height, bodyWidth]);
  useInput(
    (_input, key) => {
      const step = Math.max(1, height - 1);
      if (key.pageUp) setOffset((previous) => Math.max(0, previous - step));
      if (key.pageDown) setOffset((previous) => Math.min(lastOffset, previous + step));
    },
    { isActive: process.stdin.isTTY === true },
  );

  const marker = translationMarker(row);
  return (
    <>
      {showLabel ? (
        <Box flexShrink={0}>
          <Box width={GUTTER} flexShrink={0}>
            <Text dimColor>{elapsed(row.atMs)}</Text>
          </Box>
          <Box flexDirection="column" flexGrow={1}>
            <Text color={CYAN} wrap="truncate-end">
              {label}
              {marker === undefined ? undefined : (
                <Text color={marker.color}> · {marker.label}</Text>
              )}
            </Text>
          </Box>
        </Box>
      ) : undefined}
      <Box
        width={Math.max(1, width - GUTTER)}
        marginLeft={GUTTER}
        height={height}
        flexDirection="column"
        flexShrink={0}
        overflow="hidden"
      >
        <Box
          width={Math.max(1, width - GUTTER)}
          flexShrink={0}
          ref={content}
          contentOffsetY={first}
        >
          <Text wrap="wrap">{text}</Text>
        </Box>
      </Box>
      <Box marginLeft={GUTTER} flexShrink={0}>
        <Text dimColor wrap="truncate-end">
          {height <= 0
            ? `${lineCount} lines`
            : `Lines ${first + 1}-${Math.min(lineCount, first + height)}/${lineCount}`}
        </Text>
      </Box>
    </>
  );
}

type ControlHint = readonly [key: string, label: string];

function controlHints(width: number, exitLabel: string): readonly ControlHint[] {
  if (width >= 87) {
    return [
      ["h", "history"],
      ["↑↓", "select"],
      ["PgUp/PgDn", "page"],
      ["O", "original"],
      ["D", "diagnostics"],
      ["Esc", ""],
      ["q", exitLabel],
    ];
  }
  if (width >= 70) {
    return [
      ["h", "history"],
      ["↑↓", "select"],
      ["PgUp/PgDn", ""],
      ["O", "text"],
      ["D", "diag"],
      ["Esc", ""],
      ["q", exitLabel],
    ];
  }
  return [
    ["h", "history"],
    ["↑↓", ""],
    ["PgUp/PgDn", ""],
    ["O", ""],
    ["D", ""],
    ["Esc", ""],
    ["q", ""],
  ];
}

function controlText(width: number, exitLabel: string): string {
  return controlHints(width, exitLabel)
    .map(([key, label]) => (label === "" ? key : `${key} ${label}`))
    .join(" · ");
}

export function TerminalSurface({
  state,
  onAction,
  viewport,
}: {
  readonly state: TerminalState;
  readonly onAction: (action: string) => void;
  readonly viewport?: Viewport;
}): JSX.Element {
  const measured = useWindowSize();
  const columns = Math.max(24, viewport?.columns ?? measured.columns);
  const rows = Math.max(6, viewport?.rows ?? measured.rows);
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

  const width = Math.min(columns, MAX_COLUMN);
  const textWidth = Math.max(8, width - GUTTER);
  const snapshot = state.snapshot;
  const selectedIndex =
    state.selectedId === undefined
      ? -1
      : snapshot.rows.findIndex((row) => row.id === state.selectedId);
  const selected = snapshot.rows[selectedIndex];
  const track = selected === undefined ? undefined : captionTrack(selected, state.original);
  const settled = snapshot.rows.filter((row) => row.final);
  const speaking = snapshot.rows.at(-1)?.final === false ? snapshot.rows.at(-1) : undefined;
  const counters = sessionCounters(snapshot);
  const status = statusLabel(snapshot.status);
  const failed = snapshot.status === "failed";
  const exitLabel = snapshot.status === "completed" ? "exit" : "stop";
  const mode = selected === undefined ? "live" : "history";
  const controlLines = wrappedLines(controlText(width, exitLabel), width);
  const brandText =
    state.translation === undefined
      ? "urbuddy · experimental"
      : `urbuddy · ${state.translation.source} → ${state.translation.target} · experimental`;
  const statusText = `${mode} · ${status}`;
  const statusWidth = displayWidth(statusText);
  const stacked = displayWidth(brandText) + statusWidth + 1 > width;
  const headerLines =
    (stacked
      ? wrappedLines(brandText, width) + wrappedLines(statusText, width)
      : Math.max(
          wrappedLines(brandText, Math.max(8, width - statusWidth - 1)),
          wrappedLines(statusText, width),
        )) +
    (counters.length === 0 ? 0 : 1) +
    (state.expired ? 1 : 0) +
    state.notices.reduce((total, notice) => total + wrappedLines(notice, width), 0);
  const diagnosticLines = state.diagnostics
    ? 1 +
      (snapshot.lastGap === undefined ? 0 : wrappedLines(captionText(snapshot.lastGap), width)) +
      (snapshot.detail === undefined ? 0 : wrappedLines(captionText(snapshot.detail), width))
    : 0;
  const currentLines =
    speaking === undefined || selected !== undefined
      ? 0
      : blockContentHeight(speaking, state.original, textWidth);
  const budget = Math.max(0, rows - headerLines - currentLines - controlLines - diagnosticLines);
  const conversation = selectBlocks(settled, state.original, textWidth, budget);

  return (
    <Box width={columns} height={rows} flexDirection="column" alignItems="center" overflow="hidden">
      <Box width={width} height={rows} flexDirection="column">
        <Box flexDirection="column" flexShrink={0}>
          <Box flexDirection={stacked ? "column" : "row"} justifyContent="space-between">
            <Box marginRight={stacked ? 0 : 1}>
              <Text>
                <Text bold color={MINT}>
                  urbuddy
                </Text>
                <Text dimColor>
                  {state.translation === undefined
                    ? " · experimental"
                    : ` · ${state.translation.source} → ${state.translation.target} · experimental`}
                </Text>
              </Text>
            </Box>
            <Box flexShrink={0}>
              <Text {...(failed ? { color: RED } : {})} dimColor={!failed}>
                {mode} · {status}
              </Text>
            </Box>
          </Box>
          {counters.length === 0 ? undefined : (
            <Text dimColor wrap="wrap">
              {counters.join(" · ")}
            </Text>
          )}
          {state.expired ? <Text color={AMBER}>history item expired</Text> : undefined}
          {state.notices.map((notice) => (
            <Text key={notice} dimColor wrap="wrap">
              {notice}
            </Text>
          ))}
        </Box>

        {selected !== undefined && track !== undefined ? (
          <Box flexDirection="column" flexGrow={1} flexShrink={1} overflow="hidden">
            <HistoryCaption
              key={`${selected.id}:${track.label}`}
              row={selected}
              label={track.label}
              text={track.text}
              width={width}
              height={Math.max(0, budget - (budget >= 3 ? 2 : 1))}
              showLabel={budget >= 3}
            />
          </Box>
        ) : (
          <Box
            flexDirection="column"
            flexGrow={1}
            flexShrink={1}
            justifyContent="flex-end"
            overflow="hidden"
          >
            {conversation.rows.map((row) => (
              <CaptionBlock
                key={row.id}
                row={row}
                original={state.original}
                truncated={conversation.truncated}
                margin
              />
            ))}
          </Box>
        )}

        {speaking === undefined || selected !== undefined ? undefined : (
          <Box flexDirection="column" flexShrink={0}>
            <CaptionBlock
              row={speaking}
              original={state.original}
              truncated={false}
              margin={false}
            />
          </Box>
        )}

        {state.diagnostics ? (
          <Box flexDirection="column" flexShrink={0}>
            <Text dimColor wrap="wrap">
              {snapshot.gaps} source gap{snapshot.gaps === 1 ? "" : "s"} · {snapshot.dropped}{" "}
              history rows expired
            </Text>
            {snapshot.lastGap === undefined ? undefined : (
              <Text dimColor wrap="wrap">
                {captionText(snapshot.lastGap)}
              </Text>
            )}
            {snapshot.detail === undefined ? undefined : (
              <Text dimColor wrap="wrap">
                {captionText(snapshot.detail)}
              </Text>
            )}
          </Box>
        ) : undefined}

        <Box flexDirection="column" flexShrink={0}>
          <Text wrap="wrap">
            {controlHints(width, exitLabel).map(([key, label], index) => (
              <Text key={key}>
                {index === 0 ? undefined : <Text dimColor> · </Text>}
                <Text color={CYAN}>{key}</Text>
                {label === "" ? undefined : <Text dimColor> {label}</Text>}
              </Text>
            ))}
          </Text>
        </Box>
      </Box>
    </Box>
  );
}

export function openTerminal(
  initial: TerminalState,
  stop: () => void,
  cancel: () => void,
): TerminalHandle {
  let state = initial;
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

  if (process.stdout.isTTY === true) {
    process.stdout.write("\u001b[2J\u001b[H");
  }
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
