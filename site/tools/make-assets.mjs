#!/usr/bin/env node
// Derives the site's pictures and its session replay from the explainer's
// footage (../../explainer/build/footage, see ../../explainer/README.md) and
// writes them to ../assets/. Run it again only when the footage is filmed again;
// its output is committed, because the footage is not.
//
//   node tools/make-assets.mjs
//
// Needs ffmpeg with libx264 and libwebp.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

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

// ------------------------------------------------- the page, as a short film

// The replay starts just before the prompt is typed and rests on the last frame.
const START_BEFORE_TYPING = 0.6, REST = 3.5;
const first = index.frames.findIndex((time) => time >= index.marks.type - START_BEFORE_TYPING);
const times = index.frames.slice(first).map((time) => Number((time - index.frames[first]).toFixed(3)));
const list = path.join(assets, ".frames.txt");
const entries = [];
for (let frame = first; frame <= last; frame++) {
  const shown = frame < last ? index.frames[frame + 1] - index.frames[frame] : REST;
  entries.push(`file '${path.join(footage, `page-${frame}.png`)}'`, `duration ${shown.toFixed(3)}`);
}
entries.push(`file '${path.join(footage, `page-${last}.png`)}'`);
fs.writeFileSync(list, entries.join("\n"));
ffmpeg("-f", "concat", "-safe", "0", "-i", list, "-vf", "fps=12,scale=1080:1008:flags=lanczos,format=yuv420p",
  "-c:v", "libx264", "-preset", "veryslow", "-tune", "animation", "-crf", "22", "-movflags", "+faststart", "-an", path.join(assets, "session.mp4"));
fs.rmSync(list);

// Its last frame: the film's poster, and the picture the selectors are pointed out on.
webp(path.join(footage, `page-${last}.png`), "session-end.webp", "scale=1350:1260:flags=lanczos");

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
  const lines = capture.replace(/\n$/, "").split("\n").slice(0, index.rows);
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

// Where the named parts of the page are on its last frame, as fractions of the picture.
const [width, height] = index.viewport;
const parts = {};
for (const name of ["user", "tool", "result", "table", "code", "prompt"]) {
  const box = index.parts[name];
  const round = (value) => Number(value.toFixed(4));
  parts[name] = { x: round(box.x / width), y: round(box.y / height), w: round(box.width / width), h: round(box.height / height) };
}

let updates = 0;
for (const line of fs.readFileSync(path.join(footage, "ops.jsonl"), "utf8").split("\n")) if (line) updates += JSON.parse(line).ops.length;

fs.writeFileSync(path.join(assets, "session.json"), JSON.stringify({ columns: index.columns, rows: index.rows, times, frames, texts, parts, updates }));

// ------------------------------------------------- the same page, four looks

// Each still is cut to start just above the first message, so the four line up.
const LOOK_HEIGHT = 1368;
const look = (from, to, top) => webp(path.join(footage, from), to, `crop=1800:${LOOK_HEIGHT}:0:${top},scale=1400:-2:flags=lanczos`);
look("still-plain.png", "look-plain.webp", 206);
look(`page-${last}.png`, "look-bundled.webp", 110);
look("still-dark.png", "look-dark.webp", 312);
look("still-restyled.png", "look-restyled.webp", 312);

// ------------------------------------------------ the explainer video's poster

const POSTER_AT = "185"; // seconds: the closing picture, terminal and page side by side
ffmpeg("-ss", POSTER_AT, "-i", path.join(build, "claude-code-dom-explainer.mp4"), "-frames:v", "1", "-vf", "scale=1600:900:flags=lanczos",
  "-c:v", "libwebp", "-quality", "82", path.join(assets, "explainer-poster.webp"));

console.log(`${frames.length} frames, ${texts.length} distinct terminal screens, ${updates} updates`);
for (const name of fs.readdirSync(assets).sort()) console.log(`${String(fs.statSync(path.join(assets, name)).size).padStart(8)}  ${name}`);
