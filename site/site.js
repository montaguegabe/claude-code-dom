"use strict";

// ------------------------------------------------------------ light and dark

// The page follows the system until a choice is made; after that the choice is
// kept (index.html applies it before the first paint). The demo is the product's
// page, which keeps its own choice under restyle-theme in the same storage, so it
// is told every time: the two are always in the same mode.
const root = document.documentElement;
const systemDark = matchMedia("(prefers-color-scheme: dark)");
const mode = () => root.dataset.theme || (systemDark.matches ? "dark" : "light");
const keep = (name, value) => { try { localStorage.setItem(name, value); } catch {} };
let demo = null; // the demo's window, once its recording is ready

function showMode() {
  keep("restyle-theme", mode());
  if (demo) demo.document.documentElement.dataset.theme = mode();
}
function chooseMode(next) {
  root.dataset.theme = next;
  keep("restyle-site-theme", next);
  showMode();
  showLook();
}
document.getElementById("theme-toggle").addEventListener("click", () => chooseMode(mode() === "dark" ? "light" : "dark"));
systemDark.addEventListener("change", () => { showMode(); showLook(); });

// ------------------------------------------------------------------ copying

for (const button of document.querySelectorAll("button[data-copy]")) {
  button.addEventListener("click", async () => {
    await navigator.clipboard.writeText(button.dataset.copy);
    button.textContent = "Copied";
    setTimeout(() => { button.textContent = "Copy"; }, 1600);
  });
}

// -------------------------------------------------------- the recorded session

// One clock, in seconds from the start of the recording, drives both sides.
// assets/session.json holds the terminal's text at each moment. The demo is the
// product's page in a frame, fed the updates that had arrived by the same
// moment (demo/replay.js).
const terminal = document.getElementById("term");
const view = document.getElementById("demo-view");
const toggle = document.getElementById("replay-toggle");
const progress = document.getElementById("replay-progress");
const stillOnly = matchMedia("(prefers-reduced-motion: reduce)").matches;
const REST = 3.5;        // seconds the finished session stays before it starts again
const PAGE_WIDTH = 700;  // the page is laid out for at least this width: a narrower frame shows it scaled down,
const SMALLEST = 0.77;   // but never by more than this, so its text stays readable on a phone
const GIVE_UP = 8000;    // milliseconds to wait for the demo before showing a picture instead

// The frame is made here, so that without the script there is a picture in its place.
function loadDemo() {
  const frame = document.createElement("iframe");
  frame.src = "demo/";
  frame.title = "The browser page, playing the recorded session";
  new ResizeObserver(([entry]) => view.style.setProperty("--scale", Math.min(1, Math.max(SMALLEST, entry.contentRect.width / PAGE_WIDTH)))).observe(view);
  showMode(); // before the page reads its mode
  const ready = new Promise((resolve, reject) => {
    frame.addEventListener("load", () => (frame.contentWindow.replay ? frame.contentWindow.replay.ready.then(resolve, reject) : reject(new Error("The demo did not start"))));
    setTimeout(() => reject(new Error("The demo took too long")), GIVE_UP);
  });
  view.append(frame);
  return ready.then(({ duration }) => ({ window: frame.contentWindow, duration }));
}

function playSession(session, page) {
  demo = page.window;
  const { replay } = demo;
  const lastFrame = session.frames.length - 1;
  let time = 0;            // where the clock is
  let wanted = !stillOnly; // the reader has not paused it
  let onScreen = false;
  let running = false, before = 0, shown = -1;

  const draw = () => {
    const at = Math.min(time, session.duration);
    let low = 0, high = lastFrame;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (session.times[middle] <= at) low = middle; else high = middle - 1;
    }
    if (low !== shown) terminal.innerHTML = session.texts[session.frames[(shown = low)]];
    replay.show(at);
    progress.style.transform = `scaleX(${at / session.duration})`;
  };
  const restart = () => { time = 0; replay.restart(); };
  const tick = (now) => {
    if (!running) return;
    // A tab left in the background comes back to where it was, not to the end.
    time += Math.min(0.1, (now - before) / 1000);
    before = now;
    if (time >= session.duration + REST) restart();
    draw();
    requestAnimationFrame(tick);
  };
  const update = () => {
    toggle.textContent = wanted ? "Pause" : "Play";
    if (running === (wanted && onScreen)) return;
    running = !running;
    if (running) { before = performance.now(); requestAnimationFrame(tick); }
  };

  toggle.addEventListener("click", () => {
    wanted = !wanted;
    if (wanted && time >= session.duration) restart();
    update();
  });
  document.getElementById("replay-restart").addEventListener("click", () => {
    restart();
    draw();
    wanted = true;
    update();
  });
  // It plays while it is on screen.
  new IntersectionObserver(([entry]) => { onScreen = entry.isIntersecting; update(); }, { threshold: 0.35 }).observe(view);

  // With motion turned down, both sides rest on the finished session until Play is pressed.
  if (stillOnly) time = session.duration;
  draw();
  update();

  // The page's own Light/dark button changes this page with it.
  demo.document.getElementById("theme").addEventListener("click", () => chooseMode(demo.document.documentElement.dataset.theme));
  demo.document.getElementById("styled").addEventListener("click", showLook);
  // The box may have been typed in while the demo was loading.
  replay.restyle(box.value);
  view.classList.add("ready");
  showLook();
}

// ------------------------------------------------------------- restyling it

// Each look is the CSS its button puts in the box, with the two things the
// page's own buttons decide: light or dark, and theme.css on or off. The box is
// applied to the demo after theme.css, on every keystroke.
const box = document.getElementById("restyle-css");
const lookButtons = [...document.querySelectorAll("#looks button")];
const looks = new Map([...document.querySelectorAll("script[data-look]")].map((source) =>
  [source.dataset.look, { css: source.textContent.trim(), mode: source.dataset.mode, themed: source.dataset.theme !== "off" }]));

// The button whose look is what the page shows now, if any.
function showLook() {
  if (!demo) return;
  for (const button of lookButtons) {
    const look = looks.get(button.dataset.look);
    const on = box.value.trim() === look.css && demo.replay.themed === look.themed && (!look.mode || look.mode === mode());
    button.setAttribute("aria-pressed", String(on));
  }
}
for (const button of lookButtons) {
  button.addEventListener("click", () => {
    if (!demo) return;
    const look = looks.get(button.dataset.look);
    box.value = look.css;
    demo.replay.restyle(look.css, look.themed);
    if (look.mode && look.mode !== mode()) chooseMode(look.mode);
    showLook();
  });
}
box.addEventListener("input", () => {
  if (!demo) return;
  demo.replay.restyle(box.value);
  showLook();
});
box.value = looks.get(mode() === "dark" ? "dark" : "bundled").css;

// ------------------------------------------- selectors on the real screenshot

function pointOutParts(parts) {
  const picture = document.querySelector("#shot .shot-picture");
  const buttons = [...document.querySelectorAll("#selectors button")];
  const marks = new Map();
  for (const [name, box] of Object.entries(parts)) {
    const mark = document.createElement("i");
    mark.className = "hl";
    const percent = (value) => `${(value * 100).toFixed(2)}%`;
    Object.assign(mark.style, { left: percent(box.x), top: percent(box.y), width: percent(box.w), height: percent(box.h) });
    picture.append(mark);
    marks.set(name, mark);
  }
  const choose = (name) => {
    for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset.part === name));
    for (const [part, mark] of marks) mark.classList.toggle("on", part === name);
  };
  for (const button of buttons) {
    button.addEventListener("click", () => choose(button.dataset.part));
    button.addEventListener("pointerenter", () => choose(button.dataset.part));
    button.addEventListener("focus", () => choose(button.dataset.part));
  }
  choose(buttons.find((button) => button.getAttribute("aria-pressed") === "true").dataset.part);
}

// ----------------------------------------------------------------- starting

fetch("assets/session.json").then((response) => response.json()).then((session) => {
  pointOutParts(session.parts);
  document.getElementById("update-count").textContent = session.updates.toLocaleString("en-US");
  terminal.innerHTML = session.texts[session.frames.at(-1)];
  loadDemo().then((page) => playSession(session, page), (error) => {
    // No demo (storage is blocked, say): the page is as it would be without the script.
    console.warn(error);
    root.classList.remove("js");
    view.innerHTML = view.querySelector("noscript").textContent;
  });
});
