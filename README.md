# claude-code-dom

Proof of concept: run the stock Claude Code CLI and render its React tree in a browser as real DOM, without modifying the binary.

## Run

```sh
./claude-dom            # any claude arguments pass through
```

Then open `http://127.0.0.1:4777/` (set `CC_DOM_PORT` for another port). The terminal UI keeps working; the browser is a second, live view of the same React tree. You can type, paste, scroll and click in the browser. `Fit window` (or `?fit` in the URL) makes the app lay itself out for the browser window instead of the terminal, which garbles the terminal view until the browser disconnects.

The server listens on `127.0.0.1` only. To reach it from another device, publish it with `tailscale serve 4777`.

## How it works

Claude Code is a Bun standalone executable. Its terminal renderer (a fork of Ink) is bundled and minified into one of about 3,000 embedded JavaScript chunks, so there is no module to swap by name. Three facts make a swap possible anyway:

1. The executable honours `BUN_OPTIONS`, so `--preload hook.js` runs our code inside the process before the CLI starts.
2. The embedded chunks are readable from inside the process at `/$bunfs/root/`.
3. Resolver plugins see dynamic `import()` and `require()` calls made by embedded code, but not static imports between embedded chunks.

`hook.js` finds the renderer chunk by a structural anchor (the `getRootHostContext` key of the React reconciler host config), then writes patched copies of that chunk and of every chunk that imports it (about 340 files, 11 MB) to `~/.cache/claude-code-dom/<build>/`, with their import specifiers pointing at each other. A resolver plugin sends the CLI's dynamic imports to those copies. The cache is built once per Claude Code build, so it survives updates by rebuilding itself.

The patch itself is two expressions. One passes the host config through a wrapper, which forwards every call to the original terminal host config and records it as an op: create, insert, remove, props, text, hidden. The other reports the text cursor, which the app declares to the renderer instead of keeping it in the tree. Ops go over a WebSocket to `client.html`, which maps host nodes to elements: `ink-box` becomes a flexbox `div`, `ink-text` a block of text, `ink-virtual-text` a `span`, terminal borders become CSS borders, and cell counts become multiples of a measured character cell.

Input goes the other way as the bytes a terminal would send: keys, bracketed paste, and SGR mouse reports for wheel, click and hover. They are pushed into `process.stdin`, so the app's own input parser and hit testing handle them.

## Styling

`theme.css` is loaded after the built-in styles, and saving it restyles open pages immediately (the `theme.css` button in the page turns it off for comparison). The file's header comment lists the selector hooks. The rule of thumb: the app still lays itself out on a character grid and clicks are mapped back through that grid, so anything that only paints is free (colours, radius, shadows, gradients, transitions), anything that resizes every cell together is fine (font, font size, `--rh`, body padding), and resizing individual elements makes the page drift from the layout the app believes in.

Every colour the app uses is routed through a custom property, so `rgb(215,119,87)` can be remapped with `--c-215-119-87`. Runs of box-drawing and block characters are stretched to the row height, so tables and the logo stay solid when rows get taller.

## Limits

- The terminal renderer is still the layout brain. App components ask it for sizes and scroll positions, so the browser view is laid out on the same character grid (a full replacement would need a DOM-backed stand-in for those measurement APIs).
- Text wraps by browser rules, so long lines can break at slightly different places than in the terminal.
- Border titles and IME composition are not handled.
- Markdown tables arrive as box-drawing text, not as table structure, so they can be recoloured but not restyled as real tables.
- It depends on Claude Code internals (the host config shape, a few node field names). A release that changes them needs the anchors in `hook.js` updated.
