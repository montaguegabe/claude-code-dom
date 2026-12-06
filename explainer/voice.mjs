#!/usr/bin/env node
// Speaks narration.json: one WAV per scene in build/voice/, plus timings.json
// with each scene's length and the start and end of every word, which is what
// the animation is timed against.
//
//   CARTESIA_API_KEY=... node voice.mjs
//
// A scene is spoken again only when its text, voice or model changed.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const out = path.join(here, "build", "voice");
const RATE = 44100;
const { voice, model, scenes } = JSON.parse(fs.readFileSync(path.join(here, "narration.json"), "utf8"));
const key = process.env.CARTESIA_API_KEY;
if (!key) throw new Error("Set CARTESIA_API_KEY");
fs.mkdirSync(out, { recursive: true });

function wav(pcm) {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); // PCM
  head.writeUInt16LE(1, 22); // mono
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

async function speak(text) {
  const response = await fetch("https://api.cartesia.ai/tts/sse", {
    method: "POST",
    headers: { "X-API-Key": key, "Cartesia-Version": "2024-06-10", "Content-Type": "application/json" },
    body: JSON.stringify({
      model_id: model,
      transcript: text,
      voice: { mode: "id", id: voice },
      output_format: { container: "raw", encoding: "pcm_s16le", sample_rate: RATE },
      language: "en",
      add_timestamps: true,
    }),
  });
  if (!response.ok) throw new Error(`Cartesia answered ${response.status}: ${await response.text()}`);
  const chunks = [], words = [];
  for (const line of (await response.text()).split("\n")) {
    if (!line.startsWith("data:")) continue;
    const event = JSON.parse(line.slice(5));
    if (event.type === "chunk") chunks.push(Buffer.from(event.data, "base64"));
    else if (event.type === "timestamps") {
      const stamps = event.word_timestamps;
      stamps.words.forEach((word, index) => words.push({ word, start: stamps.start[index], end: stamps.end[index] }));
    } else if (event.type === "error") throw new Error(`Cartesia: ${JSON.stringify(event)}`);
  }
  return { pcm: Buffer.concat(chunks), words };
}

const timings = {};
for (const scene of scenes) {
  const hash = createHash("sha256").update(JSON.stringify([scene.text, voice, model])).digest("hex").slice(0, 16);
  const audio = path.join(out, `${scene.id}.wav`), meta = path.join(out, `${scene.id}.json`);
  let entry = fs.existsSync(meta) && fs.existsSync(audio) ? JSON.parse(fs.readFileSync(meta, "utf8")) : null;
  if (entry?.hash !== hash) {
    const { pcm, words } = await speak(scene.text);
    fs.writeFileSync(audio, wav(pcm));
    entry = { hash, duration: pcm.length / (RATE * 2), words };
    fs.writeFileSync(meta, JSON.stringify(entry));
    console.log(`spoke ${scene.id}: ${entry.duration.toFixed(2)}s, ${words.length} words`);
  }
  timings[scene.id] = { duration: entry.duration, words: entry.words };
}
fs.writeFileSync(path.join(out, "timings.json"), JSON.stringify(timings, null, 1));
const total = Object.values(timings).reduce((sum, scene) => sum + scene.duration, 0);
console.log(`narration: ${total.toFixed(1)}s over ${scenes.length} scenes`);
