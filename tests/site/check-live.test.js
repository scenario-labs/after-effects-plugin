"use strict";
// tools/release/check-live.js, which .github/workflows/pages.yml runs after a
// deploy: the version Pages serves must become the one the run built. A local
// server stands in for GitHub Pages.

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { execFile } = require("node:child_process");

const FILE = path.resolve(__dirname, "..", "..", "tools", "release", "check-live.js");
const served = (version) => ({ status: 200, body: JSON.stringify({ version }) });

// Pages at <url>, giving these answers in order, then the last one for good.
async function pages(t, ...answers) {
  const paths = [];
  const server = http.createServer((request, response) => {
    const { status, body } = answers[Math.min(paths.length, answers.length - 1)];
    paths.push(new URL(request.url, "http://pages").pathname);
    response.writeHead(status).end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${server.address().port}/after-effects-plugin/`, paths };
}

function run(...args) {
  return new Promise((resolve) => {
    execFile(process.execPath, [FILE, ...args], (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
  });
}

test("the check passes when Pages serves the version the run built", async (t) => {
  const { url, paths } = await pages(t, served("0.2.1"));
  const { code, stdout } = await run(url, "0.2.1", "0", "0");
  assert.equal(code, 0);
  assert.match(stdout, /serves 0\.2\.1/);
  assert.deepEqual(paths, ["/after-effects-plugin/download/latest.json"]);
});

test("the check waits while Pages still serves the version before", async (t) => {
  const { url, paths } = await pages(t, served("0.2.0"), served("0.2.0"), served("0.2.1"));
  const { code } = await run(url, "0.2.1", "20", "0.01");
  assert.equal(code, 0);
  assert.equal(paths.length, 3);
});

test("the check fails when Pages keeps the version before, and says how to publish again", async (t) => {
  const { url, paths } = await pages(t, served("0.2.0"));
  const { code, stdout } = await run(url, "0.2.1", "0.2", "0.01");
  assert.equal(code, 1);
  assert.ok(paths.length > 1, "it read more than once");
  assert.match(stdout, /^::error::.*serves 0\.2\.0, not 0\.2\.1/m);
  assert.match(stdout, /gh workflow run pages\.yml --ref main/);
});

test("the check reads once more when the wait ends, however long the interval", async (t) => {
  const { url, paths } = await pages(t, served("0.2.0"), served("0.2.1"));
  assert.equal((await run(url, "0.2.1", "0.5", "30")).code, 0);
  assert.equal(paths.length, 2);
});

test("the check retries an answer it cannot read, and names it when it stays", async (t) => {
  const recovers = await pages(t, { status: 503, body: "" }, { status: 200, body: "<html>" }, served("0.2.1"));
  assert.equal((await run(recovers.url, "0.2.1", "20", "0.01")).code, 0);

  const missing = await pages(t, { status: 404, body: "" });
  const { code, stdout } = await run(missing.url, "0.2.1", "0", "0");
  assert.equal(code, 1);
  assert.match(stdout, /^::error::.*HTTP 404/m);
});

test("the check refuses a version that is not a release's", async (t) => {
  const { url, paths } = await pages(t, served(""));
  assert.equal((await run(url, "", "0", "0")).code, 2);
  assert.equal(paths.length, 0);
});
