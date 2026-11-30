"use strict";
// The paid request (core/scenario/paid.js; SPEC 5.4, PS SPEC 6.1 items 8 and
// 9) on the fake API: every answer is queued, not_sent or uncertain; the
// request leaves exactly once (no retry after a timeout, a 429 or a 5xx),
// with no query string and never the price-check flag.

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const paid = require("../core/scenario/paid.js");
const dryRun = require("../core/scenario/dry-run.js");
const API = require("../shared/scenario-api.json");
const { createMockScenario, clientOn, answers, fastTimers, KEY, SECRET } = require("./helpers/mock-scenario.js");

const PAIR = { key: KEY, secret: SECRET };
const MODEL = "model_test-image";
const BODY = { prompt: "a lighthouse", width: 1024, height: 1024, numOutputs: 1 };
const FLAG = Object.keys(dryRun.DRY_RUN_QUERY)[0];

function setup(answer, extra = {}) {
  const mock = createMockScenario({ accounts: [PAIR] });
  mock.on("*", /^\/v1\/generate/, answer);
  const { client, sleeps } = clientOn(mock, PAIR, extra);
  return { mock, client, sleeps, sent: () => mock.to("/v1/generate") };
}

function noFlag(r) {
  assert.equal(r.search, "", "no query string at all");
  for (const k of Object.keys(r.body || {})) assert.notEqual(k.toLowerCase(), FLAG.toLowerCase());
}

const CASES = [
  ["a 200 with a job", answers.jobAccepted("job_TEST0001", 2), { status: "queued", job_id: "job_TEST0001" }],
  ["a 2xx shaped like a price check (269, no job)", answers.quote(2), { status: "uncertain", alarm: true }],
  ["a 200 without a job", answers.ok({}), { status: "uncertain", alarm: true }],
  ["a 200 whose job has no id", answers.ok({ job: { status: "queued" } }), { status: "uncertain", alarm: false }],
  ["a 200 whose job id is not a job id", answers.ok({ job: { jobId: "../etc" } }), { status: "uncertain", alarm: false }],
  ["a 200 that is not JSON", answers.notJson(200), { status: "uncertain", alarm: false }],
  ["a 400", { status: 400, body: { reason: "Input quality must be one of low, medium, high" } }, { status: "not_sent", type: "InvalidParameter", reason: "Not sent: Input quality must be one of low, medium, high" }],
  ["a 404 for an unknown model", answers.notFound("Model model_x not found"), { status: "not_sent", type: "ModelUnavailable" }],
  ["a 404 for something else", answers.notFound("Asset asset_x not found"), { status: "not_sent", type: "InvalidParameter" }],
  ["a 409", { status: 409, body: { reason: "Conflict" } }, { status: "not_sent", type: "InvalidParameter" }],
  ["a 413", { status: 413, body: { message: "Request Entity Too Large" } }, { status: "not_sent", type: "InvalidParameter" }],
  ["a 422", { status: 422, body: { reason: "Unprocessable" } }, { status: "not_sent", type: "InvalidParameter" }],
  ["a 401", answers.unauthorized(), { status: "not_sent", type: "Unauthorized", reason: "Not sent. Scenario did not accept this key and secret." }],
  ["a 403 for an unknown key", answers.unknownKey(), { status: "not_sent", type: "Unauthorized" }],
  ["a 403", answers.forbidden("Forbidden resource"), { status: "not_sent", type: "Forbidden", reason: "Not sent. Scenario refused this request: Forbidden resource. The key may not have access to this model or action." }],
  ["a 402", answers.paymentRequired(), { status: "not_sent", type: "InsufficientCredits", reason: "Not enough CU for this job. Nothing was sent." }],
  ["a 429 with Retry-After", answers.rateLimited(7), { status: "not_sent", type: "RateLimited", pause_s: 7, reason: "Not sent: Scenario asked to wait 7 s." }],
  ["a 429 with a huge Retry-After", answers.rateLimited(99999), { status: "not_sent", type: "RateLimited", pause_s: 3600 }],
  ["a 429 without Retry-After", answers.rateLimited(), { status: "not_sent", type: "RateLimited", pause_s: API.paid.pause_default_s }],
  ["a 429 with Retry-After 0", answers.rateLimited(0), { status: "not_sent", type: "RateLimited", pause_s: API.paid.pause_default_s }],
  ["a 500", answers.serverError(500), { status: "uncertain" }],
  ["a 502 that is not JSON", answers.notJson(502, "Bad Gateway"), { status: "uncertain" }],
  ["a 503, which reads retry and the paid request does not", answers.serverError(503), { status: "uncertain" }],
  ["a 504", answers.serverError(504), { status: "uncertain" }],
  ["a redirect", answers.redirect("https://elsewhere.example/x"), { status: "uncertain" }],
  ["a redirect handed back as a 302", { status: 302, body: "", headers: { location: "/v1/x" } }, { status: "uncertain" }],
  ["any other status (418)", { status: 418, body: {} }, { status: "uncertain" }],
  ["a lost connection", answers.offline(), { status: "uncertain" }]
];

describe("m3: the paid request", () => {
  for (const [label, answer, want] of CASES) {
    test(`after ${label}, the paid request is ${want.status}${want.type ? ` (${want.type})` : ""}, sent exactly once with no flag`, async () => {
      const { client, sent, mock } = setup(answer);
      const out = await paid.submit(client, MODEL, BODY);
      assert.equal(out.status, want.status);
      if (want.job_id) assert.equal(out.job_id, want.job_id);
      if ("alarm" in want) assert.equal(!!out.alarm, want.alarm);
      if (want.type) assert.equal(out.error.type, want.type);
      if (want.pause_s !== undefined) assert.equal(out.pause_s, want.pause_s);
      if (want.reason) assert.equal(out.reason, want.reason);
      if (want.status === "uncertain") assert.match(out.reason, /A job may exist\.$/);
      assert.equal(sent().length, 1, "exactly one request");
      assert.equal(mock.requests.length, 1, "and nothing else, a redirect target included");
      noFlag(sent()[0]);
      assert.deepEqual(sent()[0].body, BODY);
      assert.equal(sent()[0].method, "POST");
      assert.equal(sent()[0].path, `/v1/generate/custom/${MODEL}`);
    });
  }

  test("a queued answer carries the job and the quote fields as Scenario sent them", async () => {
    const { client } = setup(answers.jobAccepted("job_TEST0002", 3));
    const out = await paid.submit(client, MODEL, BODY);
    assert.equal(out.http, 200);
    assert.deepEqual(out.quote, { cost: 3, discount: 0 });
    assert.equal(out.job.jobId, "job_TEST0002");
  });

  test("no answer within 60 s is uncertain, and the request is never sent again", async () => {
    const timers = fastTimers();
    const { client, sent, sleeps } = setup(answers.timeout(), { timers });
    const out = await paid.submit(client, MODEL, BODY);
    assert.equal(out.status, "uncertain");
    assert.equal(out.reason, "Scenario did not answer within 60 s. A job may exist.");
    assert.equal(timers.asked[0], API.paid.timeout_ms);
    // A retry would be planned by a sleep or a second timer, both recorded: let pending work run, with no real wait.
    for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
    assert.equal(sent().length, 1, "never retried");
    assert.deepEqual(timers.asked, [API.paid.timeout_ms], "one timer, for the one request");
    assert.deepEqual(sleeps, [], "no wait for a retry was even planned");
  });

  test("a flagged body, a bad model id or a missing body is refused before anything is sent", async () => {
    const { client, sent } = setup(answers.jobAccepted());
    for (const body of [{ ...BODY, [FLAG]: true }, { ...BODY, [FLAG.toUpperCase()]: "true" }, { ...BODY, [FLAG.toLowerCase()]: "api" }]) {
      await assert.rejects(paid.submit(client, MODEL, body), (e) => e.type === "Internal" && e.message === "A paid request never carries the price-check flag.");
    }
    for (const body of [null, [], "text", 5]) await assert.rejects(paid.submit(client, MODEL, body), (e) => e.type === "Internal");
    for (const id of ["model_../x", "x", "", "model_", "model_a/b", "model_a?dryRun=true", null]) await assert.rejects(paid.submit(client, id, BODY), (e) => e.type === "InvalidParameter", String(id));
    assert.equal(sent().length, 0, "nothing left the panel");
  });

  test("a refusal raised before sending is thrown, never read as a lost answer", async () => {
    const fake = { request: async () => { const e = new Error("refused"); e.beforeSend = true; e.type = "NotSignedIn"; throw e; } };
    await assert.rejects(paid.submit(fake, MODEL, BODY), (e) => e.type === "NotSignedIn");
  });

  test("the paid request goes through the one function meant for it: only paid.js names the paid marker among the scenario and auth modules", () => {
    const dirs = ["../core/scenario", "../core/auth", "../core/util"];
    const users = [];
    for (const d of dirs) {
      for (const f of fs.readdirSync(path.join(__dirname, d))) {
        const src = fs.readFileSync(path.join(__dirname, d, f), "utf8");
        if (/PAID_REQUEST/.test(src)) users.push(`${path.basename(d)}/${f}`);
      }
    }
    assert.deepEqual(users.sort(), ["scenario/client.js", "scenario/paid.js"], "the client checks the marker; only paid.js sends it");
    const src = fs.readFileSync(path.join(__dirname, "../core/scenario/paid.js"), "utf8");
    assert.equal((src.match(/paid: PAID_REQUEST/g) || []).length, 1, "one call site sends it");
    assert.ok(!/dryrun/i.test(src.replace(/DRY_RUN_QUERY/g, "")), "paid.js never spells the flag");
    assert.equal(Object.isFrozen(paid.PAID_REQUEST), true);
  });

  test("classifyError reads an error without a status as uncertain and keeps its text", () => {
    const out = paid.classifyError({ message: "Something odd." });
    assert.equal(out.status, "uncertain");
    assert.equal(out.reason, "Something odd. A job may exist.");
    assert.equal(paid.classifyError(null).reason, "No answer from Scenario. A job may exist.");
  });

  test("job ids are checked by shape", () => {
    for (const ok of ["job_a", "job_ABC-123_x"]) assert.equal(paid.validJobId(ok), true, ok);
    for (const bad of ["job_", "job_a/b", "JOB_a", "job_" + "a".repeat(129), null, 5]) assert.equal(paid.validJobId(bad), false, String(bad));
  });

  // The text "This key's or this plan's CU limit is reached. Nothing was sent." (PS SPEC 6.1 item 9) has no
  // rule in v1: Scenario's wording for a key or plan limit was never measured, so such a refusal reads
  // "Not enough CU" (402) or "asked to wait" (429). To measure live with a limited key (SPEC 5.4).
});
