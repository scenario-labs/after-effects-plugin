'use strict';
// m3: the panel's own calls (target, hold, capture, place, find_tag), called the way the panel calls them: through
// panelCall, never through the mailbox. "Tested offline": the fake host models After Effects.
const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { FakeHost, signed, HOST_DIR, VERSION } = require('./fakehost.js');

const TAG = { schema: '1', assetId: 'asset_abc123456', jobId: 'job_1', modelId: 'model_x', modelName: 'Flux', kind: 'image', createdAt: '2026-11-26T10:00:00Z',
  cuQuoted: 12, cuCharged: '12', parameters: { seed: 7 }, origin: 'agent:someone', pluginVersion: '9.9.9', prompt: 'a red fox' };
const hosts = [];
function host(opts = {}) { const h = new FakeHost(opts); hosts.push(h); h.run(1); return h; }
afterEach(() => { while (hosts.length) hosts.pop().dispose(); });
function asset(h, name, d) { const p = path.join(h.tmp, name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, signed(name, d)); return p; }
function undo(h) { vm.runInContext('app.executeCommand(16)', h.context); }
function tagOf(comment) { const line = String(comment).split('\n').filter((l) => l.indexOf('scenario:') === 0).pop(); return line ? JSON.parse(line.slice(9)) : null; }
function tg(l, name) { return l.property('ADBE Transform Group').property(name); }
function snap(h) {
  return JSON.stringify(h.items.map((it) => ({ id: it.id, name: it.name, comment: it.comment, folder: it.parentFolder ? it.parentFolder.name : null,
    layers: it.layers ? it.layers.map((l) => ({ id: l.id, name: l.name, comment: l.comment, enabled: l.enabled, solo: l.solo, locked: l.locked, selected: l.selected,
      source: l.source ? l.source.id : null, inPoint: l.inPoint, outPoint: l.outPoint, startTime: l.startTime,
      props: l._groups.map((g) => g._c.map((p) => ('_v' in p ? [p.matchName, p._v, p._keys, p._expr] : [p.matchName, p._c.length]))) })) : undefined })));
}
// scene: a 1920x1080 comp, 5 s. On top a placeholder the size of the frame; under it a 4K plate shown at half size from 1 s to 3 s.
function scene(h, o = {}) {
  const c = h.addComp(Object.assign({ name: 'Main', fps: 24, duration: 5, layers: [
    { type: 'placeholder', name: 'PH_hero', nameFromSource: true, comment: 'keep this note' },
    { type: 'footage', name: 'plate', width: 3840, height: 2160, inPoint: 1, outPoint: 3 }] }, o));
  tg(c.layers[1], 'ADBE Scale')._v = [50, 50, 100];
  h.project.activeItem = c;
  h.project.dirty = false; h.history.length = 0;
  return c;
}
function select(c, ...layers) { for (const l of c.layers) l.selected = layers.includes(l); }
function workDir(h, leaf = '1795000000000-0000beef') { const d = path.join(h.dir('work'), leaf); fs.mkdirSync(d, { recursive: true }); return d; }
function place(h, c, l, more = {}) {
  const held = l === undefined ? null : h.panel('hold', { comp_id: c.id, layer_id: l ? l.id : null });
  return h.panel('place', Object.assign({ token: held ? held.result.token : null, project_path: null, comp_id: c.id, layer_id: l ? l.id : null, mode: 'above', kind: 'image',
    path: asset(h, 'result.png', { width: 1920, height: 1080 }), alpha_lift: false, fps: null, tag: TAG }, more));
}

describe('m3 target', () => {
  test('no comp, then the active comp and its one selected layer', () => {
    const h = host();
    assert.deepEqual(h.panel('target').result, { project: { saved: false, path: null, name: null }, comp: null, selected: 0, layer: null });
    const c = scene(h, { workAreaStart: 1, workAreaDuration: 2 }); select(c, c.layers[0]);
    const r = h.panel('target');
    assert.equal(r.ok, true); assert.equal(r.outcome, null); assert.equal(r.changed, false); assert.equal(r.undo_name, null);
    assert.deepEqual(r.result.comp, { id: c.id, name: 'Main', width: 1920, height: 1080, fps: 24, work_start: 1, work_end: 3 });
    assert.equal(r.result.selected, 1);
    assert.deepEqual(r.result.layer, { id: c.layers[0].id, name: 'PH_hero', type: 'placeholder', placeholder: true, source_name: 'PH_hero', source_users: 1, width: 1920, height: 1080,
      in_s: 0, out_s: 5, covers_frame: true, guide: false, hidden: false, zero_opacity: false, track_matte: false });
    assert.equal(h.project.dirty, false, 'reading the target leaves the project as it was'); assert.equal(h.history.length, 0);
  });
  test('the size is the size on screen; a layer that leaves part of the frame bare does not cover it', () => {
    const h = host(); const c = scene(h); const plate = c.layers[1]; select(c, plate);
    let l = h.panel('target').result.layer;
    assert.deepEqual([l.type, l.placeholder, l.width, l.height, l.in_s, l.out_s, l.covers_frame], ['footage', false, 1920, 1080, 1, 3, true]);
    tg(plate, 'ADBE Scale')._v = [25, 25, 100];
    l = h.panel('target').result.layer;
    assert.deepEqual([l.width, l.height, l.covers_frame], [960, 540, false]);
    tg(plate, 'ADBE Scale')._v = [50, 50, 100]; tg(plate, 'ADBE Rotate Z')._v = 10;
    assert.equal(h.panel('target').result.layer.covers_frame, false, 'a rotated layer is not said to cover the frame');
  });
  test('several layers selected give no layer; the last active comp is kept while the Project panel has focus', () => {
    const h = host(); const c = scene(h); select(c, c.layers[0], c.layers[1]);
    let r = h.panel('target').result;
    assert.equal(r.selected, 2); assert.equal(r.layer, null);
    select(c, c.layers[1]); h.project.activeItem = null;
    r = h.panel('target').result;
    assert.equal(r.comp.id, c.id); assert.equal(r.layer.name, 'plate');
    c.remove();
    assert.equal(h.panel('target').result.comp, null);
  });
  test('what cannot show an image is named by its type; a layer that will not show is flagged', () => {
    const h = host();
    const c = h.addComp({ name: 'Main', layers: [{ type: 'text', name: 'title' }, { type: 'solid', name: 'n', nullLayer: true }, { type: 'solid', name: 'BG', guide: true, enabled: false, isTrackMatte: true },
      { type: 'footage', name: 'PH_shot' }, { type: 'camera', name: 'cam' }] });
    h.project.activeItem = c; h.project.file = { fsName: '/Users/x/shot.aep', displayName: 'shot.aep' };
    const row = (i) => { select(c, c.layers[i]); return h.panel('target').result.layer; };
    assert.deepEqual([row(0).type, row(0).placeholder, row(0).source_name], ['text', false, null]);
    assert.deepEqual([row(1).type, row(1).placeholder], ['null', false]);
    tg(c.layers[2], 'ADBE Opacity')._v = 0;
    assert.deepEqual([row(2).type, row(2).placeholder, row(2).guide, row(2).hidden, row(2).zero_opacity, row(2).track_matte], ['solid', true, true, true, true, true]);
    assert.deepEqual([row(3).type, row(3).placeholder], ['footage', true]);
    assert.equal(row(4).type, 'camera');
    assert.deepEqual(h.panel('target').result.project, { saved: true, path: '/Users/x/shot.aep', name: 'shot.aep' });
  });
  test('the number of layers that show a source is read in the comps After Effects lists for it', () => {
    const h = host(); const c = scene(h); const ph = c.layers[0].source;
    const other = h.addComp({ name: 'Other', layers: [{ source: ph, name: 'again' }, { source: ph, name: 'and again' }] });
    for (let i = 0; i < 30; i++) h.addComp({ name: 'Unrelated ' + i, layers: [{ type: 'solid', name: 's' }] });
    select(c, c.layers[0]); h.usedInReads = 0;
    assert.equal(h.panel('target').result.layer.source_users, 3); assert.equal(h.usedInReads, 1); assert.ok(other.id > 0);
  });
});

describe('m3 place', () => {
  test('above: a new layer right over the target, on the same part of the screen, for the same time, one step', () => {
    const h = host(); const c = scene(h); const plate = c.layers[1]; select(c, plate); const before = snap(h);
    const r = place(h, c, plate);
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(r.outcome, 'committed'); assert.equal(r.undo_name, 'Scenario: Place image');
    assert.equal(r.result.undo_name, 'Scenario: Place image'); assert.equal(r.result.comp_id, c.id); assert.equal(r.result.comp_name, 'Main'); assert.equal(r.result.mode, 'above');
    const x = c.layers.find((l) => l.id === r.result.layer_id);
    assert.equal(c.layers.indexOf(x), c.layers.indexOf(plate) - 1, 'right above the target');
    assert.deepEqual([x.startTime, x.inPoint, x.outPoint], [1, 1, 3]);
    assert.deepEqual(tg(x, 'ADBE Anchor Point')._v, [960, 540, 0]); assert.deepEqual(tg(x, 'ADBE Scale')._v, [100, 100, 100]); assert.deepEqual(tg(x, 'ADBE Position')._v, [960, 540, 0]);
    assert.deepEqual(tagOf(x.comment), { schema: '1', assetId: 'asset_abc123456', jobId: 'job_1', modelId: 'model_x', modelName: 'Flux', prompt: 'a red fox', parameters: { seed: 7 },
      cuQuoted: '12', cuCharged: '12', createdAt: '2026-11-26T10:00:00Z', kind: 'image', origin: 'person', pluginVersion: VERSION });
    assert.deepEqual(c.layers.filter((l) => l.selected).map((l) => l.id), [plate.id], 'the selection is the person\'s');
    assert.deepEqual(r.result.warnings.map((w) => w.code), []);
    assert.equal(h.history.length, 1); assert.equal(h.history[0].name, 'Scenario: Place image');
    undo(h); assert.equal(snap(h), before, 'one Edit > Undo takes the whole placement back');
  });
  test('above: an off-center anchor, a parent, a 3D layer and separated position are carried without computing a matrix', () => {
    const h = host(); const c = scene(h); const plate = c.layers[1], parent = c.layers[0]; plate.parent = parent; plate.threeDLayer = true;
    tg(plate, 'ADBE Anchor Point')._v = [0, 2160, 10]; tg(plate, 'ADBE Scale')._v = [50, 25, 100]; tg(plate, 'ADBE Rotate Z')._v = 30; tg(plate, 'ADBE Rotate X')._v = 5;
    tg(plate, 'ADBE Orientation')._v = [0, 90, 0]; tg(plate, 'ADBE Position').dimensionsSeparated = true;
    tg(plate, 'ADBE Position_0')._v = 100; tg(plate, 'ADBE Position_1')._v = 200; tg(plate, 'ADBE Position_2')._v = 300;
    const r = place(h, c, plate, { path: asset(h, 'small.png', { width: 960, height: 540 }) });
    assert.equal(r.ok, true, JSON.stringify(r.error));
    const x = c.layers.find((l) => l.id === r.result.layer_id);
    // k = 4: the point of the new picture that sits where the plate's anchor sits, and four times the scale
    assert.deepEqual(tg(x, 'ADBE Anchor Point')._v, [0, 540, 2.5]); assert.deepEqual(tg(x, 'ADBE Scale')._v, [200, 100, 100]);
    assert.deepEqual(tg(x, 'ADBE Position')._v, [100, 200, 300]); assert.equal(tg(x, 'ADBE Rotate Z')._v, 30); assert.equal(tg(x, 'ADBE Rotate X')._v, 5);
    assert.deepEqual(tg(x, 'ADBE Orientation')._v, [0, 90, 0]); assert.equal(x.threeDLayer, true); assert.equal(x.parent, parent);
  });
  test('above: a target that moves is matched at the playhead and the answer says so; other proportions are said too', () => {
    const h = host();
    const c = h.addComp({ name: 'Main', layers: [{ type: 'footage', name: 'plate', keys: { 'ADBE Position': [[0, [100, 100, 0]], [2, [500, 500, 0]]] } }] });
    h.project.activeItem = c;
    const r = place(h, c, c.layers[0], { path: asset(h, 'square.png', { width: 1024, height: 1024 }) });
    assert.equal(r.ok, true, JSON.stringify(r.error));
    assert.deepEqual(r.result.warnings.map((w) => w.code), ['matched_at_playhead', 'aspect_differs']);
    assert.match(r.result.warnings[0].message, /^Layer 'plate' moves over time: the result matches it at the playhead only\.$/);
    const x = c.layers[0];
    assert.equal(tg(x, 'ADBE Position').numKeys, 0); assert.deepEqual(tg(x, 'ADBE Scale')._v, [187.5, 187.5, 100]);
  });
  test('replace: the placeholder layer keeps its place and shows the result, under the step "Scenario: Replace placeholder"', () => {
    const h = host(); const c = scene(h); const ph = c.layers[0], was = ph.source; select(c, ph); const before = snap(h);
    const r = place(h, c, ph, { mode: 'replace' });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(r.undo_name, 'Scenario: Replace placeholder'); assert.equal(r.result.layer_id, ph.id);
    assert.notEqual(ph.source, was); assert.equal(c.layers.length, 2);
    const t = tagOf(ph.comment); assert.equal(t.assetId, 'asset_abc123456'); assert.equal(t.origin, 'person'); assert.equal(ph.comment.split('\n')[0], 'keep this note');
    assert.equal(h.history[h.history.length - 1].name, 'Scenario: Replace placeholder');
    undo(h); assert.equal(snap(h), before, 'one Edit > Undo takes the swap back');
  });
  test('new: over the work area, filling the frame', () => {
    const h = host(); const c = scene(h, { workAreaStart: 1, workAreaDuration: 2 });
    const r = place(h, c, null, { mode: 'new', path: asset(h, 'half.png', { width: 960, height: 540 }) });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(r.undo_name, 'Scenario: Place image');
    const x = c.layers[0]; assert.equal(x.id, r.result.layer_id);
    assert.deepEqual([x.startTime, x.inPoint, x.outPoint], [1, 1, 3]); assert.deepEqual(tg(x, 'ADBE Scale')._v.slice(0, 2), [200, 200]);
  });
  test('a video is conformed to the frame rate the probe read, and an alpha just under full is lifted', () => {
    const h = host(); const c = scene(h);
    let r = place(h, c, null, { mode: 'new', kind: 'video', fps: 24, path: asset(h, 'clip.mp4', { width: 1920, height: 1080, duration: 4, fps: 23.976 }), tag: Object.assign({}, TAG, { kind: 'video' }) });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(r.undo_name, 'Scenario: Place video');
    assert.equal(h.items.find((it) => it.id === r.result.item_id).frameRate, 24);
    assert.match(r.result.changes.join(' '), /conformed to 24 fps/);
    r = place(h, c, null, { mode: 'new', alpha_lift: true, path: asset(h, 'cut.png', { width: 1920, height: 1080, alpha: true }) });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.deepEqual(r.result.warnings.map((w) => w.code), ['alpha_lifted']);
  });
  test('same session: the comp held at the click is used whatever the project\'s path became', () => {
    const h = host(); const c = scene(h); const plate = c.layers[1];
    const held = h.panel('hold', { comp_id: c.id, layer_id: plate.id }).result.token;
    h.project.file = { fsName: '/Users/x/saved-later.aep', displayName: 'saved-later.aep' };
    const r = h.panel('place', { token: held, project_path: null, comp_id: c.id, layer_id: plate.id, mode: 'above', kind: 'image', path: asset(h, 'r.png', { width: 1920, height: 1080 }), tag: TAG });
    assert.equal(r.ok, true, JSON.stringify(r.error));
  });
  test('another project open: nothing is placed; after a restart the path decides', () => {
    const h = host(); const c = scene(h); const plate = c.layers[1];
    const held = h.panel('hold', { comp_id: c.id, layer_id: plate.id }).result.token;
    const args = { token: held, project_path: '/Users/x/shot.aep', comp_id: c.id, layer_id: plate.id, mode: 'above', kind: 'image', path: asset(h, 'r.png', { width: 1920, height: 1080 }), tag: TAG };
    c._dead = true;                                         // another project was opened: the held comp is no longer valid
    h.project.dirty = false; h.history.length = 0; const before = snap(h);
    let r = h.panel('place', args);
    assert.equal(r.ok, false); assert.equal(r.error.type, 'ProjectNotOpen'); assert.equal(r.outcome, 'not_started'); assert.equal(r.changed, false);
    h.project.file = { fsName: '/Users/x/other.aep', displayName: 'other.aep' };
    assert.equal(h.panel('place', args).error.type, 'ProjectNotOpen');
    // a held comp from a project that was never saved: another project opened since cannot be told from a deleted comp
    assert.equal(h.panel('place', Object.assign({}, args, { project_path: null })).error.type, 'CompGone', 'the held comp is not in the open project');
    assert.equal(snap(h), before); assert.equal(h.history.length, 0); assert.equal(h.project.dirty, false); assert.deepEqual(h.imports, []);
    h.project.file = { fsName: '/Users/x/shot.aep', displayName: 'shot.aep' };      // the same project, closed and opened again
    r = h.panel('place', Object.assign({}, args, { token: 'h-from-before-the-restart' }));
    assert.equal(r.ok, true, JSON.stringify(r.error));
  });
  test('the comp or the layer is gone: named, and nothing is placed', () => {
    const h = host(); const c = scene(h); const plate = c.layers[1], ph = c.layers[0];
    h.project.file = { fsName: '/Users/x/shot.aep', displayName: 'shot.aep' };
    const held = h.panel('hold', { comp_id: c.id, layer_id: plate.id }).result.token;
    const args = { token: held, project_path: '/Users/x/shot.aep', comp_id: c.id, layer_id: plate.id, mode: 'above', kind: 'image', path: asset(h, 'r.png', { width: 1920, height: 1080 }), tag: TAG };
    plate.remove(); h.history.length = 0;
    let r = h.panel('place', args);
    assert.equal(r.error.type, 'LayerGone'); assert.equal(r.error.message, 'The layer this result was made for is gone.'); assert.equal(r.outcome, 'not_started');
    assert.equal(h.panel('place', Object.assign({}, args, { layer_id: null })).error.type, 'LayerGone', 'above needs its layer');
    assert.equal(h.panel('place', Object.assign({}, args, { mode: 'new', layer_id: null })).ok, true, 'a new layer needs only the comp');
    c._dead = true; h.items.splice(h.items.indexOf(c), 1);
    r = h.panel('place', Object.assign({}, args, { layer_id: ph.id }));
    assert.equal(r.error.type, 'CompGone');
    assert.equal(h.panel('hold', { comp_id: c.id }).error.type, 'CompGone');
  });
  test('hold of a deleted layer answers LayerGone, and no token is given', () => {
    const h = host(); const c = scene(h); const plate = c.layers[1];
    assert.equal(h.panel('hold', { comp_id: c.id, layer_id: plate.id }).ok, true, 'held while the layer is there');
    plate.remove(); h.project.dirty = false; h.history.length = 0; const before = snap(h);
    const r = h.panel('hold', { comp_id: c.id, layer_id: plate.id });
    assert.equal(r.ok, false); assert.equal(r.error.type, 'LayerGone'); assert.equal(r.result, undefined);
    assert.equal(snap(h), before); assert.equal(h.history.length, 0);
    assert.equal(h.panel('hold', { comp_id: c.id, layer_id: 99999 }).error.type, 'LayerGone', 'a layer id the comp never had');
  });
  test('a placement during which the selection and the time of the comp change gets both put back, inside the import and after it', () => {
    for (const when of ['import', 'arrange']) {
      const h = host(); const c = scene(h, { time: 2 }); const ph = c.layers[0], plate = c.layers[1]; select(c, plate);
      const other = h.addComp({ name: 'Other', layers: [{ type: 'solid', name: 's' }] });
      const meddle = () => { select(c, ph); c.time = 4; h.project.activeItem = other; };
      if (when === 'import') h.hooks.beforeImport = meddle; else h.hooks.afterMove = meddle;
      const r = place(h, c, plate);
      assert.equal(r.ok, true, when + ': ' + JSON.stringify(r.error));
      assert.deepEqual(c.layers.filter((l) => l.selected).map((l) => l.id), [plate.id], when + ': the selection is the person\'s');
      assert.equal(c.time, 2, when + ': the time is put back');
      assert.equal(h.history.length, 1, when + ': one step');
    }
  });
  test('a held comp deleted in an unsaved project: the answer is that the comp is gone, not that the project is not open', () => {
    const h = host(); const c = scene(h); const plate = c.layers[1];
    const held = h.panel('hold', { comp_id: c.id, layer_id: plate.id }).result.token;
    c.remove(); c._dead = true;                           // a removed item is no longer valid [as isValid reports it]
    h.project.dirty = false; h.history.length = 0; const before = snap(h);
    const r = h.panel('place', { token: held, comp_id: c.id, layer_id: plate.id, mode: 'above', kind: 'image', path: asset(h, 'r.png', { width: 1920, height: 1080 }), tag: TAG });
    assert.equal(r.ok, false); assert.equal(r.error.type, 'CompGone'); assert.equal(r.outcome, 'not_started');
    assert.equal(snap(h), before); assert.deepEqual(h.imports, []);
  });
  test('a held comp that stays valid after another project opens is not placed in the other project: CompGone unsaved, ProjectNotOpen saved (P2)', () => {
    for (const saved of [false, true]) {
      const h = host(); const c = scene(h); const plate = c.layers[1]; const id = c.id;
      if (saved) h.project.file = { fsName: '/Users/x/A.aep', displayName: 'A.aep' };
      const held = h.panel('hold', { comp_id: id, layer_id: plate.id }).result.token;
      h.otherProject(id, { stillValid: true });              // isValid goes on answering true for A's objects
      const b = h.addComp({ name: 'B-main', fps: 24, duration: 5, layers: [{ type: 'footage', name: 'plate', width: 1920, height: 1080 }] });
      h.project.activeItem = b; assert.equal(b.id, id, 'the other project numbers its comp with the same id');
      if (saved) h.project.file = { fsName: '/Users/x/B.aep', displayName: 'B.aep' };
      h.project.dirty = false; h.history.length = 0; const before = snap(h);
      const r = h.panel('place', { token: held, project_path: saved ? '/Users/x/A.aep' : null, comp_id: id, layer_id: plate.id, mode: 'above', kind: 'image',
        path: asset(h, 'r.png', { width: 1920, height: 1080 }), tag: TAG });
      assert.equal(r.ok, false, (saved ? 'saved' : 'unsaved') + ': ' + JSON.stringify(r));
      assert.equal(r.error.type, saved ? 'ProjectNotOpen' : 'CompGone'); assert.equal(r.outcome, 'not_started');
      assert.deepEqual(h.imports, [], 'nothing imported'); assert.equal(b.layers.length, 1, 'no new layer in the other project');
      assert.equal(snap(h), before); assert.equal(h.project.dirty, false);
    }
  });
  test('the bridge keeps the tokens of the last 256 holds', () => {
    const h = host(); const c = scene(h); const plate = c.layers[1];
    const first = h.panel('hold', { comp_id: c.id, layer_id: plate.id }).result.token;
    for (let i = 0; i < 255; i++) h.panel('hold', { comp_id: c.id, layer_id: plate.id });
    h.project.file = { fsName: '/Users/x/saved-later.aep', displayName: 'saved-later.aep' };
    const args = { token: first, project_path: null, comp_id: c.id, layer_id: plate.id, mode: 'above', kind: 'image', path: asset(h, 'r.png', { width: 1920, height: 1080 }), tag: TAG };
    assert.equal(h.panel('place', args).ok, true, 'the 256th newest token still holds its comp');
  });
  test('Place here: a new layer in the active comp, whatever the click was made on; with no comp it asks for one', () => {
    const h = host(); const c = scene(h); const other = h.addComp({ name: 'Other', layers: [{ type: 'solid', name: 's' }] });
    h.project.activeItem = other;
    const r = h.panel('place', { token: 'gone', project_path: '/Users/x/elsewhere.aep', comp_id: c.id, layer_id: c.layers[1].id, mode: 'replace', here: true, kind: 'image',
      path: asset(h, 'r.png', { width: 1920, height: 1080 }), tag: TAG });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(r.result.comp_id, other.id); assert.equal(r.result.mode, 'new'); assert.equal(other.layers.length, 2); assert.equal(c.layers.length, 2);
    other.remove(); c.remove(); h.project.activeItem = null;
    const no = h.panel('place', { mode: 'new', here: true, kind: 'image', path: asset(h, 'r2.png', { width: 1920, height: 1080 }), tag: TAG });
    assert.equal(no.error.type, 'NoActiveComp'); assert.equal(no.error.message, 'Click a comp first.');
  });
  test('a failure after the import takes everything back: the project is as it was', () => {
    const h = host(); const c = scene(h); const plate = c.layers[1]; select(c, plate); const before = snap(h);
    h.SCN.faults['place:arrange'] = 1;
    const r = place(h, c, plate);
    assert.equal(r.ok, false); assert.equal(r.outcome, 'rolled_back'); assert.equal(r.changed, false); assert.deepEqual(r.stayed, []);
    assert.equal(snap(h), before); assert.equal(h.history.length, 0);
    const locked = c.layers[0]; locked.locked = true;
    const again = place(h, c, locked, { mode: 'replace' });
    assert.equal(again.ok, true, JSON.stringify(again.error)); assert.equal(locked.locked, true, 'the lock is put back');
  });
  test('a file that is not what the panel says is refused before anything changes', () => {
    const h = host(); const c = scene(h); const before = snap(h);
    for (const [name, kind] of [['evil.jsx', 'image'], ['shot.aep', 'image'], ['clip.mp4', 'image'], ['pic.png', 'video']]) {
      const r = place(h, c, null, { mode: 'new', kind, path: asset(h, name, { width: 10, height: 10 }) });
      assert.equal(r.ok, false, name); assert.equal(r.outcome, 'not_started', name);
    }
    assert.equal(place(h, c, null, { mode: 'new', path: path.join(h.tmp, 'missing.png') }).error.type, 'FileNotFound');
    assert.equal(snap(h), before); assert.deepEqual(h.imports, []);
  });
  test('arguments are checked against the panel schema', () => {
    const h = host(); const c = scene(h);
    const base = { mode: 'new', kind: 'image', comp_id: c.id, project_path: null, path: asset(h, 'r.png', { width: 1920, height: 1080 }), tag: TAG };
    for (const bad of [{ kind: 'audio' }, { mode: 'under' }, { tag: {} }, { tag: Object.assign({}, TAG, { extra: 1 }) }, { path: undefined }, { script: 'x' }, { comp_id: 'x' }, { fps: 0 }]) {
      const r = h.panel('place', Object.assign({}, base, bad));
      assert.equal(r.ok, false, JSON.stringify(bad)); assert.equal(r.error.type, 'InvalidParameter', JSON.stringify(bad));
    }
    assert.deepEqual(h.imports, []);
  });
});

describe('m3 capture', () => {
  test('behind: the comp at the playhead with the target layer hidden, then shown again', () => {
    const h = host(); const c = scene(h, { time: 2 }); const ph = c.layers[0], plate = c.layers[1]; select(c, ph); const d = workDir(h); const before = snap(h);
    const r = h.panel('capture', { comp_id: c.id, layer_id: ph.id, view: 'behind', dir: d });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(r.undo_name, 'Scenario: Capture');
    assert.equal(r.result.path, path.join(d, 'capture.png')); assert.ok(fs.existsSync(r.result.path));
    assert.deepEqual([r.result.width, r.result.height, r.result.frame, r.result.bpc, r.result.linearized, r.result.color_engine, r.result.quantized, r.result.view], [1920, 1080, 48, 8, false, 'adobe', false, 'behind']);
    assert.deepEqual(h.renders[h.renders.length - 1].visible, [plate.id]);
    assert.equal(snap(h), before, 'the layer is shown again and the selection is the person\'s');
  });
  test('alone: the target layer alone, a hidden and locked one included; every flag is written back', () => {
    const h = host(); const c = scene(h); const ph = c.layers[0], plate = c.layers[1]; plate.enabled = false; plate.locked = true; ph.solo = true; const d = workDir(h); const before = snap(h);
    const r = h.panel('capture', { comp_id: c.id, layer_id: plate.id, view: 'alone', dir: d });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.deepEqual(h.renders[h.renders.length - 1].visible, [plate.id]);
    assert.equal(snap(h), before);
  });
  test('behind a locked layer: the layer is unlocked, hidden for the frame, then shown and locked again', () => {
    const h = host(); const c = scene(h); const ph = c.layers[0], plate = c.layers[1]; ph.locked = true; const d = workDir(h); const before = snap(h);
    assert.throws(() => { ph.enabled = false; }, /locked/, 'the fake refuses to hide a locked layer, as After Effects does');
    const r = h.panel('capture', { comp_id: c.id, layer_id: ph.id, view: 'behind', dir: d });
    assert.equal(r.ok, true, JSON.stringify(r.error));
    assert.deepEqual(h.renders[h.renders.length - 1].visible, [plate.id]);
    assert.equal(ph.locked, true); assert.equal(ph.enabled, true);
    assert.equal(snap(h), before);
  });
  test('a layer After Effects does not let the panel hide or show: no frame is taken, and the project is as it was', () => {
    for (const view of ['behind', 'alone']) {
      const h = host(); const c = scene(h); const ph = c.layers[0], plate = c.layers[1]; const d = workDir(h); const before = snap(h);
      // behind: the target cannot be hidden. alone: the other layer cannot be hidden.
      const stuck = view === 'behind' ? ph : plate; stuck.locked = true; const locked = snap(h);
      h.refuseWrite = (o, n, v) => o === stuck && n === 'enabled' && v === false;
      const r = h.panel('capture', { comp_id: c.id, layer_id: ph.id, view, dir: d });
      assert.equal(r.ok, false, view); assert.equal(r.error.type, 'Internal'); assert.match(r.error.message, new RegExp("visibility of layer '" + stuck.name + "'"));
      assert.equal(h.renders.length, 0, view); assert.equal(fs.existsSync(path.join(d, 'capture.png')), false); assert.equal(snap(h), locked, view); assert.deepEqual(r.stayed, []);
      assert.notEqual(before, null);
    }
  });
  test('a capture that fails at the frame shows the layer again and locks it again', () => {
    for (const view of ['behind', 'alone']) {
      const h = host(); const c = scene(h); const ph = c.layers[0]; ph.locked = true; const d = workDir(h); const before = snap(h);
      h.SCN.faults['capture:frame'] = 1;
      const r = h.panel('capture', { comp_id: c.id, layer_id: ph.id, view, dir: d });
      assert.equal(r.ok, false, view); assert.match(r.error.message, /Fault point capture:frame/); assert.equal(h.renders.length, 0, view);
      assert.equal(snap(h), before, view); assert.deepEqual(r.stayed, [], view);
    }
  });
  test('behind: a layer that cannot be shown again is still locked again, and is named', () => {
    const h = host(); const c = scene(h); const ph = c.layers[0]; ph.locked = true; const d = workDir(h);
    h.refuseWrite = (o, n, v) => o === ph && n === 'enabled' && v === true;
    const r = h.panel('capture', { comp_id: c.id, layer_id: ph.id, view: 'behind', dir: d });
    assert.equal(r.outcome, 'partial'); assert.deepEqual(r.stayed, ['the visibility of 1 layer(s) could not be written back']);
    assert.equal(ph.enabled, false); assert.equal(ph.locked, true);
  });
  test('with no layer the comp is captured as it is and no step is opened', () => {
    const h = host(); const c = scene(h); const d = workDir(h);
    const r = h.panel('capture', { comp_id: c.id, layer_id: null, view: 'behind', dir: d });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(r.undo_name, null); assert.equal(r.changed, false); assert.equal(h.history.length, 0);
    assert.deepEqual(h.renders[h.renders.length - 1].visible, c.layers.map((l) => l.id));
    assert.equal(h.panel('capture', { comp_id: c.id, view: 'alone', dir: workDir(h, '1795000000001-0000beef') }).error.type, 'InvalidParameter');
  });
  test('a capture with no layer calls beginUndoGroup zero times, empty groups included; with a layer it opens one, Scenario: Capture', () => {
    const h = host(); const c = scene(h); const ph = c.layers[0];
    const start = h.undoGroups.length;
    const r = h.panel('capture', { comp_id: c.id, layer_id: null, view: 'behind', dir: workDir(h) });
    assert.equal(r.ok, true, JSON.stringify(r.error));
    assert.deepEqual(h.undoGroups.slice(start), [], 'no group was opened, not even an empty one');
    const r2 = h.panel('capture', { comp_id: c.id, layer_id: ph.id, view: 'behind', dir: workDir(h, '1795000000003-0000beef') });
    assert.equal(r2.ok, true, JSON.stringify(r2.error));
    assert.deepEqual(h.undoGroups.slice(start), ['Scenario: Capture']);
  });
  test('it writes only in a folder of the plugin\'s work folder, and never over a file', () => {
    const h = host(); const c = scene(h); const d = workDir(h);
    const outside = path.join(h.tmp, 'elsewhere'); fs.mkdirSync(outside);
    assert.equal(h.panel('capture', { comp_id: c.id, view: 'behind', dir: outside }).error.type, 'InvalidParameter');
    assert.equal(h.panel('capture', { comp_id: c.id, view: 'behind', dir: path.join(h.dir('work'), '1795000000009-0000beef') }).error.type, 'FileNotFound');
    fs.writeFileSync(path.join(d, 'capture.png'), 'x');
    assert.equal(h.panel('capture', { comp_id: c.id, view: 'behind', dir: d }).error.type, 'FileExists');
    assert.equal(fs.readFileSync(path.join(d, 'capture.png'), 'utf8'), 'x'); assert.equal(h.renders.length, 0);
  });
  test('a frame that never comes: the layer is shown again and the error says so', () => {
    const h = host(); const c = scene(h); const ph = c.layers[0]; const d = workDir(h); h.frameNever = true; const before = snap(h);
    const r = h.panel('capture', { comp_id: c.id, layer_id: ph.id, view: 'behind', dir: d });
    assert.equal(r.ok, false); assert.equal(r.error.type, 'FrameTimeout'); assert.equal(snap(h), before); assert.deepEqual(r.stayed, []);
  });
  test('a comp or a layer that is gone is named', () => {
    const h = host(); const c = scene(h); const d = workDir(h);
    assert.equal(h.panel('capture', { comp_id: c.id, layer_id: 99999, view: 'behind', dir: d }).error.type, 'LayerGone');
    assert.equal(h.panel('capture', { comp_id: 99999, view: 'behind', dir: d }).error.type, 'CompGone');
  });
});

describe('round 2: steps that are named exist, and the remembered comp belongs to the open project', () => {
  test('a capture that had nothing to write names no step and leaves none', () => {
    const h = host(); const c = scene(h); const ph = c.layers[0], plate = c.layers[1]; plate.enabled = false; h.history.length = 0; const d = workDir(h);
    // the placeholder alone, when it already is the only layer shown: no flag is written
    const r = h.panel('capture', { comp_id: c.id, layer_id: ph.id, view: 'alone', dir: d });
    assert.equal(r.ok, true, JSON.stringify(r.error)); assert.equal(r.undo_name, null); assert.equal(h.history.length, 0);
    // behind a layer that is already hidden: the same
    const r2 = h.panel('capture', { comp_id: c.id, layer_id: plate.id, view: 'behind', dir: workDir(h, '1795000000002-0000beef') });
    assert.equal(r2.ok, true, JSON.stringify(r2.error)); assert.equal(r2.undo_name, null); assert.equal(h.history.length, 0);
    // through the mailbox too
    h.switchOn(); const j = h.job('export_frames', { frames: [0], layer_ids: [ph.id] }); j.args.dir = workDir(h, j.id); h.drop(j); h.run(2);
    const r3 = h.result(j.id);
    assert.equal(r3.ok, true, JSON.stringify(r3.error)); assert.equal(r3.undo_name, null); assert.equal(h.history.length, 0);
  });
  test('a comp remembered from a project that is no longer open is forgotten, even when its id exists in the new one', () => {
    const h = host(); const c = scene(h); h.panel('target');
    h.project.activeItem = null;
    assert.equal(h.panel('target').result.comp.id, c.id, 'remembered while the Project panel has focus');
    assert.equal(h.call('scenario_status').result.active_comp.id, c.id);
    // an object After Effects calls invalid is never used, whatever else still answers
    c._dead = true; assert.equal(h.panel('target').result.comp, null); c._dead = false;
    h.project.activeItem = c; h.panel('target'); h.project.activeItem = null;
    // another project is opened: the old comp object is no longer valid, and a comp of the new project has its id
    c._dead = true; h.items.splice(h.items.indexOf(c), 1);
    const other = h.addComp({ name: 'Never opened by the person', layers: [{ type: 'solid', name: 's' }] }); other.id = c.id;
    assert.equal(h.panel('target').result.comp, null);
    assert.equal(h.call('scenario_status').result.active_comp, null);
    const r = h.panel('place', { mode: 'new', here: true, kind: 'image', path: asset(h, 'r.png', { width: 1920, height: 1080 }), tag: TAG });
    assert.equal(r.error.type, 'NoActiveComp'); assert.equal(other.layers.length, 1);
  });
});

describe('m3 find_tag, busy, and what only the panel can reach', () => {
  test('find_tag finds the layer a placement tagged, and only an exact asset id', () => {
    const h = host(); const c = scene(h);
    assert.deepEqual(h.panel('find_tag', { asset_id: 'asset_abc123456' }).result, { found: false });
    const r = place(h, c, c.layers[1]);
    assert.deepEqual(h.panel('find_tag', { asset_id: 'asset_abc123456' }).result, { found: true, comp_id: c.id, layer_id: r.result.layer_id });
    assert.deepEqual(h.panel('find_tag', { asset_id: 'asset_abc12345' }).result, { found: false });
    c.layers[1].comment = 'a note that says asset_abc12345 and scenario, with no tag';
    assert.deepEqual(h.panel('find_tag', { asset_id: 'asset_abc12345' }).result, { found: false });
  });
  test('while After Effects renders its queue, a capture or a placement is answered AfterEffectsBusy and reads still answer', () => {
    const h = host(); const c = scene(h); const d = workDir(h); h.project.renderQueue.rendering = true; const before = snap(h);
    const r = place(h, c, c.layers[1]);
    assert.equal(r.ok, false); assert.equal(r.error.type, 'AfterEffectsBusy'); assert.equal(r.outcome, 'not_started');
    assert.equal(h.panel('capture', { comp_id: c.id, view: 'behind', dir: d }).error.type, 'AfterEffectsBusy');
    assert.equal(h.panel('target').ok, true); assert.equal(h.panel('find_tag', { asset_id: 'a' }).ok, true);
    assert.equal(snap(h), before); assert.equal(h.renders.length, 0); assert.deepEqual(h.imports, []);
  });
  test('a job file cannot name a panel call, and the panel\'s run cannot either', () => {
    const h = host(); const c = scene(h); h.switchOn();
    const args = { mode: 'new', kind: 'image', comp_id: c.id, path: asset(h, 'r.png', { width: 1920, height: 1080 }), tag: TAG };
    for (const name of ['place', 'capture', 'target', 'hold', 'find_tag']) {
      const r = h.call(name, args);
      assert.equal(r.ok, false, name); assert.equal(r.error.type, 'InvalidParameter', name);
      assert.equal(h.panel('run', { tool: name, args }).error.type, 'InvalidParameter', name);
    }
    assert.deepEqual(h.imports, []); assert.equal(c.layers.length, 2);
  });
  test('a placement from the panel needs no agent switch: the switches are for agents', () => {
    const h = host(); const c = scene(h);
    assert.equal(h.panel('settings_get').result.agents_may_modify, false);
    assert.equal(place(h, c, c.layers[1]).ok, true);
  });
  test('price checks stopped: kept in memory until After Effects quits, and nothing turns it back on', () => {
    const h = host();
    assert.deepEqual(h.panel('ping').result.panel, { price_checks_stopped: false });
    h.panel('panel_state', { price_checks_stopped: true });
    assert.deepEqual(h.panel('ping').result.panel, { price_checks_stopped: true });
    h.panel('panel_state', { price_checks_stopped: false, signed_in: true });
    assert.deepEqual(h.panel('ping').result.panel, { price_checks_stopped: true });
  });
  test('price checks stopped: a bridge of another version loaded in the same After Effects keeps them stopped', () => {
    const built = fs.readFileSync(path.join(HOST_DIR, 'dist', 'scenario_after_effects.test.jsx'), 'utf8');
    const code = built.replace('var VERSION = "' + VERSION + '"', 'var VERSION = "99.0.0"');
    assert.notEqual(code, built);
    for (const stopped of [true, false]) {
      const h = host();
      if (stopped) h.panel('panel_state', { price_checks_stopped: true });
      vm.runInContext(code, h.context); h.api = vm.runInContext('this.__scenarioAE', h.context);
      assert.equal(h.api.version, '99.0.0');
      assert.deepEqual(h.panel('ping').result.panel, { price_checks_stopped: stopped });
    }
  });
  test('the bridge takes the panel table and its messages from the catalog', () => {
    const h = host({ build: 'release' }); const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'shared', 'catalog.json'), 'utf8'));
    assert.deepEqual(Object.keys(catalog.panel.calls).sort(), ['capture', 'find_tag', 'hold', 'place', 'target']);
    for (const name of Object.keys(catalog.panel.calls)) assert.notEqual(h.panel(name, { nope: 1 }).error.message, 'Unknown panel call.', name);
    for (const name of Object.keys(catalog.panel.calls)) assert.ok(!(name in catalog.host), name + ' is not a host job');
  });
});
