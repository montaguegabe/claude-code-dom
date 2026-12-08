# claude-code-restyle

The Claude Code CLI is the most capable coding agent I have used, and it looks like every other terminal app: one font, one size, tables drawn with box characters. claude-code-restyle keeps that CLI and draws its interface a second time in a browser, as real HTML elements that one CSS file restyles.

![Claude Code drawn as a page in a window of its own, in a dark theme: the welcome header, two prompts with a reply, and the plugins panel](assets/screenshot.png)

It runs the Claude Code you already have and renders its React tree in the page, without modifying the binary. The terminal keeps working; the page is a live view of the same app that you can type, paste, scroll and click in.

There is a [live demo you can restyle in your browser](https://claude-code-restyle.gabemontague.com/).

This is an unofficial project. It is not affiliated with or endorsed by Anthropic.

## Run

```sh
npx claude-code-restyle
```

or install it once and use the `claude-restyle` command:

```sh
npm install -g claude-code-restyle
claude-restyle
```

It prints the page's address (`http://127.0.0.1:4777/`, or the next free port) and opens it in your browser. Every argument that does not start with `--ui-` is passed to `claude`, so `claude-restyle --model sonnet --continue` works as you would expect. Running plain `claude` is unaffected.

| Option | What it does |
| --- | --- |
| `--ui-grid` | Mirror the fullscreen terminal app cell for cell. The default is a flowing document; see [The document view](#the-document-view). |
| `--ui-theme` | Print the path of your theme file and exit. |
| `--ui-port <n>` | Serve the page on this port instead of the first free one from 4777. |
| `--ui-host <name>` | Also accept the page through this host name. See [From another device](#from-another-device). |
| `--ui-no-open` | Do not open the page in a browser. It is also left closed when you are signed in over SSH. |
| `--ui-help` | List these options. |

`CLAUDE_BIN` names another `claude` to run.

### What it needs

- The native Claude Code install (the single executable that `claude install` or the install script gives you), signed in as usual. The older npm install runs on Node and cannot be hooked.
- Node 18 or later, for the launcher.
- macOS or Linux. Day-to-day use has only been on macOS; on Linux it has been checked as far as starting and drawing the first screens (Debian, arm64). Windows is not supported yet.

If a Claude Code update moves what the hook patches, `claude-restyle` says so and starts plain `claude` instead. If the update is merely newer than the last one this release was tested with, the page says so in its top bar and carries on.

### Mac app

There is also a Mac app for Apple silicon: [download the disk image](https://claude-code-restyle-downloads.s3.amazonaws.com/Claude-Code-Restyle-mac-arm64.dmg). It asks for a folder, runs Claude Code there and shows the session in a window of its own. File > New Window starts another session. It needs the same two things as the command, Claude Code and Node, and uses the same `~/.claude-restyle/theme.css`. Its source is in [`app/`](app/).

### Your own look

The first run puts a copy of the bundled look at `~/.claude-restyle/theme.css`. That file is yours: saving it restyles open pages at once, and since Claude Code is the thing running, you can ask it to do the editing: "make ~/.claude-restyle/theme.css look like a paper notebook". A `logo.svg` in the same folder replaces the picture in the header. See [Styling](#styling) for what the file can reach.

Updates never overwrite your changes. While the file is still exactly the copy that was put there, a release with a newer look brings it up to date; from your first edit on it is left alone. Delete it to start again from the bundled look.

### From another device

The page is a keyboard into your Claude Code session, so the server listens on `127.0.0.1` only and answers only its own page: a request with another site's `Origin`, another `Host`, or a proxy's forwarding headers is refused.

To use the page from another device, put a tunnel or proxy you trust in front of it and name the host it will be reached through:

```sh
claude-restyle --ui-host my-mac.example.ts.net
tailscale serve --bg 4777
```

With `--ui-host`, every request needs the secret token in the link that `claude-restyle` prints (it moves to a cookie on the first visit). The token is new on each run unless you set `CLAUDE_RESTYLE_TOKEN`. The server still listens on `127.0.0.1` only; it is the tunnel that carries the page.

In the page, `Fit window` (or `?fit` in the address) makes the app lay itself out for the browser window instead of the terminal, which garbles the terminal view until the browser disconnects.

## How it works

[A three-minute video explains the mechanism](https://github.com/montaguegabe/claude-code-restyle/releases/download/v0.1.0/claude-code-restyle-explainer.mp4)

Claude Code is a Bun standalone executable. Its terminal renderer (a fork of Ink) is bundled and minified into one of about 3,000 embedded JavaScript chunks, so there is no module to swap by name. Three facts make a swap possible anyway:

1. The executable honours `BUN_OPTIONS`, so `--preload hook.js` runs our code inside the process before the CLI starts. That is all `bin/claude-restyle.js` does beyond choosing a port: it sets that variable and runs `claude`.
2. The embedded chunks are readable from inside the process at `/$bunfs/root/`.
3. Resolver plugins see dynamic `import()` and `require()` calls made by embedded code, but not static imports between embedded chunks.

`hook.js` finds the renderer chunk by a structural anchor (the `getRootHostContext` key of the React reconciler host config), then writes patched copies of that chunk and of every chunk that imports it (about 340 files, 11 MB) to `~/.cache/claude-code-restyle/<build>/`, with their import specifiers pointing at each other. A resolver plugin sends the CLI's dynamic imports to those copies. The cache is built once per Claude Code build, so it survives updates by rebuilding itself.

The patch itself is two expressions. One passes the host config through a wrapper, which forwards every call to the original terminal host config and records it as an op: create, insert, remove, props, text, hidden. The other reports the text cursor, which the app declares to the renderer instead of keeping it in the tree. Ops go over a WebSocket to the page (in `page/`: `client.html`, `client.css`, `client.js`, plus `flow.js` for what only the document view needs), which maps host nodes to elements: `ink-box` becomes a flexbox `div`, `ink-text` a block of text, `ink-virtual-text` a `span`, terminal borders become CSS borders, and cell counts become multiples of a measured character cell.

Input goes the other way as the bytes a terminal would send: keys, bracketed paste, and SGR mouse reports for wheel, click and hover. They are pushed into `process.stdin`, so the app's own input parser and hit testing handle them.

## The document view

Grid mode (`--ui-grid`) imitates the app's layout cell for cell, because the fullscreen app expresses four things in cells: where a click landed, how far a box is scrolled, how tall each message is (it only mounts the visible ones) and how tall the screen is. Give one message extra padding and all four drift.

The default view, called flow mode in the code, removes those dependencies instead of translating them:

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

`theme.css` (yours in `~/.claude-restyle/`, which starts as a copy of the bundled `page/theme.css`) is loaded after the built-in styles, and saving it restyles open pages immediately (the `theme.css` button in the page turns it off for comparison). The file's header comment lists the selector hooks. The rule of thumb in grid mode: the app lays itself out on a character grid and clicks are mapped back through that grid, so anything that only paints is free (colours, radius, shadows, gradients, transitions), anything that resizes every cell together is fine (font, font size, `--rh`, body padding), and resizing individual elements makes the page drift from the layout the app believes in. In flow mode that last limit is gone: the second half of `theme.css` gives each kind of section its own spacing and type.

Every colour the app uses is routed through a custom property, so `rgb(215,119,87)` can be remapped with `--c-215-119-87`. Runs of box-drawing and block characters are stretched to the row height, so tables and the logo stay solid when rows get taller.

The picture in the header is marked `data-logo`, and the bundled theme draws `logo.svg` in its place: put your own `logo.svg` in `~/.claude-restyle/`, or set `--logo` to another image. The app's `❯` marker is marked `.pointer`; the bundled theme hides it in flow mode and shows the selected row of a list as a pill.

## Limits

- In grid mode the terminal renderer is the layout brain: app components ask it for sizes and scroll positions, so the page is laid out on the same character grid, and tables stay box-drawing text.
- In flow mode the terminal shows the classic (non-fullscreen) app, in-app mouse features are off, and old messages are never unmounted, so a very long session means a very large page.
- Text wraps by browser rules, so long lines can break at slightly different places than in the terminal.
- Border titles and IME composition are not handled.
- The agent view is switched off by the launcher (`CLAUDE_CODE_DISABLE_AGENT_VIEW=1`): it attaches the terminal to a background session drawn by another process, so the page would go blank.
- The patched copies live in `~/.cache/claude-code-restyle/`, about 11 MB per Claude Code build; those of builds not started for two weeks are removed when a new one is written.
- It depends on Claude Code internals (the host config shape, a few node field names, the prop names behind the section tags). A release that changes the anchors in `hook.js` needs them updated; one that renames props leaves sections untagged but still drawn.

## License

MIT. See [LICENSE](LICENSE).
