"use strict";
// What happens after a paid request was answered (SPEC 5.4, 5.5): polling
// with its pace and bounds, the charge, the download, placing, failures,
// sign-out. The runner never sends a paid request: every test here checks
// that Scenario saw no POST at all.
process.env.TZ = "UTC";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createJobsWorld, jobBody, fileOf, HEAD, offline, scenarioError, flush, PROMPT, OTHER_KEY_HASH, KEY_HASH, START } = require("./helpers/fakes-jobs.js");
const errorsMod = require("../core/scenario/errors.js");
const texts = require("../core/texts.js");

const CDN = "https://cdn.cloud.scenario.com/result.png?Signature=abc";

function world(opts) {
  const w = createJobsWorld(opts);
  w.states = [];
  return w;
}

function follow(w, id) {
  const seen = [];
  w.ledger.onChange((r) => {
    if (r.local_id === id && seen[seen.length - 1] !== r.state) seen.push(r.state);
  });
  return seen;
}

function succeedWith(w, jobId = "job_one", o = {}) {
  w.scenario.setJob(jobId, jobBody({ jobId, status: "in-progress", progress: 0.4 }), jobBody({ jobId, status: "success", cuCost: o.cuCost === undefined ? 12 : o.cuCost, assetIds: ["asset_res1"] }));
  w.scenario.assets.set("asset_res1", CDN);
  w.net.answers.push({ bytes: fileOf(HEAD.png(), 2048) });
}

test("a job goes from queued to placed: polled, charged as Scenario recorded, downloaded, placed once, and nothing is ever posted", async () => {
  const w = world();
  succeedWith(w);
  const rec = await w.paid();
  w.prompts.set(rec.local_id, PROMPT);
  const seen = follow(w, rec.local_id);
  await w.runner.track(rec.local_id);
  assert.equal(w.ledger.get(rec.local_id).state, "generating");
  assert.equal(w.ledger.get(rec.local_id).progress, 0.4);
  await w.clock.advance(2000);
  const done = w.ledger.get(rec.local_id);
  assert.deepEqual(seen, ["generating", "succeeded", "downloading", "ready", "applying", "applied"]);
  assert.equal(done.state, "applied");
  assert.equal(done.cu_charged, "12");
  assert.equal(done.refunded, false);
  assert.equal(done.outputs[0].path, "/Users/test/Projects/Scenario/image/20261126/2026-11-26-image-etres1.png");
  assert.equal(done.in_project_folder, true);
  assert.equal(w.host.placed().length, 1);
  const tag = w.host.placed()[0].args.tag;
  assert.equal(tag.assetId, "asset_res1");
  assert.equal(tag.jobId, "job_one");
  assert.equal(tag.cuQuoted, "12");
  assert.equal(tag.cuCharged, "12");
  assert.equal(tag.prompt, PROMPT);
  assert.equal(tag.origin, "person");
  assert.equal(JSON.stringify(tag).includes("/Users/"), false, "no local path in the tag (SPEC 7)");
  assert.equal(JSON.stringify(tag).includes("https://"), false, "no signed link in the tag");
  assert.equal(w.scenario.posts().length, 0, "the runner never posts");
  assert.equal(JSON.stringify(w.ledger.all()).includes("Signature="), false, "the signed link is never stored");
  assert.equal(JSON.stringify(w.ledger.all()).includes(PROMPT), false, "the prompt is only in the tag, never in the ledger");
});

test("polling waits 2 s between reads for the first minute after the claim, 5 s until ten minutes, then 15 s, and 15 s while offline (SPEC 5.4)", async () => {
  const w = world();
  w.scenario.setJob("job_one", offline(), jobBody({ jobId: "job_one", status: "queued" }));
  const rec = await w.paid();
  await w.runner.track(rec.local_id);
  assert.deepEqual(w.clock.pending(), [15000], "offline: one try 15 s later");
  await w.clock.advance(15000);
  assert.deepEqual(w.clock.pending(), [2000]);
  await w.clock.advance(60000 - 15000 - 2000);
  assert.deepEqual(w.clock.pending(), [2000], "inside the first minute: still 2 s");
  let before = w.clock.scheduled.length;
  await w.clock.advance(4000);
  assert.deepEqual(w.clock.pending(), [5000], "after one minute: 5 s");
  before = w.clock.scheduled.length;
  await w.clock.advance(600000 - 60000 - 10000);
  assert.ok(w.clock.scheduled.slice(before).every((ms) => ms === 5000), "between one and ten minutes: 5 s, never another pace");
  await w.clock.advance(20000);
  assert.deepEqual(w.clock.pending(), [15000], "after ten minutes: 15 s");
  before = w.clock.scheduled.length;
  await w.clock.advance(60 * 60 * 1000);
  assert.ok(w.clock.scheduled.slice(before).every((ms) => ms === 15000), "never faster than 15 s, never slower");
  assert.ok(w.clock.scheduled.length - before >= 230, "a job that never ends is read for as long as the panel is open: no time limit of the panel's own (SPEC 5.4 names none)");
  assert.equal(w.ledger.get(rec.local_id).state, "queued", "a job that stays queued is never given up or written off");
  assert.equal(w.clock.pending().length, 1, "exactly one timer per job");
  assert.equal(w.scenario.posts().length, 0);
});

test("a read that fails for another reason (a 5xx, a rate limit) keeps polling at the normal pace", async () => {
  const w = world();
  w.scenario.setJob("job_one", scenarioError(503, "busy"), new errorsMod.ScenarioError("RateLimited", "wait", { status: 429 }), jobBody({ jobId: "job_one", status: "queued" }));
  const rec = await w.paid();
  await w.runner.track(rec.local_id);
  assert.deepEqual(w.clock.pending(), [2000]);
  await w.clock.advance(2000);
  assert.deepEqual(w.clock.pending(), [2000]);
  await w.clock.advance(2000);
  assert.equal(w.ledger.get(rec.local_id).state, "queued");
});

test("a failed job is refunded and says Scenario's reason; nothing is downloaded or placed", async () => {
  const w = world();
  w.scenario.setJob("job_one", jobBody({ jobId: "job_one", status: "failure", cuCost: 12, error: "The model could not\nfinish." }));
  const rec = await w.paid();
  await w.runner.track(rec.local_id);
  const r = w.ledger.get(rec.local_id);
  assert.equal(r.state, "failed");
  assert.equal(r.cu_charged, "0");
  assert.equal(r.refunded, true);
  assert.equal(r.error, "The model could not finish.");
  assert.ok(r.finished_at);
  assert.equal(w.net.calls.length, 0);
  assert.equal(w.host.placed().length, 0);
  assert.deepEqual(w.errors, ["JobFailed"]);
  assert.equal(w.clock.pending().length, 0, "polling stops");
});

test("a failed job that carries no refund is charged its record", async () => {
  const w = world();
  w.scenario.setJob("job_one", jobBody({ jobId: "job_one", status: "failure", cuCost: 12, disableRefund: true }));
  const rec = await w.paid();
  await w.runner.track(rec.local_id);
  const r = w.ledger.get(rec.local_id);
  assert.equal(r.cu_charged, "12");
  assert.equal(r.no_refund, true);
  assert.equal(r.refunded, false);
});

test("a job canceled on Scenario reads as failed, with Scenario's word, and is refunded", async () => {
  const w = world();
  w.scenario.setJob("job_one", jobBody({ jobId: "job_one", status: "canceled", cuCost: 12 }));
  const rec = await w.paid();
  await w.runner.track(rec.local_id);
  const r = w.ledger.get(rec.local_id);
  assert.equal(r.state, "failed");
  assert.equal(r.error, "Canceled on Scenario.");
  assert.equal(r.cu_charged, "0");
});

test("a job that succeeds with no result is failed, keeps its charge, and is not downloaded", async () => {
  const w = world();
  w.scenario.setJob("job_one", jobBody({ jobId: "job_one", status: "success", cuCost: 12, assetIds: [] }));
  const rec = await w.paid();
  await w.runner.track(rec.local_id);
  const r = w.ledger.get(rec.local_id);
  assert.equal(r.state, "failed");
  assert.equal(r.cu_charged, "12");
  assert.equal(r.error, "Scenario finished the job without a result.");
});

test("a job Scenario does not list for this key becomes Unknown, keeping its job id", async () => {
  const w = world();
  const rec = await w.paid({ job_id: "job_missing" });
  await w.runner.track(rec.local_id);
  const r = w.ledger.get(rec.local_id);
  assert.equal(r.state, "uncertain");
  assert.equal(r.job_id, "job_missing");
  assert.equal(r.cu_charged, undefined, "no charge made up");
});

test("a refused key stops polling, marks the row and tells the account; the next resume continues it and clears the mark", async () => {
  const w = world();
  w.scenario.setJob("job_one", new errorsMod.ScenarioError("Unauthorized", "no", { status: 401 }), jobBody({ jobId: "job_one", status: "success", assetIds: ["asset_res1"] }));
  w.scenario.assets.set("asset_res1", CDN);
  w.net.answers.push({ bytes: fileOf(HEAD.png()) });
  const rec = await w.paid();
  await w.runner.track(rec.local_id);
  assert.equal(w.ledger.get(rec.local_id).state, "queued");
  assert.equal(w.ledger.get(rec.local_id).key_refused, true, "the row says the key was refused");
  assert.equal(w.keyRefused, 1, "the account is told");
  assert.equal(w.clock.pending().length, 0, "polling stops");
  w.runner.resume();
  await flush();
  assert.equal(w.ledger.get(rec.local_id).state, "applied");
  assert.equal(w.ledger.get(rec.local_id).key_refused, false);
});

test("sign-out during a job: polling stops, the row stays, and it continues at the next sign-in with the same key only", async () => {
  const w = world();
  w.scenario.setJob("job_one", jobBody({ jobId: "job_one", status: "in-progress" }), jobBody({ jobId: "job_one", status: "success", assetIds: ["asset_res1"] }));
  w.scenario.assets.set("asset_res1", CDN);
  w.net.answers.push({ bytes: fileOf(HEAD.png()) });
  const rec = await w.paid();
  await w.runner.track(rec.local_id);
  // Sign-out: the controller signs the runner out and the account is gone.
  await w.runner.signOut();
  w.acc.key_hash = null;
  const reads = w.scenario.calls.length;
  await w.clock.advance(60000);
  assert.equal(w.scenario.calls.length, reads, "no read while signed out");
  assert.equal(w.ledger.get(rec.local_id).state, "generating");
  // Another key signs in: the row is not theirs.
  w.acc.key_hash = OTHER_KEY_HASH;
  w.runner.resume();
  await w.clock.advance(60000);
  assert.equal(w.scenario.calls.length, reads, "another key never reads this job");
  // The same key again: it continues, and waits for Place: the job lived through a sign-out.
  w.acc.key_hash = KEY_HASH;
  w.runner.resume();
  await flush();
  assert.equal(w.ledger.get(rec.local_id).state, "ready");
  assert.equal(w.host.placed().length, 0, "never placed by itself after the sign-out");
  await w.runner.place(rec.local_id, false);
  assert.equal(w.ledger.get(rec.local_id).state, "applied");
  assert.equal(w.host.placed().length, 1);
  assert.equal(w.scenario.posts().length, 0);
});

test("a poll whose answer arrives after stop() schedules nothing", async () => {
  const w = world();
  let release;
  w.scenario.setJob("job_one", () => {
    throw offline();
  });
  const rec = await w.paid();
  const slow = new Promise((r) => (release = r));
  const orig = w.scenario.client.request;
  w.scenario.client.request = async (...a) => {
    await slow;
    return orig(...a);
  };
  const p = w.runner.track(rec.local_id);
  w.runner.stop();
  release();
  await p;
  assert.equal(w.clock.pending().length, 0);
});

test("two calls to follow the same job read it once at a time", async () => {
  const w = world();
  w.scenario.setJob("job_one", jobBody({ jobId: "job_one", status: "queued" }));
  const rec = await w.paid();
  await Promise.all([w.runner.track(rec.local_id), w.runner.track(rec.local_id), w.runner.track(rec.local_id)]);
  assert.equal(w.scenario.calls.filter((c) => c.path === "/jobs/job_one").length, 1);
  assert.equal(w.clock.pending().length, 1);
});

test("a row for another key, or one without a job id, is never polled", async () => {
  const w = world();
  const mineless = await w.paid({ fields: { key_hash: OTHER_KEY_HASH } });
  await w.runner.track(mineless.local_id);
  const unsent = await w.paid({ job_id: null });
  await w.runner.track(unsent.local_id);
  assert.equal(w.scenario.calls.length, 0);
});

// ---- download and placing

test("a result gone from Scenario gives download_failed with the plain words, then Dismiss makes it failed and keeps the charge", async () => {
  const w = world();
  w.scenario.setJob("job_one", jobBody({ jobId: "job_one", status: "success", assetIds: ["asset_gone1"] }));
  const rec = await w.paid();
  await w.runner.track(rec.local_id);
  let r = w.ledger.get(rec.local_id);
  assert.equal(r.state, "download_failed");
  assert.equal(r.error, "The result is no longer on Scenario.");
  assert.equal(r.download_final, true);
  assert.equal(r.cu_charged, "12");
  await w.runner.dismiss(rec.local_id);
  r = w.ledger.get(rec.local_id);
  assert.equal(r.state, "failed");
  assert.equal(r.cu_charged, "12", "dismissing never changes the charge");
});

test("a result link on another host stops at once without fetching it", async () => {
  const w = world();
  w.scenario.setJob("job_one", jobBody({ jobId: "job_one", status: "success", assetIds: ["asset_res1"] }));
  w.scenario.assets.set("asset_res1", "https://evil.example/result.png");
  const rec = await w.paid();
  await w.runner.track(rec.local_id);
  const r = w.ledger.get(rec.local_id);
  assert.equal(r.state, "download_failed");
  assert.equal(r.error, "Stored on a host this plugin can't reach.");
  assert.equal(r.download_final, true);
  assert.equal(w.net.calls.length, 0);
});

test("a download that fails three times can be resumed by the person, with a fresh link, and then places", async () => {
  const w = world();
  w.scenario.setJob("job_one", jobBody({ jobId: "job_one", status: "success", assetIds: ["asset_res1"] }));
  w.scenario.assets.set("asset_res1", CDN);
  w.net.answers.push({ error: new Error("reset") }, { error: new Error("reset") }, { error: new Error("reset") }, { bytes: fileOf(HEAD.png()) });
  const rec = await w.paid();
  await w.runner.track(rec.local_id);
  let r = w.ledger.get(rec.local_id);
  assert.equal(r.state, "download_failed");
  assert.equal(r.error, "Download stopped after 3 attempts.");
  assert.equal(r.download_final, false);
  assert.deepEqual(w.sleeps, [1000, 3000]);
  await w.runner.dismiss(rec.local_id);
  assert.equal(w.ledger.get(rec.local_id).state, "download_failed", "Dismiss is only for a result that is gone");
  await w.runner.resumeDownload(rec.local_id);
  r = w.ledger.get(rec.local_id);
  assert.equal(r.state, "applied");
  assert.equal(w.scenario.calls.filter((c) => c.path === "/assets/asset_res1").length, 4, "a fresh link per attempt");
});

test("place receives the row's target token, comp id, layer id and mode, as held at the click", async () => {
  const w = world();
  succeedWith(w);
  w.scenario.setJob("job_one", jobBody({ jobId: "job_one", status: "success", assetIds: ["asset_res1"] }));
  const rec = await w.paid({ fields: { target_token: "tok_held_at_click", comp_id: 3, layer_id: 7, mode: "replace" } });
  await w.runner.track(rec.local_id);
  assert.equal(w.ledger.get(rec.local_id).state, "applied");
  assert.equal(w.host.placed().length, 1);
  const args = w.host.placed()[0].args;
  assert.equal(args.token, "tok_held_at_click");
  assert.equal(args.comp_id, 3);
  assert.equal(args.layer_id, 7);
  assert.equal(args.mode, "replace");
  assert.equal(args.here, false);
  assert.equal(args.project_path, "/Users/test/Projects/spot.aep");
});

test("After Effects being busy does not fail a placement: the row waits and places when it is free", async () => {
  const w = world();
  succeedWith(w);
  w.host.answers.place.push({ ok: false, error: { type: "AfterEffectsBusy", message: "busy" } }, { ok: true, result: { comp_id: 1, layer_id: 8 } });
  const rec = await w.paid();
  w.scenario.setJob("job_one", jobBody({ jobId: "job_one", status: "success", assetIds: ["asset_res1"] }));
  await w.runner.track(rec.local_id);
  assert.equal(w.ledger.get(rec.local_id).state, "applying");
  assert.equal(w.ledger.get(rec.local_id).waiting_for_host, true);
  await w.clock.advance(2000);
  assert.equal(w.ledger.get(rec.local_id).state, "applied");
  assert.equal(w.host.placed().length, 2);
});

test("a placement After Effects has not answered after 5 s says it waits for After Effects, keeps waiting, and places once", async () => {
  const w = world();
  succeedWith(w);
  let answer;
  w.host.answers.place.push(() => new Promise((r) => (answer = r)));
  w.scenario.setJob("job_one", jobBody({ jobId: "job_one", status: "success", assetIds: ["asset_res1"] }));
  const rec = await w.paid();
  const done = w.runner.track(rec.local_id);
  await flush();
  assert.equal(w.ledger.get(rec.local_id).state, "applying");
  assert.equal(w.ledger.get(rec.local_id).waiting_for_host, false);
  await w.clock.advance(4999);
  assert.equal(w.ledger.get(rec.local_id).waiting_for_host, false);
  await w.clock.advance(1);
  assert.equal(w.ledger.get(rec.local_id).waiting_for_host, true);
  assert.equal(texts.status(w.ledger.get(rec.local_id)), "After Effects is busy. Placing when it is free.");
  await w.clock.advance(60000);
  assert.equal(w.host.placed().length, 1, "the call is never sent again");
  answer({ ok: true, result: { comp_id: 1, layer_id: 8 } });
  await done;
  assert.equal(w.ledger.get(rec.local_id).state, "applied");
  assert.equal(w.ledger.get(rec.local_id).waiting_for_host, false);
  assert.equal(w.host.placed().length, 1);
});

test("the project not open, the layer gone or the comp gone fail the placement with the words of SPEC 5.5 and offer Place here", async () => {
  const cases = [
    ["ProjectNotOpen", "Made for 'spot.aep', which is not open. Open it to place the result there, or Place here (new layer in the active comp)."],
    ["LayerGone", "The layer this was made for is gone. Place here (new layer in the active comp)."],
    ["CompGone", "The comp this was made for no longer exists in the open project. Place here (new layer in the active comp)."]
  ];
  for (const [type, words] of cases) {
    const w = world();
    succeedWith(w);
    w.host.answers.place.push({ ok: false, error: { type, message: "x" } }, { ok: true, result: { comp_id: 2, layer_id: 1 } });
    w.scenario.setJob("job_one", jobBody({ jobId: "job_one", status: "success", assetIds: ["asset_res1"] }));
    const rec = await w.paid();
    await w.runner.track(rec.local_id);
    const r = w.ledger.get(rec.local_id);
    assert.equal(r.state, "apply_failed", type);
    assert.equal(r.place_here, true);
    assert.equal(r.error, words);
    await w.runner.place(rec.local_id, true);
    assert.equal(w.ledger.get(rec.local_id).state, "applied");
    const last = w.host.placed().pop().args;
    assert.equal(last.here, true);
    assert.equal(last.mode, "new");
  }
});

test("a downloaded file that probes as another kind is not placed", async () => {
  const w = world();
  succeedWith(w);
  w.scenario.setJob("job_one", jobBody({ jobId: "job_one", status: "success", assetIds: ["asset_res1"] }));
  w.probe.answer = { kind: "video" };
  const rec = await w.paid();
  await w.runner.track(rec.local_id);
  const r = w.ledger.get(rec.local_id);
  assert.equal(r.state, "apply_failed");
  assert.equal(r.error, "The result file is not an image.");
  assert.equal(w.host.placed().length, 0);
});

test("the tag takes the prompt from Scenario's record when this session no longer holds it, through its text asset", async () => {
  const w = world();
  w.scenario.setJob("job_one", jobBody({ jobId: "job_one", status: "success", assetIds: ["asset_res1"], input: { modelId: "model_openai-gpt-image-2-5-sunburst", prompt: "asset_text1" } }));
  w.scenario.texts.set("asset_text1", PROMPT);
  w.scenario.assets.set("asset_res1", CDN);
  w.net.answers.push({ bytes: fileOf(HEAD.png()) });
  const rec = await w.paid();
  await w.runner.track(rec.local_id);
  assert.equal(w.host.placed()[0].args.tag.prompt, PROMPT);
});

test("a result whose file has gone from this computer asks for the download again rather than placing", async () => {
  const w = world();
  const rec = await w.paid();
  await w.ledger.update(rec.local_id, { state: "ready", outputs: [{ asset_id: "asset_res1", path: null, state: "pending" }] });
  await w.runner.place(rec.local_id, false);
  const r = w.ledger.get(rec.local_id);
  assert.equal(r.state, "download_failed");
  assert.equal(r.download_final, false);
});

test("the runner sends no paid request and no other module but the Generate click does: paid.submit is called from controller.js only", () => {
  const core = path.join(__dirname, "..", "core");
  const found = [];
  (function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (name.endsWith(".js") && /\.submit\s*\(/.test(fs.readFileSync(p, "utf8"))) found.push(path.relative(core, p));
    }
  })(core);
  assert.deepEqual(found, ["controller.js"]);
  for (const f of ["jobs/runner.js", "jobs/resolve.js", "jobs/ledger.js", "download.js", "money/quotes.js", "money/charges.js"]) {
    const text = fs.readFileSync(path.join(core, f), "utf8");
    assert.equal(/PAID_REQUEST|\bpaid:\s*/.test(text), false, f + " never names the paid marker");
  }
});

test("a timer firing for a row never sends a paid request, whatever state the row is in", async () => {
  const w = world();
  const states = ["submitting", "uncertain", "awaiting_approval", "queued", "not_sent", "failed"];
  for (const s of states) {
    const rec = await w.paid({ job_id: null });
    await w.ledger.update(rec.local_id, { state: s });
    await w.runner.track(rec.local_id);
  }
  w.runner.resume();
  await w.clock.advance(24 * 60 * 60 * 1000);
  assert.equal(w.scenario.posts().length, 0);
});


test("the test clock never goes back: a timer overdue after set() runs at the current time, and what it schedules waits", async () => {
  const { createClock } = require("./helpers/fakes-jobs.js");
  const clock = createClock(0);
  const seen = [];
  clock.timers.setTimeout(() => {
    seen.push(clock.now());
    clock.timers.setTimeout(() => seen.push(clock.now()), 500);
  }, 500);
  clock.set(1000);
  await clock.advance(0);
  assert.deepEqual(seen, [1000], "the retry waits its 500 ms from now");
  await clock.advance(500);
  assert.deepEqual(seen, [1000, 1500]);
});
