"use strict";
// The certificate rules of build.py --check (Security 8), run on a small copy of the panel in a temporary folder:
// every https.request or https.get call gives rejectUnauthorized: true in its own options object, and no file under
// panel/, tests included, turns the certificate check off. The texts that turn it off are written in two parts here
// so this file passes the rule it tests.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const PANEL = path.join(__dirname, "..");
const ROOT = path.join(PANEL, "..");
const OFF_FALSE = "rejectUnauthorized" + ": false";
const OFF_ENV = "NODE_TLS_" + "REJECT_UNAUTHORIZED";

// A panel holding build.py, its shared copies and the given files; returns { code, err } of build.py --check.
function check(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "scn-build-tls-"));
  const panel = path.join(root, "panel");
  fs.mkdirSync(path.join(root, "shared"), { recursive: true });
  fs.mkdirSync(path.join(panel, "shared"), { recursive: true });
  fs.copyFileSync(path.join(PANEL, "build.py"), path.join(panel, "build.py"));
  for (const name of ["models.json", "scenario-api.json"]) {
    fs.copyFileSync(path.join(ROOT, "shared", name), path.join(root, "shared", name));
    fs.copyFileSync(path.join(ROOT, "shared", name), path.join(panel, "shared", name));
  }
  fs.copyFileSync(path.join(PANEL, "shared", "version.json"), path.join(panel, "shared", "version.json"));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(panel, name)), { recursive: true });
    fs.writeFileSync(path.join(panel, name), text);
  }
  const r = spawnSync("python3", [path.join(panel, "build.py"), "--check"], { encoding: "utf8" });
  return { code: r.status, err: r.stderr };
}

test("the panel as it is passes the certificate rules", () => {
  const r = spawnSync("python3", [path.join(PANEL, "build.py"), "--check"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});

test("an https request whose options set rejectUnauthorized: true passes, braces inside strings and nested objects included", () => {
  const r = check({
    "adapter.js": 'var a = https.request({ hostname: "x", headers: { A: "}" }, agent: false, rejectUnauthorized: true }, function () {});\n' +
      'var b = https.get({ hostname: "y",\n  rejectUnauthorized: true\n}, function () {});\n'
  });
  assert.equal(r.code, 0, r.err);
});

test("an https.request without rejectUnauthorized fails the check, with the file and line", () => {
  const r = check({ "adapter.js": '\nvar a = https.request({ hostname: "x", agent: false }, function () {});\n' });
  assert.equal(r.code, 1);
  assert.match(r.err, /adapter\.js:2: an https call sets rejectUnauthorized: true/);
});

test("rejectUnauthorized: true inside a nested object or after the options object fails the check: only the request's own options count", () => {
  for (const text of [
    'var a = https.request({ hostname: "x", agent: { rejectUnauthorized: true } }, function () {});\n',
    'var a = https.request({ hostname: "x" }, { rejectUnauthorized: true });\n'
  ]) {
    const r = check({ "adapter.js": text });
    assert.equal(r.code, 1, text);
    assert.match(r.err, /adapter\.js:1: an https call sets rejectUnauthorized: true/, text);
  }
});

test("an https.get whose options are a variable fails the check: the option must be visible in the call", () => {
  const r = check({ "core/net.js": "var o = {};\nhttps.get(o, function () {});\n" });
  assert.equal(r.code, 1);
  assert.match(r.err, /core\/net\.js:2: an https call takes its options as an object written in the call/);
});

test("turning the certificate check off anywhere under panel/, tests and data included, fails the check", () => {
  for (const [name, text] of [
    ["adapter.js", 'var a = https.request({ hostname: "x", rejectUnauthorized: true }, f);\nvar b = { ' + OFF_FALSE + " };\n"],
    ["test/some.test.js", "opts." + OFF_FALSE.replace(":", " =") + ";\nconst o = { " + OFF_FALSE + " };\n"],
    ["test/env.test.js", "process.env." + OFF_ENV + ' = "0";\n'],
    ["shared/extra.json", '{ "' + OFF_ENV + '": "0" }\n'],
    ["index.html", "<!-- " + OFF_ENV + " -->\n"]
  ]) {
    const r = check({ [name]: text });
    assert.equal(r.code, 1, name);
    assert.match(r.err, new RegExp(name.replace(/[.]/g, "\\.") + ":\\d+: nothing turns the certificate check off"), name);
  }
});
