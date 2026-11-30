"use strict";
// Price checks (core/scenario/dry-run.js; SPEC 5.4, PS SPEC 6.1 items 1 and
// 4): one frozen constant, the exact query string on every price check, the
// answer's price read strictly, a job in the answer as an alarm, refusals.

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const dryRun = require("../core/scenario/dry-run.js");
const { createMockScenario, clientOn, answers, fastTimers, KEY, SECRET } = require("./helpers/mock-scenario.js");

const PAIR = { key: KEY, secret: SECRET };
const MODEL = "model_test-image";
const BODY = { prompt: "a lighthouse", width: 1024, height: 1024 };

function setup(...list) {
  const mock = createMockScenario({ accounts: [PAIR] });
  mock.on("POST", `/v1/generate/custom/${MODEL}`, ...list);
  const { client } = clientOn(mock, PAIR, { timers: fastTimers() });
  return { mock, client };
}

describe("m3: price checks", () => {
  test("the flag is one frozen constant, and the core spells its name in dry-run.js only", () => {
    assert.ok(Object.isFrozen(dryRun.DRY_RUN_QUERY));
    assert.deepEqual({ ...dryRun.DRY_RUN_QUERY }, { dryRun: "true" });
    assert.equal(dryRun.DRY_RUN_SEARCH, "?dryRun=true");
    const hits = [];
    const walk = (d) => {
      for (const n of fs.readdirSync(d)) {
        const f = path.join(d, n);
        if (fs.statSync(f).isDirectory()) walk(f);
        else if (/\.js$/.test(n) && /dryRun/.test(fs.readFileSync(f, "utf8").replace(/DRY_RUN/g, ""))) hits.push(path.relative(path.join(__dirname, ".."), f));
      }
    };
    walk(path.join(__dirname, "../core"));
    assert.deepEqual(hits, [path.join("core", "scenario", "dry-run.js")]);
  });

  test("a price check is a POST with exactly ?dryRun=true and the body as given, and its price is read", async () => {
    const { mock, client } = setup(answers.quote(2.5, { creativeUnitsDiscount: 0.5, costDetails: { "custom-generation": 2.5, odd: "x", inf: null } }));
    const q = await dryRun.priceCheck(client, MODEL, BODY);
    assert.deepEqual(q, { cost: 2.5, discount: 0.5, details: { "custom-generation": 2.5 } });
    const r = mock.requests[0];
    assert.equal(r.method, "POST");
    assert.equal(r.path, `/v1/generate/custom/${MODEL}`);
    assert.equal(r.search, dryRun.DRY_RUN_SEARCH);
    assert.deepEqual(r.body, BODY);
  });

  test("an exact zero is a valid price", async () => {
    const { client } = setup(answers.quote(0));
    assert.equal((await dryRun.priceCheck(client, MODEL, BODY)).cost, 0);
  });

  test("a price that is a string, negative, NaN, infinite, null or missing is refused as an answer with no price", () => {
    for (const cost of ["2", "", -1, -0.001, NaN, Infinity, null, undefined, true, [2], { n: 2 }]) {
      const body = { creativeUnitsDiscount: 0 };
      if (cost !== undefined) body.creativeUnitsCost = cost;
      assert.throws(() => dryRun.classify({ status: 269, body }), (e) => e.type === "Internal" && /had no price \(HTTP 269\)/.test(e.message), String(cost));
    }
    for (const res of [null, { status: 200, body: null }, { status: 200, body: "2" }]) assert.throws(() => dryRun.classify(res), (e) => e.type === "Internal");
  });

  test("a discount that is not a finite number reads as 0, and details keep finite numbers only", () => {
    for (const d of ["1", NaN, Infinity, null, undefined]) assert.equal(dryRun.classify({ status: 269, body: { creativeUnitsCost: 3, creativeUnitsDiscount: d } }).discount, 0, String(d));
    assert.deepEqual(dryRun.classify({ status: 269, body: { creativeUnitsCost: 3, costDetails: [1, 2] } }).details, {});
    assert.deepEqual(dryRun.classify({ status: 269, body: { creativeUnitsCost: 3, costDetails: { a: 1, b: "2", c: NaN, d: -1 } } }).details, { a: 1, d: -1 });
  });

  test("a discount below zero, or one that is not a finite number, is read as no discount", () => {
    for (const d of [-1, -0.001, NaN, Infinity, "2", null]) {
      const out = dryRun.classify({ status: 200, body: { creativeUnitsCost: 12, creativeUnitsDiscount: d } });
      assert.equal(out.discount, 0, String(d));
      assert.equal(out.cost, 12);
    }
    assert.equal(dryRun.classify({ status: 200, body: { creativeUnitsCost: 12, creativeUnitsDiscount: 2 } }).discount, 2);
  });

  test("a job id anywhere in the answer is the DryRunCreatedJob alarm, with the id when it is readable", () => {
    const cases = [
      [{ job: { jobId: "job_TEST1" }, creativeUnitsCost: 2 }, "job_TEST1"],
      [{ job: { id: "job_TEST2" } }, "job_TEST2"],
      [{ jobId: "job_TEST3", creativeUnitsCost: 2 }, "job_TEST3"],
      [{ job_id: "job_TEST4" }, "job_TEST4"],
      [{ job: {}, creativeUnitsCost: 2 }, null],
      [{ job: "job_TEST5", creativeUnitsCost: 2 }, null],
      [{ job: { jobId: 5 }, creativeUnitsCost: 2 }, null],
      [{ job: { jobId: "", id: "job_TEST6" }, creativeUnitsCost: 1 }, "job_TEST6"],
      [{ job: { jobId: "", id: "" }, creativeUnitsCost: 1 }, null],
      [{ jobId: "", creativeUnitsCost: 1 }, null],
      [{ job_id: "", creativeUnitsCost: 1 }, null]
    ];
    for (const [body, id] of cases) {
      assert.throws(() => dryRun.classify({ status: 200, body }), (e) => {
        assert.equal(e.type, "DryRunCreatedJob");
        assert.equal(e.message, "A price check created a job on Scenario. Price checks are stopped until After Effects restarts.");
        assert.equal(e.jobId, id);
        return true;
      }, JSON.stringify(body));
    }
    assert.equal(dryRun.classify({ status: 269, body: { job: null, creativeUnitsCost: 1 } }).cost, 1, "a null job is no job");
  });

  test("Scenario's refusals read as the input's problem, a missing model or a missing asset", async () => {
    const cases = [
      [{ status: 400, body: { reason: "Input image is required" } }, "InvalidParameter", false, "Scenario refused the price check: Input image is required"],
      [answers.notFound("Model model_x not found"), "ModelUnavailable", false],
      [answers.notFound("Asset asset_x not found"), "InvalidParameter", true],
      [answers.notFound("Route not found"), "Internal", undefined],
      [answers.forbidden("Forbidden resource"), "Forbidden", undefined],
      [answers.unauthorized(), "Unauthorized", undefined],
      [answers.paymentRequired(), "Internal", undefined],
      [answers.offline(), "Offline", undefined]
    ];
    for (const [answer, type, assetMissing, message] of cases) {
      const { client } = setup(answer);
      await assert.rejects(dryRun.priceCheck(client, MODEL, BODY), (e) => {
        assert.equal(e.type, type, JSON.stringify(answer));
        if (assetMissing !== undefined) assert.equal(e.assetMissing, assetMissing);
        if (message) assert.equal(e.message, message);
        return true;
      });
    }
  });

  test("a price check is never retried, after a 429, a 503 or a timeout", async () => {
    for (const a of [answers.rateLimited(1), answers.serverError(503), answers.timeout()]) {
      const { client, mock } = setup(a);
      await assert.rejects(dryRun.priceCheck(client, MODEL, BODY));
      assert.equal(mock.requests.length, 1);
    }
  });

  test("a model id that is not one is refused before sending", async () => {
    const { client, mock } = setup(answers.quote(1));
    for (const id of ["model_../x", "model_a/b", "model_a..b", "mdl_x", "model_", "", null, "model_a?x"]) {
      await assert.rejects(dryRun.priceCheck(client, id, BODY), (e) => e.type === "InvalidParameter", String(id));
    }
    assert.equal(mock.requests.length, 0);
    assert.equal(dryRun.validModelId("model_openai-gpt-image-2.5_x"), true);
  });
});
