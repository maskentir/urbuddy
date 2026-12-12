import type { Caption, CaptionSnapshot } from "@modules/session/captions";
import {
  catchUpSource,
  type CatchUpClaim,
  type CatchUpPosition,
  type CatchUpView,
} from "@modules/session/catch-up";
import { respondCitations, type RespondView } from "@modules/session/respond";
import { understandCitations, type UnderstandView } from "@modules/session/understand";
import { stripFormatting } from "@platform/output";
import { Box, Text, renderToString, useInput, usePaste, useStdin, type Key } from "ink";
import { useState, type JSX } from "react";

import type { HistoryMatch } from "./terminal-history-search.js";
import { ScrollViewport } from "./terminal-scroll.js";

const MINT = "#7EE2C0";
const CYAN = "#74C7EC";
const AMBER = "#DFA43A";
const RED = "#E2686F";
const MAX_COLUMN = 96;
const FULL_LIVE_HISTORY_HINTS_WIDTH = 63;
const FULL_SEARCH_HINTS_WIDTH = 62;
const GUTTER = 8;

interface TerminalTranslation {
  readonly source: string;
  readonly target: string;
}

export interface Disclosure {
  readonly full: string;
  readonly compact: string;
}

export interface TerminalCatchUp {
  readonly anchor: CatchUpPosition | undefined;
  readonly view: CatchUpView | undefined;
  readonly selected: number;
  readonly citation: number | undefined;
}

export interface TerminalUnderstand {
  readonly source: CatchUpPosition | undefined;
  readonly view: UnderstandView | undefined;
  readonly citation: number | undefined;
}

export interface TerminalRespond {
  readonly view: RespondView | undefined;
  readonly citation: number | undefined;
}

interface HistorySearchResults {
  readonly query: string;
  readonly status: "ready";
  readonly matches: readonly HistoryMatch[];
}

export interface TerminalState {
  readonly liveCapture?: boolean;
  readonly historySearch?:
    | HistorySearchResults
    | {
        readonly query: string;
        readonly status: "editing" | "no-match";
        readonly previous?: HistorySearchResults | undefined;
      }
    | undefined;
  readonly respond?: TerminalRespond;
  readonly catchUp?: TerminalCatchUp;
  readonly understand?: TerminalUnderstand;
  readonly snapshot: CaptionSnapshot;
  readonly history: boolean;
  readonly selectedId: string | undefined;
  readonly original: boolean;
  readonly diagnostics: boolean;
  readonly reviewDiagnostics?: boolean;
  readonly expired: boolean;
  readonly notices: readonly Disclosure[];
  readonly translation: TerminalTranslation | undefined;
}

export function canMarkLastUnderstood(state: TerminalState): boolean {
  return (
    state.history &&
    state.selectedId !== undefined &&
    state.catchUp?.citation === undefined &&
    state.understand?.citation === undefined &&
    state.respond?.view === undefined
  );
}

function canSearchHistory(state: TerminalState): boolean {
  return (
    state.liveCapture === true &&
    state.snapshot.status === "completed" &&
    state.snapshot.rows.length > 0 &&
    state.history &&
    state.catchUp?.view === undefined &&
    state.understand?.view === undefined &&
    state.respond?.view === undefined
  );
}

interface Viewport {
  readonly columns: number;
  readonly rows: number;
}

interface Marker {
  readonly label: string;
  readonly compact: string;
  readonly color: string;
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
    case "disabled":
      return undefined;
    case "committed":
      return row.translation.uncertain
        ? { label: "coverage uncertain", compact: "uncertain", color: AMBER }
        : undefined;
    case "provisional":
      return {
        label: row.translation.uncertain ? "provisional · coverage uncertain" : "provisional",
        compact: row.translation.uncertain ? "uncertain" : "provisional",
        color: AMBER,
      };
    case "failed":
      return {
        label: `translation failed: ${captionText(row.translation.reason)}`,
        compact: "failed",
        color: RED,
      };
    case "superseded":
      return { label: "translation superseded", compact: "superseded", color: AMBER };
    case "pending":
      return row.final
        ? { label: "translation pending", compact: "pending", color: AMBER }
        : undefined;
    case "unavailable":
      return row.final
        ? { label: "translation unavailable", compact: "unavailable", color: AMBER }
        : undefined;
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
  return [...counters, ...translationCounters(snapshot, compact)];
}

function translationCounters(snapshot: CaptionSnapshot, compact: boolean): string[] {
  const counters: string[] = [];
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

function captionTrack(
  row: Caption,
  original: boolean,
): { label: "original" | "translation"; text: string } {
  if (
    !original &&
    (row.translation.state === "committed" || row.translation.state === "provisional")
  ) {
    return { label: "translation", text: captionText(row.translation.text) };
  }
  return { label: "original", text: captionText(row.text) };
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
  measureCaption: ReturnType<typeof createCaptionRowMeasure>,
): Conversation {
  const selected: Caption[] = [];
  let remaining = budget;
  let truncated = false;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row === undefined) break;
    const height =
      measureCaption(row, captionTrack(row, original).text + (row.final ? "" : " …"), textWidth) +
      Number(translationMarker(row) !== undefined) +
      Number(selected.length > 0);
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
  const track = captionTrack(row, original);
  const marker = translationMarker(row);
  return (
    <Box flexDirection="column" {...(margin ? { marginBottom: 1 } : {})} flexShrink={0}>
      <Box flexShrink={0}>
        <Box width={GUTTER} flexShrink={0}>
          <Text dimColor>{elapsed(row.atMs)}</Text>
        </Box>
        <Box flexDirection="column" flexGrow={1}>
          <Text
            {...(track.label === "translation" ? { color: MINT } : {})}
            dimColor={!row.final}
            wrap={truncated ? "truncate-end" : "wrap"}
          >
            {track.text}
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

type ControlHint = readonly [key: string, label: string];

function KeyboardHints({ hints }: { readonly hints: readonly ControlHint[] }): JSX.Element {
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

function LiveView({
  conversation,
  original,
  rows,
}: {
  readonly conversation: Conversation;
  readonly original: boolean;
  readonly rows: number;
}): JSX.Element {
  return (
    <Box flexDirection="column" maxHeight={rows} flexShrink={0} overflow="hidden">
      {conversation.rows.map((row, index) => (
        <CaptionBlock
          key={row.id}
          row={row}
          original={original}
          truncated={conversation.truncated && index === conversation.rows.length - 1}
          margin={index < conversation.rows.length - 1}
        />
      ))}
    </Box>
  );
}

function HistoryView({
  row,
  track,
  width,
  rows,
  lineCount,
  heading,
  evidenceLabel,
}: {
  readonly row: Caption;
  readonly track: ReturnType<typeof captionTrack>;
  readonly width: number;
  readonly rows: number;
  readonly lineCount: number;
  readonly heading: string;
  readonly evidenceLabel: string | undefined;
}): JSX.Element {
  const [offset, setOffset] = useState(0);
  const marker = translationMarker(row);
  return (
    <>
      <Text wrap="truncate-end">
        <Text color={CYAN}>
          {evidenceLabel ?? heading} · {track.label}
        </Text>
        {row.final ? undefined : <Text color={AMBER}> · partial</Text>}
        {marker === undefined ? (
          <Text dimColor> · {elapsed(row.atMs)}</Text>
        ) : (
          <Text color={marker.color}> · {width < 60 ? marker.compact : marker.label}</Text>
        )}
      </Text>
      <Box marginLeft={GUTTER} flexDirection="column" flexShrink={0}>
        <ScrollViewport
          key={`${width}:${rows}:${lineCount}`}
          columns={width - GUTTER}
          rows={rows}
          lineCount={lineCount}
          offset={offset}
          setOffset={setOffset}
        >
          <Text wrap="wrap">{track.text}</Text>
        </ScrollViewport>
      </Box>
    </>
  );
}

function inkRows(text: string, columns: number): number {
  return renderToString(<Text wrap="wrap">{text}</Text>, { columns }).split("\n").length;
}

export function createCaptionRowMeasure(measure = inkRows) {
  const measurements = new WeakMap<
    Caption | CatchUpClaim | UnderstandView | RespondView,
    { readonly text: string; readonly columns: number; readonly rows: number }
  >();
  return (
    caption: Caption | CatchUpClaim | UnderstandView | RespondView,
    text: string,
    columns: number,
  ): number => {
    const existing = measurements.get(caption);
    if (existing?.columns === columns && existing.text === text) return existing.rows;
    const rows = measure(text, columns);
    measurements.set(caption, { text, columns, rows });
    return rows;
  };
}

function sessionDetails(snapshot: CaptionSnapshot): string[] {
  const lastFailure = snapshot.rows.findLast(
    (row) => row.translation.state === "failed",
  )?.translation;
  return [
    ...(lastFailure?.state === "failed"
      ? [`Translation failed: ${captionText(lastFailure.reason)}`]
      : []),
    ...(snapshot.lastGap === undefined ? [] : [captionText(snapshot.lastGap)]),
    ...(snapshot.detail === undefined ? [] : [captionText(snapshot.detail)]),
  ];
}

function planReviewDiagnostics(snapshot: CaptionSnapshot, width: number) {
  const text = [
    `${snapshot.gaps} source gaps · ${snapshot.dropped} history rows expired`,
    ...translationCounters(snapshot, false),
    ...sessionDetails(snapshot),
  ].join("\n");
  return { text, lineCount: inkRows(text, width) };
}

function planLayout(
  state: TerminalState,
  viewport: Viewport,
  measureCaption: ReturnType<typeof createCaptionRowMeasure>,
) {
  const { snapshot } = state;
  const { rows } = viewport;
  const width = Math.min(viewport.columns, MAX_COLUMN);
  const textWidth = width - GUTTER;
  const selectedIndex = snapshot.rows.findIndex((row) => row.id === state.selectedId);
  const selected = snapshot.rows[selectedIndex];
  const latest = snapshot.rows.at(-1);
  const brand =
    state.translation === undefined
      ? " · source only · experimental"
      : ` · ${state.translation.source} → ${state.translation.target} · experimental`;
  const recap = state.catchUp?.citation === undefined ? state.catchUp?.view : undefined;
  const recapLines =
    recap?.status === "ready"
      ? recap.claims.map((claim) => measureCaption(claim, captionText(claim.text), width))
      : [];
  const explanation = state.understand?.citation === undefined ? state.understand?.view : undefined;
  const response = state.respond?.citation === undefined ? state.respond?.view : undefined;
  const mode =
    response !== undefined
      ? "Respond"
      : explanation !== undefined
        ? "Understand"
        : recap !== undefined
          ? "Catch Up"
          : state.history
            ? "history"
            : "live";
  const status = `${mode} · ${statusLabel(snapshot.status)}`;
  const stacked = inkRows(`urbuddy${brand} ${status}`, width) > 1;
  const inspecting =
    state.catchUp?.citation !== undefined ||
    state.understand?.citation !== undefined ||
    state.respond?.citation !== undefined;
  const emptyLiveSession = state.liveCapture === true && snapshot.rows.length === 0;
  const splitControls =
    state.history && !inspecting && !emptyLiveSession && (rows > 8 || canSearchHistory(state));
  const minimumBody =
    response !== undefined || explanation?.status === "ready"
      ? 3
      : recap?.status === "ready"
        ? 4
        : recap?.status === "pending"
          ? 2
          : selected !== undefined
            ? 3
            : emptyLiveSession || (latest !== undefined && translationMarker(latest))
              ? 2
              : 1;
  let spare = rows - (stacked ? 2 : 1) - (splitControls ? 2 : 1) - minimumBody;

  const counters = sessionCounters(snapshot, width < 60).join(" · ");
  const counterRows = counters === "" ? 0 : Math.min(spare, inkRows(counters, width));
  spare -= counterRows;

  const diagnostics = state.diagnostics && spare > 0;
  const details = diagnostics ? sessionDetails(snapshot) : [];
  const visibleDetails = diagnostics ? details.slice(0, rows === 8 ? 0 : spare - 1) : [];
  if (diagnostics) spare -= 1 + visibleDetails.length;
  const detailsClipped =
    visibleDetails.length < details.length ||
    visibleDetails.some((detail) => inkRows(detail, width) > 1);

  const firstNotice = state.notices[0];
  let notices: readonly string[] = [];
  let noticeRows = 0;
  let fullDisclosure = false;
  if (spare > 0 && firstNotice !== undefined) {
    const full = state.notices.map((notice) => notice.full);
    const fullRows = diagnostics ? full.reduce((sum, line) => sum + inkRows(line, width), 0) : 0;
    fullDisclosure = diagnostics && fullRows <= spare;
    notices = fullDisclosure
      ? full
      : [
          state.notices.length === 1 && inkRows(firstNotice.compact, width) === 1
            ? firstNotice.compact
            : "Disclosure · full text on exit",
        ];
    noticeRows = fullDisclosure ? fullRows : 1;
  }
  const bodyRows = minimumBody + spare - noticeRows;
  const showAllClaims =
    recapLines.length > 0 &&
    1 + recapLines.reduce((total, lines) => total + lines + 1, 0) <= bodyRows;

  const track =
    selected === undefined ? undefined : captionTrack(selected, state.original || inspecting);
  const matches = state.historySearch?.status === "ready" ? state.historySearch.matches : [];
  const matchIndex = matches.findIndex(
    (match) => match.id === selected?.id && match.original === (track?.label === "original"),
  );
  const heading =
    matchIndex < 0
      ? `History · ${selectedIndex + 1}/${snapshot.rows.length}`
      : `Match · ${matchIndex + 1}/${matches.length}`;
  const settled = snapshot.rows.filter((row) => row.final);
  const liveRows = latest?.final === false ? [...settled, latest] : settled;
  return {
    width,
    rows,
    emptyLiveSession,
    reviewDiagnostics:
      state.reviewDiagnostics === true ? planReviewDiagnostics(snapshot, width) : undefined,
    brand,
    status,
    stacked,
    splitControls,
    counters,
    counterRows,
    bodyRows,
    recap,
    explanation,
    response,
    responseLines:
      response === undefined
        ? 0
        : measureCaption(response, responseText(response, snapshot), width),
    explanationLines:
      explanation?.status === "ready"
        ? measureCaption(explanation, explanationText(explanation), width)
        : 1,
    showAllClaims,
    recapLineCount: recapLines[state.catchUp?.selected ?? 0] ?? 1,
    details: diagnostics ? { visible: visibleDetails, clipped: detailsClipped } : undefined,
    notices,
    fullDisclosure,
    history:
      selected !== undefined && track !== undefined
        ? {
            row: selected,
            track,
            lineCount: measureCaption(selected, track.text, textWidth),
            heading,
          }
        : undefined,
    conversation:
      state.history || recap !== undefined || explanation !== undefined || response !== undefined
        ? undefined
        : selectBlocks(liveRows, state.original, textWidth, bodyRows, measureCaption),
  };
}

type Layout = ReturnType<typeof planLayout>;

function SessionHeader({
  layout,
  state,
}: {
  readonly layout: Layout;
  readonly state: TerminalState;
}): JSX.Element {
  const failed = state.snapshot.status === "failed";
  return (
    <Box flexDirection="column" flexShrink={0}>
      <Box flexDirection={layout.stacked ? "column" : "row"} justifyContent="space-between">
        <Box marginRight={layout.stacked ? 0 : 1}>
          <Text wrap="truncate-end">
            <Text bold color={MINT}>
              urbuddy
            </Text>
            <Text dimColor>{layout.brand}</Text>
          </Text>
        </Box>
        <Box flexShrink={0}>
          <Text {...(failed ? { color: RED } : {})} dimColor={!failed} wrap="truncate-end">
            {layout.status}
            {state.diagnostics && layout.details === undefined ? " · diag clipped" : ""}
          </Text>
        </Box>
      </Box>
      {layout.counterRows === 0 ? undefined : (
        <Box maxHeight={layout.counterRows} flexShrink={0} overflow="hidden">
          <Text dimColor wrap="wrap">
            {layout.counters}
          </Text>
        </Box>
      )}
    </Box>
  );
}

function SessionNotices({
  layout,
  snapshot,
}: {
  readonly layout: Layout;
  readonly snapshot: CaptionSnapshot;
}): JSX.Element {
  return (
    <>
      {layout.notices.map((notice) => (
        <Text key={notice} dimColor wrap={layout.fullDisclosure ? "wrap" : "truncate-end"}>
          {notice}
        </Text>
      ))}
      {layout.details === undefined ? undefined : (
        <>
          <Text dimColor wrap="truncate-end">
            {snapshot.gaps} source gaps · {snapshot.dropped}{" "}
            {layout.details.clipped && layout.width < 60 ? "expired" : "history rows expired"}
            {layout.details.clipped ? " · detail clipped" : ""}
          </Text>
          {layout.details.visible.map((detail, index) => (
            <Text key={index} dimColor wrap="truncate-end">
              {detail}
            </Text>
          ))}
        </>
      )}
    </>
  );
}

function SessionControls({
  state,
  history,
  layout,
  exitLabel,
}: {
  readonly state: TerminalState;
  readonly history: boolean;
  readonly layout: Layout;
  readonly exitLabel: string;
}): JSX.Element {
  const compact = layout.width < 60;
  const searchNavigation: readonly ControlHint[] =
    layout.width < FULL_SEARCH_HINTS_WIDTH
      ? [["N/P", "match"]]
      : [
          ["N", "older"],
          ["P", "newer"],
        ];
  const searchHints: readonly ControlHint[] = canSearchHistory(state)
    ? [["/", "find"], ...(state.historySearch?.status === "ready" ? searchNavigation : [])]
    : [];
  const diagnostics = compact ? "diag" : "diagnostics";
  const catchUp = state.catchUp;
  const compactRecap = layout.width < 76;
  const finishHint: readonly ControlHint[] =
    state.liveCapture === true && state.snapshot.status === "running" ? [["S", "finish"]] : [];
  if (layout.emptyLiveSession && history) {
    return (
      <KeyboardHints
        hints={[["Esc", "live"], ["D", diagnostics], ...finishHint, ["q", exitLabel]]}
      />
    );
  }
  if (layout.response !== undefined || state.respond?.citation !== undefined) {
    return (
      <KeyboardHints
        hints={[
          ...(state.respond?.citation !== undefined
            ? ([["↑↓", ""]] as const)
            : layout.response?.status === "pending"
              ? []
              : ([["Enter", compact ? "" : "source"]] as const)),
          ["R", compact ? "" : state.respond?.citation !== undefined ? "respond" : "refresh"],
          ["Pg", ""],
          ["H", ""],
          ["Esc", "live"],
          ["q", exitLabel],
        ]}
      />
    );
  }
  if (
    history &&
    !layout.splitControls &&
    state.respond !== undefined &&
    catchUp?.citation === undefined
  ) {
    return (
      <KeyboardHints
        hints={[
          ["↑↓", ""],
          ["Pg", ""],
          ["O", ""],
          ...(catchUp === undefined
            ? []
            : ([
                ["M", ""],
                ["C", ""],
              ] as const)),
          ...(state.understand === undefined ? [] : ([["U", ""]] as const)),
          ["R", ""],
          ["Esc", "live"],
          ["q", exitLabel],
        ]}
      />
    );
  }
  if (layout.explanation !== undefined || state.understand?.citation !== undefined) {
    return (
      <KeyboardHints
        hints={[
          ...(state.understand?.citation !== undefined
            ? ([
                ["↑↓", ""],
                ["U", compact ? "" : "explanation"],
              ] as const)
            : layout.explanation?.status === "ready"
              ? ([
                  ["Enter", compact ? "" : "source"],
                  ["U", compact ? "" : "refresh"],
                ] as const)
              : []),
          ["PgUp/Dn", ""],
          ["H", ""],
          ["Esc", "live"],
          ["q", exitLabel],
        ]}
      />
    );
  }
  if (layout.recap !== undefined) {
    const ready = layout.recap.status === "ready";
    return (
      <KeyboardHints
        hints={[
          ...(ready
            ? ([
                ["↑↓", ""],
                ...(layout.showAllClaims ? [] : ([["PgUp/Dn", ""]] as const)),
                ["Enter", compactRecap ? "" : "source"],
              ] as const)
            : []),
          ["C", compactRecap ? "" : "refresh"],
          ["H", compactRecap ? "" : "history"],
          ["Esc", "live"],
          ["q", exitLabel],
        ]}
      />
    );
  }
  if (catchUp?.citation !== undefined) {
    return (
      <KeyboardHints
        hints={[
          ["↑↓", compact ? "" : "citations"],
          ["PgUp/Dn", ""],
          ["C", "recap"],
          ...(state.understand === undefined ? [] : ([["U", ""]] as const)),
          ["Esc", "live"],
          ["q", exitLabel],
        ]}
      />
    );
  }
  if (catchUp !== undefined && history && !layout.splitControls) {
    return (
      <KeyboardHints
        hints={[
          ["↑↓", ""],
          ["PgUp/Dn", ""],
          ["O", ""],
          ["M", state.understand === undefined ? "mark" : ""],
          ["C", ""],
          ...(state.understand === undefined ? [] : ([["U", ""]] as const)),
          ["Esc", "live"],
          ["q", exitLabel],
        ]}
      />
    );
  }
  if (!history) {
    return (
      <KeyboardHints
        hints={[
          ["h", "history"],
          ["O", compact ? "" : "original"],
          ...(catchUp === undefined ? [] : ([["C", compact ? "" : "catch up"]] as const)),
          ["D", diagnostics],
          ...finishHint,
          ["q", exitLabel],
        ]}
      />
    );
  }
  const condenseLiveHistory =
    !layout.splitControls && finishHint.length > 0 && layout.width < FULL_LIVE_HISTORY_HINTS_WIDTH;
  const global: readonly ControlHint[] = [
    ...searchHints,
    ["Esc", "live"],
    ["D", condenseLiveHistory && compact ? "" : diagnostics],
    ...finishHint,
    ["q", exitLabel],
  ];
  if (!layout.splitControls) {
    return (
      <KeyboardHints
        hints={[
          ["↑↓", ""],
          [condenseLiveHistory ? "Pg" : "PgUp/Dn", ""],
          ["O", ""],
          ...(state.understand === undefined ? [] : ([["U", ""]] as const)),
          ...global,
        ]}
      />
    );
  }
  return (
    <>
      <KeyboardHints
        hints={[
          ["↑↓", "select"],
          ["PgUp/PgDn", "page"],
          ["O", "original"],
          ...(!compact && state.liveCapture === true ? ([["Home/End", "jump"]] as const) : []),
          ...(state.respond === undefined ? [] : ([["R", "respond"]] as const)),
          ...(state.understand === undefined
            ? []
            : ([["U", compact ? "" : "understand"]] as const)),
          ...(catchUp === undefined
            ? []
            : ([
                ["M", "mark"],
                ["C", "catch up"],
              ] as const)),
        ]}
      />
      <KeyboardHints hints={global} />
    </>
  );
}

const catchUpSections: Record<CatchUpClaim["section"], string> = {
  changes: "Since your mark",
  state: "Discussion state",
  open: "Open questions and conditions",
};

const catchUpSectionsId: typeof catchUpSections = {
  changes: "Perubahan sejak penanda",
  state: "Status diskusi",
  open: "Pertanyaan dan syarat terbuka",
};

function CatchUpClaims({
  claims,
  selected,
  sections,
  width,
  rows,
  lineCount,
  showAll,
}: {
  readonly claims: readonly CatchUpClaim[];
  readonly selected: number;
  readonly sections: typeof catchUpSections;
  readonly width: number;
  readonly rows: number;
  readonly lineCount: number;
  readonly showAll: boolean;
}): JSX.Element | null {
  const [offset, setOffset] = useState(0);
  const claim = claims[selected];
  if (claim === undefined) return null;
  if (showAll) {
    return (
      <>
        {claims.map((item, index) => (
          <Box key={index} flexDirection="column" flexShrink={0}>
            <Text color={CYAN} bold={index === selected} wrap="truncate-end">
              {index === selected ? "› " : "  "}
              {index + 1}/{claims.length} · {sections[item.section]}
            </Text>
            <Text wrap="wrap">{captionText(item.text)}</Text>
          </Box>
        ))}
      </>
    );
  }
  return (
    <>
      <Text color={CYAN} wrap="truncate-end">
        {selected + 1}/{claims.length} · {sections[claim.section]}
      </Text>
      <ScrollViewport
        columns={width}
        rows={rows}
        lineCount={lineCount}
        offset={offset}
        setOffset={setOffset}
      >
        <Text wrap="wrap">{captionText(claim.text)}</Text>
      </ScrollViewport>
    </>
  );
}

function CatchUpViewBody({
  view,
  selected,
  snapshot,
  width,
  rows,
  lineCount,
  showAll,
}: {
  readonly view: CatchUpView;
  readonly selected: number;
  readonly snapshot: CaptionSnapshot;
  readonly width: number;
  readonly rows: number;
  readonly lineCount: number;
  readonly showAll: boolean;
}): JSX.Element {
  if (view.status === "unavailable")
    return (
      <Text color={AMBER} wrap="truncate-end">
        {view.reason}
      </Text>
    );
  const { range } = view;
  const newer =
    (snapshot.highestEvictedFinalSequence ?? -1) > range.cutoff.sequence ||
    snapshot.rows.some((row) => (row.finalized?.sequence ?? -1) > range.cutoff.sequence);
  const sections =
    range.targetLanguage.split("-")[0] === "id" ? catchUpSectionsId : catchUpSections;
  return (
    <>
      <Text color={CYAN} wrap="truncate-end">
        {[
          ...(!range.anchorAvailable ? ["mark lost"] : range.partial ? ["partial"] : []),
          ...(range.uncertain || snapshot.gaps > 0 ? ["gaps?"] : []),
          ...(newer ? [width < 60 ? "newer" : "newer speech"] : []),
          `covers ${elapsed(range.coveredFrom)}–${elapsed(range.cutoff.atMs)}` +
            (width < 60 || !range.anchorAvailable
              ? ""
              : ` since mark ${elapsed(range.anchor.atMs)}`),
        ].join(" · ")}
      </Text>
      {view.status === "pending" ? (
        <Text dimColor>Recovering context…</Text>
      ) : (
        <CatchUpClaims
          key={`${selected}:${view.claims[selected]?.text ?? ""}`}
          claims={view.claims}
          selected={selected}
          sections={sections}
          width={width}
          rows={rows - 3}
          lineCount={lineCount}
          showAll={showAll}
        />
      )}
    </>
  );
}

function explanationText(view: Extract<UnderstandView, { status: "ready" }>): string {
  const labels =
    view.range.targetLanguage.split("-")[0] === "id"
      ? { stated: "Dinyatakan", inferred: "Inferensi", unknown: "Belum diketahui" }
      : { stated: "Stated", inferred: "Inferred", unknown: "Unknown" };
  return view.claims
    .map((claim) => `${labels[claim.kind]} · ${captionText(claim.text)}`)
    .join("\n");
}

function UnderstandBody({
  view,
  snapshot,
  width,
  rows,
  lineCount,
}: {
  readonly view: UnderstandView;
  readonly snapshot: CaptionSnapshot;
  readonly width: number;
  readonly rows: number;
  readonly lineCount: number;
}): JSX.Element {
  const [offset, setOffset] = useState(0);
  if (view.status !== "ready")
    return (
      <Text wrap="truncate-end" color={AMBER}>
        {view.status === "unavailable"
          ? view.reason
          : view.range.targetLanguage.split("-")[0] === "id"
            ? "Menyiapkan penjelasan…"
            : "Preparing explanation…"}
      </Text>
    );
  const { range } = view;
  const newer =
    (snapshot.highestEvictedFinalSequence ?? -1) > range.cutoff ||
    snapshot.rows.some((row) => (row.finalized?.sequence ?? -1) > range.cutoff);
  return (
    <>
      <Text color={CYAN} wrap="truncate-end">
        {width < 60 ? "" : `${range.targetLanguage} · `}
        as of {elapsed(range.cutoffAtMs)}
        {range.omitted ? (width < 60 ? " · omitted" : " · context omitted") : ""}
        {range.uncertain ? " · uncertain" : ""}
        {newer ? " · newer" : ""} · “{captionText(view.quote)}”
      </Text>
      <ScrollViewport
        columns={width}
        rows={rows - 2}
        lineCount={lineCount}
        offset={offset}
        setOffset={setOffset}
      >
        <Text wrap="wrap">{explanationText(view)}</Text>
      </ScrollViewport>
    </>
  );
}

function responseText(view: RespondView, snapshot: CaptionSnapshot): string {
  const source = catchUpSource(snapshot, view.selected);
  const question =
    source === undefined ? "Sumber tidak tersedia" : `Pertanyaan · ${captionText(source.text)}`;
  if (view.status !== "ready") return question;
  return view.outcome === "needs-user-input"
    ? [captionText(view.explanation), question].join("\n")
    : [
        `Saran (EN) · ${captionText(view.reply)}`,
        `Makna · ${captionText(view.explanation)}`,
        question,
      ].join("\n");
}

function RespondBody({
  view,
  snapshot,
  width,
  rows,
  lineCount,
}: {
  readonly view: RespondView;
  readonly snapshot: CaptionSnapshot;
  readonly width: number;
  readonly rows: number;
  readonly lineCount: number;
}): JSX.Element {
  const [offset, setOffset] = useState(0);
  const labels = {
    grounded: "Jawaban berbasis bukti",
    clarification: "Klarifikasi",
    "needs-user-input": "Perlu masukan Anda",
  };
  const label =
    view.status === "ready"
      ? labels[view.outcome] +
        (view.omitted ? " · terbatas" : "") +
        (view.uncertain ? " · tak pasti" : "")
      : view.status === "pending"
        ? "Menyiapkan saran…"
        : view.reason;
  return (
    <>
      <Text wrap="truncate-end" color={view.status === "ready" && !view.uncertain ? CYAN : AMBER}>
        {label}
      </Text>
      <ScrollViewport
        key={`${width}:${rows}`}
        columns={width}
        rows={rows - 2}
        lineCount={lineCount}
        offset={offset}
        setOffset={setOffset}
      >
        <Text wrap="wrap">{responseText(view, snapshot)}</Text>
      </ScrollViewport>
    </>
  );
}

export type TerminalAction =
  | "cancel"
  | "stop"
  | "finish"
  | "live"
  | "history"
  | "original"
  | "diagnostics"
  | "up"
  | "down"
  | "first-caption"
  | "last-caption"
  | "mark"
  | "catch-up"
  | "understand"
  | "respond"
  | "citation"
  | "history-search"
  | "history-search-older"
  | "history-search-newer"
  | "history-search-cancel"
  | "history-search-submit"
  | "history-search-backspace"
  | { readonly type: "history-search-input"; readonly text: string };
type DispatchAction = (action: TerminalAction) => void;

function terminalAction(input: string, key: Key): TerminalAction | undefined {
  const letter = input.toLowerCase();
  if (key.eventType === "release") return undefined;
  if (key.ctrl) return letter === "c" ? "cancel" : undefined;
  if (key.meta || key.super || key.hyper) return undefined;
  if (key.escape) return "live";
  if (key.upArrow) return "up";
  if (key.downArrow) return "down";
  if (key.home) return "first-caption";
  if (key.end) return "last-caption";
  if (key.return) return "citation";
  switch (letter) {
    case "/":
      return "history-search";
    case "n":
      return "history-search-older";
    case "p":
      return "history-search-newer";
    case "q":
      return "stop";
    case "s":
      return "finish";
    case "h":
      return "history";
    case "o":
      return "original";
    case "d":
      return "diagnostics";
    case "m":
      return "mark";
    case "c":
      return "catch-up";
    case "r":
      return "respond";
    case "u":
      return "understand";
    default:
      return undefined;
  }
}

function searchAction(input: string, key: Key): TerminalAction | undefined {
  if (key.eventType === "release") return undefined;
  if (key.ctrl) return input.toLowerCase() === "c" ? "cancel" : undefined;
  if (key.meta || key.super || key.hyper) return undefined;
  if (key.escape) return "history-search-cancel";
  if (key.return) return "history-search-submit";
  if (key.backspace || key.delete) return "history-search-backspace";
  if (input !== "" && !key.tab) return { type: "history-search-input", text: input };
  return undefined;
}

function ReviewDiagnostics({
  text,
  lineCount,
  width,
  rows,
}: {
  readonly text: string;
  readonly lineCount: number;
  readonly width: number;
  readonly rows: number;
}): JSX.Element {
  const [offset, setOffset] = useState(0);
  return (
    <Box width="100%" alignItems="center" flexDirection="column">
      <Box width={width} flexDirection="column">
        <Text color={CYAN}>Completed Review · Diagnostics</Text>
        <ScrollViewport
          columns={width}
          rows={rows - 3}
          lineCount={lineCount}
          offset={offset}
          setOffset={setOffset}
        >
          <Text wrap="wrap">{text}</Text>
        </ScrollViewport>
        <KeyboardHints
          hints={[
            ["PgUp/PgDn", "page"],
            ["D/Esc", "back"],
            ["q", "exit"],
          ]}
        />
      </Box>
    </Box>
  );
}

function TerminalApp({
  state,
  layout,
  onAction,
  columns,
}: {
  readonly state: TerminalState;
  readonly layout: Layout | undefined;
  readonly onAction: DispatchAction;
  readonly columns: number;
}): JSX.Element {
  const { isRawModeSupported } = useStdin();
  const reviewingDiagnostics = state.reviewDiagnostics === true;
  const searchable = layout !== undefined && !reviewingDiagnostics && canSearchHistory(state);
  const search =
    searchable && state.historySearch?.status !== "ready" ? state.historySearch : undefined;
  usePaste((text) => onAction({ type: "history-search-input", text }), {
    isActive: isRawModeSupported && search !== undefined,
  });
  useInput(
    (input, key) => {
      const action = search === undefined ? terminalAction(input, key) : searchAction(input, key);
      if (action === undefined) return;
      if (reviewingDiagnostics) {
        if (action === "live" || action === "diagnostics") onAction("diagnostics");
        else if (action === "stop" || action === "cancel") onAction(action);
        return;
      }
      if (action === "finish" && (layout === undefined || state.liveCapture !== true)) return;
      if (
        (action === "first-caption" || action === "last-caption") &&
        (layout === undefined || !state.history || state.liveCapture !== true)
      )
        return;
      if (action === "history-search" && !searchable) return;
      if (
        (action === "history-search-older" || action === "history-search-newer") &&
        (!searchable || state.historySearch?.status !== "ready")
      )
        return;
      if (action === "mark" && !canMarkLastUnderstood(state)) return;
      onAction(action);
    },
    { isActive: isRawModeSupported },
  );

  if (layout === undefined) {
    return (
      <Text wrap="truncate-end">
        {columns >= 22 ? "Terminal too small · q" : "q exit · Resize"}
      </Text>
    );
  }
  if (layout.reviewDiagnostics !== undefined) {
    return (
      <ReviewDiagnostics {...layout.reviewDiagnostics} width={layout.width} rows={layout.rows} />
    );
  }
  if (search !== undefined) {
    return (
      <Box width="100%" alignItems="center" flexDirection="column">
        <Box width={layout.width} flexDirection="column">
          <Text color={CYAN}>Find in History</Text>
          <Text wrap="truncate-start">/ {search.query}▏</Text>
          {search.status === "no-match" && <Text color={AMBER}>No matching captions</Text>}
          <KeyboardHints
            hints={[
              ["Enter", "find"],
              ["Esc", "cancel"],
              ["Ctrl-C", "exit"],
            ]}
          />
        </Box>
      </Box>
    );
  }

  const { history } = layout;
  return (
    <Box
      width="100%"
      maxHeight={layout.rows}
      flexDirection="column"
      alignItems="center"
      overflow="hidden"
    >
      <Box width={layout.width} flexDirection="column" flexShrink={0}>
        <SessionHeader layout={layout} state={state} />
        <SessionNotices layout={layout} snapshot={state.snapshot} />
        {layout.response !== undefined ? (
          <RespondBody
            key={`${layout.response.selected.id}:${layout.response.status}`}
            view={layout.response}
            snapshot={state.snapshot}
            width={layout.width}
            rows={layout.bodyRows}
            lineCount={layout.responseLines}
          />
        ) : layout.explanation !== undefined ? (
          <UnderstandBody
            key={state.understand?.source?.id}
            view={layout.explanation}
            snapshot={state.snapshot}
            width={layout.width}
            rows={layout.bodyRows}
            lineCount={layout.explanationLines}
          />
        ) : layout.recap !== undefined && state.catchUp !== undefined ? (
          <CatchUpViewBody
            view={layout.recap}
            selected={state.catchUp.selected}
            snapshot={state.snapshot}
            width={layout.width}
            rows={layout.bodyRows}
            lineCount={layout.recapLineCount}
            showAll={layout.showAllClaims}
          />
        ) : history !== undefined ? (
          <HistoryView
            key={`${history.row.id}:${state.original}:${history.track.label}:${state.catchUp?.citation ?? "history"}`}
            {...history}
            evidenceLabel={
              state.respond?.citation !== undefined && state.respond.view !== undefined
                ? `Respond source ${state.respond.citation + 1}/${respondCitations(state.respond.view).length}`
                : state.understand?.citation !== undefined &&
                    state.understand.view?.status === "ready"
                  ? `Understand source ${state.understand.citation + 1}/${understandCitations(state.understand.view).length}`
                  : state.catchUp?.citation !== undefined
                    ? `Citation ${state.catchUp.citation + 1}/${
                        state.catchUp.view?.status === "ready"
                          ? (state.catchUp.view.claims[state.catchUp.selected]?.citations.length ??
                            0)
                          : 0
                      }`
                    : state.catchUp?.anchor?.id === history.row.id &&
                        state.catchUp.anchor.revision === history.row.revision
                      ? "History · last understood"
                      : undefined
            }
            width={layout.width}
            rows={layout.bodyRows - 2}
          />
        ) : layout.emptyLiveSession ? (
          <>
            <Text color={CYAN} wrap="truncate-end">
              {state.snapshot.status === "starting" ||
              state.snapshot.status === "running" ||
              state.snapshot.status === "settling"
                ? "Waiting for captions"
                : "Session ended without captions"}
            </Text>
            <Text dimColor wrap="truncate-end">
              {state.snapshot.audioProgressReported
                ? "Provider reported audio processed"
                : "No provider audio progress reported"}
            </Text>
          </>
        ) : layout.conversation !== undefined ? (
          <LiveView
            conversation={layout.conversation}
            original={state.original}
            rows={layout.bodyRows}
          />
        ) : (
          <Text wrap="truncate-end" color={state.expired ? AMBER : CYAN}>
            {state.expired
              ? "History item expired · ↑↓ select or Esc live"
              : "History · No captions yet"}
          </Text>
        )}
        <SessionControls
          state={state}
          history={state.history}
          layout={layout}
          exitLabel={state.snapshot.status === "completed" ? "exit" : "stop"}
        />
      </Box>
    </Box>
  );
}

export function createTerminalFrame(
  state: TerminalState,
  viewport: Viewport,
  onAction: DispatchAction,
  measureCaption = createCaptionRowMeasure(),
): JSX.Element {
  const layout =
    viewport.columns < 48 || viewport.rows < 8
      ? undefined
      : planLayout(state, viewport, measureCaption);
  return (
    <TerminalApp state={state} columns={viewport.columns} layout={layout} onAction={onAction} />
  );
}
