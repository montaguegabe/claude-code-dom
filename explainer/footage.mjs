#!/usr/bin/env node
// Films a real session for the video: the terminal's text and the page, both
// at the same moments, while a prompt is typed in the page and answered.
//
//   node footage.mjs [--port 4779] [--tmux restyle-video] [--prompt "..."] [--theme path/to/theme.css]
//
// It needs a Claude Code session started with ../bin/claude-restyle.js in a tmux
// session of that name. Output goes to build/footage/: page-N.png, term-N.txt
// (with colour escapes), snapshot.json and ops.jsonl (what the hook sent), index.json, and stills of
// the last frame: still-plain.png (theme off), still-dark.png and, with --theme,
// still-restyled.png (a different look saved while the page was open).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { launch } from "./browser.mjs";

const here = path.dirname(new URL(import.meta.url).pathname);
const out = path.join(here, "build", "footage");
const { values: options } = parseArgs({
  options: {
    port: { type: "string", default: "4779" },
    tmux: { type: "string", default: "restyle-video" },
    prompt: { type: "string", default: "Run hello.py with python3. Then list its functions in a small table, and show the line of code that calls both." },
    theme: { type: "string" }, // the theme.css the session serves: given a new look for one still, then restored
  },
});

// Saved over the session's theme while the page is open, to film a live restyle.
const RESTYLE = `
:root[data-mode] {
  --accent: #2f6db5; --bg: #f1f5fa; --fg: #17212f; --line: #c6d4e5; --c-240-240-240: #d9e6f6;
  --ui: "Iowan Old Style", Palatino, Georgia, serif;
}
`;

const pane = () => execFileSync("tmux", ["capture-pane", "-e", "-p", "-t", options.tmux]).toString();
const size = execFileSync("tmux", ["display-message", "-p", "-t", options.tmux, "#{pane_width} #{pane_height}"]).toString().trim().split(" ").map(Number);

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 900, height: 840 }, deviceScaleFactor: 2 });

const started = Date.now();
const now = () => (Date.now() - started) / 1000;
const ops = fs.createWriteStream(path.join(out, "ops.jsonl"));
page.on("websocket", (socket) => {
  socket.on("framereceived", ({ payload }) => {
    const message = JSON.parse(payload);
    if (message.kind === "ops") ops.write(JSON.stringify({ t: now(), ops: message.ops }) + "\n");
    // The tree as it stood when the page connected: with ops.jsonl, enough to play the session back.
    else if (message.kind === "snapshot") fs.writeFileSync(path.join(out, "snapshot.json"), JSON.stringify({ t: now(), snapshot: message }));
  });
});

await page.goto(`http://127.0.0.1:${options.port}/`);
await page.waitForSelector("#dot.on");
await page.waitForTimeout(800);

const frames = [], marks = {};
let filming = true;
const film = (async () => {
  while (filming) {
    const t = now(), n = frames.length;
    fs.writeFileSync(path.join(out, `term-${n}.txt`), pane());
    await page.screenshot({ path: path.join(out, `page-${n}.png`) });
    frames.push(t);
    await page.waitForTimeout(Math.max(0, 90 - (now() - t) * 1000));
  }
})();

await page.waitForTimeout(1200);
marks.type = now();
await page.keyboard.type(options.prompt, { delay: 38 });
await page.waitForTimeout(700);
marks.enter = now();
await page.keyboard.press("Enter");

// Done when the terminal has stopped changing and shows no running turn.
let last = "", still = 0;
while (now() - marks.enter < 120) {
  await page.waitForTimeout(500);
  const text = pane();
  still = text === last ? still + 1 : 0;
  last = text;
  if (still >= 6 && now() - marks.enter > 5 && !/esc to interrupt/.test(text)) break;
}
marks.done = now();
filming = false;
await film;
ops.end();

// Where things ended up on the page, and what they are in its markup, so the
// video can point at them; then the same page without its theme, and in dark.
const measure = () => page.evaluate(() => {
  const found = {};
  const wanted = { bar: "#bar", logo: "[data-logo]", user: '[data-kind="user"]', tool: '[data-part="tool_use"]', result: '[data-part="tool_result"]', assistant: '[data-kind="assistant"]', prose: '[data-md="prose"]', table: ".md-table", code: '[data-md="code"]', prompt: '[data-dock="prompt"]' };
  for (const [name, selector] of Object.entries(wanted)) {
    const el = document.querySelector(selector);
    if (!el) continue;
    const box = el.getBoundingClientRect();
    const open = el.cloneNode(false).outerHTML.replace(/ style="[^"]*"/, "").replace(/<\/[a-z]+>$/, "");
    found[name] = { x: box.x, y: box.y, width: box.width, height: box.height, open, html: name === "table" ? el.outerHTML : undefined };
  }
  return found;
});
const parts = await measure();
const shoot = async (name) => { await page.waitForTimeout(500); await page.screenshot({ path: path.join(out, `still-${name}.png`) }); };
await page.click("#styled");
await shoot("plain");
const plainParts = await measure();
await page.click("#styled");
await page.click("#theme");
await shoot("dark");
await page.click("#theme");
if (options.theme) {
  const original = fs.readFileSync(options.theme, "utf8");
  fs.writeFileSync(options.theme, original + RESTYLE);
  await page.waitForTimeout(700);
  await shoot("restyled");
  fs.writeFileSync(options.theme, original);
}
fs.writeFileSync(path.join(out, "index.json"), JSON.stringify({ columns: size[0], rows: size[1], viewport: [900, 840], frames, marks, parts, plainParts, prompt: options.prompt }));
await browser.close();
console.log(`${frames.length} frames over ${marks.done.toFixed(1)}s`, marks);
