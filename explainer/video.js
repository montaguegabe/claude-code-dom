"use strict";

// Draws the video's frame for any time: window.seek(seconds) resolves once the
// frame is complete, which is what render.mjs screenshots. Nothing here runs
// on a clock, so a frame looks the same however long it took to draw.
//
// Timing comes from data.json: where each scene starts, and when each word of
// its narration is spoken. An element's data-at is either seconds into its
// scene or words of the narration ("Add a child", optionally "+0.3", and "#2"
// for the second time those words are said).

(async () => {
  const data = await (await fetch("data.json")).json();
  const F = data.footage;
  const scenes = data.scenes;
  const pending = []; // image decodes the current frame is waiting for

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const clamp = (x, low = 0, high = 1) => Math.min(high, Math.max(low, x));
  const ease = (p) => (p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2);
  const settle = (p) => 1 - (1 - p) ** 3;
  const overshoot = (p) => 1 + 2.70158 * (p - 1) ** 3 + 1.70158 * (p - 1) ** 2;
  const span = (t, from, length) => clamp((t - from) / length);
  const escapeHtml = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");

  // Piecewise-linear map from scene time to another clock, through [t, value] points.
  function remap(t, points) {
    for (let i = 1; i < points.length; i++) {
      if (t > points[i][0]) continue;
      const [a, from] = points[i - 1], [b, to] = points[i];
      return from + (to - from) * clamp((t - a) / (b - a));
    }
    return points.at(-1)[1];
  }

  // ------------------------------------------------------------- cues

  const bare = (word) => word.toLowerCase().replace(/[^a-z0-9]/g, "");

  function cue(scene, spec) {
    spec = String(spec).trim();
    if (/^-?[\d.]+$/.test(spec)) return Number(spec);
    const [, phrase, shift] = /^(.*?)(?:\s([+-][\d.]+))?$/.exec(spec);
    const offset = shift ? Number(shift) : 0;
    if (phrase === "end") return scene.duration + offset;
    // "Tool call#2" is the second time those words are said.
    const [words, nth = "1"] = phrase.split("#");
    const wanted = words.split(/\s+/).map(bare).filter(Boolean);
    let seen = 0;
    for (let i = 0; i + wanted.length <= scene.words.length; i++) {
      if (wanted.every((word, k) => bare(scene.words[i + k].word) === word) && ++seen === Number(nth)) return scene.voiceAt + scene.words[i].start + offset;
    }
    throw new Error(`"${phrase}" is not in the narration of scene ${scene.id}`);
  }

  // ------------------------------------------------- the real footage

  const lastFrame = F.frames.length - 1;
  const pageFrame = (index) => `build/footage/page-${index}.png`;
  const STILL = { plain: "build/footage/still-plain.png", restyled: "build/footage/still-restyled.png", themed: pageFrame(lastFrame) };

  function frameAt(time) {
    let index = 0;
    while (index < lastFrame && F.frames[index + 1] <= time) index++;
    return index;
  }

  // Terminal text with colour escapes -> one HTML string per row.
  const ANSI = ["#1c1c1c", "#b5372b", "#2f7d4f", "#96700a", "#2f5fb5", "#8e44ad", "#0f7f8c", "#b9b4a6", "#6b665b", "#d1493b", "#3a9a62", "#b58a12", "#4a79d8", "#a65fc4", "#17a0b0", "#e9e5da"];
  function ansi256(n) {
    if (n < 16) return ANSI[n];
    if (n >= 232) { const v = 8 + (n - 232) * 10; return `rgb(${v},${v},${v})`; }
    const c = n - 16, level = (x) => (x === 0 ? 0 : 55 + x * 40);
    return `rgb(${level(Math.floor(c / 36))},${level(Math.floor(c / 6) % 6)},${level(c % 6)})`;
  }
  function terminalRows(text) {
    let state = {};
    const sgr = (params) => {
      const codes = params === "" ? [0] : params.split(";").map(Number);
      for (let i = 0; i < codes.length; i++) {
        const c = codes[i];
        const extended = () => {
          if (codes[i + 1] === 5) { i += 2; return ansi256(codes[i]); }
          if (codes[i + 1] === 2) { i += 4; return `rgb(${codes[i - 2]},${codes[i - 1]},${codes[i]})`; }
          return "";
        };
        if (c === 0) state = {};
        else if (c === 1) state.bold = true;
        else if (c === 2) state.dim = true;
        else if (c === 3) state.italic = true;
        else if (c === 4) state.underline = true;
        else if (c === 7) state.inverse = true;
        else if (c === 22) { state.bold = false; state.dim = false; }
        else if (c === 23) state.italic = false;
        else if (c === 24) state.underline = false;
        else if (c === 27) state.inverse = false;
        else if (c >= 30 && c <= 37) state.fg = ANSI[c - 30];
        else if (c === 38) state.fg = extended();
        else if (c === 39) state.fg = "";
        else if (c >= 40 && c <= 47) state.bg = ANSI[c - 40];
        else if (c === 48) state.bg = extended();
        else if (c === 49) state.bg = "";
        else if (c >= 90 && c <= 97) state.fg = ANSI[c - 82];
        else if (c >= 100 && c <= 107) state.bg = ANSI[c - 92];
      }
    };
    return text.replace(/\n$/, "").split("\n").map((line) => {
      let html = "", last = 0;
      const emit = (chunk) => {
        if (!chunk) return;
        let fg = state.fg, bg = state.bg;
        if (state.inverse) [fg, bg] = [bg || "#fff", fg || "#1c1c1c"];
        const css = [fg && `color:${fg}`, bg && `background:${bg}`, state.bold && "font-weight:700", state.dim && "opacity:.55", state.italic && "font-style:italic", state.underline && "text-decoration:underline"].filter(Boolean);
        // Line and block characters are stretched to the row height so they join up, as in a terminal.
        const text = escapeHtml(chunk).replace(/[\u2500-\u259F]+/g, '<span class="draw">$&</span>');
        html += css.length ? `<span class="${bg ? "fill" : ""}" style="${css.join(";")}">${text}</span>` : text;
      };
      line = line.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[A-Za-ln-z]|\x1b[()][A-Z0-9]/g, "");
      for (const match of line.matchAll(/\x1b\[([0-9;]*)m/g)) {
        emit(line.slice(last, match.index));
        last = match.index + match[0].length;
        sgr(match[1]);
      }
      emit(line.slice(last));
      return html;
    });
  }
  const TERM = F.texts.map(terminalRows);
  const plainRows = (index) => F.texts[index].replace(/\x1b\[[0-9;]*m/g, "").split("\n");

  // A terminal window showing the capture nearest a footage time.
  function makeTerm(host, { rows = [0, F.rows], title = "claude  ·  96×30" } = {}) {
    host.classList.add("win", "term");
    host.innerHTML = `<div class="bar"><i></i><i></i><i></i><span>${title}</span></div><pre></pre>`;
    const pre = host.lastChild;
    let shown = -1;
    return (time) => {
      const text = F.term[frameAt(time)];
      if (text === shown) return;
      shown = text;
      let html = "";
      for (let row = rows[0]; row < rows[1]; row++) html += `<span class="line">${TERM[text][row] ?? ""}</span>`;
      pre.innerHTML = html;
    };
  }

  // A browser window showing a screenshot of the page; `crop` is the part of
  // the page (top and bottom, in page pixels) the window shows.
  function makeWeb(host, { crop = [0, F.viewport[1]], title = "127.0.0.1:4779" } = {}) {
    host.classList.add("win", "web");
    host.innerHTML = `<div class="bar"><i></i><i></i><i></i><span class="url">${title}</span></div><div class="view"><img><img></div>`;
    const view = host.lastChild, [base, top] = view.children;
    const scale = (parseFloat(host.style.width) - 2) / F.viewport[0];
    view.style.height = `${(crop[1] - crop[0]) * scale}px`;
    base.style.top = top.style.top = `${-crop[0] * scale}px`;
    const set = (img, src) => {
      if (img.dataset.src === src) return;
      img.dataset.src = src;
      img.src = src;
      pending.push(img.decode());
    };
    // `over` (0 to 1) is how much of a second screenshot shows on top of the first.
    const show = (src, above = src, over = 0) => {
      set(base, src);
      set(top, above);
      top.style.opacity = over;
    };
    show.frame = (time) => show(pageFrame(frameAt(time)));
    show.scale = scale;
    show.top = top;
    show.base = base;
    return show;
  }

  // Outlines over a page window, each labelled with the element's own markup.
  function addMarks(host, parts, scale, marks) {
    host.classList.add("marks");
    for (const mark of marks) {
      const box = parts[mark.part], pad = 3;
      const el = document.createElement("div");
      el.className = `mark ${mark.place || "inside"}`;
      el.style.cssText = `left:${box.x * scale - pad}px;top:${box.y * scale - pad}px;width:${box.width * scale + pad * 2}px;height:${box.height * scale + pad * 2}px`;
      el.dataset.at = mark.at;
      el.dataset.fx = "fade";
      if (mark.on) el.dataset.on = mark.on;
      else if (mark.anon) el.style.setProperty("--on", 0); // stays unnamed
      el.innerHTML = (mark.anon ? `<code class="anon">${escapeHtml(mark.anon)}</code>` : "") + (mark.label ? `<code class="named">${escapeHtml(mark.label)}</code>` : "");
      host.append(el);
    }
  }

  // Text that is typed in: returns a function of progress (0 to 1).
  function typer(el) {
    const leaves = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) leaves.push({ node, text: node.data });
    const total = leaves.reduce((sum, leaf) => sum + leaf.text.length, 0);
    return (p) => {
      let left = Math.round(clamp(p) * total);
      for (const leaf of leaves) {
        const take = Math.min(left, leaf.text.length);
        leaf.node.data = leaf.text.slice(0, take);
        left -= take;
      }
    };
  }

  // Dots that travel along an SVG path: place(i, p) puts dot i at p (0 to 1), or hides it.
  function dotsOn(group, path, count) {
    const length = path.getTotalLength();
    const dots = Array.from({ length: count }, () => {
      const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      dot.setAttribute("r", 7);
      dot.setAttribute("class", "dot");
      group.append(dot);
      return dot;
    });
    return (index, p) => {
      const dot = dots[index];
      const visible = p > 0 && p < 1;
      dot.style.display = visible ? "" : "none"; // not visibility: a visible child shows through a hidden scene
      if (!visible) return;
      const at = path.getPointAtLength(p * length);
      dot.setAttribute("cx", at.x);
      dot.setAttribute("cy", at.y);
      dot.style.opacity = Math.min(1, p * 8, (1 - p) * 8);
    };
  }
  // A steady stream on a path from `from` on: one dot every `every` seconds, `travel` seconds each.
  const stream = (place, count, t, from, every, travel, until = Infinity) => {
    for (let i = 0; i < count; i++) {
      const born = from + i * every;
      place(i, born > until ? 0 : (t - born) / travel);
    }
  };

  const number = (n) => Math.round(n).toLocaleString("en-US");
  const scene = (id) => scenes.find((entry) => entry.id === id);

  // ------------------------------------------------- scenes: set-up
  // Each entry builds what its scene needs and returns the function that
  // updates it for a time within the scene.

  const build = {
    hook(sc) {
      const term = makeTerm($("#hook-term")), web = makeWeb($("#hook-web"));
      addMarks($("#hook-marks"), F.parts, web.scale, [
        { part: "user", label: '<div data-kind="user">', place: "above", at: "Real HTML" },
        { part: "tool", label: '<div data-part="tool_use" data-tool="Bash">', place: "under", at: "Real HTML +0.2" },
        { part: "table", label: "<table>", place: "right", at: "Real HTML +0.4" },
        { part: "code", label: '<div data-md="code">', at: "Real HTML +0.6" },
      ]);
      // The clip: the end of the typing, the prompt sent as the browser comes in, the answer.
      const clock = [[0, F.marks.enter - 2.9], [2.9, F.marks.enter + 0.05], [9.8, F.marks.done + 0.3], [99, F.marks.done + 0.3]];
      return (t) => {
        const time = remap(t, clock);
        term(time);
        web.frame(time);
      };
    },

    react(sc) {
      const rows = ["╭────────────────────╮", "│ ❯ hello            │", "│ ⏺ Hello! How can I │", "│   help?            │", "╰────────────────────╯"];
      const host = $("#react-cells");
      const cells = [...rows.join("")].map((char) => {
        const cell = document.createElement("span");
        cell.dataset.char = char;
        if ("❯⏺".includes(char)) cell.className = "a";
        host.append(cell);
        return cell;
      });
      const from = cue(sc, "it draws"), until = cue(sc, "grid.") + 0.5;
      return (t) => {
        const count = Math.round(span(t, from, until - from) * cells.length);
        cells.forEach((cell, index) => { cell.textContent = index < count ? cell.dataset.char : ""; });
      };
    },

    hostconfig(sc) {
      const demo = $("#hc-demo"), mini = $("#hc-mini");
      mini.innerHTML = `<div class="shrink" style="--s:0.45"><div style="width:872px"></div></div>`;
      const term = makeTerm(mini.firstChild.firstChild);
      const at = ["Create an element", "Add a child", "Update its", "Change some", "Remove it", "Everything you"].map((words) => cue(sc, words));
      const box = (text) => `<span class="b">╭────────────╮\n│</span> ${text.padEnd(10)} <span class="b">│\n╰────────────╯</span>`;
      const dotsIn = dotsOn($("#hc-dots"), $("#hc-in"), 34), dotsOut = dotsOn($("#hc-dots"), $("#hc-out"), 34);
      return (t) => {
        demo.innerHTML = t < at[0] ? "" : box(t < at[1] ? "" : t < at[3] ? "Hello" : "Howdy");
        demo.classList.toggle("hot", t >= at[2]);
        demo.style.opacity = (t < at[0] ? 0 : span(t, at[0], 0.3)) * (1 - span(t, at[4] + 0.15, 0.4));
        mini.style.opacity = span(t, at[5], 0.5);
        term(F.marks.done);
        // One dot per call as it is named, then a steady flow.
        for (let i = 0; i < 5; i++) {
          dotsIn(i, (t - at[i] + 0.25) / 0.45);
          dotsOut(i, (t - at[i] - 0.25) / 0.35);
        }
        for (let i = 5; i < 34; i++) {
          const born = at[5] + (i - 5) * 0.16;
          dotsIn(i, (t - born) / 0.45);
          dotsOut(i, (t - born - 0.5) / 0.35);
        }
      };
    },

    inside(sc) {
      const canvas = $("#chunks"), ctx = canvas.getContext("2d");
      const COLS = 75, ROWS = 40, STEP = 17.6, SIZE = 13.2;
      // Which squares are which is fixed, not random per frame.
      let seed = 7;
      const random = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
      const hot = 17 * COLS + 49;
      const shade = Array.from({ length: COLS * ROWS }, () => 0.5 + random() * 0.5);
      const warm = new Map();
      while (warm.size < 340) { const index = Math.floor(random() * COLS * ROWS); if (index !== hot) warm.set(index, random()); }
      const appear = cue(sc, "about three thousand") - 0.3, find = cue(sc, "finds the file"), patch = cue(sc, "writes a patched"), redirect = cue(sc, "and redirects");
      return (t) => {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const scan = span(t, find, 1.1), found = span(t, find + 1.0, 0.4), copied = span(t, patch, 1.0), swapped = ease(span(t, redirect, 0.6));
        for (let index = 0; index < COLS * ROWS; index++) {
          const col = index % COLS, row = Math.floor(index / COLS);
          const shown = span(t, appear + (col + row * 0.6) * 0.012, 0.25);
          if (shown <= 0) continue;
          let x = col * STEP + 2, y = row * STEP + 30;
          let colour = `rgba(38,36,31,${(0.1 + shade[index] * 0.1) * shown})`;
          const sweep = Math.abs(col / COLS - scan * 1.08);
          if (scan > 0 && scan < 1 && sweep < 0.05) colour = `rgba(194,85,58,${0.5 - sweep * 8})`;
          if (warm.has(index) && copied > warm.get(index) * 0.8) { colour = swapped > 0 ? "#d98f78" : "#e7b3a2"; y -= swapped * 4; }
          if (index === hot && found > 0) { colour = "#c2553a"; y -= swapped * 4; }
          ctx.fillStyle = colour;
          ctx.beginPath();
          ctx.roundRect(x, y, SIZE, SIZE, 3);
          ctx.fill();
        }
        if (found > 0) {
          const x = (hot % COLS) * STEP + 2 + SIZE / 2, y = Math.floor(hot / COLS) * STEP + 30 + SIZE / 2 - swapped * 4;
          ctx.strokeStyle = `rgba(194,85,58,${0.9 * found})`;
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.arc(x, y, 22 + (1 - settle(found)) * 40, 0, Math.PI * 2);
          ctx.stroke();
        }
      };
    },

    wrapper(sc) {
      const term = makeTerm($("#wr-term"), { rows: [0, 18] });
      const chip = $("#wr-call"), ticker = $("#wr-ticker"), count = $("#wr-count");
      const quote = (value) => `<s>${escapeHtml(JSON.stringify(value))}</s>`;
      const line = (op) => {
        const fields = [`op: ${quote(op.op)}`];
        for (const key of ["id", "parent", "child", "before"]) if (typeof op[key] === "number") fields.push(`${key}: <n>${op[key]}</n>`);
        if (op.op === "create") fields.push(`type: ${quote(op.type)}`);
        if (typeof op.text === "string") fields.push(`text: ${quote(op.text.length > 34 ? op.text.slice(0, 33) + "…" : op.text)}`);
        if (op.op === "props") fields.push("props: {…}");
        return `<span class="tick">{ ${fields.join(", ")} }</span>`;
      };
      ticker.innerHTML = `<div class="roll">${F.ops.sample.map(line).join("")}</div>`;
      const roll = ticker.firstChild;
      const said = ["create node", "Put it", "Set this"].map((words) => cue(sc, words));
      const calls = ['createInstance("ink-box", …)', "appendChild(node 7, node 42)", 'commitTextUpdate(43, "Hello")'];
      const passes = cue(sc, "It passes"), writes = cue(sc, "And it writes"), streams = cue(sc, "Those messages");
      const dots = $("#wr-dots");
      const flowIn = dotsOn(dots, $("#wr-in"), 44), flowOut = dotsOn(dots, $("#wr-out"), 40), flowDown = dotsOn(dots, $("#wr-down"), 30), flowWs = dotsOn(dots, $("#wr-ws"), 14);
      return (t) => {
        term(F.marks.done);
        chip.textContent = calls[t < said[1] ? 0 : t < said[2] ? 1 : 2];
        stream(flowIn, 44, t, 0.9, 0.5, 0.7);
        stream(flowOut, 40, t, passes + 0.1, 0.5, 0.6);
        stream(flowDown, 30, t, writes + 0.1, 0.5, 0.35);
        stream(flowWs, 14, t, streams, 0.26, 0.4);
        roll.style.transform = `translateY(${-Math.max(0, t - streams + 0.3) * 230}px)`;
        count.textContent = number(settle(span(t, streams + 0.2, 2.6)) * F.ops.total);
      };
    },

    page(sc) {
      const web = makeWeb($("#page-web"));
      const count = $("#page-count b");
      const from = cue(sc, "replays them") - 0.3;
      return (t) => {
        const p = ease(span(t, from, 2.8));
        web(STILL.plain);
        web.base.style.clipPath = `inset(0 0 ${(1 - p) * 100}% 0)`;
        count.textContent = number(p * F.ops.counts.create);
      };
    },

    input(sc) {
      const web = makeWeb($("#in-web"), { crop: [F.viewport[1] - 200, F.viewport[1]] });
      const term = makeTerm($("#in-term"), { rows: [0, 12] });
      const clock = [[0, F.marks.type - 0.3], [0.8, F.marks.type], [sc.duration - 1.0, F.marks.enter - 0.1], [sc.duration - 0.5, F.marks.enter + 0.6], [99, F.marks.enter + 0.6]];
      const flow = dotsOn($("#in-dots"), $("#in-wire"), 22);
      const from = cue(sc, "A key pressed") + 0.4;
      return (t) => {
        const time = remap(t, clock);
        web.frame(time);
        term(time);
        stream(flow, 22, t, from, 0.42, 1.5, sc.duration - 2.2);
      };
    },

    tags(sc) {
      const web = makeWeb($("#tags-web"));
      const anon = '<div class="box">';
      addMarks($("#tags-marks"), F.plainParts, web.scale, [
        { part: "user", anon, label: 'data-kind="user"', at: "A tree of boxes", on: "user message" },
        { part: "tool", anon, label: 'data-part="tool_use" data-tool="Bash"', at: "A tree of boxes +0.12", on: "Tool call#2" },
        { part: "result", anon, at: "A tree of boxes +0.24" },
        { part: "table", anon, place: "right", at: "A tree of boxes +0.36" },
        { part: "code", anon, label: 'data-md="code"', at: "A tree of boxes +0.48", on: "Code block" },
      ]);
      const walker = dotsOn($("#s-tags .wires"), $("#tg-up"), 1);
      const up = cue(sc, "walks up"), result = $("#s-tags .result code");
      const named = [["user message", 'data-kind="user" data-part="text"'], ["Tool call#2", 'data-part="tool_use" data-tool="Bash"'], ["Code block", 'data-md="code"']].map(([words, text]) => [cue(sc, words), text]);
      return (t) => {
        web(STILL.plain);
        walker(0, span(t, up + 0.1, 1.3) * 0.999);
        result.textContent = named.findLast(([at]) => t >= at)?.[1] ?? named[0][1];
      };
    },

    flow(sc) {
      const web = makeWeb($("#flow-web"));
      const typeRule = typer($("#flow-css1")), typeLook = typer($("#flow-css2"));
      const rule = cue(sc, "a stylesheet") - 0.3, over = cue(sc, "take over") - 0.1, look = cue(sc, "And a theme") + 0.2, saved = cue(sc, "the moment you") + 0.4;
      // The table as the terminal has it, and the same table cut out of the page.
      const drawn = plainRows(F.term[lastFrame]).filter((row) => /[┌├└│]/.test(row));
      const indent = Math.min(...drawn.map((row) => row.search(/\S/)));
      $("#flow-drawn").textContent = drawn.map((row) => row.slice(indent)).join("\n");
      const table = F.parts.table, zoom = 1.5, crop = $("#flow-table");
      crop.style.cssText += `;width:${table.width * zoom}px;height:${table.height * zoom}px;background-image:url(${STILL.themed});background-size:${F.viewport[0] * zoom}px auto;background-position:${-table.x * zoom}px ${-table.y * zoom}px`;
      return (t) => {
        typeRule(span(t, rule, 1.7));
        typeLook(span(t, look, 2.0));
        if (t < saved) web(STILL.plain, STILL.themed, ease(span(t, over, 0.8)));
        else web(STILL.themed, STILL.restyled, ease(span(t, saved, 0.7)));
      };
    },

    close() {
      const term = makeTerm($("#close-term")), web = makeWeb($("#close-web"));
      return () => {
        term(F.marks.done);
        web(STILL.themed);
      };
    },
  };

  // --------------------------------------------------------- the frame

  const CHAPTERS = { react: "A React app", hostconfig: "The host config", inside: "Getting inside", wrapper: "The wrapper", page: "The page", input: "Input", tags: "Meaning", flow: "A document, with a theme" };
  const chapter = $("#chapter"), caption = $("#caption span"), progress = $("#progress i");

  // Captions: the narration, a sentence (or a long clause) at a time.
  function sentences(sc) {
    const list = [];
    let current = null;
    for (const word of sc.words) {
      if (!current) list.push((current = { start: word.start, text: "" }));
      current.text += (current.text ? " " : "") + word.word;
      current.end = word.end;
      if (/[.?!]$/.test(word.word) || (/[,:]$/.test(word.word) && current.text.length > 34)) current = null;
    }
    return list;
  }

  for (const sc of scenes) {
    sc.el = $(`#s-${sc.id}`);
    sc.update = build[sc.id](sc);
    for (const path of $$(".wire", sc.el)) path.setAttribute("pathLength", 1);
    sc.reveals = $$("[data-at]", sc.el).map((node) => ({
      node,
      at: cue(sc, node.dataset.at),
      out: node.dataset.out ? cue(sc, node.dataset.out) : null,
      fx: node.dataset.fx || "up",
      length: Number(node.dataset.dur || 0.55),
    }));
    sc.lights = $$("[data-on]", sc.el).map((node) => ({ node, on: cue(sc, node.dataset.on), off: node.dataset.off ? cue(sc, node.dataset.off) : Infinity }));
    sc.captions = sentences(sc);
    sc.number = Object.keys(CHAPTERS).indexOf(sc.id) + 1;
  }

  function reveal({ node, at, out, fx, length }, t) {
    const arriving = span(t, at, length), leaving = out === null ? 0 : span(t, out, 0.4);
    const shown = ease(arriving) * (1 - ease(leaving));
    const rest = 1 - settle(arriving);
    node.style.setProperty("--v", shown.toFixed(4));
    if (fx === "up") node.style.setProperty("--ry", `${(rest * 28).toFixed(2)}px`);
    else if (fx === "left") node.style.setProperty("--rx", `${(-rest * 36).toFixed(2)}px`);
    else if (fx === "pop") node.style.setProperty("--rs", (arriving <= 0 ? 0.8 : 0.8 + 0.2 * overshoot(arriving)).toFixed(4));
    else if (fx === "stamp") node.style.setProperty("--rs", (1 + rest * 0.9).toFixed(4));
    else if (fx === "draw") node.style.visibility = shown > 0 ? "inherit" : "hidden";
  }

  window.seek = (time) => {
    time = clamp(time, 0, data.total - 1 / data.fps);
    for (const sc of scenes) {
      const t = time - sc.start;
      const active = t >= 0 && t < sc.duration;
      sc.el.style.visibility = active ? "visible" : "hidden";
      if (!active) continue;
      const fade = ease(Math.min(sc === scenes[0] ? 1 : span(t, 0, 0.45), sc === scenes.at(-1) ? 1 : 1 - span(t, sc.duration - 0.4, 0.4)));
      sc.el.style.opacity = fade;
      for (const entry of sc.reveals) reveal(entry, t);
      for (const { node, on, off } of sc.lights) node.style.setProperty("--on", (ease(span(t, on, 0.3)) * (1 - ease(span(t, off, 0.3)))).toFixed(4));
      sc.update(t);

      chapter.style.opacity = sc.number ? fade : 0;
      if (sc.number) {
        chapter.firstChild.textContent = String(sc.number).padStart(2, "0");
        chapter.lastChild.textContent = CHAPTERS[sc.id];
      }
      const spoken = t - sc.voiceAt;
      const index = sc.captions.findLastIndex((line) => spoken >= line.start - 0.12);
      const line = sc.captions[index];
      const until = line && (sc.captions[index + 1] ? sc.captions[index + 1].start - 0.12 : line.end + 0.7);
      const visible = line && spoken < until;
      caption.textContent = visible ? line.text : "";
      caption.style.opacity = visible ? Math.min(span(spoken, line.start - 0.12, 0.15), 1 - span(spoken, until - 0.12, 0.12)) * fade : 0;
    }
    progress.style.width = `${(time / data.total) * 100}%`;
    return Promise.all(pending.splice(0));
  };

  // Opened by hand: #t=12.5 shows that moment, and space plays from there (silently).
  const asked = /t=([\d.]+)/.exec(location.hash);
  let at = asked ? Number(asked[1]) : 0, playing = null;
  addEventListener("keydown", (event) => {
    if (event.code !== "Space") return;
    if (playing) { cancelAnimationFrame(playing); playing = null; return; }
    let last = performance.now();
    const step = (now) => { at = (at + (now - last) / 1000) % data.total; last = now; window.seek(at); playing = requestAnimationFrame(step); };
    playing = requestAnimationFrame(step);
  });

  await document.fonts.ready;
  await window.seek(at);
  window.ready = true;
})();
