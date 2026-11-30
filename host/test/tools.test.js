'use strict';
// m1: the reading tools, called the way the server calls them (a job file in the mailbox) in the fake host.
const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { FakeHost, VERSION } = require('./fakehost.js');

const hosts = [];
function host(opts) { const h = new FakeHost(opts); hosts.push(h); h.run(1); return h; }
afterEach(() => { while (hosts.length) hosts.pop().dispose(); });
function scene(h) {
  const c = h.addComp({ name: 'Main', fps: 24, duration: 5, layers: [
    { type: 'solid', name: 'PH_hero', selected: true, comment: 'scenario:{"schema":"1","assetId":"asset_1","prompt":"a fox"}' },
    { type: 'footage', name: 'plate', locked: true }, { type: 'camera', name: 'Cam' }, { type: 'text', name: 'Title', enabled: false }] });
  h.project.activeItem = c;
  return c;
}
// capture(h, args, extra): an export_frames job with the folder the server would have made
function capture(h, args, extra = {}) {
  const { dirPath, mkdir, ...fields } = extra;
  const j = h.job('export_frames', args, fields);
  const d = dirPath || path.join(h.dir('work'), j.id);
  if (mkdir !== false) fs.mkdirSync(d, { recursive: true });
  j.args.dir = d; h.drop(j); h.run(2);
  return h.result(j.id);
}

describe('m1 scenario_status', () => {
  test('reports the plugin, the project, the comps and the active comp with its layers', () => {
    const h = host(); const c = scene(h); h.addComp({ name: 'Other', parent: h.addFolder('Bin') });
    const r = h.call('scenario_status');
    assert.equal(r.ok, true); assert.equal(r.outcome, null); assert.equal(r.changed, false); assert.equal(r.undo_name, null);
    const s = r.result;
    assert.equal(s.plugin_version, VERSION); assert.equal(s.protocol, 1); assert.equal(s.after_effects_version, '27.0x47');
    assert.deepEqual(s.switches, { agents_may_modify: false, agents_may_switch_renderer: false, available: true });
    assert.match(s.project.token, /^[0-9]{13}-[0-9]+$/); delete s.project.token;
    assert.deepEqual(s.project, { name: null, path: null, unsaved_changes: false, items: h.items.length, bpc: 8, color_engine: 'adobe', working_space: 'sRGB IEC61966-2.1', linearized: false });
    assert.deepEqual(s.comps.map((x) => [x.name, x.folder]), [['Main', ''], ['Other', 'Bin']]);
    assert.equal(s.active_comp.id, c.id); assert.equal(s.active_comp.focused, true); assert.equal(s.active_comp.frames, 120); assert.equal(s.active_comp.renderer, 'classic');
    assert.equal(s.active_comp.has_3d_content, true); assert.equal(s.active_comp.layer_count, 4); assert.equal(s.active_comp.layers_truncated, false);
    assert.deepEqual(s.active_comp.layers.map((l) => [l.name, l.index, l.type, l.enabled, l.locked, l.has_scenario_tag]),
      [['PH_hero', 1, 'solid', true, false, true], ['plate', 2, 'footage', true, true, false], ['Cam', 3, 'camera', true, false, false], ['Title', 4, 'text', false, false, false]]);
    assert.deepEqual(s.selected_layers.map((l) => l.name), ['PH_hero']);
    assert.equal(s.truncated, false);
    assert.equal(h.project.dirty, false); assert.equal(h.history.length, 0); assert.equal(h.suppress, 0);
  });
  test('keeps the last active comp when the Project panel has focus, marked focused: false', () => {
    const h = host(); const c = scene(h); h.run(8);                      // a heartbeat sees the active comp
    h.project.activeItem = h.items.find((i) => i.name === 'plate');
    const s = h.call('scenario_status').result;
    assert.equal(s.active_comp.id, c.id); assert.equal(s.active_comp.focused, false);
    h.items.splice(h.items.indexOf(c), 1);                               // the comp is gone: nothing is invented
    assert.equal(h.call('scenario_status').result.active_comp, null);
  });
  test('comp_id lists the layers of any comp; an id that is not a comp is CompNotFound', () => {
    const h = host(); scene(h); const other = h.addComp({ name: 'Other', layers: [{ name: 'deep' }] });
    const s = h.call('scenario_status', { comp_id: other.id }).result;
    assert.equal(s.comp.id, other.id); assert.deepEqual(s.comp.layers.map((l) => l.name), ['deep']); assert.equal(s.active_comp.name, 'Main');
    const bad = h.call('scenario_status', { comp_id: other.layers[0].source ? 1 : 999999 });
    assert.equal(bad.ok, false); assert.equal(bad.error.type, 'CompNotFound'); assert.equal(bad.outcome, 'not_started');
    assert.equal(h.call('scenario_status', { comp_name: 'Main' }).error.type, 'InvalidParameter');
  });
  test('caps what a large project sends: 200 layers, 256 characters a name', () => {
    const h = host(); const c = h.addComp({ name: 'N'.repeat(400), layers: Array.from({ length: 230 }, (_, i) => ({ name: 'L' + i })) }); h.project.activeItem = c;
    const s = h.call('scenario_status').result;
    assert.equal(s.active_comp.layers.length, 200); assert.equal(s.active_comp.layer_count, 230); assert.equal(s.active_comp.layers_truncated, true);
    assert.equal(s.active_comp.name.length, 256); assert.equal(s.truncated, true);
  });
  test('a selection of more than 200 layers is cut at 200, and the cut is said', () => {
    const h = host(); const c = h.addComp({ name: 'Wide', layers: Array.from({ length: 201 }, (_, i) => ({ name: 'L' + i, selected: true })) }); h.project.activeItem = c;
    const s = h.call('scenario_status').result;
    assert.equal(s.selected_layers.length, 200); assert.equal(s.active_comp.layers_truncated, true); assert.equal(s.truncated, true);
    const few = h.addComp({ name: 'Few', layers: [{ name: 'a', selected: true }] }); h.project.activeItem = few;
    assert.equal(h.call('scenario_status').result.truncated, false);
  });
  test('without an install id the switches are reported unavailable (release build)', () => {
    const h = host({ build: 'release', installId: false }); scene(h);
    assert.deepEqual(h.call('scenario_status').result.switches, { agents_may_modify: false, agents_may_switch_renderer: false, available: false });
  });
  test('reports what the panel told the bridge, and null before it did', () => {
    const h = host(); scene(h);
    assert.equal(h.call('scenario_status').result.signed_in, null);
    h.panel('panel_state', { signed_in: true, project_name: 'My project', uncertain_jobs: 2, panel_version: '0.1.0' });
    const s = h.call('scenario_status').result;
    assert.deepEqual([s.signed_in, s.project_name, s.uncertain_jobs], [true, 'My project', 2]);
  });
});

describe('m1 read_tags', () => {
  test('scope comp: the Scenario layers of the comp, with the form each tag has', () => {
    const h = host(); const c = scene(h); c.add({ name: 'old', comment: 'scenario job=job_5\nasset=asset_5' }); c.add({ name: 'note only', comment: 'scenario:{"modelId":"m"}' });
    const r = h.call('read_tags', {}).result;
    assert.deepEqual(r.layers.map((l) => [l.layer_name, l.form, l.tag.assetId]), [['PH_hero', 'current', 'asset_1'], ['old', 'skills', 'asset_5']]);
    assert.equal(r.layers[0].tag.prompt, 'a fox'); assert.equal(r.layers[0].comp_id, c.id); assert.deepEqual(r.items, []); assert.equal(r.truncated, false);
  });
  test('scope project: every comp and tagged items; comp arguments are refused with it', () => {
    const h = host(); scene(h); h.addComp({ name: 'B', layers: [{ name: 'x', comment: 'scenario:{"jobId":"job_2"}' }] });
    h.addFootage({ name: 'clip.mp4' }).comment = 'scenario:{"assetId":"asset_9"}';
    const r = h.call('read_tags', { scope: 'project' }).result;
    assert.equal(r.layers.length, 2); assert.deepEqual(r.items.map((i) => [i.name, i.tag.assetId]), [['clip.mp4', 'asset_9']]);
    assert.equal(h.call('read_tags', { scope: 'project', comp_name: 'B' }).error.type, 'InvalidParameter');
    h.project.activeItem = null;
    assert.equal(h.call('read_tags', { scope: 'project' }).ok, true, 'no active comp is needed');
    assert.equal(h.call('read_tags', {}).error.type, 'NoActiveComp');
  });
  test('scope project: a long field in one comp does not stop the scan of the next comps', () => {
    const h = host(); h.addComp({ name: 'A', layers: [{ name: 'x', comment: 'scenario:{"assetId":"a1","prompt":"' + 'p'.repeat(600) + '"}' }] });
    h.addComp({ name: 'B', layers: [{ name: 'y', comment: 'scenario:{"assetId":"a2"}' }] });
    const r = h.call('read_tags', { scope: 'project' }).result;
    assert.deepEqual(r.layers.map((l) => l.tag.assetId), ['a1', 'a2']); assert.equal(r.layers[0].tag.prompt.length, 512); assert.equal(r.truncated, true);
  });
  test('stops at 500 tags and says so', () => {
    const h = host(); const c = h.addComp({ layers: Array.from({ length: 510 }, (_, i) => ({ name: 'L' + i, comment: 'scenario:{"assetId":"a' + i + '"}' })) }); h.project.activeItem = c;
    const r = h.call('read_tags', {}).result;
    assert.equal(r.layers.length, 500); assert.equal(r.truncated, true);
  });
});

describe('m1 export_frames', () => {
  test('whole frames: a read, no switch, no undo group, the project untouched', () => {
    const h = host(); const c = scene(h);
    const r = capture(h, { frames: [0, 5, 5] });
    assert.equal(r.ok, true); assert.equal(r.outcome, null); assert.equal(r.changed, false); assert.equal(r.undo_name, null);
    assert.deepEqual(r.result.frames.map((f) => [f.frame, path.basename(f.path)]), [[0, 'frame_00000.png'], [5, 'frame_00005.png']]);
    assert.equal(r.result.incomplete, false); assert.equal(r.result.comp_id, c.id); assert.equal(r.result.png_scale, 1);
    for (const f of r.result.frames) assert.ok(fs.existsSync(f.path));
    assert.equal(h.project.dirty, false); assert.equal(h.history.length, 0); assert.equal(h.undoCalls, 0); assert.equal(h.suppress, 0);
  });
  test('with layers it needs the switch; nothing is rendered without it', () => {
    const h = host(); const c = scene(h);
    const r = capture(h, { frames: [0], layer_ids: [c.layers[0].id] });
    assert.equal(r.error.type, 'SwitchOff'); assert.equal(r.outcome, 'not_started'); assert.equal(c.saved.length, 0); assert.equal(h.history.length, 0);
    const named = capture(h, { frames: [0], layer_names: ['plate'] }, { client: 'person' });
    assert.equal(named.error.type, 'SwitchOff', 'a job cannot claim to be the person');
  });
  test('with layers: each one alone, cameras kept, flags and selection written back, one undo group', () => {
    const h = host(); const c = scene(h); h.switchOn();
    const before = c.layers.map((l) => [l.enabled, l.solo, l.locked, l.selected]);
    const r = capture(h, { frames: [0, 10], layer_ids: [c.layers[0].id, c.layers[1].id, c.layers[0].id] });
    assert.equal(capture(h, { frames: [0], layer_ids: [c.layers[0].id], layer_names: ['plate'] }).error.type, 'InvalidParameter');
    assert.equal(r.ok, true); assert.equal(r.outcome, null); assert.equal(r.changed, false); assert.equal(r.undo_name, 'Scenario agent: Capture'); assert.deepEqual(r.stayed, []);
    const [ph, plate, cam] = c.layers.map((l) => l.id);
    assert.deepEqual(c.saved.map((s) => s.visible), [[ph, cam], [ph, cam], [plate, cam], [plate, cam]]);
    assert.deepEqual(r.result.frames.map((f) => [f.layer_id, path.basename(f.path)]),
      [[ph, 'layer_' + ph + '_frame_00000.png'], [ph, 'layer_' + ph + '_frame_00010.png'], [plate, 'layer_' + plate + '_frame_00000.png'], [plate, 'layer_' + plate + '_frame_00010.png']]);
    assert.deepEqual(c.layers.map((l) => [l.enabled, l.solo, l.locked, l.selected]), before);
    assert.deepEqual(h.history.map((x) => x.name), ['Scenario agent: Capture']); assert.equal(h.undoCalls, 0);
    assert.equal(capture(h, { frames: [0], layer_names: ['plate'] }).result.frames.length, 1);
  });
  test('a failure during a capture writes the flags back and names the step', () => {
    const h = host(); const c = scene(h); h.switchOn();
    const before = c.layers.map((l) => [l.enabled, l.solo, l.locked]);
    h.SCN.faults['export_frames:frame'] = 1;
    const r = capture(h, { frames: [0], layer_ids: [c.layers[0].id] });
    assert.equal(r.ok, false); assert.equal(r.error.type, 'Internal'); assert.equal(r.outcome, 'rolled_back'); assert.equal(r.changed, false);
    assert.equal(r.undo_name, 'Scenario agent: Capture'); assert.deepEqual(c.layers.map((l) => [l.enabled, l.solo, l.locked]), before);
    assert.equal(h.undoCalls, 0, 'the tool restores by itself; Undo is not used for a capture'); assert.equal(h.suppress, 0);
  });
  test('at most 64 renders; the count is named', () => {
    const h = host(); const c = scene(h); h.switchOn();
    const many = capture(h, { frames: Array.from({ length: 65 }, (_, i) => i) });
    assert.equal(many.error.type, 'InvalidParameter'); assert.equal(many.outcome, 'not_started');
    const product = capture(h, { frames: Array.from({ length: 33 }, (_, i) => i), layer_ids: [c.layers[0].id, c.layers[1].id] });
    assert.match(product.error.message, /66 renders/); assert.equal(c.saved.length, 0);
    assert.equal(capture(h, { frames: Array.from({ length: 64 }, (_, i) => i) }).result.frames.length, 64);
  });
  test('stops at stop_at with what it has: incomplete, not an error', () => {
    const h = host(); const c = scene(h); h.frameDelayMs = 1000;
    const r = capture(h, { frames: [0, 1, 2, 3, 4, 5] }, { stop_at: h.now + 3500, expires: h.now + 600000 });
    assert.equal(r.ok, true); assert.equal(r.result.incomplete, true);
    assert.ok(r.result.frames.length >= 2 && r.result.frames.length < 6, String(r.result.frames.length));
    assert.equal(c.saved.length, r.result.frames.length);
  });
  test('a render cut by the time the call has left ends the job incomplete, flags written back', () => {
    const h = host(); const c = scene(h); h.switchOn(); h.frameDelayMs = 20000;
    const before = c.layers.map((l) => l.enabled);
    const r = capture(h, { frames: [0, 1], layer_ids: [c.layers[0].id] }, { stop_at: h.now + 500000, expires: h.now + h.SCN.hardReserveMs + 5000 });
    assert.equal(r.ok, true); assert.equal(r.result.incomplete, true); assert.deepEqual(r.result.frames, []);
    assert.deepEqual(c.layers.map((l) => l.enabled), before);
    assert.ok(r.finished <= r.started + 6500, 'answers before the hard reserve is used up');
    assert.equal(h.SCN.hardReserveMs, 180000, 'the reserve the server keeps for the sheet and the gates');
  });
  test('a frame that takes longer than its own limit is FrameTimeout', () => {
    const h = host(); scene(h); h.frameNever = true;
    const r = capture(h, { frames: [0], frame_limit_ms: 2000 });
    assert.equal(r.error.type, 'FrameTimeout'); assert.equal(r.outcome, 'not_started');
  });
  test('writes only in a folder the server made, and never over a file', () => {
    const h = host(); scene(h);
    assert.equal(capture(h, { frames: [0] }, { dirPath: path.join(h.tmp, 'elsewhere') }).error.type, 'InvalidParameter');
    assert.equal(capture(h, { frames: [0] }, { mkdir: false }).error.type, 'FileNotFound');
    const j = h.job('export_frames', { frames: [0] }); const d = path.join(h.dir('work'), j.id); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'frame_00000.png'), 'mine');
    j.args.dir = d; h.drop(j); h.run(2);
    assert.equal(h.result(j.id).error.type, 'FileExists'); assert.equal(fs.readFileSync(path.join(d, 'frame_00000.png'), 'utf8'), 'mine');
    assert.equal(h.call('export_frames', { frames: [0] }).error.type, 'InvalidParameter', 'dir is required');
    assert.equal(capture(h, { frames: [0], bogus: 1 }).error.type, 'InvalidParameter');
  });
  test('colour facts travel with the frames', () => {
    const h = host(); const c = scene(h); c.renderer = 'ADBE Calder'; h.project.bitsPerChannel = 32; h.project.linearizeWorkingSpace = true;
    const r = capture(h, { frames: [0] }).result;
    assert.deepEqual([r.bpc, r.png_scale, r.linearized, r.renderer, r.quantized], [32, 0.1, true, 'advanced', true]);
  });
});
