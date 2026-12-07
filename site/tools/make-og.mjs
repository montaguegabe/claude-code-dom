#!/usr/bin/env node
// Photographs tools/og.html into assets/og.png, the picture shown when the
// site's link is shared.
//
//   node tools/make-og.mjs
import path from "node:path";
import { launch } from "../../explainer/browser.mjs";

const here = path.dirname(new URL(import.meta.url).pathname);
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1, colorScheme: "light" });
await page.goto(`file://${path.join(here, "og.html")}`, { waitUntil: "networkidle" });
await page.screenshot({ path: path.join(here, "..", "assets", "og.png") });
await browser.close();
