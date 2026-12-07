# The Mac app

A desktop window for claude-code-restyle, built with [Tauri](https://tauri.app). It does what `claude-restyle` does from a terminal, without the terminal and without a browser tab:

1. A window opens on a start page (`ui/`), where you choose a folder.
2. The app runs the launcher (`../bin/claude-restyle.js --ui-no-open`) in that folder, inside a pseudo-terminal nobody sees. Claude Code only starts its interface on a terminal, so it gets one; what it draws there is read and thrown away.
3. The launcher prints the address of the page, and the app points the window at it. From there on the window shows the page Claude Code serves on `127.0.0.1`, the same one the browser would. The address ends in `?app`, which makes the page always lay Claude Code out for the window and leave out the `Fit window` button: there is no terminal on show to keep in step.
4. When the session ends the window goes back to the start page. Closing the window stops Claude Code.

The launcher, `hook.js` and `page/` are not copied into this folder: the build takes them from the repository root and puts them in the app's resources, so the app and the npm package always run the same code.

It needs what the command needs: the native Claude Code install and Node 18 or later. An app started from the Finder has a bare `PATH`, so the app asks your login shell for its environment once and gives Claude Code that.

## Layout

- `ui/`: the start page. Plain HTML, CSS and JavaScript; there is no build step.
- `src-tauri/src/lib.rs`: windows, the menu, and the three commands the start page may call.
- `src-tauri/src/session.rs`: one run of the launcher in a pseudo-terminal, and reading what the launcher says.
- `src-tauri/src/shell_env.rs`: the login shell's environment.
- `src-tauri/src/recent.rs`: the folders listed under "Recent".
- `icon.svg`: the icon. `cargo tauri icon` makes the files in `src-tauri/icons/` from a 1024 px PNG of it.

Only the start page can call the app's commands. The session page gets none of Tauri's permissions, and a link in it that leads anywhere else opens in your browser.

## Build and run

You need Rust and the Tauri CLI (`cargo install tauri-cli`).

```sh
cd app
cargo tauri dev                        # run it
cargo tauri build --debug --bundles app   # an unsigned .app under src-tauri/target/debug/bundle/macos/
(cd src-tauri && cargo test)
```

A folder given as the first argument starts there without asking:

```sh
open -n "src-tauri/target/debug/bundle/macos/Claude Code Restyle.app" --args ~/some/project
```

## Release

`tools/release.sh` builds the app, signs it with a Developer ID, has Apple notarize it, and wraps it in a disk image. It reads the signing identity and the notarytool profile from the environment; the comment at its top lists them. The version comes from the root `package.json`.

Only macOS on Apple silicon is built so far. Nothing in the code is specific to macOS, but Linux and Windows builds are untested.
