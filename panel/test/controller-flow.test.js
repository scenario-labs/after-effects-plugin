"use strict";
// The controller's flow (SPEC 2.4, 5.2, 5.3): the link to After Effects and
// its states, a busy After Effects that is not a missing bridge, what the
// panel tells the bridge, the reference capture, and the settings actions
// that take outside input (setBridge, setConfirmAbove, open, copy).

const test = require("node:test");
const assert = require("node:assert/strict");
const { createWorld, target, PROMPT, VERSION, answers, flush } = require("./helpers/fakes-controller.js");
const { T } = require("../core/texts.js");
const API = require("../shared/scenario-api.json");

const BUSY = { ok: false, error: { type: "AfterEffectsBusy", message: "After Effects is busy." } };
const ALLOWED_PANEL_STATE = ["signed_in", "project_name", "uncertain_jobs", "panel_version"];

// ---- link states

test("a ping that answers with the panel's version is link state ok", async () => {
  const w = createWorld();
  await w.start();
  const v = w.ctl.view();
  assert.equal(v.link.state, "ok");
  assert.equal(v.link.text, null);
  assert.equal(v.link.busy, false);
});

test("no answer to ping is link state missing, with its text", async () => {
  const w = createWorld();
  w.host.on("ping", new Error("evalScript returned EvalScript error"));
  await w.start();
  const v = w.ctl.view();
  assert.equal(v.link.state, "missing");
  assert.equal(v.link.text, T.link_missing);
  assert.equal(v.button.enabled, false);
});

test("a ping that says the scripting preference is off is link state pref_off", async () => {
  const w = createWorld();
  w.host.state.scripting_pref = false;
  await w.start();
  assert.equal(w.ctl.view().link.state, "pref_off");
  assert.equal(w.ctl.view().link.text, T.link_pref_off);
});

test("no ping and the preference off on disk is link state pref_off; on disk on is missing", async () => {
  const w = createWorld();
  w.host.on("ping", { ok: false, error: { type: "NotConnected", message: "x" } });
  w.host.state.pref_on_disk = false;
  await w.start();
  assert.equal(w.ctl.view().link.state, "pref_off");
  assert.equal(w.ctl.view().settings.pref, false);
  w.host.state.pref_on_disk = true;
  await w.ctl.refresh();
  assert.equal(w.ctl.view().link.state, "missing");
});

test("a bridge of another version is link state version", async () => {
  const w = createWorld();
  w.host.state.version = "0.0.9";
  await w.start();
  assert.equal(w.ctl.view().link.state, "version");
  assert.equal(w.ctl.view().link.text, T.link_version);
  assert.equal(w.ctl.view().link.version, "0.0.9");
});

test("a link that is not ok asks for no target and no price", async () => {
  const w = createWorld();
  w.host.state.version = "0.0.9";
  await w.start();
  w.ctl.setPrompt(PROMPT);
  await w.settle(600);
  assert.equal(w.host.calls("target").length, 0);
  assert.equal(w.priceChecks().length, 0);
});

// ---- After Effects busy is not "bridge missing"

test("before the first ping answers the link is checking, with no text", async () => {
  const w = createWorld();
  const v = w.ctl.view();
  assert.equal(v.link.state, "checking");
  assert.equal(v.link.text, null);
});

test("a panel that starts while After Effects is busy stays checking until a ping answers", async () => {
  const w = createWorld();
  w.host.on("ping", BUSY, BUSY, { ok: true, result: { version: VERSION, scripting_pref: true, panel: { price_checks_stopped: false } } });
  await w.start();
  let v = w.ctl.view();
  assert.equal(v.link.state, "checking");
  assert.equal(v.link.text, null);
  assert.equal(v.link.busy, true);
  assert.ok(v.under.includes(T.host_busy));
  await w.ctl.refresh();
  assert.equal(w.ctl.view().link.state, "checking");
  await w.ctl.refresh();
  v = w.ctl.view();
  assert.equal(v.link.state, "ok");
  assert.equal(v.link.busy, false);
  assert.ok(!v.under.includes(T.host_busy));
});

test("a busy ping keeps the target, the quote and the link line, and the next good ping clears the flag", async () => {
  const w = createWorld();
  await w.quoted();
  const before = w.ctl.view();
  const stateCalls = w.host.calls("panel_state").length;
  const checks = w.priceChecks().length;
  w.host.on("ping", BUSY);
  await w.ctl.refresh();
  await w.settle(600);
  const v = w.ctl.view();
  assert.equal(v.link.state, "ok");
  assert.equal(v.link.text, null);
  assert.equal(v.link.busy, true);
  assert.deepEqual(v.target, before.target);
  assert.deepEqual(v.button, before.button, "the button stays as it was");
  assert.ok(v.under.includes(T.host_busy));
  assert.equal(w.priceChecks().length, checks, "the quote was not reset");
  assert.equal(w.host.calls("panel_state").length, stateCalls, "panel_state is not sent again for a busy ping");
  w.host.on("ping", { ok: true, result: { version: VERSION, scripting_pref: true, panel: { price_checks_stopped: false } } });
  await w.ctl.refresh();
  await w.settle(600);
  const after = w.ctl.view();
  assert.equal(after.link.busy, false);
  assert.ok(!after.under.includes(T.host_busy));
  assert.deepEqual(after.button, before.button);
  assert.equal(w.priceChecks().length, checks);
  assert.equal(w.host.calls("panel_state").length, stateCalls, "the link never went down");
});

test("a busy target answer keeps the target and the quote", async () => {
  const w = createWorld();
  await w.quoted();
  const before = w.ctl.view();
  const checks = w.priceChecks().length;
  w.host.on("target", BUSY);
  await w.ctl.refresh();
  await w.settle(600);
  const v = w.ctl.view();
  assert.equal(v.link.busy, true);
  assert.deepEqual(v.target, before.target);
  assert.deepEqual(v.button, before.button);
  assert.equal(w.priceChecks().length, checks);
});

test("a busy settings_get keeps the bridge switches", async () => {
  const w = createWorld();
  w.host.state.bridge.agents_may_modify = true;
  await w.start();
  assert.equal(w.ctl.view().settings.switches.agents_may_modify, true);
  w.host.on("settings_get", BUSY);
  await w.ctl.refresh();
  assert.equal(w.ctl.view().settings.switches.agents_may_modify, true);
});

test("a click while After Effects is busy still goes through generate and pays once", async () => {
  const w = createWorld();
  await w.quoted();
  w.host.on("ping", BUSY);
  await w.ctl.refresh();
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.paid().length, 1);
});

// ---- the target and the quote

test("a target that changes resets the quote and prices the new target; the same target does not", async () => {
  const w = createWorld();
  await w.quoted();
  const checks = w.priceChecks().length;
  await w.ctl.refresh();
  await w.settle(600);
  assert.equal(w.priceChecks().length, checks, "same target: no new price check");
  w.host.state.target = target({ layer: { id: 9, width: 1280, height: 720 } });
  await w.ctl.refresh();
  assert.equal(w.ctl.view().button.label, "Add image above · …");
  await w.settle(600);
  assert.equal(w.priceChecks().length, checks + 1);
  assert.equal(w.priceChecks().at(-1).body.width, 1280);
});

test("a target that goes away disables the button", async () => {
  const w = createWorld();
  await w.quoted();
  w.host.state.target = target({ comp: null });
  await w.ctl.refresh();
  const v = w.ctl.view();
  assert.equal(v.target.valid, false);
  assert.equal(v.button.enabled, false);
});

// ---- what the bridge is told

test("panel_state tells the bridge signed_in, the project name and the Unknown count when the link comes up, and nothing else", async () => {
  const w = createWorld();
  await w.start();
  const calls = w.host.calls("panel_state");
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.keys(calls[0].args).sort(), ALLOWED_PANEL_STATE.slice().sort());
  assert.equal(calls[0].args.signed_in, true);
  assert.equal(calls[0].args.project_name, "Fall campaign");
  assert.equal(calls[0].args.uncertain_jobs, 0);
  for (let i = 0; i < 5; i++) await w.ctl.refresh();
  assert.equal(w.host.calls("panel_state").length, 1, "not repeated while the link stays up");
  const names = new Set(w.host.log.map((c) => c.name));
  assert.deepEqual([...names].sort(), ["panel_state", "ping", "settings_get", "target"]);
});

test("panel_state is sent again when the link comes back up", async () => {
  const w = createWorld();
  await w.start();
  w.host.on("ping", new Error("gone"));
  await w.ctl.refresh();
  assert.equal(w.host.calls("panel_state").length, 1, "nothing is told to a missing bridge");
  w.host.on("ping", { ok: true, result: { version: VERSION, scripting_pref: true, panel: { price_checks_stopped: false } } });
  await w.ctl.refresh();
  assert.equal(w.host.calls("panel_state").length, 2);
});

test("panel_state follows the account and the ledger", async () => {
  const w = createWorld();
  await w.quoted();
  w.scen.paid.push(answers.timeout());
  const p = w.ctl.generate();
  await flush();
  await w.clock.advance(60000);
  await p;
  const last = w.host.calls("panel_state").at(-1).args;
  assert.equal(last.uncertain_jobs, 1);
  await w.ctl.signOut();
  const out = w.host.calls("panel_state").at(-1).args;
  assert.equal(out.signed_in, false);
  assert.equal(out.project_name, null);
  for (const c of w.host.calls("panel_state")) for (const k of Object.keys(c.args)) assert.ok(ALLOWED_PANEL_STATE.includes(k), k);
});

test("a signed-out panel tells the bridge signed_in false", async () => {
  const w = createWorld({ signedIn: false });
  await w.start();
  assert.equal(w.host.calls("panel_state")[0].args.signed_in, false);
});

// ---- the reference capture

async function capture(w, layer) {
  if (layer) w.host.state.target = target({ layer });
  await w.quoted();
  await w.ctl.setReference(true);
  await w.settle();
  return w.ctl.view().form.reference;
}

test("the capture for Add above asks for the layer alone", async () => {
  const w = createWorld();
  const r = await capture(w);
  assert.equal(r.label, T.reference_layer);
  assert.equal(r.caption, T.reference_alone);
  assert.equal(w.host.calls("capture")[0].args.view, "alone");
  assert.equal(r.state, "ready");
  assert.equal(r.width, 1920);
});

test("the capture for Replace placeholder asks for the shot behind it", async () => {
  const w = createWorld();
  const r = await capture(w, { placeholder: true, type: "placeholder" });
  assert.equal(r.label, T.reference_behind);
  const c = w.host.calls("capture")[0].args;
  assert.equal(c.view, "behind");
  assert.deepEqual([c.comp_id, c.layer_id], [1, 7]);
  assert.equal(c.dir, w.work.made[0].dir, "the capture goes to the work folder the panel made");
});

test("a capture answer whose path is outside the work folder is refused and nothing is encoded or uploaded", async () => {
  for (const bad of ["/etc/passwd.png", "/plugin/work/work_1/../x.png", "/plugin/work/work_1/sub/x.png", "/plugin/work/work_10/x.png"]) {
    const w = createWorld();
    w.host.state.capture = { path: bad };
    const r = await capture(w);
    assert.equal(r.state, "failed", bad);
    assert.equal(w.enc.calls.length, 0, bad);
    assert.ok(w.work.removed.includes("work_1"), "the work folder is removed after the failure");
    await w.ctl.generate();
    await w.settle();
    assert.equal(w.uploads().length, 0);
    assert.equal(w.paid().length, 0);
  }
});

test("a capture that After Effects refuses fails and removes the work folder", async () => {
  const w = createWorld();
  w.host.on("capture", { ok: false, error: { type: "Internal", message: "saveFrameToPng failed" } });
  const r = await capture(w);
  assert.equal(r.state, "failed");
  assert.match(r.error, /saveFrameToPng failed/);
  assert.deepEqual(w.work.removed, ["work_1"]);
});

test("a capture answered ok with outcome partial fails the reference, says what stayed, and nothing is uploaded or paid (P4)", async () => {
  const w = createWorld();
  w.host.on("capture", (args) => ({
    ok: true,
    outcome: "partial",
    stayed: ["the visibility of 1 layer(s) could not be written back"],
    undo_name: "Scenario: Capture",
    result: { path: args.dir + "/capture.png", bpc: 8, linearized: false, color_engine: "adobe", working_space: "sRGB IEC61966-2.1", quantized: false, width: 1920, height: 1080 }
  }));
  const r = await capture(w);
  assert.equal(r.state, "failed");
  assert.equal(r.error, T.capture_partial.replace("{what}", "the visibility of 1 layer(s) could not be written back"));
  assert.equal(w.enc.calls.length, 0, "the frame is not encoded");
  assert.deepEqual(w.work.removed, ["work_1"]);
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.uploads().length, 0);
  assert.equal(w.paid().length, 0);
});

test("at start the panel asks the work folder to remove its own reference folders older than a day", async () => {
  const w = createWorld();
  await w.start();
  assert.deepEqual(w.work.swept, [24 * 60 * 60 * 1000]);
});

test("the reduce loop stops at the step limit when the file never fits", async () => {
  const w = createWorld();
  w.enc.size = () => ({ width: 100000, height: 50000, bytes: API.uploads.max_file_bytes });
  const r = await capture(w);
  assert.equal(w.enc.calls.length, API.uploads.reduce_steps + 1);
  assert.equal(r.state, "failed");
  assert.ok(w.work.removed.includes("work_1"));
});

test("the reduce loop stops at the smallest long side", async () => {
  const w = createWorld();
  w.enc.size = () => ({ width: 300, height: 200, bytes: API.uploads.max_file_bytes });
  const r = await capture(w);
  assert.equal(w.enc.calls.length, 2, "300 px, then 270 px; 243 px is under the floor");
  assert.equal(r.state, "failed");
});

test("a reduced reference says so and keeps the reduced size", async () => {
  const w = createWorld();
  w.enc.size = (o, n) => ({ width: 1920, height: 1080, bytes: n < 3 ? API.uploads.max_file_bytes : 64 });
  const r = await capture(w);
  assert.equal(r.state, "ready");
  assert.equal(w.enc.calls.length, 3);
  assert.equal(w.enc.calls[1].opts.max_side, 1728);
  assert.equal(r.width, 1555);
  assert.ok(r.warnings.includes("Reference reduced to 1555x874 to fit Scenario's upload limit."));
});

test("the quantized and non-sRGB capture warnings show", async () => {
  const w = createWorld();
  w.enc.warnings = ["quantized_capture", "non_srgb_capture"];
  const r = await capture(w);
  assert.ok(r.warnings.includes(T.reference_quantized));
  assert.ok(r.warnings.includes(T.reference_non_srgb));
});

test("the encoder gets the capture's colour facts", async () => {
  const w = createWorld();
  w.host.state.capture = { bpc: 32, linearized: true, color_engine: "ocio", working_space: "ACEScg", quantized: true };
  await capture(w);
  assert.deepEqual(w.enc.calls[0].opts, { bpc: 32, linear: true, engine: "ocio", working_space: "ACEScg", quantized: true, max_side: null });
});

test("the work folder is removed after the upload", async () => {
  const w = createWorld();
  await capture(w);
  assert.deepEqual(w.work.removed, []);
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.uploads().length, 1);
  assert.ok(w.work.removed.includes("work_1"));
  assert.ok(w.ctl.referenceBytes(), "the bytes stay in memory for the thumbnail");
});

test("the work folder is removed after a failed upload", async () => {
  const w = createWorld();
  await capture(w);
  w.scen.uploads.push(answers.serverError(500));
  await w.ctl.generate();
  await w.settle();
  assert.ok(w.work.removed.includes("work_1"));
});

test("a reference unticked while its work folder is being made: the folder is removed and nothing is captured", async () => {
  const w = createWorld();
  await w.quoted();
  let release;
  const gate = new Promise((r) => (release = r));
  const make = w.ports.work.make;
  w.ports.work.make = async () => {
    await gate;
    return make();
  };
  const tick = w.ctl.setReference(true);
  await flush();
  await w.ctl.setReference(false);
  release();
  await tick;
  await w.settle();
  assert.equal(w.work.made.length, 1);
  assert.deepEqual(w.work.removed, ["work_1"]);
  assert.equal(w.host.calls("capture").length, 0);
  assert.equal(w.enc.calls.length, 0);
});

test("a new capture drops the previous one's work folder", async () => {
  const w = createWorld();
  await capture(w);
  await w.ctl.setReference(true);
  await w.settle();
  assert.ok(w.work.removed.includes("work_1"));
  assert.equal(w.work.made.length, 2);
});

test("a video model offers the first frame and sends the asset id in its image input", async () => {
  const w = createWorld();
  await w.start();
  w.ctl.setKind("video");
  const r = await capture(w);
  assert.equal(r.label, T.reference_frame);
  await w.ctl.generate();
  await w.settle();
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.paid().length, 1);
  assert.equal(w.paid()[0].body.image, "asset_TESTREF0001");
});

// ---- settings actions

test("setBridge accepts only the four switch names and sends a boolean", async () => {
  const w = createWorld();
  await w.start();
  for (const bad of ["available", "agents_may_run", "__proto__", "toString", "", null, 1, ["agents_may_modify"]]) await w.ctl.setBridge(bad, true);
  assert.equal(w.host.calls("settings_set").length, 0);
  for (const name of ["agents_may_modify", "agents_may_switch_renderer", "leave_prompts", "leave_prices"]) await w.ctl.setBridge(name, "yes");
  const calls = w.host.calls("settings_set");
  assert.equal(calls.length, 4);
  for (const c of calls) assert.equal(c.args.value, true);
  const v = w.ctl.view().settings;
  assert.equal(v.switches.agents_may_modify, true);
  assert.equal(v.leave_prices, true);
});

test("a settings_set that After Effects refuses keeps the switch and records its error type", async () => {
  const w = createWorld();
  await w.start();
  w.host.on("settings_set", { ok: false, error: { type: "NoInstallId", message: "no id" } });
  await w.ctl.setBridge("agents_may_modify", true);
  assert.equal(w.ctl.view().settings.switches.agents_may_modify, false);
  assert.match(w.ctl.diagnostics(), /Last errors: .*NoInstallId/);
});

test("setConfirmAbove rejects negative, non-finite and huge values and keeps a good one in settings.json", async () => {
  const w = createWorld();
  await w.start();
  for (const bad of [-1, -0.001, NaN, Infinity, -Infinity, 1000001, 1e300, "abc", undefined, {}]) w.ctl.setConfirmAbove(bad);
  assert.equal(w.ctl.view().settings.confirm_above, 100);
  w.ctl.setConfirmAbove(250.5);
  assert.equal(w.ctl.view().settings.confirm_above, 250.5);
  await flush();
  assert.equal(JSON.parse(w.data.files.get("settings.json")).confirm_above, 250.5);
  w.ctl.setConfirmAbove(0);
  assert.equal(w.ctl.view().settings.confirm_above, 0);
});

test("a confirm limit out of range in settings.json is ignored at start", async () => {
  for (const bad of [-5, 1e9, "50", null]) {
    const w = createWorld();
    w.data.files.set("settings.json", JSON.stringify({ confirm_above: bad }));
    await w.start();
    assert.equal(w.ctl.view().settings.confirm_above, 100, String(bad));
  }
});

test("open opens only the names of the links table, never hosts, $comment, an unknown name or a URL", async () => {
  const w = createWorld();
  const names = Object.keys(API.links).filter((k) => k !== "hosts" && k[0] !== "$");
  for (const n of names) assert.equal(await w.ctl.open(n), true, n);
  assert.deepEqual(w.opened, names.map((n) => API.links[n]));
  for (const u of w.opened) {
    const url = new URL(u);
    assert.equal(url.protocol, "https:");
    assert.ok(API.links.hosts.includes(url.hostname), u);
  }
  const before = w.opened.length;
  for (const bad of ["hosts", "$comment", "unknown", "https://evil.example.invalid/", API.links.get_help, "__proto__", "toString", "constructor", "", null, undefined, 3, ["get_help"], { toString: () => "get_help" }]) {
    assert.equal(await w.ctl.open(bad), false, String(bad));
  }
  assert.equal(w.opened.length, before);
});

test("copy copies only known texts", async () => {
  const w = createWorld();
  await w.start();
  assert.equal(await w.ctl.copy("admin_request"), true);
  assert.equal(await w.ctl.copy("skills"), true);
  assert.equal(await w.ctl.copy("diagnostics"), true);
  assert.equal(await w.ctl.copy("claude_code.local.json"), true);
  assert.equal(w.copied[0], T.admin_request_text);
  assert.equal(w.copied[1], T.skills_command);
  assert.match(w.copied[2], /^Scenario for After Effects /);
  JSON.parse(w.copied[3]);
  const n = w.copied.length;
  for (const bad of ["hosts", "toString", "__proto__", "constructor", "claude_code.local.yaml", "claude_code.local", "x.local.json", "https://evil.example.invalid/", "", null, undefined, 3]) {
    assert.equal(await w.ctl.copy(bad), false, String(bad));
  }
  assert.equal(w.copied.length, n);
});

// ---- the client's timeout

test("a read that passes its timeout aborts the request", async () => {
  const w = createWorld();
  await w.start();
  w.mock.on("GET", "/v1/models", answers.timeout());
  const p = w.ctl.testConnection();
  await flush();
  const signal = w.signals.at(-1);
  assert.ok(signal, "the request carries an abort signal");
  assert.equal(signal.aborted, false);
  await w.clock.advance(API.reads.timeout_ms);
  const out = await p;
  assert.equal(signal.aborted, true);
  assert.equal(out.ok, false);
  assert.equal(w.ctl.view().account.outcome.text, T.state.offline);
});
