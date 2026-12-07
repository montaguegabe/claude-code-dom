"use strict";

// ------------------------------------------------------------ light and dark

// The page follows the system until the button is used; after that the choice
// is kept (index.html applies it before the first paint).
document.getElementById("theme-toggle").addEventListener("click", () => {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  root.dataset.theme = dark ? "light" : "dark";
  try { localStorage.setItem("ccdom-site-theme", root.dataset.theme); } catch {}
});

// ------------------------------------------------------------------ copying

for (const button of document.querySelectorAll("button[data-copy]")) {
  button.addEventListener("click", async () => {
    await navigator.clipboard.writeText(button.dataset.copy);
    button.textContent = "Copied";
    setTimeout(() => { button.textContent = "Copy"; }, 1600);
  });
}

// -------------------------------------------------------- the recorded session

// assets/session.json holds the terminal's text at every frame of the film of
// the page (assets/session.mp4), so the two are shown at the same moments.
const film = document.getElementById("replay");
const terminal = document.getElementById("term");
const toggle = document.getElementById("replay-toggle");
const stillOnly = matchMedia("(prefers-reduced-motion: reduce)").matches;
let stopped = stillOnly; // paused by the reader, as opposed to by scrolling away

function showSession(session) {
  const lastFrame = session.frames.length - 1;
  let shown = -1;
  const show = (frame) => {
    if (frame === shown) return;
    shown = frame;
    terminal.innerHTML = session.texts[session.frames[frame]];
  };
  const frameAt = (time) => {
    let low = 0, high = lastFrame;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (session.times[middle] <= time) low = middle; else high = middle - 1;
    }
    return low;
  };
  // Before the film has played, both sides rest on the finished session.
  const follow = () => {
    show(film.played.length === 0 ? lastFrame : frameAt(film.currentTime));
    if (!film.paused) requestAnimationFrame(follow);
  };
  film.addEventListener("play", follow);
  film.addEventListener("seeked", follow);
  follow();
  document.getElementById("update-count").textContent = session.updates.toLocaleString("en-US");
  pointOutParts(session.parts);
}

function label() {
  toggle.textContent = film.paused ? "Play" : "Pause";
  toggle.setAttribute("aria-pressed", String(film.paused));
}
film.addEventListener("play", label);
film.addEventListener("pause", label);
toggle.addEventListener("click", () => {
  stopped = !film.paused;
  if (film.paused) film.play(); else film.pause();
});
label();

// It plays while it is on screen.
new IntersectionObserver(([entry]) => {
  if (entry.isIntersecting && !stopped) film.play().catch(() => {});
  else if (!entry.isIntersecting) film.pause();
}, { threshold: 0.35 }).observe(film);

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

fetch("assets/session.json").then((response) => response.json()).then(showSession);
