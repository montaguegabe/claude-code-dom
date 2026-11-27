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

function applyBox(el, style) {
  const css = el.style;
  css.cssText = "";
  if (style.display === "none") css.display = "none";
  css.flexDirection = style.flexDirection || "row";
  if (style.flexWrap) css.flexWrap = style.flexWrap;
  css.flexGrow = style.flexGrow ?? 0;
  css.flexShrink = style.flexShrink ?? 0;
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

function appendText(parent, text) {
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

// A long run of one horizontal line character is a rule drawn as text.
const RULE = /([\u2500\u2501\u2550\u2504\u254C])\1{11,}/;

function renderText(el, text) {
  el.textContent = "";
  el.classList.toggle("rule", RULE.test(text));
  if (!text.includes("\x1b")) { appendText(el, text); return; }
  let state = {}, href = "", last = 0;
  const emit = (chunk) => {
    if (!chunk) return;
    const span = document.createElement(href ? "a" : "span");
    if (href) { span.href = href; span.target = "_blank"; span.rel = "noreferrer"; }
    appendText(span, chunk);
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
  if (type === "ink-box") applyBox(el, props.style || {});
  else if (type === "ink-text") applyTextStyles(el, props.textStyles, true, props.style || {});
  else if (type === "ink-raw-ansi") {
    renderText(el, String(props.rawText ?? ""));
    el.style.width = cols(props.rawWidth ?? 0);
    el.style.height = rows(props.rawHeight ?? 0);
  } else {
    applyTextStyles(el, props.textStyles, false);
    if (type === "ink-link" && typeof (props.href ?? props.url) === "string") el.href = props.href ?? props.url;
  }
  el.classList.toggle("clickable", props.onClick !== undefined);
  if (typeof props.renderComponent === "string") el.dataset.component = props.renderComponent;
  if (typeof props.keybindingScope === "string") el.dataset.scope = props.keybindingScope;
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
      break;
    }
    case "remove": {
      const el = elements.get(op.child);
      touch(el?.parentElement);
      if (el) { el.remove(); forget(el); }
      break;
    }
    case "props":
      applyProps(op.id, op.props);
      touch(elements.get(op.id));
      break;
    case "text": {
      const el = elements.get(op.id);
      if (el) renderText(el, op.text);
      touch(el);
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

// ------------------------------------------------ tables, rebuilt as tables

// The app draws a markdown table as text: box characters and cells padded with
// spaces for a fixed number of columns. In flow mode that text is read back
// into a real <table>, which then sizes itself and can be styled like one.
// Anything that does not parse as a grid stays as the app drew it.
const TABLE = '[data-md="table"]';
const staleTables = new Set();

function touch(el) {
  if (mode !== "flow" || !el) return;
  const inside = el.closest(TABLE);
  if (inside) staleTables.add(inside);
  for (const table of el.querySelectorAll(TABLE)) staleTables.add(table);
}

// The text as lines of { text, style, href } pieces, keeping inline styling.
function styledLines(source) {
  const lines = [[]];
  const walker = document.createTreeWalker(source, NodeFilter.SHOW_TEXT);
  for (let leaf = walker.nextNode(); leaf; leaf = walker.nextNode()) {
    let style = "", href = "", color = "";
    for (let at = leaf.parentElement; at !== source; at = at.parentElement) {
      style = at.style.cssText + style;
      href ||= at.getAttribute("href") || "";
      color ||= at.dataset.color || "";
    }
    leaf.data.split("\n").forEach((text, index) => {
      if (index > 0) lines.push([]);
      if (text) lines.at(-1).push({ text, style, href, color });
    });
  }
  return lines;
}

function readGrid(source) {
  const rows = [];
  let row = null;
  for (const line of styledLines(source)) {
    const plain = line.map((piece) => piece.text).join("").trim();
    if (plain === "") continue;
    if (/^[\u250c\u251c\u2514][\u2500\u252c\u253c\u2534]+[\u2510\u2524\u2518]$/.test(plain)) { row = null; continue; }
    if (!plain.startsWith("\u2502") || !plain.endsWith("\u2502")) return null;
    const cells = [[]];
    for (const piece of line) {
      piece.text.split("\u2502").forEach((text, index) => {
        if (index > 0) cells.push([]);
        if (text) cells.at(-1).push({ ...piece, text });
      });
    }
    const inner = cells.slice(1, -1);
    if (!row) rows.push((row = inner.map(() => ({ pieces: [], align: "" }))));
    if (inner.length !== row.length) return null;
    inner.forEach((pieces, index) => {
      if (pieces.every((piece) => piece.text.trim() === "")) return;
      const cell = row[index];
      // The padding the app put around the first line says how the column is aligned.
      const lead = pieces[0].text.match(/^ */)[0].length, trail = pieces.at(-1).text.match(/ *$/)[0].length;
      if (cell.pieces.length === 0 && lead > 1) cell.align = trail > 1 ? "center" : "right";
      pieces[0] = { ...pieces[0], text: pieces[0].text.trimStart() };
      pieces[pieces.length - 1] = { ...pieces.at(-1), text: pieces.at(-1).text.trimEnd() };
      // A cell the app wrapped over several lines becomes one paragraph again.
      if (cell.pieces.length > 0) cell.pieces.push({ text: " ", style: "" });
      cell.pieces.push(...pieces);
    });
  }
  return rows.length > 1 ? rows : null;
}

function rebuildTable(box) {
  const source = box.querySelector(":scope > .text");
  const grid = source && readGrid(source);
  box.querySelector(":scope > .md-table")?.remove();
  source?.classList.toggle("replaced", !!grid);
  if (!grid) return;
  const table = document.createElement("table");
  table.className = "md-table";
  grid.forEach((cells, rowIndex) => {
    const tr = table.insertRow();
    for (const { pieces, align } of cells) {
      const cell = tr.appendChild(document.createElement(rowIndex === 0 ? "th" : "td"));
      if (rowIndex > 0) cell.style.textAlign = align; // the app centres every header
      for (const piece of pieces) {
        const span = cell.appendChild(document.createElement(piece.href ? "a" : "span"));
        if (piece.href) { span.href = piece.href; span.target = "_blank"; span.rel = "noreferrer"; }
        if (piece.color) span.dataset.color = piece.color;
        span.style.cssText = piece.style;
        span.textContent = piece.text;
      }
    }
  });
  box.append(table);
}

// Scroll boxes and the text cursor depend on layout, so both are re-applied
// after every batch of ops.
const scrolls = new Map(); // node id -> { top (rows), sticky }
let cursor = null; // { id, x, y } in cells relative to the node

function settle() {
  for (const table of staleTables) if (table.isConnected) rebuildTable(table);
  staleTables.clear();
  markDock();
  for (const [id, scroll] of scrolls) {
    const el = elements.get(id);
    if (!el) scrolls.delete(id);
    else el.scrollTop = scroll.sticky ? el.scrollHeight : scroll.top * rowHeight;
  }
  const caret = document.getElementById("caret");
  const anchor = cursor && elements.get(cursor.id);
  caret.hidden = !anchor;
  if (anchor) {
    const rect = anchor.getBoundingClientRect(), origin = stage.getBoundingClientRect();
    caret.style.left = rect.left - origin.left + cursor.x * cellWidth + "px";
    caret.style.top = rect.top - origin.top + cursor.y * rowHeight + "px";
  }
  document.getElementById("stats").textContent = `${elements.size} nodes · ${terminal.columns}×${terminal.rows}`;
}

// The dock is the part of the main column that holds the prompt: its rules,
// the input, the status line and whatever menu or dialog opens there.
function markDock() {
  const input = stage.querySelector('[data-kind="prompt-input"]');
  let dock = input;
  while (dock && dock.parentElement?.dataset.scope !== "Global") dock = dock.parentElement;
  for (const old of stage.querySelectorAll("[data-dock]")) if (old !== dock) old.removeAttribute("data-dock");
  dock?.setAttribute("data-dock", "");
  return dock;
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
  document.documentElement.dataset.mode = mode;
  if (!localStorage.getItem("ccdom-theme")) document.documentElement.dataset.theme = snapshot.theme;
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
  sizeStage();
}

function sizeStage() {
  for (const root of stage.querySelectorAll(".root")) root.style.width = mode === "flow" ? "" : cols(terminal.columns);
  // Flow mode sizes boxes against the terminal's columns and rows.
  if (mode === "flow") for (const [id, props] of nodeProps) if (nodeTypes.get(id) === "ink-box") applyBox(elements.get(id), props.style || {});
}

// ------------------------------------------------------------- connection

function connect() {
  socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  socket.onopen = () => { document.getElementById("dot").classList.add("on"); sentSize = ""; if (fitting) sendSize(); };
  socket.onclose = () => { document.getElementById("dot").classList.remove("on"); setTimeout(connect, 1000); };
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
    if (mode !== "flow") return;
    if (fitting) sendSize(); // the dock may have appeared or changed width
    if (atEnd) page.scrollTop = page.scrollHeight;
  };
}

// Live styling loop: theme.css is swapped in place, and since it may change
// the cell size, the grid is measured again afterwards.
function changed(name) {
  if (name !== "theme.css") { location.reload(); return; }
  const link = document.getElementById("user-theme");
  link.onload = () => { measureCell(); settle(); if (fitting) sendSize(); };
  link.href = `/theme.css?${Date.now()}`;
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

document.addEventListener("keydown", (event) => {
  if (event.target instanceof HTMLButtonElement) return;
  const data = bytesFor(event);
  if (data === null) return;
  event.preventDefault();
  sendInput(data);
});

document.addEventListener("paste", (event) => {
  const text = event.clipboardData.getData("text");
  if (text) sendInput(`\x1b[200~${text}\x1b[201~`);
  event.preventDefault();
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

let fitting = localStorage.getItem("ccdom-fit") === "1" || new URLSearchParams(location.search).has("fit");

let sentSize = "";

function sendSize() {
  const size = fitting ? { columns: Math.floor(fitWidth() / cellWidth), rows: Math.floor(available("Top", "Bottom", innerHeight) / rowHeight) } : null;
  if (JSON.stringify(size) === sentSize) return;
  sentSize = JSON.stringify(size);
  send({ kind: "resize", size });
}

// The width the app should lay itself out for. In flow mode that is the row
// holding the prompt input, wherever a theme has put it: the prompt is where
// the app wraps text itself, so it needs exactly the columns it believes in.
function fitWidth() {
  let row = mode === "flow" ? stage.querySelector('[data-kind="prompt-input"]') : null;
  while (row && row.parentElement.dataset.direction !== "column") row = row.parentElement;
  return row ? row.clientWidth : available("Left", "Right", document.documentElement.clientWidth);
}

// Window space minus body padding, so a theme can put margins around the app.
function available(before, after, total) {
  const style = getComputedStyle(document.body);
  return total - parseFloat(style[`padding${before}`]) - parseFloat(style[`padding${after}`]);
}

function showFit() {
  document.getElementById("fit").setAttribute("aria-pressed", String(fitting));
}

document.getElementById("fit").addEventListener("click", () => {
  fitting = !fitting;
  localStorage.setItem("ccdom-fit", fitting ? "1" : "0");
  showFit();
  sendSize();
});

document.getElementById("theme").addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  localStorage.setItem("ccdom-theme", next);
});

document.getElementById("styled").addEventListener("click", (event) => {
  const link = document.getElementById("user-theme");
  link.disabled = !link.disabled;
  event.currentTarget.setAttribute("aria-pressed", String(!link.disabled));
  measureCell();
  settle();
  if (fitting) sendSize();
});

let resizeTimer = 0;
addEventListener("resize", () => {
  if (!fitting) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(sendSize, 120);
});

const savedTheme = localStorage.getItem("ccdom-theme");
if (savedTheme) document.documentElement.dataset.theme = savedTheme;
document.fonts.ready.then(() => {
  measureCell();
  showFit();
  connect();
});
