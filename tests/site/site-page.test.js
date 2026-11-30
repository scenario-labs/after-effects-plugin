"use strict";
// The page published from site/ by .github/workflows/pages.yml to GitHub
// Pages, which after-effects.scenario.com serves through the Vercel project in
// tools/site_proxy/, as photoshop-plugin does. tools/site_check.py checks the
// files the page names and their sizes (installer/tests/test_site_check.py).

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..");
const SITE = path.join(ROOT, "site");
const PROXY = path.join(ROOT, "tools", "site_proxy");
const { stamp } = require("../../tools/release/stamp-site.js");
const page = () => fs.readFileSync(path.join(SITE, "index.html"), "utf8");

test("the site publishes to after-effects.scenario.com through the Vercel proxy, as photoshop-plugin does", () => {
  // GitHub Pages keeps no custom domain: it serves the site at its own
  // address, and the Vercel project on tools/site_proxy holds the domain and
  // forwards every path there, except the Web Analytics script it serves
  // itself. A domain on Pages would make it redirect the proxy's requests
  // back to the domain.
  assert.ok(!fs.existsSync(path.join(SITE, "CNAME")), "no CNAME in site/");
  const proxy = JSON.parse(fs.readFileSync(path.join(PROXY, "vercel.json"), "utf8"));
  assert.deepEqual(proxy.rewrites, [
    { source: "/handbook/page.js", destination: "https://after-effects.scenario.com/_vercel/insights/script.js" },
    { source: "/(.*)", destination: "https://scenario-labs.github.io/after-effects-plugin/$1" }
  ]);
  // Vercel serves any other file in that directory instead of forwarding its
  // path, so it holds the routing and the download-count middleware only.
  assert.deepEqual(fs.readdirSync(PROXY).filter((n) => n !== ".DS_Store").sort(), ["middleware.ts", "vercel.json"]);
  // Pages answers a folder without its final slash with a redirect to its
  // own address; the proxy adds the slash first for every folder the page
  // links to, so the reader stays on after-effects.scenario.com.
  const html = page();
  assert.match(html, /<title>[^<]+<\/title>/);
  assert.match(html, /<script defer src="\/handbook\/page\.js"><\/script>/);
  const folders = [...html.matchAll(/\b(?:src|href|poster)="([^":#?]+\/)(?:#[^"]*)?"/g)].map((m) => m[1]);
  assert.ok(folders.includes("handbook/"));
  for (const f of new Set(folders)) {
    const bare = `/${f.slice(0, -1)}`;
    assert.ok(proxy.redirects.some((r) => r.source === bare && r.destination === `${bare}/` && r.permanent), `${bare} redirects to ${bare}/`);
  }
  // The handbook is built at publish time, never committed.
  assert.ok(!fs.existsSync(path.join(SITE, "handbook")), "no handbook/ in site/");
});

test("the page names the build only through {{version}}, filled at publish time", () => {
  const html = page();
  assert.match(html, /<span class="chip version"[^>]*>\{\{version\}\}<\/span>/);
  assert.match(html, /Version \{\{version\}\}/);
  assert.doesNotMatch(html, /class="chip version"[^>]*>\d|Version \d+\.\d+\.\d+ ·/);
  assert.match(html, /releases\/tag\/after-effects-plugin-v\{\{version\}\}/);
  // In the repository, the switch is off; the stamp turns it on for a release.
  assert.match(html, /<html lang="en" data-released="false">/);
  const out = stamp(html, "0.9.0", "after-effects-plugin-v0.9.0");
  assert.match(out, /<span class="chip version"[^>]*>0\.9\.0<\/span>/);
  assert.match(out, /<html lang="en" data-released="true">/);
  assert.doesNotMatch(out, /\{\{/);
  // Before the first release: main's page, its version, the switch still off.
  assert.match(stamp(html, "0.1.0", "main"), /<html lang="en" data-released="false">/);
});

test("stamp-site refuses a page or a release it cannot fill exactly", () => {
  const html = '<html lang="en" data-released="false"><b>{{version}}</b> <a href="x/blob/{{ref}}/A.md">';
  assert.equal(stamp(html, "1.2.3", "main"), '<html lang="en" data-released="false"><b>1.2.3</b> <a href="x/blob/main/A.md">');
  assert.equal(stamp(html, "1.2.3", "after-effects-plugin-v1.2.3"), '<html lang="en" data-released="true"><b>1.2.3</b> <a href="x/blob/after-effects-plugin-v1.2.3/A.md">');
  assert.throws(() => stamp(html, "1.2", "main"), /Not a release version/);
  assert.throws(() => stamp(html, "1.2.3-dev", "main"), /Not a release version/);
  assert.throws(() => stamp(html, "1.2.3", "photoshop-plugin-v1.2.3"), /Not main or a release tag/);
  assert.throws(() => stamp(html, "1.2.3", "main; rm"), /Not main or a release tag/);
  assert.throws(() => stamp(html, "1.2.3", "after-effects-plugin-v1.2.4"), /is not the tag of 1\.2\.3/);
  assert.throws(() => stamp('<html lang="en" data-released="false"><b>0.8.0</b>', "1.2.3", "main"), /no \{\{version\}\}/);
  assert.throws(() => stamp("<html><b>{{version}}</b>", "1.2.3", "main"), /no <html data-released="false">/);
  assert.throws(() => stamp(html + "{{date}}", "1.2.3", "main"), /keeps \{\{date\}\}/);
});

test("every download link leads to the latest release through the proxy, and only after a release", () => {
  const html = page();
  const downloads = [...html.matchAll(/<a\b[^>]*href="\/download\/latest"[^>]*>/g)].map((m) => m[0]);
  assert.ok(downloads.length >= 3, "the header, the overview and Install link the download");
  for (const a of downloads) assert.match(a, /\sdata-release\b|<a class="btn-go" href/, a);
  const install = html.slice(html.indexOf('<section id="install"'), html.indexOf("<h4>You need</h4>"));
  assert.match(install, /<div class="cta" data-release>\s*<a class="btn-go" href="\/download\/latest">Download Scenario for After Effects \{\{version\}\}<\/a>/);
  assert.doesNotMatch(html, /href="#"/);
  // The middleware answers /download/latest with the latest package.
  assert.match(fs.readFileSync(path.join(PROXY, "middleware.ts"), "utf8"), /\/download\/latest/);
});
