"use strict";
// Settings > Connect an AI agent > Connect a client (SPEC 5.7). Data and text
// only: what each Copy button puts on the clipboard, and what each row says
// about the last call the local server saw. Nothing here writes a client's
// configuration; the installer does that (SPEC 9).
//
// Two entries per client:
//   local   the server of this plugin, started from the installed folder
//           (SPEC 2.3: `<app>/server/.venv/bin/python -I -m scenario_after_effects`),
//           so the entry is the installed version by construction;
//   hosted  Scenario MCP, which generates, with the client's own sign-in.
//           No key and no token is ever put in an entry.
// The hosted entries are the forms each client documents for a remote server,
// checked against each client's documentation and Scenario's own snippets on
// 2026-11-26. Claude Desktop takes a remote server as a custom
// connector added in its window, so its hosted entry is the address alone.

var texts = require("./texts.js");
var T = texts.T;

var LOCAL_NAME = "scenario-after-effects";
var HOSTED_NAME = "scenario";
var HOSTED_URL = "https://mcp.scenario.com/mcp";
var ARGS = ["-I", "-m", "scenario_after_effects"];

// A client's name as the local server filed it (clients/<name>.json) is what
// the client says about itself in the MCP handshake, filtered. Which name each
// client gives is [to measure live]; a name no row matches is still shown, in
// the line above the rows.
var CLIENTS = [
  { id: "claude_code", name: "Claude Code", match: /claude[-_ ]?code/i, local: ["command", "json"], hosted: ["command", "json"] },
  { id: "codex", name: "Codex", match: /codex/i, local: ["command", "toml"], hosted: ["command", "toml"] },
  { id: "cursor", name: "Cursor", match: /cursor/i, local: ["json"], hosted: ["json"] },
  { id: "claude_desktop", name: "Claude Desktop", match: /claude[-_ ]?(desktop|ai)/i, local: ["json"], hosted: ["url"], note: true }
];

var COPY_LABEL = { command: T.copy_command, json: T.copy_json, toml: T.copy_toml, url: T.copy_address };

function python(platform) {
  var app = platform && typeof platform.appDir === "string" ? platform.appDir : "";
  if (!app) return null;
  if (platform.windows) return app.replace(/[\\/]+$/, "") + "\\server\\.venv\\Scripts\\python.exe";
  return app.replace(/\/+$/, "") + "/server/.venv/bin/python";
}

// A path as one word of a shell command: POSIX single quotes, or double quotes
// for Windows (a path cannot hold a double quote there).
function shellWord(p, windows) {
  if (windows) return '"' + p + '"';
  return "'" + p.split("'").join("'\\''") + "'";
}

function tomlString(s) {
  return '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

function localEntry(client, form, platform) {
  var py = python(platform);
  if (!py) return null;
  var w = !!(platform && platform.windows);
  if (form === "command") {
    if (client === "claude_code") return "claude mcp add --scope user --transport stdio " + LOCAL_NAME + " -- " + shellWord(py, w) + " " + ARGS.join(" ");
    if (client === "codex") return "codex mcp add " + LOCAL_NAME + " -- " + shellWord(py, w) + " " + ARGS.join(" ");
    return null;
  }
  if (form === "json") {
    var servers = {};
    servers[LOCAL_NAME] = { command: py, args: ARGS.slice() };
    return JSON.stringify({ mcpServers: servers }, null, 2);
  }
  if (form === "toml") return "[mcp_servers." + LOCAL_NAME + "]\ncommand = " + tomlString(py) + "\nargs = [" + ARGS.map(tomlString).join(", ") + "]\n";
  return null;
}

function hostedEntry(client, form) {
  if (form === "url") return HOSTED_URL;
  if (form === "command") {
    if (client === "claude_code") return "claude mcp add --scope user --transport http " + HOSTED_NAME + " " + HOSTED_URL;
    if (client === "codex") return "codex mcp add " + HOSTED_NAME + " --url " + HOSTED_URL;
    return null;
  }
  if (form === "json") {
    var servers = {};
    servers[HOSTED_NAME] = client === "claude_code" ? { type: "http", url: HOSTED_URL } : { url: HOSTED_URL };
    return JSON.stringify({ mcpServers: servers }, null, 2);
  }
  if (form === "toml") return "[mcp_servers." + HOSTED_NAME + "]\nurl = " + tomlString(HOSTED_URL) + "\n";
  return null;
}

function find(id) {
  for (var i = 0; i < CLIENTS.length; i++) if (CLIENTS[i].id === id) return CLIENTS[i];
  return null;
}

// entry("<client>.<local|hosted>.<form>", version, platform) -> the text a
// Copy button copies, or null for a name this file does not know.
function entry(what, version, platform) {
  var parts = String(what).split(".");
  if (parts.length !== 3) return null;
  var c = find(parts[0]);
  if (!c) return null;
  if (parts[1] === "local") return c.local.indexOf(parts[2]) >= 0 ? localEntry(c.id, parts[2], platform || {}) : null;
  if (parts[1] === "hosted") return c.hosted.indexOf(parts[2]) >= 0 ? hostedEntry(c.id, parts[2]) : null;
  return null;
}

// "2 min", "3 h", "5 days": how long ago, in the unit a person would say.
function ago(ms) {
  var s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return "less than 1 min";
  var m = Math.floor(s / 60);
  if (m < 60) return m + " min";
  var h = Math.floor(m / 60);
  if (h < 48) return h + " h";
  return Math.floor(h / 24) + " days";
}

// seen: what the adapter read in clients/: [{ name, last_call }]. Anything
// else in the list is dropped; a name is shown as text, capped.
function clean(seen) {
  var out = [];
  if (!Array.isArray(seen)) return out;
  for (var i = 0; i < seen.length && out.length < 32; i++) {
    var x = seen[i];
    if (!x || typeof x.name !== "string" || typeof x.last_call !== "number" || !isFinite(x.last_call) || x.last_call <= 0) continue;
    out.push({ name: texts.plain(x.name, 48), last_call: x.last_call });
  }
  out.sort(function (a, b) {
    return b.last_call - a.last_call;
  });
  return out;
}

// rows(seen, now, version, platform) -> what the Connect a client screen shows.
function rows(seen, now, version, platform) {
  var list = clean(seen);
  var installed = !!python(platform || {});
  var newest = list.length ? list[0] : null;
  var out = {
    installed: installed,
    version: version,
    // the last call from any client, a name no row matches included
    last: newest ? { status: texts.fill(T.client_connected, { ago: ago(now - newest.last_call) }), from: texts.fill(T.client_last, { name: newest.name }) } : { status: T.client_never, from: null },
    note: T.entry_note,
    skills: { label: T.copy_skills, what: "skills" },
    clients: []
  };
  for (var i = 0; i < CLIENTS.length; i++) {
    var c = CLIENTS[i];
    var mine = null;
    for (var j = 0; j < list.length && !mine; j++) if (c.match.test(list[j].name) && !(c.id === "claude_desktop" && CLIENTS[0].match.test(list[j].name))) mine = list[j];
    out.clients.push({
      id: c.id,
      name: c.name,
      note: c.note ? T.desktop_note : null,
      status: mine ? texts.fill(T.client_connected, { ago: ago(now - mine.last_call) }) : T.client_never,
      last: mine ? texts.fill(T.client_last, { name: mine.name }) : null,
      entries: [
        {
          title: T.entry_local,
          copies: installed
            ? c.local.map(function (f) {
                return { what: c.id + ".local." + f, label: COPY_LABEL[f] };
              })
            : []
        },
        {
          title: T.entry_hosted,
          note: c.id === "claude_desktop" ? T.desktop_hosted_note : null,
          copies: c.hosted.map(function (f) {
            return { what: c.id + ".hosted." + f, label: COPY_LABEL[f] };
          })
        }
      ]
    });
  }
  return out;
}

module.exports = { rows: rows, entry: entry, ago: ago, HOSTED_URL: HOSTED_URL, LOCAL_NAME: LOCAL_NAME, CLIENTS: CLIENTS };
