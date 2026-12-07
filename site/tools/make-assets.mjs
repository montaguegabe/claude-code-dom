#!/usr/bin/env node
// Derives the site's session replay and its pictures from the explainer's
// footage (../../explainer/build/footage, see ../../explainer/README.md) and
// writes them to ../assets/. Run it again only when the footage is filmed again;
// its output is committed, because the footage is not.
//
//   node tools/make-assets.mjs
//
// Needs ffmpeg with libwebp, and the explainer's headless browser (run
// `npm install` in ../../explainer once).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { launch } from "../../explainer/browser.mjs";
import { writeDemo } from "../demo/write.mjs";

const here = path.dirname(new URL(import.meta.url).pathname);
const build = path.join(here, "..", "..", "explainer", "build");
const footage = path.join(build, "footage");
const assets = path.join(here, "..", "assets");
const index = JSON.parse(fs.readFileSync(path.join(footage, "index.json"), "utf8"));
const last = index.frames.length - 1;
fs.mkdirSync(assets, { recursive: true });

const ffmpeg = (...args) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { stdio: ["ignore", "inherit", "inherit"] });
const webp = (from, to, filter, quality = 84) =>
  ffmpeg("-i", from, "-frames:v", "1", "-vf", filter, "-c:v", "libwebp", "-preset", "text", "-quality", String(quality), path.join(assets, to));

// ------------------------------------------------------- one clock for both

// The replay starts just before the prompt is typed. Every time written out is
// in seconds from that moment, for the terminal's text and the page's updates alike.
const START_BEFORE_TYPING = 0.6, REST_AFTER_LAST_CHANGE = 0.4;
const first = index.frames.findIndex((time) => time >= index.marks.type - START_BEFORE_TYPING);
const origin = index.frames[first];
const clock = (time) => Number((time - origin).toFixed(3));
const times = index.frames.slice(first).map(clock);

// ------------------------------------------- the terminal, as text per frame

const ANSI = ["#1c1c1c", "#b5372b", "#2f7d4f", "#96700a", "#2f5fb5", "#8e44ad", "#0f7f8c", "#b9b4a6", "#6b665b", "#d1493b", "#3a9a62", "#b58a12", "#4a79d8", "#a65fc4", "#17a0b0", "#e9e5da"];
const hex = (...rgb) => "#" + rgb.map((value) => value.toString(16).padStart(2, "0")).join("");

function colour256(n) {
  if (n < 16) return ANSI[n];
  if (n >= 232) { const grey = 8 + (n - 232) * 10; return hex(grey, grey, grey); }
  const cube = n - 16, level = (step) => (step === 0 ? 0 : 55 + step * 40);
  return hex(level(Math.floor(cube / 36)), level(Math.floor(cube / 6) % 6), level(cube % 6));
}

const escapeHtml = (text) => text.replace(/[&<>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char]);

// The launcher prints where the theme file is, which on the machine that filmed
// the session is a folder of that machine. The path is shortened to its two
// ends; the rows it wrapped onto are left empty, so nothing else moves.
const LOOK_LINE = "claude-dom: the look is ";
function withoutLocalPath(lines) {
  const plain = (line) => line.replace(/\x1b\[[0-9;]*m/g, "");
  const at = lines.findIndex((line) => plain(line).startsWith(LOOK_LINE));
  if (at < 0) return lines;
  const out = [...lines];
  let end = at;
  while (plain(out[end]).length >= index.columns && end + 1 < out.length) end++;
  const file = path.basename(out.slice(at, end + 1).map(plain).join(""));
  out[at] = `${LOOK_LINE}~/\u2026/${file}`;
  for (let line = at + 1; line <= end; line++) out[line] = "";
  return out;
}

// A tmux capture with colour escapes -> HTML for a <pre>, always `rows` lines.
function terminalHtml(capture) {
  let state = {};
  const apply = (params) => {
    const codes = params === "" ? [0] : params.split(";").map(Number);
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i];
      const extended = () => {
        if (codes[i + 1] === 5) { i += 2; return colour256(codes[i]); }
        if (codes[i + 1] === 2) { i += 4; return hex(codes[i - 2], codes[i - 1], codes[i]); }
        return "";
      };
      if (code === 0) state = {};
      else if (code === 1) state.bold = true;
      else if (code === 2) state.dim = true;
      else if (code === 22) { state.bold = false; state.dim = false; }
      else if (code >= 30 && code <= 37) state.fg = ANSI[code - 30];
      else if (code === 38) state.fg = extended();
      else if (code === 39) state.fg = "";
      else if (code >= 40 && code <= 47) state.bg = ANSI[code - 40];
      else if (code === 48) state.bg = extended();
      else if (code === 49) state.bg = "";
      else if (code >= 90 && code <= 97) state.fg = ANSI[code - 82];
    }
  };
  const lines = withoutLocalPath(capture.replace(/\n$/, "").split("\n").slice(0, index.rows));
  while (lines.length < index.rows) lines.push("");
  return lines.map((line) => {
    let html = "", at = 0;
    const emit = (chunk) => {
      if (!chunk) return;
      const css = [state.fg && `color:${state.fg}`, state.bg && `background:${state.bg}`].filter(Boolean).join(";");
      const classes = [state.bold && "b", state.dim && "d"].filter(Boolean).join(" ");
      const text = escapeHtml(chunk);
      html += css || classes ? `<span${classes ? ` class="${classes}"` : ""}${css ? ` style="${css}"` : ""}>${text}</span>` : text;
    };
    for (const match of line.matchAll(/\x1b\[([0-9;]*)m/g)) {
      emit(line.slice(at, match.index));
      at = match.index + match[0].length;
      apply(match[1]);
    }
    emit(line.slice(at));
    return html;
  }).join("\n");
}

// Many captures are identical, so each distinct screen is stored once.
const texts = [], seen = new Map(), frames = [];
for (let frame = first; frame <= last; frame++) {
  const capture = fs.readFileSync(path.join(footage, `term-${frame}.txt`), "utf8");
  if (!seen.has(capture)) { seen.set(capture, texts.length); texts.push(terminalHtml(capture)); }
  frames.push(seen.get(capture));
}

// ------------------------------------- the page's updates, to play back live

// What the script sent the page: the tree as it stood when the page connected,
// then every batch of updates with the moment it arrived. demo/replay.js feeds
// these to the page's own code in place of its socket.
const { snapshot } = JSON.parse(fs.readFileSync(path.join(footage, "snapshot.json"), "utf8"));
const batches = fs.readFileSync(path.join(footage, "ops.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
if (batches[0].t < origin) throw new Error("The page changed before the replay starts: start the replay earlier");
const updates = batches.reduce((sum, batch) => sum + batch.ops.length, 0);

// The replay ends a moment after the last change in either place.
const lastChange = frames.findLastIndex((text, frame) => frame > 0 && text !== frames[frame - 1]);
const duration = Number((Math.max(times[lastChange], clock(batches.at(-1).t)) + REST_AFTER_LAST_CHANGE).toFixed(3));

const terminalTexts = JSON.stringify(texts);
const recording = JSON.stringify({ duration, snapshot, batches: batches.map((batch) => ({ t: clock(batch.t), ops: batch.ops })) });

// Nothing that names a folder of the machine that filmed it may be written out.
const home = os.homedir();
for (const [name, text] of [["session.json", terminalTexts], ["recording.json", recording]]) {
  const found = [home, path.basename(home), "/Users/", "/home/"].find((needle) => text.includes(needle)) ?? /~\/[\w.]/.exec(text)?.[0];
  if (found) throw new Error(`${name} would contain a local path (${JSON.stringify(found)}): cut it out above before writing it`);
}
fs.writeFileSync(path.join(assets, "recording.json"), recording);

// ------------------------------------------ the finished session, as a picture

// The demo, played to its end in a window tall enough for the whole session:
// what is shown without JavaScript, and the picture the selectors are pointed
// out on. The selectors are the ones index.html offers, measured on this very
// page, as fractions of the picture.
const VIEWPORT = { width: 900, height: 900 };
const offered = [...fs.readFileSync(path.join(here, "..", "index.html"), "utf8").matchAll(/<button type="button" data-part="(\w+)"[^>]*><code>([^<]+)<\/code>/g)].map(([, name, selector]) => [name, selector]);
if (offered.length === 0) throw new Error("index.html no longer offers selectors to point out");

const stand = fs.mkdtempSync(path.join(os.tmpdir(), "ccdom-site-"));
writeDemo(path.join(stand, "demo"));
fs.cpSync(assets, path.join(stand, "assets"), { recursive: true });
const browser = await launch();
const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 2 });
await page.route("**/*", (route) => route.fulfill({ path: path.join(stand, new URL(route.request().url()).pathname.replace(/\/$/, "/index.html")) }));
await page.goto("http://site.invalid/demo/");
await page.evaluate(() => replay.ready); // opened by itself, the demo shows the finished session
await page.addStyleTag({ content: "#fit { display: revert; }" }); // the page as the product serves it, with every button
await page.waitForTimeout(300);
const parts = await page.evaluate((selectors) => Object.fromEntries(selectors.map(([name, selector]) => {
  const box = document.querySelector(selector).getBoundingClientRect();
  const round = (value) => Number(value.toFixed(4));
  return [name, { x: round(box.x / innerWidth), y: round(box.y / innerHeight), w: round(box.width / innerWidth), h: round(box.height / innerHeight) }];
})), offered);
await page.screenshot({ path: path.join(stand, "end.png") });
await browser.close();
webp(path.join(stand, "end.png"), "session-end.webp", `scale=${VIEWPORT.width * 1.5}:${VIEWPORT.height * 1.5}:flags=lanczos`);
fs.rmSync(stand, { recursive: true });
for (const [name, box] of Object.entries(parts)) if (box.y < 0 || box.y + box.h > 1) throw new Error(`"${name}" is not wholly in the picture: make VIEWPORT taller`);

fs.writeFileSync(path.join(assets, "session.json"), JSON.stringify({ columns: index.columns, rows: index.rows, duration, times, frames, texts, parts, updates }));

// ------------------------------------------------ the explainer video's poster

const POSTER_AT = "185"; // seconds: the closing picture, terminal and page side by side
ffmpeg("-ss", POSTER_AT, "-i", path.join(build, "claude-code-dom-explainer.mp4"), "-frames:v", "1", "-vf", "scale=1600:900:flags=lanczos",
  "-c:v", "libwebp", "-quality", "82", path.join(assets, "explainer-poster.webp"));

console.log(`${frames.length} frames, ${texts.length} distinct terminal screens, ${batches.length} batches of ${updates} updates, ${duration} s`);
for (const name of fs.readdirSync(assets).sort()) console.log(`${String(fs.statSync(path.join(assets, name)).size).padStart(8)}  ${name}`);
