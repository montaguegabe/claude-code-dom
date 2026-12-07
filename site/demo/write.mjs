// Writes the demo: the product's page (../../page), copied as it is, with the
// two files here that play a recording into it. Nothing of the page is kept in
// this folder, so the demo is always the page code of the same commit.
import fs from "node:fs";
import path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const page = path.join(here, "..", "..", "page");

// The page's own document, with three lines added. Each is put next to a line
// that must be there, so a change to client.html fails here instead of quietly
// making a demo that does not play.
function demoDocument() {
  let html = fs.readFileSync(path.join(page, "client.html"), "utf8");
  const add = (anchor, addition, before) => {
    if (html.split(anchor).length !== 2) throw new Error(`page/client.html no longer has exactly one ${anchor}`);
    html = html.replace(anchor, before ? addition + "\n" + anchor : anchor + "\n" + addition);
  };
  add('<link id="user-theme" rel="stylesheet" href="theme.css">', '<link rel="stylesheet" href="demo.css">\n<!-- What the website\'s CSS box holds. -->\n<style id="restyle"></style>');
  add('<script src="client.js"></script>', '<script src="replay.js"></script>', true);
  add("<title>", '<meta name="robots" content="noindex">', true);
  return html;
}

export function writeDemo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const name of fs.readdirSync(page)) if (name !== "client.html") fs.copyFileSync(path.join(page, name), path.join(dir, name));
  for (const name of ["replay.js", "demo.css"]) fs.copyFileSync(path.join(here, name), path.join(dir, name));
  fs.writeFileSync(path.join(dir, "index.html"), demoDocument());
}
