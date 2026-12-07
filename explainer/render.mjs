#!/usr/bin/env node
// Renders the video: opens video.html in a headless browser, asks it to draw
// each frame in turn, and joins the frames and the narration with ffmpeg.
//
//   node render.mjs                     the whole video -> build/claude-code-restyle-explainer.mp4
//   node render.mjs --still 4,31.5      single frames at those seconds -> build/stills/
//   node render.mjs --serve             just serve the page, to look at it in a browser
//
// Needs build/voice/ (voice.mjs) and build/footage/ (film.sh).
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { parseArgs } from "node:util";
import { launch } from "./browser.mjs";

const here = path.dirname(new URL(import.meta.url).pathname);
const build = path.join(here, "build");
const { values: options } = parseArgs({
  options: {
    still: { type: "string" },
    serve: { type: "boolean", default: false },
    workers: { type: "string", default: "4" },
    out: { type: "string", default: path.join(build, "claude-code-restyle-explainer.mp4") },
  },
});

const FPS = 30, WIDTH = 1920, HEIGHT = 1080, RATE = 44100;
const LEAD = 0.5, TAIL = 0.8, END_HOLD = 3.2; // seconds of quiet around each scene's narration

// ------------------------------------------------------------------- data

const readJson = (...parts) => JSON.parse(fs.readFileSync(path.join(...parts), "utf8"));

function timeline() {
  const narration = readJson(here, "narration.json");
  const timings = readJson(build, "voice", "timings.json");
  let start = 0;
  const scenes = narration.scenes.map((scene, index) => {
    const { duration: spoken, words } = timings[scene.id];
    const duration = LEAD + spoken + TAIL + (index === narration.scenes.length - 1 ? END_HOLD : 0);
    const entry = { id: scene.id, start, duration, voiceAt: LEAD, spoken, words };
    start += duration;
    return entry;
  });
  return { scenes, total: start };
}

function footage() {
  const dir = path.join(build, "footage");
  const index = readJson(dir, "index.json");
  // Many terminal captures repeat: keep each text once.
  const texts = [], seen = new Map();
  const term = index.frames.map((_time, frame) => {
    const text = fs.readFileSync(path.join(dir, `term-${frame}.txt`), "utf8");
    if (!seen.has(text)) { seen.set(text, texts.length); texts.push(text); }
    return seen.get(text);
  });
  const batches = fs.readFileSync(path.join(dir, "ops.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const counts = {};
  let total = 0;
  for (const batch of batches) for (const op of batch.ops) { counts[op.op] = (counts[op.op] || 0) + 1; total++; }
  // A stretch of what the hook really sent once the prompt was submitted, for the op stream on screen.
  const sample = batches.filter((batch) => batch.t >= index.marks.enter).flatMap((batch) => batch.ops).filter((op) => op.op !== "cursor").slice(0, 260);
  return { ...index, term, texts, ops: { total, counts, sample, seconds: batches.at(-1).t - batches[0].t } };
}

const data = () => ({ fps: FPS, ...timeline(), footage: footage() });

// ----------------------------------------------------------------- server

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json" };

function serve() {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, "http://x");
    if (url.pathname === "/data.json") {
      response.writeHead(200, { "content-type": TYPES[".json"], "cache-control": "no-store" });
      response.end(JSON.stringify(data()));
      return;
    }
    const file = path.join(here, path.normalize(url.pathname === "/" ? "video.html" : url.pathname.slice(1)));
    if (!file.startsWith(here + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      response.writeHead(404);
      response.end("not found");
      return;
    }
    response.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" });
    fs.createReadStream(file).pipe(response);
  });
  return new Promise((resolve) => server.listen(Number(process.env.PORT || 0), "127.0.0.1", () => resolve(server)));
}

// ------------------------------------------------------------------ audio

// One track: each scene's narration laid down at its place on the timeline.
function writeAudio(file, { scenes, total }) {
  const track = Buffer.alloc(Math.ceil(total * RATE) * 2);
  for (const scene of scenes) {
    const pcm = fs.readFileSync(path.join(build, "voice", `${scene.id}.wav`)).subarray(44);
    pcm.copy(track, Math.round((scene.start + scene.voiceAt) * RATE) * 2);
  }
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + track.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(track.length, 40);
  fs.writeFileSync(file, Buffer.concat([head, track]));
}

// ----------------------------------------------------------------- render

const server = await serve();
const origin = `http://127.0.0.1:${server.address().port}`;

if (options.serve) {
  console.log(`${origin}/  (add #t=12.5 to stop at a time, or press space to play)`);
} else {
  const browser = await launch();
  const open = async () => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
    page.on("pageerror", (error) => { console.error("page error:", error.message); process.exitCode = 1; });
    await page.goto(`${origin}/video.html#render`);
    await page.waitForFunction("window.ready === true");
    return page;
  };

  if (options.still) {
    const dir = path.join(build, "stills");
    fs.mkdirSync(dir, { recursive: true });
    const page = await open();
    for (const time of options.still.split(",").map(Number)) {
      await page.evaluate((t) => window.seek(t), time);
      const file = path.join(dir, `t-${time.toFixed(2).padStart(6, "0")}.png`);
      await page.screenshot({ path: file });
      console.log(file);
    }
  } else {
    const plan = timeline();
    const frames = Math.ceil(plan.total * FPS);
    const dir = path.join(build, "frames");
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const workers = Number(options.workers);
    let next = 0, done = 0;
    const started = Date.now();
    await Promise.all(Array.from({ length: workers }, async () => {
      const page = await open();
      while (next < frames) {
        const frame = next++;
        await page.evaluate((t) => window.seek(t), frame / FPS);
        await page.screenshot({ path: path.join(dir, `f-${String(frame).padStart(6, "0")}.jpg`), type: "jpeg", quality: 96 });
        if (++done % 300 === 0) console.log(`${done}/${frames} frames, ${((Date.now() - started) / 1000).toFixed(0)}s`);
      }
    }));
    const audio = path.join(build, "narration.wav");
    writeAudio(audio, plan);
    const encode = spawn("ffmpeg", [
      "-v", "error", "-y", "-framerate", String(FPS), "-i", path.join(dir, "f-%06d.jpg"), "-i", audio,
      "-c:v", "libx264", "-preset", "slow", "-crf", "17", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k",
      "-movflags", "+faststart", "-shortest", options.out,
    ], { stdio: "inherit" });
    await new Promise((resolve, reject) => encode.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}`)))));
    fs.rmSync(dir, { recursive: true, force: true });
    console.log(`${options.out}  ${execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", options.out]).toString().trim()}s`);
  }
  await browser.close();
  server.close();
}
