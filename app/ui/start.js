"use strict";
// The start page of a window: choose a folder, and the app runs Claude Code
// there and replaces this page with the session's.
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);

function say(element, text) {
  element.textContent = text || "";
  element.hidden = !text;
}

async function start(folder) {
  document.body.classList.add("busy");
  say($("problem"), "");
  say($("notice"), "");
  say($("status"), "Starting Claude Code…");
  try {
    // The page stays as it is until the app points the window at the session.
    await invoke("start_session", { folder, resume: $("resume").checked });
  } catch (problem) {
    failed(problem);
  }
}

function failed(problem) {
  document.body.classList.remove("busy");
  say($("status"), "");
  say($("problem"), String(problem));
}

function listRecent(folders, home) {
  $("recent").hidden = folders.length === 0;
  $("folders").replaceChildren(...folders.map((folder) => {
    const button = document.createElement("button");
    button.type = "button";
    const name = button.appendChild(document.createElement("span"));
    name.className = "name";
    name.textContent = folder.split("/").filter(Boolean).pop() || folder;
    const path = button.appendChild(document.createElement("span"));
    path.className = "path";
    path.textContent = home && folder.startsWith(home + "/") ? "~" + folder.slice(home.length) : folder;
    button.addEventListener("click", () => start(folder));
    const item = document.createElement("li");
    item.append(button);
    return item;
  }));
}

$("choose").addEventListener("click", async () => {
  const folder = await invoke("choose_folder");
  if (folder) start(folder);
});

listen("session-failed", (event) => failed(event.payload));

invoke("start_page").then((page) => {
  listRecent(page.recent, page.home);
  say($("notice"), page.notice);
  if (page.start) start(page.start);
});
