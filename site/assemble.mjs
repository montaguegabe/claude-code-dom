#!/usr/bin/env node
// Puts the finished site in dist/: the page's own files, plus the explainer
// video, which is too large for git and is built by ../explainer.
//
//   node assemble.mjs
import fs from "node:fs";
import path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const dist = path.join(here, "dist");
const video = path.join(here, "..", "explainer", "build", "claude-code-dom-explainer.mp4");

if (!fs.existsSync(video)) {
  console.error("The explainer video is missing. Build it first: see ../explainer/README.md");
  process.exit(1);
}
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(path.join(dist, "media"), { recursive: true });
for (const name of ["index.html", "styles.css", "site.js", "favicon.svg", "_headers"]) fs.copyFileSync(path.join(here, name), path.join(dist, name));
fs.cpSync(path.join(here, "assets"), path.join(dist, "assets"), { recursive: true });
fs.copyFileSync(video, path.join(dist, "media", path.basename(video)));

const size = (dir) => fs.readdirSync(dir, { withFileTypes: true }).reduce((sum, entry) => sum + (entry.isDirectory() ? size(path.join(dir, entry.name)) : fs.statSync(path.join(dir, entry.name)).size), 0);
console.log(`dist/ is ready: ${(size(dist) / 1e6).toFixed(1)} MB`);
