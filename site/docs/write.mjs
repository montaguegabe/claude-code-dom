// Writes the documentation page: ../../README.md, drawn in the site's look.
// The README is the only copy of the documentation; this page is made from it
// each time the site is assembled, with the site's own head, bar and footer
// taken from ../index.html.
import fs from "node:fs";
import path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const readme = path.join(here, "..", "..", "README.md");

const escape = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// The ids GitHub gives headings, so the README's own #links work here too.
const slug = (text) => text.toLowerCase().replace(/`/g, "").replace(/[^\w\s-]/g, "").trim().replace(/\s+/g, "-");

// Code spans first, so nothing inside them is read as markup.
function inline(text) {
  return text.split(/(`[^`]+`)/).map((piece) => {
    if (piece.startsWith("`") && piece.length > 1) return `<code>${escape(piece.slice(1, -1))}</code>`;
    return escape(piece)
      .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>');
  }).join("");
}

// A link to the explainer on a line of its own is shown as the video itself.
const VIDEO = /^\[([^\]]+)\]\(\S+\/(claude-code-restyle-explainer\.mp4)\)$/;
const video = (label, file) => `<figure class="win film"><video controls preload="none" poster="../assets/explainer-poster.webp" width="1920" height="1080" aria-label="${escape(label)}"><source src="../media/${file}" type="video/mp4"></video></figure>`;

// An image on a line of its own. It keeps the path the README gives it, so the
// file is copied to the same place under the page (see writeDocs).
const IMAGE = /^!\[([^\]]*)\]\(([^)\s:]+)\)$/;

// The part of Markdown the README uses: headings, paragraphs, fenced code,
// tables, images, and lists one level deep.
function render(markdown) {
  const lines = markdown.split("\n"), html = [], contents = [], images = [];
  const cells = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => inline(cell.trim()));
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at];
    const heading = /^(#{1,3}) (.+)$/.exec(line);
    const listed = /^(-|\d+\.) /.exec(line);
    if (line.trim() === "") continue;
    if (heading) {
      const level = heading[1].length, id = slug(heading[2]);
      if (level === 2) contents.push({ id, title: heading[2] });
      html.push(level === 1 ? `<h1>${inline(heading[2])}</h1>` : `<h${level} id="${id}">${inline(heading[2])}</h${level}>`);
    } else if (line.startsWith("```")) {
      const code = [];
      while (!lines[++at].startsWith("```")) code.push(lines[at]);
      html.push(`<pre class="code"><code>${escape(code.join("\n"))}</code></pre>`);
    } else if (line.startsWith("|")) {
      const rows = [];
      for (; at < lines.length && lines[at].startsWith("|"); at++) rows.push(lines[at]);
      at--;
      const row = (line, tag) => `<tr>${cells(line).map((cell) => `<${tag}>${cell}</${tag}>`).join("")}</tr>`;
      html.push(`<div class="table-scroll"><table class="md-table"><thead>${row(rows[0], "th")}</thead><tbody>${rows.slice(2).map((line) => row(line, "td")).join("")}</tbody></table></div>`);
    } else if (listed) {
      const tag = listed[1] === "-" ? "ul" : "ol", items = [];
      for (; at < lines.length && /^(-|\d+\.) /.test(lines[at]); at++) items.push(`<li>${inline(lines[at].replace(/^(-|\d+\.) /, ""))}</li>`);
      at--;
      html.push(`<${tag}>${items.join("")}</${tag}>`);
    } else if (VIDEO.test(line)) {
      html.push(video(...VIDEO.exec(line).slice(1)));
    } else if (IMAGE.test(line)) {
      const [, label, file] = IMAGE.exec(line);
      images.push(file);
      html.push(`<figure class="shot"><img src="${escape(file)}" alt="${escape(label)}" loading="lazy"></figure>`);
    } else {
      html.push(`<p>${inline(line)}</p>`);
    }
  }
  return { html: html.join("\n"), contents, images };
}

// The home page's document with its <main> replaced. Each change is tied to a
// line that must be there, so a change to index.html fails here instead of
// quietly writing a broken page.
function shell(home, body, contents) {
  let html = home;
  const change = (pattern, replacement) => {
    if (!pattern.test(html)) throw new Error(`index.html no longer has ${pattern}`);
    html = html.replace(pattern, replacement);
  };
  change(/<main id="top">[\s\S]*<\/main>/, () => `<main id="top" class="wrap docs">\n<nav class="docs-contents" aria-label="On this page"><b>On this page</b>${contents.map(({ id, title }) => `<a href="#${id}">${escape(title)}</a>`).join("")}</nav>\n<article class="docs-text">\n${body}\n</article>\n</main>`);
  change(/<title>[^<]*<\/title>/, "<title>claude-code-restyle documentation</title>");
  change(/(<link rel="canonical" href="[^"]*)"/, '$1docs/"');
  change(/(<meta property="og:url" content="[^"]*)"/, '$1docs/"');
  // The page sits one folder down, and has no recording to play.
  change(/(href|src)="(styles\.css|favicon\.svg)"/g, '$1="../$2"');
  change(/<nav aria-label="Sections">[\s\S]*?<\/nav>/, (nav) => nav.replace(/href="#/g, 'href="../#'));
  change(/href="docs\/"/g, 'href="./"');
  change(/<a class="mark" href="#top"/, '<a class="mark" href="../"');
  change(/\s*<button id="theme-toggle"[\s\S]*?<\/button>/, "");
  change(/<script src="site\.js" defer><\/script>\n/, "");
  return html;
}

export function writeDocs(dir, home) {
  const { html, contents, images } = render(fs.readFileSync(readme, "utf8"));
  fs.mkdirSync(dir, { recursive: true });
  for (const file of images) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.copyFileSync(path.join(path.dirname(readme), file), path.join(dir, file));
  }
  fs.writeFileSync(path.join(dir, "index.html"), shell(home, html, contents));
}
