"use strict";
// The panel closes at each point of a job's life and opens again on the same
// data folder (SPEC 5.4, Jobs that outlive the panel). Each job comes back in
// the state the spec gives it, is resumed or shown as Unknown, is never paid
// twice (no module but the Generate click posts, and no POST happens here),
// and nothing lands in a project by itself after the restart.
process.env.TZ = "UTC";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createJobsWorld, jobBody, fileOf, HEAD, flush, PROMPT, MODEL, START } = require("./helpers/fakes-jobs.js");

const CDN = "https://cdn.cloud.scenario.com/r.png?Signature=abc";
const INPUT = { modelId: MODEL, width: 1024, height: 1024, numOutputs: 1, prompt: "asset_text1" };

async function rowIn(w, state, extra = {}) {
  const rec = await w.ledger.create(require("./helpers/fakes-jobs.js").paidFields({ state, ...extra }));
  return rec.local_id;
}

function noPost(w) {
  assert.equal(w.scenario.posts().length, 0, "no POST to Scenario: nothing paid again");
}

test("closed before the paid request (uploading the reference or awaiting approval): the row is Not sent, nothing is sent, ever", async () => {
  const w = createJobsWorld();
  const a = await rowIn(w, "uploading_inputs");
  const b = await rowIn(w, "awaiting_approval", { reference_asset_id: "asset_ref1" });
  await w.clock.advance(5000);
  await w.restart();
  w.runner.resume();
  await w.clock.advance(60 * 60 * 1000);
  for (const id of [a, b]) {
    const r = w.ledger.get(id);
    assert.equal(r.state, "not_sent");
    assert.equal(r.cu_charged, "0");
  }
  assert.equal(w.scenario.calls.length, 0, "not even a read");
});

test("closed after the paid request left with no answer: the row is Unknown, nothing is resent, and it stays Unknown over more restarts", async () => {
  const w = createJobsWorld();
  const id = await rowIn(w, "submitting");
  await w.restart();
  w.runner.resume();
  await w.clock.advance(10 * 60 * 1000);
  assert.equal(w.ledger.get(id).state, "uncertain");
  await w.restart();
  await w.restart();
  assert.equal(w.ledger.get(id).state, "uncertain");
  assert.equal(w.ledger.get(id).recovered_from, "submitting", "the first transition is the one kept");
  noPost(w);
});

test("an Unknown row whose job ran: Check again pre-selects the one exact match, Mark not sent is refused, Link continues it to ready, and it is placed only on the person's click", async () => {
  const w = createJobsWorld();
  const id = await rowIn(w, "submitting");
  await w.clock.advance(60000);
  await w.restart();
  w.scenario.list.pages = [
    [
      jobBody({ jobId: "job_other", status: "success", createdAt: new Date(START + 2000).toISOString(), input: { ...INPUT, prompt: "a blue boat" }, assetIds: ["asset_o1"] }),
      jobBody({ jobId: "job_ran", status: "success", createdAt: new Date(START + 1000).toISOString(), input: INPUT, assetIds: ["asset_res1"] })
    ]
  ];
  w.scenario.texts.set("asset_text1", PROMPT);
  w.scenario.setJob("job_ran", jobBody({ jobId: "job_ran", status: "success", cuCost: 12, assetIds: ["asset_res1"] }));
  w.scenario.assets.set("asset_res1", CDN);
  w.net.answers.push({ bytes: fileOf(HEAD.png()) });

  await w.runner.markNotSent(id);
  assert.equal(w.ledger.get(id).state, "uncertain", "no check yet: Mark not sent does nothing");
  const c = await w.runner.checkAgain(id);
  assert.equal(c.complete, true);
  assert.equal(c.preselected, "job_ran");
  assert.deepEqual(c.candidates.map((x) => [x.job_id, x.exact]), [["job_ran", true], ["job_other", false]]);
  await w.runner.markNotSent(id);
  assert.equal(w.ledger.get(id).state, "uncertain", "never written off while Scenario lists a match");

  await w.runner.link(id, "job_ran");
  const r = w.ledger.get(id);
  assert.equal(r.state, "ready");
  assert.equal(r.job_id, "job_ran");
  assert.equal(r.cu_charged, "12");
  assert.equal(w.host.placed().length, 0, "nothing lands by itself after a restart");
  await w.runner.place(id, false);
  assert.equal(w.ledger.get(id).state, "applied");
  assert.equal(w.host.placed().length, 1);
  noPost(w);
});

test("closed while polling: the job resumes polling, is charged and downloaded, and waits for Place", async () => {
  const w = createJobsWorld();
  const id = (await w.paid()).local_id;
  w.scenario.setJob("job_one", jobBody({ jobId: "job_one", status: "in-progress" }), jobBody({ jobId: "job_one", status: "success", cuCost: 7.5, assetIds: ["asset_res1"] }));
  await w.runner.track(id);
  assert.equal(w.ledger.get(id).state, "generating");
  await w.restart();
  w.scenario.assets.set("asset_res1", CDN);
  w.net.answers.push({ bytes: fileOf(HEAD.png()) });
  w.runner.resume();
  await flush();
  await w.clock.advance(10000);
  const r = w.ledger.get(id);
  assert.equal(r.state, "ready");
  assert.equal(r.cu_charged, "7.5");
  assert.equal(r.recovered_from, "generating");
  assert.equal(w.host.placed().length, 0);
  noPost(w);
});

test("closed while downloading: the download starts again with a fresh link and the row waits for Place", async () => {
  const w = createJobsWorld();
  const id = (await w.paid()).local_id;
  await w.ledger.update(id, { state: "downloading", cu_charged: "12", outputs: [{ asset_id: "asset_res1", path: null, state: "pending" }] });
  await w.restart();
  w.scenario.assets.set("asset_res1", CDN);
  w.net.answers.push({ bytes: fileOf(HEAD.png()) });
  w.runner.resume();
  await flush();
  const r = w.ledger.get(id);
  assert.equal(r.state, "ready");
  assert.equal(r.cu_charged, "12", "the charge is not touched by the download");
  assert.equal(w.host.placed().length, 0);
  assert.equal(w.scenario.calls.filter((c) => c.path === "/jobs/job_one").length, 0, "no need to read the job again");
  noPost(w);
});

test("closed after success, before the download began: the download starts by itself, nothing is placed", async () => {
  const w = createJobsWorld();
  const id = (await w.paid()).local_id;
  await w.ledger.update(id, { state: "succeeded", cu_charged: "12", outputs: [{ asset_id: "asset_res1", path: null, state: "pending" }] });
  await w.restart();
  w.scenario.assets.set("asset_res1", CDN);
  w.net.answers.push({ bytes: fileOf(HEAD.png()) });
  w.runner.resume();
  await flush();
  assert.equal(w.ledger.get(id).state, "ready");
  assert.equal(w.host.placed().length, 0);
});

test("closed with a result ready: it stays ready; nothing is downloaded or placed until the person clicks Place", async () => {
  const w = createJobsWorld();
  const id = (await w.paid()).local_id;
  const p = "/Users/test/Projects/Scenario/image/20261126/2026-11-26-image-etres1.png";
  await w.ledger.update(id, { state: "ready", cu_charged: "12", outputs: [{ asset_id: "asset_res1", path: p, state: "saved" }] });
  await w.restart();
  w.runner.resume();
  await w.clock.advance(60000);
  assert.equal(w.ledger.get(id).state, "ready");
  assert.equal(w.net.calls.length, 0);
  assert.equal(w.host.calls.length, 0);
  await w.runner.place(id, false);
  assert.equal(w.ledger.get(id).state, "applied");
});

test("closed while placing, and the layer was placed: the row becomes placed without a second placement", async () => {
  const w = createJobsWorld();
  const id = (await w.paid()).local_id;
  const p = "/Users/test/Projects/Scenario/image/20261126/2026-11-26-image-etres1.png";
  await w.ledger.update(id, { state: "applying", cu_charged: "12", outputs: [{ asset_id: "asset_res1", path: p, state: "saved" }] });
  await w.restart();
  assert.equal(w.ledger.get(id).state, "ready");
  w.host.answers.find_tag.push({ ok: true, result: { found: true, comp_id: 1, layer_id: 9 } });
  await w.runner.place(id, false);
  const r = w.ledger.get(id);
  assert.equal(r.state, "applied");
  assert.deepEqual(r.placed, { comp_id: 1, layer_id: 9 });
  assert.equal(w.host.placed().length, 0);
  assert.deepEqual(w.host.calls[0], { name: "find_tag", args: { asset_id: "asset_res1" } });
});

test("closed while placing, and nothing was placed: the person's click looks once, then places once", async () => {
  const w = createJobsWorld();
  const id = (await w.paid()).local_id;
  const p = "/Users/test/Projects/Scenario/image/20261126/2026-11-26-image-etres1.png";
  await w.ledger.update(id, { state: "applying", outputs: [{ asset_id: "asset_res1", path: p, state: "saved" }] });
  await w.restart();
  await w.runner.place(id, false);
  assert.equal(w.ledger.get(id).state, "applied");
  assert.deepEqual(w.host.calls.map((c) => c.name), ["find_tag", "place"]);
  await w.runner.place(id, false);
  assert.equal(w.host.placed().length, 1, "a placed row is never placed again");
});

test("closed while placing, and After Effects cannot answer the look-up: the row stays ready and nothing is placed", async () => {
  const w = createJobsWorld();
  const id = (await w.paid()).local_id;
  const p = "/Users/test/Projects/Scenario/image/20261126/2026-11-26-image-etres1.png";
  await w.ledger.update(id, { state: "applying", outputs: [{ asset_id: "asset_res1", path: p, state: "saved" }] });
  await w.restart();
  w.host.answers.find_tag.push({ ok: false, error: { type: "NotConnected" } });
  await w.runner.place(id, false);
  assert.equal(w.ledger.get(id).state, "ready");
  assert.equal(w.host.placed().length, 0);
});

test("closed while placing: on reopening the row becomes applied when its tagged layer is found, and nothing is placed (SPEC 5.4)", async () => {
  const w = createJobsWorld();
  const id = (await w.paid()).local_id;
  const p = "/Users/test/Projects/Scenario/image/20261126/2026-11-26-image-etres1.png";
  await w.ledger.update(id, { state: "applying", cu_charged: "12", outputs: [{ asset_id: "asset_res1", path: p, state: "saved" }] });
  await w.restart();
  w.host.answers.find_tag.push({ ok: true, result: { found: true, comp_id: 1, layer_id: 9 } });
  w.runner.resume();
  await w.clock.advance(0);
  const r = w.ledger.get(id);
  assert.equal(r.state, "applied");
  assert.deepEqual(r.placed, { comp_id: 1, layer_id: 9 });
  assert.deepEqual(w.host.calls.map((c) => c.name), ["find_tag"], "one read, no change to the project");
  noPost(w);
});

test("closed while placing, and reopening finds no layer or gets no answer: the row waits for Place, and reopening never places", async () => {
  const p = "/Users/test/Projects/Scenario/image/20261126/2026-11-26-image-etres1.png";
  // no layer: the look is done once, the click places without looking again
  let w = createJobsWorld();
  let id = (await w.paid()).local_id;
  await w.ledger.update(id, { state: "applying", outputs: [{ asset_id: "asset_res1", path: p, state: "saved" }] });
  await w.restart();
  w.runner.resume();
  await w.clock.advance(0);
  assert.equal(w.ledger.get(id).state, "ready");
  assert.deepEqual(w.host.calls.map((c) => c.name), ["find_tag"]);
  await w.runner.place(id, false);
  assert.deepEqual(w.host.calls.map((c) => c.name), ["find_tag", "place"]);
  assert.equal(w.ledger.get(id).state, "applied");
  // no answer: nothing is concluded, and the click looks again before it places
  w = createJobsWorld();
  id = (await w.paid()).local_id;
  await w.ledger.update(id, { state: "applying", outputs: [{ asset_id: "asset_res1", path: p, state: "saved" }] });
  await w.restart();
  w.host.answers.find_tag.push({ ok: false, error: { type: "NotConnected" } });
  w.runner.resume();
  await w.clock.advance(0);
  assert.equal(w.ledger.get(id).state, "ready");
  assert.equal(w.ledger.get(id).placement_checked, false);
  w.host.answers.find_tag.length = 0; // the fake repeats its last answer: start a new list
  w.host.answers.find_tag.push({ ok: true, result: { found: true, comp_id: 1, layer_id: 9 } });
  await w.runner.place(id, false);
  assert.equal(w.ledger.get(id).state, "applied");
  assert.equal(w.host.placed().length, 0, "the layer was there: never placed twice");
});

test("a restart while the job ran for another key leaves the row alone until that key signs in", async () => {
  const w = createJobsWorld();
  const id = (await w.paid()).local_id;
  w.scenario.setJob("job_one", jobBody({ jobId: "job_one", status: "success", assetIds: ["asset_res1"] }));
  w.acc.key_hash = "keyhash_someone_else";
  await w.restart();
  w.runner.resume();
  await w.clock.advance(60000);
  assert.equal(w.ledger.get(id).state, "queued");
  assert.equal(w.scenario.calls.length, 0);
});

test("a price check that created a job is kept as Unknown with its job id; Check again finds it, Mark not sent is refused, and Link follows it", async () => {
  const w = createJobsWorld();
  const id = await rowIn(w, "uncertain", { job_id: "job_alarm", from_price_check: true, idempotency_key: undefined });
  await w.restart();
  w.scenario.setJob("job_alarm", jobBody({ jobId: "job_alarm", status: "success", cuCost: 12, assetIds: ["asset_res1"] }));
  w.scenario.assets.set("asset_res1", CDN);
  w.net.answers.push({ bytes: fileOf(HEAD.png()) });
  const c = await w.runner.checkAgain(id);
  assert.equal(c.preselected, "job_alarm");
  assert.equal(c.candidates[0].via, "job id");
  await w.runner.markNotSent(id);
  assert.equal(w.ledger.get(id).state, "uncertain");
  await w.runner.link(id, "job_alarm");
  const r = w.ledger.get(id);
  assert.equal(r.job_id, "job_alarm");
  assert.equal(r.cu_charged, "12");
  assert.ok(r.outputs[0].path, "the result was downloaded");
  noPost(w);
});

test("a linked row is never placed by itself, restart or not: it is downloaded and waits for Place", async () => {
  // Unknown in this session (no restart): Link is not the click that chose the target.
  const w = createJobsWorld();
  const id = await rowIn(w, "uncertain", { claimed_at: new Date(START).toISOString() });
  assert.equal(w.ledger.get(id).recovered_from, undefined);
  w.scenario.list.pages = [[jobBody({ jobId: "job_ran", status: "success", createdAt: new Date(START + 1000).toISOString(), input: INPUT, assetIds: ["asset_res1"] })]];
  w.scenario.texts.set("asset_text1", PROMPT);
  w.scenario.setJob("job_ran", jobBody({ jobId: "job_ran", status: "success", cuCost: 12, assetIds: ["asset_res1"] }));
  w.scenario.assets.set("asset_res1", CDN);
  w.net.answers.push({ bytes: fileOf(HEAD.png()) });
  await w.runner.checkAgain(id);
  await w.runner.link(id, "job_ran");
  const r = w.ledger.get(id);
  assert.equal(r.state, "ready");
  assert.ok(r.linked_at);
  assert.equal(w.host.placed().length, 0, "nothing lands by itself after Link");
  await w.runner.place(id, false);
  assert.equal(w.ledger.get(id).state, "applied");
  assert.equal(w.host.placed().length, 1);
  noPost(w);
});
