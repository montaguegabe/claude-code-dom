#!/usr/bin/env node
// Runs the Claude Code you already have with hook.js preloaded, so its screen
// is also drawn as a web page. Options that start with --ui- are ours; every
// other argument goes to claude unchanged.
const { spawn, spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const root = path.join(__dirname, "..");
const pkg = require(path.join(root, "package.json"));
const userDir = process.env.CLAUDE_RESTYLE_USER_DIR || path.join(os.homedir(), ".claude-restyle");
const FIRST_PORT = 4777, PORTS_TO_TRY = 20;

const USAGE = `claude-restyle ${pkg.version}: Claude Code, drawn as a web page

  claude-restyle [options] [anything claude accepts]

  --ui-grid          mirror the fullscreen terminal app cell for cell
                     (the default is a flowing document you can restyle)
  --ui-theme         print the path of your theme file and exit
  --ui-port <n>      serve the page on this port (default: the first free one from ${FIRST_PORT})
  --ui-host <name>   also accept the page through this host name (with its port, if
                     it has one), for a tunnel or proxy you run yourself; the link
                     then carries a secret token
  --ui-no-open       do not open the page in a browser
  --ui-help          this text

The look is yours to change: ${tilde(path.join(userDir, "theme.css"))} is made on the first run, and
saving it restyles open pages at once. The page is served on 127.0.0.1 only.
CLAUDE_BIN names another claude to run.`;

function tilde(file) {
  return file.startsWith(os.homedir() + path.sep) ? "~" + file.slice(os.homedir().length) : file;
}

function fail(message) {
  console.error(`claude-restyle: ${message}`);
  process.exit(1);
}

// ---------------------------------------------------------------- options

function parse(argv) {
  const options = { grid: false, theme: false, open: true, help: false, port: process.env.CLAUDE_RESTYLE_PORT || null, host: process.env.CLAUDE_RESTYLE_HOST || null };
  const rest = [];
  for (let index = 0; index < argv.length; index++) {
    const [name, inline] = argv[index].startsWith("--ui-") ? argv[index].split(/=(.*)/s) : [argv[index]];
    const value = () => inline ?? argv[++index] ?? fail(`${name} needs a value`);
    if (name === "--ui-grid") options.grid = true;
    else if (name === "--ui-theme") options.theme = true;
    else if (name === "--ui-no-open") options.open = false;
    else if (name === "--ui-help") options.help = true;
    else if (name === "--ui-port") options.port = value();
    else if (name === "--ui-host") options.host = value();
    else if (name.startsWith("--ui-")) fail(`unknown option ${name}\n\n${USAGE}`);
    else rest.push(argv[index]);
  }
  if (options.port !== null && !/^\d+$/.test(String(options.port))) fail(`--ui-port needs a number, not "${options.port}"`);
  return { options, rest };
}

// ------------------------------------------------------------------ steps

// Your own copy of the look, outside the package so updates never replace
// your changes. It is made on the first run. For as long as it is exactly what
// we wrote there, a release with a newer look brings it up to date.
function ownTheme() {
  const file = path.join(userDir, "theme.css"), stamp = path.join(userDir, ".bundled-theme");
  const hash = (data) => crypto.createHash("sha256").update(data).digest("hex");
  const bundled = fs.readFileSync(path.join(root, "page", "theme.css"));
  const untouched = fs.existsSync(file) && fs.existsSync(stamp) && hash(fs.readFileSync(file)) === fs.readFileSync(stamp, "utf8");
  if (!fs.existsSync(file) || (untouched && hash(bundled) !== fs.readFileSync(stamp, "utf8"))) {
    fs.mkdirSync(userDir, { recursive: true });
    fs.writeFileSync(file, bundled);
    fs.writeFileSync(stamp, hash(bundled));
  }
  return file;
}

function findClaude() {
  const name = process.env.CLAUDE_BIN || "claude";
  if (name.includes(path.sep)) return fs.existsSync(name) ? name : null;
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    const file = path.join(dir, name);
    if (dir && fs.existsSync(file) && fs.statSync(file).isFile()) return file;
  }
  return null;
}

// Bun splits BUN_OPTIONS on spaces and understands a backslash before one.
function preload() {
  const flag = `--preload ${path.join(root, "hook.js").replace(/[\\\s]/g, "\\$&")}`;
  return process.env.BUN_OPTIONS ? `${process.env.BUN_OPTIONS} ${flag}` : flag;
}

// Asks the hook, inside `claude --version`, whether it can find what it patches
// in this build. The first run on a new build also writes the patched copies,
// which takes a few seconds, so that wait happens here and not behind the app.
function probe(claude) {
  const report = path.join(os.tmpdir(), `claude-restyle-probe-${process.pid}-${crypto.randomBytes(4).toString("hex")}.json`);
  const run = spawnSync(claude, ["--version"], { env: { ...process.env, BUN_OPTIONS: preload(), CLAUDE_RESTYLE_PROBE: report }, encoding: "utf8" });
  if (run.error) fail(`could not run ${claude}: ${run.error.message}`);
  const version = /\d+\.\d+\.\d+/.exec(run.stdout || "")?.[0] ?? null;
  if (!fs.existsSync(report)) return { version, problem: "the hook did not load. It needs the native Claude Code install (a single executable), not the npm one." };
  const { supported } = JSON.parse(fs.readFileSync(report, "utf8"));
  fs.rmSync(report);
  return { version, problem: supported ? null : `this release of claude-code-restyle (${pkg.version}) cannot find Claude Code ${version ?? ""}'s renderer. Check for a newer one: npm view claude-code-restyle version` };
}

const newer = (a, b) => a.split(".").map(Number).reduce((sign, part, index) => sign || Math.sign(part - Number(b.split(".")[index])), 0) > 0;

function isFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

const alive = (pid) => {
  try { return process.kill(pid, 0); } catch (error) { return error.code === "EPERM"; }
};

// Claude Code binds the port seconds after it is chosen, so two sessions started
// in the same moment would both find it free. A claim file, written with a flag
// that fails if the file is already there, decides which of them has it.
function claim(port) {
  const file = path.join(os.tmpdir(), `claude-restyle-port-${port}`);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: "wx" });
      process.on("exit", () => fs.rmSync(file, { force: true }));
      return true;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (alive(Number(fs.readFileSync(file, "utf8")))) return false;
      fs.rmSync(file, { force: true }); // left behind by a launcher that was killed
    }
  }
  return false;
}

async function choosePort(asked) {
  if (asked !== null) return (await isFree(Number(asked))) ? Number(asked) : fail(`port ${asked} is in use`);
  for (let port = FIRST_PORT; port < FIRST_PORT + PORTS_TO_TRY; port++) if ((await isFree(port)) && claim(port)) return port;
  return fail(`no free port between ${FIRST_PORT} and ${FIRST_PORT + PORTS_TO_TRY - 1}; choose one with --ui-port`);
}

// A browser on this machine's screen is no use to someone signed in from another.
function hasScreen() {
  if (process.env.SSH_CONNECTION || process.env.SSH_TTY) return false;
  return process.platform === "darwin" || Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
}

function openWhenUp(port, url, child) {
  const started = Date.now();
  const attempt = () => {
    if (child.exitCode !== null || child.signalCode !== null || Date.now() - started > 30000) return;
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      // If there is no opener, the link printed above is the way in.
      spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
    });
    socket.once("error", () => setTimeout(attempt, 250));
  };
  attempt();
}

function run(claude, args, env) {
  const child = spawn(claude, args, { stdio: "inherit", env });
  child.on("error", (error) => fail(`could not run ${claude}: ${error.message}`));
  // Ctrl+C reaches claude through the terminal; the others are passed on.
  process.on("SIGINT", () => {});
  for (const signal of ["SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
  return child;
}

const finished = (child) => new Promise((resolve) => child.on("exit", (code, signal) => resolve(signal ? 1 : code)));

// ------------------------------------------------------------------- main

async function main() {
  const { options, rest } = parse(process.argv.slice(2));
  if (options.help) return console.log(USAGE);
  if (options.theme) return console.log(ownTheme());
  if (process.platform === "win32") fail("Windows is not supported yet.");

  const claude = findClaude();
  if (!claude) fail(`${process.env.CLAUDE_BIN || "claude"} was not found. Install Claude Code first: https://claude.com/claude-code`);

  const { version, problem } = probe(claude);
  if (problem) {
    const notice = `claude-restyle: ${problem}\nclaude-restyle: starting plain claude instead.`;
    console.error(notice);
    const code = await finished(run(claude, rest, process.env));
    console.error(notice);
    process.exit(code);
  }

  const port = await choosePort(options.port);
  const token = options.host ? process.env.CLAUDE_RESTYLE_TOKEN || crypto.randomBytes(24).toString("base64url") : "";
  const query = token ? `?token=${token}` : "";
  const url = `http://127.0.0.1:${port}/${query}`;
  const untested = version && newer(version, pkg.testedClaudeCode);
  const env = {
    ...process.env,
    BUN_OPTIONS: preload(),
    CLAUDE_RESTYLE_BUN_OPTIONS: process.env.BUN_OPTIONS || "",
    CLAUDE_RESTYLE_PORT: String(port),
    CLAUDE_RESTYLE_HOST: options.host || "",
    CLAUDE_RESTYLE_TOKEN: token,
    CLAUDE_RESTYLE_USER_DIR: userDir,
    CLAUDE_RESTYLE_NOTICE: untested ? `Claude Code ${version} is newer than the last one this release was tested with (${pkg.testedClaudeCode}). If the page looks wrong, update claude-code-restyle.` : "",
    // The agent view (left arrow on an empty prompt) hands the terminal to
    // another process, which draws as raw terminal output the page cannot mirror.
    CLAUDE_CODE_DISABLE_AGENT_VIEW: "1",
  };
  let args = rest;
  if (!options.grid) {
    // Without the alternate screen, Claude Code keeps the whole transcript as
    // one column, so the page is a document that scrolls natively.
    env.CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN = "1";
    // With a prose width set, Claude Code keeps code blocks apart from the text
    // around them, which is what lets a theme style the two differently.
    args = ["--settings", '{"maxProseWidth":9999}', ...rest];
  }

  console.log(`claude-restyle: ${url}`);
  console.log(`claude-restyle: the look is ${tilde(ownTheme())}`);
  if (options.host) console.log(`claude-restyle: https://${options.host}/${query}`);
  if (untested) console.log(`claude-restyle: ${env.CLAUDE_RESTYLE_NOTICE}`);

  const child = run(claude, args, env);
  if (options.open && hasScreen()) openWhenUp(port, url, child);
  process.exit(await finished(child));
}

main();
