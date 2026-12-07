"use strict";

// Plays a recorded session into the page's own code. client.js and flow.js are
// loaded after this file and are the files the product serves, unchanged.
//
// client.js hears from the app through one WebSocket. Here that name is given
// to a stand-in that speaks from a recording instead (../assets/recording.json):
// the tree as it stood when the page connected, then every batch of updates the
// script sent, each with the moment it arrived. Nothing is sent anywhere, so
// typing and clicking in this page do nothing.
//
// The website owns the clock (../site.js): it calls replay.restart() and
// replay.show(seconds). Opened by itself, this page shows the finished session.
(() => {
  let socket = null, recording = null, next = 0;
  const say = (message) => socket.onmessage({ data: JSON.stringify(message) });

  let connected;
  const connection = new Promise((resolve) => { connected = resolve; });
  window.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    constructor() {
      socket = this;
      setTimeout(() => { this.onopen?.(); connected(); }, 0);
    }
    send() {}
    close() {}
  };

  // What the page does itself after theme.css changes: the cell may have a new
  // size. A page resting at its end stays there.
  function restyled(change) {
    const page = document.scrollingElement;
    const atEnd = page.scrollHeight - page.scrollTop - page.clientHeight < 8;
    change();
    measureCell();
    touchGaps(stage);
    settle();
    if (atEnd) page.scrollTop = page.scrollHeight;
  }

  window.replay = {
    // Settles once the opening state is drawn.
    ready: Promise.all([fetch("../assets/recording.json").then((response) => response.json()), connection]).then(([loaded]) => {
      recording = loaded;
      window.replay.restart();
      if (parent === window) window.replay.show(Infinity);
      return { duration: recording.duration };
    }),

    // The opening state again: a snapshot makes the page build its tree from nothing.
    restart() {
      next = 0;
      say(recording.snapshot);
    },

    // Everything that had arrived by this moment. Forwards only.
    show(seconds) {
      const ops = [];
      while (next < recording.batches.length && recording.batches[next].t <= seconds) ops.push(...recording.batches[next++].ops);
      if (ops.length > 0) say({ kind: "ops", ops });
    },

    get themed() { return !document.getElementById("user-theme").disabled; },

    // CSS applied after theme.css, and theme.css on or off (by the page's own button).
    restyle(css, themed = this.themed) {
      restyled(() => {
        if (themed !== this.themed) document.getElementById("styled").click();
        document.getElementById("restyle").textContent = css;
      });
    },
  };

  // Nothing here listens for keys, so they stay with the browser: Tab moves on
  // and the arrow keys scroll, instead of being taken as input for the app.
  addEventListener("keydown", (event) => event.stopPropagation(), true);
})();
