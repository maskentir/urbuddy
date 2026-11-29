import assert from "node:assert/strict";

const csi = /^\x1b\[([0-?]*)([ -/]*)([@-~])/;
const newBuffer = () => ({ lines: [], x: 0, y: 0 });

export class TerminalViewport {
  #primary = newBuffer();
  #alternate;
  #pending = "";
  #offset = 0;
  #synchronized = false;

  frame = { offset: 0, text: "" };
  cursorVisible = true;
  alternateScrolls = 0;

  constructor(rows, columns) {
    this.rows = rows;
    this.columns = columns;
  }

  get alternate() {
    return this.#alternate !== undefined;
  }

  get #buffer() {
    return this.#alternate ?? this.#primary;
  }

  get text() {
    return Array.from({ length: this.rows }, (_, row) =>
      (this.#buffer.lines[row] ?? []).join("").trimEnd(),
    ).join("\n");
  }

  resize(rows, columns) {
    for (const buffer of [this.#primary, this.#alternate].filter(Boolean)) {
      const scroll = Math.max(0, buffer.y - rows + 1);
      buffer.lines = buffer.lines
        .slice(scroll, scroll + rows)
        .map((line) => line.slice(0, columns));
      buffer.y -= scroll;
      buffer.x = Math.min(buffer.x, columns - 1);
    }
    this.rows = rows;
    this.columns = columns;
  }

  #lineFeed() {
    const buffer = this.#buffer;
    if (buffer.y < this.rows - 1) buffer.y += 1;
    else {
      buffer.lines = buffer.lines.slice(1);
      if (this.alternate) this.alternateScrolls += 1;
    }
  }

  #control(parameters, command) {
    const buffer = this.#buffer;
    const [first = 0, second = 0] = parameters.split(";").map(Number);
    const count = first || 1;
    if (command === "m") return;
    if (command === "h" || command === "l") {
      const enabled = command === "h";
      if (parameters === "?1049") {
        this.#alternate = enabled ? { lines: [], x: buffer.x, y: buffer.y } : undefined;
      } else if (parameters === "?25") this.cursorVisible = enabled;
      else if (parameters === "?2026") {
        this.#synchronized = enabled;
        if (!enabled) this.frame = { offset: this.#offset, text: this.text };
      } else assert.equal(parameters, "?2004");
      return;
    }
    switch (command) {
      case "H":
        buffer.y = Math.min(this.rows, count) - 1;
        buffer.x = Math.min(this.columns, second || 1) - 1;
        break;
      case "G":
        buffer.x = Math.min(this.columns, count) - 1;
        break;
      case "A":
        buffer.y = Math.max(0, buffer.y - count);
        break;
      case "B":
        buffer.y = Math.min(this.rows - 1, buffer.y + count);
        break;
      case "J":
        assert.equal(first, 0);
        buffer.lines.length = Math.min(buffer.lines.length, buffer.y + 1);
        buffer.lines[buffer.y]?.splice(buffer.x);
        break;
      case "K":
        assert.equal(first, 2);
        buffer.lines[buffer.y] = [];
        break;
      default:
        assert.fail(`Unexpected PTY instruction: ${parameters}${command}`);
    }
  }

  feed(chunk) {
    this.#pending += chunk;
    let index = 0;
    while (index < this.#pending.length) {
      const character = String.fromCodePoint(this.#pending.codePointAt(index));
      const buffer = this.#buffer;
      if (character === "\x1b") {
        const match = csi.exec(this.#pending.slice(index));
        if (match === null) {
          assert.match(this.#pending.slice(index), /^\x1b(?:\[[0-?]*[ -/]*)?$/);
          break;
        }
        index += match[0].length;
        this.#offset += match[0].length;
        assert.equal(match[2], "");
        this.#control(match[1], match[3]);
        continue;
      }
      index += character.length;
      this.#offset += character.length;
      if (character === "\r") buffer.x = 0;
      else if (character === "\n") this.#lineFeed();
      else {
        assert(
          character.codePointAt(0) >= 32,
          `Unexpected PTY character: ${character.codePointAt(0)}`,
        );
        if (buffer.x >= this.columns) {
          buffer.x = 0;
          this.#lineFeed();
        }
        const line = (buffer.lines[buffer.y] ??= []);
        while (line.length < buffer.x) line.push(" ");
        line[buffer.x++] = character;
      }
    }
    this.#pending = this.#pending.slice(index);
  }

  after(offset = 0) {
    return !this.#synchronized && this.frame.offset > offset ? this.frame.text : "";
  }
}
