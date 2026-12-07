// Preload for the stock Claude Code binary (a Bun standalone executable).
// bin/claude-restyle.js starts it; by hand that is
//
//   BUN_OPTIONS="--preload /abs/path/hook.js" claude
//
// It does three things, all in-process and without touching the binary:
//   1. Redirects the one embedded chunk that holds the terminal React renderer
//      to a patched copy, so the reconciler's host config passes through wrap().
//   2. Mirrors every host mutation (create / append / update / remove) into a
//      shadow tree and streams it to browsers over a WebSocket.
//   3. Feeds keys and mouse input from the browser back into the app through
//      stdin, as the byte sequences a terminal would send.
//
// The terminal renderer keeps running: the browser is a second host for the
// same React tree, drawn as real DOM instead of terminal cells.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const os = require("os");

const BUNFS_ROOT = "/$bunfs/root/";
const ANCHOR = /=(\w+)\.default\(\{getRootHostContext:/;
const CURSOR_ANCHOR = /this\.cursorDeclaration=(\w+)\}/;
// The markdown renderer wraps each block (prose, code, list, table) in a box but
// only keeps the block's kind in a local variable. This passes it on as a prop.
const BLOCK_ANCHOR = /\{marginTop:(\w+),maxWidth:(\w+)==="prose"\?(\w+):void 0,children:/g;
const PATCH_VERSION = 3; // bump when the patching below changes, to rebuild the cache
const SPECIFIER = /\/\$bunfs\/root\/([\w.-]+\.js)/g;
const PAGE_DIR = path.join(__dirname, "page");

// What the launcher passes. Children (hooks, the Bash tool, bun scripts) must
// not inherit the preload or the page's token.
const port = Number(process.env.CLAUDE_RESTYLE_PORT || 4777);
const extraHost = process.env.CLAUDE_RESTYLE_HOST || ""; // a host name the page may also be reached through
const token = process.env.CLAUDE_RESTYLE_TOKEN || ""; // required on every request when set
const userDir = process.env.CLAUDE_RESTYLE_USER_DIR || ""; // the user's own theme.css and logo.svg
const notice = process.env.CLAUDE_RESTYLE_NOTICE || "";
const probeReport = process.env.CLAUDE_RESTYLE_PROBE || "";
if (process.env.CLAUDE_RESTYLE_BUN_OPTIONS) process.env.BUN_OPTIONS = process.env.CLAUDE_RESTYLE_BUN_OPTIONS;
else delete process.env.BUN_OPTIONS;
for (const name of ["CLAUDE_RESTYLE_BUN_OPTIONS", "CLAUDE_RESTYLE_TOKEN", "CLAUDE_RESTYLE_PROBE"]) delete process.env[name];

// With the alternate screen off, Claude Code keeps the whole transcript in the
// tree as one column with no scroll boxes, so the page can flow and scroll like
// a document. The launcher's --flow flag sets this.
const mode = process.env.CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN === "1" ? "flow" : "grid";

const isClaudeCli = typeof Bun !== "undefined" && Bun.main === BUNFS_ROOT + "cli";
const interactive = isClaudeCli && process.stdout.isTTY && process.stdin.isTTY;

// The launcher first asks, inside `claude --version`, whether this build can be
// patched at all, so it can start plain claude when it cannot.
if (isClaudeCli && probeReport) fs.writeFileSync(probeReport, JSON.stringify({ supported: buildCache() !== null }));
else if (interactive) activate();

function activate() {
  const cache = buildCache();
  if (!cache) {
    console.error("[claude-code-restyle] renderer chunk not found; running unmodified");
    return;
  }
  const rewritten = new Set(cache.rewritten);
  Bun.plugin({
    name: "claude-code-restyle",
    setup(build) {
      // Only dynamic import() and require() reach resolver plugins inside a
      // standalone executable; static imports between embedded chunks do not.
      // That is why every chunk that leads to the renderer lives in the cache.
      build.onResolve({ filter: /^\/\$bunfs\/root\/[\w.-]+\.js$/ }, (args) => {
        const name = args.path.slice(BUNFS_ROOT.length);
        return rewritten.has(name) ? { path: path.join(cache.dir, name) } : undefined;
      });
    },
  });
  globalThis.__ccRestyleWrap = (createReconciler) => (config) => createReconciler(wrap(config));
  globalThis.__ccRestyleCursor = (declaration) => {
    cursor = declaration && { node: new WeakRef(declaration.node), x: declaration.relativeX, y: declaration.relativeY };
    queueMicrotask(() => {
      pending.push({ op: "cursor", cursor: cursorState() });
      flush();
    });
  };
  startServer();
}

// ---------------------------------------------------------------------------
// 1. Patched copy of the renderer chunk and of every chunk that imports it
//    (built once per binary build, then reused)
// ---------------------------------------------------------------------------

function buildCache() {
  const stat = fs.statSync(process.execPath);
  const key = `${path.basename(fs.realpathSync(process.execPath))}-${stat.size}-${Math.floor(stat.mtimeMs)}-p${PATCH_VERSION}`;
  const caches = path.join(os.homedir(), ".cache", "claude-code-restyle");
  const dir = path.join(caches, key);
  const manifest = path.join(dir, "manifest.json");
  if (fs.existsSync(manifest)) {
    fs.utimesSync(manifest, new Date(), new Date()); // last used, for the clean-up below
    return JSON.parse(fs.readFileSync(manifest, "utf8"));
  }

  const sources = new Map();
  const importers = new Map(); // chunk -> chunks that reference it
  let renderer = null;
  for (const name of fs.readdirSync(BUNFS_ROOT)) {
    if (!name.endsWith(".js")) continue;
    const source = fs.readFileSync(BUNFS_ROOT + name, "utf8");
    sources.set(name, source);
    if (ANCHOR.test(source)) renderer = name;
    for (const match of source.matchAll(SPECIFIER)) {
      if (!importers.has(match[1])) importers.set(match[1], new Set());
      importers.get(match[1]).add(name);
    }
  }
  if (!renderer) return null;

  const rewritten = new Set([renderer]);
  let blocks = false;
  const queue = [renderer];
  while (queue.length > 0) {
    for (const importer of importers.get(queue.pop()) ?? []) {
      if (rewritten.has(importer)) continue;
      rewritten.add(importer);
      queue.push(importer);
    }
  }

  fs.mkdirSync(dir, { recursive: true });
  for (const name of rewritten) {
    let source = sources.get(name)
      // The copy on disk has no bytecode attached.
      .replace(/^\/\/ @bun @bytecode/, "// @bun")
      .replace(SPECIFIER, (whole, target) => (rewritten.has(target) ? path.join(dir, target) : whole));
    if (name === renderer) {
      source = source
        .replace(ANCHOR, "=globalThis.__ccRestyleWrap($1.default)({getRootHostContext:")
        // Optional: the text cursor is declared to the renderer, not kept in the tree.
        .replace(CURSOR_ANCHOR, "this.cursorDeclaration=$1;globalThis.__ccRestyleCursor($1)}");
    }
    // Optional: without it, code blocks and prose are not told apart.
    source = source.replace(BLOCK_ANCHOR, (_whole, margin, kind, width) => {
      blocks = true;
      return `{marginTop:${margin},maxWidth:${kind}==="prose"?${width}:void 0,ccRestyleBlock:${kind},children:`;
    });
    fs.writeFileSync(path.join(dir, name), source);
  }
  const cache = { dir, renderer, rewritten: [...rewritten], blocks };
  fs.writeFileSync(manifest, JSON.stringify(cache));
  // Every Claude Code update gets its own copies. Drop those of builds nobody
  // has started for two weeks; a session still running on one loads from it.
  for (const name of fs.readdirSync(caches)) {
    const used = path.join(caches, name, "manifest.json");
    if (name !== key && (!fs.existsSync(used) || Date.now() - fs.statSync(used).mtimeMs > 14 * 86400e3)) fs.rmSync(path.join(caches, name), { recursive: true });
  }
  return cache;
}

// ---------------------------------------------------------------------------
// 2. Host config wrapper: shadow tree + op stream
// ---------------------------------------------------------------------------

const ids = new WeakMap(); // host node -> id
const shadow = new Map(); // id -> { type, props, text, hidden, children, parent }
const roots = []; // ids of container nodes
const live = new Map(); // id -> WeakRef(host node), for reading scroll offsets
let cursor = null; // { node: WeakRef, x, y } in cells relative to the node
let nextId = 1;
let pending = [];
const clients = new Set();

function idOf(node) {
  let id = ids.get(node);
  if (id === undefined) {
    // First sight of a node the reconciler did not create: a root container.
    id = register(node, { type: node.nodeName || "ink-root", props: {} });
    roots.push(id);
    pending.push({ op: "root", id, type: shadow.get(id).type });
  }
  return id;
}

function register(node, entry) {
  const id = nextId++;
  ids.set(node, id);
  live.set(id, new WeakRef(node));
  shadow.set(id, { children: [], parent: null, hidden: false, ...entry });
  return id;
}

function serializeProps(props) {
  const out = {};
  for (const [key, value] of Object.entries(props)) {
    if (key === "children" || key === "ref" || key === "key") continue;
    if (typeof value === "function") out[key] = "ƒ";
    else if (value === undefined) continue;
    else if (value !== null && typeof value === "object") {
      try {
        out[key] = JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === "function" ? "ƒ" : v)));
      } catch {
        out[key] = "[unserializable]";
      }
    } else out[key] = value;
  }
  return out;
}

function detach(childId) {
  const child = shadow.get(childId);
  if (!child || child.parent === null) return;
  const parent = shadow.get(child.parent);
  if (parent) parent.children = parent.children.filter((c) => c !== childId);
  child.parent = null;
}

function drop(id) {
  const entry = shadow.get(id);
  if (!entry) return;
  for (const child of entry.children) drop(child);
  shadow.delete(id);
  live.delete(id);
}

function wrap(config) {
  const insert = (original) =>
    function (parent, child, before) {
      const result = original.call(this, parent, child, before);
      const parentId = idOf(parent);
      const childId = idOf(child);
      const beforeId = before ? idOf(before) : null;
      detach(childId);
      const entry = shadow.get(parentId);
      const at = beforeId === null ? -1 : entry.children.indexOf(beforeId);
      if (at < 0) entry.children.push(childId);
      else entry.children.splice(at, 0, childId);
      shadow.get(childId).parent = parentId;
      pending.push({ op: "insert", parent: parentId, child: childId, before: beforeId });
      return result;
    };
  const remove = (original) =>
    function (parent, child) {
      const result = original.call(this, parent, child);
      const childId = ids.get(child);
      if (childId !== undefined) {
        detach(childId);
        drop(childId);
        pending.push({ op: "remove", child: childId });
      }
      return result;
    };
  const setHidden = (original, hidden) =>
    function (node, ...rest) {
      const result = original.call(this, node, ...rest);
      const id = idOf(node);
      shadow.get(id).hidden = hidden;
      pending.push({ op: "hidden", id, hidden });
      return result;
    };

  return {
    ...config,
    createInstance(type, props, ...rest) {
      const node = config.createInstance.call(this, type, props, ...rest);
      const entry = { type: node.nodeName || type, props: serializeProps(props), tags: tagsFor(rest[2]) };
      const id = register(node, entry);
      pending.push({ op: "create", id, type: entry.type, props: entry.props, tags: entry.tags });
      return node;
    },
    createTextInstance(text, ...rest) {
      const node = config.createTextInstance.call(this, text, ...rest);
      const id = register(node, { type: "#text", text });
      pending.push({ op: "create", id, type: "#text", text });
      return node;
    },
    appendInitialChild: insert(config.appendInitialChild),
    appendChild: insert(config.appendChild),
    appendChildToContainer: insert(config.appendChildToContainer),
    insertBefore: insert(config.insertBefore),
    insertInContainerBefore: insert(config.insertInContainerBefore),
    removeChild: remove(config.removeChild),
    removeChildFromContainer: remove(config.removeChildFromContainer),
    commitUpdate(node, type, oldProps, newProps, ...rest) {
      const result = config.commitUpdate.call(this, node, type, oldProps, newProps, ...rest);
      const id = idOf(node);
      const props = serializeProps(newProps);
      shadow.get(id).props = props;
      pending.push({ op: "props", id, props });
      return result;
    },
    commitTextUpdate(node, oldText, newText) {
      const result = config.commitTextUpdate.call(this, node, oldText, newText);
      const id = idOf(node);
      shadow.get(id).text = newText;
      pending.push({ op: "text", id, text: newText });
      return result;
    },
    hideInstance: setHidden(config.hideInstance, true),
    unhideInstance: setHidden(config.unhideInstance, false),
    hideTextInstance: setHidden(config.hideTextInstance, true),
    unhideTextInstance: setHidden(config.unhideTextInstance, false),
    resetAfterCommit(...args) {
      const result = config.resetAfterCommit.apply(this, args);
      flush();
      return result;
    },
  };
}

// What a host node *is* (a user message, a tool call, a markdown table) is not
// in the host tree, but the React components above it carry it in their props.
// Component names are minified; prop names are not, so those are what is read.
function describe(props, put) {
  // A transcript row shows one content block of one message.
  const content = props.message?.message?.content;
  const part = props.param ?? (typeof content === "string" ? { type: "text" } : content?.[0]);
  put("kind", props.message?.type);
  put("subkind", props.message?.subtype);
  put("part", part?.type);
  put("tool", part?.type === "tool_use" ? part.name : undefined);
  // ccRestyleBlock is "prose", "code", "list" or "block"; a "block" holds one
  // component whose token says whether it is a table or a blockquote.
  const block = props.ccRestyleBlock === "block" ? props.children?.props?.token?.type ?? "block" : props.ccRestyleBlock;
  put("md", props.token?.type ?? props.item?.type ?? block);
  put("lang", props.token?.lang);
  if (typeof props.cursorOffset === "number" && typeof props.commitEdit === "function") put("kind", "prompt-input");
}

// A node is tagged by the components between it and its host parent, which
// makes it the outermost element of whatever those components render. A tag an
// outer element already carries is not repeated on the elements inside it.
function tagsFor(fiber) {
  const own = {};
  let outer = false;
  for (let at = fiber?.return, hops = 0; at && hops < 400; at = at.return, hops++) {
    if (typeof at.type === "string") { outer = true; continue; }
    const props = at.memoizedProps ?? at.pendingProps;
    if (props === null || typeof props !== "object") continue;
    describe(props, (key, value) => {
      if (typeof value !== "string" || value === "") return;
      if (outer) { if (own[key] === value) delete own[key]; }
      else if (!(key in own)) own[key] = value;
    });
    if (outer && Object.keys(own).length === 0) break;
  }
  return Object.keys(own).length > 0 ? own : undefined;
}

function cursorState() {
  const id = cursor && ids.get(cursor.node.deref());
  return id === undefined || id === null ? null : { id, x: cursor.x, y: cursor.y };
}

function snapshot() {
  const nodes = [];
  for (const [id, entry] of shadow) {
    nodes.push({ id, type: entry.type, props: entry.props, tags: entry.tags, text: entry.text, hidden: entry.hidden, scroll: entry.scroll, children: entry.children });
  }
  return { kind: "snapshot", mode, roots, nodes, cursor: cursorState(), terminal: terminalSize(), theme: theme(), notice };
}

function terminalSize() {
  return { columns: process.stdout.columns || 80, rows: process.stdout.rows || 24 };
}

function flush() {
  if (pending.length === 0) return;
  const ops = pending;
  pending = [];
  if (clients.size > 0) broadcast({ kind: "ops", ops });
}

// ---------------------------------------------------------------------------
// 3. Local server: page, WebSocket, input, size and scroll sync
// ---------------------------------------------------------------------------

const LOCAL_HOSTS = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
const knownHost = (host) => LOCAL_HOSTS.has(host) || (extraHost !== "" && host === extraHost);
const COOKIE = `restyle-${port}`; // cookies ignore ports, and each session has its own token
const digest = (text) => crypto.createHash("sha256").update(text).digest();

// The socket is a keyboard into the session, so only this page may use it:
// another site open in the same browser sends its own Origin, a rebound DNS
// name sends its own Host, and a proxy in front announces itself in headers.
// Returns the response that turns the request away, or null to let it in.
function refuse(request, url) {
  const origin = request.headers.get("origin");
  if (!knownHost(request.headers.get("host")) || (origin !== null && !knownHost(new URL(origin).host))) {
    return new Response("forbidden", { status: 403 });
  }
  if (token === "") {
    const proxied = ["forwarded", "x-forwarded-for", "x-forwarded-host"].some((name) => request.headers.has(name));
    return proxied ? new Response("This page is only served to its own machine. To reach it through a proxy, start claude-restyle with --ui-host <name>.", { status: 403 }) : null;
  }
  // Reachable from elsewhere: the link's token is required, and kept in a
  // cookie after the first visit so it does not stay in the address bar.
  const fromLink = url.searchParams.get("token");
  const given = fromLink ?? new RegExp(`(?:^|; )${COOKIE}=([^;]+)`).exec(request.headers.get("cookie") || "")?.[1] ?? "";
  if (!crypto.timingSafeEqual(digest(given), digest(token))) return new Response("This link needs its token. Use the one claude-restyle printed when it started.", { status: 403 });
  if (fromLink === null) return null;
  url.searchParams.delete("token");
  const secure = request.headers.get("x-forwarded-proto") === "https" ? "; Secure" : "";
  return new Response(null, { status: 302, headers: { location: url.pathname + url.search, "set-cookie": `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict${secure}` } });
}

function startServer() {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch(request, srv) {
      const url = new URL(request.url);
      const refusal = refuse(request, url);
      if (refusal) return refusal;
      if (url.pathname === "/ws") {
        return srv.upgrade(request) ? undefined : new Response("expected websocket", { status: 400 });
      }
      if (url.pathname === "/snapshot.json") return Response.json(snapshot());
      const file = url.pathname === "/" ? "client.html" : url.pathname.slice(1);
      return file in PAGE_FILES ? page(file, PAGE_FILES[file]) : new Response("not found", { status: 404 });
    },
    websocket: {
      open(socket) {
        clients.add(socket);
        socket.send(JSON.stringify(snapshot()));
      },
      close(socket) {
        clients.delete(socket);
        if (sizeOwner === socket) setSizeOverride(null, null);
      },
      message(socket, raw) {
        const message = JSON.parse(String(raw));
        if (message.kind === "input") process.stdin.push(Buffer.from(message.data, "utf8"));
        else if (message.kind === "resize") setSizeOverride(socket, message.size);
        else if (message.kind === "click") click(message);
      },
    },
  });
  server.unref();
  installSizeOverride();
  process.stdout.on("resize", () => broadcast({ kind: "terminal", terminal: terminalSize() }));

  // Saving theme.css restyles open pages; saving another page file reloads them.
  for (const dir of [PAGE_DIR, userDir]) {
    if (!dir || !fs.existsSync(dir)) continue;
    fs.watch(dir, (_event, name) => {
      if (name in PAGE_FILES && pageFile(name).startsWith(dir + path.sep)) broadcast({ kind: "changed", name });
    }).unref();
  }

  // Scroll offsets are set imperatively on host nodes, outside React commits,
  // so they are polled while a browser is attached.
  setInterval(() => {
    if (clients.size > 0) syncScroll();
  }, 33).unref();
}

// The page: markup, base styles, script, and the user's theme.
const PAGE_FILES = {
  "client.html": "text/html; charset=utf-8",
  "client.css": "text/css; charset=utf-8",
  "client.js": "text/javascript; charset=utf-8",
  "flow.js": "text/javascript; charset=utf-8",
  "theme.css": "text/css; charset=utf-8",
  "logo.svg": "image/svg+xml",
};

// The user's own theme.css and logo.svg, when they exist, replace ours.
const USER_FILES = new Set(["theme.css", "logo.svg"]);
function pageFile(name) {
  const own = userDir && USER_FILES.has(name) ? path.join(userDir, name) : "";
  return own && fs.existsSync(own) ? own : path.join(PAGE_DIR, name);
}

// Read on every request, so edits show up on reload without restarting claude.
function page(name, type) {
  return new Response(fs.readFileSync(pageFile(name)), { headers: { "content-type": type, "cache-control": "no-store" } });
}

function broadcast(message) {
  const text = JSON.stringify(message);
  for (const client of clients) client.send(text);
}

// The app lays itself out for a terminal of columns x rows. A browser may take
// over those numbers so the React tree is laid out for the browser window.
let sizeOverride = null;
let sizeOwner = null;

function installSizeOverride() {
  const out = process.stdout;
  for (const key of ["columns", "rows"]) {
    let holder = out;
    while (holder && !Object.getOwnPropertyDescriptor(holder, key)) holder = Object.getPrototypeOf(holder);
    const original = holder ? Object.getOwnPropertyDescriptor(holder, key) : { value: out[key], writable: true };
    let stored = original.value;
    Object.defineProperty(out, key, {
      configurable: true,
      enumerable: true,
      get() {
        if (sizeOverride) return sizeOverride[key];
        return original.get ? original.get.call(out) : stored;
      },
      set(value) {
        if (original.set) original.set.call(out, value);
        else stored = value;
      },
    });
  }
  const getWindowSize = out.getWindowSize;
  out.getWindowSize = function () {
    return sizeOverride ? [sizeOverride.columns, sizeOverride.rows] : getWindowSize.call(this);
  };
}

function setSizeOverride(socket, size) {
  sizeOverride = size ? { columns: Math.max(20, size.columns | 0), rows: Math.max(5, size.rows | 0) } : null;
  sizeOwner = size ? socket : null;
  process.stdout.emit("resize");
}

// A click on an element of the page, for when the app is not reading mouse
// reports (it only does in fullscreen). This is the renderer's own dispatch,
// minus the hit test: focus the nearest focusable node, then let the click
// bubble through the onClick handlers above the target.
function click({ id, x = 0, y = 0, mods }) {
  const target = live.get(id)?.deref();
  if (!target) return;
  const at = target.cachedLayout;
  let stopped = false;
  const event = {
    col: at ? Math.floor(at.x + x * at.width) : 0,
    row: at ? Math.floor(at.y + y * at.height) : 0,
    localCol: 0,
    localRow: 0,
    cellIsBlank: false,
    hyperlinkUrl: undefined,
    isWindowActivation: false,
    mods: { shift: false, alt: false, ctrl: false, ...mods },
    defaultAllowed: false,
    allowDefault() { this.defaultAllowed = true; },
    dropAsStray() {},
    endClickChain() {},
    preventDefault() {},
    stopPropagation() {},
    stopImmediatePropagation() { stopped = true; },
    consume() { stopped = true; },
    didStopImmediatePropagation: () => stopped,
  };
  let root = target;
  while (root.parentNode) root = root.parentNode;
  for (let node = target; node; node = node.parentNode) {
    if (typeof node.attributes?.tabIndex !== "number") continue;
    root.focusManager?.handleClickFocus(node);
    break;
  }
  for (let node = target; node && !stopped; node = node.parentNode) {
    const handler = node._eventHandlers?.onClick;
    if (!handler) continue;
    const layout = node.cachedLayout;
    if (layout) Object.assign(event, { localCol: event.col - layout.x, localRow: event.row - layout.y });
    event.defaultAllowed = false;
    handler(event);
  }
}

function syncScroll() {
  const ops = [];
  for (const [id, entry] of shadow) {
    const style = entry.props?.style ?? entry.props; // flat on boxes in newer builds
    if (!style || (style.overflowY ?? style.overflow) !== "scroll") continue;
    const node = live.get(id)?.deref();
    if (!node) continue;
    const top = node.scrollTopRendered ?? node.scrollTop ?? 0;
    const sticky = node.stickyScroll ?? Boolean(node.attributes?.stickyScroll);
    if (entry.scroll && entry.scroll.top === top && entry.scroll.sticky === sticky) continue;
    entry.scroll = { top, sticky };
    ops.push({ op: "scroll", id, top, sticky });
  }
  if (ops.length > 0) broadcast({ kind: "ops", ops });
}

function theme() {
  const configDir = process.env.CLAUDE_CONFIG_DIR || os.homedir();
  const file = path.join(configDir, ".claude.json");
  if (!fs.existsSync(file)) return "dark";
  return String(JSON.parse(fs.readFileSync(file, "utf8")).theme || "dark").includes("light") ? "light" : "dark";
}
