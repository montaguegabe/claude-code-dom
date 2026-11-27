# claude-code-dom

Proof of concept: run the stock Claude Code CLI and render its React tree in a browser as real DOM, without modifying the binary.

## Run

```sh
./claude-dom            # grid mode: a mirror of the fullscreen terminal app
./claude-dom --flow     # flow mode: a document, see below
```

Any other arguments pass through to `claude`.

Then open `http://127.0.0.1:4777/` (set `CC_DOM_PORT` for another port). The terminal UI keeps working; the browser is a second, live view of the same React tree. You can type, paste, scroll and click in the browser. `Fit window` (or `?fit` in the URL) makes the app lay itself out for the browser window instead of the terminal, which garbles the terminal view until the browser disconnects.

The server listens on `127.0.0.1` only. To reach it from another device, publish it with `tailscale serve 4777`.

## How it works

Claude Code is a Bun standalone executable. Its terminal renderer (a fork of Ink) is bundled and minified into one of about 3,000 embedded JavaScript chunks, so there is no module to swap by name. Three facts make a swap possible anyway:

1. The executable honours `BUN_OPTIONS`, so `--preload hook.js` runs our code inside the process before the CLI starts.
2. The embedded chunks are readable from inside the process at `/$bunfs/root/`.
3. Resolver plugins see dynamic `import()` and `require()` calls made by embedded code, but not static imports between embedded chunks.

`hook.js` finds the renderer chunk by a structural anchor (the `getRootHostContext` key of the React reconciler host config), then writes patched copies of that chunk and of every chunk that imports it (about 340 files, 11 MB) to `~/.cache/claude-code-dom/<build>/`, with their import specifiers pointing at each other. A resolver plugin sends the CLI's dynamic imports to those copies. The cache is built once per Claude Code build, so it survives updates by rebuilding itself.

The patch itself is two expressions. One passes the host config through a wrapper, which forwards every call to the original terminal host config and records it as an op: create, insert, remove, props, text, hidden. The other reports the text cursor, which the app declares to the renderer instead of keeping it in the tree. Ops go over a WebSocket to the page (`client.html`, `client.css`, `client.js`, plus `flow.js` for what only flow mode needs), which maps host nodes to elements: `ink-box` becomes a flexbox `div`, `ink-text` a block of text, `ink-virtual-text` a `span`, terminal borders become CSS borders, and cell counts become multiples of a measured character cell.

Input goes the other way as the bytes a terminal would send: keys, bracketed paste, and SGR mouse reports for wheel, click and hover. They are pushed into `process.stdin`, so the app's own input parser and hit testing handle them.

## Flow mode

Grid mode imitates the app's layout cell for cell, because the fullscreen app expresses four things in cells: where a click landed, how far a box is scrolled, how tall each message is (it only mounts the visible ones) and how tall the screen is. Give one message extra padding and all four drift.

`--flow` removes those dependencies instead of translating them:

- **No fullscreen.** The launcher sets `CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1`. In that mode the app keeps the whole transcript in the tree as one column, with no scroll boxes, no virtualization and no fixed height, so the page scrolls natively and the prompt is pinned with `position: sticky`.
- **Named sections.** The host tree has no semantics, but the React components above each host node carry them in their props. `hook.js` reads those from the fiber it is handed in `createInstance` and tags the element: `data-kind` (user, assistant, system), `data-part` (text, tool_use, tool_result, thinking), `data-tool`, `data-md` (prose, code, list_item, table, blockquote). It keys on prop names, which survive minification, not component names, which do not.
- **Spacing as custom properties.** The app's margins, padding and gaps reach the page as `--mt`, `--pl`, `--rg` and so on, applied by one base rule, so an ordinary theme rule replaces them on any element.
- **Clicks by element.** The app ignores mouse reports outside fullscreen, so a click names the element it hit and the hook runs the renderer's own bubbling over the `onClick` handlers above it. Clicking in the prompt places the caret.
- **Real tables.** A markdown table arrives as box-drawing text padded for a fixed number of columns. The page reads that text back into a `<table>`, keeping inline styling and alignment; anything that does not parse as a grid stays as drawn.
- **Columns in any font.** Menus and dialogs line their columns up by padding text with spaces, which only works in a monospace font. The page cuts such text at each run of spaces and sizes the run so it ends at the cell the app meant, like a tab stop. The slash menu, `/model` and `/plugins` can then be set in a proportional font and stay aligned.
- **Slots.** After the messages, the app's main column ends with a slot for the prompt and one for whatever dialog replaces it. They are marked `data-dock="prompt"` and `data-dock="dialog"`, which is what lets a theme draw each as a card and keep the prompt pinned.

What still comes from the app's column count is the prompt input, which the app wraps itself: it stays monospace at the size cells are measured in, and `Fit window` measures the prompt row, wherever the theme put it. Code, tool output and anything drawn with box characters stay monospace because their characters must line up.

To tell code blocks from prose, the launcher also passes `--settings '{"maxProseWidth":9999}'`. With a prose width set, Claude Code renders code blocks as their own boxes, and one more patch in `hook.js` passes the markdown renderer's block kind on as a prop.

## Styling

`theme.css` is loaded after the built-in styles, and saving it restyles open pages immediately (the `theme.css` button in the page turns it off for comparison). The file's header comment lists the selector hooks. The rule of thumb in grid mode: the app lays itself out on a character grid and clicks are mapped back through that grid, so anything that only paints is free (colours, radius, shadows, gradients, transitions), anything that resizes every cell together is fine (font, font size, `--rh`, body padding), and resizing individual elements makes the page drift from the layout the app believes in. In flow mode that last limit is gone: the second half of `theme.css` gives each kind of section its own spacing and type.

Every colour the app uses is routed through a custom property, so `rgb(215,119,87)` can be remapped with `--c-215-119-87`. Runs of box-drawing and block characters are stretched to the row height, so tables and the logo stay solid when rows get taller.

The picture in the header is marked `data-logo`, and the bundled theme draws `logo.svg` in its place: replace that file, or set `--logo` to another image. The app's `❯` marker is marked `.pointer`; the bundled theme hides it in flow mode and shows the selected row of a list as a pill.

## Limits

- In grid mode the terminal renderer is the layout brain: app components ask it for sizes and scroll positions, so the page is laid out on the same character grid, and tables stay box-drawing text.
- In flow mode the terminal shows the classic (non-fullscreen) app, in-app mouse features are off, and old messages are never unmounted, so a very long session means a very large page.
- Text wraps by browser rules, so long lines can break at slightly different places than in the terminal.
- Border titles and IME composition are not handled.
- The agent view is switched off by the launcher (`CLAUDE_CODE_DISABLE_AGENT_VIEW=1`): it attaches the terminal to a background session drawn by another process, so the page would go blank.
- It depends on Claude Code internals (the host config shape, a few node field names, the prop names behind the section tags). A release that changes the anchors in `hook.js` needs them updated; one that renames props leaves sections untagged but still drawn.
