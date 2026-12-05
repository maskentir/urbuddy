import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ptyRelay, TerminalViewport } from "../../../../tooling/terminal-viewport.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..", "..", "..");
const [label = "capture", outDir = here] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });

const viewport = new TerminalViewport(24, 100);

const child = spawn(
  "python3",
  [
    "-c",
    ptyRelay,
    process.execPath,
    "--import",
    "tsx",
    resolve(root, "src", "bootstrap", "main.ts"),
    "--ink-smoke",
    "--ink-dwell-ms",
    "400",
  ],
  {
    cwd: root,
    env: {
      ...process.env,
      URBUDDY_PTY_ROWS: "24",
      URBUDDY_PTY_COLUMNS: "100",
      URBUDDY_PTY_PREFILL: "0",
    },
    stdio: ["pipe", "pipe", "pipe"],
  },
);

child.stdout.setEncoding("utf8").on("data", (chunk) => {
  viewport.feed(chunk);
});
child.stderr.setEncoding("utf8").on("data", () => {
  return;
});

child.on("exit", (code) => {
  const text = viewport.text;
  writeFileSync(`${outDir}/${label}.txt`, `${text}\n`);

  const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const lines = escaped.split("\n");
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="1400">`,
    `<rect width="1400" height="1400" fill="#101418"/>`,
    ...lines.map(
      (line, index) =>
        `<text x="28" y="${56 + index * 22}" font-family="Menlo, monospace" font-size="14" fill="#e6e6e6" xml:space="preserve">${line}</text>`,
    ),
    "</svg>",
  ].join("\n");
  writeFileSync(`${outDir}/${label}.svg`, svg);

  process.stdout.write(
    `${JSON.stringify({ label, exit: code, hasMarker: /frame committed/.test(text) })}\n`,
  );
  process.stdout.write(`rasterize: qlmanage -t -s 1400 -o ${outDir} ${outDir}/${label}.svg\n`);
});
