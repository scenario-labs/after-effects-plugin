#!/bin/bash
# Scenario for After Effects: uninstaller for macOS (SPEC 9).
#
# One confirmation removes the bridge, the panel, the server and the client entries the installer added (each after a
# dated backup). It then asks, item by item, before removing what holds your work or your sign-in.
#
#   bash "Uninstall Scenario for After Effects.command"           asks
#   ... --yes            removes the parts of the first list, answers no to every later question
#   ... --yes --all      removes everything it lists
#
# Status: run in a scratch home folder during the build ("tested offline"). Not run against a real account.

set -euo pipefail
umask 077

AE_VERSION="27.0"
PANEL_ID="com.scenario.aftereffects.panel"
BRIDGE_FILE="scenario_after_effects.jsx"
LOCAL_NAME="scenario-after-effects"
HOSTED_NAME="scenario"
HOSTED_URL="https://mcp.scenario.com/mcp"
HOSTED_URL_RE='https://mcp\.scenario\.com/mcp'
KEYCHAIN_SERVICE="com.scenario.aftereffects"

SUPPORT="$HOME/Library/Application Support"
DATA="$SUPPORT/Scenario/After Effects"
APP="$DATA/app"
PY="$APP/server/.venv/bin/python"
HELPER="$APP/lib/scenario_install.py"
RECORD="$APP/clients-installed.txt"
STARTUP="$HOME/Library/Preferences/Adobe/After Effects/$AE_VERSION/Scripts/Startup"
CEP="$SUPPORT/Adobe/CEP/extensions"
CEP_CACHE="$HOME/Library/Caches/CSXS/cep_cache"
CURSOR_FILE="$HOME/.cursor/mcp.json"
DESKTOP_FILE="$SUPPORT/Claude/claude_desktop_config.json"
STAMP="$(/bin/date +%Y%m%d-%H%M%S)"

YES="0"
ALL="0"
NOTED=""

say() { printf '%s\n' "$*"; }
die() { printf '\n%s\n' "$*" >&2; exit 1; }

ask() { # ask "Question": true for yes. With --yes the answer is no, unless --all.
  local a=""
  if [ "$YES" = "1" ]; then [ "$ALL" = "1" ]; return; fi
  printf '%s [y/N] ' "$1"
  IFS= read -r a || a=""
  case "$a" in y | Y | yes | Yes | YES) return 0 ;; *) return 1 ;; esac
}

find_cli() {
  local name="$1" d
  if command -v "$name" >/dev/null 2>&1; then command -v "$name"; return 0; fi
  for d in "$HOME/.local/bin" "$HOME/.claude/local" "/opt/homebrew/bin" "/usr/local/bin" "$HOME/.npm-global/bin"; do
    if [ -x "$d/$name" ]; then printf '%s\n' "$d/$name"; return 0; fi
  done
  return 1
}

field() {
  local v=""
  v="$(printf '%s' "$2" | /usr/bin/sed -n 's/.*"'"$1"'": "\([^"]*\)".*/\1/p')"
  if [ -z "$v" ]; then v="$(printf '%s' "$2" | /usr/bin/sed -n 's/.*"'"$1"'": \([a-z]*\)[,}].*/\1/p')"; fi
  printf '%s' "$v"
}

recorded() { /usr/bin/grep -qxF "$1" "$RECORD" 2>/dev/null; }

linked_on_way() { # linked_on_way <folder under $HOME>: the first folder from $HOME down to it that is a link, if any
  local p="$HOME" part IFS=/
  for part in ${1#"$HOME"/}; do
    p="$p/$part"
    if [ -L "$p" ]; then printf '%s\n' "$p"; return 0; fi
  done
  return 1
}

cli_remove() { # cli_remove <client> <label> <command> <name>: removes the entry; on a failure, says so and how to retry
  local q="" args=(mcp remove "$4")
  if [ "$1" = "claude_code" ]; then args=(mcp remove --scope user "$4"); fi
  if "$3" "${args[@]}" >/dev/null 2>&1; then
    say "  $2: removed $4."
  else
    q="'$(printf '%s' "$3" | /usr/bin/sed "s/'/'\\\\''/g")'"
    say "  $2: $4 could not be removed. To remove it later, run in Terminal: $q ${args[*]}"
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

while [ $# -gt 0 ]; do
  case "$1" in
    --yes) YES="1" ;;
    --all) ALL="1" ;;
    -h | --help)
      say "Usage: bash \"$0\" [--yes [--all]]"
      exit 0
      ;;
    *) die "Unknown option: $1" ;;
  esac
  shift
done

[ "$(/usr/bin/uname -s)" = "Darwin" ] || die "This uninstaller is for macOS. On Windows, use uninstall.ps1."
[ "$(/usr/bin/id -u)" != "0" ] || die "Run this uninstaller as yourself, without sudo."
[ -n "${HOME:-}" ] && [ -d "$HOME" ] || die "No home folder."
# the installer refuses this layout; the uninstaller does not remove through it either (Security round 4, 2)
if linked="$(linked_on_way "$DATA")"; then die "$linked is a link. This uninstaller does not remove through a link. Nothing was removed."; fi

while /usr/bin/pgrep -f "MacOS/After Effects" >/dev/null 2>&1; do
  if [ "$YES" = "1" ]; then die "After Effects is running. Quit it, then run this uninstaller again."; fi
  printf 'Quit After Effects, then press Enter. '
  IFS= read -r _ || die "Stopped."
done

# ---- the first list: one confirmation

say "Scenario for After Effects: uninstall"
say ""
say "This removes:"
if [ -e "$STARTUP/$BRIDGE_FILE" ] || [ -L "$STARTUP/$BRIDGE_FILE" ]; then say "  the bridge       $STARTUP/$BRIDGE_FILE"; fi
if [ -e "$CEP/$PANEL_ID" ] || [ -L "$CEP/$PANEL_ID" ]; then say "  the panel        $CEP/$PANEL_ID/"; fi
if [ -d "$APP" ]; then say "  the server       $APP/ (uv, Python, packages)"; fi
if [ -s "$RECORD" ]; then
  while IFS= read -r line; do
    case "$line" in
      "claude_code local") say "  a client entry   Claude Code: this plugin's entry" ;;
      "claude_code hosted") say "  a client entry   Claude Code: hosted Scenario MCP" ;;
      "codex local") say "  a client entry   Codex: this plugin's entry" ;;
      "codex hosted") say "  a client entry   Codex: hosted Scenario MCP" ;;
      "cursor local") say "  a client entry   Cursor: this plugin's entry (after a dated backup of its file)" ;;
      "cursor hosted") say "  a client entry   Cursor: hosted Scenario MCP (after a dated backup of its file)" ;;
      "claude_desktop local") say "  a client entry   Claude Desktop: this plugin's entry (after a dated backup of its file)" ;;
      *) ;;
    esac
  done <"$RECORD"
fi
say ""
if [ "$YES" != "1" ]; then
  ask "Remove these?" || die "Nothing was removed."
fi

# ---- client entries, while the plugin's Python is still there

remove_with_cli() { # remove_with_cli <client> <label> <command name>
  local client="$1" label="$2" bin="" shown=""
  if ! bin="$(find_cli "$3")"; then
    say "  $label: its command ($3) was not found. Remove the server named $LOCAL_NAME in $label yourself."
    return 0
  fi
  if recorded "$client local"; then
    shown="$("$bin" mcp get "$LOCAL_NAME" 2>/dev/null || true)"
    case "$shown" in
      *"$PY"*) cli_remove "$client" "$label" "$bin" "$LOCAL_NAME" ;;
      "") say "  $label: no server named $LOCAL_NAME. Nothing to remove." ;;
      *) say "  $label: the server named $LOCAL_NAME is not the one this plugin added. It was left as it is." ;;
    esac
  fi
  if recorded "$client hosted"; then
    shown="$("$bin" mcp get "$HOSTED_NAME" 2>/dev/null || true)"
    case "$shown" in
      *[Hh]eader* | *Authorization* | *[Bb]earer*)
        # the address with headers is an entry the person rebuilt, often with their own key: not the one this plugin added
        say "  $label: $HOSTED_NAME has headers, so it is not the entry this plugin added. It was left as it is."
        ;;
      *)
        # the address must be a line of its own, after an optional label ("URL: ", "url: "), with nothing else on it
        if ! printf '%s\n' "$shown" | /usr/bin/grep -qxE "[[:space:]]*([A-Za-z_]+:[[:space:]]+)?$HOSTED_URL_RE[[:space:]]*"; then
          say "  $label: $HOSTED_NAME is not the entry this plugin added, or is gone. Nothing was changed."
        elif ask "  $label: also remove hosted Scenario MCP ($HOSTED_NAME)? Other tools of yours may use it."; then
          cli_remove "$client" "$label" "$bin" "$HOSTED_NAME"
        else
          say "  $label: $HOSTED_NAME was kept."
        fi
        ;;
    esac
  fi
}

remove_with_file() { # remove_with_file <client> <label> <file>
  local client="$1" label="$2" file="$3" out="" res=""
  if [ ! -e "$PY" ] || [ ! -f "$HELPER" ]; then
    say "  $label: the plugin's Python is gone, so $file was not edited. Remove the server named $LOCAL_NAME from it yourself."
    return 0
  fi
  if recorded "$client local"; then
    out="$("$PY" -I "$HELPER" client-remove --file "$file" --name "$LOCAL_NAME" --stamp "$STAMP" --command "$PY")" || true
    res="$(field result "$out")"
    case "$res" in
      removed)
        say "  $label: removed $LOCAL_NAME from $file (backup: $(field backup "$out"))"
        backup_note "$label" "$out"
        ;;
      absent) say "  $label: no server named $LOCAL_NAME in $file." ;;
      kept) say "  $label: the server named $LOCAL_NAME in $file is not the one this plugin added. It was left as it is." ;;
      *) say "  $label: $file was not changed. $(field reason "$out")" ;;
    esac
  fi
  if recorded "$client hosted"; then
    if ask "  $label: also remove hosted Scenario MCP ($HOSTED_NAME) from $file? Other tools of yours may use it."; then
      out="$("$PY" -I "$HELPER" client-remove --file "$file" --name "$HOSTED_NAME" --stamp "$STAMP" --url "$HOSTED_URL")" || true
      res="$(field result "$out")"
      case "$res" in
        removed)
          say "  $label: removed $HOSTED_NAME from $file (backup: $(field backup "$out"))"
          backup_note "$label" "$out"
          ;;
        kept) say "  $label: $HOSTED_NAME in $file is not exactly the entry this plugin added (another address, headers or env). It was kept." ;;
        absent) say "  $label: no server named $HOSTED_NAME in $file. Nothing was changed." ;;
        *) say "  $label: $file was not changed. $(field reason "$out")" ;;
      esac
    else
      say "  $label: $HOSTED_NAME was kept."
    fi
  fi
}

if [ -s "$RECORD" ]; then
  if recorded "claude_code local" || recorded "claude_code hosted"; then remove_with_cli claude_code "Claude Code" claude; fi
  if recorded "codex local" || recorded "codex hosted"; then remove_with_cli codex "Codex" codex; fi
  if recorded "cursor local" || recorded "cursor hosted"; then remove_with_file cursor "Cursor" "$CURSOR_FILE"; fi
  if recorded "claude_desktop local"; then remove_with_file claude_desktop "Claude Desktop" "$DESKTOP_FILE"; fi
fi

# ---- the bridge, the panel, the server

if { [ -e "$STARTUP/$BRIDGE_FILE" ] || [ -L "$STARTUP/$BRIDGE_FILE" ]; } && linked="$(linked_on_way "$STARTUP")"; then
  say "  The bridge was left as it is: $linked is a link. This uninstaller does not remove through a link."
elif [ -L "$STARTUP/$BRIDGE_FILE" ]; then
  say "  The bridge at $STARTUP/$BRIDGE_FILE is a link (a development install). It was left as it is."
elif [ -f "$STARTUP/$BRIDGE_FILE" ]; then
  /bin/rm -f "$STARTUP/$BRIDGE_FILE"
  say "  Removed the bridge."
fi
if { [ -e "$CEP/$PANEL_ID" ] || [ -L "$CEP/$PANEL_ID" ]; } && linked="$(linked_on_way "$CEP")"; then
  say "  The panel was left as it is: $linked is a link. This uninstaller does not remove through a link."
elif [ -L "$CEP/$PANEL_ID" ]; then
  say "  The panel at $CEP/$PANEL_ID is a link (a development install). It was left as it is."
elif [ -d "$CEP/$PANEL_ID" ]; then
  /bin/rm -rf "${CEP:?}/$PANEL_ID"
  say "  Removed the panel."
fi
if [ -L "$APP" ]; then
  say "  $APP is a link. It was left as it is."
elif [ -d "$APP" ]; then
  /bin/rm -rf "${DATA:?}/app"
  say "  Removed the server."
fi

# ---- then, item by item

say ""
has_mailbox="0"
for d in inbox running outbox done failed work clients; do
  if [ -d "$DATA/$d" ] && [ ! -L "$DATA/$d" ]; then has_mailbox="1"; fi
done
if [ "$has_mailbox" = "1" ] || [ -f "$DATA/status.json" ]; then
  if ask "Remove the job folders, with the frames and sheets the tools captured (in $DATA: the folders inbox, running, outbox, done, failed, work and clients, and the file status.json)?"; then
    for d in inbox running outbox done failed work clients; do
      if [ -d "$DATA/$d" ] && [ ! -L "$DATA/$d" ]; then /bin/rm -rf "${DATA:?}/$d"; fi
    done
    /bin/rm -f "$DATA/status.json" "$DATA/status.json.tmp"
    say "  Removed."
  fi
fi
if [ -d "$DATA/imports" ] && [ ! -L "$DATA/imports" ]; then
  if ask "Remove the files the plugin imported into projects that were never saved ($DATA/imports)? Projects that use these files will show them as missing."; then
    /bin/rm -rf "${DATA:?}/imports"
    say "  Removed."
  fi
fi
if [ -d "$DATA/panel" ] && [ ! -L "$DATA/panel" ]; then
  if ask "Remove the panel's list of jobs and its logs ($DATA/panel)? Jobs that are still running on Scenario will no longer be followed here."; then
    /bin/rm -rf "${DATA:?}/panel"
    say "  Removed."
  fi
fi
if /usr/bin/security find-generic-password -s "$KEYCHAIN_SERVICE" >/dev/null 2>&1; then
  if ask "Remove the Scenario key this plugin saved in your keychain? The key stays valid until you delete it on app.scenario.com."; then
    n=0
    while [ "$n" -lt 50 ] && /usr/bin/security delete-generic-password -s "$KEYCHAIN_SERVICE" >/dev/null 2>&1; do n=$((n + 1)); done
    if [ "$n" -gt 0 ]; then
      say "  Removed."
    else
      say "  The key was not removed: it is still saved in your keychain. To delete it by hand, open Keychain Access and delete the entry $KEYCHAIN_SERVICE."
    fi
  fi
fi
backups=""
for f in "$CURSOR_FILE" "$DESKTOP_FILE"; do
  for b in "$f".scenario-backup-*; do
    if [ -f "$b" ] && [ ! -L "$b" ]; then backups="$backups$b
"; fi
  done
done
if [ -n "$backups" ]; then
  say "Backups of client files made by this plugin:"
  printf '%s' "$backups" | /usr/bin/sed 's/^/  /'
  if ask "Remove these backups?"; then
    printf '%s' "$backups" | while IFS= read -r b; do
      if [ -n "$b" ] && [ -f "$b" ] && [ ! -L "$b" ]; then /bin/rm -f "$b"; fi
    done
    say "  Removed."
  fi
fi
caches=""
if [ -d "$CEP_CACHE" ]; then
  for c in "$CEP_CACHE"/*"$PANEL_ID"*; do
    if [ -d "$c" ] && [ ! -L "$c" ]; then caches="$caches$c
"; fi
  done
fi
if [ -n "$caches" ]; then
  if ask "Remove the panel's browser cache (under $CEP_CACHE)?"; then
    printf '%s' "$caches" | while IFS= read -r c; do
      case "$c" in
        "$CEP_CACHE"/*"$PANEL_ID"*) if [ -d "$c" ] && [ ! -L "$c" ]; then /bin/rm -rf "$c"; fi ;;
      esac
    done
    say "  Removed."
  fi
fi

# empty folders of the plugin go; a folder that still holds something stays
/bin/rmdir "$DATA" 2>/dev/null || true
/bin/rmdir "$SUPPORT/Scenario" 2>/dev/null || true

say ""
say "Done. What may remain:"
say "  the Scenario section of After Effects' own settings (the two switches' stored value, which a new install ignores);"
say "  files the plugin wrote inside your projects (<project folder>/Scenario/);"
say "  the folders Scripts/Startup and CEP/extensions, without this plugin's files (the installer makes them when they are missing);"
say "  anything you answered no to above."
