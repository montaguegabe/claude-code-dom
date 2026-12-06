#!/bin/bash
# Films the footage for the video. Starts a throwaway Claude Code session in
# flow mode, from a copy of the page's files so the look can be changed while
# filming without touching the repository, then runs footage.mjs against it.
#
#   ./film.sh        (uses the tmux session "ccdom-video" and port 4779)
#
# The session answers one small prompt with the "sonnet" model. Whatever
# permission mode your settings give it applies, and the prompt runs
# `python3 hello.py` in the demo folder.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
port="${CC_DOM_PORT:-4779}"
session="${FILM_TMUX:-ccdom-video}"
demo="${DEMO_DIR:-/tmp/hello-demo}"
app="$here/build/app"

rm -rf "$app" && mkdir -p "$app" "$demo"
cp "$here"/../{claude-dom,hook.js,client.html,client.css,client.js,flow.js,theme.css,logo.svg} "$app/"
cat > "$demo/hello.py" <<'PY'
def greet(name):
    return f"Hello, {name}!"


def shout(text):
    return text.upper() + "!"


print(shout(greet("world")))
PY

listening() { lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; }
tmux kill-session -t "$session" 2>/dev/null || true
while listening; do sleep 0.5; done
# A session started from inside another Claude Code session must not inherit its marks.
tmux new-session -d -s "$session" -x 96 -y 30 -c "$demo" \
  "env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_CHILD_SESSION -u CLAUDE_CODE_SSE_PORT CC_DOM_PORT=$port '$app/claude-dom' --flow --model sonnet"
until listening; do sleep 0.5; done
sleep 3
node "$here/footage.mjs" --port "$port" --tmux "$session" --theme "$app/theme.css"
tmux kill-session -t "$session"
