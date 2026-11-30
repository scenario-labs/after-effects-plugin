#!/bin/bash
# Scenario for After Effects: installer for macOS (SPEC 9).
#
# It writes only under this account's home folder. It never uses sudo, never quits After Effects, never changes an
# After Effects preference, never writes PlayerDebugMode, and never writes a Scenario key or token anywhere.
#
#   bash "Install Scenario for After Effects.command"            asks before each choice
#   ... --yes [--clients claude_code,codex,cursor,claude_desktop] [--hosted]     no question asked
#
# Status: run in a scratch home folder during the build ("tested offline"). Not run against a real account.

set -euo pipefail
umask 077

VERSION="0.1.0"  # x-release-please-version
AE_VERSION="27.0"
PYTHON_VERSION="3.11.13"
# uv, pinned: the wheel files of release 0.13.6 on PyPI (2026-10-27), fetched with no redirect allowed.
UV_VERSION="0.13.6"
UV_URL_ARM64="https://files.pythonhosted.org/packages/f4/14/77230cc4f6a73a31578cb8070a5f67f58a76946ead643ae8a4155620d6da/uv-0.13.6-py3-none-macosx_11_0_arm64.whl"
UV_SHA_ARM64="51361029b7cf91185d0092c4b356d110b4ad629e9cb11593f1e006ac72a72ca9"
UV_URL_X64="https://files.pythonhosted.org/packages/33/55/ff10d3f756c39a239e492e57262bd22fcda412a9f85a268175447cf33b09/uv-0.13.6-py3-none-macosx_10_12_x86_64.whl"
UV_SHA_X64="95f042b95e67ef8c3d3569bb6e9d895e592002c5e871cf3f1afe407c9d77a294"
# The panel's expected hash, written here when the release is packaged (tools/package.py).
PANEL_SHA256="@PANEL_SHA256@"
# The SHA-256 of SHA256SUMS.txt, the list of every file of the payload and of the uninstallers with its SHA-256,
# written here when the release is packaged. The whole payload is checked against that list before anything is
# written or downloaded. A list shipped in the same folder as what it lists detects damage (a mixed, incomplete or
# corrupted download); it does not detect a deliberate change by someone who can rewrite the list and this installer
# too. Only a hash published apart from the download (beside the link) or a signature can do that.
PAYLOAD_LIST_SHA256="@PAYLOAD_LIST_SHA256@"
PANEL_ID="com.scenario.aftereffects.panel"
BRIDGE_FILE="scenario_after_effects.jsx"
LOCAL_NAME="scenario-after-effects"
HOSTED_NAME="scenario"
HOSTED_URL="https://mcp.scenario.com/mcp"

HERE="$(cd "$(/usr/bin/dirname "$0")" && pwd -P)"
PAYLOAD="$HERE/payload"
SUPPORT="$HOME/Library/Application Support"
DATA="$SUPPORT/Scenario/After Effects"
APP="$DATA/app"
PY="$APP/server/.venv/bin/python"
HELPER="$APP/lib/scenario_install.py"
RECORD="$APP/clients-installed.txt"
AE_USER="$HOME/Library/Preferences/Adobe/After Effects/$AE_VERSION"
STARTUP="$AE_USER/Scripts/Startup"
CEP="$SUPPORT/Adobe/CEP/extensions"
STAMP="$(/bin/date +%Y%m%d-%H%M%S)"

YES="0"
CLIENTS=""
CLIENTS_GIVEN="0"
HOSTED="0"
STEP="start"

say() { printf '%s\n' "$*"; }
die() { printf '\n%s\n' "$*" >&2; exit 1; }

on_error() {
  printf '\nThe install stopped at step "%s" (line %s). Nothing was removed.\n' "$STEP" "$1" >&2
  printf 'Run this installer again, or run the uninstaller to remove what was written.\n' >&2
}
trap 'on_error $LINENO' ERR

ask() { # ask "Question": true for yes. With --yes nothing is asked and the answer is no.
  local a=""
  if [ "$YES" = "1" ]; then return 1; fi
  printf '%s [y/N] ' "$1"
  IFS= read -r a || a=""
  case "$a" in y | Y | yes | Yes | YES) return 0 ;; *) return 1 ;; esac
}

own_dir() { # one folder of the plugin, never through a link, one level at a time. A folder this run makes is 0700;
  # the mode of a folder that was already there is left as it is.
  local d="$1"
  if [ -L "$d" ]; then die "$d is a link. This installer does not write through a link."; fi
  if [ -e "$d" ] && [ ! -d "$d" ]; then die "$d exists and is not a folder."; fi
  if [ ! -d "$d" ]; then
    /bin/mkdir "$d"
    /bin/chmod 700 "$d"
  fi
}

no_link() { # before a write into app/: a file (or folder) there that is a link stops the install, its target untouched
  if [ -L "$1" ]; then die "$1 is a link. This installer does not write through a link."; fi
}

picked() { case ",$CLIENTS," in *",$1,"*) return 0 ;; *) return 1 ;; esac; }

linked_on_way() { # linked_on_way <folder under $HOME>: the first folder from $HOME down to it that is a link, if any
  local p="$HOME" part IFS=/
  for part in ${1#"$HOME"/}; do
    p="$p/$part"
    if [ -L "$p" ]; then printf '%s\n' "$p"; return 0; fi
  done
  return 1
}

find_cli() { # the client's own command, in PATH or in the usual places (a .command started from Finder has a short PATH)
  local name="$1" d
  if command -v "$name" >/dev/null 2>&1; then command -v "$name"; return 0; fi
  for d in "$HOME/.local/bin" "$HOME/.claude/local" "/opt/homebrew/bin" "/usr/local/bin" "$HOME/.npm-global/bin"; do
    if [ -x "$d/$name" ]; then printf '%s\n' "$d/$name"; return 0; fi
  done
  return 1
}

record() { # what the uninstaller may take back
  no_link "$RECORD"
  if ! /usr/bin/grep -qxF "$1" "$RECORD" 2>/dev/null; then printf '%s\n' "$1" >>"$RECORD"; fi
}

field() { # field <name> <one line of JSON from the helper>: a string value, else true, false or null. No JSON parser needed:
  # the helper writes ASCII, one line, and none of its texts holds a double quote.
  local v=""
  v="$(printf '%s' "$2" | /usr/bin/sed -n 's/.*"'"$1"'": "\([^"]*\)".*/\1/p')"
  if [ -z "$v" ]; then v="$(printf '%s' "$2" | /usr/bin/sed -n 's/.*"'"$1"'": \([a-z]*\)[,}].*/\1/p')"; fi
  printf '%s' "$v"
}

# ---- arguments

while [ $# -gt 0 ]; do
  case "$1" in
    --yes) YES="1" ;;
    --hosted) HOSTED="1" ;;
    --clients)
      shift
      CLIENTS="${1:-}"
      CLIENTS_GIVEN="1"
      ;;
    -h | --help)
      say "Usage: bash \"$0\" [--yes] [--clients claude_code,codex,cursor,claude_desktop] [--hosted]"
      exit 0
      ;;
    *) die "Unknown option: $1" ;;
  esac
  shift
done
# one list for the check and for the choice: "cursor, codex" is cursor,codex
CLIENTS="$(printf '%s' "$CLIENTS" | /usr/bin/tr -d '[:space:]')"
for c in $(printf '%s' "$CLIENTS" | /usr/bin/tr ',' ' '); do
  case "$c" in claude_code | codex | cursor | claude_desktop) ;; *) die "Unknown client: $c (claude_code, codex, cursor, claude_desktop)" ;; esac
done

# ---- checks, before anything is written

STEP="checks"
[ "$(/usr/bin/uname -s)" = "Darwin" ] || die "This installer is for macOS. On Windows, use install.ps1."
[ "$(/usr/bin/id -u)" != "0" ] || die "Run this installer as yourself, without sudo."
[ -n "${HOME:-}" ] && [ -d "$HOME" ] || die "No home folder."
case "$(/usr/bin/uname -m)" in
  arm64) UV_URL="$UV_URL_ARM64"; UV_SHA="$UV_SHA_ARM64" ;;
  x86_64) UV_URL="$UV_URL_X64"; UV_SHA="$UV_SHA_X64" ;;
  *) die "This Mac's processor is not supported." ;;
esac
# the copy in installer/ has no hashes: it says so before it looks for the payload it does not have
case "$PANEL_SHA256$PAYLOAD_LIST_SHA256" in
  *@*) die "This installer was not packaged (no panel hash). Build the release with tools/package.py." ;;
esac
for f in "VERSION" "host/$BRIDGE_FILE" "panel/index.html" "panel/CSXS/manifest.xml" "server/pyproject.toml" "server/uv.lock" "server/src/scenario_after_effects/__main__.py" "lib/scenario_install.py"; do
  [ -f "$PAYLOAD/$f" ] && [ ! -L "$PAYLOAD/$f" ] || die "This download is incomplete: payload/$f is missing. Download it again."
done
[ "$(/bin/cat "$PAYLOAD/VERSION")" = "$VERSION" ] || die "This download is mixed: the installer and its payload are different versions."
# a CEP .debug file opens an unauthenticated debugging port: a release never holds one (SPEC 8)
[ -z "$(/usr/bin/find "$PAYLOAD" -name .debug -print 2>/dev/null)" ] || die "This download holds a debugging file (.debug) that a release never holds. It was not installed. Download it again."
# every file of the payload, against the list this installer was packaged with (see PAYLOAD_LIST_SHA256 above)
LIST="$HERE/SHA256SUMS.txt"
[ -f "$LIST" ] && [ ! -L "$LIST" ] || die "This download is incomplete: SHA256SUMS.txt is missing. Nothing was changed. Download it again."
[ "$(/usr/bin/shasum -a 256 "$LIST" | /usr/bin/awk '{print $1}')" = "$PAYLOAD_LIST_SHA256" ] ||
  die "This download is mixed: SHA256SUMS.txt is not the list this installer was made with. Nothing was changed. Download it again."
[ -z "$(/usr/bin/find "$PAYLOAD" ! -type f ! -type d -print)" ] ||
  die "This download holds a link or a special file in payload/. Nothing was changed. Download it again."
listed="$(/usr/bin/sed -n 's/^[0-9a-f]\{64\}  \(payload\/.*\)$/\1/p' "$LIST" | LC_ALL=C /usr/bin/sort)"
present="$(cd "$HERE" && /usr/bin/find payload -type f ! -name .DS_Store -print | LC_ALL=C /usr/bin/sort)"
[ "$listed" = "$present" ] || die "This download is not the one this installer was made for: payload/ holds other files than its list. Nothing was changed. Download it again."
(cd "$HERE" && /usr/bin/shasum -a 256 --check --status --strict SHA256SUMS.txt) ||
  die "This download is not the one this installer was made for: a file differs from its list. Nothing was changed. Download it again."
[ -d "$AE_USER" ] || die "After Effects $AE_VERSION has not been started on this account yet. Start it once, quit it, then run this installer again."
[ -d "$HOME/Library/Application Support" ] && [ ! -L "$HOME/Library/Application Support" ] || die "This account has no Library/Application Support folder (or it is a link). Nothing was written."
# the bridge's and the panel's folders are never reached through a link, from the home folder down
for d in "$STARTUP" "$CEP"; do
  if linked="$(linked_on_way "$d")"; then die "$linked is a link. This installer does not write through a link. Nothing was written."; fi
done
# the panel is signed when its download holds the signature file (checked above with the rest of the payload)
PANEL_SIGNED="0"
if [ -f "$PAYLOAD/panel/META-INF/signatures.xml" ] && [ ! -L "$PAYLOAD/panel/META-INF/signatures.xml" ]; then PANEL_SIGNED="1"; fi

say "Scenario for After Effects $VERSION"
say ""
while /usr/bin/pgrep -f "MacOS/After Effects" >/dev/null 2>&1; do
  if [ "$YES" = "1" ]; then die "After Effects is running. Quit it, then run this installer again."; fi
  printf 'Quit After Effects, then press Enter. '
  IFS= read -r _ || die "Stopped."
done

say "This installer writes, under your home folder only:"
say "  1. $APP/"
say "       bin/uv        uv $UV_VERSION, downloaded from files.pythonhosted.org (about 15 MB), checksum checked"
say "       python/       Python $PYTHON_VERSION, downloaded by uv from github.com (about 25 MB)"
say "       server/       the local server and its packages, downloaded by uv from pypi.org with the hashes"
say "                     of the lock file (about 150 MB)"
say "  2. $STARTUP/$BRIDGE_FILE"
say "  3. $CEP/$PANEL_ID/"
say "  4. the client entries you pick below"
say "It does not use sudo, does not change an After Effects preference and writes no Scenario key."
if [ "$PANEL_SIGNED" != "1" ]; then
  say "The panel of this build is not signed: After Effects shows it only when CEP debug mode is on."
fi
say ""
if [ "$YES" != "1" ]; then
  ask "Continue?" || die "Nothing was written."
fi

if [ "$CLIENTS_GIVEN" = "0" ] && [ "$YES" != "1" ]; then
  say ""
  say "Which AI clients should get the entry of this plugin's local server?"
  ask "  Claude Code?" && CLIENTS="$CLIENTS,claude_code"
  ask "  Codex?" && CLIENTS="$CLIENTS,codex"
  ask "  Cursor?" && CLIENTS="$CLIENTS,cursor"
  ask "  Claude Desktop?" && CLIENTS="$CLIENTS,claude_desktop"
  if [ -n "$CLIENTS" ]; then
    if ask "  Also add hosted Scenario MCP (it generates, with your own Scenario sign-in in the client)?"; then HOSTED="1"; fi
  fi
fi

# ---- 1. folders, uv

STEP="folders"
if [ -L "$SUPPORT/Scenario" ]; then die "$SUPPORT/Scenario is a link. This installer does not write through a link."; fi
if [ ! -d "$SUPPORT/Scenario" ]; then /bin/mkdir "$SUPPORT/Scenario"; /bin/chmod 700 "$SUPPORT/Scenario"; fi
own_dir "$DATA"
for d in inbox running outbox done failed work imports panel clients app; do own_dir "$DATA/$d"; done
own_dir "$APP/bin"
own_dir "$APP/lib"

STEP="uv"
say ""
say "Downloading uv $UV_VERSION from files.pythonhosted.org ..."
/bin/rm -f "$APP/bin/uv.whl"
/usr/bin/curl --proto '=https' --tlsv1.2 --max-redirs 0 --fail --silent --show-error --max-time 600 -o "$APP/bin/uv.whl" "$UV_URL"
got="$(/usr/bin/shasum -a 256 "$APP/bin/uv.whl" | /usr/bin/awk '{print $1}')"
if [ "$got" != "$UV_SHA" ]; then
  /bin/rm -f "$APP/bin/uv.whl"
  die "The uv download does not have the expected checksum. Nothing from it was kept."
fi
no_link "$APP/bin/uv"
/usr/bin/unzip -o -q -j "$APP/bin/uv.whl" "uv-$UV_VERSION.data/scripts/uv" -d "$APP/bin"
/bin/rm -f "$APP/bin/uv.whl"
/bin/chmod 700 "$APP/bin/uv"

# ---- 2. server

STEP="server"
say "Installing the local server (Python $PYTHON_VERSION from github.com, packages from pypi.org) ..."
no_link "$HELPER"
/bin/cp "$PAYLOAD/lib/scenario_install.py" "$HELPER"
if [ -L "$APP/server" ]; then die "$APP/server is a link. This installer does not write through a link."; fi
no_link "$APP/python"
no_link "$APP/uv-cache"
/bin/rm -rf "${APP:?}/server"
/bin/mkdir "$APP/server"
/bin/cp "$PAYLOAD/server/pyproject.toml" "$PAYLOAD/server/uv.lock" "$APP/server/"
# uv runs from a cleaned environment: these variables and no other; its cache and its Python stay under app/.
# UV_SYSTEM_CERTS: uv trusts the certificates this Mac trusts (needed behind a company's inspecting proxy).
# --no-build: uv refuses a package that has no wheel for this Mac instead of building it with build tools the lock
# file does not pin.
(
  cd "$APP/server"
  /usr/bin/env -i HOME="$HOME" PATH="/usr/bin:/bin" LANG="en_US.UTF-8" \
    UV_CACHE_DIR="$APP/uv-cache" UV_PYTHON_INSTALL_DIR="$APP/python" UV_PYTHON_PREFERENCE="only-managed" \
    UV_SYSTEM_CERTS="1" UV_NO_PROGRESS="1" \
    "$APP/bin/uv" --no-config sync --locked --no-dev --no-install-project --no-build --python "$PYTHON_VERSION"
)
[ -e "$PY" ] || die "The server's Python was not installed."
SITE=""
for d in "$APP/server/.venv/lib/"python3.*/site-packages; do
  if [ -d "$d" ]; then SITE="$d"; fi
done
[ -n "$SITE" ] || die "The server's package folder was not found."
/bin/rm -rf "${SITE:?}/scenario_after_effects"
/bin/cp -R "$PAYLOAD/server/src/scenario_after_effects" "$SITE/"
(cd / && /usr/bin/env -i HOME="$HOME" LANG="en_US.UTF-8" "$PY" -I -c "import scenario_after_effects, mcp, numpy, cv2, PIL, jsonschema, imageio_ffmpeg") ||
  die "The local server does not start. Copy the lines above when you report this."
/bin/rm -rf "${APP:?}/uv-cache"

STEP="install id"
no_link "$APP/install_id"
/usr/bin/od -An -N16 -tx1 /dev/urandom | /usr/bin/tr -d ' \n' >"$APP/install_id"
/bin/chmod 600 "$APP/install_id"
[ "$(/usr/bin/wc -c <"$APP/install_id" | /usr/bin/tr -d ' ')" = "32" ] || die "The install's id could not be written."
if [ -f "$HERE/Uninstall Scenario for After Effects.command" ]; then
  no_link "$APP/Uninstall Scenario for After Effects.command"
  /bin/cp "$HERE/Uninstall Scenario for After Effects.command" "$APP/Uninstall Scenario for After Effects.command"
  /bin/chmod 700 "$APP/Uninstall Scenario for After Effects.command"
fi
no_link "$APP/VERSION"
printf '%s\n' "$VERSION" >"$APP/VERSION"

# ---- 3. bridge

STEP="bridge"
if [ -L "$AE_USER/Scripts" ] || [ -L "$STARTUP" ]; then die "$STARTUP is reached through a link. This installer does not write through a link."; fi
[ -d "$AE_USER/Scripts" ] || /bin/mkdir "$AE_USER/Scripts"
[ -d "$STARTUP" ] || /bin/mkdir "$STARTUP"
if [ -L "$STARTUP/$BRIDGE_FILE" ]; then die "$STARTUP/$BRIDGE_FILE is a link (a development install). Remove it, then run this installer again."; fi
/bin/cp "$PAYLOAD/host/$BRIDGE_FILE" "$STARTUP/$BRIDGE_FILE"
/bin/chmod 600 "$STARTUP/$BRIDGE_FILE"

# ---- 4. panel

STEP="panel"
out="$("$PY" -I "$HELPER" tree-hash "$PAYLOAD/panel")" || die "The panel in this download could not be checked."
got="$(field sha256 "$out")"
[ "$got" = "$PANEL_SHA256" ] || die "The panel in this download is not the one this installer was made for. Download it again."
# Adobe's folders: made when missing (0755, as Adobe makes them), never through a link. The mode of a folder that was
# already there is not changed.
for d in "$SUPPORT/Adobe" "$SUPPORT/Adobe/CEP" "$CEP"; do
  if [ -L "$d" ]; then die "$d is a link. This installer does not write through a link."; fi
  if [ ! -d "$d" ]; then
    /bin/mkdir "$d"
    /bin/chmod 755 "$d"
  fi
done
if [ -L "$CEP/$PANEL_ID" ]; then die "$CEP/$PANEL_ID is a link (a development install). Remove it, then run this installer again."; fi
/bin/rm -rf "${CEP:?}/$PANEL_ID"
/bin/cp -R "$PAYLOAD/panel" "$CEP/$PANEL_ID"

# ---- 5. agent clients

STEP="clients"
RESTART=""
SIGNIN=""
NOTED=""
FILE_CHANGED="0"
no_link "$RECORD"
: >>"$RECORD"
/bin/chmod 600 "$RECORD"

add_with_cli() { # add_with_cli <client> <label> <command name>
  local client="$1" label="$2" bin=""
  if ! bin="$(find_cli "$3")"; then
    # the command the person can run later, with the Python path quoted for a shell (a ' in it written as '\'')
    local q="'$(printf '%s' "$PY" | /usr/bin/sed "s/'/'\\\\''/g")'"
    say "  $label: its command ($3) was not found. Nothing was changed. To add it later, run in Terminal:"
    if [ "$client" = "claude_code" ]; then
      say "    $3 mcp add --scope user --transport stdio $LOCAL_NAME -- $q -I -m scenario_after_effects"
      if [ "$HOSTED" = "1" ]; then say "    $3 mcp add --scope user --transport http $HOSTED_NAME $HOSTED_URL"; fi
    else
      say "    $3 mcp add $LOCAL_NAME -- $q -I -m scenario_after_effects"
      if [ "$HOSTED" = "1" ]; then say "    $3 mcp add $HOSTED_NAME --url $HOSTED_URL"; fi
    fi
    return 0
  fi
  if "$bin" mcp get "$LOCAL_NAME" >/dev/null 2>&1; then
    if [ "$client" = "claude_code" ]; then "$bin" mcp remove --scope user "$LOCAL_NAME" >/dev/null 2>&1 || true; else "$bin" mcp remove "$LOCAL_NAME" >/dev/null 2>&1 || true; fi
  fi
  if [ "$client" = "claude_code" ]; then
    "$bin" mcp add --scope user --transport stdio "$LOCAL_NAME" -- "$PY" -I -m scenario_after_effects >/dev/null
  else
    "$bin" mcp add "$LOCAL_NAME" -- "$PY" -I -m scenario_after_effects >/dev/null
  fi
  record "$client local"
  say "  $label: added $LOCAL_NAME."
  RESTART="$RESTART|$label"
  if [ "$HOSTED" = "1" ]; then
    if "$bin" mcp get "$HOSTED_NAME" >/dev/null 2>&1; then
      say "  $label: a server named $HOSTED_NAME is already there. It was left as it is."
    else
      if [ "$client" = "claude_code" ]; then
        "$bin" mcp add --scope user --transport http "$HOSTED_NAME" "$HOSTED_URL" >/dev/null
      else
        "$bin" mcp add "$HOSTED_NAME" --url "$HOSTED_URL" >/dev/null
      fi
      record "$client hosted"
      say "  $label: added $HOSTED_NAME ($HOSTED_URL)."
      SIGNIN="$SIGNIN|$label"
    fi
  fi
}

backup_note() { # backup_note <label> <one line of JSON from the helper>: a backup of a file with headers or env values
  local b=""
  b="$(field backup "$2")"
  if [ "$(field credentials "$2")" = "true" ] && [ -n "$b" ] && [ "$b" != "null" ]; then
    case "$NOTED" in *"|$b|"*) return 0 ;; esac
    NOTED="$NOTED|$b|"
    say "  $1: the backup $b may hold a key or a token (the file has a headers or env value). Remove it when you no longer need it."
  fi
}

add_with_file() { # add_with_file <client> <label> <file> <hosted in the file: 1 or 0>
  local client="$1" label="$2" file="$3" out="" res=""
  out="$("$PY" -I "$HELPER" client-add --file "$file" --name "$LOCAL_NAME" --stamp "$STAMP" --command "$PY" --arg=-I --arg=-m --arg=scenario_after_effects)" || true
  res="$(field result "$out")"
  case "$res" in
    added | replaced | unchanged)
      record "$client local"
      FILE_CHANGED="1"
      say "  $label: $res $LOCAL_NAME in $file"
      backup_note "$label" "$out"
      RESTART="$RESTART|$label"
      ;;
    *)
      say "  $label: nothing was changed. $(field reason "$out")"
      return 0
      ;;
  esac
  if [ "$HOSTED" = "1" ] && [ "$4" = "1" ]; then
    out="$("$PY" -I "$HELPER" client-add --keep-existing --file "$file" --name "$HOSTED_NAME" --stamp "$STAMP" --url "$HOSTED_URL")" || true
    res="$(field result "$out")"
    case "$res" in
      added | replaced | unchanged)
        record "$client hosted"
        say "  $label: $res $HOSTED_NAME ($HOSTED_URL)."
        backup_note "$label" "$out"
        SIGNIN="$SIGNIN|$label"
        ;;
      kept) say "  $label: a server named $HOSTED_NAME is already there. It was left as it is." ;;
      *) say "  $label: the hosted entry was not added. $(field reason "$out")" ;;
    esac
  fi
}

if [ -n "$CLIENTS" ]; then
  say ""
  say "Agent clients:"
  if picked claude_code; then add_with_cli claude_code "Claude Code" claude; fi
  if picked codex; then add_with_cli codex "Codex" codex; fi
  if picked cursor; then add_with_file cursor "Cursor" "$HOME/.cursor/mcp.json" 1; fi
  if picked claude_desktop; then
    FILE_CHANGED="0"
    add_with_file claude_desktop "Claude Desktop" "$SUPPORT/Claude/claude_desktop_config.json" 0
    # the two notes only when its file holds the entry now (not when its folder is missing or the file was refused)
    if [ "$FILE_CHANGED" = "1" ]; then
      say "  Claude Desktop: Needs a tool that can save files (for example a filesystem server). Without one, generate in the panel."
      if [ "$HOSTED" = "1" ]; then
        say "  Claude Desktop takes a hosted server as a custom connector, not from its file: in Claude Desktop, Customize > Connectors > Add custom connector, address $HOSTED_URL"
      fi
    fi
  fi
  if [ -n "$SIGNIN" ]; then
    say ""
    say "Agents spend your Scenario CU through hosted Scenario MCP. This plugin's panel does not show or approve it."
  fi
fi

# ---- what to do next

STEP="report"
out="$("$PY" -I "$HELPER" pref --base "$HOME/Library/Preferences/Adobe/After Effects" --version "$AE_VERSION")" || out=""
on="$(field on "$out")"
say ""
say "Installed: Scenario for After Effects $VERSION."
say "To remove it: bash \"$APP/Uninstall Scenario for After Effects.command\""
say ""
if [ "$on" = "true" ]; then
  say "Start After Effects, then open Window > Extensions > Scenario."
else
  say "1. Start After Effects. After Effects > Settings > Scripting & Expressions: turn on Allow Scripts to Write Files and Access Network."
  say "2. Quit and start After Effects again. Then open Window > Extensions > Scenario."
fi
if [ "$PANEL_SIGNED" != "1" ]; then
  say "This build's panel is not signed: it does not appear in Window > Extensions unless CEP debug mode is on, which lets every unsigned extension load in every Adobe application that uses that CEP version. Without the panel, agents can read the project but cannot change it: the switch that allows it is in the panel."
else
  say "The panel is signed with a self-signed certificate. After Effects 27.0 on macOS showed it with that signature, with CEP debug mode off, in the test of 2026-11-26: if Window > Extensions has no Scenario entry on your Mac, see \"If the panel does not appear\" in docs/USER_GUIDE.md."
fi
if [ -n "$RESTART" ]; then
  OLD_IFS="$IFS"
  IFS="|"
  for label in $RESTART; do
    if [ -n "$label" ]; then
      if case "$SIGNIN|" in *"|$label|"*) true ;; *) false ;; esac then
        say "Restart $label so it loads Scenario for After Effects. The hosted Scenario MCP entry asks you to sign in to Scenario the first time."
      else
        say "Restart $label so it loads Scenario for After Effects."
      fi
    fi
  done
  IFS="$OLD_IFS"
fi
