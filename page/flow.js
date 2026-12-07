"use strict";

// What turns the mirrored tree into a document in flow mode: columns the app
// aligned with spaces, markdown tables, and the marks a theme styles by
// (the prompt and dialog slots, the header picture). Loaded after client.js,
// whose state it shares: stage, mode, cellWidth, caret.

// Lines whose space-aligned columns need laying out again. A line is one text,
// or the row box whose texts sit side by side: the app also pads a column by
// putting a text of spaces next to it.
const staleLines = new Set();
const lineOf = (text) => (text.parentElement?.dataset.direction === "row" ? text.parentElement : text);

function touchGaps(el) {
  if (mode !== "flow" || !el) return;
  const text = el.closest(".text");
  if (text) staleLines.add(lineOf(text));
  else if (el.querySelectorAll) for (const inner of el.querySelectorAll(".text:has(.gap)")) staleLines.add(lineOf(inner));
}

function alignGaps() {
  const plans = [], floors = [];
  for (const line of staleLines) {
    if (!line.isConnected || line.closest("[data-md]")) continue; // prose flows freely
    let cellsSoFar = 0, wordsWidth = 0, gapsWidth = 0, gapCount = 0, onlyTexts = true;
    for (const text of line.matches(".text") ? [line] : line.children) {
      if (text === caret) continue;
      if (!text.matches(".text")) { cellsSoFar = wordsWidth = gapsWidth = 0; onlyTexts = false; continue; } // a box sizes itself
      for (const piece of text.querySelectorAll(".seg, .leaf:not(:has(.seg))")) {
        cellsSoFar += Number(piece.style.getPropertyValue("--n")) || 0;
        if (!piece.classList.contains("gap")) { wordsWidth += piece.getBoundingClientRect().width; continue; }
        const width = Math.max(cellWidth / 2, cellsSoFar * cellWidth - wordsWidth - gapsWidth);
        gapsWidth += width;
        gapCount++;
        plans.push([piece, width]);
      }
    }
    // A padded column is as wide as its cells even in the row with the
    // longest entry, which the app had no need to pad.
    if (gapCount > 0 && onlyTexts && line.matches(".box")) floors.push([line, cellsSoFar * cellWidth]);
  }
  staleLines.clear();
  for (const [gap, width] of plans) gap.style.width = `${width}px`;
  for (const [line, width] of floors) line.style.minWidth = `${width}px`;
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

// ------------------------------------------------------- marks for themes

// The picture at the top of the transcript: a column of lines made only of
// block characters. Marked so a theme can put an image in its place.
function markLogo() {
  const column = stage.querySelector(".art")?.closest(".text")?.parentElement;
  const lines = column ? [...column.children] : [];
  const isLogo = lines.length > 1 && lines.every((line) => line.matches(".text") && ART.test(line.textContent));
  const logo = isLogo ? column.parentElement : null;
  for (const old of stage.querySelectorAll("[data-logo]")) if (old !== logo) old.removeAttribute("data-logo");
  logo?.setAttribute("data-logo", "");
}

// After the messages the main column ends with the app's own slots. The last
// one holds the prompt (rules, input, status line, slash menu) and is marked
// data-dock="prompt". The slot before it holds whatever dialog has taken the
// prompt's place (/model, a permission question): data-dock="dialog".
function markDock() {
  const docks = new Map();
  const last = stage.querySelector('[data-scope="Global"]')?.lastElementChild;
  const before = last?.previousElementSibling;
  const isSlot = (el) => el && !el.dataset.kind && !el.dataset.part;
  if (isSlot(last) && last.querySelector('[data-kind="prompt-input"]')) docks.set(last, "prompt");
  if (isSlot(last) && isSlot(before) && before.querySelector(".text, .raw")) docks.set(before, "dialog");
  for (const old of stage.querySelectorAll("[data-dock]")) if (!docks.has(old)) old.removeAttribute("data-dock");
  for (const [slot, kind] of docks) slot.setAttribute("data-dock", kind);
}
