"use strict";
// The panel joined to the built bridge (Skeptic panel, round 4, finding 5). The controller's calls to After Effects
// for target, hold, capture and place go through the real panel entry point of the bridge's test build
// (host/dist/scenario_after_effects.test.jsx) running on the bridge suite's fake After Effects (host/test/fakehost.js),
// so a field renamed on either side fails here. Everything else (Scenario, the data folder, the encoder) is the
// controller suite's fakes. Two things are adapted on the way, and only these: the capture folder is a real folder
// in the bridge's work folder, and the placed file is a real image file, since the fake downloader writes in memory.
// "Tested offline": the fake host models After Effects; nothing here ran in After Effects.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createWorld, answers } = require("./helpers/fakes-controller.js");
const { T } = require("../core/texts.js");
const { FakeHost, signed } = require("../../host/test/fakehost.js");

const JOINED = ["target", "hold", "capture", "place"];
const hosts = [];
test.afterEach(() => {
  while (hosts.length) hosts.pop().dispose();
});

// A fake After Effects with one comp, a plate selected and a background layer under it, and a controller world whose
// four calls reach its bridge. Returns { w, h, c, plate, calls }.
function joined() {
  const h = new FakeHost();
  hosts.push(h);
  h.run(1);
  const c = h.addComp({ name: "Main", fps: 24, duration: 5, layers: [{ type: "footage", name: "plate", width: 1920, height: 1080 }, { type: "solid", name: "bg" }] });
  const plate = c.layers[0];
  h.project.activeItem = c;
  plate.selected = true;
  h.project.dirty = false;
  h.history.length = 0;
  const w = createWorld();
  const calls = [];
  for (const name of JOINED) {
    w.host.on(name, (args) => {
      let a = args;
      if (name === "place") {
        // the controller names the file the fake download completed for this row; only then is it swapped for a
        // real image file the fake After Effects can read
        const done = w.disk().find((r) => Array.isArray(r.outputs) && r.outputs.length && r.outputs[0].path);
        assert.ok(done, "a row holds a downloaded file when Place is called");
        assert.equal(args.path, done.outputs[0].path);
        assert.ok(w.dl.files.has(args.path), "the file the controller names is the one the fake download wrote");
        const file = path.join(h.tmp, "result.png");
        fs.writeFileSync(file, signed("result.png", { width: 1920, height: 1080 }));
        a = Object.assign({}, args, { path: file });
      }
      const answer = h.panel(name, a);
      calls.push({ name, args: a, answer });
      return answer;
    });
  }
  // the reference folder: a real folder in the bridge's work folder, named as the bridge accepts
  let seq = 0;
  w.ports.work.make = async () => {
    seq++;
    const dir = path.join(h.dir("work"), "1795000000000-0000be" + String(seq).padStart(2, "0").slice(-2));
    fs.mkdirSync(dir, { recursive: true });
    const made = { id: "work_" + seq, dir };
    w.work.made.push(made);
    return made;
  };
  return { w, h, c, plate, calls };
}

// The click with the reference ticked: capture, upload, price, then the paid click; the job succeeds and is placed.
async function clickWithReference(w) {
  await w.quoted();
  await w.ctl.setReference(true);
  await w.settle();
}

test("target and hold: the bridge's description of the selection is what the panel words, and the token it gives is the one placed with", async () => {
  const { w, plate, c, calls } = joined();
  await w.quoted();
  const v = w.ctl.view();
  assert.equal(v.target.valid, true, JSON.stringify(v.target));
  assert.equal(v.target.line, "Target: plate · Main");
  assert.equal(v.target.sub_line, "1920x1080 · 16:9 · 5 s");
  assert.equal(v.button.label, "Add image above · 12 CU");
  w.scen.jobs.push(answers.job("job_TESTPAID0001", "success"));
  await w.ctl.generate();
  await w.settle();
  const hold = calls.find((x) => x.name === "hold");
  assert.deepEqual(hold.args, { comp_id: c.id, layer_id: plate.id });
  assert.equal(hold.answer.ok, true);
  const place = calls.find((x) => x.name === "place");
  assert.equal(place.args.token, hold.answer.result.token);
  assert.equal(place.answer.ok, true, JSON.stringify(place.answer.error));
  const row = w.ctl.view().jobs[0];
  assert.equal(row.status, "Placed");
  assert.deepEqual(row.lines, []);
  const last = w.ctl.view().last;
  assert.equal(last.line, 'Last: image · quoted 12, charged 2 CU · in "Main"');
  assert.equal(last.undo, "Undo: Edit > Undo " + place.answer.undo_name);
  assert.equal(c.layers.length, 3, "one new layer in the comp of the click");
  const placed = w.disk()[0].placed;
  assert.deepEqual([placed.comp_id, placed.comp_name, placed.layer_id, placed.undo_name], [c.id, "Main", place.answer.result.layer_id, place.answer.undo_name]);
});

test("target with no layer selected: the comp's work area is the length the panel words", async () => {
  const { w, h, c, plate } = joined();
  c.workAreaStart = 1;
  c.workAreaDuration = 2;
  plate.selected = false;
  await w.start();
  const v = w.ctl.view();
  assert.equal(v.target.line, "Target: Main");
  assert.equal(v.target.sub_line, "1920x1080 · 16:9 · 2 s");
  assert.equal(h.panel("target").result.comp.work_end, 3);
});

test("capture, clean: the bridge's answer gives the panel its file, and the reference is uploaded", async () => {
  const { w, calls } = joined();
  await clickWithReference(w);
  const cap = calls.find((x) => x.name === "capture");
  assert.ok(cap, "the capture went through the bridge");
  assert.equal(cap.answer.ok, true, JSON.stringify(cap.answer.error));
  assert.equal(cap.answer.outcome, null);
  assert.equal(w.ctl.view().form.reference.state, "ready", JSON.stringify(w.ctl.view().form.reference));
  assert.equal(w.enc.calls[0].src, cap.answer.result.path);
  await w.ctl.generate();
  await w.settle(600);
  assert.equal(w.uploads().length, 1);
});

test("capture, partial: what the bridge says stayed reaches the reference's error, and nothing is uploaded", async () => {
  const { w, h, calls } = joined();
  // After Effects refuses to show the background layer again (the plate is captured alone)
  h.refuseWrite = (obj, field, value) => field === "enabled" && value === true && obj.name === "bg";
  await clickWithReference(w);
  const cap = calls.find((x) => x.name === "capture");
  assert.equal(cap.answer.outcome, "partial", JSON.stringify(cap.answer));
  assert.ok(cap.answer.stayed.length > 0);
  const ref = w.ctl.view().form.reference;
  assert.equal(ref.state, "failed");
  assert.equal(ref.error, T.capture_partial.replace("{what}", cap.answer.stayed.join("; ")));
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.uploads().length, 0);
  assert.equal(w.paid().length, 0);
});

test("place, partial: a placement the bridge could not wholly take back reads place failed with what stayed", async () => {
  const { w, h, calls } = joined();
  await w.quoted();
  h.SCN.faults["place:arrange"] = 1;
  h.hooks.beforeUndo = () => false; // Edit > Undo does nothing: the import and the new layer stay
  w.scen.jobs.push(answers.job("job_TESTPAID0001", "success"));
  await w.ctl.generate();
  await w.settle();
  const place = calls.find((x) => x.name === "place");
  assert.equal(place.answer.ok, false);
  assert.equal(place.answer.outcome, "partial", JSON.stringify(place.answer));
  const row = w.ctl.view().jobs[0];
  assert.equal(row.status, place.answer.error.message);
  assert.deepEqual(row.lines, place.answer.stayed.map((s) => T.stayed.replace("{what}", s)));
  assert.deepEqual(row.actions.map((a) => a.name), ["place", "copy_error"]);
});

test("place, CompGone: a comp deleted after the click reads the comp is gone and offers Place here", async () => {
  const { w, h, c } = joined();
  await w.quoted();
  w.host.on("hold", (args) => {
    const r = h.panel("hold", args);
    c.remove();
    c._dead = true;
    return r;
  });
  w.scen.jobs.push(answers.job("job_TESTPAID0001", "success"));
  await w.ctl.generate();
  await w.settle();
  const row = w.ctl.view().jobs[0];
  assert.equal(row.status, T.comp_gone);
  assert.deepEqual(row.actions.map((a) => a.name), ["place_here", "copy_error"]);
  assert.deepEqual(h.imports, []);
});
