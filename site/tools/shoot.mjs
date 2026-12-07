#!/usr/bin/env node
// Screenshots the site in a headless browser, to check it by eye: desktop and
// phone widths, light and dark.
//
//   node tools/shoot.mjs [url] [output folder]
import fs from "node:fs";
import path from "node:path";
import { launch } from "../../explainer/browser.mjs";

const url = process.argv[2] || "http://127.0.0.1:4785/";
const out = process.argv[3] || path.join(path.dirname(new URL(import.meta.url).pathname), "..", "dist", ".shots");
fs.mkdirSync(out, { recursive: true });

const PIECE = 2400; // CSS pixels of page per picture
const browser = await launch();
for (const [name, width, height] of [["desktop", 1280, 860], ["phone", 390, 800]]) {
  for (const scheme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: scheme, reducedMotion: "reduce" });
    page.on("console", (message) => { if (message.type() === "error") console.log(`${name} ${scheme}: ${message.text()}`); });
    page.on("pageerror", (error) => console.log(`${name} ${scheme}: ${error.message}`));
    await page.goto(url, { waitUntil: "networkidle" });
    // Pictures further down load as they come near the window.
    await page.evaluate(async () => {
      for (let y = 0; y < document.body.scrollHeight; y += 600) { scrollTo(0, y); await new Promise((done) => setTimeout(done, 80)); }
      scrollTo(0, 0);
    });
    await page.waitForTimeout(400);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (overflow > 0) console.log(`${name} ${scheme}: the page is ${overflow}px wider than the window`);
    // In pieces: one picture of a long page is taller than a browser can draw.
    const total = await page.evaluate(() => document.documentElement.scrollHeight);
    for (let top = 0, piece = 0; top < total; top += PIECE, piece++) {
      await page.screenshot({ path: path.join(out, `${name}-${scheme}-${piece}.png`), fullPage: true, clip: { x: 0, y: top, width, height: Math.min(PIECE, total - top) } });
    }
    await page.close();
  }
}
await browser.close();
console.log(out);
