#!/usr/bin/env bash
# Signs the bundled runtime (src-tauri/runtime/bin) with a Developer ID, hardened runtime and a secure
# timestamp, so the app passes notarization; run after scripts/runtime.ts and before `tauri build`.
# Node gets V8's entitlements (JIT); the rest need none (the bridges load libolm, signed by the same team).
#   APPLE_SIGNING_IDENTITY="Developer ID Application: <name> (<TEAMID>)" scripts/sign-macos.sh
# Then: APPLE_SIGNING_IDENTITY=... pnpm exec tauri build --bundles app,dmg (Tauri signs the app itself),
# and notarize the .dmg: xcrun notarytool submit <dmg> --keychain-profile <profile> --wait && xcrun stapler staple <dmg>
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
bin="$here/src-tauri/runtime/bin"
id="${APPLE_SIGNING_IDENTITY:?set APPLE_SIGNING_IDENTITY to a Developer ID Application identity}"
[ -x "$bin/node" ] || { echo "No runtime in $bin: node scripts/runtime.ts darwin-arm64 first" >&2; exit 1; }
sign() { codesign --force --timestamp --options runtime --sign "$id" "$@"; }
sign "$bin/libolm.3.dylib"
for b in tuwunel mautrix-whatsapp mautrix-linkedin; do sign "$bin/$b"; done
sign --entitlements "$here/src-tauri/macos/node.entitlements" "$bin/node"
for f in "$bin"/*; do codesign --verify --strict "$f"; done
echo "runtime signed by $id"
