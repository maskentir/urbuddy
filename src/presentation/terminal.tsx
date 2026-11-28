import { Writable } from "node:stream";

import type { Caption, CaptionSnapshot } from "@modules/session/captions";
import { stripFormatting } from "@platform/output";
import { Box, Text, measureElement, render, useInput } from "ink";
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

export interface Disclosure {
  readonly full: string;
  readonly compact: string;
}

export interface TerminalState {
  readonly snapshot: CaptionSnapshot;
  readonly history: boolean;
  readonly selectedId: string | undefined;
  readonly original: boolean;
  readonly diagnostics: boolean;
  readonly expired: boolean;
  readonly notices: readonly Disclosure[];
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

function sessionCounters(snapshot: CaptionSnapshot, compact: boolean): string[] {
  const counters: string[] = [];
  if (snapshot.gaps > 0) {
    counters.push(`${snapshot.gaps} gap${snapshot.gaps === 1 ? "" : "s"}`);
  }
  if (snapshot.dropped > 0) {
    counters.push(`${snapshot.dropped} expired`);
  }
  const failed = snapshot.rows.filter((row) => row.translation.state === "failed").length;
  if (failed > 0) {
    counters.push(`${failed} ${compact ? "failed" : "failed translation"}`);
  }
  const uncertain = snapshot.rows.filter(
    (row) => row.translation.state === "committed" && row.translation.uncertain,
  ).length;
  if (uncertain > 0) {
    counters.push(`${uncertain} ${compact ? "uncertain" : "coverage uncertain"}`);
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

function blockContentHeight(row: Caption, original: boolean, textWidth: number): number {
  const body = captionBody(row, original);
  const marker = translationMarker(row);
  const text = row.final ? body.text : `${body.text} …`;
  const markerLines = marker === undefined ? 0 : 1;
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
  let truncated = false;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row === undefined) break;
    const height = blockContentHeight(row, original, textWidth) + Number(selected.length > 0);
    if (height > remaining) {
      const previewHeight = 1 + Number(translationMarker(row) !== undefined);
      if (selected.length > 0 || previewHeight > remaining) break;
      truncated = true;
      remaining -= previewHeight;
    } else {
      remaining -= height;
    }
    selected.unshift(row);
  }
  return { rows: selected, truncated };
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
  position,
}: {
  readonly row: Caption;
  readonly label: string;
  readonly text: string;
  readonly width: number;
  readonly height: number;
  readonly position: string;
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
      <Text wrap="truncate-end">
        <Text color={CYAN}>
          History · {position} · {label}
        </Text>
        <Text dimColor> · {elapsed(row.atMs)}</Text>
        {marker === undefined ? undefined : <Text color={marker.color}> · {marker.label}</Text>}
      </Text>
      <Box
        width={bodyWidth}
        marginLeft={GUTTER}
        height={Math.min(height, lineCount)}
        flexDirection="column"
        flexShrink={0}
        overflow="hidden"
      >
        <Box width={bodyWidth} flexShrink={0} ref={content} contentOffsetY={first}>
          <Text wrap="wrap">{text}</Text>
        </Box>
      </Box>
      <Box marginLeft={GUTTER} flexShrink={0}>
        <Text dimColor wrap="truncate-end">
          Lines {first + 1}-{Math.min(lineCount, first + height)}/{lineCount}
        </Text>
      </Box>
    </>
  );
}

type ControlHint = readonly [key: string, label: string];

function Controls({ hints }: { readonly hints: readonly ControlHint[] }): JSX.Element {
  return (
    <Text wrap="truncate-end">
      {hints.map(([key, label], index) => (
        <Text key={key}>
          {index === 0 ? undefined : <Text dimColor> · </Text>}
          <Text color={CYAN}>{key}</Text>
          {label === "" ? undefined : <Text dimColor> {label}</Text>}
        </Text>
      ))}
    </Text>
  );
}

export function TerminalSurface({
  state,
  onAction,
  viewport,
}: {
  readonly state: TerminalState;
  readonly onAction: (action: string) => void;
  readonly viewport: Viewport;
}): JSX.Element {
  const { columns, rows } = viewport;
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

  if (columns < 48 || rows < 8) {
    return (
      <Text wrap="truncate-end">
        {columns >= 22 ? "Terminal too small · q" : "q exit · Resize"}
      </Text>
    );
  }

  const width = Math.min(columns, MAX_COLUMN);
  const textWidth = width - GUTTER;
  const { snapshot } = state;
  const selectedIndex = snapshot.rows.findIndex((row) => row.id === state.selectedId);
  const selected = snapshot.rows[selectedIndex];
  const track = selected === undefined ? undefined : captionTrack(selected, state.original);
  const settled = snapshot.rows.filter((row) => row.final);
  const latest = snapshot.rows.at(-1);
  const liveRows = latest?.final === false ? [...settled, latest] : settled;
  const counters = sessionCounters(snapshot, width < 60);
  const status = statusLabel(snapshot.status);
  const failed = snapshot.status === "failed";
  const exitLabel = snapshot.status === "completed" ? "exit" : "stop";
  const brandText =
    state.translation === undefined
      ? "urbuddy · experimental"
      : `urbuddy · ${state.translation.source} → ${state.translation.target} · experimental`;
  const statusText = `${state.history ? "history" : "live"} · ${status}`;
  const stacked = displayWidth(brandText) + displayWidth(statusText) + 1 > width;
  const headingRows = stacked ? 2 : 1;
  const splitControls = state.history && rows > 8;
  const controlRows = splitControls ? 2 : 1;
  const bodyMinimum =
    selected !== undefined ? 3 : latest !== undefined && translationMarker(latest) ? 2 : 1;
  let spare = rows - headingRows - controlRows - bodyMinimum;
  const counterRows = Math.min(
    spare,
    counters.length === 0 ? 0 : wrappedLines(counters.join(" · "), width),
  );
  spare -= counterRows;

  const lastFailure = snapshot.rows.findLast(
    (row) => row.translation.state === "failed",
  )?.translation;
  const details = [
    ...(lastFailure?.state === "failed"
      ? [`Translation failed: ${captionText(lastFailure.reason)}`]
      : []),
    ...(snapshot.lastGap === undefined ? [] : [captionText(snapshot.lastGap)]),
    ...(snapshot.detail === undefined ? [] : [captionText(snapshot.detail)]),
  ];
  const diagnostics = state.diagnostics && spare > 0;
  const visibleDetails = diagnostics ? details.slice(0, rows === 8 ? 0 : spare - 1) : [];
  if (diagnostics) spare -= 1 + visibleDetails.length;
  const detailsClipped =
    visibleDetails.length < details.length ||
    visibleDetails.some((line) => displayWidth(line) > width);

  const firstNotice = state.notices[0];
  const fullDisclosure = state.notices.map((notice) => notice.full);
  const disclosureRows = fullDisclosure.reduce(
    (sum, notice) => sum + wrappedLines(notice, width),
    0,
  );
  const showFullDisclosure = diagnostics && disclosureRows <= spare;
  const notices = showFullDisclosure
    ? fullDisclosure
    : spare > 0 && firstNotice !== undefined
      ? [
          state.notices.length === 1 && displayWidth(firstNotice.compact) <= width
            ? firstNotice.compact
            : "Disclosure · full text on exit",
        ]
      : [];
  const noticeRows = showFullDisclosure ? disclosureRows : notices.length;
  const bodyBudget = bodyMinimum + spare - noticeRows;
  const conversation = state.history
    ? undefined
    : selectBlocks(liveRows, state.original, textWidth, bodyBudget);
  const globalHints: readonly ControlHint[] = state.history
    ? [
        ["Esc", "live"],
        ["D", width >= 60 ? "diagnostics" : "diag"],
        ["q", exitLabel],
      ]
    : [
        ["h", "history"],
        ["O", width >= 60 ? "original" : ""],
        ["D", width >= 60 ? "diagnostics" : "diag"],
        ["q", exitLabel],
      ];
  const historyHints: readonly ControlHint[] = splitControls
    ? [
        ["↑↓", "select"],
        ["PgUp/PgDn", "page"],
        ["O", "original"],
      ]
    : [
        ["↑↓", ""],
        ["PgUp/PgDn", ""],
        ["O", ""],
      ];

  return (
    <Box width="100%" maxHeight={rows} flexDirection="column" alignItems="center" overflow="hidden">
      <Box width={width} flexDirection="column" flexShrink={0}>
        <Box
          flexDirection="column"
          height={headingRows + counterRows}
          flexShrink={0}
          overflow="hidden"
        >
          <Box flexDirection={stacked ? "column" : "row"} justifyContent="space-between">
            <Box marginRight={stacked ? 0 : 1}>
              <Text wrap="truncate-end">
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
              <Text {...(failed ? { color: RED } : {})} dimColor={!failed} wrap="truncate-end">
                {statusText}
                {state.diagnostics && !diagnostics ? " · diag clipped" : ""}
              </Text>
            </Box>
          </Box>
          {counters.length === 0 ? undefined : (
            <Text dimColor wrap="wrap">
              {counters.join(" · ")}
            </Text>
          )}
        </Box>

        {noticeRows > 0 ? (
          <Box flexDirection="column" height={noticeRows} flexShrink={0} overflow="hidden">
            {notices.map((notice) => (
              <Text key={notice} dimColor wrap={showFullDisclosure ? "wrap" : "truncate-end"}>
                {notice}
              </Text>
            ))}
          </Box>
        ) : undefined}

        {diagnostics ? (
          <>
            <Text dimColor wrap="truncate-end">
              {snapshot.gaps} source gaps · {snapshot.dropped}{" "}
              {detailsClipped && width < 60 ? "expired" : "history rows expired"}
              {detailsClipped ? " · detail clipped" : ""}
            </Text>
            {visibleDetails.map((line, index) => (
              <Text key={index} dimColor wrap="truncate-end">
                {line}
              </Text>
            ))}
          </>
        ) : undefined}

        {selected !== undefined && track !== undefined ? (
          <HistoryCaption
            key={`${selected.id}:${state.original}:${track.label}`}
            row={selected}
            label={track.label}
            text={track.text}
            width={width}
            height={bodyBudget - 2}
            position={`${selectedIndex + 1}/${snapshot.rows.length}`}
          />
        ) : state.history ? (
          <Text wrap="truncate-end" color={state.expired ? AMBER : CYAN}>
            {state.expired
              ? "History item expired · ↑↓ select or Esc live"
              : "History · No captions yet"}
          </Text>
        ) : (
          <Box flexDirection="column" maxHeight={bodyBudget} flexShrink={0} overflow="hidden">
            {conversation?.rows.map((row, index) => (
              <CaptionBlock
                key={row.id}
                row={row}
                original={state.original}
                truncated={conversation.truncated && index === conversation.rows.length - 1}
                margin={index < conversation.rows.length - 1}
              />
            ))}
          </Box>
        )}

        {splitControls ? <Controls hints={historyHints} /> : undefined}
        <Controls
          hints={state.history && !splitControls ? [...historyHints, ...globalHints] : globalHints}
        />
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

  const surface = (): JSX.Element => (
    <TerminalSurface
      state={state}
      onAction={onAction}
      viewport={{ columns: process.stdout.columns ?? 0, rows: process.stdout.rows ?? 0 }}
    />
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
  const instance = render(surface(), {
    stdout,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: true,
    alternateScreen: true,
  });
  const repaint = (): void => instance.rerender(surface());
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
