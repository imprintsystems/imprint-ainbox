#!/bin/sh
# AInbox for Linux: installs the desktop app (AppImage) for you only, no sudo.
#
#   curl -fsSL https://ainbox.imprintsystems.ai/install.sh | sh
#   curl -fsSL https://ainbox.imprintsystems.ai/install.sh | sh -s -- --uninstall
#
# What it does (read it first: it is short):
#   ~/.local/share/ainbox/AInbox.AppImage    the app, from the latest GitHub Release of imprintsystems/imprint-ainbox
#   ~/.local/share/ainbox/ainbox.png         its icon
#   ~/.local/share/applications/ainbox.desktop   the entry in your applications menu
#   ~/.local/bin/ainbox                      a command to start it
# The app then updates itself in the background (signed updates only). Running this again installs
# the latest version over the old one. Your inbox's data (~/.local/share/ai.ainbox.desktop) is never
# touched, not even by --uninstall.
set -eu

REPO="imprintsystems/imprint-ainbox"
# Tests only: another place laid out like GitHub Releases.
RELEASES="${AINBOX_RELEASES:-https://github.com/$REPO/releases}"
DATA="${XDG_DATA_HOME:-$HOME/.local/share}"
DIR="$DATA/ainbox"
APP="$DIR/AInbox.AppImage"
ICON="$DIR/ainbox.png"
ENTRY="$DATA/applications/ainbox.desktop"
BIN="$HOME/.local/bin/ainbox"

say() { printf '%s\n' "$*"; }
fail() {
  printf 'AInbox: %s\n' "$*" >&2
  exit 1
}

fetch() { # url, file
  if command -v curl >/dev/null 2>&1; then
    curl -fL --progress-bar -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then
    wget -q --show-progress -O "$2" "$1"
  else
    fail "needs curl or wget"
  fi
}

uninstall() {
  rm -f "$APP" "$ICON" "$ENTRY"
  [ -L "$BIN" ] && rm -f "$BIN"
  rmdir "$DIR" 2>/dev/null || true
  # The "start with the computer" entry the app made, if any.
  for f in "${XDG_CONFIG_HOME:-$HOME/.config}"/autostart/*.desktop; do
    [ -f "$f" ] && grep -q "$APP" "$f" && rm -f "$f"
  done
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$DATA/applications" 2>/dev/null || true
  say "AInbox is removed. Your inbox's data is still in $DATA/ai.ainbox.desktop: delete that folder to erase it."
}

[ "$(uname -s)" = Linux ] || fail "this script is for Linux. Mac: download the app from https://ainbox.imprintsystems.ai"
[ "${1:-}" = "--uninstall" ] && {
  uninstall
  exit 0
}
[ "$(uname -m)" = x86_64 ] || fail "only x86_64 (64-bit Intel/AMD) is built for now, not $(uname -m)"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM

# The latest release's update manifest names its AppImage (and needs no GitHub API, so no rate limit).
say "Finding the latest AInbox..."
fetch "$RELEASES/latest/download/latest.json" "$TMP/latest.json" 2>/dev/null || fail "no release found at $RELEASES"
URL="$(tr -d '\n ' <"$TMP/latest.json" | sed -n 's/.*"linux-x86_64-appimage":{[^}]*"url":"\([^"]*\)".*/\1/p')"
VERSION="$(tr -d '\n ' <"$TMP/latest.json" | sed -n 's/^{"version":"\([^"]*\)".*/\1/p')"
case "$URL" in
  "$RELEASES"/download/*) ;;
  *) fail "the latest release has no Linux AppImage" ;;
esac

mkdir -p "$DIR" "$DATA/applications" "$HOME/.local/bin"
# Downloaded next to the app (same disk), then renamed over it in one step: a running AInbox keeps
# its old file until it restarts, and an interrupted download never leaves half an app.
NEW="$DIR/.AInbox.AppImage.download"
trap 'rm -rf "$TMP" "$NEW"' EXIT INT TERM
say "Downloading AInbox ${VERSION:-}..."
fetch "$URL" "$NEW"
chmod +x "$NEW"

# Its icon, from inside the AppImage (extracting needs no FUSE).
(cd "$TMP" && "$NEW" --appimage-extract '*.png' >/dev/null 2>&1) || true
PNG="$(find "$TMP/squashfs-root" -maxdepth 1 -name '*.png' -type f 2>/dev/null | head -n 1)"

mv -f "$NEW" "$APP"
[ -n "$PNG" ] && cp -f "$PNG" "$ICON"

cat >"$ENTRY" <<EOF
[Desktop Entry]
Type=Application
Name=AInbox
Comment=Your inbox for email, WhatsApp, LinkedIn and Slack, on your computer
Exec="$APP" %U
Icon=$ICON
Terminal=false
Categories=Office;Network;Email;
StartupWMClass=ainbox
EOF
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$DATA/applications" 2>/dev/null || true
if [ ! -e "$BIN" ] || [ -L "$BIN" ]; then ln -sf "$APP" "$BIN"; fi

say ""
say "AInbox ${VERSION:-} is installed. Open it from your applications menu, or run: ainbox"
case ":$PATH:" in
  *":$HOME/.local/bin:"*) ;;
  *) say "(~/.local/bin isn't in your PATH: the menu works, or run $APP)" ;;
esac
say "It updates itself. To remove it: curl -fsSL https://ainbox.imprintsystems.ai/install.sh | sh -s -- --uninstall"

# AppImages need FUSE 2 to start. Say how to get it, without installing anything ourselves.
if ! { ldconfig -p 2>/dev/null || /sbin/ldconfig -p 2>/dev/null; } | grep -q 'libfuse\.so\.2'; then
  say ""
  say "One more step: AInbox needs libfuse2 to start, and it isn't installed. Install it with:"
  if command -v apt-get >/dev/null 2>&1; then
    if apt-cache show libfuse2t64 >/dev/null 2>&1; then say "  sudo apt install libfuse2t64"; else say "  sudo apt install libfuse2"; fi
  elif command -v dnf >/dev/null 2>&1; then
    say "  sudo dnf install fuse-libs"
  elif command -v pacman >/dev/null 2>&1; then
    say "  sudo pacman -S fuse2"
  elif command -v zypper >/dev/null 2>&1; then
    say "  sudo zypper install libfuse2"
  else
    say "  your distribution's libfuse2 (FUSE 2) package"
  fi
fi
