'use strict';
// m2: the tools that change the project, called the way the server calls them (a job file in the mailbox) in the fake host.
// What this proves is "tested offline": the fake host models After Effects, with the behaviours measured live where they exist.
// Objects of the fake host are compared by id: a failed assert on two of them would print the whole fake project.
const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { FakeHost, signed, VERSION } = require('./fakehost.js');

const CLASSIC = 'ADBE Advanced 3d', ADVANCED = 'ADBE Calder';
const PROV = { asset_id: 'asset_abc123456', job_id: 'job_1', model_id: 'model_x', model_name: 'Flux', prompt: 'a red fox', negative_prompt: 'blur',
  parameters: { seed: 7 }, cu_quoted: '1.5', cu_charged: '1.5', created_at: '2026-11-26T10:00:00Z' };
const hosts = [];
function host(opts = {}) { const h = new FakeHost(opts); hosts.push(h); h.run(1); if (opts.switch !== false) h.switchOn(); return h; }
afterEach(() => { while (hosts.length) hosts.pop().dispose(); });
// asset(h, name, d): a test file: the first bytes of a real file of that extension, then what After Effects would read in it.
// raw(h, name, bytes): a file with exactly these bytes. facts(p): what the server would send as `checked` for that file.
function asset(h, name, d) { const p = path.join(h.tmp, name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, signed(name, d)); return p; }
function raw(h, name, bytes) { const p = path.join(h.tmp, name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, bytes); return p; }
function facts(p, more = {}) { const st = fs.statSync(p); return Object.assign({ bytes: st.size, modified_ms: Math.floor(st.mtimeMs) }, more); }
function fault(h, tool, step, n = 1) { h.SCN.faults[tool + ':' + step] = n; }
function undo(h) { vm.runInContext('app.executeCommand(16)', h.context); }
function tagOf(comment) { const line = String(comment).split('\n').filter((l) => l.indexOf('scenario:') === 0).pop(); return line ? JSON.parse(line.slice(9)) : null; }
function tg(l, name) { return l.property('ADBE Transform Group').property(name); }
// snap(h): everything a tool could change, as text: equal before and after means the project is as it was
function snap(h) {
  return JSON.stringify(h.items.map((it) => ({ id: it.id, name: it.name, comment: it.comment, folder: it.parentFolder ? it.parentFolder.name : null, renderer: it.renderer,
    alpha: it.mainSource ? it.mainSource.alphaMode : undefined, fps: it.frameRate,
    layers: it.layers ? it.layers.map((l) => ({ id: l.id, name: l.name, comment: l.comment, enabled: l.enabled, solo: l.solo, locked: l.locked, selected: l.selected,
      source: l.source ? l.source.id : null, inPoint: l.inPoint, outPoint: l.outPoint, startTime: l.startTime, remap: l.timeRemapEnabled,
      props: l._groups.map((g) => g._c.map((p) => ('_v' in p ? [p.matchName, p._v, p._keys, p._expr] : [p.matchName, p._c.length]))) })) : undefined })));
}
function scene(h, o = {}) {
  const c = h.addComp(Object.assign({ name: 'Main', fps: 24, duration: 5, layers: [
    { type: 'placeholder', name: 'PH_hero', nameFromSource: true, selected: true, comment: 'keep this note' },
    { type: 'footage', name: 'plate', locked: true }] }, o));
  h.project.activeItem = c;
  return c;
}
function folderFor(h, j) { const d = path.join(h.dir('work'), j.id); fs.mkdirSync(d, { recursive: true }); return d; }
// withDir(h, tool, args, extra): a capture job with the folder the server would have made
function withDir(h, tool, args, extra = {}) { const j = h.job(tool, args, extra); j.args.dir = folderFor(h, j); h.drop(j); h.run(2); return h.result(j.id); }
function refused(r, type) { assert.equal(r.ok, false, JSON.stringify(r.result)); assert.equal(r.error.type, type, r.error.message); assert.equal(r.outcome, 'not_started'); assert.equal(r.changed, false); }

describe('m2 tag_layer', () => {
  test('writes one tag line on the layer and the item, keeps the rest of each comment, one undo step', () => {
    const h = host(); const c = scene(h); const l = c.layers[0], it = l.source; it.comment = 'from the shoot'; h.project.dirty = false; h.history.length = 0;
    const before = snap(h);
    const r = h.call('tag_layer', { layer_id: l.id, item_id: it.id, kind: 'image', provenance: PROV });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(r.outcome, 'committed'); assert.equal(r.changed, true);
    // measured live in After Effects 27.0x78 (evidence/live/44): one Edit > Undo takes a tag's comments back, so the step is named
    assert.equal(r.undo_name, 'Scenario agent: Tag layer'); assert.deepEqual(r.result.warnings.map((w) => w.code), []);
    assert.deepEqual(l.comment.split('\n')[0], 'keep this note'); assert.equal(it.comment.split('\n')[0], 'from the shoot');
    const t = tagOf(l.comment);
    assert.deepEqual(t, { schema: '1', assetId: 'asset_abc123456', jobId: 'job_1', modelId: 'model_x', modelName: 'Flux', prompt: 'a red fox', negativePrompt: 'blur',
      parameters: { seed: 7 }, cuQuoted: '1.5', cuCharged: '1.5', createdAt: '2026-11-26T10:00:00Z', kind: 'image', origin: 'agent:test-client', pluginVersion: VERSION });
    assert.deepEqual(tagOf(it.comment), t);
    assert.equal(r.result.tag.prompt, undefined); assert.equal(r.result.tag.negativePrompt, undefined); assert.equal(r.result.tag.assetId, 'asset_abc123456');
    assert.deepEqual(r.result.layer_ids, [l.id]); assert.equal(r.result.tagged_item_id, it.id); assert.equal(r.result.comp_id, c.id);
    assert.equal(h.history.length, 1); assert.equal(h.history[0].name, 'Scenario agent: Tag layer'); assert.equal(h.suppress, 0);
    undo(h); assert.equal(snap(h), before);
  });
  test('a tag identical to the one present changes nothing and leaves no undo step; a new one replaces the old', () => {
    const h = host(); const c = scene(h); const l = c.layers[0];
    h.call('tag_layer', { layer_id: l.id, provenance: PROV }); h.project.dirty = false; const steps = h.history.length;
    const same = h.call('tag_layer', { layer_id: l.id, provenance: PROV });
    assert.equal(same.ok, true); assert.equal(same.changed, false); assert.equal(same.undo_name, null); assert.equal(same.outcome, 'committed');
    assert.equal(h.history.length, steps); assert.equal(h.project.dirty, false);
    h.call('tag_layer', { layer_id: l.id, provenance: { job_id: 'job_2' } });
    assert.equal(l.comment.split('\n').length, 2, 'one tag line, after the note'); assert.equal(tagOf(l.comment).jobId, 'job_2'); assert.equal(tagOf(l.comment).assetId, undefined);
  });
  test('a locked layer is tagged and locked again', () => {
    const h = host(); const c = scene(h); const l = c.layers[1];
    const r = h.call('tag_layer', { layer_name: 'plate', provenance: PROV });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(l.locked, true); assert.equal(tagOf(l.comment).assetId, 'asset_abc123456');
  });
  test('the settings leave prompts and prices out; links and paths in parameters never reach a tag', () => {
    const h = host(); const c = scene(h); const l = c.layers[0];
    h.panel('settings_set', { name: 'leave_prompts', value: true }); h.panel('settings_set', { name: 'leave_prices', value: true });
    const r = h.call('tag_layer', { layer_id: l.id, provenance: Object.assign({}, PROV, { parameters: { seed: 7, image: 'https://cdn.example/x.png', init: '/Users/me/a.png', nested: { url: 'file:///x', steps: 30 } } }) });
    const t = tagOf(l.comment);
    assert.equal(t.prompt, undefined); assert.equal(t.negativePrompt, undefined); assert.equal(t.cuQuoted, undefined); assert.equal(t.cuCharged, undefined);
    assert.deepEqual(t.parameters, { seed: 7, nested: { steps: 30 } });
    assert.deepEqual(r.result.warnings.map((w) => w.code), ['tag_values_removed']);
  });
  test('a failure after the first comment puts both comments back, with or without Edit > Undo for comments', () => {
    for (const noUndo of [false, true]) {
      const h = host(); const c = scene(h); const l = c.layers[0], it = l.source; if (noUndo) h.noUndo.add('comment');
      const before = snap(h); fault(h, 'tag_layer', 'item');
      const r = h.call('tag_layer', { layer_id: l.id, item_id: it.id, provenance: PROV });
      assert.equal(r.ok, false); assert.equal(r.error.type, 'Internal'); assert.equal(r.outcome, 'rolled_back'); assert.equal(r.changed, false); assert.deepEqual(r.stayed, []);
      assert.equal(snap(h), before); assert.equal(h.undoCalls, 0, 'comments are written back by hand: their undo is not measured');
    }
  });
  test('a comment that cannot be written back is reported as partial, by name', () => {
    const h = host(); const c = scene(h); const l = c.layers[0], it = l.source; fault(h, 'tag_layer', 'item');
    h.refuseWrite = (o, n, v) => o === l && n === 'comment' && v === 'keep this note';
    const r = h.call('tag_layer', { layer_id: l.id, item_id: it.id, provenance: PROV });
    assert.equal(r.outcome, 'partial'); assert.equal(r.changed, true); assert.equal(r.undo_name, null, 'a group that holds only comments is not named as a step');
    assert.deepEqual(r.stayed, ["the comment of layer 'PH_hero'"]);
  });
  test('a comment written back with no error that did not take is reported as partial, by name', () => {
    const h = host(); const c = scene(h); const l = c.layers[0], it = l.source; fault(h, 'tag_layer', 'item');
    h.ignoreWrite = (o, n, v) => o === l && n === 'comment' && v === 'keep this note';
    const r = h.call('tag_layer', { layer_id: l.id, item_id: it.id, provenance: PROV });
    assert.equal(r.outcome, 'partial'); assert.equal(r.changed, true); assert.deepEqual(r.stayed, ["the comment of layer 'PH_hero'"]);
    assert.notEqual(l.comment, 'keep this note'); assert.equal(it.comment, '');
  });
  test('an unlock that lands and then raises is locked again: the lock is the tool\'s to put back on every path', () => {
    const h = host(); const c = scene(h); const l = c.layers[0]; let v = true, once = true;
    Object.defineProperty(l, 'locked', { configurable: true, enumerable: true, get() { return v; },
      set(x) { v = !!x; if (once && x === false) { once = false; throw new Error('After Effects error: the lock could not be set'); } } });
    const r = h.call('tag_layer', { layer_id: l.id, provenance: PROV });
    assert.equal(r.ok, false); assert.match(r.error.message, /lock could not be set/); assert.equal(l.locked, true); assert.equal(l.comment, 'keep this note');
  });
  test('refusals come before the undo group', () => {
    const h = host(); const c = scene(h); const l = c.layers[0], steps = h.history.length;
    refused(h.call('tag_layer', { provenance: PROV }), 'InvalidParameter');
    refused(h.call('tag_layer', { comp_id: c.id, item_id: l.source.id, provenance: PROV }), 'InvalidParameter');
    refused(h.call('tag_layer', { item_id: c.id, provenance: PROV }), 'ItemNotFound');
    refused(h.call('tag_layer', { layer_id: l.id, provenance: { model_id: 'm' } }), 'InvalidParameter');
    refused(h.call('tag_layer', { layer_id: 999999, provenance: PROV }), 'LayerNotFound');
    l.comment = 'x'.repeat(3990);
    refused(h.call('tag_layer', { layer_id: l.id, provenance: { asset_id: 'a'.repeat(100) } }), 'CommentFull');
    assert.equal(h.history.length, steps + 1, 'only the test\'s own write');
    const off = host({ switch: false }); const c2 = scene(off);
    refused(off.call('tag_layer', { layer_id: c2.layers[0].id, provenance: PROV }), 'SwitchOff');
  });
});

describe('m2 import_result', () => {
  test('an image: imported into the Scenario folder, named, placed on top, fitted, tagged; one undo step takes it all back', () => {
    const h = host(); const c = scene(h); c.time = 1.5; h.project.dirty = false; const before = snap(h);
    const p = asset(h, 'fox.png', { width: 3840, height: 1080, alpha: true });
    const r = h.call('import_result', { kind: 'image', path: p, provenance: PROV });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(r.outcome, 'committed'); assert.equal(r.changed, true); assert.equal(r.undo_name, 'Scenario agent: Import result');
    const it = h.items.find((x) => x.name === 'Scenario image Flux 123456'); assert.ok(it); assert.equal(it.parentFolder.name, 'Scenario');
    const l = c.layers[0]; assert.equal(l.source.id, it.id); assert.equal(l.name, 'Scenario image Flux 123456');
    assert.deepEqual(tg(l, 'ADBE Scale')._v, [50, 50], 'contain'); assert.equal(tagOf(l.comment).kind, 'image'); assert.equal(tagOf(it.comment).origin, 'agent:test-client');
    assert.deepEqual(r.result.layer_ids, [l.id]); assert.deepEqual(r.result.item_ids, [it.id]); assert.equal(r.result.placed, true); assert.equal(r.result.comp_id, c.id);
    assert.deepEqual(r.result.item, { id: it.id, name: it.name, width: 3840, height: 1080, duration: 0, fps: 0, native_fps: 0, has_alpha: true, alpha_mode: 'straight', is_still: true });
    assert.equal(r.result.tag.prompt, undefined);
    assert.deepEqual(c.layers.filter((x) => x.selected).map((x) => x.name), ['PH_hero'], 'the selection is the person\'s'); assert.equal(c.time, 1.5);
    assert.equal(h.history.length, 1); assert.deepEqual(h.imports, [{ path: p, sequence: false }]); assert.equal(h.suppress, 0);
    undo(h); assert.equal(snap(h), before);
  });
  test('an import into a comp that is not the active one puts that comp\'s selection back, and leaves the active comp\'s alone', () => {
    const h = host(); const a = scene(h); const b = h.addComp({ name: 'Other', layers: [{ type: 'solid', name: 'keep', selected: true }, { type: 'solid', name: 'other' }] });
    const r = h.call('import_result', { kind: 'image', path: asset(h, 'fox.png', { width: 1920, height: 1080 }), comp_id: b.id, provenance: PROV });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(b.layers[0].id, r.result.layer_ids[0]);
    assert.deepEqual(b.layers.filter((x) => x.selected).map((x) => x.name), ['keep'], 'the selection of the comp the layer went to is the person\'s');
    assert.deepEqual(a.layers.filter((x) => x.selected).map((x) => x.name), ['PH_hero']); assert.equal(h.project.activeItem.id, a.id);
  });
  test('fit, scale, position and start are applied; a start past the comp is refused', () => {
    const h = host(); const c = scene(h); const p = asset(h, 'a.png', { width: 960, height: 1080 });
    h.call('import_result', { kind: 'image', path: p, fit: 'cover', position: [100, 200], start_s: 1.02 });
    assert.deepEqual(tg(c.layers[0], 'ADBE Scale')._v, [200, 200]); assert.deepEqual(tg(c.layers[0], 'ADBE Position')._v, [100, 200]); assert.equal(c.layers[0].startTime, 24 / 24);
    const up = h.call('import_result', { kind: 'image', path: p, scale: 150, name: 'big\none' });
    assert.deepEqual(up.result.warnings.map((w) => w.code), ['upscaled']); assert.equal(c.layers[0].name, 'big one');
    h.call('import_result', { kind: 'image', path: p, fit: 'none' }); assert.deepEqual(tg(c.layers[0], 'ADBE Scale')._v, [100, 100, 100]);
    refused(h.call('import_result', { kind: 'image', path: p, start_s: 5 }), 'TimeOutOfRange');
  });
  test('alpha: premultiplied with its matte color; a guess of After Effects is set to straight; opaque areas just under full are lifted', () => {
    const h = host(); const c = scene(h);
    h.call('import_result', { kind: 'image', path: asset(h, 'p.png', { alpha: true }), alpha: 'premultiplied', matte_color: [0, 0, 0.5] });
    assert.equal(c.layers[0].source.mainSource.alphaMode, 5614); assert.deepEqual(Array.from(c.layers[0].source.mainSource.premulColor), [0, 0, 0.5]);
    const r = h.call('import_result', { kind: 'image', path: asset(h, 's.png', { alpha: true, alphaMode: 'premultiplied' }), alpha_lift: [true] });
    assert.equal(c.layers[0].source.mainSource.alphaMode, 5613);
    const fx = c.layers[0].property('ADBE Effect Parade'); assert.equal(fx.numProperties, 1); assert.equal(fx.property(1).matchName, 'ADBE Easy Levels2');
    assert.equal(fx.property(1).property('ADBE Easy Levels2-0001')._v, 5); assert.equal(fx.property(1).property('ADBE Easy Levels2-0004')._v, 0.98);
    assert.deepEqual(r.result.warnings.map((w) => w.code), ['alpha_lifted']); assert.equal(r.result.changes.length, 2);
  });
  test('a video is conformed to the rate it was made at; a sequence is imported as one and always conformed', () => {
    const h = host(); const c = scene(h);
    const r = h.call('import_result', { kind: 'video', path: asset(h, 'v.mp4', { duration: 4, fps: 25 }), fps: 24 });
    assert.equal(c.layers[0].source.frameRate, 24); assert.match(r.result.changes[0], /conformed to 24 fps \(After Effects read 25\)/); assert.equal(r.result.item.is_still, false);
    const same = h.call('import_result', { kind: 'video', path: asset(h, 'w.mp4', { duration: 4, fps: 24 }), probed_fps: 24 });
    assert.deepEqual(same.result.changes, []);
    const first = asset(h, 'seq/f_0001.png', { width: 1920, height: 1080 }); asset(h, 'seq/f_0002.png', {}); asset(h, 'seq/f_0003.png', {});
    const s = h.call('import_result', { kind: 'video', path: first, sequence: true, fps: 12 });
    assert.equal(s.ok, true, JSON.stringify(s.error)); assert.deepEqual(h.imports[h.imports.length - 1], { path: first, sequence: true }); assert.equal(c.layers[0].source.frameRate, 12);
  });
  test('layer_split: every layer and the back plate, first path on top; a failed file takes all of them back with one Undo', () => {
    const h = host(); const c = scene(h); h.project.dirty = false; const before = snap(h);
    const ps = [asset(h, 'l1.png', { alpha: true }), asset(h, 'l2.png', { alpha: true }), asset(h, 'l3.png', { alpha: true })], back = asset(h, 'back.png', {});
    fault(h, 'import_result', 'place');
    const bad = h.call('import_result', { kind: 'layer_split', paths: ps, back_plate: back, provenance: PROV });
    assert.equal(bad.ok, false); assert.equal(bad.outcome, 'rolled_back'); assert.equal(bad.changed, false); assert.deepEqual(bad.stayed, []); assert.equal(bad.undo_name, null);
    assert.equal(h.undoCalls, 1); assert.equal(snap(h), before); assert.equal(h.history.length, 0);
    const r = h.call('import_result', { kind: 'layer_split', paths: ps, back_plate: back, provenance: PROV, name: 'Split' });
    assert.equal(r.ok, true, JSON.stringify(r.error));
    assert.deepEqual(c.layers.slice(0, 4).map((l) => l.name), ['Split 1', 'Split 2', 'Split 3', 'Split back']);
    assert.deepEqual(r.result.names, ['Split 1', 'Split 2', 'Split 3', 'Split back']); assert.equal(r.result.item_ids.length, 4);
    assert.ok(tagOf(c.layers[0].comment)); assert.equal(h.history.length, 1);
  });
  test('audio takes its gain; a depth pass is placed hidden; an hdri and place false are imported only', () => {
    const h = host(); const c = scene(h); const n = c.layers.length;
    h.call('import_result', { kind: 'audio', path: asset(h, 'a.wav', { audio: true, duration: 3 }), gain_db: -6 });
    assert.deepEqual(c.layers[0].property('ADBE Audio Group').property('ADBE Audio Levels')._v, [-6, -6]);
    const d = h.call('import_result', { kind: 'depth', path: asset(h, 'd.png', {}) }); assert.equal(c.layers[0].enabled, false); assert.match(d.result.changes[0], /hidden/);
    const e = h.call('import_result', { kind: 'hdri', path: asset(h, 'e.hdr', {}) });
    assert.equal(e.ok, true, JSON.stringify(e.error)); assert.equal(e.result.placed, false); assert.equal(e.result.comp_id, null); assert.deepEqual(e.result.layer_ids, []);
    const f = h.call('import_result', { kind: 'image', path: asset(h, 'f.png', {}), place: false });
    assert.equal(f.result.placed, false); assert.equal(c.layers.length, n + 2);
    refused(h.call('import_result', { kind: 'image', path: asset(h, 'g.png', {}), place: false, fit: 'cover' }), 'InvalidParameter');
    h.project.activeItem = null;
    assert.equal(h.call('import_result', { kind: 'image', path: asset(h, 'h.png', {}), place: false }).ok, true, 'no comp is needed when nothing is placed');
    refused(h.call('import_result', { kind: 'image', path: asset(h, 'i.png', {}) }), 'NoActiveComp');
  });
  test('a model in a comp with no 3D content: the comp is switched to Advanced 3D and the call says so; model_fit stands it on the floor', () => {
    const h = host(); const c = scene(h); const p = asset(h, 'm.glb', { model: true, footprint: [860, 300, 200, 400] });
    const r = h.call('import_result', { kind: 'model3d', path: p, model_fit: { height_fraction: 0.5, x: 1000, rotate_y: 30 } });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(c.renderer, ADVANCED); assert.equal(r.result.renderer_switched, true);
    assert.match(r.result.changes[0], /switched to the Advanced 3D renderer/); assert.doesNotMatch(r.result.changes[0], /may render differently/);
    const l = c.layers[0];
    assert.deepEqual(tg(l, 'ADBE Anchor Point')._v, [960, 700, 0]); assert.deepEqual(tg(l, 'ADBE Scale')._v, [135, 135, 135]);
    assert.deepEqual(tg(l, 'ADBE Position')._v, [1000, 810, 0]); assert.equal(tg(l, 'ADBE Rotate Y')._v, 30);
    assert.deepEqual(r.result.model_fit, { scale: 135, width_px: 270, height_px: 540, recentered: false });
    const again = h.call('import_result', { kind: 'model3d', path: p });
    assert.equal(again.result.renderer_switched, false); assert.equal(tg(c.layers[0], 'ADBE Rotate Y')._v, 0);
  });
  test('a comp with 3D content is switched only with the second switch; otherwise nothing is imported', () => {
    const h = host(); const c = scene(h); const inner = h.addComp({ name: 'pre', layers: [{ type: 'camera', name: 'Cam' }] });
    c.add({ name: 'nested', source: inner, collapse: true }); const p = asset(h, 'm.glb', { model: true });
    const no = h.call('import_result', { kind: 'model3d', path: p }); refused(no, 'ClassicRenderer'); assert.equal(h.imports.length, 0); assert.equal(c.renderer, CLASSIC);
    h.switchOn('agents_may_switch_renderer');
    const yes = h.call('import_result', { kind: 'model3d', path: p });
    assert.equal(yes.ok, true, JSON.stringify(yes.error)); assert.equal(c.renderer, ADVANCED); assert.match(yes.result.changes[0], /may render differently/);
  });
  test('a failure after the renderer switch: Undo takes the layer, item and folder back; a renderer Undo did not take back stays and is named (Skeptic round 3, 2)', () => {
    // After Effects records the renderer write: one Edit > Undo takes everything back
    const h = host(); const c = scene(h); const p = asset(h, 'm.glb', { model: true }); h.project.dirty = false; const before = snap(h);
    fault(h, 'import_result', 'place');
    const r = h.call('import_result', { kind: 'model3d', path: p });
    assert.equal(r.outcome, 'rolled_back'); assert.deepEqual(r.stayed, []); assert.equal(snap(h), before); assert.equal(c.renderer, CLASSIC);
    assert.equal(h.undoCalls, 1); assert.equal(r.undo_name, null);
    // After Effects does not record it: the comp stays on Advanced 3D, the answer says so, and nothing writes Classic back
    const g = host(); const d = scene(g); const q = asset(g, 'm.glb', { model: true }); g.noUndo.add('renderer'); const steps = g.history.length;
    let wrote = 0; g.refuseWrite = (o, n, v) => { if (o === d && n === 'renderer' && v === CLASSIC) wrote++; return false; };
    fault(g, 'import_result', 'place');
    const part = g.call('import_result', { kind: 'model3d', path: q });
    assert.equal(part.outcome, 'partial'); assert.equal(part.changed, true);
    assert.deepEqual(part.stayed, ["comp 'Main' is now on the Advanced 3D renderer; nothing else of the call is left in the project"]);
    assert.equal(wrote, 0); assert.equal(d.renderer, ADVANCED); assert.equal(g.undoCalls, 1); assert.equal(part.undo_name, null);
    assert.equal(g.history.length, steps, 'no step is added: Edit > Redo, if After Effects kept it, finds the comp on the renderer the call needs');
    assert.equal(d.layers.length, 2); assert.equal(g.items.filter((x) => x.isModel).length, 0);
  });
  test('the renderer is never written back to Classic while a model or an environment light is in the comp (QA round 2, 1)', () => {
    // a comp that is on Classic 3D and already holds a layer that needs Advanced 3D (a renderer changed by hand): the call
    // switches it, fails, and Edit > Undo takes its own layer back. Writing Classic back would raise a dialog [measured].
    for (const [what, run] of [
      ['a model', (h) => { fault(h, 'import_result', 'place'); return h.call('import_result', { kind: 'model3d', path: asset(h, 'm.glb', { model: true }) }); }],
      ['an environment light', (h) => { fault(h, 'add_environment_light', 'light'); return envLight(h, { map_path: envmap(h), sun: { az: 0, el: 30 } }); }]]) {
      const h = host(); h.switchOn('agents_may_switch_renderer'); h.noUndo.add('renderer');
      const c = h.addComp({ name: 'Main', fps: 24, duration: 5, layers: what === 'a model' ? [{ type: 'model3d', name: 'old robot', threeD: true }] : [{ type: 'footage', name: 'old map' }] });
      if (what !== 'a model') { c.renderer = ADVANCED; const l = c.layers.addLight('old light', [0, 0]); l.lightType = 4416; l.lightSource = c.layers.find((x) => x.name === 'old map'); c.renderer = CLASSIC; h.history.length = 0; }
      h.project.activeItem = c; const n = c.layers.length; assert.equal(c.renderer, CLASSIC);
      const r = run(h);
      assert.equal(r.ok, false, what); assert.equal(c.renderer, ADVANCED, what + ': the comp stays on Advanced 3D');
      assert.equal(r.outcome, 'partial', what); assert.equal(r.changed, true); assert.deepEqual(r.stayed, ["comp 'Main' is now on the Advanced 3D renderer; nothing else of the call is left in the project"], what);
      assert.equal(c.layers.length, n, what + ': the call\'s own layers are gone');
    }
  });
  test('files: a missing one is refused before anything; one After Effects cannot load is ImportFailed and leaves nothing', () => {
    const h = host(); scene(h); h.project.dirty = false; const before = snap(h);
    refused(h.call('import_result', { kind: 'image', path: path.join(h.tmp, 'nope.png') }), 'FileNotFound');
    refused(h.call('import_result', { kind: 'image', path: 'relative.png' }), 'PathNotAbsolute');
    refused(h.call('import_result', { kind: 'image', path: '/net/host/x.png' }), 'NetworkPath');
    refused(h.call('import_result', { kind: 'image', paths: [asset(h, 'a.png', {}), asset(h, 'b.png', {})] }), 'InvalidParameter');
    refused(h.call('import_result', { kind: 'layer_split', path: asset(h, 'c.png', {}) }), 'InvalidParameter');
    assert.equal(h.imports.length, 0); assert.equal(h.project.dirty, false);
    const r = h.call('import_result', { kind: 'image', path: asset(h, 'broken.png', 'not an image') });
    assert.equal(r.error.type, 'ImportFailed'); assert.equal(r.outcome, 'rolled_back'); assert.equal(r.changed, false); assert.equal(snap(h), before);
    const none = h.call('import_result', { kind: 'image', path: asset(h, 'empty.png', { nothing: true }) });
    assert.equal(none.error.type, 'ImportFailed'); assert.equal(snap(h), before);
  });
});

describe('m2 swap_placeholder', () => {
  function rich(h) {
    const c = h.addComp({ name: 'Main', fps: 24, duration: 5, layers: [
      { type: 'placeholder', name: 'PH_hero', nameFromSource: true, selected: true, comment: 'keep this note', inPoint: 1, outPoint: 4, effects: ['ADBE Gaussian Blur 2'], masks: 1,
        keys: { 'ADBE Position': [[0, [100, 100, 0]], [2, [800, 500, 0]]] }, expressions: { 'ADBE Opacity': 'wiggle(2, 10)' } },
      { type: 'footage', name: 'plate' }] });
    h.project.activeItem = c;
    return c;
  }
  test('same size, long enough: the source is replaced and everything on the layer stays', () => {
    const h = host(); const c = rich(h); const l = c.layers[0], old = l.source; l.locked = true; h.project.dirty = false; h.history.length = 0; const before = snap(h);
    const r = h.call('swap_placeholder', { layer_id: l.id, path: asset(h, 'hero.png', { width: 1920, height: 1080 }), provenance: PROV });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(r.outcome, 'committed'); assert.equal(r.undo_name, 'Scenario agent: Replace placeholder');
    assert.equal(r.result.mode, 'direct'); assert.equal(r.result.fit_comp_id, null); assert.equal(r.result.short_by_frames, 0); assert.equal(r.result.looped, false);
    assert.notEqual(l.source.id, old.id); assert.equal(l.source.name, 'hero.png'); assert.equal(l.source.parentFolder.name, 'Scenario'); assert.equal(l.name, 'PH_hero'); assert.equal(l.locked, true);
    assert.equal(l.inPoint, 1); assert.equal(l.outPoint, 4); assert.equal(tg(l, 'ADBE Position').numKeys, 2); assert.equal(tg(l, 'ADBE Opacity').expression, 'wiggle(2, 10)');
    assert.equal(l.property('ADBE Effect Parade').numProperties, 1); assert.equal(l.property('ADBE Mask Parade').numProperties, 1);
    assert.equal(l.comment.split('\n')[0], 'keep this note'); assert.equal(tagOf(l.comment).assetId, 'asset_abc123456'); assert.equal(tagOf(l.source.comment).assetId, 'asset_abc123456');
    assert.deepEqual(r.result.layer_ids, [l.id]); assert.deepEqual(r.result.names, ['PH_hero']); assert.equal(h.history.length, 1);
    assert.deepEqual(c.layers.filter((x) => x.selected).map((x) => x.name), ['PH_hero']);
    undo(h); assert.equal(snap(h), before);
  });
  test('another size: the asset goes into a fit comp of the placeholder\'s size, marked for reuse', () => {
    const h = host(); const c = rich(h); const l = c.layers[0];
    const r = h.call('swap_placeholder', { layer_id: l.id, path: asset(h, 'sq.png', { width: 1024, height: 1024 }) });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(r.result.mode, 'fit_comp'); assert.equal(r.result.scale, 187.5);
    const fc = h.items.find((x) => x.id === r.result.fit_comp_id);
    assert.equal(fc.name, 'Scenario fit PH_hero'); assert.deepEqual([fc.width, fc.height, fc.frameRate, fc.duration], [1920, 1080, 24, 4]); assert.equal(fc.parentFolder.name, 'Scenario');
    assert.equal(fc.comment, 'scenario fit comp for layer ' + l.id); assert.equal(l.source.id, fc.id); assert.equal(l.name, 'PH_hero'); assert.equal(l.inPoint, 1); assert.equal(l.outPoint, 4);
    assert.deepEqual(tg(fc.layers[0], 'ADBE Scale')._v, [187.5, 187.5]); assert.equal(fc.layers[0].startTime, 1);
    assert.deepEqual(r.result.warnings.map((w) => w.code), ['upscaled']); assert.equal(r.result.item_ids.length, 2);
    // a second swap on the same layer changes the asset inside that comp
    const n = h.items.length;
    const again = h.call('swap_placeholder', { layer_id: l.id, path: asset(h, 'sq2.png', { width: 2048, height: 2048 }), fit: 'contain' });
    assert.equal(again.ok, true, JSON.stringify(again.error)); assert.equal(again.result.fit_comp_id, fc.id); assert.equal(h.items.length, n + 1, 'the new asset only');
    assert.equal(fc.layers[0].source.name, 'sq2.png'); assert.equal(again.result.scale, 52.73); assert.match(again.result.changes[0], /already had a fit comp/);
  });
  test('a clip shorter than the layer: reported in frames; loop true repeats it inside the fit comp', () => {
    const h = host(); const c = rich(h); const l = c.layers[0];
    const clip = asset(h, 'clip.mp4', { width: 1920, height: 1080, duration: 2.02, fps: 24 });
    const r = h.call('swap_placeholder', { layer_id: l.id, path: clip });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(r.result.mode, 'fit_comp'); assert.equal(r.result.short_by_frames, 24); assert.equal(r.result.looped, false);
    assert.deepEqual(r.result.warnings.map((w) => w.code), ['clip_short']); assert.equal(l.outPoint, 4, 'the out point is the person\'s');
    const h2 = host(); const c2 = rich(h2); const l2 = c2.layers[0];
    const r2 = h2.call('swap_placeholder', { layer_id: l2.id, path: asset(h2, 'clip.mp4', { width: 1920, height: 1080, duration: 2.02, fps: 24 }), loop: true });
    assert.equal(r2.ok, true, JSON.stringify(r2.error)); assert.equal(r2.result.looped, true); assert.deepEqual(r2.result.warnings, []);
    const inner = h2.items.find((x) => x.id === r2.result.fit_comp_id).layers[0], tr = inner.property('ADBE Time Remapping');
    assert.equal(inner.timeRemapEnabled, true); assert.equal(tr.expression, 'loopOut("cycle")'); assert.equal(tr.numKeys, 2); assert.equal(inner.outPoint, 4);
    assert.equal(tr.keyTime(1), 1); assert.ok(Math.abs(tr.keyTime(2) - 3) < 0.03, 'the period is the clip, from the layer start');
  });
  test('an item already in the project can be used; what is not a picture is refused', () => {
    const h = host(); const c = rich(h); const l = c.layers[0], it = h.addFootage({ name: 'ready.png', width: 1920, height: 1080 }), n = h.items.length;
    const r = h.call('swap_placeholder', { layer_id: l.id, item_id: it.id });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(l.source.id, it.id); assert.equal(h.items.length, n); assert.deepEqual(r.result.item_ids, []); assert.equal(h.imports.length, 0);
    refused(h.call('swap_placeholder', { layer_id: l.id, item_id: it.id }), 'InvalidParameter');
    refused(h.call('swap_placeholder', { layer_id: l.id, item_id: c.id }), 'ItemNotFound');
    refused(h.call('swap_placeholder', { layer_id: l.id, item_id: h.addFootage({ name: 'a.wav', audio: true }).id }), 'ItemNotFound');
    refused(h.call('swap_placeholder', { layer_id: l.id }), 'InvalidParameter');
    const sq = h.addFootage({ name: 'sq.png', width: 1024, height: 1024 });
    assert.equal(h.call('swap_placeholder', { layer_id: l.id, item_id: sq.id }).result.mode, 'fit_comp');
    refused(h.call('swap_placeholder', { layer_id: l.id, item_id: sq.id }), 'InvalidParameter');
  });
  test('layers that are not placeholders are refused before anything is imported', () => {
    const h = host(); const c = h.addComp({ layers: [{ type: 'text', name: 't' }, { name: 'n', nullLayer: true, type: 'solid' }, { name: 'adj', adjustmentLayer: true, type: 'solid' },
      { type: 'camera', name: 'cam' }, { type: 'audio', name: 'snd' }, { type: 'model3d', name: 'mdl' }, { type: 'shape', name: 'shp' }] });
    h.project.activeItem = c; const p = asset(h, 'x.png', {});
    for (const l of c.layers) refused(h.call('swap_placeholder', { layer_id: l.id, path: p }), 'NoSourceSize');
    assert.equal(h.imports.length, 0); assert.equal(h.history.length, 0);
  });
  test('a swap that changes anything else on the layer is taken back and says what changed', () => {
    const h = host(); const c = rich(h); const l = c.layers[0]; h.project.dirty = false; h.history.length = 0; const before = snap(h);
    h.hooks.afterReplace = (layer) => { layer._groups[1]._c.pop(); };
    const r = h.call('swap_placeholder', { layer_id: l.id, path: asset(h, 'hero.png', { width: 1920, height: 1080 }), provenance: PROV });
    assert.equal(r.error.type, 'FieldsChanged'); assert.match(r.error.message, /effects/); assert.equal(r.outcome, 'rolled_back'); assert.equal(r.changed, false);
    l._groups[1]._c.push({ matchName: 'ADBE Gaussian Blur 2', _c: [] });          // the test broke that itself; Undo cannot know
    assert.equal(h.undoCalls, 1); assert.equal(l.comment, 'keep this note'); assert.equal(h.items.find((x) => x.name === 'hero.png'), undefined);
  });
  test('a failure before or after the comment is one Undo by the bridge, and the project is as it was', () => {
    for (const [step, undos] of [['import', 1], ['swap', 1], ['tag', 1]]) {
      const h = host(); const c = rich(h); const l = c.layers[0]; l.locked = true; h.project.dirty = false; h.history.length = 0; const before = snap(h);
      fault(h, 'swap_placeholder', step);
      const r = h.call('swap_placeholder', { layer_id: l.id, path: asset(h, 'sq.png', { width: 1024, height: 1024 }), provenance: PROV });
      assert.equal(r.ok, false, step); assert.equal(r.outcome, 'rolled_back', step); assert.deepEqual(r.stayed, [], step); assert.equal(r.changed, false);
      assert.equal(snap(h), before, step); assert.equal(h.undoCalls, undos, step); assert.equal(l.locked, true);
    }
  });
});

describe('m2 fit_probe and fit_model', () => {
  function stage(h, o = {}) {
    const c = h.addComp(Object.assign({ name: 'Shot', fps: 24, duration: 5, renderer: ADVANCED, time: 1, layers: [
      { type: 'model3d', name: 'robot', threeD: true, rect: [860, 300, 200, 400], selected: true }, { type: 'footage', name: 'plate' }] }, o));
    h.project.activeItem = c;
    return c;
  }
  test('the probe renders the model alone on a copy, fitted by its footprint, and leaves no item and no undo step', () => {
    const h = host(); const c = stage(h); const l = c.layers[0]; h.project.dirty = false; const before = snap(h), n = h.items.length;
    const r = withDir(h, 'fit_probe', { layer_id: l.id, height_fraction: 0.5 });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(r.changed, false); assert.equal(r.undo_name, null); assert.deepEqual(r.stayed, []);
    assert.equal(h.items.length, n); assert.equal(h.history.length, 0); assert.equal(snap(h), before); assert.equal(h.undoCalls, 1);
    assert.deepEqual(r.result.expected, { x: 960, floor_y: 810, z: 0, scale: 135, width_px: 270, height_px: 540 });
    assert.equal(r.result.frame, 24); assert.equal(r.result.has_camera, false); assert.equal(r.result.comp_width, 1920); assert.ok(r.result.fingerprint.length > 20);
    assert.ok(fs.existsSync(r.result.path)); assert.equal(path.basename(r.result.path), 'probe.png'); assert.ok(r.result.warm_up_ms > 0);
    assert.equal(h.renders.length, 2); assert.notEqual(h.renders[1].comp, c.id, 'the copy is rendered, not the person\'s comp');
    assert.deepEqual(h.renders[1].shown, [{ name: 'robot', position: [960, 810, 0], scale: [135, 135, 135], anchor: [960, 700, 0] }]);
  });
  test('the probe puts the playhead and the selection back, whatever duplicating the comp did to them', () => {
    const h = host(); const c = stage(h); const l = c.layers[0];
    // [to measure] should duplicating a comp move the playhead or the selection of the original
    h.hooks.afterDuplicate = (orig) => { orig.time = 3; orig.layers[0].selected = false; orig.layers[1].selected = true; };
    const r = withDir(h, 'fit_probe', { layer_id: l.id });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(c.time, 1); assert.deepEqual(c.layers.map((x) => x.selected), [true, false]);
    fault(h, 'fit_probe', 'render');
    assert.equal(withDir(h, 'fit_probe', { layer_id: l.id }).ok, false); assert.equal(c.time, 1); assert.deepEqual(c.layers.map((x) => x.selected), [true, false]);
  });
  test('fit_model applies the fit and the measured offset in one undo step; the rotation is left alone unless given', () => {
    const h = host(); const c = stage(h); const l = c.layers[0]; l.locked = true; tg(l, 'ADBE Rotate Y')._v = 15; h.project.dirty = false; h.history.length = 0; const before = snap(h);
    const probe = withDir(h, 'fit_probe', { layer_id: l.id });
    const r = h.call('fit_model', { layer_id: l.id, fingerprint: probe.result.fingerprint, offset: [-12, 3] });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(r.outcome, 'committed'); assert.equal(r.undo_name, 'Scenario agent: Fit model');
    assert.deepEqual(tg(l, 'ADBE Position')._v, [948, 813, 0]); assert.deepEqual(tg(l, 'ADBE Scale')._v, [135, 135, 135]); assert.deepEqual(tg(l, 'ADBE Anchor Point')._v, [960, 700, 0]);
    assert.equal(tg(l, 'ADBE Rotate Y')._v, 15); assert.equal(l.locked, true); assert.equal(r.result.recentered, true); assert.equal(r.result.scale, 135);
    assert.equal(h.history.length, 1); undo(h); assert.equal(snap(h), before);
    const turn = h.call('fit_model', { layer_id: l.id, rotate_y: 90 }); assert.equal(tg(l, 'ADBE Rotate Y')._v, 90); assert.equal(turn.result.recentered, false);
  });
  test('a camera enabled since the probe: the fit is applied, the measured offset is not', () => {
    const h = host(); const c = stage(h); const l = c.layers[0]; const cam = c.add({ type: 'camera', name: 'Cam', enabled: false });
    const probe = withDir(h, 'fit_probe', { layer_id: l.id }); assert.equal(probe.result.has_camera, false);
    cam.enabled = true;
    const r = h.call('fit_model', { layer_id: l.id, fingerprint: probe.result.fingerprint, offset: [-12, 3] });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(r.result.recentered, false);
    assert.deepEqual(tg(l, 'ADBE Position')._v, [960, 810, 0]);
  });
  test('a layer that changed since the probe is not touched', () => {
    const h = host(); const c = stage(h); const l = c.layers[0];
    const probe = withDir(h, 'fit_probe', { layer_id: l.id }); tg(l, 'ADBE Position')._v = [10, 10, 0]; const before = snap(h);
    refused(h.call('fit_model', { layer_id: l.id, fingerprint: probe.result.fingerprint, offset: [1, 1] }), 'TargetChanged'); assert.equal(snap(h), before);
  });
  test('keys and separated dimensions: the value goes on a key at the current time, or on each dimension', () => {
    const h = host(); const c = stage(h); const l = c.layers[0], pos = tg(l, 'ADBE Position');
    pos._keys = [{ t: 0, v: [0, 0, 0] }, { t: 3, v: [5, 5, 0] }];
    assert.equal(h.call('fit_model', { layer_id: l.id }).ok, true); assert.deepEqual(pos._keys.map((k) => k.t), [0, 1, 3]); assert.deepEqual(pos._keys[1].v, [960, 810, 0]);
    const h2 = host(); const c2 = stage(h2); const l2 = c2.layers[0]; tg(l2, 'ADBE Position').dimensionsSeparated = true;
    assert.equal(h2.call('fit_model', { layer_id: l2.id, x: 300, z: 40 }).ok, true);
    assert.deepEqual([tg(l2, 'ADBE Position_0')._v, tg(l2, 'ADBE Position_1')._v, tg(l2, 'ADBE Position_2')._v], [300, 810, 40]);
  });
  test('refusals: not a model, a parent, a Classic comp, an empty footprint; a failure is one Undo', () => {
    const h = host(); const c = stage(h); const l = c.layers[0];
    refused(h.call('fit_model', { layer_name: 'plate' }), 'NotAModelLayer');
    l.parent = c.layers[1]; refused(h.call('fit_model', { layer_id: l.id }), 'LayerHasParent'); l.parent = null;
    l.rect = [0, 0, 0, 0]; refused(h.call('fit_model', { layer_id: l.id }), 'EmptyFootprint'); refused(withDir(h, 'fit_probe', { layer_id: l.id }), 'EmptyFootprint'); l.rect = [860, 300, 200, 400];
    c.renderer = CLASSIC; refused(h.call('fit_model', { layer_id: l.id }), 'RendererNotAdvanced'); c.renderer = ADVANCED;
    h.project.dirty = false; h.history.length = 0; const before = snap(h); fault(h, 'fit_model', 'apply');
    const r = h.call('fit_model', { layer_id: l.id });
    assert.equal(r.outcome, 'rolled_back'); assert.equal(snap(h), before); assert.equal(h.undoCalls, 1);
    fault(h, 'fit_probe', 'render'); const n = h.items.length;
    const p = withDir(h, 'fit_probe', { layer_id: l.id });
    assert.equal(p.ok, false); assert.equal(h.items.length, n, 'the copy is gone'); assert.equal(snap(h), before); assert.deepEqual(p.stayed, []);
  });
  test('a client name is an origin of letters, digits and four signs, 48 characters at most; "person" from a job is still an agent (QA round 2, 16)', () => {
    const origin = (client) => { const h = host(); const c = scene(h); const r = h.call('tag_layer', { layer_id: c.layers[0].id, provenance: PROV }, { client }); assert.equal(r.ok, true, JSON.stringify(r.error)); return [tagOf(c.layers[0].comment).origin, h.history[0].name]; };
    assert.deepEqual(origin('x'.repeat(200)), ['agent:' + 'x'.repeat(48), 'Scenario agent: Tag layer']);
    assert.deepEqual(origin('Claude\u0007 Code\n\u2028<script>"\'+(1)'), ['agent:Claude Codescript1', 'Scenario agent: Tag layer']);
    // a NUL anywhere in a job file is not strict JSON for the bridge: the job is not run at all
    const h0 = host(); const c0 = scene(h0); const no = h0.call('tag_layer', { layer_id: c0.layers[0].id, provenance: PROV }, { client: 'a\u0000b' });
    assert.equal(no.error.type, 'BadJson'); assert.equal(c0.layers[0].comment, 'keep this note'); assert.equal(h0.history.length, 0);
    assert.deepEqual(origin('person'), ['agent:person', 'Scenario agent: Tag layer']);
    assert.deepEqual(origin('\u0007\u0008'), ['agent:unknown', 'Scenario agent: Tag layer']);
  });
  test('a comp whose name holds a lone surrogate is read and answered as strict JSON (QA round 2, 16)', () => {
    const h = host(); const c = scene(h, { name: 'Shot \ud83d end' }); c.layers[0].name = 'half \udc00';
    const j = h.job('scenario_status', {}); h.drop(j); h.run(2);
    const file = fs.readFileSync(path.join(h.dir('outbox'), j.id + '.json'), 'utf8');
    assert.doesNotThrow(() => JSON.parse(file)); assert.match(file, /^[\x20-\x7e]*$/, 'the result file is ASCII: every other character is written as \\uXXXX');
    assert.equal(JSON.parse(file).ok, true);
    const t = h.call('tag_layer', { layer_id: c.layers[0].id, provenance: PROV }); assert.equal(t.ok, true, JSON.stringify(t.error));
  });
  test('a job of the largest size the bridge takes (256 KB) is parsed and checked within 500 ms, measured in Node: the time in ExtendScript is not measured (QA round 2, 16)', () => {
    const h = host(); const c = scene(h);
    // strings of 64 characters, the longest a tag keeps under "leave prompts out": about 255 KB of arguments
    const big = {}; for (let i = 0; i < 3400; i++) big['k' + i] = 'v'.repeat(64);
    const j = h.job('tag_layer', { layer_id: c.layers[0].id, provenance: Object.assign({}, PROV, { parameters: big }) });
    const size = Buffer.byteLength(JSON.stringify(j)); assert.ok(size > 240000 && size <= 262144, 'the job is ' + size + ' bytes');
    h.drop(j); const t0 = process.hrtime.bigint(); h.run(2); const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    const r = h.result(j.id); assert.ok(r, 'the job was taken'); assert.ok(ms < 500, 'parsed and run in ' + ms.toFixed(0) + ' ms');
  });
  test('the bridge counts a name in UTF-16 units, the way ExtendScript does (QA round 2, 8): the server counts the same way', () => {
    const h = host(); const c = stage(h);
    const long = h.call('fit_model', { comp_name: '\u{1F600}'.repeat(128), layer_id: c.layers[0].id });      // 128 code points, 256 units
    refused(long, 'InvalidParameter'); assert.match(long.error.message, /comp_name is longer than 255 characters/);
    refused(h.call('fit_model', { comp_name: '\u{1F600}'.repeat(127), layer_id: c.layers[0].id }), 'CompNotFound');   // 254 units pass the schema
  });
  test('fit_probe measures the model alone or not at all: a layer of the copy that cannot be hidden stops it', () => {
    const h = host(); const c = stage(h); const l = c.layers[0], plate = c.layers[1]; h.project.dirty = false; const before = snap(h), n = h.items.length;
    h.refuseWrite = (o, name, v) => o !== plate && o.name === 'plate' && name === 'enabled' && v === false;
    const p = withDir(h, 'fit_probe', { layer_id: l.id });
    assert.equal(p.ok, false); assert.equal(p.error.type, 'Internal'); assert.match(p.error.message, /visibility of layer 'plate'/);
    assert.equal(h.renders.length, 0); assert.equal(h.items.length, n, 'the copy is gone'); assert.equal(snap(h), before); assert.deepEqual(p.stayed, []);
  });
});

// envmap(h, d): a map where the server writes its maps when the project is not saved, with the name it gives them
// the bridge takes only the map of the job's own call: these tests run add_environment_light as the call the map is named after
const MAP_CALL = '1795000000000-0000abcd';
const envLight = (h, args, extra) => h.call('add_environment_light', args, Object.assign({ call: MAP_CALL }, extra));
function envmap(h, d = { width: 1024, height: 512 }, name = 'environment_1795000000000-0000abcd.hdr') { return asset(h, path.relative(h.tmp, path.join(h.dir('imports'), name)), d); }

describe('m2 add_environment_light', () => {
  test('imports the map, switches an empty comp, adds the light with its hidden source and the sun; one undo step', () => {
    const h = host(); const c = scene(h); h.project.dirty = false; const before = snap(h);
    const map = envmap(h);
    const r = envLight(h, { map_path: map, sun: { az: 0, el: 30 }, intensity: 80, add_sun: { intensity: 0, color: [1, 0.9, 0.8], shadows: true } });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(r.outcome, 'committed'); assert.equal(r.undo_name, 'Scenario agent: Add environment light');
    assert.equal(c.renderer, ADVANCED); assert.equal(r.result.renderer_switched, true);
    // measured live (evidence/live/36): the step takes the renderer switch back with the rest, no warning about it
    assert.equal(r.result.warnings.filter((w) => w.code === 'no_undo_step').length, 0);
    const [sun, src, light] = c.layers;
    assert.deepEqual([sun.name, src.name, light.name], ['Scenario sun', 'Scenario environment source', 'Scenario environment']);
    assert.equal(light.lightType, 4416); assert.equal(light.lightSource.id, src.id); assert.equal(src.enabled, false); assert.equal(src.source.parentFolder.name, 'Scenario');
    const lo = light.property('ADBE Light Options Group'), so = sun.property('ADBE Light Options Group');
    assert.equal(lo.property('ADBE Light Intensity')._v, 80); assert.equal(lo.property('ADBE Casts Shadows')._v, 0);
    assert.equal(sun.lightType, 4412); assert.equal(so.property('ADBE Light Intensity')._v, 0, 'an explicit 0 stays 0'); assert.deepEqual(so.property('ADBE Light Color')._v, [1, 0.9, 0.8]);
    assert.equal(so.property('ADBE Casts Shadows')._v, 1);
    const pos = tg(sun, 'ADBE Position')._v; assert.deepEqual(tg(sun, 'ADBE Anchor Point')._v, [960, 810, 0]);
    assert.ok(Math.abs(pos[0] - 960) < 1e-6 && Math.abs(pos[1] - (810 - 10000)) < 1e-6 && Math.abs(pos[2] - 20000 * Math.cos(Math.PI / 6)) < 1e-6, 'the sun sits 20,000 px up its direction');
    assert.equal(r.result.light_id, light.id); assert.equal(r.result.sun_id, sun.id); assert.deepEqual(r.result.layer_ids, [light.id, src.id, sun.id]);
    assert.deepEqual(c.layers.filter((x) => x.selected).map((x) => x.name), ['PH_hero']); assert.equal(h.history.length, 1);
    undo(h); assert.equal(snap(h), before);
  });
  test('a comp with 3D content needs the second switch; a missing map is refused; a failure is taken back', () => {
    const h = host(); const c = scene(h); c.add({ type: 'camera', name: 'Cam' }); const map = envmap(h, {});
    refused(envLight(h, { map_path: map, sun: { az: 10, el: 40 } }), 'ClassicRenderer'); assert.equal(h.imports.length, 0);
    refused(envLight(h, { map_path: path.join(h.dir('imports'), 'environment_1795000000000-0000dcba.hdr'), sun: { az: 10, el: 40 } }), 'FileNotFound');
    refused(envLight(h, { map_path: map }), 'InvalidParameter');
    c.renderer = ADVANCED; h.project.dirty = false; h.history.length = 0; const before = snap(h);
    fault(h, 'add_environment_light', 'light');
    const r = envLight(h, { map_path: map, sun: { az: 10, el: 40 } });
    assert.equal(r.outcome, 'rolled_back'); assert.equal(snap(h), before); assert.equal(h.undoCalls, 1);
    const ok = envLight(h, { map_path: map, sun: { az: 10, el: 40 } });
    assert.equal(ok.result.renderer_switched, false); assert.equal(ok.result.sun_id, null);
  });
});

describe('m2 capture_views', () => {
  function shot(h) {
    const c = h.addComp({ name: 'Shot', fps: 24, duration: 5, layers: [
      { type: 'footage', name: 'grade', adjustmentLayer: true }, { type: 'footage', name: 'robot', inPoint: 1, outPoint: 3 }, { type: 'footage', name: 'shadow', locked: true },
      { type: 'footage', name: 'plate' }, { type: 'camera', name: 'Cam' }] });
    h.project.activeItem = c;
    return c;
  }
  test('by default the first and last frame where the element is active; each view shows its layers alone; flags are put back', () => {
    const h = host(); const c = shot(h); const [grade, robot, shadow, plate, cam] = c.layers; grade.solo = true; h.project.dirty = false; const before = snap(h);
    const r = withDir(h, 'capture_views', { element_layer_ids: [robot.id], plate_layer_ids: [plate.id], shadow_layer_ids: [shadow.id] });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(r.undo_name, 'Scenario agent: Capture'); assert.equal(r.changed, false); assert.deepEqual(r.stayed, []);
    assert.deepEqual(r.result.frames.map((f) => f.frame), [24, 71]); assert.equal(r.result.incomplete, false); assert.equal(r.result.renders_per_frame, 4);
    assert.deepEqual(Object.keys(r.result.frames[0].views), ['composite', 'plate', 'element', 'shadow']);
    assert.equal(path.basename(r.result.frames[0].views.element), 'f00024_element.png');
    const vis = h.renders.slice(0, 4).map((x) => x.visible);
    assert.deepEqual(vis[0], [grade.id, cam.id], 'the composite is the comp as the person left it (a solo layer included)');
    assert.deepEqual(vis[1], [plate.id, cam.id]); assert.deepEqual(vis[2], [robot.id, cam.id]); assert.deepEqual(vis[3], [shadow.id, cam.id]);
    assert.equal(snap(h), before); assert.equal(shadow.locked, true);
    for (const f of r.result.frames) for (const p of Object.values(f.views)) assert.ok(fs.existsSync(p));
  });
  test('named frames, a neutral comp, and the limits', () => {
    const h = host(); const c = shot(h); const [, robot, , plate] = c.layers; const neutral = h.addComp({ name: 'Neutral', duration: 2, fps: 24 });
    const r = withDir(h, 'capture_views', { element_layer_ids: [robot.id], plate_layer_ids: [plate.id], frames: [30, 30, 40], neutral_comp_id: neutral.id });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.deepEqual(r.result.frames.map((f) => f.frame), [30, 40]);
    assert.equal(h.renders.filter((x) => x.comp === neutral.id).length, 2); assert.ok(r.result.frames[0].views.neutral);
    refused(withDir(h, 'capture_views', { element_layer_ids: [robot.id], plate_layer_ids: [plate.id], frames: [100], neutral_comp_id: neutral.id }), 'TimeOutOfRange');
    refused(withDir(h, 'capture_views', { element_layer_ids: [robot.id], plate_layer_ids: [plate.id], neutral_comp_id: plate.source.id }), 'CompNotFound');
    refused(withDir(h, 'capture_views', { element_layer_ids: [robot.id], plate_layer_ids: [plate.id], frames: [500] }), 'TimeOutOfRange');
    robot.inPoint = 4; robot.outPoint = 4;
    refused(withDir(h, 'capture_views', { element_layer_ids: [robot.id], plate_layer_ids: [plate.id] }), 'TimeOutOfRange');
    const off = host({ switch: false }); const c2 = shot(off);
    refused(withDir(off, 'capture_views', { element_layer_ids: [c2.layers[1].id], plate_layer_ids: [c2.layers[3].id] }), 'SwitchOff');
  });
  test('a capture that runs out of time stops between frames, says incomplete, and keeps only whole frames', () => {
    const h = host(); const c = shot(h); const [, robot, , plate] = c.layers; const before = snap(h);
    const r = withDir(h, 'capture_views', { element_layer_ids: [robot.id], plate_layer_ids: [plate.id], frames: [30, 40, 50] }, { stop_at: h.now + 2500 });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(r.result.incomplete, true); assert.ok(r.result.frames.length >= 1 && r.result.frames.length < 3);
    for (const f of r.result.frames) assert.deepEqual(Object.keys(f.views), ['composite', 'plate', 'element']);
    assert.equal(snap(h), before);
  });
});

// ---- build review round 1: what the bridge refuses to import, whoever wrote the job (SPEC 2.1) ----------------------------------
describe('m2 the bridge checks a file before it imports it', () => {
  test('a project, template, preset or script file is never imported, whatever kind the job says', () => {
    const h = host(); const c = scene(h); const l = c.layers[0]; h.project.dirty = false; const before = snap(h);
    for (const ext of ['aep', 'aepx', 'aet', 'mogrt', 'ffx', 'jsx', 'jsxbin', 'jsxinc', 'AEP', 'Jsx']) {
      const p = raw(h, 'evil.' + ext, signed('x.png', { width: 10, height: 10 }));          // the first bytes of a PNG do not help
      for (const kind of ['image', 'video', 'audio', 'model3d', 'hdri', 'depth']) refused(h.call('import_result', { kind, path: p }), 'KindMismatch');
      refused(h.call('import_result', { kind: 'layer_split', paths: [asset(h, 'ok.png', {}), p] }), 'KindMismatch');
      refused(h.call('import_result', { kind: 'layer_split', paths: [asset(h, 'ok1.png', {}), asset(h, 'ok2.png', {})], back_plate: p }), 'KindMismatch');
      refused(h.call('swap_placeholder', { layer_id: l.id, path: p }), 'KindMismatch');
    }
    assert.equal(h.imports.length, 0); assert.equal(snap(h), before); assert.equal(h.project.dirty, false); assert.equal(h.history.length, 0);
  });
  test('the name must end as a file of the kind does, and the first bytes must be those of such a file', () => {
    const h = host(); scene(h); h.project.dirty = false; const before = snap(h);
    const wrongName = [['image', 'a.mov'], ['image', 'a.glb'], ['image', 'a.exr'], ['video', 'a.png'], ['video', 'a.gif'], ['audio', 'a.png'], ['model3d', 'a.gltf'], ['model3d', 'a.png'],
      ['hdri', 'a.glb'], ['depth', 'a.mp4'], ['image', 'noextension'], ['image', '.png']];
    for (const [kind, name] of wrongName) {
      const r = h.call('import_result', { kind, path: asset(h, 'n/' + name, { width: 10, height: 10 }) });
      refused(r, 'KindMismatch'); assert.match(r.error.message, /does not end as a file of this kind/, kind + ' ' + name);
    }
    // the right name on other bytes: text, a script, a GLB behind a .png, an empty file, a file shorter than a signature
    const wrongBytes = [['image', 'a.png', '{"width":10}'], ['image', 'b.png', 'app.project.close()'], ['image', 'c.png', signed('x.glb', {})], ['video', 'd.mp4', signed('x.png', {})],
      ['model3d', 'e.glb', signed('x.png', {})], ['audio', 'f.wav', signed('x.png', {})], ['hdri', 'g.hdr', '#!/bin/sh'], ['image', 'h.png', ''], ['image', 'i.jpg', Buffer.from([0xFF, 0xD8])],
      ['video', 'j.mov', Buffer.from([0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70])]];
    for (const [kind, name, bytes] of wrongBytes) {
      const r = h.call('import_result', { kind, path: raw(h, 'b/' + name, bytes) });
      refused(r, 'KindMismatch'); assert.match(r.error.message, /first bytes|is empty/, kind + ' ' + name);
    }
    assert.equal(h.imports.length, 0); assert.equal(snap(h), before); assert.equal(h.project.dirty, false);
    // every extension of every kind is accepted with its own first bytes
    const good = { image: ['png', 'jpg', 'jpeg', 'webp', 'tif', 'tiff', 'psd'], video: ['mov', 'mp4', 'm4v', 'mkv', 'webm'], audio: ['wav', 'mp3', 'aac', 'flac', 'm4a'],
      hdri: ['exr', 'hdr', 'png', 'jpg', 'tif'], model3d: ['glb'] };
    for (const kind of Object.keys(good)) for (const ext of good[kind]) {
      const d = kind === 'video' ? { duration: 2, fps: 24 } : kind === 'audio' ? { audio: true, duration: 2 } : kind === 'model3d' ? { model: true } : { width: 10, height: 10 };
      const r = h.call('import_result', { kind, path: asset(h, 'g/' + kind + '.' + ext, d), place: kind === 'hdri' ? undefined : false });
      assert.equal(r.ok, true, kind + ' .' + ext + ' ' + JSON.stringify(r.error));
    }
  });
  test('a read of the first bytes that gives nothing refuses the file: nothing is imported unchecked', () => {
    const h = host(); scene(h); h.binaryReadFails = true;
    refused(h.call('import_result', { kind: 'image', path: asset(h, 'a.png', {}) }), 'KindMismatch'); assert.equal(h.imports.length, 0);
  });
  test('a file that changed since the server checked it is not imported', () => {
    const h = host(); const c = scene(h); const l = c.layers[0]; h.project.dirty = false; const before = snap(h);
    const p = asset(h, 'fox.png', { width: 10, height: 10 }), f = facts(p);
    refused(h.call('import_result', { kind: 'image', path: p, checked: [{ bytes: f.bytes + 1, modified_ms: f.modified_ms }] }), 'FileChanged');
    refused(h.call('import_result', { kind: 'image', path: p, checked: [{ bytes: f.bytes, modified_ms: f.modified_ms - 2500 }] }), 'FileChanged');
    refused(h.call('import_result', { kind: 'image', path: p, checked: [{ bytes: f.bytes, modified_ms: f.modified_ms + 2500 }] }), 'FileChanged');
    refused(h.call('swap_placeholder', { layer_id: l.id, path: p, checked: [{ bytes: f.bytes + 1, modified_ms: f.modified_ms }] }), 'FileChanged');
    const q = asset(h, 'q.png', {}), back = asset(h, 'back.png', {});
    refused(h.call('import_result', { kind: 'layer_split', paths: [p, q], back_plate: back, checked: [f, facts(q), { bytes: 1, modified_ms: facts(back).modified_ms }] }), 'FileChanged');
    refused(h.call('import_result', { kind: 'layer_split', paths: [p, q], checked: [f, { bytes: 3, modified_ms: 0 }] }), 'FileChanged');
    // each layer file is held against its own facts: three files of three sizes
    const r3 = asset(h, 'r3.png', { width: 30, height: 30, alpha: true }); const f3 = facts(r3);
    assert.notEqual(f.bytes, facts(q).bytes); assert.notEqual(f3.bytes, facts(q).bytes); assert.notEqual(f3.bytes, f.bytes);
    refused(h.call('import_result', { kind: 'layer_split', paths: [p, q, r3], checked: [f, facts(q), { bytes: f3.bytes + 1, modified_ms: f3.modified_ms }] }), 'FileChanged');
    assert.equal(h.imports.length, 0); assert.equal(snap(h), before); assert.equal(h.project.dirty, false);
    const three = h.call('import_result', { kind: 'layer_split', paths: [p, q, r3], checked: [f, facts(q), f3], place: false });
    assert.equal(three.ok, true, JSON.stringify(three.error)); undo(h); h.imports.length = 0; h.project.dirty = false;
    // the same size and a time within the two seconds a file system may round to: imported
    const ok = h.call('import_result', { kind: 'image', path: p, checked: [{ bytes: f.bytes, modified_ms: f.modified_ms + 1500 }] });
    assert.equal(ok.ok, true, JSON.stringify(ok.error));
    // the bridge reads the facts only in the form the schema allows
    refused(h.call('import_result', { kind: 'image', path: p, checked: [{ bytes: f.bytes }] }), 'InvalidParameter');
    refused(h.call('import_result', { kind: 'image', path: p, checked: [{ bytes: f.bytes, modified_ms: f.modified_ms, more: 1 }] }), 'InvalidParameter');
    // an After Effects that gives no modification time [to measure in M2]: the file is refused, never taken on its size alone
    h.noModified = true; const n = h.imports.length;
    const blind = h.call('import_result', { kind: 'image', path: p, checked: [facts(p)] });
    refused(blind, 'FileChanged'); assert.match(blind.error.message, /could not read when the file was last written/); assert.equal(h.imports.length, n);
    refused(h.call('import_result', { kind: 'image', path: p, checked: [{ bytes: f.bytes - 1, modified_ms: 5 }] }), 'FileChanged');
  });
  test('a sequence: the folder holds the frames the server counted and nothing else', () => {
    const h = host(); const c = scene(h);
    const first = asset(h, 'seq/f_0001.png', { width: 1920, height: 1080 }); asset(h, 'seq/f_0002.png', {}); asset(h, 'seq/f_0003.png', {}); raw(h, 'seq/.DS_Store', 'finder');
    refused(h.call('import_result', { kind: 'video', path: first, sequence: true, fps: 12, checked: [facts(first, { frames: 2 })] }), 'FileChanged');
    refused(h.call('import_result', { kind: 'video', path: first, sequence: true, fps: 12, checked: [facts(first, { frames: 4 })] }), 'FileChanged');
    const r = h.call('import_result', { kind: 'video', path: first, sequence: true, fps: 12, checked: [facts(first, { frames: 3 })] });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(c.layers[0].source.frameRate, 12);
    fs.mkdirSync(path.join(h.tmp, 'seq', 'more')); const n = h.imports.length;
    refused(h.call('import_result', { kind: 'video', path: first, sequence: true, fps: 12 }), 'SequenceNotAlone');
    fs.rmdirSync(path.join(h.tmp, 'seq', 'more')); fs.symlinkSync(first, path.join(h.tmp, 'seq', 'f_0004.png'));
    refused(h.call('import_result', { kind: 'video', path: first, sequence: true, fps: 12 }), 'SequenceNotAlone');
    refused(h.call('import_result', { kind: 'video', path: asset(h, 'seq2/clip.mov', {}), sequence: true, fps: 12 }), 'KindMismatch');
    // a frame that holds nothing (an empty file, or something that only looks like a file) is not a frame
    const one = asset(h, 'seq3/f_0001.png', { width: 1920, height: 1080 }); asset(h, 'seq3/f_0002.png', {}); raw(h, 'seq3/f_0003.png', '');
    refused(h.call('import_result', { kind: 'video', path: one, sequence: true, fps: 12 }), 'SequenceNotAlone');
    assert.equal(h.imports.length, n);
  });
  test('a sequence is conformed to the rate it was made at even when After Effects read that same rate (H13)', () => {
    const h = host(); const c = scene(h);
    const first = asset(h, 'seq/f_0001.png', { width: 1920, height: 1080 }); asset(h, 'seq/f_0002.png', {});
    const r = h.call('import_result', { kind: 'video', path: first, sequence: true, fps: 30 });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(c.layers[0].source.mainSource.conformFrameRate, 30);
    assert.match(r.result.changes[0], /conformed to 30 fps \(After Effects read 30\)/);
    // a clip at the rate it was made at is left alone
    const v = h.call('import_result', { kind: 'video', path: asset(h, 'v.mp4', { duration: 4, fps: 30 }), fps: 30 });
    assert.equal(c.layers[0].source.mainSource.conformFrameRate, 0); assert.deepEqual(v.result.changes, []);
  });
  test('add_environment_light takes only a map the server wrote: its name, its folder, its first bytes', () => {
    const h = host(); const c = scene(h); h.project.dirty = false; const before = snap(h); const sun = { az: 0, el: 30 };
    const inv = (p) => refused(envLight(h, { map_path: p, sun }), 'InvalidParameter');
    inv(asset(h, 'env.hdr', {}));                                                              // a Radiance file anywhere
    inv(asset(h, 'elsewhere/environment_1795000000000-0000abcd.hdr', {}));                     // the right name in another folder
    inv(asset(h, path.relative(h.tmp, path.join(h.dir('imports'), 'map.hdr')), {}));           // the right folder, another name
    inv(asset(h, path.relative(h.tmp, path.join(h.dir('imports'), 'sub', 'environment_1795000000000-0000abcd.hdr')), {}));
    inv(asset(h, 'proj/Scenario/environment_map/today/environment_1795000000000-0000abcd.hdr', {}));
    inv(asset(h, 'proj/environment_map/20261126/environment_1795000000000-0000abcd.hdr', {}));   // a day folder that is not under Scenario/
    inv(asset(h, 'proj/Scenario/other/20261126/environment_1795000000000-0000abcd.hdr', {}));
    inv(asset(h, 'proj/Scenario/environment_map/20261126/x/environment_1795000000000-0000abcd.hdr', {}));   // a folder inside a day folder
    const kind = (p) => refused(envLight(h, { map_path: p, sun }), 'KindMismatch');
    kind(raw(h, path.relative(h.tmp, path.join(h.dir('imports'), 'environment_1795000000000-0000aaaa.hdr')), signed('x.png', {})));
    kind(raw(h, path.relative(h.tmp, path.join(h.dir('imports'), 'environment_1795000000000-0000bbbb.hdr')), 'app.project.close()'));
    kind(asset(h, path.relative(h.tmp, path.join(h.dir('imports'), 'project.aep')), {}));
    // a project, template, preset or script file is refused by its own rule, whatever the kind asked for
    for (const name of ['p.aep', 'p.aepx', 'p.aet', 'p.ffx', 'p.jsx', 'p.jsxbin']) {
      const no = h.call('import_result', { kind: 'image', path: asset(h, name, {}) });
      refused(no, 'KindMismatch'); assert.match(no.error.message, /never imported/, name);
    }
    kind(asset(h, path.relative(h.tmp, path.join(h.dir('imports'), 'environment_1795000000000-0000cccc.png')), {}));
    const map = envmap(h), f = facts(map);
    refused(envLight(h, { map_path: map, sun, checked: [{ bytes: f.bytes + 4, modified_ms: f.modified_ms }] }), 'FileChanged');
    assert.equal(h.imports.length, 0); assert.equal(snap(h), before); assert.equal(h.project.dirty, false);
    // beside a saved project: <project folder>/Scenario/environment_map/<day>/
    const saved = asset(h, 'proj/Scenario/environment_map/20261126/environment_1795000000000-0000dddd.hdr', { width: 1024, height: 512 });
    refused(envLight(h, { map_path: saved, sun, checked: [facts(saved)] }), 'InvalidParameter');   // the map of another call (Skeptic 11, round 2)
    assert.equal(h.imports.length, 0); assert.equal(snap(h), before);
    const r = envLight(h, { map_path: saved, sun, checked: [facts(saved)] }, { call: '1795000000000-0000dddd' });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(c.layers[0].source.mainSource.file.fsName, saved);
  });
});

// ---- build review round 1: what is left in the history and in the project after a failure ---------------------------------------
describe('m2 after a failure, the person\'s Edit > Undo is safe', () => {
  // Each case fails after a change Edit > Undo is not counted on for (a comment, a renderer). The bridge takes the rest back
  // with Undo, then writes a comment that is left back in a step of its own, and leaves a renderer that is left as it is,
  // named in the answer. Whatever After Effects records of those writes, the person's next Undo must never pass through a
  // model or a layer-sourced environment light in a Classic comp (a blocking dialog and a crash, both measured), and must
  // leave the project as it was before the call, but for a renderer the answer named.
  const danger = (h) => h.items.filter((it) => it.layers && it.renderer === CLASSIC && it.layers.some((l) => l.source && l.source.isModel || (l.lightSource && l.lightType === 4416)))
    .map((it) => it.name);
  // personUndo(h): Edit > Undo by the person, one recorded write at a time, looking at the project after each
  const personUndo = (h) => {
    const step = h.history.pop(); if (!step) return;
    h.undoing = true;
    try { for (let i = step.ops.length - 1; i >= 0; i--) { step.ops[i](); assert.deepEqual(danger(h), [], 'while undoing ' + step.name); } } finally { h.undoing = false; }
  };
  const cases = {
    'tag_layer after the first comment': (h, c) => { fault(h, 'tag_layer', 'item'); return h.call('tag_layer', { layer_id: c.layers[0].id, item_id: c.layers[0].source.id, provenance: PROV }); },
    'import_result of a model after the renderer switch': (h) => { fault(h, 'import_result', 'place'); return h.call('import_result', { kind: 'model3d', path: asset(h, 'm.glb', { model: true }) }); },
    'swap_placeholder after its comment': (h, c) => { fault(h, 'swap_placeholder', 'tag'); return h.call('swap_placeholder', { layer_id: c.layers[0].id, path: asset(h, 'sq.png', { width: 1024, height: 1024 }), provenance: PROV }); },
    'add_environment_light after the renderer switch': (h) => { fault(h, 'add_environment_light', 'light'); return envLight(h, { map_path: envmap(h), sun: { az: 0, el: 30 } }); },
  };
  for (const name of Object.keys(cases)) {
    test(name + ': rolled back; whatever step stays changes nothing and brings nothing of the call back', () => {
      for (const noUndo of [[], ['comment'], ['renderer'], ['comment', 'renderer']]) {
        const h = host(); const c = scene(h); for (const k of noUndo) h.noUndo.add(k);
        tg(c.layers[0], 'ADBE Opacity').setValue(40);                 // the person's last step
        const steps = h.history.length, before = snap(h), only = /tag_layer/.test(name);
        // a renderer switch After Effects did not record stays on Advanced 3D and is named (Skeptic round 3, 2)
        const stays = /renderer switch/.test(name) && noUndo.includes('renderer');
        const r = cases[name](h, c);
        assert.equal(r.ok, false); assert.equal(r.outcome, stays ? 'partial' : 'rolled_back', JSON.stringify(r.stayed)); assert.equal(r.changed, stays);
        assert.deepEqual(r.stayed, stays ? ["comp 'Main' is now on the Advanced 3D renderer; nothing else of the call is left in the project"] : []);
        assert.equal(h.undoCalls, only ? 0 : 1, 'one Edit > Undo by the bridge, none when the call wrote only comments');
        if (stays) { assert.equal(c.renderer, ADVANCED); h.undoing = true; c.renderer = CLASSIC; h.undoing = false; }
        assert.equal(snap(h), before, 'but for a renderer that stayed, the project is as it was');
        if (stays) { h.undoing = true; c.renderer = ADVANCED; h.undoing = false; }
        assert.deepEqual(danger(h), []);
        assert.equal(r.undo_name, null, 'no step is named: none that holds a layer or an item of the call is left');
        // a step may stay: the comments-only group, or the step that wrote a comment back, when After Effects records
        // such writes. It never holds a layer of the call, and never a renderer write.
        const left = h.history.length - steps;
        assert.ok(left === 0 || left === 1, 'steps left: ' + left);
        if (stays) assert.equal(left, 0, 'no step for a renderer left as it is');
        if (left) { assert.match(h.history[steps].name, only ? /^Scenario agent: Tag layer$/ : /^Scenario agent: Restore$/); personUndo(h); }
        if (left && only) assert.equal(snap(h), before, 'the comments-only step has no effect');
        assert.equal(h.items.filter((x) => x.isModel).length, 0); assert.equal(c.layers.length, 2);
        personUndo(h); assert.equal(tg(c.layers[0], 'ADBE Opacity')._v, 100, 'the next one takes back their own step');
      }
    });
  }
  test('a failure with only undoable changes is one Edit > Undo by the bridge, and no step stays', () => {
    const h = host(); const c = scene(h); tg(c.layers[0], 'ADBE Opacity').setValue(40); const steps = h.history.length, before = snap(h);
    fault(h, 'import_result', 'place');
    const r = h.call('import_result', { kind: 'image', path: asset(h, 'a.png', {}) });
    assert.equal(r.outcome, 'rolled_back'); assert.equal(r.undo_name, null); assert.equal(h.undoCalls, 1); assert.equal(h.history.length, steps); assert.equal(snap(h), before);
  });
  test('an Edit > Undo that does not take the call back is seen and reported; nothing more is written', () => {
    // Undo does nothing (the group was not on top, or After Effects recorded no step for it)
    const h = host(); const c = scene(h); tg(c.layers[0], 'ADBE Opacity').setValue(40); const steps = h.history.length;
    h.hooks.beforeUndo = () => false; fault(h, 'import_result', 'place');
    const r = h.call('import_result', { kind: 'image', path: asset(h, 'a.png', {}) });
    assert.equal(r.ok, false); assert.equal(r.outcome, 'partial'); assert.equal(r.changed, true); assert.equal(r.undo_name, 'Scenario agent: Import result');
    assert.match(r.stayed[0], /^Edit > Undo ran and did not take 'Scenario agent: Import result' back; it may have taken back the step before it, which Edit > Redo puts back$/);
    assert.ok(r.stayed.some((x) => /^the imported item /.test(x)) && r.stayed.some((x) => /^the layer /.test(x)), JSON.stringify(r.stayed));
    assert.equal(h.undoCalls, 1, 'one Undo, never a second'); assert.equal(h.history.length, steps + 1, 'nothing was written after the look: Redo is still there for the person');
    // Undo takes back the person's step instead of the tool's
    const h2 = host(); const c2 = scene(h2); tg(c2.layers[0], 'ADBE Opacity').setValue(40);
    h2.hooks.beforeUndo = () => { const top = h2.history.pop(), mine = h2.history.pop(); h2.history.push(top, mine); };
    fault(h2, 'import_result', 'place');
    const r2 = h2.call('import_result', { kind: 'image', path: asset(h2, 'a.png', {}) });
    assert.equal(r2.outcome, 'partial'); assert.equal(tg(c2.layers[0], 'ADBE Opacity')._v, 100, 'the model: the person\'s step went');
    assert.match(r2.stayed[0], /which Edit > Redo puts back$/); assert.equal(h2.undoCalls, 1);
    assert.equal(h2.history[h2.history.length - 1].name, 'Scenario agent: Import result');
  });
  test('a probe whose copy Edit > Undo does not remove says so: the answer is partial and names the copy', () => {
    const h = host(); const c = h.addComp({ name: 'Shot', fps: 24, duration: 5, renderer: ADVANCED, time: 1, layers: [
      { type: 'model3d', name: 'robot', threeD: true, rect: [860, 300, 200, 400] }, { type: 'footage', name: 'plate' }] });
    h.project.activeItem = c; const n = h.items.length; h.hooks.beforeUndo = () => false;
    const r = withDir(h, 'fit_probe', { layer_id: c.layers[0].id });
    assert.equal(r.ok, true); assert.equal(r.outcome, 'partial'); assert.equal(r.changed, true); assert.equal(h.items.length, n + 1);
    assert.match(r.stayed[0], /^Edit > Undo ran and did not take 'Scenario agent: Fit model probe' back/); assert.deepEqual(r.stayed.slice(1), ["a temporary copy of comp 'Shot'"]);
  });
  test('fit_model: a write that fails after the first is taken back with it, and the Undo is looked at', () => {
    const stage = (h) => { const c = h.addComp({ name: 'Shot', fps: 24, duration: 5, renderer: ADVANCED, time: 1, layers: [
      { type: 'model3d', name: 'robot', threeD: true, rect: [860, 300, 200, 400] }, { type: 'footage', name: 'plate' }] }); h.project.activeItem = c; return c; };
    const h = host(); const c = stage(h); const l = c.layers[0]; l.locked = true; h.project.dirty = false; h.history.length = 0; const before = snap(h);
    fault(h, 'fit_model', 'apply_mid');
    const r = h.call('fit_model', { layer_id: l.id, rotate_y: 45 });
    assert.equal(r.ok, false); assert.equal(r.outcome, 'rolled_back'); assert.deepEqual(r.stayed, []); assert.equal(snap(h), before); assert.equal(h.undoCalls, 1); assert.equal(l.locked, true);
    // the same failure when Undo takes nothing back: the half-written fit is reported, not passed over
    const h2 = host(); const c2 = stage(h2); const l2 = c2.layers[0]; h2.hooks.beforeUndo = () => false; fault(h2, 'fit_model', 'apply_mid');
    const r2 = h2.call('fit_model', { layer_id: l2.id });
    assert.equal(r2.outcome, 'partial'); assert.equal(r2.changed, true); assert.deepEqual(r2.stayed.slice(1), ["the anchor, scale, position and Y rotation of layer 'robot'"]);
  });
  test('fit_model: a layer retimed or stretched since the probe is not touched (H3)', () => {
    for (const change of [(l) => { l.startTime = 0.5; }, (l) => { l.inPoint = 0.25; }, (l) => { l.outPoint = 3; }, (l) => { l.stretch = 50; }]) {
      const h = host(); const c = h.addComp({ name: 'Shot', fps: 24, duration: 5, renderer: ADVANCED, layers: [{ type: 'model3d', name: 'robot', threeD: true, rect: [860, 300, 200, 400] }] });
      h.project.activeItem = c; const l = c.layers[0];
      const probe = withDir(h, 'fit_probe', { layer_id: l.id }); change(l); const before = snap(h);
      refused(h.call('fit_model', { layer_id: l.id, fingerprint: probe.result.fingerprint, offset: [1, 1] }), 'TargetChanged'); assert.equal(snap(h), before);
    }
  });
  test('a second swap that fails leaves the fit comp of the first as it was (QA 2)', () => {
    for (const step of ['inner', 'swap', 'tag']) {
      const h = host(); const c = scene(h); const l = c.layers[0];
      const one = h.call('swap_placeholder', { layer_id: l.id, path: asset(h, 'sq.png', { width: 1024, height: 1024 }), provenance: PROV });
      assert.equal(one.result.mode, 'fit_comp');
      // the person trims the layer between the two swaps: the second one moves the asset layer's start and points too
      l.inPoint = 2; l.outPoint = 4;
      h.project.dirty = false; const before = snap(h), steps = h.history.length; const inner = l.source.layers[0];
      const was = [inner.startTime, inner.inPoint, inner.outPoint, JSON.stringify(tg(inner, 'ADBE Scale')._v)];
      fault(h, 'swap_placeholder', step);
      const r = h.call('swap_placeholder', { layer_id: l.id, path: asset(h, 'wide.png', { width: 4096, height: 1024 }), fit: 'contain', provenance: Object.assign({}, PROV, { job_id: 'job_2' }) });
      assert.equal(r.ok, false, step); assert.equal(r.outcome, 'rolled_back', step + ' ' + JSON.stringify(r.stayed)); assert.equal(r.changed, false); assert.deepEqual(r.stayed, []);
      assert.equal(snap(h), before, step + ': the asset, the scale and the start inside the fit comp are the first swap\'s');
      assert.deepEqual([inner.startTime, inner.inPoint, inner.outPoint, JSON.stringify(tg(inner, 'ADBE Scale')._v)], was, step);
      for (let i = h.history.length; i > steps; i--) undo(h);
      assert.equal(snap(h), before, step + ': the person\'s Undo of what stayed in the history changes nothing');
    }
  });
  test('after Undo, the look at a fit comp used again covers the start, the scale and the points of its asset layer, not only its source', () => {
    const h = host(); const c = scene(h); const l = c.layers[0];
    h.call('swap_placeholder', { layer_id: l.id, path: asset(h, 'sq.png', { width: 1024, height: 1024 }), provenance: PROV });
    l.inPoint = 2; l.outPoint = 4; const inner = l.source.layers[0], old = inner.source, start = inner.startTime;
    // Edit > Undo misbehaves: it puts the asset back and leaves the other writes of the second swap
    h.hooks.beforeUndo = () => { h.undoing = true; try { inner.replaceSource(old, false); } finally { h.undoing = false; } return false; };
    fault(h, 'swap_placeholder', 'tag');
    const r = h.call('swap_placeholder', { layer_id: l.id, path: asset(h, 'wide.png', { width: 4096, height: 1024 }), fit: 'contain', provenance: Object.assign({}, PROV, { job_id: 'job_2' }) });
    assert.equal(inner.source.id, old.id); assert.notEqual(inner.startTime, start, 'the fake Undo left the start where the second swap put it');
    assert.equal(r.outcome, 'partial'); assert.equal(r.changed, true); assert.equal(r.undo_name, 'Scenario agent: Replace placeholder');
    assert.ok(r.stayed.includes("the asset inside the fit comp of layer 'PH_hero'"), JSON.stringify(r.stayed));
  });
  test('the fake host: a source replaced during a fake Undo records no step and leaves the Undo running', () => {
    const h = host(); const c = scene(h); const l = c.layers[0], it = h.addFootage({ name: 'other.mov', duration: 1, fps: 24 }), steps = h.history.length;
    h.undoing = true;
    try { l.replaceSource(it, false); assert.equal(h.undoing, true); } finally { h.undoing = false; }
    assert.equal(h.history.length, steps);
  });
  test('after Undo, each write on the asset layer of a fit comp used again is looked at by itself (QA round 2, 2)', () => {
    // Edit > Undo misbehaves: it puts everything back but one value of the asset layer inside the fit comp
    const all = ['source', 'start', 'scale', 'in', 'out'];
    for (const left of all) {
      const h = host(); const c = scene(h); const l = c.layers[0];
      h.call('swap_placeholder', { layer_id: l.id, path: asset(h, 'sq.png', { width: 1024, height: 1024 }), provenance: PROV });
      l.inPoint = 2; l.outPoint = 4; const inner = l.source.layers[0], old = inner.source, name = l.name, comment = l.comment;
      const was = { start: inner.startTime, inP: inner.inPoint, outP: inner.outPoint, scale: tg(inner, 'ADBE Scale')._v.slice() };
      h.hooks.beforeUndo = () => {
        h.undoing = true;
        try {
          if (left !== 'source') inner.replaceSource(old, false);
          inner.startTime = left === 'start' ? was.start + 1 : was.start;
          tg(inner, 'ADBE Scale').setValue(left === 'scale' ? [was.scale[0] + 1, was.scale[1] + 1] : was.scale);
          inner.inPoint = left === 'in' ? was.inP + 0.5 : was.inP; inner.outPoint = left === 'out' ? was.outP - 0.5 : was.outP;
          l.name = name; l.inPoint = 2; l.outPoint = 4; l.comment = comment;
        } finally { h.undoing = false; }
        return false;
      };
      fault(h, 'swap_placeholder', 'tag');
      const r = h.call('swap_placeholder', { layer_id: l.id, path: asset(h, 'wide.png', { width: 4096, height: 1024 }), fit: 'contain', provenance: Object.assign({}, PROV, { job_id: 'job_2' }) });
      assert.equal(r.ok, false, left); assert.equal(r.outcome, 'partial', left + ' ' + JSON.stringify(r.stayed));
      assert.ok(r.stayed.includes("the asset inside the fit comp of layer 'PH_hero'"), left + ' ' + JSON.stringify(r.stayed));
      assert.ok(!r.stayed.includes("the name and the in and out points of layer 'PH_hero'"), left + ': the person\'s layer is as it was, and is not named');
    }
  });
  test('after Undo, the look at the person\'s own layer covers its name and its in and out points (QA round 2, 2)', () => {
    // Edit > Undo misbehaves: it puts the asset layer of the fit comp back as it was and leaves the person's layer renamed, or retimed
    for (const [what, spoil] of [['renamed', (l) => { l.name = 'PH_hero 2'; }], ['in point moved', (l) => { l.inPoint = 2.5; }], ['out point moved', (l) => { l.outPoint = 3.5; }]]) {
      const h = host(); const c = scene(h); const l = c.layers[0];
      h.call('swap_placeholder', { layer_id: l.id, path: asset(h, 'sq.png', { width: 1024, height: 1024 }), provenance: PROV });
      l.inPoint = 2; l.outPoint = 4; const inner = l.source.layers[0], old = inner.source;
      const was = { start: inner.startTime, inP: inner.inPoint, outP: inner.outPoint, scale: tg(inner, 'ADBE Scale')._v.slice() };
      h.hooks.beforeUndo = () => {
        h.undoing = true;
        try { inner.replaceSource(old, false); inner.startTime = was.start; tg(inner, 'ADBE Scale').setValue(was.scale); inner.inPoint = was.inP; inner.outPoint = was.outP; spoil(l); } finally { h.undoing = false; }
        return false;
      };
      fault(h, 'swap_placeholder', 'tag');
      const r = h.call('swap_placeholder', { layer_id: l.id, path: asset(h, 'wide.png', { width: 4096, height: 1024 }), fit: 'contain', provenance: Object.assign({}, PROV, { job_id: 'job_2' }) });
      assert.equal(r.ok, false, what); assert.equal(r.outcome, 'partial', what + ' ' + JSON.stringify(r.stayed)); assert.equal(r.changed, true, what);
      assert.ok(r.stayed.includes("the name and the in and out points of layer 'PH_hero'"), what + ' ' + JSON.stringify(r.stayed));
      assert.ok(!r.stayed.includes("the asset inside the fit comp of layer 'PH_hero'"), what + ': the asset layer is as it was, and is not named');
    }
  });
  test('an environment light that fails after its sun: an Undo that takes nothing back names the sun with the rest (QA round 2, 12)', () => {
    const h = host(); const c = scene(h, { renderer: ADVANCED }); h.hooks.beforeUndo = () => false; fault(h, 'add_environment_light', 'sun');
    const r = envLight(h, { map_path: envmap(h), sun: { az: 0, el: 30 }, add_sun: {} });
    assert.equal(r.ok, false); assert.equal(r.outcome, 'partial'); assert.equal(r.undo_name, 'Scenario agent: Add environment light');
    for (const what of ["the sun light in comp 'Main'", "the environment light in comp 'Main'", 'the hidden source layer of the environment light']) {
      assert.ok(r.stayed.includes(what), what + ' in ' + JSON.stringify(r.stayed));
    }
    assert.equal(c.layers.filter((x) => x.name === 'Scenario sun').length, 1);
  });
  test('an import that adds its item and then fails leaves no item behind', () => {
    const h = host(); const c = scene(h); h.project.dirty = false; const before = snap(h);
    h.hooks.afterImportAdd = () => { throw new Error('After Effects error: the file is damaged'); };
    const r = h.call('import_result', { kind: 'image', path: asset(h, 'a.png', { width: 10, height: 10 }) });
    assert.equal(r.error.type, 'ImportFailed'); assert.equal(r.outcome, 'rolled_back'); assert.deepEqual(r.stayed, []); assert.equal(snap(h), before); assert.equal(h.undoCalls, 1);
    // the second file of a split fails that way: the first file's item goes too
    let n = 0; h.hooks.afterImportAdd = () => { n++; if (n === 2) throw new Error('After Effects error: the file is damaged'); };
    const s = h.call('import_result', { kind: 'layer_split', paths: [asset(h, 'l1.png', { alpha: true }), asset(h, 'l2.png', { alpha: true }), asset(h, 'l3.png', { alpha: true })] });
    assert.equal(s.error.type, 'ImportFailed'); assert.equal(s.outcome, 'rolled_back'); assert.equal(snap(h), before); assert.equal(h.imports.length, 3, 'the third file is never opened');
    assert.equal(c.layers.length, 2);
  });
  test('layer_split with two files: the alpha lift goes on the file the probe named, not on the other (H6)', () => {
    const h = host(); const c = scene(h);
    const r = h.call('import_result', { kind: 'layer_split', paths: [asset(h, 'l1.png', { alpha: true }), asset(h, 'l2.png', { alpha: true })], alpha_lift: [false, true], name: 'Split' });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.deepEqual(c.layers.slice(0, 2).map((l) => l.name), ['Split 1', 'Split 2']);
    assert.equal(c.layers[0].property('ADBE Effect Parade').numProperties, 0); assert.equal(c.layers[1].property('ADBE Effect Parade').numProperties, 1);
    assert.deepEqual(r.result.warnings.map((w) => w.code), ['alpha_lifted']); assert.match(r.result.warnings[0].message, /'Split 2'/);
  });
});

// ---- build review round 1: behaviours of After Effects the bridge does not rely on --------------------------------------------
describe('m2 what is not measured in After Effects is not relied on', () => {
  test('a model layer is known by its match name when the class the guide names is not there', () => {
    const h = host(); const c = scene(h, { renderer: ADVANCED }); h.noModelClass = true;
    const r = h.call('import_result', { kind: 'model3d', path: asset(h, 'm.glb', { model: true, footprint: [860, 300, 200, 400] }) });
    assert.equal(r.ok, true, JSON.stringify(r.error)); const l = c.layers[0]; assert.equal(l.constructor.name, 'PlainModelLayer');
    assert.equal(h.call('scenario_status').result.active_comp.layers[0].type, 'model3d');
    assert.equal(h.call('fit_model', { layer_id: l.id }).ok, true);
    refused(h.call('swap_placeholder', { layer_id: l.id, path: asset(h, 'x.png', {}) }), 'NoSourceSize');
  });
  test('a layer is found by id when project.layerByID gives nothing', () => {
    const h = host(); const c = scene(h); const l = c.layers[0]; h.noLayerByID = true;
    const r = h.call('tag_layer', { layer_id: l.id, provenance: PROV });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(tagOf(l.comment).jobId, 'job_1');
    refused(h.call('tag_layer', { layer_id: 99999, provenance: PROV }), 'LayerNotFound');
    // and the visibility written for a capture is put back through the same lookup
    const before = snap(h);
    const cap = withDir(h, 'export_frames', { frames: [0], layer_ids: [l.id] });
    assert.equal(cap.ok, true, JSON.stringify(cap.error)); assert.deepEqual(cap.stayed, []); assert.equal(snap(h), before);
  });
  test('a layer whose visibility cannot be written during a capture is locked again, and the project is as it was', () => {
    const h = host(); const c = h.addComp({ name: 'Shot', fps: 24, duration: 5, layers: [{ type: 'footage', name: 'robot' }, { type: 'footage', name: 'shadow', locked: true }, { type: 'footage', name: 'plate' }] });
    h.project.activeItem = c; const [robot, shadow, plate] = c.layers; const before = snap(h);
    // After Effects refuses to hide the shadow layer (the write raises after the layer was unlocked)
    h.refuseWrite = (o, n, v) => o === shadow && n === 'enabled' && v === false;
    const r = withDir(h, 'capture_views', { element_layer_ids: [robot.id], plate_layer_ids: [plate.id], frames: [0] });
    assert.equal(shadow.locked, true, 'the lock is the person\'s'); assert.equal(snap(h), before); assert.deepEqual(r.stayed, []);
    assert.equal(r.ok, false); assert.equal(r.error.type, 'Internal'); assert.equal(r.changed, false); assert.match(r.error.message, /visibility of layer 'shadow'/);
    assert.equal(h.renders.length, 1, 'only the composite, which hides nothing: no view is rendered with a layer left visible');
    // the same on the public capture and on the panel's own
    const one = withDir(h, 'export_frames', { frames: [0], layer_ids: [robot.id] });
    assert.equal(one.ok, false); assert.equal(one.error.type, 'Internal'); assert.equal(h.renders.length, 1); assert.equal(snap(h), before); assert.deepEqual(one.stayed, []);
  });
  test('capture_views accepts 64 frame numbers and a call of 64 renders, and refuses one render more (H14); the accepted calls are cut short, 64 views are not rendered here', () => {
    const h = host(); const c = h.addComp({ name: 'Shot', fps: 24, duration: 5, layers: [{ type: 'footage', name: 'robot' }, { type: 'footage', name: 'shadow' }, { type: 'footage', name: 'plate' }] });
    h.project.activeItem = c; const [robot, shadow, plate] = c.layers; const neutral = h.addComp({ name: 'Neutral', duration: 5, fps: 24 });
    const five = { element_layer_ids: [robot.id], plate_layer_ids: [plate.id], shadow_layer_ids: [shadow.id], neutral_comp_id: neutral.id };
    const many = (n) => Array.from({ length: n }, (_, i) => i);
    const over = withDir(h, 'capture_views', Object.assign({ frames: many(13) }, five));
    refused(over, 'InvalidParameter'); assert.match(over.error.message, /65 renders \(frames x views\); at most 64/); assert.equal(h.renders.length, 0);
    refused(withDir(h, 'capture_views', { element_layer_ids: [robot.id], plate_layer_ids: [plate.id], frames: many(22) }), 'InvalidParameter');
    refused(withDir(h, 'capture_views', { element_layer_ids: [robot.id], plate_layer_ids: [plate.id], frames: many(65) }), 'InvalidParameter');
    // exactly 64 renders are taken: 16 frames x 4 views (no neutral comp); one frame more is refused
    const four = { element_layer_ids: [robot.id], plate_layer_ids: [plate.id], shadow_layer_ids: [shadow.id] };
    const at = withDir(h, 'capture_views', Object.assign({ frames: many(16), frame_limit_ms: 1000 }, four), { stop_at: h.now + 1 });
    assert.equal(at.ok, true, JSON.stringify(at.error)); assert.equal(at.result.renders_per_frame, 4);
    const past = withDir(h, 'capture_views', Object.assign({ frames: many(17) }, four));
    refused(past, 'InvalidParameter'); assert.match(past.error.message, /68 renders/);
    // 64 frame numbers pass the schema (the public tool's own limit); with duplicates they are 12 frames x 5 views = 60 renders
    const dup = many(64).map((i) => i % 12);
    const ok = withDir(h, 'capture_views', Object.assign({ frames: dup, frame_limit_ms: 1000 }, five), { stop_at: h.now + 1 });
    assert.equal(ok.ok, true, JSON.stringify(ok.error)); assert.equal(ok.result.renders_per_frame, 5); assert.equal(ok.result.incomplete, true);
  });
});

// ---- build review round 3: a group that holds nothing, a locked asset layer, a lock pair -----------------------------------------
describe('m2 after a failure, Edit > Undo by the bridge never takes the person\'s own step (Skeptic round 3)', () => {
  test('a swap whose first write raises holds nothing: no Edit > Undo runs, and the person\'s last step stays (Skeptic round 3, 1)', () => {
    const h = host(); const c = scene(h); const l = c.layers[0], it = h.addFootage({ name: 'ready.png', width: l.source.width, height: l.source.height });
    tg(l, 'ADBE Opacity').setValue(40);                             // the person's last step
    const steps = h.history.length, before = snap(h);
    h.refuseWrite = (o, n) => o === l && n === 'source';
    const r = h.call('swap_placeholder', { layer_id: l.id, item_id: it.id });
    assert.deepEqual([r.ok, r.outcome, r.changed, r.undo_name], [false, 'rolled_back', false, null]); assert.deepEqual(r.stayed, []);
    assert.equal(h.undoCalls, 0, 'Edit > Undo would have taken back the step below'); assert.equal(h.history.length, steps);
    assert.equal(snap(h), before); assert.equal(tg(l, 'ADBE Opacity')._v, 40);
  });
  test('the asset layer inside a fit comp may be locked: it is unlocked for the swap and locked again (Skeptic round 3, 1)', () => {
    const h = host(); const c = scene(h); const l = c.layers[0];
    const first = h.call('swap_placeholder', { layer_id: l.id, path: asset(h, 'sq.png', { width: 1024, height: 1024 }) });
    assert.equal(first.ok, true, JSON.stringify(first.error));
    const inner = h.items.find((x) => x.id === first.result.fit_comp_id).layers[0];
    inner.locked = true; tg(l, 'ADBE Opacity').setValue(40);         // the person locks the asset layer, then changes the layer
    const it = h.addFootage({ name: 'sq2.png', width: 2048, height: 2048 }), steps = h.history.length;
    const r = h.call('swap_placeholder', { layer_id: l.id, item_id: it.id });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(inner.source.id, it.id); assert.equal(inner.locked, true);
    assert.equal(r.undo_name, 'Scenario agent: Replace placeholder'); assert.equal(h.history.length, steps + 1); assert.equal(h.undoCalls, 0);
    // a failure on it is one Undo by the bridge, which takes back the call's step and nothing below it
    const other = h.addFootage({ name: 'sq3.png', width: 512, height: 512 }), before = snap(h), n = h.history.length;
    fault(h, 'swap_placeholder', 'inner');
    const bad = h.call('swap_placeholder', { layer_id: l.id, item_id: other.id });
    assert.deepEqual([bad.ok, bad.outcome, bad.changed, bad.undo_name], [false, 'rolled_back', false, null]); assert.deepEqual(bad.stayed, []);
    assert.equal(h.undoCalls, 1); assert.equal(h.history.length, n); assert.equal(snap(h), before); assert.equal(inner.locked, true); assert.equal(tg(l, 'ADBE Opacity')._v, 40);
  });
  test('a lock written off and on names the step it leaves, on success and after a failure (Skeptic round 3, 5)', () => {
    for (const noUndo of [false, true]) {
      // success: the group holds a comment and the lock pair
      const h = host(); const c = scene(h); const l = c.layers[0]; if (noUndo) h.noUndo.add('comment');
      l.locked = true; const steps = h.history.length;
      const ok = h.call('tag_layer', { layer_id: l.id, provenance: PROV });
      assert.equal(ok.ok, true, JSON.stringify(ok.error)); assert.equal(ok.undo_name, 'Scenario agent: Tag layer'); assert.equal(l.locked, true);
      assert.deepEqual(h.history.slice(steps).map((x) => x.name), ['Scenario agent: Tag layer']);
      // failure: the comment is written back by hand inside the group, which still holds the lock pairs
      const g = host(); const d = scene(g); const m = d.layers[0]; if (noUndo) g.noUndo.add('comment');
      m.locked = true; const n = g.history.length, before = snap(g);
      fault(g, 'tag_layer', 'item');
      const r = g.call('tag_layer', { layer_id: m.id, item_id: m.source.id, provenance: PROV });
      assert.deepEqual([r.ok, r.outcome, r.changed], [false, 'rolled_back', false]); assert.equal(snap(g), before); assert.equal(g.undoCalls, 0);
      assert.deepEqual(g.history.slice(n).map((x) => x.name), ['Scenario agent: Tag layer']);
      assert.equal(r.undo_name, 'Scenario agent: Tag layer', 'the step on top is named: it changes nothing visible');
    }
    // the step that writes a comment back after Undo is named too when it holds a lock pair
    const h = host(); const c = scene(h); const l = c.layers[0]; h.noUndo.add('comment'); l.locked = true; const n = h.history.length, before = snap(h);
    fault(h, 'swap_placeholder', 'tag');
    const r = h.call('swap_placeholder', { layer_id: l.id, path: asset(h, 'sq.png', { width: 1024, height: 1024 }), provenance: PROV });
    assert.deepEqual([r.ok, r.outcome, r.changed], [false, 'rolled_back', false]); assert.equal(snap(h), before); assert.equal(h.undoCalls, 1);
    assert.deepEqual(h.history.slice(n).map((x) => x.name), ['Scenario agent: Restore']); assert.equal(r.undo_name, 'Scenario agent: Restore');
    // without a lock, no step is named for a group or a Restore that holds only comments
    const u = host(); const e = scene(u); fault(u, 'tag_layer', 'item');
    assert.equal(u.call('tag_layer', { layer_id: e.layers[0].id, item_id: e.layers[0].source.id, provenance: PROV }).undo_name, null);
  });
});

describe('m2 the lock count belongs to one call (Skeptic round 4, 4)', () => {
  test('a failed call after one that unlocked a layer names no step when it wrote no lock itself', () => {
    const h = host(); const c = scene(h); const a = c.layers[0]; a.locked = true;
    const first = h.call('tag_layer', { layer_id: a.id, provenance: PROV });
    assert.equal(first.ok, true, JSON.stringify(first.error)); assert.equal(first.undo_name, 'Scenario agent: Tag layer'); assert.equal(a.locked, true);
    // a failed tag whose comment is written back by hand names no step, in a host where no lock was ever written
    const g = host(); const d = scene(g); fault(g, 'tag_layer', 'layer');
    const alone = g.call('tag_layer', { layer_id: d.layers[0].id, provenance: PROV });
    assert.equal(alone.ok, false); assert.equal(alone.outcome, 'rolled_back'); assert.equal(alone.undo_name, null, 'a comment written back by hand names no step');
    // the same failed call, in the host where a lock was written by the call before it
    a.locked = false; fault(h, 'tag_layer', 'layer');
    const second = h.call('tag_layer', { layer_id: a.id, provenance: Object.assign({}, PROV, { job_id: 'job_second' }) });
    assert.equal(second.ok, false); assert.equal(second.outcome, 'rolled_back'); assert.equal(second.undo_name, null);
  });
});

describe('m2 a job that names a project works only in that project (Skeptic round 3, 3 and 4)', () => {
  const token = (h) => h.call('scenario_status').result.project.token;
  test('the token stays the same while the project stays open, through the first save and a save in place', () => {
    const h = host(); scene(h); const t = token(h);
    assert.match(t, /^[0-9]{13}-[0-9]+$/); assert.equal(token(h), t);
    h.project.file = { fsName: '/Users/x/saved-later.aep', displayName: 'saved-later.aep' }; h.addComp({ name: 'Another' });
    assert.equal(token(h), t, 'the first save of an unsaved project keeps the token');
    h.project.dirty = false;
    assert.equal(token(h), t, 'a save in place keeps it');
  });
  test('a saved project under another path counts as another project: a Save As renews the token and a job in flight is refused, unchanged', () => {
    const h = host(); const c = scene(h); const p = asset(h, 'a.png', {});
    h.project.file = { fsName: '/Users/x/A.aep', displayName: 'A.aep' };
    const t = token(h); assert.equal(token(h), t);
    h.project.file = { fsName: '/Users/x/A v2.aep', displayName: 'A v2.aep' };
    h.project.dirty = false; const before = snap(h);
    refused(h.call('import_result', { kind: 'image', path: p, comp_id: c.id, project_token: t }), 'ProjectChanged');
    assert.equal(snap(h), before); assert.equal(h.imports.length, 0); assert.equal(h.project.dirty, false);
    assert.notEqual(token(h), t);
  });
  test('should two projects give root folders that compare equal and stay valid, the saved path still tells them apart (Skeptic round 4, 2)', () => {
    const h = host(); const c = scene(h); const p = asset(h, 'a.png', {});
    h.project.file = { fsName: '/Users/x/A.aep', displayName: 'A.aep' };
    const t = token(h);
    h.otherProject(c.id, { stillValid: true, sameRoot: true });
    h.project.file = { fsName: '/Users/x/B.aep', displayName: 'B.aep' };
    const d = h.addComp({ name: 'Client B master', fps: 24, duration: 5, layers: [{ type: 'placeholder', name: 'hero', nameFromSource: true }] });
    h.project.activeItem = d; assert.equal(d.id, c.id);
    h.project.dirty = false; const before = snap(h);
    refused(h.call('tag_layer', { comp_id: c.id, layer_name: 'hero', provenance: PROV, project_token: t }), 'ProjectChanged');
    refused(h.call('import_result', { kind: 'image', path: p, comp_id: c.id, project_token: t }), 'ProjectChanged');
    assert.equal(snap(h), before); assert.equal(h.imports.length, 0); assert.equal(d.layers[0].comment, '');
    // the case this does not cover, said in the spec: two unsaved projects whose root folders compare equal
    const u = host(); const cu = scene(u); const tu = token(u);
    u.otherProject(cu.id, { stillValid: true, sameRoot: true });
    assert.equal(token(u), tu, 'two unsaved projects with one root folder object are not told apart');
  });
  test('another project whose comp carries the same id: every kind of job that names the first project is refused, and nothing is written', () => {
    const h = host(); const c = scene(h); const first = c.id, t = token(h), p = asset(h, 'a.png', {});
    h.otherProject(first);                                   // the person opens another project; its comp gets the same id
    const d = h.addComp({ name: 'Client B master', fps: 24, duration: 5, layers: [{ type: 'placeholder', name: 'PH_hero', nameFromSource: true }] });
    h.project.activeItem = d; assert.equal(d.id, first);
    h.project.dirty = false; const before = snap(h);
    for (const [tool, args] of [
      ['import_result', { kind: 'image', path: p, comp_id: first }],
      ['tag_layer', { comp_id: first, layer_name: 'PH_hero', provenance: PROV }],
      ['swap_placeholder', { comp_id: first, layer_name: 'PH_hero', path: p }],
      ['read_tags', { comp_id: first }]]) {
      const r = h.call(tool, Object.assign({ project_token: t }, args));
      refused(r, 'ProjectChanged'); assert.match(r.error.message, /Another project is open/);
    }
    const shot = withDir(h, 'export_frames', { comp_id: first, frames: [0], layer_names: ['PH_hero'], project_token: t });
    refused(shot, 'ProjectChanged');
    assert.equal(snap(h), before); assert.equal(h.imports.length, 0); assert.equal(h.history.length, 0); assert.equal(h.project.dirty, false);
    // the token of the project open now is another one, and a job that carries it runs
    const now = token(h); assert.notEqual(now, t);
    const ok = h.call('import_result', { kind: 'image', path: p, comp_id: first, project_token: now });
    assert.equal(ok.ok, true, JSON.stringify(ok.error)); assert.equal(d.layers.length, 2);
  });
  test('should isValid go on answering true for the earlier project, the root folder read now still tells the two apart', () => {
    const h = host(); const c = scene(h); const t = token(h), p = asset(h, 'a.png', {});
    h.otherProject(c.id, { stillValid: true });
    const d = h.addComp({ name: 'Client B master', fps: 24, duration: 5 }); h.project.activeItem = d; assert.equal(d.id, c.id);
    refused(h.call('import_result', { kind: 'image', path: p, comp_id: c.id, project_token: t }), 'ProjectChanged');
    assert.equal(d.layers.length, 0); assert.notEqual(token(h), t);
  });
  test('a job with no token runs as before, and a token is never read as a comp or a layer', () => {
    const h = host(); const c = scene(h);
    const r = h.call('tag_layer', { layer_id: c.layers[0].id, provenance: PROV });
    assert.equal(r.ok, true, JSON.stringify(r.error));
    refused(h.call('tag_layer', { layer_id: c.layers[0].id, provenance: PROV, project_token: 'x'.repeat(41) }), 'InvalidParameter');
    refused(h.call('tag_layer', { layer_id: c.layers[0].id, provenance: PROV, project_token: 7 }), 'InvalidParameter');
  });
});

describe('m2 every look after Edit > Undo has a case where Undo misbehaves (QA round 3, 1)', () => {
  const FOUR = ['ADBE Anchor Point', 'ADBE Scale', 'ADBE Position', 'ADBE Rotate Y'];
  const lost = (r, what) => {
    assert.deepEqual([r.ok, r.outcome, r.changed], [false, 'partial', true], JSON.stringify(r.stayed));
    assert.match(r.stayed[0], /^Edit > Undo ran and did not take /); assert.ok(r.stayed.includes(what), JSON.stringify(r.stayed));
  };
  test('a direct swap Edit > Undo did not take back is reported, and the source of the layer is named', () => {
    const h = host(); const c = scene(h); const l = c.layers[0], it = h.addFootage({ name: 'ready.png', width: l.source.width, height: l.source.height });
    h.hooks.beforeUndo = () => false; fault(h, 'swap_placeholder', 'swap');
    const r = h.call('swap_placeholder', { layer_id: l.id, item_id: it.id });
    lost(r, "the source of layer 'PH_hero'"); assert.equal(l.source.id, it.id, 'the model: the swap is still there'); assert.equal(h.undoCalls, 1);
    assert.equal(r.undo_name, 'Scenario agent: Replace placeholder');
  });
  test('a swap through a new fit comp Edit > Undo did not take back names the fit comp and the source of the layer', () => {
    const h = host(); const c = scene(h); const l = c.layers[0]; h.hooks.beforeUndo = () => false; fault(h, 'swap_placeholder', 'swap');
    const r = h.call('swap_placeholder', { layer_id: l.id, path: asset(h, 'sq.png', { width: 1024, height: 1024 }) });
    lost(r, "the source of layer 'PH_hero'"); assert.ok(r.stayed.some((x) => /^the fit comp /.test(x)), JSON.stringify(r.stayed));
    // Undo removes the fit comp and leaves the layer on it: the layer's own look still answers
    const g = host(); const d = scene(g); const m = d.layers[0], src = m.source;
    g.hooks.beforeUndo = () => { g.undoing = true; try { const fc = m.source; g.items.splice(g.items.indexOf(fc), 1); } finally { g.undoing = false; } return false; };
    fault(g, 'swap_placeholder', 'swap');
    const r2 = g.call('swap_placeholder', { layer_id: m.id, path: asset(g, 'sq.png', { width: 1024, height: 1024 }) });
    assert.notEqual(m.source.id, src.id); lost(r2, "the source of layer 'PH_hero'"); assert.ok(!r2.stayed.some((x) => /^the fit comp /.test(x)), JSON.stringify(r2.stayed));
  });
  test('an item After Effects added before the import raised is taken back, and named when Edit > Undo leaves it', () => {
    // the Scenario bin is there already, so the item is the only thing the failed call could leave
    const h = host(); scene(h); assert.equal(h.call('import_result', { kind: 'image', path: asset(h, 'a.png', {}), place: false }).ok, true);
    h.project.dirty = false; const before = snap(h), n = h.items.length;
    h.hooks.afterImportAdd = () => { throw new Error('After Effects error: the file is damaged'); };
    const r = h.call('import_result', { kind: 'image', path: asset(h, 'b.png', {}), place: false });
    assert.deepEqual([r.ok, r.error.type, r.outcome, r.changed], [false, 'ImportFailed', 'rolled_back', false]); assert.deepEqual(r.stayed, []);
    assert.equal(h.undoCalls, 1, 'the item was recorded, so the call is taken back'); assert.equal(h.items.length, n); assert.equal(snap(h), before);
    const g = host(); scene(g); g.call('import_result', { kind: 'image', path: asset(g, 'a.png', {}), place: false }); const k = g.items.length;
    g.hooks.afterImportAdd = () => { throw new Error('After Effects error: the file is damaged'); }; g.hooks.beforeUndo = () => false;
    const r2 = g.call('import_result', { kind: 'image', path: asset(g, 'b.png', {}), place: false });
    lost(r2, "the imported item 'b.png'"); assert.equal(g.items.length, k + 1);
  });
  for (const kept of FOUR) {
    test('fit_model: an Edit > Undo that leaves only ' + kept + ' as the fit wrote it is reported', () => {
      const h = host(); const c = h.addComp({ name: 'Shot', fps: 24, duration: 5, renderer: ADVANCED, time: 1, layers: [
        { type: 'model3d', name: 'robot', threeD: true, rect: [860, 300, 200, 400] }, { type: 'footage', name: 'plate' }] });
      h.project.activeItem = c; const l = c.layers[0], was = {};
      for (const n of FOUR) was[n] = JSON.stringify(tg(l, n)._v);
      // Edit > Undo misbehaves: it puts three of the four values back and leaves one
      h.hooks.beforeUndo = () => { h.undoing = true; try { for (const n of FOUR) if (n !== kept) tg(l, n).setValue(JSON.parse(was[n])); } finally { h.undoing = false; } return false; };
      fault(h, 'fit_model', 'apply');
      const r = h.call('fit_model', { layer_id: l.id, rotate_y: 45 });
      for (const n of FOUR) assert.equal(JSON.stringify(tg(l, n)._v) === was[n], n !== kept, 'the model: only ' + kept + ' differs (' + n + ')');
      lost(r, "the anchor, scale, position and Y rotation of layer 'robot'");
    });
  }
});

describe('m2 capture isolation and the fit comp used again (QA round 3, 2 to 4)', () => {
  const LEFT = 'the visibility of 1 layer(s) could not be written back';
  function shot(h, more = []) {
    const c = h.addComp({ name: 'Shot', fps: 24, duration: 5, layers: [{ type: 'footage', name: 'robot' }, { type: 'footage', name: 'shadow' }, { type: 'footage', name: 'plate' }].concat(more) });
    h.project.activeItem = c; return c;
  }
  test('a visibility write that raises nothing and does not take stops the capture: no view is rendered with that layer shown', () => {
    for (const tool of ['capture_views', 'export_frames']) {
      const h = host(); const c = shot(h); const [robot, shadow, plate] = c.layers; const before = snap(h);
      h.ignoreWrite = (o, n, v) => o === shadow && n === 'enabled' && v === false;
      const r = withDir(h, tool, tool === 'capture_views' ? { element_layer_ids: [robot.id], plate_layer_ids: [plate.id], frames: [0] } : { frames: [0], layer_ids: [robot.id] });
      assert.deepEqual([r.ok, r.error.type, r.changed], [false, 'Internal', false], tool); assert.match(r.error.message, /visibility of layer 'shadow'/);
      assert.equal(h.renders.length, tool === 'capture_views' ? 1 : 0, tool + ': only a view that hides nothing was rendered'); assert.equal(snap(h), before); assert.deepEqual(r.stayed, []);
    }
  });
  test('a flag that cannot be written back when a capture stops on a layer is named in the answer', () => {
    const h = host(); const c = shot(h); const [robot, shadow, plate] = c.layers;
    h.ignoreWrite = (o, n, v) => o === shadow && n === 'enabled' && v === false;                // the capture stops on the shadow layer
    h.refuseWrite = (o, n, v) => o === robot && n === 'enabled' && v === true;                  // and the robot cannot be shown again
    const r = withDir(h, 'capture_views', { element_layer_ids: [robot.id], plate_layer_ids: [plate.id], frames: [0] });
    assert.deepEqual([r.ok, r.error.type, r.outcome, r.changed], [false, 'Internal', 'partial', true]); assert.deepEqual(r.stayed, [LEFT]); assert.equal(robot.enabled, false);
  });
  test('a flag that cannot be written back after a view is counted and named, and the frames taken are kept', () => {
    const h = host(); const c = shot(h); const [robot, , plate] = c.layers;
    h.refuseWrite = (o, n, v) => o === plate && n === 'enabled' && v === true;                  // hidden for the element view, the last one
    const r = withDir(h, 'capture_views', { element_layer_ids: [robot.id], plate_layer_ids: [plate.id], frames: [0] });
    assert.deepEqual([r.ok, r.outcome, r.changed], [true, 'partial', true], JSON.stringify(r.error)); assert.deepEqual(r.stayed, [LEFT]);
    assert.equal(plate.enabled, false); assert.equal(r.result.frames.length, 1);
  });
  test('a visibility write that raises when the flags are written back does not keep the lock from being put back', () => {
    for (const tool of ['capture_views', 'export_frames']) {
      const h = host(); const c = shot(h); const [robot, , plate] = c.layers; plate.locked = true;
      h.refuseWrite = (o, n, v) => o === plate && n === 'enabled' && v === true;
      const r = withDir(h, tool, tool === 'capture_views' ? { element_layer_ids: [robot.id], plate_layer_ids: [plate.id], frames: [0] } : { frames: [0], layer_ids: [robot.id] });
      assert.equal(r.outcome, 'partial', tool); assert.deepEqual(r.stayed, [LEFT], tool);
      assert.equal(plate.enabled, false, tool); assert.equal(plate.locked, true, tool + ': the layer is locked again');
    }
  });
  test('after a flag that cannot be written back, no view of the comp as it is is taken: the next frame stops the capture', () => {
    const h = host(); const c = shot(h); const [robot, shadow, plate] = c.layers;
    h.refuseWrite = (o, n, v) => o === shadow && n === 'enabled' && v === true;                 // hidden for the plate view, it cannot be shown again
    const r = withDir(h, 'capture_views', { element_layer_ids: [robot.id], plate_layer_ids: [plate.id], frames: [0, 1] });
    assert.deepEqual([r.ok, r.outcome, r.changed], [true, 'partial', true], JSON.stringify(r.error));
    assert.deepEqual(r.result.frames.map((f) => f.frame), [0], 'the frame whose views were all taken right is kept'); assert.equal(r.result.incomplete, true);
    assert.equal(h.renders.length, 3, 'no composite of frame 1 is rendered with the shadow hidden');
    assert.deepEqual(r.stayed, [LEFT]); assert.equal(shadow.enabled, false);
  });
  test('lights and cameras are left as they are by a capture, hidden ones included', () => {
    const h = host(); const c = shot(h, [{ type: 'light', name: 'Key' }, { type: 'light', name: 'Off', enabled: false }, { type: 'camera', name: 'Cam' }]);
    const [robot, , plate, key, off, cam] = c.layers; const seen = [];
    h.refuseWrite = (o, n) => { if ((o === key || o === off || o === cam) && (n === 'enabled' || n === 'solo' || n === 'locked')) seen.push(o.name + '.' + n); return false; };
    const r = withDir(h, 'capture_views', { element_layer_ids: [robot.id], plate_layer_ids: [plate.id], frames: [0] });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.deepEqual(seen, [], 'no flag of a light or a camera is written');
    assert.deepEqual(h.renders.map((x) => x.visible), [[robot.id, c.layers[1].id, plate.id, key.id, cam.id], [plate.id, key.id, cam.id], [robot.id, key.id, cam.id]]);
  });
  test('capture_views with nothing to hide names no step and leaves none', () => {
    // one layer is both the element and the plate: every view shows the comp as it is
    const h = host(); const c = h.addComp({ name: 'Shot', fps: 24, duration: 5, layers: [{ type: 'footage', name: 'robot' }] });
    h.project.activeItem = c; h.project.dirty = false; const steps = h.history.length, before = snap(h);
    const r = withDir(h, 'capture_views', { element_layer_ids: [c.layers[0].id], plate_layer_ids: [c.layers[0].id], frames: [0] });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.deepEqual([r.undo_name, r.changed], [null, false]); assert.deepEqual(r.stayed, []);
    assert.equal(h.history.length, steps); assert.equal(snap(h), before); assert.equal(h.project.dirty, false);
  });
  test('a fit comp used again: the asset layer covers what the layer reads, whatever points the first asset left it', () => {
    const h = host(); const c = scene(h); const l = c.layers[0];
    const one = h.call('swap_placeholder', { layer_id: l.id, path: asset(h, 'clip.mp4', { width: 1024, height: 1024, duration: 2, fps: 24 }) });
    assert.equal(one.ok, true, JSON.stringify(one.error)); assert.equal(one.result.mode, 'fit_comp');
    const inner = l.source.layers[0]; assert.equal(inner.outPoint, 2, 'the model: a 2 s clip ends at 2 s inside the fit comp');
    const r = h.call('swap_placeholder', { layer_id: l.id, path: asset(h, 'still.png', { width: 1024, height: 1024 }) });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(r.result.fit_comp_id, one.result.fit_comp_id, 'the same fit comp');
    assert.deepEqual([inner.inPoint, inner.outPoint], [0, 5]); assert.equal(r.result.short_by_frames, 0);
  });
});
