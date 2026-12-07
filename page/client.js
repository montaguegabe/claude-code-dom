"use strict";

const stage = document.getElementById("stage");
const elements = new Map(); // node id -> DOM element
const nodeTypes = new Map(); // node id -> host type
const nodeProps = new Map(); // node id -> last props, to re-apply when the terminal size changes
let terminal = { columns: 80, rows: 24 };
let mode = "grid"; // "grid": mirror of the fullscreen app; "flow": a document, see the flow rules above
let socket = null;
let cellWidth = 8.43;
let rowHeight = 17;

// ---------------------------------------------------------------- metrics

function measureCell() {
  const probe = document.getElementById("probe");
  probe.textContent = "0".repeat(200);
  const glyphs = probe.getBoundingClientRect();
  cellWidth = glyphs.width / 200;
  rowHeight = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--rh"));
  document.documentElement.style.setProperty("--cw", cellWidth + "px");
  // Stretch factor for .draw runs: row height over the real ink height of a
  // vertical line glyph, with a little overlap so segments always meet.
  const body = getComputedStyle(document.body);
  const context = document.createElement("canvas").getContext("2d");
  context.font = `${body.fontSize} ${body.fontFamily}`;
  const ink = context.measureText("\u2502");
  const inkHeight = ink.actualBoundingBoxAscent + ink.actualBoundingBoxDescent || glyphs.height;
  document.documentElement.style.setProperty("--stretch", Math.max(1, (rowHeight / inkHeight) * 1.08));
}

const cols = (n) => (typeof n === "number" ? `calc(${n} * var(--cw))` : n);
// A box N cells wide must hold N glyphs. Browsers snap box widths down to
// 1/64 or 1/60 px but not glyph advances, so an exact width can come out a
// hair narrower than its text and wrap it; a box width gets that hair back.
const span = (n) => (typeof n === "number" ? `calc(${n} * var(--cw) + 0.04px)` : n);
const rows = (n) => (typeof n === "number" ? `calc(${n} * var(--rh))` : n);

// ----------------------------------------------------------------- colors

const ANSI_NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];

function ansi256(n) {
  if (n < 16) return `var(--a${n})`;
  if (n >= 232) { const v = 8 + (n - 232) * 10; return `rgb(${v},${v},${v})`; }
  const c = n - 16, level = (x) => (x === 0 ? 0 : 55 + x * 40);
  return `rgb(${level(Math.floor(c / 36))},${level(Math.floor(c / 6) % 6)},${level(c % 6)})`;
}

function color(value) {
  if (typeof value !== "string" || value === "") return "";
  if (value.startsWith("ansi256(")) return ansi256(parseInt(value.slice(8), 10));
  if (value.startsWith("ansi:")) {
    const name = value.slice(5);
    const bright = name.endsWith("Bright");
    const index = ANSI_NAMES.indexOf(bright ? name.slice(0, -6) : name);
    return index < 0 ? "" : `var(--a${index + (bright ? 8 : 0)})`;
  }
  // Each app colour is routed through a custom property, so a theme can remap
  // it: rgb(215,119,87) becomes var(--c-215-119-87, rgb(215,119,87)).
  const rgb = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(value);
  return rgb ? `var(--c-${rgb[1]}-${rgb[2]}-${rgb[3]}, ${value})` : value;
}

// ------------------------------------------------- box style -> flexbox CSS

function sides(style, prefix) {
  const all = style[prefix], x = style[prefix + "X"], y = style[prefix + "Y"];
  return {
    top: style[prefix + "Top"] ?? y ?? all ?? 0,
    bottom: style[prefix + "Bottom"] ?? y ?? all ?? 0,
    left: style[prefix + "Left"] ?? x ?? all ?? 0,
    right: style[prefix + "Right"] ?? x ?? all ?? 0,
  };
}

const BORDER_LOOK = {
  round: { radius: "7px", width: "1px", line: "solid" },
  single: { radius: "0", width: "1px", line: "solid" },
  bold: { radius: "0", width: "2px", line: "solid" },
  double: { radius: "0", width: "3px", line: "double" },
  dashed: { radius: "0", width: "1px", line: "dashed" },
};

// A box's layout props sit in `style` up to Claude Code 2.1.326 and directly on
// the box in later builds, which also leave the renderer's defaults unsaid.
const boxStyle = (props) => props.style || props;

function applyBox(el, style) {
  const css = el.style;
  css.cssText = "";
  if (style.display === "none") css.display = "none";
  css.flexDirection = style.flexDirection || "row";
  if (style.flexWrap) css.flexWrap = style.flexWrap;
  css.flexGrow = style.flexGrow ?? 0;
  css.flexShrink = style.flexShrink ?? 1;
  if (style.flexBasis !== undefined) css.flexBasis = cols(style.flexBasis);
  if (style.alignItems) css.alignItems = style.alignItems;
  if (style.alignSelf) css.alignSelf = style.alignSelf;
  if (style.justifyContent) css.justifyContent = style.justifyContent;

  const flow = mode === "flow";
  for (const key of ["width", "minWidth", "maxWidth"]) {
    const value = style[key];
    if (value === undefined) continue;
    // In flow mode "about as wide as the terminal" means "as wide as its container".
    if (flow && typeof value === "number" && value >= terminal.columns - 16) css[key] = key === "minWidth" ? "0" : "100%";
    else css[key] = flow && key === "maxWidth" ? `min(100%, ${span(value)})` : span(value);
  }
  for (const key of ["height", "minHeight", "maxHeight"]) {
    if (style[key] === undefined || (flow && key === "maxHeight" && style[key] >= terminal.rows)) continue;
    css[key] = rows(style[key]);
  }

  const space = (name, value, unit) => { if (value) css.setProperty(name, unit(value)); };
  const margin = sides(style, "margin");
  space("--mt", margin.top, rows); space("--mr", margin.right, cols); space("--mb", margin.bottom, rows); space("--ml", margin.left, cols);

  const border = style.borderStyle
    ? { top: style.borderTop !== false, bottom: style.borderBottom !== false, left: style.borderLeft !== false, right: style.borderRight !== false }
    : null;
  const padding = sides(style, "padding");
  const pad = (side) => (typeof padding[side] === "number" ? padding[side] : 0) + (border?.[side] ? 1 : 0);
  space("--pt", pad("top"), rows); space("--pr", pad("right"), cols); space("--pb", pad("bottom"), rows); space("--pl", pad("left"), cols);
  space("--rg", style.rowGap ?? style.gap, rows); space("--cg", style.columnGap ?? style.gap, cols);

  if (style.position === "absolute") css.position = "absolute";
  if (style.top !== undefined) css.top = rows(style.top);
  if (style.bottom !== undefined) css.bottom = rows(style.bottom);
  if (style.left !== undefined) css.left = cols(style.left);
  if (style.right !== undefined) css.right = cols(style.right);

  // "scroll" boxes are scrolled by the app (wheel input goes back to it), so
  // they clip here and receive scrollTop from the op stream.
  const overflowX = style.overflowX ?? style.overflow, overflowY = style.overflowY ?? style.overflow;
  const clip = (value) => (value === "scroll" ? "hidden" : value === "hidden" ? "clip" : "visible");
  css.overflowX = overflowY === "scroll" ? "hidden" : clip(overflowX);
  css.overflowY = clip(overflowY);

  if (style.backgroundColor) css.backgroundColor = color(style.backgroundColor);
  else if (style.opaque) css.backgroundColor = "var(--bg)";

  // Attributes for theme selectors; none of them affect layout by themselves.
  const mark = (name, value) => (value ? el.setAttribute(name, value) : el.removeAttribute(name));
  mark("data-bg", style.backgroundColor ? "1" : "");
  mark("data-border", border ? String(style.borderStyle) : "");
  // An open border is a rule ("horizontal": top and/or bottom only), a bar
  // down the side ("vertical", as on a blockquote) or some other mix.
  const closed = border && border.top && border.bottom && border.left && border.right;
  const across = border && (border.top || border.bottom), down = border && (border.left || border.right);
  mark("data-open-border", !border || closed ? "" : across && !down ? "horizontal" : down && !across ? "vertical" : "mixed");
  mark("data-scroll", overflowY === "scroll" ? "1" : "");
  mark("data-direction", style.flexDirection || "row");

  el.classList.toggle("bordered", !!border);
  if (border) {
    const look = BORDER_LOOK[typeof style.borderStyle === "string" ? style.borderStyle : "single"] || BORDER_LOOK.single;
    const fallback = color(style.borderColor) || "currentColor";
    const dim = (side) => (style[`border${side}DimColor`] ?? style.borderDimColor ? "color-mix(in srgb, currentColor 35%, transparent)" : null);
    for (const [side, key] of [["Top", "t"], ["Right", "r"], ["Bottom", "b"], ["Left", "l"]]) {
      css.setProperty(`--b${key}`, border[side.toLowerCase()] ? "1" : "0");
      css.setProperty(`--bc${key}`, dim(side) || color(style[`border${side}Color`]) || fallback);
    }
    css.setProperty("--brad", closed ? look.radius : "0");
    css.setProperty("--bw", look.width);
    css.setProperty("--bstyle", look.line);
  }
}

function applyTextStyles(el, textStyles, isBlock, style) {
  const css = el.style;
  css.cssText = "";
  const ts = textStyles || {};
  let fg = color(ts.color), bg = color(ts.backgroundColor);
  if (ts.inverse) [fg, bg] = [bg || "var(--bg)", fg || "var(--fg)"];
  if (fg) css.color = fg;
  if (bg) css.backgroundColor = bg;
  // The app's own name for the colour, for theme selectors: inline code in
  // markdown is [data-color="ansi256(105)"], for example.
  if (typeof ts.color === "string") el.dataset.color = ts.color; else delete el.dataset.color;
  if (ts.bold) css.fontWeight = "600";
  if (ts.dim) css.opacity = "0.6";
  if (ts.italic) css.fontStyle = "italic";
  const lines = [ts.underline && "underline", ts.strikethrough && "line-through"].filter(Boolean);
  if (lines.length) css.textDecoration = lines.join(" ");
  if (isBlock && style) {
    css.flexGrow = style.flexGrow ?? 0;
    css.flexShrink = style.flexShrink ?? 0;
    const wrap = style.textWrap || "wrap";
    el.classList.toggle("truncate", wrap !== "wrap" && !wrap.startsWith("wrap"));
  }
}

// ------------------------------------------- text that carries ANSI escapes

const ESCAPE = /\x1b\[([0-9;:]*)m|\x1b\]8;[^;]*;([^\x07\x1b]*)(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

// Box-drawing and block characters only join up when rows are exactly one
// glyph tall. Runs of them are wrapped so CSS can stretch them to the row
// height, which keeps table lines and the logo solid at any --rh.
const DRAWING = /[\u2500-\u259F]+/g;

function appendDrawing(parent, text) {
  let last = 0;
  for (const match of text.matchAll(DRAWING)) {
    parent.append(text.slice(last, match.index));
    const run = document.createElement("span");
    run.className = "draw";
    run.textContent = match[0];
    parent.append(run);
    last = match.index + match[0].length;
  }
  parent.append(text.slice(last));
}

// The app lines columns up by padding text with spaces, which only works in a
// monospace font. Text with such a gap is cut into segments that each know
// how many cells they span (--n). alignGaps() then sizes every gap so that it
// ends at the cell the app meant, like a tab stop, whatever font the words
// before it are set in.
const GAP = / {2,}/;
const WIDE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{1F300}-\u{1FAFF}]/u;
const ZERO_WIDTH = /\p{Mn}|\p{Me}|\p{Cf}/u;

function cells(text) {
  let count = 0;
  for (const char of text) if (!ZERO_WIDTH.test(char)) count += WIDE.test(char) ? 2 : 1;
  return count;
}

function appendText(parent, text) {
  if (text.length > 400 || text.includes("\n") || !GAP.test(text)) { appendDrawing(parent, text); return; }
  for (const piece of text.split(/( {2,})/)) {
    if (piece === "") continue;
    const segment = document.createElement("span");
    segment.className = piece.trim() === "" ? "seg gap" : "seg";
    segment.style.setProperty("--n", cells(piece));
    appendDrawing(segment, piece);
    parent.append(segment);
  }
}

// A long run of one horizontal line character is a rule drawn as text.
const RULE = /([\u2500\u2501\u2550\u2504\u254C])\1{11,}/;

// Marks for theme selectors: the app's "❯" marker (prompt, your messages, the
// selected row of a list) and text made only of block characters (pictures).
const ART = /^[\s\u2580-\u259F]*[\u2580-\u259F][\s\u2580-\u259F]*$/;

function renderText(el, text) {
  el.textContent = "";
  el.classList.toggle("rule", RULE.test(text));
  el.classList.toggle("bare", /^[\u2500\u2501\u2550\u2504\u254C]+$/.test(text)); // a rule and nothing else
  el.classList.toggle("pointer", text.trim() === "\u276F");
  el.classList.toggle("art", ART.test(text));
  el.classList.toggle("pre", text.includes("\n") && GAP.test(text)); // lines the app aligned as a block
  el.classList.toggle("blank", text !== "" && text.trim() === "");
  if (text.length <= 400) el.style.setProperty("--n", cells(text)); else el.style.removeProperty("--n");
  if (!text.includes("\x1b")) { appendText(el, text); return; }
  let state = {}, href = "", last = 0;
  const emit = (chunk) => {
    if (!chunk) return;
    const span = document.createElement(href ? "a" : "span");
    if (href) { span.href = href; span.target = "_blank"; span.rel = "noreferrer"; }
    appendDrawing(span, chunk);
    applyTextStyles(span, state, false);
    el.append(span);
  };
  for (const match of text.matchAll(ESCAPE)) {
    emit(text.slice(last, match.index));
    last = match.index + match[0].length;
    if (match[2] !== undefined) href = match[2];
    else if (match[1] !== undefined) state = sgr(state, match[1]);
  }
  emit(text.slice(last));
}

function sgr(previous, params) {
  const state = { ...previous };
  const codes = params === "" ? [0] : params.split(/[;:]/).map(Number);
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i];
    const extended = () => {
      if (codes[i + 1] === 5) { const v = ansi256(codes[i + 2]); i += 2; return v; }
      if (codes[i + 1] === 2) { const v = `rgb(${codes[i + 2]},${codes[i + 3]},${codes[i + 4]})`; i += 4; return v; }
      return "";
    };
    if (c === 0) for (const key of Object.keys(state)) delete state[key];
    else if (c === 1) state.bold = true;
    else if (c === 2) state.dim = true;
    else if (c === 3) state.italic = true;
    else if (c === 4) state.underline = true;
    else if (c === 7) state.inverse = true;
    else if (c === 9) state.strikethrough = true;
    else if (c === 22) { state.bold = false; state.dim = false; }
    else if (c === 23) state.italic = false;
    else if (c === 24) state.underline = false;
    else if (c === 27) state.inverse = false;
    else if (c === 29) state.strikethrough = false;
    else if (c >= 30 && c <= 37) state.color = `var(--a${c - 30})`;
    else if (c === 38) state.color = extended();
    else if (c === 39) state.color = "";
    else if (c >= 40 && c <= 47) state.backgroundColor = `var(--a${c - 40})`;
    else if (c === 48) state.backgroundColor = extended();
    else if (c === 49) state.backgroundColor = "";
    else if (c >= 90 && c <= 97) state.color = `var(--a${c - 82})`;
    else if (c >= 100 && c <= 107) state.backgroundColor = `var(--a${c - 92})`;
  }
  return state;
}

// --------------------------------------------------------- host tree -> DOM

function createElement(id, type, props, text, tags) {
  let el;
  if (type === "#text") {
    el = document.createElement("span");
    el.className = "leaf";
    renderText(el, text ?? "");
  } else if (type === "ink-root") {
    el = document.createElement("div");
    el.className = "root";
  } else if (type === "ink-box") {
    el = document.createElement("div");
    el.className = "box";
  } else if (type === "ink-text") {
    el = document.createElement("div");
    el.className = "text";
  } else if (type === "ink-link") {
    el = document.createElement("a");
    el.target = "_blank";
    el.rel = "noreferrer";
  } else if (type === "ink-raw-ansi") {
    el = document.createElement("pre");
    el.className = "raw";
  } else {
    el = document.createElement("span");
  }
  el.dataset.id = id;
  // What the element is, read from the React components that rendered it:
  // data-kind, data-subkind, data-part, data-tool, data-md, data-lang.
  for (const [name, value] of Object.entries(tags || {})) el.dataset[name] = value;
  elements.set(id, el);
  nodeTypes.set(id, type);
  if (type !== "#text" && type !== "ink-root") applyProps(id, props || {});
  return el;
}

function applyProps(id, props) {
  const el = elements.get(id), type = nodeTypes.get(id);
  if (!el) return;
  nodeProps.set(id, props);
  if (type === "ink-box") applyBox(el, boxStyle(props));
  else if (type === "ink-text") applyTextStyles(el, props.textStyles, true, props.style || {});
  else if (type === "ink-raw-ansi") {
    renderText(el, String(props.rawText ?? ""));
    el.style.width = cols(props.rawWidth ?? 0);
    el.style.height = rows(props.rawHeight ?? 0);
  } else {
    applyTextStyles(el, props.textStyles, false);
    if (type === "ink-link" && typeof (props.href ?? props.url) === "string") el.href = props.href ?? props.url;
  }
  if (type !== "ink-box") applyRuns(el, props.runs);
  el.classList.toggle("clickable", props.onClick !== undefined);
  if (typeof props.renderComponent === "string") el.dataset.component = props.renderComponent;
  if (typeof props.keybindingScope === "string") el.dataset.scope = props.keybindingScope;
}

// Newer builds hand styled text over as a `runs` prop ([{ text, textStyles }])
// instead of child nodes. Each run is drawn as the pair of elements those child
// nodes used to make: a styled span holding a text leaf.
function applyRuns(el, runs) {
  for (const old of el.querySelectorAll(":scope > .run")) old.remove();
  if (!Array.isArray(runs)) return;
  const drawn = runs.map((run) => {
    const span = document.createElement("span"), leaf = document.createElement("span");
    span.className = "run";
    leaf.className = "leaf";
    applyTextStyles(span, run.textStyles, false);
    renderText(leaf, String(run.text ?? ""));
    span.append(leaf);
    return span;
  });
  el.prepend(...drawn);
}

function forget(el) {
  for (const gone of [el, ...el.querySelectorAll("[data-id]")]) {
    const id = Number(gone.dataset.id);
    elements.delete(id);
    nodeTypes.delete(id);
    nodeProps.delete(id);
  }
}

function applyOp(op) {
  switch (op.op) {
    case "root":
      stage.append(createElement(op.id, op.type));
      break;
    case "create":
      createElement(op.id, op.type, op.props, op.text, op.tags);
      break;
    case "insert": {
      const parent = elements.get(op.parent), child = elements.get(op.child);
      if (parent && child) parent.insertBefore(child, (op.before && elements.get(op.before)) || null);
      touch(child);
      touchGaps(child);
      break;
    }
    case "remove": {
      const el = elements.get(op.child);
      touch(el?.parentElement);
      touchGaps(el?.parentElement);
      if (el) { el.remove(); forget(el); }
      break;
    }
    case "props":
      applyProps(op.id, op.props);
      touch(elements.get(op.id));
      touchGaps(elements.get(op.id));
      break;
    case "text": {
      const el = elements.get(op.id);
      if (el) renderText(el, op.text);
      touch(el);
      touchGaps(el);
      break;
    }
    case "hidden":
      elements.get(op.id)?.classList.toggle("hidden", op.hidden);
      break;
    case "scroll":
      scrolls.set(op.id, op);
      break;
    case "cursor":
      cursor = op.cursor;
      break;
  }
}

// Scroll boxes and the text cursor depend on layout, so both are re-applied
// after every batch of ops.
const scrolls = new Map(); // node id -> { top (rows), sticky }
let cursor = null; // { id, x, y } in cells relative to the node

const caret = document.getElementById("caret");

function settle() {
  for (const table of staleTables) if (table.isConnected) rebuildTable(table);
  staleTables.clear();
  markDock();
  markLogo();
  alignGaps();
  for (const [id, scroll] of scrolls) {
    const el = elements.get(id);
    if (!el) scrolls.delete(id);
    else el.scrollTop = scroll.sticky ? el.scrollHeight : scroll.top * rowHeight;
  }
  placeCaret();
}

// The caret lives inside the element the app anchors its cursor to, so it
// moves, scrolls and stacks with the input. Like a native caret it stays solid
// while it is moving and starts blinking once it rests.
function placeCaret() {
  const anchor = cursor && elements.get(cursor.id);
  caret.hidden = !anchor;
  if (!anchor) return;
  const left = `${cursor.x * cellWidth}px`, top = `${cursor.y * rowHeight}px`;
  if (caret.parentElement === anchor && caret.style.left === left && caret.style.top === top) return;
  anchor.append(caret);
  caret.style.left = left;
  caret.style.top = top;
  caret.style.animation = "none";
  void caret.offsetWidth; // restart the blink from its visible half
  caret.style.animation = "";
}

function applySnapshot(snapshot) {
  for (const root of [...stage.querySelectorAll(".root")]) root.remove();
  elements.clear();
  nodeTypes.clear();
  nodeProps.clear();
  scrolls.clear();
  cursor = snapshot.cursor;
  terminal = snapshot.terminal;
  mode = snapshot.mode || "grid";
  const notice = document.getElementById("notice");
  notice.textContent = notice.title = snapshot.notice || "";
  notice.hidden = !snapshot.notice;
  document.documentElement.dataset.mode = mode;
  if (!localStorage.getItem("restyle-theme")) document.documentElement.dataset.theme = snapshot.theme;
  const rootIds = new Set(snapshot.roots);
  for (const node of snapshot.nodes) createElement(node.id, node.type, node.props, node.text, node.tags);
  for (const node of snapshot.nodes) {
    const el = elements.get(node.id);
    if (node.hidden) el.classList.add("hidden");
    for (const child of node.children) el.append(elements.get(child));
    if (rootIds.has(node.id)) stage.append(el);
  }
  for (const node of snapshot.nodes) if (node.scroll) scrolls.set(node.id, node.scroll);
  touch(stage);
  touchGaps(stage);
  sizeStage();
}

function sizeStage() {
  for (const root of stage.querySelectorAll(".root")) root.style.width = mode === "flow" ? "" : cols(terminal.columns);
  // Flow mode sizes boxes against the terminal's columns and rows.
  if (mode === "flow") for (const [id, props] of nodeProps) if (nodeTypes.get(id) === "ink-box") applyBox(elements.get(id), boxStyle(props));
}

// ------------------------------------------------------------- connection

// The page's files may have changed while the socket was down, with nobody to
// say so: a page that gets its connection back loads itself again.
let dropped = false;

function connect() {
  socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  socket.onopen = () => {
    if (dropped) { location.reload(); return; }
    document.getElementById("dot").classList.add("on");
    sentSize = "";
  };
  socket.onclose = () => { dropped = true; document.getElementById("dot").classList.remove("on"); setTimeout(connect, 1000); };
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    // A page resting at its end follows new output, like a terminal does.
    const page = document.scrollingElement;
    const atEnd = message.kind === "snapshot" || page.scrollHeight - page.scrollTop - page.clientHeight < 8;
    if (message.kind === "snapshot") applySnapshot(message);
    else if (message.kind === "terminal") { terminal = message.terminal; sizeStage(); }
    else if (message.kind === "ops") for (const op of message.ops) applyOp(op);
    else if (message.kind === "changed") { changed(message.name); return; }
    settle();
    // In flow mode the dock may have appeared or changed width with any message.
    if (fitting && (mode === "flow" || message.kind === "snapshot")) sendSize();
    if (mode === "flow" && atEnd) page.scrollTop = page.scrollHeight;
  };
}

// Live styling loop: theme.css is swapped in place, and since it may change
// the cell size, the grid is measured again afterwards.
function changed(name) {
  if (name !== "theme.css") { location.reload(); return; }
  const link = document.getElementById("user-theme");
  link.onload = () => { measureCell(); touchGaps(stage); settle(); if (fitting) sendSize(); };
  link.href = `theme.css?${Date.now()}`;
}

function send(message) {
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

const sendInput = (data) => send({ kind: "input", data });

// --------------------------------------------- keyboard -> terminal bytes

const KEYS = {
  Enter: "\r", Backspace: "\x7f", Tab: "\t", Escape: "\x1b", Delete: "\x1b[3~",
  ArrowUp: "\x1b[A", ArrowDown: "\x1b[B", ArrowRight: "\x1b[C", ArrowLeft: "\x1b[D",
  Home: "\x1b[H", End: "\x1b[F", PageUp: "\x1b[5~", PageDown: "\x1b[6~",
};

function bytesFor(event) {
  if (event.metaKey) return null; // leave Cmd shortcuts (copy, paste, reload) to the browser
  const { key } = event;
  if (key === "Enter" && (event.shiftKey || event.altKey)) return "\x1b\r";
  if (key === "Tab" && event.shiftKey) return "\x1b[Z";
  if (key === "Backspace" && event.altKey) return "\x1b\x7f";
  if (event.altKey && key === "ArrowLeft") return "\x1bb";
  if (event.altKey && key === "ArrowRight") return "\x1bf";
  if (KEYS[key]) return KEYS[key];
  if (key.length !== 1) return null;
  if (event.ctrlKey) {
    const code = key.toUpperCase().charCodeAt(0);
    return code >= 64 && code <= 95 ? String.fromCharCode(code - 64) : null;
  }
  return event.altKey ? "\x1b" + key : key;
}

// Select all applies to the field being typed in: the prompt, or a search box
// in a dialog. The app has no selection of its own, so the browser's is used,
// and typing over it, erasing it or cutting it empties the field first.

function activeField() {
  if (caret.hidden || caret.getClientRects().length === 0) return null; // no caret, or it sits on a list row
  return caret.closest('[data-kind="prompt-input"]') ?? caret.parentElement;
}

function fieldSelected() {
  const field = activeField(), selection = getSelection();
  if (!field || selection.isCollapsed || !field.contains(selection.anchorNode) || !field.contains(selection.focusNode)) return false;
  const squeeze = (text) => text.replace(/\s+/g, "");
  return squeeze(field.textContent) !== "" && squeeze(selection.toString()) === squeeze(field.textContent);
}

// Ctrl+U erases back to the start of the line and Ctrl+K on to its end; at an
// edge each one joins the neighbouring line instead. Enough of both empties
// the field wherever the cursor is.
function clearField() {
  const field = activeField();
  const lines = Math.max(field.textContent.split("\n").length, Math.round(field.getBoundingClientRect().height / rowHeight));
  sendInput("\x15".repeat(lines * 2) + "\x0b".repeat(lines * 2));
  getSelection().removeAllRanges();
}

document.addEventListener("keydown", (event) => {
  if (event.target instanceof HTMLButtonElement) return;
  if (event.metaKey && event.key === "a") {
    const field = activeField();
    if (!field) return; // nothing is being typed into: the browser selects the page
    event.preventDefault();
    getSelection().selectAllChildren(field);
    return;
  }
  const data = bytesFor(event);
  if (data === null) return;
  event.preventDefault();
  if (fieldSelected()) {
    const typed = data.length === 1 && data >= " " && data !== "\x7f";
    if (typed || event.key === "Backspace" || event.key === "Delete") {
      clearField();
      if (typed) sendInput(data);
      return;
    }
    getSelection().removeAllRanges();
  }
  sendInput(data);
});

document.addEventListener("paste", (event) => {
  const text = event.clipboardData.getData("text");
  if (text && fieldSelected()) clearField();
  if (text) sendInput(`\x1b[200~${text}\x1b[201~`);
  event.preventDefault();
});

document.addEventListener("cut", (event) => {
  if (!fieldSelected()) return;
  event.clipboardData.setData("text/plain", getSelection().toString());
  event.preventDefault();
  clearField();
});

// Grid mode: mouse -> SGR mouse reports at the cell under it. Flow mode: the
// page scrolls natively and a click names the element it landed on.

function cellAt(event) {
  const rect = stage.getBoundingClientRect();
  return {
    column: Math.max(1, Math.floor((event.clientX - rect.left) / cellWidth) + 1),
    row: Math.max(1, Math.floor((event.clientY - rect.top) / rowHeight) + 1),
  };
}

let wheelRemainder = 0;
stage.addEventListener("wheel", (event) => {
  if (mode === "flow") return;
  event.preventDefault();
  wheelRemainder += event.deltaY;
  const { column, row } = cellAt(event);
  let out = "";
  while (Math.abs(wheelRemainder) >= rowHeight) {
    const down = wheelRemainder > 0;
    out += `\x1b[<${down ? 65 : 64};${column};${row}M`;
    wheelRemainder += down ? -rowHeight : rowHeight;
  }
  if (out) sendInput(out);
}, { passive: false });

stage.addEventListener("click", (event) => {
  if (!getSelection().isCollapsed || event.target.closest("a")) return; // keep native selection and links
  if (mode === "flow") {
    const el = event.target.closest(".clickable") && event.target.closest(".box, .text, .raw");
    if (!el) return;
    const rect = el.getBoundingClientRect();
    send({
      kind: "click", id: Number(el.dataset.id),
      x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height,
      mods: { shift: event.shiftKey, alt: event.altKey, ctrl: event.ctrlKey },
    });
    return;
  }
  const { column, row } = cellAt(event);
  sendInput(`\x1b[<0;${column};${row}M\x1b[<0;${column};${row}m`);
});

let lastHover = "";
stage.addEventListener("mousemove", (event) => {
  if (event.buttons || mode === "flow") return;
  const { column, row } = cellAt(event);
  const key = `${column};${row}`;
  if (key === lastHover) return;
  lastHover = key;
  sendInput(`\x1b[<35;${key}M`);
});

// ------------------------------------------------------------------ chrome

// The desktop app opens the page with ?app. Its window is the only view of the
// session, so the app is always laid out for that window and there is no switch.
const address = new URLSearchParams(location.search);
const onlyView = address.has("app");
let fitting = onlyView || localStorage.getItem("restyle-fit") === "1" || address.has("fit");

let sentSize = "";
const bar = document.getElementById("bar");

function sendSize() {
  const width = fitting ? fitWidth() : 0;
  if (width === null) return; // nothing to measure right now: keep the size already sent
  const size = fitting ? { columns: Math.floor(width / cellWidth), rows: Math.floor(available("Top", "Bottom", innerHeight - bar.offsetHeight) / rowHeight) } : null;
  if (JSON.stringify(size) === sentSize) return;
  sentSize = JSON.stringify(size);
  send({ kind: "resize", size });
}

// The width the app should lay itself out for. In flow mode that is the row
// holding the prompt input, wherever a theme has put it: the prompt is where
// the app wraps text itself, so it needs exactly the columns it believes in.
function fitWidth() {
  if (mode !== "flow") return available("Left", "Right", document.documentElement.clientWidth);
  let row = stage.querySelector('[data-kind="prompt-input"]');
  while (row && row.parentElement.dataset.direction !== "column") row = row.parentElement;
  if (row) return row.clientWidth;
  // A dialog is open in the prompt's place. Keep the size already sent; a page
  // that has sent none yet measures the dialog's own frame.
  const card = stage.querySelector('[data-dock="dialog"] > .box');
  if (sentSize !== "" || !card) return null;
  const style = getComputedStyle(card);
  return card.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
}

// Window space minus body padding, so a theme can put margins around the app.
function available(before, after, total) {
  const style = getComputedStyle(document.body);
  return total - parseFloat(style[`padding${before}`]) - parseFloat(style[`padding${after}`]);
}

function showFit() {
  document.getElementById("fit").setAttribute("aria-pressed", String(fitting));
}

document.getElementById("fit").hidden = onlyView;

document.getElementById("fit").addEventListener("click", () => {
  fitting = !fitting;
  localStorage.setItem("restyle-fit", fitting ? "1" : "0");
  showFit();
  sendSize();
});

document.getElementById("theme").addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  localStorage.setItem("restyle-theme", next);
});

document.getElementById("styled").addEventListener("click", (event) => {
  const link = document.getElementById("user-theme");
  link.disabled = !link.disabled;
  event.currentTarget.setAttribute("aria-pressed", String(!link.disabled));
  measureCell();
  touchGaps(stage);
  settle();
  if (fitting) sendSize();
});

let resizeTimer = 0;
addEventListener("resize", () => {
  if (!fitting) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(sendSize, 120);
});

const savedTheme = localStorage.getItem("restyle-theme");
if (savedTheme) document.documentElement.dataset.theme = savedTheme;
document.fonts.ready.then(() => {
  measureCell();
  showFit();
  connect();
});
