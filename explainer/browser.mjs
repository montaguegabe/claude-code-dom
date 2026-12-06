// Starts the headless browser both the footage capture and the render use.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

// Playwright's own download when it matches this playwright-core, else the
// newest headless shell already in its cache (CHROME_BIN overrides both).
function executable() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const bundled = chromium.executablePath();
  if (bundled && fs.existsSync(bundled)) return bundled;
  const cache = path.join(os.homedir(), "Library", "Caches", "ms-playwright");
  const shells = fs.readdirSync(cache).filter((name) => name.startsWith("chromium_headless_shell-")).sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
  for (const shell of shells) {
    const dir = path.join(cache, shell);
    for (const inner of fs.readdirSync(dir)) {
      const file = path.join(dir, inner, "chrome-headless-shell");
      if (fs.existsSync(file)) return file;
    }
  }
  throw new Error("No headless Chromium found: run `npx playwright install chromium` or set CHROME_BIN");
}

export const launch = () => chromium.launch({ executablePath: executable(), headless: true });
