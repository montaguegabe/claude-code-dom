# The website

The website for claude-code-restyle: a home page (`index.html`, `styles.css`, `site.js`), a live demo and a documentation page, with no framework and no dependencies. It takes its look from `../page/theme.css`, so it reads as the same product as the page it describes.

## Look at it

```sh
node assemble.mjs          # -> dist/, with the explainer video copied in
node tools/preview.mjs     # http://127.0.0.1:4785/
```

`assemble.mjs` copies the page's files and `assets/` to `dist/`, writes the demo and the documentation (both below), and adds `media/claude-code-restyle-explainer.mp4` from `../explainer/build/`. The video is 14 MB and is not in git, so build it first (see `../explainer/README.md`). `dist/` is what gets deployed. `_headers` sets cache and safety headers on hosts that read that file (Cloudflare Pages, Netlify).

`tools/preview.mjs` serves `dist/` on `127.0.0.1` only. `node tools/shoot.mjs` screenshots the served page at desktop and phone widths, light and dark, into `dist/.shots/`; it uses the explainer's headless browser, so run `npm install` in `../explainer` once.

## Deploying

The site is published on GitHub Pages from this repository's `gh-pages` branch, at `https://claude-code-restyle.gabemontague.com/`. That name is a CNAME record pointing at `montaguegabe.github.io`. After `node assemble.mjs`, `tools/publish-pages.sh claude-code-restyle.gabemontague.com` pushes `dist/` there as a single commit; the host name must be given every time, or the site drops it. The address is written three times in the head of `index.html`, for the canonical link and the share picture; change it there if the site moves.

`wrangler.jsonc` describes the same site for Cloudflare Workers static assets under a host name of its own. `npx wrangler deploy` would upload `dist/` and create that host name's DNS record; it needs a Cloudflare token with Workers and DNS rights.

## The demo and the documentation

Neither is kept here as a copy; both are written into `dist/` from their sources each time the site is assembled.

- `dist/demo/` is the product's own page (`../page/`, unchanged) with two files from `demo/` added: `replay.js` stands in for the socket and feeds the page a recorded session (`assets/recording.json`), and `demo.css` hides the one button a recording cannot answer. The home page shows it in a frame, drives it from the same clock as the terminal text beside it, and applies whatever is in its CSS box after `theme.css`.
- `dist/docs/` is `../README.md` drawn in the site's look by `docs/write.mjs`, which reads the small part of Markdown the README uses. A link to the explainer video on a line of its own becomes the video itself. To change the documentation, change the README.

## Where the pictures come from

Everything in `assets/` is derived from the explainer's footage of one real session (`../explainer/build/footage/`), by `tools/make-assets.mjs`:

- `session.json` is the terminal's text at each moment of the session, and `recording.json` is what the script sent the page at the same moments: the opening state and every batch of updates. The home page plays them side by side, in step.
- `session-end.webp` is the last frame. `session.json` also says where the named parts of the page are on it, which is how the selectors are pointed out.
- `explainer-poster.webp` is a frame of the explainer video.

`assets/og.png`, the picture shown when the link is shared, is `tools/og.html` photographed by `tools/make-og.mjs`.

The footage is not in git and the assets are, so the scripts only need running again after the session is filmed again. Before committing new pictures, look at them: a screenshot must not show an email address, an account or organisation name, or a home folder path.

## Writing for it

Every claim on the page has to be true of the code in this repository. When an option, a default or a limit changes, change the page with it.
