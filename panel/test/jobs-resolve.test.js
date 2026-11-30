"use strict";
// Resolving an Unknown row (SPEC 5.4 No double charge, PS SPEC 6.2 item 5):
// only the person resolves it. Check again lists the key's jobs from 10
// minutes before to 60 minutes after the claim; one job is pre-selected only
// when it is the single exact match (model, every parameter, the reference,
// the prompt through its hash); Mark not sent needs a complete look-up less
// than 10 minutes old with no exact match; Link this job takes only a job
// the last look-up listed and that no other row holds.
process.env.TZ = "UTC";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createJobsWorld, jobBody, paidFields, hashText, offline, PROMPT, MODEL, START } = require("./helpers/fakes-jobs.js");

const INPUT = { modelId: MODEL, width: 1024, height: 1024, numOutputs: 1, prompt: PROMPT };
const at = (ms) => new Date(START + ms).toISOString();
const MIN = 60 * 1000;

async function unknown(w, extra = {}) {
  const rec = await w.ledger.create(paidFields({ state: "uncertain", ...extra }));
  return rec.local_id;
}

function row(jobId, createdMs, input = INPUT, extra = {}) {
  return jobBody({ jobId, status: "success", createdAt: at(createdMs), input, assetIds: ["asset_" + jobId.slice(4)], ...extra });
}

test("Check again asks for the key's jobs created from 10 minutes before the claim, a page at a time", async () => {
  const w = createJobsWorld();
  const id = await unknown(w);
  w.scenario.list.pages = [[row("job_a", 1000)]];
  const c = await w.resolver.check(id);
  const call = w.scenario.calls.find((x) => x.path === "/jobs");
  assert.equal(call.method, "GET");
  assert.equal(call.opts.query.createdAfter, at(-10 * MIN));
  assert.equal(call.opts.query.pageSize, "50");
  assert.deepEqual(c.window, { from: at(-10 * MIN), to: at(60 * MIN) });
  assert.equal(c.complete, true);
  assert.equal(c.pages, 1);
});

test("only model jobs inside the window, and not held by another row, are candidates", async () => {
  const w = createJobsWorld();
  const id = await unknown(w);
  await w.ledger.create(paidFields({ state: "applied", job_id: "job_held" }));
  w.scenario.list.pages = [
    [
      row("job_late", 60 * MIN + 1),
      row("job_edge_late", 60 * MIN),
      row("job_held", 2000),
      row("job_upscale", 3000, INPUT, { jobType: "upscale" }),
      row("job_in", 1000),
      row("job_edge_early", -10 * MIN),
      row("job_early", -10 * MIN - 1)
    ]
  ];
  const c = await w.resolver.check(id);
  assert.deepEqual(c.candidates.map((x) => x.job_id).sort(), ["job_edge_early", "job_edge_late", "job_in"]);
});

test("one exact match is pre-selected; two exact matches pre-select none", async () => {
  const w = createJobsWorld();
  const id = await unknown(w);
  w.scenario.list.pages = [[row("job_a", 1000), row("job_b", 2000, { ...INPUT, width: 2048 })]];
  let c = await w.resolver.check(id);
  assert.equal(c.preselected, "job_a");
  w.scenario.list.pages = [[row("job_a", 1000), row("job_c", 2000)]];
  c = await w.resolver.check(id);
  assert.equal(c.preselected, null);
  assert.equal(c.candidates.filter((x) => x.exact).length, 2);
});

test("a match needs the same model, every parameter sent (the reference included) and the same prompt", async () => {
  const w = createJobsWorld();
  const id = await unknown(w, { parameters: { width: 1024, height: 1024, numOutputs: 1, referenceImages: ["asset_ref1"] } });
  const ref = { ...INPUT, referenceImages: ["asset_ref1"] };
  w.scenario.list.pages = [
    [
      row("job_ok", 1000, ref),
      row("job_model", 1100, { ...ref, modelId: "model_openai-gpt-image-2-6-sunburst" }),
      row("job_ref", 1200, { ...ref, referenceImages: ["asset_ref2"] }),
      row("job_noref", 1300, INPUT),
      row("job_prompt", 1400, { ...ref, prompt: PROMPT + "!" }),
      row("job_noinput", 1500, null)
    ]
  ];
  const c = await w.resolver.check(id);
  const exact = c.candidates.filter((x) => x.exact).map((x) => x.job_id);
  assert.deepEqual(exact, ["job_ok"]);
  assert.equal(c.preselected, "job_ok");
});

test("a prompt Scenario stored as a text asset is read once and matched by its hash", async () => {
  const w = createJobsWorld();
  const id = await unknown(w);
  w.scenario.texts.set("asset_text1", PROMPT);
  w.scenario.list.pages = [[row("job_a", 1000, { ...INPUT, prompt: "asset_text1" }), row("job_b", 2000, { ...INPUT, prompt: "asset_text1", width: 2048 })]];
  const c = await w.resolver.check(id);
  assert.equal(c.preselected, "job_a");
  assert.equal(w.scenario.calls.filter((x) => x.path === "/assets/asset_text1").length, 1, "read once");
});

test("a row with no prompt hash pre-selects nothing", async () => {
  const w = createJobsWorld();
  const id = await unknown(w, { prompt_sha256: null });
  w.scenario.list.pages = [[row("job_a", 1000)]];
  const c = await w.resolver.check(id);
  assert.equal(c.preselected, null);
});

test("a look-up that stops at the page limit is incomplete, so Mark not sent stays refused", async () => {
  const w = createJobsWorld();
  const id = await unknown(w);
  w.scenario.list.pages = Array.from({ length: 25 }, (_, i) => [row("job_p" + i, 1000 + i, { ...INPUT, width: 16 })]);
  const c = await w.resolver.check(id);
  assert.equal(c.complete, false);
  assert.equal(c.pages, 20);
  await w.runner.markNotSent(id);
  assert.equal(w.ledger.get(id).state, "uncertain");
});

test("a look-up that fails is incomplete and says why, and Mark not sent stays refused", async () => {
  const w = createJobsWorld();
  const id = await unknown(w);
  w.scenario.list.error = offline();
  const c = await w.resolver.check(id);
  assert.equal(c.complete, false);
  assert.match(c.error, /^Offline: /);
  await w.runner.markNotSent(id);
  assert.equal(w.ledger.get(id).state, "uncertain");
});

test("Mark not sent after a complete look-up with no exact match makes the row Not sent, charged 0, and frees the fingerprint", async () => {
  const w = createJobsWorld();
  const id = await unknown(w, { fingerprint: "fp_x" });
  assert.ok(w.ledger.inFlight("fp_x"));
  w.scenario.list.pages = [[row("job_other", 1000, { ...INPUT, prompt: "a blue boat" })]];
  await w.runner.checkAgain(id);
  await w.runner.markNotSent(id);
  const r = w.ledger.get(id);
  assert.equal(r.state, "not_sent");
  assert.equal(r.cu_charged, "0");
  assert.equal(r.refunded, false);
  assert.equal(w.ledger.inFlight("fp_x"), null);
  assert.equal(w.resolver.lastCheck(id), null, "the look-up is used up");
});

test("Mark not sent is allowed until the look-up is just under 10 minutes old and refused at 10 minutes", async () => {
  const w = createJobsWorld();
  const a = await unknown(w);
  const b = await unknown(w);
  w.scenario.list.pages = [[]];
  await w.runner.checkAgain(a);
  await w.runner.checkAgain(b);
  await w.clock.advance(10 * MIN - 1);
  await w.runner.markNotSent(a);
  assert.equal(w.ledger.get(a).state, "not_sent");
  await w.clock.advance(1);
  await w.runner.markNotSent(b);
  assert.equal(w.ledger.get(b).state, "uncertain", "a look-up 10 minutes old is no longer fresh (SPEC: less than 10 minutes)");
});

test("Link this job takes only a job the last look-up listed, and never one another row holds", async () => {
  const w = createJobsWorld();
  const id = await unknown(w);
  w.scenario.list.pages = [[row("job_a", 1000)]];
  await w.runner.link(id, "job_a");
  assert.equal(w.ledger.get(id).state, "uncertain", "no look-up yet");
  await w.runner.checkAgain(id);
  await w.runner.link(id, "job_unlisted");
  assert.equal(w.ledger.get(id).state, "uncertain");
  await w.runner.link(id, "not a job id");
  assert.equal(w.ledger.get(id).state, "uncertain");
  // Another row takes job_a meanwhile.
  await w.ledger.create(paidFields({ state: "queued", job_id: "job_a" }));
  await w.runner.link(id, "job_a");
  assert.equal(w.ledger.get(id).state, "uncertain", "one job, one row: never two rows charged for one job");
});

test("linking a Scenario job id already held by another row leaves the row unchanged, even when Scenario still lists the job", async () => {
  const w = createJobsWorld();
  const id = await unknown(w);
  w.scenario.list.pages = [[row("job_a", 1000)]];
  w.scenario.setJob("job_a", jobBody({ jobId: "job_a", status: "in-progress" }));
  const c = await w.runner.checkAgain(id);
  assert.deepEqual(c.candidates.map((x) => x.job_id), ["job_a"], "job_a was free when the look-up ran");
  // Another row takes job_a after the look-up.
  await w.ledger.create(paidFields({ state: "queued", job_id: "job_a" }));
  const before = w.ledger.get(id);
  const reads = w.scenario.calls.length;
  await w.runner.link(id, "job_a");
  assert.deepEqual(w.ledger.get(id), before, "the row is unchanged: one job, one row");
  assert.equal(w.scenario.calls.length, reads, "the job is not read for this row");
  assert.equal(w.ledger.all().filter((r) => r.job_id === "job_a").length, 1);
});

test("Link this job on a non-exact candidate is the person's choice and continues it", async () => {
  const w = createJobsWorld();
  const id = await unknown(w);
  w.scenario.list.pages = [[row("job_b", 1000, { ...INPUT, width: 2048 })]];
  w.scenario.setJob("job_b", jobBody({ jobId: "job_b", status: "in-progress" }));
  const c = await w.runner.checkAgain(id);
  assert.equal(c.preselected, null);
  await w.runner.link(id, "job_b");
  const r = w.ledger.get(id);
  assert.equal(r.state, "generating");
  assert.equal(r.job_id, "job_b");
  assert.ok(r.linked_at);
  assert.equal(w.scenario.posts().length, 0);
});

test("only the row's own key can check or link it", async () => {
  const w = createJobsWorld();
  const id = await unknown(w);
  w.acc.key_hash = "keyhash_someone_else";
  assert.equal(await w.runner.checkAgain(id), null);
  assert.equal(w.scenario.calls.length, 0);
});

test("two Check again clicks at once run one look-up", async () => {
  const w = createJobsWorld();
  const id = await unknown(w);
  w.scenario.list.pages = [[row("job_a", 1000)]];
  const [x, y] = await Promise.all([w.resolver.check(id), w.resolver.check(id)]);
  assert.deepEqual(x, y);
  assert.equal(w.scenario.calls.filter((c) => c.path === "/jobs").length, 1);
});

test("Check again on a row that is not Unknown does nothing", async () => {
  const w = createJobsWorld();
  const rec = await w.paid();
  assert.equal(await w.runner.checkAgain(rec.local_id), null);
  await w.runner.markNotSent(rec.local_id);
  assert.equal(w.ledger.get(rec.local_id).state, "queued");
});

test("the matching hashes the prompt as UTF-8, so a prompt with accents and emoji matches", async () => {
  const w = createJobsWorld();
  const p = "un cerf-volant rouge été 🪁";
  const id = await unknown(w, { prompt_sha256: hashText(p) });
  w.scenario.list.pages = [[row("job_a", 1000, { ...INPUT, prompt: p })]];
  assert.equal((await w.resolver.check(id)).preselected, "job_a");
});
