#!/bin/bash
# Films the footage for the video. Starts a throwaway Claude Code session from
# a copy of the page's files, with a theme folder of its own, so the look can
# be changed while filming without touching the repository or your own theme,
# then runs footage.mjs against it.
#
#   ./film.sh        (uses the tmux session "restyle-video" and port 4779)
#
# The session answers one small prompt with the "sonnet" model. Whatever
# permission mode your settings give it applies, and the prompt runs
# `python3 hello.py` in the demo folder.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
port="${CLAUDE_RESTYLE_PORT:-4779}"
session="${FILM_TMUX:-restyle-video}"
demo="${DEMO_DIR:-/tmp/hello-demo}"
app="$here/build/app"
# Your own instruction files may ask for extra steps (a spoken summary, a commit); the film wants only the answer.
only="This session is being filmed for a demo. Do exactly what the prompt asks and nothing else: one tool call, then the answer. Run no other commands."
looks="$demo/.claude-restyle" # a theme folder of its own, whose path is fit to be seen in the terminal

rm -rf "$app" "$looks" && mkdir -p "$app" "$demo"
cp -R "$here"/../{bin,hook.js,page,package.json} "$app/"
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
  "env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_CHILD_SESSION -u CLAUDE_CODE_SSE_PORT CLAUDE_RESTYLE_USER_DIR='$looks' node '$app/bin/claude-restyle.js' --ui-no-open --ui-port $port --model sonnet --append-system-prompt '$only'"
until listening; do sleep 0.5; done
sleep 3
node "$here/footage.mjs" --port "$port" --tmux "$session" --theme "$looks/theme.css"
tmux kill-session -t "$session"
