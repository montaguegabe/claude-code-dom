# The explainer video

A narrated, three-minute video on how claude-code-restyle works. It is an HTML animation (`video.html`, `video.css`, `video.js`) drawn frame by frame in a headless browser, with real footage of a Claude Code session: the terminal's text and the page, filmed at the same moments.

## Build

```sh
npm install
CARTESIA_API_KEY=... node voice.mjs   # narration.json -> build/voice/ (speech and word timings)
./film.sh                             # a throwaway session -> build/footage/
node render.mjs                       # -> build/claude-code-restyle-explainer.mp4
```

Each step only needs repeating when its input changes. `node render.mjs --still 12,40.5` writes single frames to `build/stills/`, and `node render.mjs --serve` serves the page to look at in a browser (`#t=12.5` stops at a time, space plays).

It needs `ffmpeg`, `tmux`, a signed-in `claude`, and a headless Chromium from Playwright's cache (`npx playwright install chromium`, or set `CHROME_BIN`).

## How it fits together

- **`narration.json`** is the script, one entry per scene. `voice.mjs` speaks each scene with Cartesia and saves when every word is said.
- **`film.sh`** starts Claude Code in flow mode from a copy of the page's files, and `footage.mjs` types a prompt into the page and records, about ten times a second, a screenshot of the page and the terminal's text. It also records the messages the hook sent, where the parts of the page ended up, and stills of the page with the theme off, in dark, and after a different look was saved while the page was open.
- **`video.html`** holds every scene. An element appears at its `data-at`, which is either seconds into the scene or words of the narration (`data-at="Add a child"`), so the pictures follow the voice even when the script is spoken again. `video.js` draws the frame for any time; nothing in it runs on a clock.
- **`render.mjs`** works out the timeline from the narration's length, screenshots each frame, lays the narration down at each scene's start and encodes the result.

Everything shown as footage is real: the session, the terminal text, the page, the messages and their count. The diagrams are drawings, and the component names in them are stand-ins, since the real ones are minified.
