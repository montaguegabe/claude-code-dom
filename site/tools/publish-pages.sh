#!/bin/bash
# Publishes dist/ on GitHub Pages: one commit, force-pushed to the repository's
# gh-pages branch, so the branch never keeps old copies of the video.
#
#   node assemble.mjs && tools/publish-pages.sh [custom.host.name]
#
# With a host name, the site is also told to answer on it (a CNAME file). Add
# that only once the name's DNS record points at <owner>.github.io: until then
# GitHub would send visitors to a name that does not resolve.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
remote="$(git -C "$here" remote get-url origin)"
stage="$(mktemp -d)"
cp -R "$here/dist/." "$stage/"
rm -rf "$stage/.shots"
touch "$stage/.nojekyll" # serve the files as they are
if [ -n "${1:-}" ]; then echo "$1" > "$stage/CNAME"; fi
git -C "$stage" init -q -b gh-pages
git -C "$stage" add -A
git -C "$stage" -c user.name="$(git -C "$here" config user.name)" -c user.email="$(git -C "$here" config user.email)" commit -q -m "Publish the site"
git -C "$stage" push -q -f "$remote" gh-pages
rm -rf "$stage"
