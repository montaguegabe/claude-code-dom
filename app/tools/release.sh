#!/bin/sh
# Builds the Mac app, signs it, has Apple notarize it, and wraps it in a disk image.
#
#   APPLE_SIGNING_IDENTITY   a "Developer ID Application: ..." identity in your keychain
#   NOTARY_PROFILE           a notarytool profile: xcrun notarytool store-credentials <name>
#   NOTARY_KEYCHAIN          optional: the keychain file that profile was stored in with --keychain
#
#   tools/release.sh   ->  src-tauri/target/release/bundle/Claude-Code-Restyle-<version>-<arch>.dmg
set -eu
cd "$(dirname "$0")/.."
: "${APPLE_SIGNING_IDENTITY:?set APPLE_SIGNING_IDENTITY to a Developer ID Application identity}"
: "${NOTARY_PROFILE:?set NOTARY_PROFILE to a notarytool keychain profile}"

name="Claude Code Restyle"
version=$(node -p 'require("../package.json").version')
bundle=src-tauri/target/release/bundle
app="$bundle/macos/$name.app"
image="$bundle/Claude-Code-Restyle-$version-$(uname -m).dmg"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Apple answers "Accepted" or "Invalid"; notarytool exits 0 for both.
notarize() {
  xcrun notarytool submit "$1" --keychain-profile "$NOTARY_PROFILE" ${NOTARY_KEYCHAIN:+--keychain "$NOTARY_KEYCHAIN"} --wait | tee "$work/notary.log"
  grep -q "status: Accepted" "$work/notary.log"
}

# Tauri signs the app with APPLE_SIGNING_IDENTITY and the hardened runtime.
cargo tauri build --bundles app

# The app is notarized on its own first, so the ticket can be stapled to it:
# a stapled app opens without asking Apple, even offline.
ditto -c -k --keepParent "$app" "$work/app.zip"
notarize "$work/app.zip"
xcrun stapler staple "$app"

mkdir "$work/image"
ditto "$app" "$work/image/$name.app"
ln -s /Applications "$work/image/Applications"
hdiutil create -volname "$name" -srcfolder "$work/image" -ov -format UDZO "$image"
codesign --force --timestamp --sign "$APPLE_SIGNING_IDENTITY" "$image"
notarize "$image"
xcrun stapler staple "$image"

spctl --assess --type open --context context:primary-signature --verbose "$image"
echo "$image"
