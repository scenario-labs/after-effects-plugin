"use strict";
// Result downloads (SPEC 5.5, 8): https only, from the build-time hosts only,
// a fresh link per attempt, at most one same-host redirect, no credential
// header, a size cap while streaming, the first bytes must be a file of the
// job's kind, the local name <YYYY-MM-DD>-<kind>-<tail6>.<ext> with -2, -3 on
// a name taken, never replacing a file, a partial file removed on failure.
//
// The redirect, header and streaming rules are carried out by the Node
// adapter's download function (not written yet); these tests check that
// download.js asks for them, and the fake adapter honours them as asked.
process.env.TZ = "UTC";

const test = require("node:test");
const assert = require("node:assert/strict");
const download = require("../core/download.js");
const ledger = require("../core/jobs/ledger.js");
const { createClock, createScenario, createFiles, createNet, HEAD, fileOf, offline, START } = require("./helpers/fakes-jobs.js");

const CDN = "https://cdn.cloud.scenario.com/a/b.png?Signature=abc&Key-Pair-Id=x";

function setup(o = {}) {
  const clock = createClock(o.start || START);
  const scenario = createScenario();
  const files = createFiles();
  const net = createNet(files);
  const sleeps = [];
  const d = download.createDownloader({ client: scenario.client, net: net.net, fs: files.fs, path: files.path, now: clock.now, sleep: async (ms) => sleeps.push(ms), importsDir: "/plugin/imports", origins: o.origins });
  scenario.assets.set("asset_res1", CDN);
  return { clock, scenario, files, net, sleeps, d };
}

const parts = (s) => [...s.files.files.keys()].filter((k) => k.endsWith(".part"));

test("only https links on the build-time hosts are allowed", () => {
  const s = setup();
  assert.equal(s.d.allowed("https://cdn.cloud.scenario.com/x.png"), true);
  assert.equal(s.d.allowed("https://CDN.cloud.scenario.com/x.png"), true, "host case does not matter");
  assert.equal(s.d.allowed("https://cdn.cloud.scenario.com"), true);
  for (const bad of [
    "http://cdn.cloud.scenario.com/x.png",
    "https://cdn.cloud.scenario.com.evil.example/x.png",
    "https://evil.example/cdn.cloud.scenario.com/x.png",
    "https://user:pw@cdn.cloud.scenario.com/x.png",
    "https://cdn.cloud.scenario.com@evil.example/x.png",
    "https://cdn.cloud.scenario.com:8443/x.png",
    "https://cdn.cloud.scenario.com\\@evil.example/x.png",
    "https://api.cloud.scenario.com/v1/assets/x",
    "file:///etc/passwd",
    "data:image/png;base64,AAAA",
    "//cdn.cloud.scenario.com/x.png",
    " https://cdn.cloud.scenario.com/x.png",
    "",
    null
  ]) {
    assert.equal(s.d.allowed(bad), false, String(bad));
  }
});

test("a download asks the adapter for the build-time hosts, one redirect at most, the size cap of its kind, the first 32 bytes, and no header at all", async () => {
  const s = setup();
  s.net.answers.push({ bytes: fileOf(HEAD.png(), 4096) });
  await s.d.download({ kind: "image" }, "asset_res1", "/proj");
  const opts = s.net.calls[0].opts;
  assert.deepEqual(opts.origins, ["https://cdn.cloud.scenario.com"]);
  assert.equal(opts.maxRedirects, 1);
  assert.equal(opts.maxBytes, 200000000);
  assert.equal(opts.headBytes, 32);
  assert.equal(opts.headers, undefined);
  assert.equal(JSON.stringify(opts).toLowerCase().includes("authorization"), false);
  assert.equal(s.net.calls[0].url, CDN);
  s.net.answers.splice(0, 1, { bytes: fileOf(HEAD.mp4(), 4096) });
  await s.d.download({ kind: "video" }, "asset_res1", "/proj");
  assert.equal(s.net.calls[1].opts.maxBytes, 4000000000);
});

test("the result is written beside the saved project under Scenario/<kind>/<YYYYMMDD>/ with the local name", async () => {
  const s = setup();
  s.net.answers.push({ bytes: fileOf(HEAD.png(), 4096) });
  const got = await s.d.download({ kind: "image" }, "asset_res1", "/Users/test/Projects");
  assert.deepEqual(got, { path: "/Users/test/Projects/Scenario/image/20261126/2026-11-26-image-etres1.png", ext: "png", bytes: 4096, in_project: true });
  assert.deepEqual(parts(s), [], "no part file left");
  assert.equal(ledger.safeFile(got.path, "/plugin/imports"), true, "the ledger trusts the path again after a restart");
});

test("an unsaved project's result goes to the plugin's imports folder", async () => {
  const s = setup();
  s.net.answers.push({ bytes: fileOf(HEAD.mp4(), 4096) });
  const got = await s.d.download({ kind: "video" }, "asset_res1", null);
  assert.deepEqual(got, { path: "/plugin/imports/2026-11-26-video-etres1.mp4", ext: "mp4", bytes: 4096, in_project: false });
  assert.equal(ledger.safeFile(got.path, "/plugin/imports"), true);
});

test("a project folder that is a symbolic link at any step is refused and the imports folder is used", async () => {
  for (const link of ["/Users/test/Projects/Scenario", "/Users/test/Projects/Scenario/image", "/Users/test/Projects/Scenario/image/20261126"]) {
    const s = setup();
    s.files.links.add(link);
    s.net.answers.push({ bytes: fileOf(HEAD.png()) });
    const got = await s.d.download({ kind: "image" }, "asset_res1", "/Users/test/Projects");
    assert.equal(got.in_project, false, link);
    assert.equal(got.path, "/plugin/imports/2026-11-26-image-etres1.png");
  }
});

test("the date in the name and folder is the day of the download", async () => {
  const s = setup({ start: Date.parse("2027-01-05T23:59:59.000Z") });
  s.net.answers.push({ bytes: fileOf(HEAD.jpg()) });
  const got = await s.d.download({ kind: "image" }, "asset_res1", "/p");
  assert.equal(got.path, "/p/Scenario/image/20270105/2027-01-05-image-etres1.jpg");
});

test("the extension comes from the first bytes, never from the link", async () => {
  const cases = [
    ["image", HEAD.png(), "png"],
    ["image", HEAD.jpg(), "jpg"],
    ["image", HEAD.webp(), "webp"],
    ["video", HEAD.mp4(), "mp4"],
    ["video", HEAD.mov(), "mov"]
  ];
  for (const [kind, head, ext] of cases) {
    const s = setup();
    s.scenario.assets.set("asset_res1", "https://cdn.cloud.scenario.com/x.exe");
    s.net.answers.push({ bytes: fileOf(head) });
    const got = await s.d.download({ kind }, "asset_res1", null);
    assert.equal(got.ext, ext);
    assert.ok(got.path.endsWith("." + ext));
  }
});

test("a name already taken gets -2, then -3; no file is ever replaced", async () => {
  const s = setup();
  const first = "/plugin/imports/2026-11-26-image-etres1.png";
  const second = "/plugin/imports/2026-11-26-image-etres1-2.png";
  const keep1 = fileOf(HEAD.png(), 10);
  const keep2 = fileOf(HEAD.png(), 11);
  s.files.files.set(first, keep1);
  s.files.files.set(second, keep2);
  s.net.answers.push({ bytes: fileOf(HEAD.png(), 12) });
  const got = await s.d.download({ kind: "image" }, "asset_res1", null);
  assert.equal(got.path, "/plugin/imports/2026-11-26-image-etres1-3.png");
  assert.equal(s.files.files.get(first), keep1);
  assert.equal(s.files.files.get(second), keep2);
});

test("a file of the wrong kind stops the download at its first bytes, is not retried, and leaves no part file", async () => {
  for (const onRefuse of ["throw", "return"]) {
    const s = setup();
    s.net.answers.push({ bytes: fileOf(HEAD.png()), onRefuse });
    await assert.rejects(s.d.download({ kind: "video" }, "asset_res1", null), (e) => e.type === "KindMismatch" && e.final === true, onRefuse);
    assert.equal(s.net.calls.length, 1, "not retried: " + onRefuse);
    assert.deepEqual(parts(s), []);
  }
});

test("an HTML page, a file too short to know, or an AVIF or HEIC image is never taken for a video", async () => {
  for (const bytes of [fileOf(HEAD.html()), Uint8Array.from([0x89, 0x50, 0x4e]), fileOf(HEAD.avif()), fileOf(HEAD.heic())]) {
    const s = setup();
    s.net.answers.push({ bytes });
    await assert.rejects(s.d.download({ kind: "video" }, "asset_res1", null), (e) => e.type === "KindMismatch");
  }
  assert.equal(download.sniff(fileOf(HEAD.avif())), null);
  assert.equal(download.sniff(fileOf(HEAD.heic())), null);
});

test("a file over the size cap stops while streaming, is not retried, and leaves no part file", async () => {
  const s = setup();
  const d = download.createDownloader({ client: s.scenario.client, net: s.net.net, fs: s.files.fs, path: s.files.path, now: s.clock.now, sleep: async () => {}, importsDir: "/plugin/imports" });
  s.net.answers.push({ bytes: fileOf(HEAD.png(), 300), chunk: 64 });
  const realCap = s.net.net.download;
  s.net.net.download = (url, part, opts) => realCap(url, part, { ...opts, maxBytes: 200 });
  await assert.rejects(d.download({ kind: "image" }, "asset_res1", null), (e) => e.tooLarge === true);
  assert.equal(s.net.calls.length, 1);
  assert.deepEqual(parts(s), []);
});

test("a dropped connection is tried three times with a fresh link each time, waiting 1 s then 3 s, and every part file is removed", async () => {
  const s = setup();
  // each read of the asset record gives another signed link: each attempt must use the one just read
  let reads = 0;
  s.scenario.assets.set("asset_res1", () => CDN + "&n=" + ++reads);
  s.net.answers.push({ bytes: fileOf(HEAD.png(), 4096), chunk: 512, cutAt: 1024 });
  const attempts = [];
  await assert.rejects(
    s.d.download({ kind: "image" }, "asset_res1", null, (n) => attempts.push(n)),
    (e) => e.downloadFailed === true && e.message === "Download stopped after 3 attempts."
  );
  assert.deepEqual(attempts, [1, 2, 3]);
  assert.deepEqual(s.sleeps, [1000, 3000]);
  assert.equal(s.scenario.calls.filter((c) => c.path === "/assets/asset_res1").length, 3);
  assert.deepEqual(s.net.calls.map((c) => c.url), [CDN + "&n=1", CDN + "&n=2", CDN + "&n=3"]);
  assert.deepEqual(parts(s), []);
  assert.equal(s.files.log.filter((l) => l[0] === "remove").length, 3);
});

test("a download that works on the second attempt keeps one file", async () => {
  const s = setup();
  s.net.answers.push({ error: new Error("reset") }, { bytes: fileOf(HEAD.png()) });
  const got = await s.d.download({ kind: "image" }, "asset_res1", null);
  assert.equal(got.path, "/plugin/imports/2026-11-26-image-etres1.png");
  assert.equal([...s.files.files.keys()].length, 1);
});

test("an empty download is a failure, never a file", async () => {
  const s = setup();
  s.net.answers.push((url, part, opts) => {
    opts.onHead(HEAD.png());
    return { bytes: 0 };
  });
  await assert.rejects(s.d.download({ kind: "image" }, "asset_res1", null), (e) => e.downloadFailed === true);
  assert.equal([...s.files.files.keys()].filter((k) => !k.endsWith(".part")).length, 0);
});

test("a link on another host stops at once: nothing is fetched and nothing is retried", async () => {
  const s = setup();
  s.scenario.assets.set("asset_res1", "https://evil.example/x.png");
  await assert.rejects(s.d.download({ kind: "image" }, "asset_res1", null), (e) => e.type === "ResultUnreachable");
  assert.equal(s.net.calls.length, 0);
  assert.equal(s.scenario.calls.length, 1);
  s.scenario.assets.set("asset_res1", "http://cdn.cloud.scenario.com/x.png");
  await assert.rejects(s.d.download({ kind: "image" }, "asset_res1", null), (e) => e.type === "ResultUnreachable");
});

test("a result gone from Scenario stops at once", async () => {
  const s = setup();
  await assert.rejects(s.d.download({ kind: "image" }, "asset_gone1", null), (e) => e.type === "ResultExpired");
  assert.equal(s.scenario.calls.length, 1);
});

test("no connection to Scenario for the asset record is retried like a dropped download", async () => {
  const s = setup();
  s.scenario.assets.set("asset_res1", () => {
    throw offline();
  });
  await assert.rejects(s.d.download({ kind: "image" }, "asset_res1", null), (e) => e.downloadFailed === true && e.cause_type === "Offline");
  assert.equal(s.scenario.calls.length, 3);
});

test("the local name keeps only letters and digits of the id's tail: no ;, $( ), space, dot, slash or other script", () => {
  const hostile = ["asset_; rm -rf ~", "asset_$(touch x)", "asset_../../etc/passwd", "asset_a/b\\c", "asset_été😀", "asset_ spaced out ", "asset_...", ";;$()", "\u0000\n"];
  for (const id of hostile) {
    const name = download.localName("2026-11-26", "image", id, "png", 1);
    assert.match(name, /^2026-11-26-image-[A-Za-z0-9]{1,6}\.png$/, id);
  }
  assert.equal(download.tail6("asset_; rm -rf ~"), "etrmrf");
  assert.equal(download.tail6("asset_$(touch x)"), "touchx");
  assert.equal(download.tail6("asset_../../etc/passwd"), "passwd");
  assert.equal(download.tail6(";;$()"), "result", "an id with nothing usable still gives a safe name");
  assert.equal(download.localName("2026-11-26", "video", "asset_abcdefgh", "mov", 3), "2026-11-26-video-cdefgh-3.mov");
});

test("a hostile asset id never reaches a file name or a request: it is refused before anything is fetched", async () => {
  const s = setup();
  await assert.rejects(s.d.download({ kind: "image" }, "asset_../../x", null), (e) => e.downloadFailed === true);
  assert.equal(s.scenario.calls.length, 0);
  assert.equal(s.net.calls.length, 0);
});

test("the part file is named in the target folder with the tail and the time, so no later download reuses it", async () => {
  const s = setup();
  s.net.answers.push({ bytes: fileOf(HEAD.png()) });
  await s.d.download({ kind: "image" }, "asset_res1", "/p");
  assert.equal(s.net.calls[0].part, "/p/Scenario/image/20261126/.scenario-etres1-" + START + "-1.part");
});

test("two downloads of ids with the same tail in the same millisecond get two partial files", async () => {
  const s = setup();
  s.scenario.assets.set("asset_zzetres1", CDN);
  s.net.answers.push({ bytes: fileOf(HEAD.png()) });
  await Promise.all([s.d.download({ kind: "image" }, "asset_res1", "/p"), s.d.download({ kind: "image" }, "asset_zzetres1", "/p")]);
  assert.equal(s.net.calls.length, 2);
  assert.notEqual(s.net.calls[0].part, s.net.calls[1].part);
});
