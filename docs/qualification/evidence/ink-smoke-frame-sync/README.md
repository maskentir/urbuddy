# Ink smoke frame synchronization evidence

Captured from the implementation through a PTY at 24x100 using
`tooling/terminal-viewport.mjs` (`ptyRelay` and `TerminalViewport`) and
`capture.mjs` in this directory:

```sh
node capture.mjs before .
node capture.mjs after .
qlmanage -t -s 1400 -o . before.svg && mv before.svg.png before.png
qlmanage -t -s 1400 -o . after.svg && mv after.svg.png after.png
```

- `before.txt`, `before.png` — `master` behavior (`67be770`).
- `after.txt`, `after.png` — this branch.

The `.txt` files are the captured viewport text. The `.png` files are renders
of that text, not operating-system screenshots. The captures contain only the
version, session id, correlation id, and timestamps: no transcript, audio, or
credential data.
