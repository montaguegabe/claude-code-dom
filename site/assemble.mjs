#!/usr/bin/env node
// Puts the finished site in dist/: the site's own files, the demo (the product's
// page from ../page with a recording to play, see demo/write.mjs), the
// documentation (../README.md as a page, see docs/write.mjs), and the explainer
// video, which is too large for git and is built by ../explainer.
//
//   node assemble.mjs
import fs from "node:fs";
import path from "node:path";
import { writeDemo } from "./demo/write.mjs";
import { writeDocs } from "./docs/write.mjs";

const here = path.dirname(new URL(import.meta.url).pathname);
const dist = path.join(here, "dist");
const video = path.join(here, "..", "explainer", "build", "claude-code-restyle-explainer.mp4");

if (!fs.existsSync(video)) {
  console.error("The explainer video is missing. Build it first: see ../explainer/README.md");
  process.exit(1);
}
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(path.join(dist, "media"), { recursive: true });
for (const name of ["styles.css", "site.js", "favicon.svg", "_headers"]) fs.copyFileSync(path.join(here, name), path.join(dist, name));
fs.cpSync(path.join(here, "assets"), path.join(dist, "assets"), { recursive: true });
fs.copyFileSync(video, path.join(dist, "media", path.basename(video)));
writeDemo(path.join(dist, "demo"));

// The terminal's last screen and the number of updates are written into the
// page, so both are there before the script runs and without it.
const session = JSON.parse(fs.readFileSync(path.join(here, "assets", "session.json"), "utf8"));
let html = fs.readFileSync(path.join(here, "index.html"), "utf8");
writeDocs(path.join(dist, "docs"), html);
const fill = (pattern, content) => {
  if (!pattern.test(html)) throw new Error(`index.html no longer has ${pattern}`);
  html = html.replace(pattern, (whole, open, close) => open + content + close);
};
fill(/(<pre id="term"[^>]*>)(<\/pre>)/, session.texts[session.frames.at(-1)]);
fill(/(<span id="update-count">)[^<]*(<\/span>)/, session.updates.toLocaleString("en-US"));
fs.writeFileSync(path.join(dist, "index.html"), html);

const size = (dir) => fs.readdirSync(dir, { withFileTypes: true }).reduce((sum, entry) => sum + (entry.isDirectory() ? size(path.join(dir, entry.name)) : fs.statSync(path.join(dir, entry.name)).size), 0);
console.log(`dist/ is ready: ${(size(dist) / 1e6).toFixed(1)} MB`);
