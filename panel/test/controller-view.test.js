"use strict";
// view() for each state of SPEC 5.6's state table that the controller alone
// can reach: the Generate button's label and enabled flag, the lines under
// it, the confirmation card, the price error with Retry, the expired price,
// signed out, the link missing, price checks stopped, the Jobs rows, and the
// last placement line with its Undo name.

const test = require("node:test");
const assert = require("node:assert/strict");
const { createWorld, target, PROMPT, answers, flush, VERSION } = require("./helpers/fakes-controller.js");
const texts = require("../core/texts.js");
const { T } = texts;

const SIZE_LINE = "Model makes 1920x1088; the layer is 1920x1080: the result is scaled to fit.";

test("signed out: the header has no project, the account says so and the button is off", async () => {
  const w = createWorld({ signedIn: false });
  await w.start();
  w.ctl.setPrompt(PROMPT);
  await w.settle(600);
  const v = w.ctl.view();
  assert.equal(v.account.signed_in, false);
  assert.equal(v.header.title, "Scenario");
  assert.equal(v.header.dot, "idle");
  assert.deepEqual(v.button, { label: "Add image above", enabled: false, busy: false });
  assert.equal(w.priceChecks().length, 0);
});

test("can't reach After Effects: the link text and an off button", async () => {
  const w = createWorld();
  w.host.on("ping", new Error("no bridge"));
  await w.start();
  const v = w.ctl.view();
  assert.equal(v.link.text, T.link_missing);
  assert.equal(v.header.dot, "off");
  assert.equal(v.button.enabled, false);
  assert.equal(v.settings.bridge_ok, false);
});

test("no comp: the target line asks for a comp and the button is off", async () => {
  const w = createWorld({ target: target({ comp: null }) });
  await w.quoted();
  const v = w.ctl.view();
  assert.equal(v.target.valid, false);
  assert.equal(v.target.line, T.no_comp);
  assert.deepEqual(v.button, { label: T.action.new_image, enabled: false, busy: false });
});

test("several layers selected: the target line says Select one layer", async () => {
  const w = createWorld({ target: target({ selected: 2 }) });
  await w.start();
  assert.equal(w.ctl.view().target.line, T.several);
  assert.equal(w.ctl.view().button.enabled, false);
});

test("signed in idle with no prompt: the button asks for the prompt", async () => {
  const w = createWorld();
  await w.start();
  const v = w.ctl.view();
  assert.deepEqual(v.button, { label: T.fill_prompt, enabled: false, busy: false });
  assert.equal(v.header.title, "Scenario · Fall campaign");
  assert.equal(v.header.dot, "ok");
  for (const m of v.form.models) assert.equal(m.price, T.price_after_prompt);
});

test("quoting: the button reads the action with an ellipsis and is busy", async () => {
  const w = createWorld();
  await w.start();
  w.ctl.setPrompt(PROMPT);
  assert.deepEqual(w.ctl.view().button, { label: "Add image above · …", enabled: false, busy: true });
});

test("quoted: the button reads the action and the price, with the size line under it", async () => {
  const w = createWorld();
  const v = await w.quoted();
  assert.deepEqual(v.button, { label: "Add image above · 12 CU", enabled: true, busy: false });
  assert.deepEqual(v.under, [SIZE_LINE]);
  assert.equal(v.price_error, null);
  assert.equal(v.price_expired, false);
  assert.equal(v.confirm, null);
  assert.equal(v.form.models[0].price, "12 CU");
});

test("a zero price reads Free", async () => {
  const w = createWorld();
  w.scen.prices.push(answers.quote(0));
  const v = await w.quoted();
  assert.equal(v.button.label, "Add image above · Free");
});

test("the button names the action of each mode", async () => {
  const w = createWorld({ target: target({ layer: { placeholder: true } }) });
  let v = await w.quoted();
  assert.equal(v.button.label, "Replace placeholder · 12 CU");
  w.ctl.setMode("above");
  await w.settle(600);
  assert.equal(w.ctl.view().button.label, "Add image above · 12 CU");
  const n = createWorld({ target: target({ layer: null, selected: 0 }) });
  v = await n.quoted();
  assert.equal(v.button.label, "New image layer · 12 CU");
  n.ctl.setKind("video");
  await n.settle(600);
  assert.equal(n.ctl.view().button.label, "New video layer · 12 CU");
});

test("price expired: the flag is set after 120 s", async () => {
  const w = createWorld();
  await w.quoted();
  await w.clock.advance(119999);
  assert.equal(w.ctl.view().price_expired, false);
  await w.clock.advance(1);
  assert.equal(w.ctl.view().price_expired, true);
});

test("a failed price check shows its text with Retry and Retry prices again", async () => {
  const w = createWorld();
  w.scen.prices.push(answers.serverError(500, "upstream down"), answers.quote(12));
  await w.quoted();
  let v = w.ctl.view();
  assert.ok(v.price_error);
  assert.match(v.price_error.text, /^The price check failed: /);
  assert.equal(v.price_error.retry, "Retry");
  assert.equal(v.button.enabled, false);
  await w.ctl.retryPrice();
  v = w.ctl.view();
  assert.equal(v.price_error, null);
  assert.equal(v.button.label, "Add image above · 12 CU");
});

test("a price check refused for the key's rights shows Scenario's words", async () => {
  const w = createWorld();
  w.scen.prices.push(answers.forbidden("Not allowed for this model"));
  await w.quoted();
  assert.equal(w.ctl.view().price_error.text, "The price check failed: " + T.forbidden.replace("{message}", "Not allowed for this model"));
});

test("confirming: the card reads the price and the limit, with Cancel and the action", async () => {
  const w = createWorld();
  w.scen.prices.push(answers.quote(150));
  await w.quoted();
  await w.ctl.generate();
  const v = w.ctl.view();
  assert.deepEqual(v.confirm, { text: require("../shared/models.json").image[0].name + ": this costs 150 CU, above your Confirm above setting of 100 CU.", action: "Add image above · 150 CU", cancel: "Cancel" });
  w.ctl.cancelConfirm();
  assert.equal(w.ctl.view().confirm, null);
});

test("prompt too long: the button is off with the model's limit under it", async () => {
  const w = createWorld();
  await w.start();
  w.ctl.setModel("model_ideogram-v4-6");
  w.ctl.setPrompt("x".repeat(10001));
  await w.settle(600);
  const v = w.ctl.view();
  assert.equal(v.button.enabled, false);
  assert.ok(v.under.includes("This model takes prompts up to 10000 characters."));
  assert.equal(w.priceChecks().length, 0);
});

test("a target that won't show gets its note before the price", async () => {
  const w = createWorld({ target: target({ layer: { hidden: true } }) });
  const v = await w.quoted();
  assert.ok(v.target.notes.includes(T.wont_show.hidden));
});

test("uploading the reference: the button says upload then price, and is busy while uploading", async () => {
  const w = createWorld();
  await w.quoted();
  await w.ctl.setReference(true);
  await w.settle();
  assert.deepEqual(w.ctl.view().button, { label: "Add image above (upload reference, then price)", enabled: true, busy: false });
  let mid = null;
  w.scen.uploads.push(() => {
    mid = w.ctl.view();
    return answers.ok({ asset: { id: "asset_TESTREF0001" } });
  });
  await w.ctl.generate();
  assert.equal(mid.button.enabled, false);
  assert.equal(mid.button.busy, true);
  assert.equal(mid.jobs[0].status, "Uploading the reference");
});

test("awaiting approval: the row reads waiting for you", async () => {
  const w = createWorld();
  await w.quoted();
  await w.ctl.setReference(true);
  await w.settle();
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.ctl.view().jobs[0].status, "Reference uploaded: waiting for you");
});

test("submitting: the button is busy and the row reads Sending", async () => {
  const w = createWorld();
  await w.quoted();
  w.scen.paid.push(answers.timeout());
  const p = w.ctl.generate();
  await flush();
  const v = w.ctl.view();
  assert.deepEqual(v.button, { label: "Add image above · …", enabled: false, busy: true });
  assert.equal(v.jobs[0].status, "Sending...");
  await w.clock.advance(60000);
  await p;
});

test("a request refused at submit: the reason is under the button and on the row", async () => {
  const w = createWorld();
  await w.quoted();
  w.scen.paid.push(answers.paymentRequired());
  await w.ctl.generate();
  await w.settle();
  const v = w.ctl.view();
  assert.ok(v.under.includes(T.not_enough));
  assert.equal(v.jobs[0].status, T.not_enough);
  assert.deepEqual(v.jobs[0].actions.map((a) => a.name), ["copy_error"]);
});

test("queued and generating rows read their state", async () => {
  const w = createWorld();
  await w.quoted();
  w.scen.jobs.push(answers.job("job_TESTPAID0001", "queued"), answers.job("job_TESTPAID0001", "in-progress", { progress: 0.4 }));
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.ctl.view().jobs[0].status, "Queued on Scenario");
  await w.settle(3000);
  assert.equal(w.ctl.view().jobs[0].status, "Generating, 40%");
});

test("generation failed: the row reads Scenario's text", async () => {
  const w = createWorld();
  await w.quoted();
  w.scen.jobs.push(answers.job("job_TESTPAID0001", "failure", { metadata: { error: "The model crashed" } }));
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.ctl.view().jobs[0].status, "The model crashed");
});

test("placed: the last placement line with its Undo name", async () => {
  const w = createWorld();
  await w.quoted();
  w.scen.jobs.push(answers.job("job_TESTPAID0001", "success"));
  await w.ctl.generate();
  await w.settle();
  const v = w.ctl.view();
  assert.equal(v.jobs[0].status, "Placed");
  assert.deepEqual(v.last, { line: 'Last: image · quoted 12, charged 2 CU · in "Main"', undo: "Undo: Edit > Undo Scenario: Place image", undo_note: null, lines: [] });
});

test("place failed with the target gone offers Place here, disabled while no comp is active", async () => {
  const w = createWorld();
  await w.quoted();
  w.scen.jobs.push(answers.job("job_TESTPAID0001", "success"));
  w.host.on("place", { ok: false, error: { type: "LayerGone", message: "gone" } });
  await w.ctl.generate();
  await w.settle();
  let row = w.ctl.view().jobs[0];
  assert.equal(row.status, T.layer_gone);
  assert.deepEqual(row.actions.map((a) => a.name), ["place_here", "copy_error"]);
  assert.equal(row.actions[0].disabled, false);
  w.host.state.target = target({ comp: null });
  await w.ctl.refresh();
  row = w.ctl.view().jobs[0];
  assert.equal(row.actions[0].disabled, true);
  assert.equal(row.actions[0].hint, T.click_comp_first);
});

test("Unknown: the header counts it and the row offers Check again", async () => {
  const w = createWorld();
  await w.quoted();
  w.scen.paid.push(answers.timeout());
  const p = w.ctl.generate();
  await flush();
  await w.clock.advance(60000);
  await p;
  const v = w.ctl.view();
  assert.equal(v.header.attention, 1);
  assert.equal(v.jobs[0].attention, true);
  assert.equal(v.jobs[0].detail, T.unknown_help);
  assert.deepEqual(v.jobs[0].actions.map((a) => a.name), ["check_again", "copy_error"]);
});

test("price checks stopped: the button is off with the reason under it", async () => {
  const w = createWorld();
  w.scen.prices.push(answers.quote(12, { job: { jobId: "job_TESTALARM01" } }));
  await w.quoted();
  await w.settle();
  const v = w.ctl.view();
  assert.equal(v.button.enabled, false);
  assert.ok(v.under.includes(T.checks_stopped));
  assert.match(w.ctl.diagnostics(), /Price checks stopped: yes/);
});

test("price checks stopped while the confirmation card is open: the card is closed and the reason is under the button", async () => {
  const w = createWorld();
  w.scen.prices.push(answers.quote(150));
  await w.quoted();
  await w.ctl.generate();
  assert.ok(w.ctl.view().confirm, "the card is open");
  // After Effects reports price checks stopped (another panel's alarm).
  w.host.state.price_checks_stopped = true;
  await w.ctl.refresh();
  const v = w.ctl.view();
  assert.equal(v.confirm, null);
  assert.equal(v.button.enabled, false);
  assert.ok(v.under.includes(T.checks_stopped));
});

test("a from price says the charge can be higher under the button", async () => {
  const models = require("../shared/models.json");
  const m = models.image[0];
  m.price_kind = "from";
  try {
    const w = createWorld();
    w.scen.prices.push(answers.quote(5));
    const v = await w.quoted();
    assert.equal(v.button.label, "Add image above · from 5 CU");
    assert.ok(v.under.includes(T.charge_can_be_higher));
  } finally {
    delete m.price_kind;
  }
});

test("the Jobs list shows the six newest rows when none of them needs the person", async () => {
  const w = createWorld();
  await w.quoted();
  for (let i = 0; i < 8; i++) {
    w.scen.paid.push(answers.paymentRequired());
    await w.ctl.generate();
    await w.settle(600);
    w.clock.set(w.clock.now() + 1000);
  }
  assert.equal(w.disk().length, 8);
  const newest = w.disk().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 6).map((r) => r.local_id);
  assert.deepEqual(w.ctl.view().jobs.map((r) => r.id), newest);
});

test("opening Jobs keeps every failed row that the header counted in the list, past the six-row limit", async () => {
  const w = createWorld();
  await w.quoted();
  for (let i = 0; i < 7; i++) {
    w.scen.jobs.push(answers.job("job_TESTFAIL000" + i, "failure", { metadata: { error: "The model crashed" } }));
    w.scen.paid.push(answers.jobAccepted("job_TESTFAIL000" + i, 12));
    await w.ctl.generate();
    await w.settle(600);
    w.clock.set(w.clock.now() + 1000);
  }
  assert.equal(w.disk().filter((r) => r.state === "failed").length, 7);
  assert.equal(w.ctl.view().header.attention, 7);
  w.ctl.jobsSeen();
  assert.equal(w.ctl.view().header.attention, 0);
  assert.equal(w.ctl.view().jobs.length, 7, "the seven rows that prompted the visit stay listed");
  w.clock.set(w.clock.now() + 1000);
  w.ctl.jobsSeen();
  assert.equal(w.ctl.view().jobs.length, 6, "at the next visit they are ordinary history");
});

test("a model row priced for an earlier prompt shows no price once the prompt changes", async () => {
  const w = createWorld();
  await w.quoted();
  await w.ctl.priceRows();
  await w.settle();
  const first = w.ctl.view().form.models[0];
  assert.equal(first.price, "12 CU");
  w.ctl.setPrompt("another prompt");
  assert.equal(w.ctl.view().form.models[0].price, T.price_after_prompt);
  await w.ctl.priceRows();
  await w.settle();
  assert.equal(w.ctl.view().form.models[0].price, "12 CU");
});

test("sign in outcome: a refused key reads key refused", async () => {
  const w = createWorld({ signedIn: false });
  await w.start();
  const out = await w.ctl.saveAndTest("api_TESTKEY9999", "secret_TESTSECRET9999");
  assert.equal(out.ok, false);
  assert.deepEqual(w.ctl.view().account.outcome, { ok: false, text: T.state.key_refused });
});

test("the store kind shows where the key is kept", async () => {
  const w = createWorld({ storeKind: "file" });
  await w.start();
  assert.equal(w.ctl.view().account.stored, T.stored_file);
});

test("the agents switch shows in the header", async () => {
  const w = createWorld();
  w.host.state.bridge.agents_may_modify = true;
  await w.start();
  assert.equal(w.ctl.view().header.agents_can_edit, true);
});

// ---- build review round 3

test("a paid Unknown row stays in the Jobs list after six newer refused rows, with Check again, Link this job and Mark not sent (P7)", async () => {
  const w = createWorld();
  await w.quoted();
  w.scen.paid.push(answers.timeout());
  const p = w.ctl.generate();
  await flush();
  await w.clock.advance(60000);
  await p;
  await w.settle();
  for (let i = 0; i < 6; i++) {
    w.clock.set(w.clock.now() + 1000);
    w.ctl.setPrompt("another prompt " + i);
    await w.settle(600);
    w.scen.paid.length = 0;
    w.scen.paid.push(answers.paymentRequired());
    await w.ctl.generate();
    await w.settle();
  }
  w.ctl.setPrompt(PROMPT);
  await w.settle(600);
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.paid().length, 7);
  assert.ok(w.ctl.view().under.includes(T.matching_running));
  const unknown = w.disk().find((r) => r.state === "uncertain");
  assert.ok(unknown, "the Unknown row is on disk");
  let row = w.ctl.view().jobs.find((r) => r.id === unknown.local_id);
  assert.ok(row, "the Unknown row is in the Jobs list");
  assert.equal(w.ctl.view().jobs.length, 6, "one list: the Unknown row and the five newest others");
  assert.deepEqual(w.ctl.view().jobs.map((r) => r.id), w.disk().sort((a, b) => b.created_at.localeCompare(a.created_at) || b.local_id.localeCompare(a.local_id)).map((r) => r.local_id).filter((id, i, all) => id === unknown.local_id || i < 5), "newest first");
  // Scenario lists one job of that time that does not match: the three actions are offered.
  w.mock.on("GET", "/v1/jobs", answers.ok({ jobs: [{ jobId: "job_TESTOTHER01", jobType: "custom", status: "success", createdAt: unknown.claimed_at, metadata: { input: { modelId: "model_other" } } }] }));
  await w.ctl.job("check_again", unknown.local_id);
  await w.settle();
  row = w.ctl.view().jobs.find((r) => r.id === unknown.local_id);
  assert.deepEqual(row.actions.map((a) => a.name), ["check_again", "link", "mark_not_sent", "copy_error"]);
});

test("when six rows or more need the person, the Jobs list shows only them", async () => {
  const w = createWorld();
  await w.quoted();
  for (let i = 0; i < 7; i++) {
    w.clock.set(w.clock.now() + 1000);
    w.ctl.setPrompt("prompt " + i);
    await w.settle(600);
    w.scen.paid.length = 0;
    w.scen.paid.push(i === 3 ? answers.paymentRequired() : answers.timeout());
    const p = w.ctl.generate();
    await flush();
    await w.clock.advance(60000);
    await p;
    await w.settle();
  }
  assert.equal(w.disk().length, 7);
  const jobs = w.ctl.view().jobs;
  assert.equal(jobs.length, 6);
  assert.ok(jobs.every((r) => r.status !== "Not enough CU for this job. Nothing was sent."), "the refused row is left out");
});

test("a placement answered ok with outcome partial reads Placed and lists its warnings and what stayed, under the row and under Last (P2)", async () => {
  const w = createWorld();
  await w.quoted();
  w.scen.jobs.push(answers.job("job_TESTPAID0001", "success"));
  w.host.on("place", {
    ok: true,
    outcome: "partial",
    result: {
      comp_id: 1,
      comp_name: "Main",
      layer_id: 8,
      undo_name: "Scenario: Place image",
      outcome: "partial",
      stayed: ["the visibility of 1 layer(s) could not be written back"],
      warnings: [
        { code: "aspect_differs", message: "The result does not have the layer's proportions: it covers the layer and goes past it on one side." },
        { code: "matched_at_playhead", message: "Layer 'Plate' moves over time: the result matches it at the playhead only." }
      ]
    }
  });
  await w.ctl.generate();
  await w.settle();
  const v = w.ctl.view();
  assert.equal(v.jobs[0].status, "Placed");
  const lines = [
    "The result does not have the layer's proportions: it covers the layer and goes past it on one side.",
    "Layer 'Plate' moves over time: the result matches it at the playhead only.",
    texts.fill(T.stayed, { what: "the visibility of 1 layer(s) could not be written back" })
  ];
  assert.deepEqual(v.jobs[0].lines, lines);
  assert.deepEqual(v.last.lines, lines);
  assert.equal(v.last.undo, "Undo: Edit > Undo Scenario: Place image");
  assert.equal(v.last.undo_note, null);
});

test("a placement whose answer says Edit > Undo is not known to take back a change shows that message beside the Undo line", async () => {
  const w = createWorld();
  await w.quoted();
  w.scen.jobs.push(answers.job("job_TESTPAID0001", "success"));
  const NO_UNDO = "Edit > Undo is not known to take back: the tag comment (not measured in After Effects 27.0). The step named in undo_name covers the other changes of the call.";
  w.host.on("place", { ok: true, result: { comp_id: 1, comp_name: "Main", layer_id: 7, undo_name: "Scenario: Replace placeholder", outcome: "committed", stayed: [], warnings: [{ code: "no_undo_step", message: NO_UNDO }] } });
  await w.ctl.generate();
  await w.settle();
  const v = w.ctl.view();
  assert.equal(v.last.undo, "Undo: Edit > Undo Scenario: Replace placeholder");
  assert.equal(v.last.undo_note, NO_UNDO);
  assert.deepEqual(v.last.lines, [], "said once, beside the Undo line");
  assert.deepEqual(v.jobs[0].lines, [NO_UNDO]);
});

test("a failed placement whose outcome is partial stays place failed, lists what stayed and still offers Place", async () => {
  const w = createWorld();
  await w.quoted();
  w.scen.jobs.push(answers.job("job_TESTPAID0001", "success"));
  w.host.on("place", { ok: false, outcome: "partial", stayed: ["layer 'result.png' in 'Main'"], error: { type: "Internal", message: "After Effects raised an error in place." } });
  await w.ctl.generate();
  await w.settle();
  const row = w.ctl.view().jobs[0];
  assert.equal(w.disk()[0].state, "apply_failed");
  assert.equal(row.detail, "After Effects raised an error in place.");
  assert.deepEqual(row.lines, [texts.fill(T.stayed, { what: "layer 'result.png' in 'Main'" })]);
  assert.deepEqual(row.actions.map((a) => a.name), ["place", "copy_error"]);
});

test("a key refused while a job is followed: the row says so and the account shows the refused key", async () => {
  const w = createWorld();
  await w.quoted();
  w.scen.jobs.push(answers.unauthorized());
  await w.ctl.generate();
  await w.settle();
  const v = w.ctl.view();
  assert.equal(v.jobs[0].status, "Queued on Scenario");
  assert.equal(v.jobs[0].note, T.job_key_refused);
  assert.deepEqual(v.account.outcome, { ok: false, text: T.state.key_refused });
});

test("a price above zero that rounds to 0.000 reads under 0.001 CU, and a confirm limit of 0 asks to confirm it", async () => {
  const w = createWorld();
  w.scen.prices.push(answers.quote(0.0004));
  let v = await w.quoted();
  assert.equal(v.button.label, "Add image above · under 0.001 CU");
  w.ctl.setConfirmAbove(0);
  await w.ctl.generate();
  v = w.ctl.view();
  assert.equal(w.paid().length, 0, "the confirm limit applies");
  assert.equal(v.confirm.text, require("../shared/models.json").image[0].name + ": this costs under 0.001 CU, above your Confirm above setting of 0 CU.");
  await w.ctl.confirm();
  assert.equal(w.paid().length, 1);
});

test("a price of exactly zero still pays at once with a confirm limit of 0", async () => {
  const w = createWorld();
  w.scen.prices.push(answers.quote(0));
  const v = await w.quoted();
  assert.equal(v.button.label, "Add image above · Free");
  w.ctl.setConfirmAbove(0);
  await w.ctl.generate();
  assert.equal(w.paid().length, 1);
});

// ---- round 4 (Product and UX 1, 4, 6 to 9; Skeptic panel 3 and 4)

const models = require("../core/models.js");
const modelsData = require("../shared/models.json");
const { projectRecord } = require("./helpers/mock-scenario.js");
const KEY2 = "api_TESTKEY0002";
const SECRET2 = "secret_TESTSECRET0002";

test("after a paid click answered queued, the line under the button follows the job, and its failure stays until the next click or a visit to Jobs (Product 1a)", async () => {
  const w = createWorld();
  await w.quoted();
  w.scen.paid.push(answers.jobAccepted("job_TESTFOLLOW01", 12), answers.jobAccepted("job_TESTFOLLOW02", 12));
  w.scen.jobs.push((r, id) => (id === "job_TESTFOLLOW01" ? answers.job(id, "in-progress", { progress: 0.4 }) : answers.job(id, "queued")));
  await w.ctl.generate();
  await w.settle();
  assert.ok(w.ctl.view().under.includes("Sent. Generating on Scenario, 40% (see Jobs)."), JSON.stringify(w.ctl.view().under));
  // the form moves on: the line stays
  w.ctl.setPrompt("another prompt");
  await w.settle(600);
  assert.ok(w.ctl.view().under.includes("Sent. Generating on Scenario, 40% (see Jobs)."));
  w.scen.jobs.length = 0;
  w.scen.jobs.push((r, id) => (id === "job_TESTFOLLOW01" ? answers.job(id, "failure", { metadata: { error: "The model crashed" } }) : answers.job(id, "queued")));
  await w.settle(10000);
  await w.settle(10000);
  const failed = w.disk().find((x) => x.job_id === "job_TESTFOLLOW01");
  assert.equal(failed.state, "failed");
  const line = "The job failed on Scenario: The model crashed." + (texts.detail(failed) ? " " + texts.detail(failed) + "." : "") + " See Jobs.";
  assert.ok(w.ctl.view().under.includes(line), JSON.stringify(w.ctl.view().under));
  // a visit to Jobs takes the failure off the main screen
  w.ctl.jobsSeen();
  assert.ok(!w.ctl.view().under.includes(line));
  // the next click follows its own job
  w.ctl.setPrompt(PROMPT);
  await w.settle(600);
  await w.ctl.generate();
  await w.settle();
  assert.ok(w.ctl.view().under.includes("Sent. Queued on Scenario (see Jobs)."), JSON.stringify(w.ctl.view().under));
});

test("a failed job's line under the button goes at the next click (Product 1a)", async () => {
  const w = createWorld();
  await w.quoted();
  w.scen.jobs.push(answers.job("job_TESTPAID0001", "failure", { metadata: { error: "The model crashed" } }));
  await w.ctl.generate();
  await w.settle();
  assert.ok(w.ctl.view().under.some((t) => t.startsWith("The job failed on Scenario: The model crashed.")));
  w.ctl.setPrompt("another prompt");
  await w.settle(600);
  w.scen.paid.push(answers.paymentRequired());
  await w.ctl.generate();
  await w.settle();
  const under = w.ctl.view().under;
  assert.ok(!under.some((t) => t.startsWith("The job failed on Scenario")), JSON.stringify(under));
  assert.ok(under.includes(T.not_enough));
});

test("the header counts every row that needs the person: Unknown, place failed, key refused, and a failed row until Jobs is opened (Product 1b)", async () => {
  const w = createWorld();
  await w.quoted();
  const reads = {
    job_TESTFAIL0001: answers.job("job_TESTFAIL0001", "failure", { metadata: { error: "The model crashed" } }),
    job_TESTPLACE001: answers.job("job_TESTPLACE001", "success"),
    job_TESTKEY00001: answers.unauthorized()
  };
  w.scen.jobs.push((r, id) => reads[id] || answers.job(id, "queued"));
  w.host.on("place", { ok: false, error: { type: "LayerGone", message: "gone" } });
  let n = 0;
  async function click(paid) {
    w.clock.set(w.clock.now() + 1000);
    w.ctl.setPrompt("prompt " + n++);
    await w.settle(600);
    w.scen.paid.length = 0;
    w.scen.paid.push(paid);
    const p = w.ctl.generate();
    await flush();
    if (paid.hang) await w.clock.advance(60000);
    await p;
    await w.settle();
  }
  await click(answers.timeout());
  assert.equal(w.ctl.view().header.attention, 1, "Unknown");
  await click(answers.jobAccepted("job_TESTFAIL0001", 12));
  assert.equal(w.ctl.view().header.attention, 2, "a failed row the person has not seen in Jobs");
  assert.equal(w.ctl.view().jobs.find((r) => r.status === "The model crashed").attention, true);
  w.ctl.jobsSeen();
  assert.equal(w.ctl.view().header.attention, 1, "seen in Jobs: the failed row no longer counts");
  assert.equal(w.ctl.view().jobs.find((r) => r.status === "The model crashed").attention, false);
  await click(answers.jobAccepted("job_TESTPLACE001", 12));
  assert.equal(w.disk().find((r) => r.job_id === "job_TESTPLACE001").state, "apply_failed");
  assert.equal(w.ctl.view().header.attention, 2, "place failed");
  await click(answers.jobAccepted("job_TESTKEY00001", 12));
  assert.ok(w.disk().find((r) => r.job_id === "job_TESTKEY00001").key_refused);
  assert.equal(w.ctl.view().header.attention, 3, "key refused");
});

test("the time Jobs was last opened is kept in settings.json, so a failure seen before a restart does not count again (Product 1b)", async () => {
  const w = createWorld();
  await w.quoted();
  w.scen.jobs.push(answers.job("job_TESTPAID0001", "failure", { metadata: { error: "The model crashed" } }));
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.ctl.view().header.attention, 1);
  w.clock.set(w.clock.now() + 1000);
  w.ctl.jobsSeen();
  await w.settle();
  const saved = JSON.parse(w.data.files.get("settings.json"));
  assert.equal(saved.jobs_seen_at, w.clock.now());
  // A new panel reads it back: the failed row is still listed and no longer counts.
  w.ctl.stop();
  const again = require("../core/controller.js").create(w.ports);
  await again.start();
  await w.settle();
  assert.equal(again.view().header.attention, 0);
  const row = again.view().jobs.find((r) => r.status === "The model crashed");
  assert.ok(row, "the failed row is still in the list");
  assert.equal(row.attention, false);
});

test("a key refused at the price check while signed in: no Retry, it says what to do and offers Open Settings (Product 4)", async () => {
  const w = createWorld();
  w.scen.prices.push(answers.unauthorized());
  await w.quoted();
  const v = w.ctl.view();
  assert.equal(v.account.signed_in, true);
  assert.deepEqual(v.price_error, { text: "The price check failed: Scenario did not accept this key and secret. Open Settings, sign out, then paste a valid key and secret.", retry: null, settings: T.open_settings });
  // other failures keep Retry and offer no Settings
  const w2 = createWorld();
  w2.scen.prices.push(answers.serverError(500, "upstream down"));
  await w2.quoted();
  assert.equal(w2.ctl.view().price_error.retry, T.retry);
  assert.equal(w2.ctl.view().price_error.settings, null);
});

test("no target with Video picked: the button reads the video action (Product 8)", async () => {
  const w = createWorld({ target: target({ comp: null }) });
  await w.start();
  w.ctl.setKind("video");
  assert.deepEqual(w.ctl.view().button, { label: T.action.new_video, enabled: false, busy: false });
  w.ctl.setKind("image");
  assert.equal(w.ctl.view().button.label, T.action.new_image);
});

test("the confirmation card names the model and, for a video, the length that will be paid for (Product 9)", async () => {
  const w = createWorld();
  w.scen.prices.push(answers.quote(150));
  await w.quoted();
  await w.ctl.generate();
  const image = modelsData.image[0];
  assert.equal(w.ctl.view().confirm.text, image.name + ": this costs 150 CU, above your Confirm above setting of 100 CU.");
  const v = createWorld();
  v.scen.prices.push(answers.quote(150));
  await v.start();
  v.ctl.setKind("video");
  await v.quoted();
  await v.ctl.generate();
  const m = models.list("video")[0];
  const planned = models.plan(m, "video", { width: 1920, height: 1080, seconds: 5 });
  assert.equal(v.ctl.view().confirm.text, m.name + ", " + models.secondsText(planned.duration) + ": this costs 150 CU, above your Confirm above setting of 100 CU.");
});

test("a job nobody follows says so: signed out, or made with another key (Skeptic panel 3)", async () => {
  const w = createWorld();
  await w.quoted();
  w.scen.jobs.push(answers.job("job_TESTPAID0001", "queued"));
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.ctl.view().jobs[0].note, null, "followed: no note");
  await w.ctl.signOut();
  await w.settle(600000);
  let row = w.ctl.view().jobs[0];
  assert.equal(row.status, "Queued on Scenario");
  assert.equal(row.note, "Not followed while signed out. Sign in with the key that made it to continue.");
  w.mock.accounts.push({ key: KEY2, secret: SECRET2, projects: [projectRecord(KEY2)] });
  assert.equal((await w.ctl.saveAndTest(KEY2, SECRET2)).ok, true);
  await w.settle();
  row = w.ctl.view().jobs[0];
  assert.equal(row.note, "Not followed: made with another key. Sign in with the key that made it to continue.");
});

test("the model list's prices are for this target: a new size prices the other models again (Skeptic panel 4, P4)", async () => {
  const w = createWorld();
  await w.quoted();
  await w.ctl.priceRows();
  await w.settle();
  assert.ok(w.ctl.view().form.models.every((m) => m.price === "12 CU"));
  w.scen.prices.length = 0;
  w.scen.prices.push(answers.quote(40));
  w.host.state.target = target({ layer: { width: 3840, height: 2160 } });
  await w.ctl.refresh();
  await w.settle(600);
  await w.ctl.priceRows();
  await w.settle();
  assert.equal(w.ctl.view().button.label, "Add image above · 40 CU");
  assert.deepEqual(w.ctl.view().form.models.map((m) => m.price), w.ctl.view().form.models.map(() => "40 CU"));
});

test("a model row with no price says why (Product 7)", async () => {
  const w = createWorld();
  w.scen.prices.push(answers.quote(12), answers.forbidden("Not allowed for this model"));
  await w.quoted();
  await w.ctl.priceRows();
  await w.settle();
  const rows = w.ctl.view().form.models;
  assert.equal(rows[0].price, "12 CU");
  assert.equal(rows[0].price_note, null);
  assert.equal(rows[1].price, "no price");
  assert.equal(rows[1].price_note, T.forbidden.replace("{message}", "Not allowed for this model"));
});

test("one name per thing in what the person reads: the Scenario script in After Effects, Confirm above, CU limit, Copy diagnostics in Settings (Product 6)", async () => {
  const all = [];
  (function walk(o) {
    for (const k of Object.keys(o)) typeof o[k] === "string" ? all.push([k, o[k]]) : walk(o[k]);
  })(T);
  for (const [k, s] of all) {
    // the switch note names the After Effects skills' own test bridge, another product
    if (k !== "switch_note") assert.doesNotMatch(s, /\bbridge\b|After Effects link/i, k);
    assert.doesNotMatch(s, /CU cap|confirm limit|Scenario settings/, k);
  }
  for (const s of [T.link_missing, T.link_version]) assert.match(s, /^The Scenario script in After Effects /);
  assert.equal(T.link_row, "Scenario script in After Effects");
  assert.match(T.link_missing, /Copy diagnostics in Settings\.$/);
  assert.match(T.confirm, /your Confirm above setting of \{limit\} CU/);
  assert.equal(T.confirm_above, "Confirm above");
  assert.match(T.confirm_note_2, /CU limit/);
  const w = createWorld();
  await w.start();
  assert.ok(w.ctl.diagnostics().split("\n").includes("Scenario script in After Effects: " + VERSION + " (ok)"));
  assert.doesNotMatch(w.ctl.diagnostics(), /Bridge/);
});

test("next steps: After Effects busy, no key saved, and a sign-out with jobs running each say what to do (Product 7)", () => {
  assert.equal(T.host_busy, "After Effects is busy: close any open dialog or stop the preview.");
  assert.equal(T.state.not_signed_in, "No account is saved. Sign in on the main screen: click Scenario at the top.");
  assert.equal(T.sign_out_jobs, "Jobs still running are followed again after a sign-in with the same key.");
});

test("the model list's prices are for this target: a new length of the layer prices the video models again (Skeptic panel 4)", async () => {
  const w = createWorld();
  await w.start();
  w.ctl.setKind("video");
  await w.quoted();
  await w.ctl.priceRows();
  await w.settle();
  assert.ok(w.ctl.view().form.models.every((m) => m.price === "12 CU"), JSON.stringify(w.ctl.view().form.models.map((m) => m.price)));
  w.scen.prices.length = 0;
  w.scen.prices.push(answers.quote(40));
  w.host.state.target = target({ layer: { out_s: 10 } });
  await w.ctl.refresh();
  await w.settle(600);
  await w.ctl.priceRows();
  await w.settle();
  assert.deepEqual(w.ctl.view().form.models.map((m) => m.price), w.ctl.view().form.models.map(() => "40 CU"));
});
