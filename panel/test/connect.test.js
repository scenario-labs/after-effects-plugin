"use strict";
// Connect a client (SPEC 5.7, core/connect.js): what each Copy button puts on
// the clipboard and what each row says about the last call. Every entry
// parses as the format it claims, names the installed interpreter with
// "-I -m scenario_after_effects", quotes paths safely, and never carries a
// key, a token or an environment variable.

const test = require("node:test");
const assert = require("node:assert/strict");
const connect = require("../core/connect.js");
const { T } = require("../core/texts.js");

const MAC = { appDir: "/Applications/Scenario for After Effects" };
const QUOTE = { appDir: "/Users/o'brien/Scenario AE" };
const WIN = { windows: true, appDir: "C:\\Program Files\\Scenario for After Effects\\" };
const NOW = Date.parse("2026-11-26T12:00:00.000Z");

function pyOf(p) {
  if (p.windows) return p.appDir.replace(/[\\/]+$/, "") + "\\server\\.venv\\Scripts\\python.exe";
  return p.appDir.replace(/\/+$/, "") + "/server/.venv/bin/python";
}

// All "<client>.<side>.<form>" names the rows offer for a platform.
function allNames(platform) {
  const out = [];
  for (const c of connect.rows([], NOW, "0.1.0", platform).clients) for (const e of c.entries) for (const x of e.copies) out.push(x.what);
  return out;
}

// POSIX shell words: plain words, single-quoted runs and \' between them.
function posixWords(cmd) {
  const words = [];
  let cur = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (ch === " ") {
      if (cur !== null) words.push(cur);
      cur = null;
    } else if (ch === "'") {
      const end = cmd.indexOf("'", i + 1);
      assert.ok(end > i, "an unclosed quote");
      cur = (cur || "") + cmd.slice(i + 1, end);
      i = end;
    } else if (ch === "\\") {
      cur = (cur || "") + cmd[i + 1];
      i++;
    } else {
      assert.ok(!/[$`"&;|<>(){}*?!~\n]/.test(ch), "an unquoted shell character " + ch);
      cur = (cur || "") + ch;
    }
  }
  if (cur !== null) words.push(cur);
  return words;
}

// Windows words: plain words and double-quoted runs (no quote in a path).
function windowsWords(cmd) {
  const words = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(cmd))) words.push(m[1] !== undefined ? m[1] : m[2]);
  return words;
}

// The TOML entries are three lines at most: a table and string keys.
function parseToml(text) {
  const lines = text.split("\n").filter((l) => l !== "");
  const table = /^\[mcp_servers\.([a-z-]+)\]$/.exec(lines[0]);
  assert.ok(table, "a table header");
  const out = { table: table[1], keys: {} };
  for (const l of lines.slice(1)) {
    const m = /^([a-z]+) = (.*)$/.exec(l);
    assert.ok(m, "a key line: " + l);
    out.keys[m[1]] = JSON.parse(m[2]); // TOML basic strings and arrays of them read as JSON here
  }
  return { lines, ...out };
}

function noSecrets(text, where) {
  assert.ok(!/api_|secret|token|bearer|authorization|password|apikey|api_key|key=/i.test(text), where + " carries a credential word");
  assert.ok(!/\$\{?[A-Za-z_]|%[A-Za-z_]+%|\benv\b|"env"/i.test(text), where + " carries an environment variable");
}

for (const [label, platform] of [
  ["macOS", MAC],
  ["a path with a single quote and spaces", QUOTE],
  ["Windows", WIN]
]) {
  test(`every entry parses as the form it claims and names the installed interpreter (${label})`, () => {
    const py = pyOf(platform);
    const names = allNames(platform);
    assert.equal(names.length, 12);
    for (const what of names) {
      const text = connect.entry(what, "0.1.0", platform);
      assert.equal(typeof text, "string", what);
      noSecrets(text, what);
      const [client, side, form] = what.split(".");
      if (form === "json") {
        const v = JSON.parse(text);
        const servers = v.mcpServers;
        assert.equal(Object.keys(servers).length, 1);
        if (side === "local") {
          assert.deepEqual(servers["scenario-after-effects"], { command: py, args: ["-I", "-m", "scenario_after_effects"] });
        } else {
          assert.equal(servers.scenario.url, connect.HOSTED_URL);
        }
      } else if (form === "toml") {
        const t = parseToml(text);
        if (side === "local") {
          assert.equal(t.lines.length, 3);
          assert.equal(t.table, "scenario-after-effects");
          assert.equal(t.keys.command, py);
          assert.deepEqual(t.keys.args, ["-I", "-m", "scenario_after_effects"]);
        } else {
          assert.equal(t.lines.length, 2);
          assert.equal(t.keys.url, connect.HOSTED_URL);
        }
      } else if (form === "command") {
        const words = platform.windows ? windowsWords(text) : posixWords(text);
        assert.equal(words[0], client === "codex" ? "codex" : "claude");
        if (side === "local") {
          const dash = words.indexOf("--");
          assert.ok(dash > 0);
          assert.deepEqual(words.slice(dash + 1), [py, "-I", "-m", "scenario_after_effects"]);
        } else {
          assert.ok(words.includes(connect.HOSTED_URL));
        }
      } else if (form === "url") {
        assert.equal(text, connect.HOSTED_URL);
        assert.equal(client, "claude_desktop");
      } else {
        assert.fail("unknown form " + form);
      }
    }
  });
}

test("the local interpreter sits under the install folder", () => {
  assert.equal(pyOf(MAC), "/Applications/Scenario for After Effects/server/.venv/bin/python");
  assert.equal(JSON.parse(connect.entry("cursor.local.json", "0.1.0", MAC)).mcpServers["scenario-after-effects"].command, pyOf(MAC));
});

test("the Windows path form uses backslashes, Scripts\\python.exe and double quotes", () => {
  const cmd = connect.entry("claude_code.local.command", "0.1.0", WIN);
  assert.ok(cmd.includes('"C:\\Program Files\\Scenario for After Effects\\server\\.venv\\Scripts\\python.exe"'));
  const toml = connect.entry("codex.local.toml", "0.1.0", WIN);
  assert.ok(toml.includes('command = "C:\\\\Program Files\\\\Scenario for After Effects\\\\server\\\\.venv\\\\Scripts\\\\python.exe"'));
});

test("unknown names return null", () => {
  for (const bad of ["", "claude_code", "claude_code.local", "claude_code.local.yaml", "claude_code.remote.json", "zed.local.json", "cursor.local.command", "cursor.hosted.toml", "claude_desktop.hosted.json", "claude_desktop.local.command", "claude_code.local.json.x", "__proto__.local.json", "toString.local.json", null, undefined, 3]) {
    assert.equal(connect.entry(bad, "0.1.0", MAC), null, String(bad));
  }
});

test("no installed folder: no local entry, and the rows offer no local copy", () => {
  assert.equal(connect.entry("cursor.local.json", "0.1.0", {}), null);
  const r = connect.rows([], NOW, "0.1.0", {});
  assert.equal(r.installed, false);
  for (const c of r.clients) assert.deepEqual(c.entries[0].copies, []);
  for (const c of r.clients) assert.ok(c.entries[1].copies.length > 0);
});

test("rows drop malformed client records", () => {
  const seen = [null, 3, "x", {}, { name: 5, last_call: NOW }, { name: "codex", last_call: "1" }, { name: "codex", last_call: NaN }, { name: "codex", last_call: Infinity }, { name: "codex", last_call: 0 }, { name: "codex", last_call: -5 }, { name: "cursor", last_call: NOW - 120000 }];
  const r = connect.rows(seen, NOW, "0.1.0", MAC);
  const codex = r.clients.find((c) => c.id === "codex");
  const cursor = r.clients.find((c) => c.id === "cursor");
  assert.equal(codex.status, T.client_never);
  assert.equal(cursor.status, "Connected, last call 2 min ago");
  assert.equal(cursor.last, "Last call from cursor");
  assert.deepEqual(connect.rows("not a list", NOW, "0.1.0", MAC).last, { status: T.client_never, from: null });
});

test("rows cap and clean names: control characters removed, 48 characters at most", () => {
  const long = "Cursor\u0000\u001b[31m\n" + "x".repeat(100);
  const r = connect.rows([{ name: long, last_call: NOW }], NOW, "0.1.0", MAC);
  const from = r.last.from.slice("Last call from ".length);
  assert.ok(from.length <= 48, from);
  assert.ok(!/[\u0000-\u001f\u007f]/.test(from));
  assert.equal(r.clients.find((c) => c.id === "cursor").status, "Connected, last call less than 1 min ago");
});

test("rows keep at most 32 records", () => {
  const seen = [];
  for (let i = 0; i < 40; i++) seen.push({ name: "client" + i, last_call: NOW - i * 1000 });
  seen.push({ name: "codex", last_call: NOW });
  const r = connect.rows(seen, NOW, "0.1.0", MAC);
  assert.equal(r.clients.find((c) => c.id === "codex").status, T.client_never, "the 41st record is dropped");
});

test("rows order by last call and match each client to its row", () => {
  const seen = [
    { name: "claude-code", last_call: NOW - 3 * 3600000 },
    { name: "Claude Code", last_call: NOW - 60000 },
    { name: "codex-mcp-client", last_call: NOW - 5 * 86400000 },
    { name: "claude-ai", last_call: NOW - 2 * 3600000 },
    { name: "zed", last_call: NOW - 1000 }
  ];
  const r = connect.rows(seen, NOW, "0.1.0", MAC);
  assert.equal(r.last.from, "Last call from zed", "a name no row matches still shows");
  const by = Object.fromEntries(r.clients.map((c) => [c.id, c]));
  assert.equal(by.claude_code.last, "Last call from Claude Code", "the newest matching record");
  assert.equal(by.claude_code.status, "Connected, last call 1 min ago");
  assert.equal(by.claude_desktop.last, "Last call from claude-ai");
  assert.equal(by.claude_desktop.status, "Connected, last call 2 h ago");
  assert.equal(by.codex.status, "Connected, last call 5 days ago");
  assert.equal(by.cursor.status, T.client_never);
  assert.equal(by.claude_desktop.note, T.desktop_note);
  // the hosted address of Claude Desktop says where it goes; no other entry carries a note
  assert.equal(by.claude_desktop.entries[1].note, T.desktop_hosted_note);
  for (const id of Object.keys(by)) for (const [i, e] of by[id].entries.entries()) if (!(id === "claude_desktop" && i === 1)) assert.ok(!e.note, id + " " + i);
});

test("a Claude Code name never lands on the Claude Desktop row", () => {
  const r = connect.rows([{ name: "claude-code-ai", last_call: NOW }], NOW, "0.1.0", MAC);
  const by = Object.fromEntries(r.clients.map((c) => [c.id, c]));
  assert.equal(by.claude_desktop.status, T.client_never);
  assert.notEqual(by.claude_code.status, T.client_never);
});

test("ago speaks in minutes, hours and days", () => {
  assert.equal(connect.ago(0), "less than 1 min");
  assert.equal(connect.ago(-5000), "less than 1 min");
  assert.equal(connect.ago(59 * 60000), "59 min");
  assert.equal(connect.ago(47 * 3600000), "47 h");
  assert.equal(connect.ago(48 * 3600000), "2 days");
});
