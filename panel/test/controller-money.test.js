"use strict";
// The controller's money rules (SPEC 5.4): the only code that sends a paid
// request is generate() and confirm(); a click with no valid price asks for a
// price and spends nothing; one click sends at most one paid request; the
// ledger row is on disk before the request leaves; every ending of the paid
// request is recorded without ever writing off a request that may have run;
// and no key, secret, Authorization header or prompt leaks to a file, a log,
// diagnostics or After Effects. A paid request is any POST to /v1/generate
// without the price-check query, counted by the mock Scenario.

const test = require("node:test");
const assert = require("node:assert/strict");
const { createWorld, target, KEY, SECRET, BASIC, PROMPT, VERSION, answers, flush } = require("./helpers/fakes-controller.js");
const { projectRecord } = require("./helpers/mock-scenario.js");
const { T } = require("../core/texts.js");
const sha = require("../core/util/sha256.js");
const utf8 = require("../core/util/utf8.js");
const modelsData = require("../shared/models.json");

const SECOND_MODEL = modelsData.image[1].id;
const KEY2 = "api_TESTKEY0002";
const SECRET2 = "secret_TESTSECRET0002";

function hashText(t) {
  return sha.toHex(sha.sha256(utf8.encode(t)));
}

async function quotedWorld(opts) {
  const w = createWorld(opts);
  await w.quoted();
  assert.equal(w.ctl.view().button.enabled, true, "a valid quote is on screen");
  return w;
}

// Runs fn with the default image model given another price kind, then puts
// the data back as it was.
async function withPriceKind(kind, maxCu, fn) {
  const m = modelsData.image[0];
  const had = { kind: Object.prototype.hasOwnProperty.call(m, "price_kind"), max: Object.prototype.hasOwnProperty.call(m, "price_max_cu") };
  const old = { kind: m.price_kind, max: m.price_max_cu };
  m.price_kind = kind;
  m.price_max_cu = maxCu;
  try {
    return await fn();
  } finally {
    if (had.kind) m.price_kind = old.kind;
    else delete m.price_kind;
    if (had.max) m.price_max_cu = old.max;
    else delete m.price_max_cu;
  }
}

// Makes the data folder's writes throw while when(name) is true.
function breakWrites(w, when) {
  const orig = w.data.host.writeDataAtomic;
  w.data.host.writeDataAtomic = async (name, text) => {
    if (when(name, text)) throw new Error("ENOSPC: no space left on device");
    return orig(name, text);
  };
}

function memRow(w) {
  const rows = w.ctl.view().jobs;
  assert.equal(rows.length, 1, "one row");
  return rows[0];
}

function diskRow(w) {
  const rows = w.disk();
  assert.equal(rows.length, 1, "one row on disk");
  return rows[0];
}

// ---- only the two clicks spend

const NOT_PAYING = {
  "refresh with the same target": (w) => w.ctl.refresh(),
  "refresh with another target": async (w) => {
    w.host.state.target = target({ layer: { id: 9, name: "Other" } });
    await w.ctl.refresh();
  },
  setPrompt: (w) => w.ctl.setPrompt("another prompt"),
  setKind: (w) => w.ctl.setKind("video"),
  setModel: (w) => w.ctl.setModel(SECOND_MODEL),
  setMode: (w) => w.ctl.setMode("replace"),
  "setReference on": (w) => w.ctl.setReference(true),
  "setReference off": (w) => w.ctl.setReference(false),
  priceRows: (w) => w.ctl.priceRows(),
  retryPrice: (w) => w.ctl.retryPrice(),
  cancelConfirm: (w) => w.ctl.cancelConfirm(),
  saveAndTest: (w) => w.ctl.saveAndTest(KEY, SECRET),
  testConnection: (w) => w.ctl.testConnection(),
  signOut: (w) => w.ctl.signOut(),
  setBridge: (w) => w.ctl.setBridge("agents_may_modify", true),
  setConfirmAbove: (w) => w.ctl.setConfirmAbove(1),
  "diagnostics, view, copy and open": async (w) => {
    w.ctl.diagnostics();
    w.ctl.view();
    await w.ctl.copy("diagnostics");
    await w.ctl.open("get_help");
  },
  "a bridge answer that names a paid action": async (w) => {
    w.host.on("ping", { ok: true, result: { version: VERSION, scripting_pref: true, generate: true, confirm: true, panel: { price_checks_stopped: false } } });
    w.host.on("target", { ok: true, result: Object.assign(target(), { generate: true, approved_cost: "12" }) });
    await w.ctl.refresh();
  },
  "a timer tick of ten minutes": (w) => w.clock.advance(600000),
  "the reference capture and upload click path without the second click": async (w) => {
    await w.ctl.setReference(true);
    await w.settle();
    await w.ctl.generate();
    await w.settle();
    assert.equal(w.uploads().length, 1, "the first click uploaded the reference");
  }
};

for (const [name, act] of Object.entries(NOT_PAYING)) {
  test(`with a valid quote on screen, ${name} sends no paid request`, async () => {
    const w = await quotedWorld();
    await act(w);
    await w.settle(130000);
    await w.ctl.refresh();
    await w.settle(130000);
    assert.equal(w.paid().length, 0);
  });
}

test("job actions and ledger changes send no paid request beyond the one click that paid", async () => {
  const w = await quotedWorld();
  w.scen.paid.push(answers.timeout());
  const p = w.ctl.generate();
  await flush();
  await w.clock.advance(60000);
  await p;
  assert.equal(w.paid().length, 1);
  const id = memRow(w).id;
  await w.settle(600);
  for (const a of ["check_again", "link", "mark_not_sent", "place", "place_here", "resume", "dismiss", "copy_error", "unknown_action"]) {
    await w.ctl.job(a, id, "job_TESTLINK0001");
    await w.settle(130000);
  }
  await w.ctl.job("check_again", "no-such-row");
  assert.equal(w.paid().length, 1, "still the one paid request of the click");
});

// ---- a click with no valid price asks for one

test("generate with no price yet asks for a price and sends nothing paid", async () => {
  const w = createWorld();
  await w.start();
  w.ctl.setPrompt(PROMPT);
  const before = w.priceChecks().length;
  await w.ctl.generate();
  assert.equal(w.paid().length, 0);
  assert.equal(w.priceChecks().length, before + 1, "the click checked the price");
});

test("generate on a price older than 120 s checks the price again and sends nothing paid", async () => {
  const w = await quotedWorld();
  await w.clock.advance(120000);
  assert.equal(w.ctl.view().price_expired, true);
  const before = w.priceChecks().length;
  await w.ctl.generate();
  assert.equal(w.paid().length, 0);
  assert.equal(w.priceChecks().length, before + 1);
  assert.equal(w.ctl.view().price_expired, false, "a fresh price is on screen");
});

test("generate on a price made for another prompt sends nothing paid", async () => {
  const w = await quotedWorld();
  w.ctl.setPrompt("another prompt");
  await w.ctl.generate();
  assert.equal(w.paid().length, 0);
});

test("a price that comes back after the prompt changed is never shown and never pays", async () => {
  const w = createWorld();
  await w.start();
  let once = true;
  w.scen.beforePrice.push(() => {
    if (once) {
      once = false;
      w.ctl.setPrompt("changed while the price was asked");
    }
  });
  w.ctl.setPrompt(PROMPT);
  await w.clock.advance(600);
  // The stale answer is dropped; the debounce of the new prompt has not run.
  assert.notEqual(w.ctl.view().button.label, "Add image above · 12 CU");
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.paid().length, 0);
});

test("generate on a price made for another model sends nothing paid", async () => {
  const w = await quotedWorld();
  w.ctl.setModel(SECOND_MODEL);
  await w.ctl.generate();
  assert.equal(w.paid().length, 0);
});

test("generate on a price made for another target layer sends nothing paid", async () => {
  const w = await quotedWorld();
  w.host.state.target = target({ layer: { id: 9 } });
  await w.ctl.refresh();
  await w.ctl.generate();
  assert.equal(w.paid().length, 0);
});

test("generate on a price made for another After Effects project sends nothing paid", async () => {
  const w = await quotedWorld();
  w.host.state.target = target({ project: { path: "/Users/test/Projects/other.aep", name: "other.aep" } });
  await w.ctl.refresh();
  await w.ctl.generate();
  assert.equal(w.paid().length, 0);
});

test("generate on a price made with another key sends nothing paid", async () => {
  const w = await quotedWorld();
  w.mock.accounts.push({ key: KEY2, secret: SECRET2, projects: [projectRecord(KEY2)] });
  const out = await w.ctl.saveAndTest(KEY2, SECRET2);
  assert.equal(out.ok, true);
  await w.ctl.generate();
  assert.equal(w.paid().length, 0);
});

// ---- one click, one paid request

test("two generate clicks without waiting send one paid request", async () => {
  const w = await quotedWorld();
  const a = w.ctl.generate();
  const b = w.ctl.generate();
  await Promise.all([a, b]);
  await w.settle();
  assert.equal(w.paid().length, 1);
});

test("the kind changed while the target is held: the row records the kind of the request that was paid", async () => {
  const w = await quotedWorld();
  let release;
  const gate = new Promise((r) => (release = r));
  w.host.on("hold", async () => {
    await gate;
    return { ok: true, result: { token: "holdtoken_TEST0001" } };
  });
  const click = w.ctl.generate();
  await flush();
  w.ctl.setKind("video");
  release();
  await click;
  await w.settle();
  assert.equal(w.paid().length, 1);
  assert.equal(w.paid()[0].path, "/v1/generate/custom/" + modelsData.image[0].id);
  assert.equal(diskRow(w).kind, "image");
});

test("generate then confirm send one paid request", async () => {
  const w = await quotedWorld();
  await Promise.all([w.ctl.generate(), w.ctl.confirm()]);
  await w.settle();
  assert.equal(w.paid().length, 1);
});

test("a used quote never pays twice: a second generate after the first paid asks for a new price", async () => {
  const w = await quotedWorld();
  await w.ctl.generate();
  const checks = w.priceChecks().length;
  await w.ctl.generate();
  assert.equal(w.paid().length, 1);
  assert.equal(w.priceChecks().length, checks + 1);
});

// ---- the confirmation

test("above the confirm limit, generate opens the confirmation and sends nothing; confirm sends one", async () => {
  const w = createWorld();
  w.scen.prices.push(answers.quote(150));
  await w.quoted();
  await w.ctl.generate();
  assert.equal(w.paid().length, 0);
  assert.ok(w.ctl.view().confirm, "the card is open");
  await Promise.all([w.ctl.confirm(), w.ctl.confirm()]);
  await w.settle();
  assert.equal(w.paid().length, 1);
});

test("at or under the confirm limit generate pays at once", async () => {
  const w = createWorld();
  w.scen.prices.push(answers.quote(100));
  await w.quoted();
  await w.ctl.generate();
  assert.equal(w.ctl.view().confirm, null);
  assert.equal(w.paid().length, 1);
});

test("a raised confirm limit lets a 150 CU price pay at once", async () => {
  const w = createWorld();
  w.scen.prices.push(answers.quote(150));
  await w.start();
  w.ctl.setConfirmAbove(200);
  await w.quoted();
  await w.ctl.generate();
  assert.equal(w.paid().length, 1);
});

test("cancel then confirm sends nothing", async () => {
  const w = createWorld();
  w.scen.prices.push(answers.quote(150));
  await w.quoted();
  await w.ctl.generate();
  w.ctl.cancelConfirm();
  assert.equal(w.ctl.view().confirm, null);
  await w.ctl.confirm();
  assert.equal(w.paid().length, 0);
});

test("confirm with no card open sends nothing", async () => {
  const w = await quotedWorld();
  await w.ctl.confirm();
  assert.equal(w.paid().length, 0);
});

test("a quote that expires while the card is open is checked again on confirm and nothing is sent", async () => {
  const w = createWorld();
  w.scen.prices.push(answers.quote(150));
  await w.quoted();
  await w.ctl.generate();
  await w.clock.advance(120000);
  const checks = w.priceChecks().length;
  await w.ctl.confirm();
  assert.equal(w.paid().length, 0);
  assert.equal(w.priceChecks().length, checks + 1);
});

test("a prompt changed while the card is open closes it and confirm sends nothing", async () => {
  const w = createWorld();
  w.scen.prices.push(answers.quote(150));
  await w.quoted();
  await w.ctl.generate();
  w.ctl.setPrompt("another prompt");
  await w.ctl.confirm();
  await w.settle(600);
  await w.ctl.confirm();
  assert.equal(w.paid().length, 0);
});

test("a from price always asks for confirmation, even at 1 CU", async () => {
  await withPriceKind("from", undefined, async () => {
    const w = createWorld();
    w.scen.prices.push(answers.quote(1));
    await w.quoted();
    await w.ctl.generate();
    assert.equal(w.paid().length, 0);
    const v = w.ctl.view();
    assert.equal(v.confirm.text, modelsData.image[0].name + ": this costs from 1 CU. The charge can be higher.");
    await w.ctl.confirm();
    assert.equal(w.paid().length, 1);
  });
});

test("a range price confirms on its upper bound", async () => {
  await withPriceKind("range", 150, async () => {
    const w = createWorld();
    w.scen.prices.push(answers.quote(50));
    await w.quoted();
    await w.ctl.generate();
    assert.equal(w.paid().length, 0);
    assert.ok(w.ctl.view().confirm);
  });
});

// ---- the row is on disk first

test("the ledger row is on disk as submitting, with the quote id and the body hash, before the paid request leaves", async () => {
  const w = await quotedWorld();
  let seen = null;
  w.scen.beforePaid.push((r) => {
    seen = { disk: w.disk(), body: r.bodyText, holds: w.host.calls("hold").length };
  });
  await w.ctl.generate();
  assert.ok(seen, "the paid request was sent");
  assert.equal(seen.disk.length, 1);
  const rec = seen.disk[0];
  assert.equal(rec.state, "submitting");
  assert.match(rec.idempotency_key, /^quote_[0-9a-f]{24}$/);
  assert.equal(rec.body_hash, hashText(seen.body), "the hash of the exact body sent");
  assert.equal(rec.prompt_sha256, hashText(PROMPT));
  assert.equal(rec.target_token, "holdtoken_TEST0001", "the target was held before the send");
  assert.equal(seen.holds, 1);
  assert.equal(rec.job_id, undefined);
  assert.equal(JSON.stringify(rec).indexOf(PROMPT), -1);
});

test("a ledger row that cannot be written stops the click before anything paid is sent", async () => {
  const w = await quotedWorld();
  breakWrites(w, (name) => name.startsWith("jobs/"));
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.paid().length, 0);
  assert.ok(w.ctl.view().under.some((l) => /^Not sent/.test(l)));
});

test("the target is held before any row is written: the held token is in the row's first write, the one before the paid request", async () => {
  const w = await quotedWorld();
  const order = [];
  w.onHostCall = (name) => {
    if (name === "hold") order.push("hold");
  };
  breakWrites(w, (name, text) => {
    if (name.startsWith("jobs/")) order.push(JSON.parse(text).state + (JSON.parse(text).target_token ? "+token" : ""));
    return false;
  });
  w.scen.beforePaid.push(() => order.push("paid"));
  await w.ctl.generate();
  await w.settle();
  assert.deepEqual(order.slice(0, 3), ["hold", "submitting+token", "paid"]);
});

test("a click with layer 7 selected holds and places layer 7, even when the selection moves to layer 9 before the job ends", async () => {
  const w = createWorld();
  await w.quoted();
  w.scen.jobs.push(answers.job("job_TESTPAID0001", "queued"), answers.job("job_TESTPAID0001", "success"));
  await w.ctl.generate();
  await w.settle();
  assert.equal(diskRow(w).state, "queued");
  w.host.state.target = target({ layer: { id: 9, name: "Other" } });
  await w.ctl.refresh();
  await w.settle(600);
  assert.equal(w.host.calls("place").length, 0, "not placed while the job runs");
  await w.settle(10000);
  const holds = w.host.calls("hold");
  assert.equal(holds.length, 1);
  assert.equal(holds[0].args.comp_id, 1);
  assert.equal(holds[0].args.layer_id, 7);
  const places = w.host.calls("place");
  assert.equal(places.length, 1);
  assert.equal(places[0].args.token, "holdtoken_TEST0001");
  assert.equal(places[0].args.comp_id, 1);
  assert.equal(places[0].args.layer_id, 7);
  assert.equal(places[0].args.mode, "above");
  assert.equal(places[0].args.here, false);
  assert.equal(diskRow(w).state, "applied");
});

// ---- the reference: upload, price, then pay

test("with a reference ticked, the first click uploads and prices and sends nothing paid; the second click pays", async () => {
  const w = createWorld();
  await w.quoted();
  await w.ctl.setReference(true);
  await w.settle();
  assert.equal(w.ctl.view().form.reference.state, "ready");
  assert.match(w.ctl.view().button.label, /upload reference, then price/);
  const checks = w.priceChecks().length;
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.uploads().length, 1);
  assert.equal(w.paid().length, 0);
  assert.equal(w.priceChecks().length, checks + 1, "priced after the upload");
  assert.equal(diskRow(w).state, "awaiting_approval");
  assert.equal(diskRow(w).reference_asset_id, "asset_TESTREF0001");
  assert.equal(w.ctl.view().button.label, "Add image above · 12 CU");
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.paid().length, 1);
  assert.deepEqual(w.paid()[0].body.referenceImages, ["asset_TESTREF0001"]);
  assert.equal(w.uploads().length, 1, "no second upload");
  assert.equal(w.disk().length, 1, "the awaiting row became the paid row");
  assert.equal(diskRow(w).state, "queued");
});

test("a target change between the upload and the paid click turns the row not sent, drops the reference and pays nothing", async () => {
  const w = createWorld();
  await w.quoted();
  await w.ctl.setReference(true);
  await w.settle();
  await w.ctl.generate();
  await w.settle();
  assert.equal(diskRow(w).state, "awaiting_approval");
  w.host.state.target = target({ layer: { id: 9, name: "Other" } });
  await w.ctl.refresh();
  await w.settle(600);
  assert.equal(diskRow(w).state, "not_sent");
  assert.equal(w.ctl.view().form.reference.state, "none");
  await w.ctl.generate();
  await w.settle(600);
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.paid().length, 0);
});

test("a target change resolved during the upload keeps the row Not sent: the upload's answer never turns it back to awaiting approval", async () => {
  const w = createWorld();
  await w.quoted();
  await w.ctl.setReference(true);
  await w.settle();
  // The upload's answer waits until the test releases it.
  let release;
  const gate = new Promise((r) => (release = r));
  const orig = w.mock.fetch;
  w.mock.fetch = async (url, init) => {
    if (init && init.method === "POST" && /\/v1\/assets$/.test(new URL(url).pathname)) await gate;
    return orig(url, init);
  };
  const click = w.ctl.generate();
  await flush();
  assert.equal(diskRow(w).state, "uploading_inputs");
  w.host.state.target = target({ layer: { id: 9, name: "Other" } });
  await w.ctl.refresh();
  await flush();
  assert.equal(diskRow(w).state, "not_sent");
  release();
  await click;
  await w.settle(600);
  assert.equal(w.uploads().length, 1);
  assert.equal(diskRow(w).state, "not_sent");
  assert.equal(diskRow(w).reference_asset_id, undefined);
  assert.equal(w.ctl.view().form.reference.state, "none");
  await w.ctl.generate();
  await w.settle(600);
  assert.equal(w.paid().length, 0);
});

test("unticking the reference after the upload turns the awaiting row not sent", async () => {
  const w = createWorld();
  await w.quoted();
  await w.ctl.setReference(true);
  await w.settle();
  await w.ctl.generate();
  await w.settle();
  await w.ctl.setReference(false);
  await w.settle();
  assert.equal(diskRow(w).state, "not_sent");
  assert.equal(w.paid().length, 0);
});

test("another key saved while the upload's row is being written: the frame is not sent with the new key, and the row is not sent", async () => {
  const w = createWorld();
  await w.quoted();
  await w.ctl.setReference(true);
  await w.settle();
  // The first write of a job row waits until the test releases it.
  let release;
  const gate = new Promise((r) => (release = r));
  const orig = w.data.host.writeDataAtomic;
  let held = false;
  w.data.host.writeDataAtomic = async (name, text) => {
    if (!held && /^jobs\//.test(name)) {
      held = true;
      await gate;
    }
    return orig(name, text);
  };
  const click = w.ctl.generate();
  await flush();
  w.mock.accounts.push({ key: KEY2, secret: SECRET2, projects: [projectRecord(KEY2)] });
  assert.equal((await w.ctl.saveAndTest(KEY2, SECRET2)).ok, true);
  release();
  await click;
  await w.settle(600);
  assert.equal(w.uploads().length, 0, "no upload left with either key");
  assert.equal(diskRow(w).state, "not_sent");
  assert.equal(diskRow(w).error, T.not_sent_key_changed);
  assert.equal(w.paid().length, 0);
});

test("a failed upload turns the row not sent and pays nothing", async () => {
  const w = createWorld();
  await w.quoted();
  await w.ctl.setReference(true);
  await w.settle();
  w.scen.uploads.push(answers.serverError(500));
  await w.ctl.generate();
  await w.settle();
  assert.equal(diskRow(w).state, "not_sent");
  assert.equal(w.paid().length, 0);
});

// ---- every ending of the paid request

test("a queued answer records the job id and the row is tracked", async () => {
  const w = await quotedWorld();
  await w.ctl.generate();
  await w.settle();
  const rec = diskRow(w);
  assert.equal(rec.state, "queued");
  assert.equal(rec.job_id, "job_TESTPAID0001");
  assert.ok(w.mock.requests.some((r) => r.method === "GET" && r.path === "/v1/jobs/job_TESTPAID0001"), "the runner polls the job");
});

for (const [status, answer, text] of [
  [402, answers.paymentRequired(), T.not_enough],
  [403, answers.forbidden("Forbidden resource"), /^Not sent\. Scenario refused this request: Forbidden resource/],
  [400, answers.notFound("Model model_x not found"), /^Not sent/]
]) {
  test(`a paid request refused by Scenario with ${status} is not sent, with the reason shown`, async () => {
    const w = await quotedWorld();
    w.scen.paid.push(status === 400 ? { status: 400, body: { reason: "Input width must be at most 3840" } } : answer);
    await w.ctl.generate();
    await w.settle();
    const rec = diskRow(w);
    assert.equal(rec.state, "not_sent");
    assert.equal(rec.job_id, undefined);
    assert.equal(rec.cu_charged, "0");
    const under = w.ctl.view().under;
    if (typeof text === "string") assert.ok(under.includes(text), under.join(" | "));
    else assert.ok(under.some((l) => text.test(l)), under.join(" | "));
  });
}

test("a 429 is not sent and pauses further paid requests for Retry-After", async () => {
  const w = await quotedWorld();
  w.scen.paid.push(answers.rateLimited(30), answers.jobAccepted("job_TESTPAID0002", 12));
  await w.ctl.generate();
  await w.settle();
  assert.equal(diskRow(w).state, "not_sent");
  assert.equal(w.paid().length, 1);
  await w.clock.advance(600);
  assert.equal(w.ctl.view().button.enabled, true);
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.paid().length, 1, "paused: nothing sent");
  assert.ok(w.ctl.view().under.some((l) => /^Not sent: Scenario asked to wait \d+ s\.$/.test(l)));
  await w.clock.advance(29000);
  await w.ctl.generate();
  assert.equal(w.paid().length, 1, "still paused one second before the end");
  await w.clock.advance(1000);
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.paid().length, 2, "paid requests resume after Retry-After");
});

test("a paid request with no answer within 60 s is Unknown, never not sent", async () => {
  const w = await quotedWorld();
  w.scen.paid.push(answers.timeout());
  const p = w.ctl.generate();
  await flush();
  assert.equal(diskRow(w).state, "submitting");
  await w.clock.advance(60000);
  await p;
  await w.settle();
  assert.equal(diskRow(w).state, "uncertain");
  assert.equal(memRow(w).status !== "Not sent", true);
  assert.equal(w.paid().length, 1, "never retried");
  await w.settle(600000);
  assert.equal(w.paid().length, 1, "never retried later either");
});

for (const [name, answer] of [
  ["a lost connection", answers.offline()],
  ["a 500", answers.serverError(500)],
  ["a 502", answers.serverError(502)],
  ["an unreadable 200", answers.notJson(200)],
  ["a redirect", answers.redirect("https://elsewhere.example.invalid/x")]
]) {
  test(`${name} on the paid request is Unknown, never not sent, and is not retried`, async () => {
    const w = await quotedWorld();
    w.scen.paid.push(answer);
    await w.ctl.generate();
    await w.settle(130000);
    assert.equal(diskRow(w).state, "uncertain");
    assert.equal(w.paid().length, 1);
  });
}

test("a paid request answered like a price check is Unknown and stops price checks", async () => {
  const w = await quotedWorld();
  w.scen.paid.push(answers.quote(12));
  await w.ctl.generate();
  await w.settle(600);
  assert.equal(diskRow(w).state, "uncertain");
  const checks = w.priceChecks().length;
  w.ctl.setPrompt("another prompt");
  await w.settle(600);
  assert.equal(w.priceChecks().length, checks);
  assert.ok(w.host.calls("panel_state").some((c) => c.args.price_checks_stopped === true));
});

test("an answer that cannot be recorded keeps the received job id and the row is never not sent", async () => {
  const w = await quotedWorld();
  let sent = false;
  w.scen.beforePaid.push(() => {
    sent = true;
  });
  breakWrites(w, (name) => sent && name.startsWith("jobs/"));
  await w.ctl.generate();
  await w.settle();
  const mem = w.ctl.view().jobs[0];
  assert.notEqual(diskRow(w).state, "not_sent");
  assert.equal(diskRow(w).state, "submitting", "the last good write reopens as Unknown");
  assert.notEqual(mem.status, T.state.not_sent);
  assert.ok(!/Not sent/.test(mem.status));
  // The job id Scenario gave is kept on the row (Copy error quotes it).
  await w.ctl.job("copy_error", mem.id);
  assert.match(w.copied.at(-1), /\(job_TESTPAID0001\)$/);
});

test("no answer and a failed write leave the row Unknown with the message, never not sent", async () => {
  const w = await quotedWorld();
  let sent = false;
  w.scen.beforePaid.push(() => {
    sent = true;
  });
  w.scen.paid.push(answers.offline());
  breakWrites(w, (name) => sent && name.startsWith("jobs/"));
  await w.ctl.generate();
  await w.settle();
  assert.equal(diskRow(w).state, "submitting");
  assert.equal(w.ctl.view().jobs[0].status !== "Not sent", true);
  assert.ok(!/^Not sent/.test(w.ctl.view().jobs[0].status));
});

test("a refusal answer whose record fails still never pays twice", async () => {
  const w = await quotedWorld();
  let sent = false;
  w.scen.beforePaid.push(() => {
    sent = true;
  });
  w.scen.paid.push(answers.paymentRequired());
  breakWrites(w, (name) => sent && name.startsWith("jobs/"));
  await w.ctl.generate();
  await w.settle(130000);
  assert.equal(w.paid().length, 1);
});

test("hold refused by After Effects before the send: the row is not sent and nothing is paid", async () => {
  const w = await quotedWorld();
  w.host.on("hold", { ok: false, error: { type: "LayerGone", message: "The layer is gone." } });
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.paid().length, 0);
  assert.equal(diskRow(w).state, "not_sent");
  assert.ok(w.ctl.view().under.includes("Not sent: The layer is gone."));
});

test("hold with no answer from After Effects is not sent and nothing is paid", async () => {
  const w = await quotedWorld();
  w.host.on("hold", new Error("evalScript failed"));
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.paid().length, 0);
  assert.equal(diskRow(w).state, "not_sent");
});

test("a sign-out while After Effects holds the target: the row is not sent, never Unknown, and nothing is paid (P1)", async () => {
  const w = await quotedWorld();
  let release;
  w.host.on("hold", () => new Promise((r) => (release = r)));
  const p = w.ctl.generate();
  await flush();
  assert.equal(w.disk().length, 0, "no row claims a request while the hold waits");
  await w.ctl.signOut();
  release({ ok: true, result: { token: "holdtoken_TEST0001" } });
  await p;
  await w.settle();
  assert.equal(w.paid().length, 0);
  assert.equal(diskRow(w).state, "not_sent");
  assert.equal(diskRow(w).error, T.not_sent_signed_out);
  assert.equal(w.ctl.view().jobs[0].status, T.not_sent_signed_out);
});

test("a paid request the client refuses before sending (signed out after the row was written) is not sent, never Unknown", async () => {
  const w = await quotedWorld();
  breakWrites(w, (name, text) => {
    if (name.startsWith("jobs/") && JSON.parse(text).state === "submitting") w.ctl.signOut();
    return false;
  });
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.paid().length, 0);
  assert.equal(diskRow(w).state, "not_sent");
  assert.equal(diskRow(w).error, T.not_sent_signed_out);
});

test("a crash after the row was written and before the answer still reopens as Unknown", async () => {
  const w = await quotedWorld();
  w.scen.paid.push(answers.timeout());
  w.ctl.generate();
  await flush();
  assert.equal(diskRow(w).state, "submitting");
  const ledgerMod = require("../core/jobs/ledger.js");
  const again = ledgerMod.createLedger({ host: w.data.host, random: { bytes: (n) => new Uint8Array(n) }, now: w.clock.now, importsDir: "/plugin/imports" });
  const rows = await again.load();
  assert.equal(rows[0].state, "uncertain");
});

test("hold with no answer within 15 s: not sent with the After Effects text, nothing paid, the quote still pays the next click, a late answer is ignored", async () => {
  const w = await quotedWorld();
  let release;
  w.host.on("hold", () => new Promise((r) => (release = r)), { ok: true, result: { token: "holdtoken_TEST0002" } });
  const p = w.ctl.generate();
  await flush();
  await w.clock.advance(14999);
  assert.equal(w.disk().length, 0, "still waiting");
  await w.clock.advance(1);
  await p;
  await w.settle();
  assert.equal(w.paid().length, 0);
  assert.equal(diskRow(w).state, "not_sent");
  assert.equal(diskRow(w).error, T.hold_timeout);
  assert.ok(w.ctl.view().under.includes(T.hold_timeout));
  release({ ok: true, result: { token: "holdtoken_TEST0001" } });
  await w.settle();
  assert.equal(w.paid().length, 0, "the late answer sends nothing");
  assert.equal(w.disk().length, 1, "and writes nothing");
  const checks = w.priceChecks().length;
  assert.equal(w.ctl.view().button.enabled, true, "the price is still on screen");
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.priceChecks().length, checks, "no new price check: the quote was not used");
  assert.equal(w.paid().length, 1);
  assert.equal(w.disk().find((r) => r.state !== "not_sent").target_token, "holdtoken_TEST0002");
});

// ---- a matching request in flight or Unknown

test("while a matching request is Unknown another click sends nothing and shows the matching request text", async () => {
  const w = await quotedWorld();
  w.scen.paid.push(answers.timeout(), answers.jobAccepted("job_TESTPAID0002"));
  const p = w.ctl.generate();
  await flush();
  await w.clock.advance(60000);
  await p;
  await w.settle(600);
  assert.equal(w.ctl.view().button.enabled, true, "a new price is on screen");
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.paid().length, 1);
  assert.ok(w.ctl.view().under.includes(T.matching_running));
});

test("while a matching request is in flight another click sends nothing", async () => {
  const w = await quotedWorld();
  w.scen.paid.push(answers.timeout());
  const p = w.ctl.generate();
  await flush();
  await w.ctl.generate();
  await w.ctl.confirm();
  await flush();
  assert.equal(w.paid().length, 1);
  const v = w.ctl.view();
  assert.equal(v.button.enabled, false);
  assert.equal(v.button.busy, true);
  await w.clock.advance(60000);
  await p;
});

test("a request that differs from the Unknown one is not held back", async () => {
  const w = await quotedWorld();
  w.scen.paid.push(answers.timeout(), answers.jobAccepted("job_TESTPAID0002"));
  const p = w.ctl.generate();
  await flush();
  await w.clock.advance(60000);
  await p;
  await w.quoted("a different prompt");
  await w.ctl.generate();
  assert.equal(w.paid().length, 2);
});

// ---- price checks stop on the alarm

test("a price check that created a job stops price checks, keeps an Unknown row and tells the bridge", async () => {
  const w = createWorld();
  w.scen.prices.push(answers.quote(12, { job: { jobId: "job_TESTALARM01" } }));
  await w.quoted();
  await w.settle();
  assert.equal(w.priceChecks().length, 1);
  const rec = diskRow(w);
  assert.equal(rec.state, "uncertain");
  assert.equal(rec.from_price_check, true);
  assert.equal(rec.job_id, "job_TESTALARM01");
  assert.equal(rec.prompt, undefined);
  assert.ok(w.host.calls("panel_state").some((c) => c.args.price_checks_stopped === true));
  w.ctl.setPrompt("another prompt");
  await w.ctl.retryPrice();
  await w.ctl.priceRows();
  await w.ctl.refresh();
  await w.ctl.generate();
  await w.settle(600000);
  assert.equal(w.priceChecks().length, 1, "no further dry run");
  assert.equal(w.paid().length, 0);
  assert.ok(w.ctl.view().under.includes(T.checks_stopped));
});

test("after a price check of another model's row created a job, the quote still on screen pays nothing", async () => {
  const w = await quotedWorld();
  w.scen.prices.push(answers.quote(12, { job: { jobId: "job_TESTALARM02" } }));
  await w.ctl.priceRows();
  await w.settle();
  assert.ok(w.ctl.view().under.includes(T.checks_stopped));
  assert.equal(w.ctl.view().button.enabled, false);
  await w.ctl.generate();
  await w.ctl.confirm();
  await w.settle();
  assert.equal(w.paid().length, 0);
});

test("a confirmation card open when another model's price check creates a job pays nothing on confirm, and the card is no longer shown", async () => {
  const w = createWorld();
  w.scen.prices.push(answers.quote(150));
  await w.quoted();
  await w.ctl.generate();
  assert.ok(w.ctl.view().confirm, "the card is open");
  w.scen.prices.length = 0;
  w.scen.prices.push(answers.quote(12, { job: { jobId: "job_TESTALARM03" } }));
  await w.ctl.priceRows();
  await w.settle();
  assert.ok(w.disk().some((r) => r.from_price_check === true && r.job_id === "job_TESTALARM03"), "the alarm fired");
  assert.equal(w.ctl.view().confirm, null, "the card is closed once price checks stop");
  await w.ctl.confirm();
  await w.settle();
  assert.equal(w.paid().length, 0);
});

test("price checks stay stopped when the bridge reports them stopped at start", async () => {
  const w = createWorld();
  w.host.state.price_checks_stopped = true;
  await w.quoted();
  await w.settle(600000);
  assert.equal(w.priceChecks().length, 0);
  await w.ctl.generate();
  assert.equal(w.paid().length, 0);
});

// ---- nothing secret leaks

test("no key, secret, Authorization header or prompt reaches the ledger, settings.json, diagnostics, the log or After Effects", async () => {
  const w = createWorld();
  await w.quoted();
  // A refusal whose text echoes the key and the secret.
  w.scen.paid.push(answers.forbidden("key " + KEY + " with " + SECRET + " is not allowed"), answers.jobAccepted("job_TESTPAID0001", 12), answers.timeout());
  await w.ctl.generate();
  await w.settle(600);
  await w.ctl.generate();
  w.scen.jobs.push(answers.job("job_TESTPAID0001", "success"));
  await w.settle(3000);
  await w.settle(600);
  const p = w.ctl.generate();
  await flush();
  await w.clock.advance(60000);
  await p;
  await w.ctl.setReference(true);
  await w.settle();
  await w.ctl.saveAndTest(KEY, SECRET);
  await w.ctl.testConnection();
  await w.ctl.copy("diagnostics");
  w.ctl.setConfirmAbove(50);
  await w.settle(600);
  assert.ok(w.ctl.view().last, "a result was placed");
  assert.ok(w.disk().some((r) => r.state === "uncertain"));
  assert.ok(w.disk().some((r) => r.state === "not_sent"));

  const secrets = [KEY, SECRET, BASIC, "Basic ", PROMPT];
  function clean(where, text) {
    for (const s of secrets) assert.equal(String(text).indexOf(s), -1, where + " holds " + (s === PROMPT ? "the prompt" : "a secret"));
    assert.equal(/authorization/i.test(String(text)), false, where + " holds an Authorization header");
  }
  for (const [name, text] of w.data.files) clean("file " + name, text);
  assert.ok(w.data.files.has("settings.json"));
  clean("diagnostics", w.ctl.diagnostics());
  clean("copied diagnostics", w.copied.join("\n"));
  clean("log", w.logs.join("\n"));
  let placed = 0;
  for (const c of w.host.log) {
    const args = JSON.parse(JSON.stringify(c.args));
    if (c.name === "place") {
      placed++;
      assert.equal(args.tag.prompt, PROMPT, "the place tag may carry the prompt");
      delete args.tag.prompt;
    }
    clean("host call " + c.name, JSON.stringify(args));
    if (c.name === "panel_state") {
      for (const k of Object.keys(args)) assert.ok(["signed_in", "project_name", "uncertain_jobs", "panel_version", "price_checks_stopped"].includes(k), "panel_state carries " + k);
    }
  }
  assert.equal(placed, 1);
  clean("view jobs", JSON.stringify(w.ctl.view().jobs));
});

// ---- added after the mutation run

test("a new price while the card is open closes it, and confirm on the old card sends nothing", async () => {
  const w = createWorld();
  w.scen.prices.push(answers.quote(150), answers.quote(500));
  await w.quoted();
  await w.ctl.generate();
  assert.ok(w.ctl.view().confirm);
  await w.ctl.retryPrice();
  assert.equal(w.ctl.view().confirm, null, "the card of the old price is gone");
  assert.equal(w.ctl.view().button.label, "Add image above · 500 CU");
  await w.ctl.confirm();
  await w.settle();
  assert.equal(w.paid().length, 0);
});

test("a confirm click during a 429 pause closes the card; a later confirm sends nothing", async () => {
  const w = createWorld();
  w.scen.prices.push(answers.quote(12), answers.quote(150));
  w.scen.paid.push(answers.rateLimited(300));
  await w.quoted();
  await w.ctl.generate();
  await w.settle(600);
  assert.equal(w.paid().length, 1);
  await w.ctl.generate();
  assert.ok(w.ctl.view().confirm);
  await w.ctl.confirm();
  assert.equal(w.ctl.view().confirm, null);
  assert.equal(w.paid().length, 1);
  await w.clock.advance(300000);
  await w.ctl.confirm();
  await w.settle();
  assert.equal(w.paid().length, 1);
});

test("a refusal by Scenario whose record fails is shown as not sent, not Unknown", async () => {
  const w = await quotedWorld();
  let sent = false;
  w.scen.beforePaid.push(() => {
    sent = true;
  });
  w.scen.paid.push(answers.paymentRequired());
  breakWrites(w, (name) => sent && name.startsWith("jobs/"));
  await w.ctl.generate();
  await w.settle();
  const v = w.ctl.view();
  assert.match(v.jobs[0].status, /^Not sent/);
  assert.equal(v.header.attention, 0);
  assert.ok(!v.under.some((l) => /^Unknown/.test(l)));
});

// ---- build review round 3: nothing sent to Scenario carries After Effects names

test("a full generation (price check, reference upload, paid request, polling, download) sends no After Effects project, comp or layer name, path or comment to Scenario", async () => {
  const NAMES = ["AENAME7731PROJECTDIR", "AENAME7731PROJECT", "AENAME7731COMP", "AENAME7731LAYER", "AENAME7731COMMENT", "AENAME7731SOURCE"];
  const w = createWorld({
    target: target({
      project: { saved: true, path: "/Users/test/AENAME7731PROJECTDIR/AENAME7731PROJECT.aep", name: "AENAME7731PROJECT.aep" },
      comp: { name: "AENAME7731COMP" },
      layer: { name: "AENAME7731LAYER", comment: "AENAME7731COMMENT", source_name: "AENAME7731SOURCE.mov" }
    })
  });
  await w.quoted();
  await w.ctl.setReference(true);
  await w.settle();
  await w.ctl.generate(); // uploads the reference, then prices
  await w.settle(600);
  w.scen.jobs.push(answers.job("job_TESTPAID0001", "generating", { progress: 0.5 }), answers.job("job_TESTPAID0001", "success"));
  await w.ctl.generate(); // pays
  await w.settle();
  await w.settle(5000);
  assert.equal(w.uploads().length, 1, "the reference was uploaded");
  assert.equal(w.paid().length, 1, "the paid request was sent");
  assert.ok(w.mock.requests.some((r) => r.method === "GET" && /^\/v1\/jobs\//.test(r.path)), "the job was polled");
  assert.ok(w.net.calls.length >= 1, "the result was downloaded");
  assert.equal(w.disk()[0].state, "applied");
  const seen = w.mock.requests.map((r) => JSON.stringify({ url: r.url, headers: r.headers, body: r.bodyText })).concat(w.net.calls.map((c) => JSON.stringify({ url: c.url, headers: (c.opts && c.opts.headers) || null })));
  for (const name of NAMES) {
    for (const text of seen) assert.equal(text.indexOf(name), -1, name + " was sent to Scenario: " + text.slice(0, 200));
  }
});

// ---- sign-out and key change (Security 1)

const KEY_HASH_1 = hashText(KEY);

test("sign-out whose keychain removal fails stays signed in, says the key is still saved and how to remove it, and polling goes on", async () => {
  const w = createWorld();
  await w.quoted();
  w.scen.jobs.push(answers.job("job_TESTPAID0001", "queued"));
  await w.ctl.generate();
  await w.settle();
  assert.equal(diskRow(w).state, "queued");
  w.store.fail.remove = true;
  await w.ctl.signOut();
  const v = w.ctl.view();
  assert.equal(v.account.signed_in, true);
  assert.equal(v.account.project_name, "Fall campaign");
  assert.deepEqual(v.account.outcome, { ok: false, text: T.state.key_kept });
  assert.ok(w.store.entries.has(KEY_HASH_1), "the entry is still in the keychain");
  assert.ok(w.data.files.has("account.json"), "the pointer is kept");
  assert.equal(diskRow(w).signed_out_at, undefined, "the job is not marked signed out");
  const reads = w.mock.requests.filter((r) => r.method === "GET" && r.path === "/v1/jobs/job_TESTPAID0001").length;
  await w.settle(10000);
  assert.ok(w.mock.requests.filter((r) => r.method === "GET" && r.path === "/v1/jobs/job_TESTPAID0001").length > reads, "polling goes on");
  assert.equal(w.host.calls("panel_state").at(-1).args.signed_in, true);
});

test("sign-out removes the keychain entry, then account.json, and only then clears the panel's state", async () => {
  const w = createWorld();
  await w.quoted();
  const order = [];
  const storeRemove = w.store.remove;
  w.store.remove = async (name) => {
    order.push({ step: "entry", signed_in_on_screen: w.ctl.view().account.key_last4 !== null, pointer: w.data.files.has("account.json") });
    return storeRemove(name);
  };
  const removeData = w.data.host.removeData;
  w.data.host.removeData = async (name) => {
    order.push({ step: "pointer:" + name, entry: w.store.entries.has(KEY_HASH_1) });
    return removeData(name);
  };
  await w.ctl.signOut();
  assert.deepEqual(order, [
    { step: "entry", signed_in_on_screen: false, pointer: true },
    { step: "pointer:account.json", entry: false }
  ]);
  const v = w.ctl.view();
  assert.equal(v.account.signed_in, false);
  assert.equal(v.account.outcome, null);
  assert.equal(w.store.entries.size, 0);
  assert.equal(w.data.files.has("account.json"), false);
  assert.equal(w.host.calls("panel_state").at(-1).args.signed_in, false);
});

test("saving a different key while signed in is a sign-out then a sign-in: the first key's running job waits for Place when that key comes back", async () => {
  const w = createWorld();
  await w.quoted();
  w.scen.jobs.push(answers.job("job_TESTPAID0001", "queued"));
  await w.ctl.generate();
  await w.settle();
  assert.equal(diskRow(w).state, "queued");
  w.mock.accounts.push({ key: KEY2, secret: SECRET2, projects: [projectRecord(KEY2)] });
  assert.equal((await w.ctl.saveAndTest(KEY2, SECRET2)).ok, true);
  await w.settle();
  assert.ok(diskRow(w).signed_out_at, "the first key's job is marked as having lived through a sign-out");
  assert.equal(w.ctl.view().account.outcome.text, T.connected);
  w.scen.jobs.length = 0;
  w.scen.jobs.push(answers.job("job_TESTPAID0001", "success"));
  assert.equal((await w.ctl.saveAndTest(KEY, SECRET)).ok, true);
  await w.settle(10000);
  await w.settle(10000);
  assert.equal(diskRow(w).state, "ready");
  assert.equal(w.host.calls("place").length, 0, "never placed by itself after the key change");
});

test("a key change whose old keychain entry cannot be removed signs in and says the previous key is still saved", async () => {
  const w = createWorld();
  await w.start();
  w.mock.accounts.push({ key: KEY2, secret: SECRET2, projects: [projectRecord(KEY2)] });
  w.store.fail.remove = true;
  assert.equal((await w.ctl.saveAndTest(KEY2, SECRET2)).ok, true);
  const v = w.ctl.view();
  assert.equal(v.account.key_last4, KEY2.slice(-4));
  assert.deepEqual(v.account.outcome, { ok: true, text: T.connected + " " + T.state.old_key_kept });
  assert.ok(w.store.entries.has(KEY_HASH_1));
});

// ---- round 4 (Product and UX 1c; Skeptic panel 1; QA panel and installer 1 and 5)

test("a second Generate on the same request while the first job runs sends nothing: the card says a job with this request is already running, and only its click pays (Product 1c)", async () => {
  const w = await quotedWorld();
  w.scen.paid.push(answers.jobAccepted("job_TESTDUP00001", 12), answers.jobAccepted("job_TESTDUP00002", 12), answers.jobAccepted("job_TESTDUP00003", 12));
  w.scen.jobs.push((r, id) => answers.job(id, "in-progress", { progress: 0.4 }));
  await w.ctl.generate();
  await w.settle(600);
  assert.equal(w.paid().length, 1);
  assert.equal(diskRow(w).state, "generating");
  assert.equal(w.ctl.view().button.enabled, true, "the same form is priced again");
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.paid().length, 1, "the second click sends nothing");
  const card = w.ctl.view().confirm;
  assert.ok(card, "the confirmation card is open");
  assert.equal(card.text, T.confirm_running + " " + modelsData.image[0].name + ": this costs 12 CU.");
  await w.ctl.confirm();
  await w.settle(600);
  assert.equal(w.paid().length, 2, "the click on the card pays");
  // another prompt is another request: it pays at once
  w.ctl.setPrompt("another prompt");
  await w.settle(600);
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.paid().length, 3);
  assert.equal(w.ctl.view().confirm, null);
});

test("the card for a running request above the confirm limit names both, and Cancel sends nothing (Product 1c)", async () => {
  const w = createWorld();
  w.scen.prices.push(answers.quote(150));
  await w.quoted();
  w.scen.jobs.push((r, id) => answers.job(id, "queued"));
  await w.ctl.generate();
  await w.ctl.confirm();
  await w.settle(600);
  assert.equal(w.paid().length, 1);
  await w.ctl.generate();
  assert.equal(w.ctl.view().confirm.text, T.confirm_running + " " + modelsData.image[0].name + ": this costs 150 CU, above your Confirm above setting of 100 CU.");
  w.ctl.cancelConfirm();
  await w.settle();
  assert.equal(w.paid().length, 1);
});

test("a different key saved while the paid row is written: nothing is paid with either key and the row is Not sent (Skeptic panel 1, P1)", async () => {
  const w = await quotedWorld();
  w.mock.accounts.push({ key: KEY2, secret: SECRET2, projects: [projectRecord(KEY2)] });
  let release = null;
  const gate = new Promise((r) => (release = r));
  const orig = w.data.host.writeDataAtomic;
  let held = false;
  w.data.host.writeDataAtomic = async (name, text) => {
    if (!held && name.startsWith("jobs/") && JSON.parse(text).state === "submitting") {
      held = true;
      await gate;
    }
    return orig(name, text);
  };
  const p = w.ctl.generate();
  for (let i = 0; i < 20 && !held; i++) await flush();
  assert.ok(held, "the submitting row's write is held open");
  assert.equal((await w.ctl.saveAndTest(KEY2, SECRET2)).ok, true);
  release();
  await p;
  await w.settle();
  assert.equal(w.paid().length, 0, "no paid request, with key 1 or key 2");
  const row = diskRow(w);
  assert.equal(row.state, "not_sent");
  assert.equal(row.error, T.not_sent_key_changed);
  assert.ok(w.ctl.view().under.includes(T.not_sent_key_changed));
});

test("a different key saved while After Effects holds the target: nothing is paid and the row is Not sent with the signed-out text (QA panel 1)", async () => {
  const w = await quotedWorld();
  w.mock.accounts.push({ key: KEY2, secret: SECRET2, projects: [projectRecord(KEY2)] });
  let release;
  w.host.on("hold", () => new Promise((r) => (release = r)));
  const p = w.ctl.generate();
  await flush();
  assert.equal((await w.ctl.saveAndTest(KEY2, SECRET2)).ok, true);
  release({ ok: true, result: { token: "holdtoken_TEST0001" } });
  await p;
  await w.settle();
  assert.equal(w.paid().length, 0);
  assert.equal(diskRow(w).state, "not_sent");
  assert.equal(diskRow(w).error, T.not_sent_signed_out);
});

test("a sign-out then a sign-in with the same key while After Effects holds the target: the click's price is forgotten and nothing is paid (QA panel 1)", async () => {
  const w = await quotedWorld();
  let release;
  w.host.on("hold", () => new Promise((r) => (release = r)));
  const p = w.ctl.generate();
  await flush();
  await w.ctl.signOut();
  assert.equal((await w.ctl.saveAndTest(KEY, SECRET)).ok, true);
  release({ ok: true, result: { token: "holdtoken_TEST0001" } });
  await p;
  await w.settle();
  assert.equal(w.paid().length, 0, "the price of the click was made before the sign-out");
});

test("polling pauses from the sign-out click: no job read is attempted while the keychain removal runs (QA panel 5)", async () => {
  const w = await quotedWorld();
  w.scen.jobs.push((r, id) => answers.job(id, "in-progress", { progress: 0.4 }));
  await w.ctl.generate();
  await w.settle();
  const reads = () => w.mock.requests.filter((r) => r.method === "GET" && /^\/v1\/jobs\//.test(r.path)).length;
  const errors = () => (/Last errors: (.*)$/m.exec(w.ctl.diagnostics()) || [])[1];
  let release;
  const removeOrig = w.store.remove;
  w.store.remove = (name) => new Promise((r) => (release = () => r(removeOrig(name))));
  const before = reads();
  const errorsBefore = errors();
  const out = w.ctl.signOut();
  await w.settle(60000);
  assert.equal(reads(), before, "no job read left");
  assert.equal(errors(), errorsBefore, "no job read was even tried");
  release();
  await out;
  await w.settle();
  assert.equal(w.ctl.view().account.signed_in, false);
});
