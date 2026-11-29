import { Box, Text, useBoxMetrics, useInput, useStdin } from "ink";
import {
  useEffect,
  useRef,
  type Dispatch,
  type JSX,
  type ReactNode,
  type SetStateAction,
} from "react";

export function ScrollViewport({
  columns,
  rows,
  lineCount,
  offset,
  setOffset,
  children,
}: {
  readonly columns: number;
  readonly rows: number;
  readonly lineCount: number;
  readonly offset: number;
  readonly setOffset: Dispatch<SetStateAction<number>>;
  readonly children: ReactNode;
}): JSX.Element {
  const viewportRef = useRef(null);
  const contentRef = useRef(null);
  const viewport = useBoxMetrics(viewportRef);
  const content = useBoxMetrics(contentRef);
  const total = content.hasMeasured ? Math.max(1, content.height) : lineCount;
  const visible = viewport.hasMeasured ? Math.max(1, viewport.clientHeight) : Math.min(rows, total);
  const lastOffset = Math.max(0, total - visible);
  const first = Math.min(offset, lastOffset);
  const { isRawModeSupported } = useStdin();

  useEffect(() => {
    if (offset > lastOffset) setOffset((previous) => Math.min(previous, lastOffset));
  }, [lastOffset, offset, setOffset]);

  useInput(
    (_input, key) => {
      if (key.ctrl || key.meta || key.eventType === "release") return;
      const step = Math.max(1, visible - 1);
      if (key.pageUp) setOffset((previous) => Math.max(0, Math.min(previous, lastOffset) - step));
      if (key.pageDown) setOffset((previous) => Math.min(lastOffset, previous + step));
    },
    { isActive: isRawModeSupported },
  );

  return (
    <>
      <Box
        ref={viewportRef}
        width={columns}
        maxHeight={rows}
        flexDirection="column"
        flexShrink={0}
        overflow="hidden"
        contentOffsetY={first}
      >
        <Box ref={contentRef} flexDirection="column" flexShrink={0}>
          {children}
        </Box>
      </Box>
      <Text dimColor wrap="truncate-end">
        Lines {first + 1}-{Math.min(total, first + visible)}/{total}
      </Text>
    </>
  );
}
