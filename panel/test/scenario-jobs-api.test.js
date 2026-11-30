"use strict";
// Job and asset reads (core/scenario/jobs-api.js): job states, a job polled
// to success or failure, the job list, assets and prompt texts.

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const jobsApi = require("../core/scenario/jobs-api.js");
const API = require("../shared/scenario-api.json");
const { createMockScenario, clientOn, answers, KEY, SECRET } = require("./helpers/mock-scenario.js");

const PAIR = { key: KEY, secret: SECRET };
const JOB = "job_TEST0001";

function setup() {
  const mock = createMockScenario({ accounts: [PAIR] });
  const { client, sleeps } = clientOn(mock, PAIR);
  return { mock, client, sleeps };
}

describe("m3: job and asset reads", () => {
  test("every Scenario job status maps to the panel's status, and an unknown one to null", () => {
    const want = { pending: "queued", queued: "queued", "warming-up": "queued", "in-progress": "generating", finalizing: "generating", success: "succeeded", failure: "failed", canceled: "failed", "made-up": null };
    for (const [remote, status] of Object.entries(want)) {
      const r = jobsApi.readJob({ jobId: JOB, status: remote });
      assert.equal(r.status, status, remote);
      assert.equal(r.remote_status, remote);
    }
    assert.equal(jobsApi.readJob({ jobId: JOB }).status, null);
    assert.equal(jobsApi.readJob({ jobId: JOB, status: "toString" }).status, null, "an inherited name is not a status");
  });

  test("a job canceled on Scenario reads as failed with Scenario's text, or 'Canceled on Scenario.' without one", () => {
    assert.equal(jobsApi.readJob({ jobId: JOB, status: "canceled" }).error, "Canceled on Scenario.");
    assert.equal(jobsApi.readJob({ jobId: JOB, status: "canceled", metadata: { error: "Stopped by admin" } }).error, "Stopped by admin");
  });

  test("a failure whose error or hint holds a listed text reads as blocked; with the shipped empty list, never", () => {
    assert.deepEqual(API.blocked.texts, []);
    const job = { jobId: JOB, status: "failure", metadata: { error: "Content Policy violation" } };
    assert.equal(jobsApi.readJob(job).status, "failed");
    assert.equal(jobsApi.readJob(job, ["content policy"]).status, "blocked");
    assert.equal(jobsApi.readJob({ ...job, metadata: { error: "x", hint: "NSFW detected" } }, ["nsfw"]).status, "blocked");
    assert.equal(jobsApi.readJob({ jobId: JOB, status: "success", metadata: { error: "content policy" } }, ["content policy"]).status, "succeeded", "only a failure can be blocked");
    assert.equal(jobsApi.isBlockedText(null, ["x"]), false);
  });

  test("a job record keeps only what the panel needs, with odd fields read as null", () => {
    const r = jobsApi.readJob({
      jobId: JOB,
      jobType: "custom",
      status: "success",
      progress: "50%",
      createdAt: "not a date",
      ownerId: "user_secret",
      authorId: "user_author",
      billing: { cuCost: "2", cuDiscount: NaN, cuCostDetails: { a: 1, b: 2.5, c: "x" }, disableRefund: "yes" },
      metadata: { input: { modelId: "model_test-image", prompt: "asset_TESTPROMPT" }, assetIds: ["asset_A1", "bad id", 5, "asset_B2"], error: "line1\nline2" }
    });
    assert.deepEqual(r, {
      job_id: JOB,
      job_type: "custom",
      remote_status: "success",
      status: "succeeded",
      progress: null,
      created_at: null,
      model_id: "model_test-image",
      input: { modelId: "model_test-image", prompt: "asset_TESTPROMPT" },
      asset_ids: ["asset_A1", "asset_B2"],
      cu_cost: null,
      cu_cost_details: 3.5,
      cu_discount: null,
      disable_refund: false,
      error: "line1 line2",
      hint: null
    });
    assert.equal(JSON.stringify(r).includes("user_"), false, "owner and author ids are dropped");
    assert.equal(jobsApi.readJob({ jobId: "nope", input: [] }).job_id, null);
    assert.equal(jobsApi.readJob({ jobId: JOB, metadata: { input: [1] } }).input, null);
    assert.throws(() => jobsApi.readJob(null), (e) => e.type === "Internal");
  });

  test("a job polled through queued and in-progress to success gives its result assets and charge", async () => {
    const { mock, client } = setup();
    mock.on("GET", `/v1/jobs/${JOB}`, answers.job(JOB, "queued"), answers.job(JOB, "in-progress", { progress: 0.5 }), answers.job(JOB, "success", { assetIds: ["asset_R1", "asset_R2"] }));
    const seen = [];
    for (let i = 0; i < 3; i++) seen.push(await jobsApi.getJob(client, JOB));
    assert.deepEqual(seen.map((j) => j.status), ["queued", "generating", "succeeded"]);
    assert.equal(seen[1].progress, 0.5);
    assert.deepEqual(seen[2].asset_ids, ["asset_R1", "asset_R2"]);
    assert.equal(seen[2].cu_cost, 2);
    for (const r of mock.requests) {
      assert.equal(r.method, "GET");
      assert.equal(r.path, `/v1/jobs/${JOB}`);
      assert.equal(r.search, "");
    }
  });

  test("a job polled to failure gives Scenario's text and whether the charge is refunded", async () => {
    const { mock, client } = setup();
    mock.on("GET", `/v1/jobs/${JOB}`, answers.job(JOB, "failure", { metadata: { error: "Generation failed" }, billing: { disableRefund: true } }));
    const j = await jobsApi.getJob(client, JOB);
    assert.equal(j.status, "failed");
    assert.equal(j.error, "Generation failed");
    assert.equal(j.disable_refund, true);
  });

  test("polling a job: 404 is JobNotFound, 503 is retried, other errors pass through, and a bad id is refused before sending", async () => {
    const { mock, client } = setup();
    mock.on("GET", `/v1/jobs/${JOB}`, answers.notFound("Job not found"));
    await assert.rejects(jobsApi.getJob(client, JOB), (e) => e.type === "JobNotFound" && e.status === 404);
    mock.on("GET", `/v1/jobs/${JOB}`, answers.serverError(503), answers.job(JOB, "success"));
    assert.equal((await jobsApi.getJob(client, JOB)).status, "succeeded");
    mock.on("GET", `/v1/jobs/${JOB}`, answers.unauthorized());
    await assert.rejects(jobsApi.getJob(client, JOB), (e) => e.type === "Unauthorized");
    mock.on("GET", `/v1/jobs/${JOB}`, answers.ok({}));
    await assert.rejects(jobsApi.getJob(client, JOB), (e) => e.type === "Internal" && /had no job/.test(e.message));
    const before = mock.requests.length;
    for (const bad of ["../x", "job_a/b", "", null]) await assert.rejects(jobsApi.getJob(client, bad), (e) => e.type === "Internal");
    assert.equal(mock.requests.length, before);
  });

  test("the job list asks one page with its filters and skips unreadable rows", async () => {
    const { mock, client } = setup();
    mock.on("GET", "/v1/jobs", answers.ok({ jobs: [answers.job("job_A", "success").body.job, null, { status: "queued" }, "x", answers.job("job_B", "failure").body.job], nextPaginationToken: "tok2" }));
    const out = await jobsApi.listJobs(client, { created_after: "2026-11-26T09:50:00.000Z", page_token: "tok1" });
    assert.deepEqual(out.jobs.map((j) => [j.job_id, j.status]), [["job_A", "succeeded"], ["job_B", "failed"]]);
    assert.equal(out.next, "tok2");
    assert.deepEqual(mock.requests[0].query, { pageSize: String(API.jobs.page_size), createdAfter: "2026-11-26T09:50:00.000Z", paginationToken: "tok1" });
    mock.on("GET", "/v1/jobs", answers.ok({ jobs: [], nextPaginationToken: "" }));
    assert.deepEqual(await jobsApi.listJobs(client), { jobs: [], next: null }, "an empty list is a list");
    // An answer with no list is no look-up, never an empty one.
    for (const bad of [answers.ok({ jobs: "no", nextPaginationToken: "" }), answers.ok({}), answers.notJson(200)]) {
      mock.on("GET", "/v1/jobs", bad);
      await assert.rejects(jobsApi.listJobs(client, { page_size: 7 }), (e) => e.type === "Internal" && /no list of jobs/.test(e.message));
    }
    assert.equal(mock.requests[mock.requests.length - 1].search, "?pageSize=7");
  });

  test("an asset read gives its signed link, type and size; a 404 or a record without a link is ResultExpired", async () => {
    const { mock, client } = setup();
    mock.on("GET", "/v1/assets/asset_R1", answers.asset("asset_R1"));
    assert.deepEqual(await jobsApi.getAsset(client, "asset_R1"), { asset_id: "asset_R1", url: "https://cdn.cloud.scenario.com/assets/x.png?sig=TESTSIG", mime: "image/png", width: 1024, height: 1024 });
    mock.on("GET", "/v1/assets/asset_R1", answers.notFound("Asset not found"));
    await assert.rejects(jobsApi.getAsset(client, "asset_R1"), (e) => e.type === "ResultExpired" && e.message === "This result is no longer available on Scenario.");
    mock.on("GET", "/v1/assets/asset_R1", answers.ok({ asset: { id: "asset_R1" } }));
    await assert.rejects(jobsApi.getAsset(client, "asset_R1"), (e) => e.type === "ResultExpired");
    mock.on("GET", "/v1/assets/asset_R1", answers.forbidden());
    await assert.rejects(jobsApi.getAsset(client, "asset_R1"), (e) => e.type === "Forbidden");
    await assert.rejects(jobsApi.getAsset(client, "asset_../x"), (e) => e.type === "Internal");
  });

  test("a prompt's text asset gives its preview and whether it is whole; any other asset gives null", async () => {
    const { mock, client } = setup();
    mock.on("GET", "/v1/assets/asset_T1", answers.ok({ asset: { metadata: { preview: "a lighthouse", charCount: 12 } } }));
    assert.deepEqual(await jobsApi.getText(client, "asset_T1"), { text: "a lighthouse", full: true });
    mock.on("GET", "/v1/assets/asset_T1", answers.ok({ asset: { metadata: { preview: "a light", charCount: 120 } } }));
    assert.deepEqual(await jobsApi.getText(client, "asset_T1"), { text: "a light", full: false });
    mock.on("GET", "/v1/assets/asset_T1", answers.ok({ asset: { metadata: { preview: "x", hasFullPreview: true } } }));
    assert.equal((await jobsApi.getText(client, "asset_T1")).full, true);
    mock.on("GET", "/v1/assets/asset_T1", answers.asset("asset_T1"));
    assert.equal(await jobsApi.getText(client, "asset_T1"), null);
    await assert.rejects(jobsApi.getText(client, "nope"), (e) => e.type === "Internal");
  });
});
