"use strict";
// Quotes (SPEC 5.4, PS SPEC 6.1 items 1, 4, 5): one price check prices one
// exact body; the quote is single use, lasts 120 s and is bound to a
// fingerprint of model, parameters (reference included), target, project and
// key. A changed input, an expired quote, a used quote or a quote for another
// key can never pay. The price check is a dry run with the one frozen flag.

const test = require("node:test");
const assert = require("node:assert/strict");
const quotesMod = require("../core/money/quotes.js");
const dryRun = require("../core/scenario/dry-run.js");
const paid = require("../core/scenario/paid.js");
const { createClock, createRandom, createScenario, scenarioError, offline, KEY_HASH, OTHER_KEY_HASH, MODEL, PROMPT } = require("./helpers/fakes-jobs.js");

const TARGET = { project_path: "/Users/test/Projects/spot.aep", comp_id: 1, layer_id: 7, mode: "above" };
const BODY = () => ({ width: 1024, height: 1024, numOutputs: 1, prompt: PROMPT });

function setup(opts = {}) {
  const clock = createClock();
  const scenario = createScenario();
  const acc = { key_hash: KEY_HASH };
  const alarms = [];
  let stopped = false;
  const quotes = quotesMod.createQuotes({
    client: scenario.client,
    account: () => (acc.key_hash ? { key_hash: acc.key_hash } : null),
    random: createRandom(),
    now: clock.now,
    stopped: () => stopped,
    onAlarm: (jobId, req, account) => {
      alarms.push({ jobId, req, account });
      stopped = true;
    },
    ...opts
  });
  const req = (over = {}) => ({ model_id: MODEL, body: BODY(), target: TARGET, project: TARGET.project_path, ...over });
  const fp = (over = {}) => quotes.fingerprintOf(req(over));
  return { clock, scenario, acc, alarms, quotes, req, fp };
}

function cost(cu, extra = {}) {
  return { status: 269, body: { creativeUnitsCost: cu, creativeUnitsDiscount: 0, costDetails: {}, ...extra } };
}

test("a price check is one dry-run POST with the frozen flag object, never the paid marker, and its body is the exact body asked for", async () => {
  const s = setup();
  s.scenario.prices.push(cost(12));
  await s.quotes.check(s.req());
  const posts = s.scenario.posts();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].path, "/generate/custom/" + MODEL);
  assert.equal(posts[0].opts.query, dryRun.DRY_RUN_QUERY, "the frozen constant itself, by identity");
  assert.equal(posts[0].opts.priceCheck, true);
  assert.equal(posts[0].opts.paid, undefined);
  assert.notEqual(posts[0].opts.paid, paid.PAID_REQUEST);
  assert.deepEqual(posts[0].opts.body, BODY());
});

test("a quote carries the price as an exact string, in thousandths, with its label, and expires 120 s after it was issued", async () => {
  const s = setup();
  s.scenario.prices.push(cost(12.5, { creativeUnitsDiscount: 1.5 }));
  const q = await s.quotes.check(s.req());
  assert.match(q.id, /^quote_[0-9a-f]{24}$/);
  assert.equal(q.cost, "12.5");
  assert.equal(q.cost_t, 12500);
  assert.equal(q.cost_max, null);
  assert.equal(q.price_kind, "exact");
  assert.equal(q.label, "12.5 CU");
  assert.equal(q.discount, 1.5);
  assert.equal(q.issued_at, s.clock.now());
  assert.equal(q.expires_at, s.clock.now() + 120000);
  assert.equal(quotesMod.TTL_MS, 120000);
  assert.equal(q.used, false);
  assert.equal(q.body_hash, quotesMod.bodyHash(BODY()));
});

test("a price of zero gives a quote that reads Free and can still be taken once", async () => {
  const s = setup();
  s.scenario.prices.push(cost(0));
  const q = await s.quotes.check(s.req());
  assert.equal(q.label, "Free");
  assert.equal(q.cost, "0");
  const taken = s.quotes.take(q.id, s.fp());
  assert.equal(taken.cost, "0");
  assert.throws(() => s.quotes.take(q.id, s.fp()), (e) => e.type === "QuoteInvalid" && e.why === "used");
});

test("a range quote reads N to M CU; a range whose top is missing or below the price becomes a from price", async () => {
  const s = setup();
  s.scenario.prices.push(cost(2));
  const r = await s.quotes.check(s.req({ price_kind: "range", max_cu: 5.5 }));
  assert.equal(r.price_kind, "range");
  assert.equal(r.label, "2 to 5.5 CU");
  assert.equal(r.cost_max, "5.5");
  assert.equal(r.max_t, 5500);
  const noTop = await s.quotes.check(s.req({ price_kind: "range" }));
  assert.equal(noTop.price_kind, "from");
  assert.equal(noTop.label, "from 2 CU");
  const lowTop = await s.quotes.check(s.req({ price_kind: "range", max_cu: 1.999 }));
  assert.equal(lowTop.price_kind, "from");
  const equal = await s.quotes.check(s.req({ price_kind: "range", max_cu: 2 }));
  assert.equal(equal.label, "2 to 2 CU");
});

test("a from quote reads from N CU", async () => {
  const s = setup();
  s.scenario.prices.push(cost(80));
  const q = await s.quotes.check(s.req({ price_kind: "from" }));
  assert.equal(q.price_kind, "from");
  assert.equal(q.label, "from 80 CU");
});

test("a price kind the code does not know is treated as a from price, so the charge is never read as fixed and the confirmation always opens", async () => {
  const s = setup();
  s.scenario.prices.push(cost(80));
  const q = await s.quotes.check(s.req({ price_kind: "per_second" }));
  assert.equal(q.price_kind, "from");
  assert.equal(q.label, "from 80 CU");
  // No kind at all (the shipped models.json names none) stays exact.
  const plain = await s.quotes.check(s.req());
  assert.equal(plain.price_kind, "exact");
});

test("a quote is single use: the second take is refused before anything is sent", async () => {
  const s = setup();
  const q = await s.quotes.check(s.req());
  const taken = s.quotes.take(q.id, s.fp());
  assert.equal(taken.used, true);
  assert.throws(
    () => s.quotes.take(q.id, s.fp()),
    (e) => e.type === "QuoteInvalid" && e.why === "used" && e.beforeSend === true
  );
  assert.equal(s.quotes.refusal(q.id, s.fp()), "used");
});

test("a quote pays until 119.999 s and is expired at exactly 120 s", async () => {
  const s = setup();
  const q = await s.quotes.check(s.req());
  await s.clock.advance(119999);
  assert.equal(s.quotes.refusal(q.id, s.fp()), null);
  await s.clock.advance(1);
  assert.equal(s.quotes.refusal(q.id, s.fp()), "expired");
  assert.throws(() => s.quotes.take(q.id, s.fp()), (e) => e.why === "expired" && e.beforeSend === true);
  assert.equal(s.quotes.get(q.id).used, false, "an expired quote is not marked used");
});

test("an expired quote is never made valid again by a new price check: the new check makes a new quote", async () => {
  const s = setup();
  const q1 = await s.quotes.check(s.req());
  await s.clock.advance(120000);
  const q2 = await s.quotes.check(s.req());
  assert.notEqual(q1.id, q2.id);
  assert.equal(s.quotes.refusal(q1.id, s.fp()), "expired");
  assert.equal(s.quotes.refusal(q2.id, s.fp()), null);
});

test("a quote is bound to its model, every parameter, the reference, the target, the project and the key: any change refuses it", async () => {
  const s = setup();
  const q = await s.quotes.check(s.req());
  const changes = {
    model: { model_id: "model_openai-gpt-image-2-6-sunburst" },
    prompt: { body: { ...BODY(), prompt: PROMPT + "." } },
    width: { body: { ...BODY(), width: 1040 } },
    added: { body: { ...BODY(), seed: 1 } },
    reference: { body: { ...BODY(), referenceImages: ["asset_ref1"] } },
    layer: { target: { ...TARGET, layer_id: 8 } },
    comp: { target: { ...TARGET, comp_id: 2 } },
    mode: { target: { ...TARGET, mode: "replace" } },
    project: { project: "/Users/test/Projects/other.aep" }
  };
  for (const [name, over] of Object.entries(changes)) {
    assert.equal(s.quotes.refusal(q.id, s.fp(over)), "changed", name);
    assert.throws(() => s.quotes.take(q.id, s.fp(over)), (e) => e.why === "changed", name);
  }
  assert.equal(s.quotes.refusal(q.id, s.fp()), null, "the unchanged request can still pay");
});

test("a reference swapped for another uploaded asset refuses the quote", async () => {
  const s = setup();
  const withRef = { body: { ...BODY(), referenceImages: ["asset_ref1"] } };
  const q = await s.quotes.check(s.req(withRef));
  assert.equal(s.quotes.refusal(q.id, s.fp(withRef)), null);
  assert.equal(s.quotes.refusal(q.id, s.fp({ body: { ...BODY(), referenceImages: ["asset_ref2"] } })), "changed");
});

test("the fingerprint does not depend on the order of keys in the body", async () => {
  const s = setup();
  const q = await s.quotes.check(s.req());
  const reordered = { prompt: PROMPT, numOutputs: 1, height: 1024, width: 1024 };
  assert.equal(s.quotes.refusal(q.id, s.fp({ body: reordered })), null);
});

test("a quote made for one key can never pay for another key, nor when no key is signed in", async () => {
  const s = setup();
  const q = await s.quotes.check(s.req());
  s.acc.key_hash = OTHER_KEY_HASH;
  assert.equal(s.quotes.refusal(q.id, s.fp()), "changed");
  s.acc.key_hash = null;
  assert.equal(s.quotes.fingerprintOf(s.req()), null);
  assert.equal(s.quotes.refusal(q.id, s.fp()), "changed");
  assert.throws(() => s.quotes.take(q.id, s.fp()), (e) => e.why === "changed");
});

test("an unknown quote id is refused", () => {
  const s = setup();
  assert.equal(s.quotes.refusal("quote_000000000000000000000000", "x"), "unknown");
  assert.throws(() => s.quotes.take("quote_nope", "x"), (e) => e.type === "QuoteInvalid" && e.why === "unknown");
});

test("take returns the exact body that was priced, even when the caller changed its own copy after the check", async () => {
  const s = setup();
  const body = BODY();
  const q = await s.quotes.check(s.req({ body }));
  body.width = 4096;
  body.prompt = "something else";
  const taken = s.quotes.take(q.id, s.fp());
  assert.deepEqual(taken.body, BODY());
  assert.equal(taken.body_hash, quotesMod.bodyHash(BODY()));
  // And the body handed out is a copy: changing it changes nothing kept.
  taken.body.width = 1;
  assert.equal(s.quotes.get(q.id).body_hash, quotesMod.bodyHash(BODY()));
});

test("a quote view never carries the body, so nothing but take hands out what will be sent", async () => {
  const s = setup();
  const q = await s.quotes.check(s.req());
  assert.equal(q.body, undefined);
  assert.equal(s.quotes.get(q.id).body, undefined);
});

test("two price checks racing give two quotes, each bound to its own inputs: the older answer cannot pay for the newer inputs", async () => {
  const s = setup();
  let release;
  const slow = new Promise((r) => (release = r));
  s.scenario.prices.push(async () => {
    await slow;
    return cost(10);
  });
  s.scenario.prices.push(cost(14));
  const oldReq = s.req();
  const newReq = s.req({ body: { ...BODY(), width: 2048 } });
  const pOld = s.quotes.check(oldReq);
  const qNew = await s.quotes.check(newReq);
  release();
  const qOld = await pOld;
  assert.equal(qNew.label, "14 CU");
  assert.equal(qOld.label, "10 CU");
  const fpNew = s.quotes.fingerprintOf(newReq);
  assert.equal(s.quotes.refusal(qOld.id, fpNew), "changed", "the late, older price can never pay for what is now on screen");
  assert.equal(s.quotes.refusal(qNew.id, fpNew), null);
});

test("a price check that gets no answer makes no quote and the error says Offline", async () => {
  const s = setup();
  s.scenario.prices.push(offline());
  await assert.rejects(s.quotes.check(s.req()), (e) => e.type === "Offline");
  assert.equal(s.scenario.posts().length, 1, "not retried");
});

test("a price answer with no price (Unknown) makes no quote", async () => {
  const s = setup();
  s.scenario.prices.push({ status: 269, body: { creativeUnitsDiscount: 0 } });
  await assert.rejects(s.quotes.check(s.req()), (e) => e.type === "Internal" && /no price/.test(e.message));
  s.scenario.prices.splice(0, 1, { status: 269, body: { creativeUnitsCost: -1 } });
  await assert.rejects(s.quotes.check(s.req()), (e) => e.type === "Internal");
  s.scenario.prices.splice(0, 1, { status: 269, body: { creativeUnitsCost: "12" } });
  await assert.rejects(s.quotes.check(s.req()), (e) => e.type === "Internal");
});

test("Scenario refusing a price check (400, 404 model) gives the refusal and no quote", async () => {
  const s = setup();
  s.scenario.prices.push(scenarioError(400, "Input width must be at most 3840"));
  await assert.rejects(s.quotes.check(s.req()), (e) => e.type === "InvalidParameter");
  s.scenario.prices.splice(0, 1, scenarioError(404, "Model model_x not found"));
  await assert.rejects(s.quotes.check(s.req()), (e) => e.type === "ModelUnavailable");
});

test("the alarm names the account the price check was sent with, also when another one is saved before the answer", async () => {
  const s = setup();
  s.scenario.prices.push(() => {
    s.acc.key_hash = "f".repeat(64); // another key or project is saved while the check is on its way
    return { status: 200, body: { creativeUnitsCost: 12, job: { jobId: "job_madebymistake" } } };
  });
  await assert.rejects(s.quotes.check(s.req()), (e) => e.type === "DryRunCreatedJob");
  assert.deepEqual(s.alarms[0].account, { key_hash: KEY_HASH });
});

test("a price check that comes back with a job id raises the alarm with that job id and stops every later price check", async () => {
  const s = setup();
  s.scenario.prices.push({ status: 200, body: { creativeUnitsCost: 12, job: { jobId: "job_madebymistake" } } });
  await assert.rejects(s.quotes.check(s.req()), (e) => e.type === "DryRunCreatedJob" && e.jobId === "job_madebymistake");
  assert.equal(s.alarms.length, 1);
  assert.equal(s.alarms[0].jobId, "job_madebymistake");
  assert.deepEqual(s.alarms[0].req.body, BODY());
  await assert.rejects(s.quotes.check(s.req()), (e) => e.type === "DryRunCreatedJob");
  assert.equal(s.scenario.posts().length, 1, "no price check left after the alarm");
});

test("a price check while signed out is refused before anything is sent", async () => {
  const s = setup();
  s.acc.key_hash = null;
  await assert.rejects(s.quotes.check(s.req()), (e) => e.type === "NotSignedIn" && e.beforeSend === true);
  assert.equal(s.scenario.calls.length, 0);
});

test("quotes older than ten minutes are forgotten at the next check, and forget() drops them all", async () => {
  const s = setup();
  const q = await s.quotes.check(s.req());
  await s.clock.advance(10 * 60 * 1000 + 1);
  const live = await s.quotes.check(s.req());
  assert.equal(s.quotes.get(q.id), null);
  assert.equal(s.quotes.refusal(q.id, s.fp()), "unknown");
  assert.ok(s.quotes.get(live.id), "the new quote is kept");
  assert.equal(s.quotes.refusal(live.id, s.fp()), null, "and usable");
  s.quotes.forget();
  assert.equal(s.quotes.get(live.id), null);
  assert.equal(s.quotes.refusal(live.id, s.fp()), "unknown");
});
