'use strict';
// m1: the mailbox loop, the undo wrapper and the panel's entry point, in the fake host.
const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { FakeHost, AE_COMM, HOST_DIR } = require('./fakehost.js');

const hosts = [];
function host(opts) { const h = new FakeHost(opts); hosts.push(h); return h; }
afterEach(() => { while (hosts.length) hosts.pop().dispose(); });
function withComp(h) { const c = h.addComp({ name: 'Main', layers: [{ type: 'solid', name: 'a' }, { type: 'solid', name: 'b' }] }); h.project.activeItem = c; return c; }
// tool(h, name, cls, fn): a tool that exists in the test build only, to drive the wrapper's paths
function tool(h, name, cls, fn, schema) {
  h.SCN.host[name] = h.into({ class: cls, capture_if: [], inputSchema: schema || { type: 'object', properties: {} } });
  h.SCN.tools[name] = fn;
}

describe('m1 start', () => {
  test('the loop starts only for the copy in the Startup scripts folder', () => {
    assert.equal(Object.keys(host().tasks).length, 1);
    const elsewhere = host({ fileName: '/Users/me/Library/Application Support/Adobe/CEP/extensions/com.scenario.aftereffects/host/scenario_after_effects.jsx' });
    assert.equal(Object.keys(elsewhere.tasks).length, 0);
    assert.equal(elsewhere.panel('ping').result.poller, false);
    const win = host({ fileName: 'C:\\Program Files\\Adobe\\Adobe After Effects 2027\\Support Files\\Scripts\\Startup\\scenario_after_effects.jsx', os: 'Windows 11' });
    assert.equal(Object.keys(win.tasks).length, 1);
  });
  test('the one scheduled task is a constant string', () => {
    const h = host(); assert.deepEqual(Object.values(h.tasks), [{ code: '$.global.__scenarioAE.poll()', ms: 300, repeat: true }]);
  });
  test('a process that is not After Effects stops the loop and writes nothing', () => {
    const h = host({ comm: '/Applications/Adobe After Effects 2027/aerendercore.app/Contents/MacOS/aerendercore' }); h.run(3);
    assert.equal(Object.keys(h.tasks).length, 0); assert.equal(h.json('status.json'), null);
  });
  test('with the scripting preference off, or no plugin folder, nothing is written', () => {
    const off = host({ scriptingPref: false }); off.run(5);
    assert.deepEqual(fs.readdirSync(off.root), ['app']); assert.equal(off.shell.length, 0);
    const none = host({ root: false, installId: false }); none.run(5);
    assert.equal(fs.existsSync(none.root), false);
  });
  test('loading the same version again changes nothing; the loop keeps running', () => {
    const h = host(); const api = h.api; h.load('test');
    assert.equal(h.api, api); assert.equal(Object.keys(h.tasks).length, 1);
  });
  test('a second load of the same test build keeps the kit the running bridge uses', () => {
    const h = host(); const kit = h.SCN; h.load('test');
    assert.equal(h.SCN, kit);
    tool(h, 'x_after_reload', 'read', () => h.into({ ran: true }));
    assert.equal(h.call('x_after_reload').result.ran, true);
  });
  test('the entry point is three functions and two values', () => {
    assert.deepEqual(Object.keys(host({ build: 'release' }).api).sort(), ['panelCall', 'poll', 'protocol', 'stop', 'version']);
    assert.equal(host({ build: 'release' }).SCN, null, 'the kit is not exposed in the release file');
  });
});

describe('m1 heartbeat', () => {
  test('status.json every 2 s when idle, with the switches and no job', () => {
    const h = host(); h.run(1);
    const first = h.json('status.json');
    assert.deepEqual(Object.keys(first).sort(), ['after_effects_version', 'counts', 'heartbeat', 'instance', 'job', 'pid', 'started', 'state', 'switches', 'v', 'version']);
    assert.equal(first.state, 'idle'); assert.equal(first.job, null); assert.equal(first.pid, 4242); assert.equal(first.v, 1);
    h.run(3); assert.equal(h.json('status.json').heartbeat, first.heartbeat, 'not rewritten before 2 s');
    h.run(5); assert.ok(h.json('status.json').heartbeat >= first.heartbeat + 2000);
    assert.deepEqual(h.shell, ['/bin/ps -o pid=,comm= -p $PPID'], 'one constant shell command at start');
  });
  test('while a job runs the heartbeat names it', () => {
    const h = host(); h.run(1); let seen = null;
    tool(h, 'x_look', 'read', () => { seen = h.json('status.json'); return h.into({}); });
    const r = h.call('x_look');
    assert.equal(seen.state, 'running'); assert.deepEqual(Object.keys(seen.job).sort(), ['call', 'expires', 'id', 'started', 'tool']); assert.equal(seen.job.id, r.id); assert.equal(seen.job.tool, 'x_look');
    assert.equal(h.json('status.json').state, 'idle');
  });
});

describe('m1 jobs', () => {
  test('a job leaves the inbox, its result goes to the outbox, a record without arguments stays', () => {
    const h = host(); withComp(h); h.run(1);
    const j = h.job('read_tags', { scope: 'project' }, { client: 'Claude Code' }); h.drop(j); h.run(2);
    const r = h.result(j.id);
    assert.deepEqual(Object.keys(r).sort(), ['changed', 'finished', 'id', 'ok', 'outcome', 'result', 'started', 'stayed', 'tool', 'undo_name', 'v']);
    assert.deepEqual(h.ls('inbox'), []); assert.deepEqual(h.ls('running'), []);
    assert.deepEqual(h.json('done/' + j.id + '.json'), { id: j.id, tool: 'read_tags', client: 'Claude Code', created: j.created, started: r.started, finished: r.finished, ok: true, error_type: null, outcome: null, changed: false });
    assert.equal(h.json('status.json').counts.done, 1);
  });
  test('one job per tick, lowest name first', () => {
    const h = host(); withComp(h); h.run(1);
    const b = h.job('scenario_status', {}, { id: h.jobId(50) }), a = h.job('scenario_status', {}, { id: h.jobId(10) }), c = h.job('scenario_status', {}, { id: h.jobId(90) });
    h.drop(b); h.drop(a); h.drop(c);
    h.tick(); assert.deepEqual(h.ls('outbox'), [a.id + '.json']);
    h.tick(); assert.deepEqual(h.ls('outbox'), [a.id + '.json', b.id + '.json']);
    h.tick(); assert.equal(h.ls('outbox').length, 3);
  });
  test('a file still being written (.json.tmp) is never touched', () => {
    const h = host(); h.run(1);
    const p = path.join(h.dir('inbox'), h.jobId() + '.json.tmp'); fs.writeFileSync(p, '{"half":'); h.run(3);
    assert.equal(fs.readFileSync(p, 'utf8'), '{"half":'); assert.deepEqual(h.ls('outbox'), []); assert.ok(!h.opened.includes(p));
  });
  test('refusals before the tool: each answers not_started and changes nothing', () => {
    const h = host(); withComp(h); h.run(1);
    const cases = [
      ['BadJson', h.job('scenario_status', {}, { extra_field: 1 })],
      ['BadJson', h.job('scenario_status', {}, { call: 'not-an-id' })],
      ['BadJson', h.job('scenario_status', {}, { expires: 'soon' })],
      ['BadJson', Object.assign(h.job('scenario_status'), { args: [1] })],
      ['VersionMismatch', h.job('scenario_status', {}, { v: 2 })],
      ['Expired', h.job('scenario_status', {}, { expires: h.now - 1 })],
      ['InvalidParameter', h.job('no_such_tool')],
      ['InvalidParameter', h.job('constructor')],
      ['SwitchOff', h.job('import_result', { kind: 'image', path: '/x.png' })],
      ['InvalidParameter', h.job('import_result', { kind: 'film', path: '/x.png' })],
      ['InvalidParameter', h.job('fit_model', { layer_id: 1, recenter: true })],
      ['InvalidParameter', h.job('scenario_status', { comp_id: 'one' })],
      ['InvalidParameter', h.job('read_tags', { scope: 'galaxy' })],
    ];
    for (const [type, j] of cases) {
      h.drop(j); h.run(2); const r = h.result(j.id);
      assert.equal(r.ok, false, type); assert.equal(r.error.type, type, JSON.stringify(r.error)); assert.equal(r.outcome, 'not_started'); assert.equal(r.changed, false);
      assert.equal(h.json('failed/' + j.id + '.json').error_type, type);
    }
    assert.equal(h.project.dirty, false); assert.equal(h.history.length, 0); assert.deepEqual(h.ls('running'), []);
    const body = '{"v":1,"id":'; const id = h.jobId(); h.drop(body, id + '.json'); h.run(2);
    assert.equal(h.result(id).error.type, 'BadJson');
    const mismatch = h.job('scenario_status'), named = h.jobId(); h.drop(mismatch, named + '.json'); h.run(2);
    const m = h.result(named);
    assert.equal(m.error.type, 'BadJson', 'the id inside must be the file name'); assert.equal(m.outcome, 'not_started'); assert.equal(m.id, named);
    assert.equal(h.ls('outbox').filter((n) => n.startsWith(mismatch.id)).length, 0, 'nothing is answered under the id inside');
  });
  test('a job whose id is more than 24 hours old is refused', () => {
    const h = host(); withComp(h); h.run(1);
    const j = h.job('scenario_status', {}, { id: h.jobId(-86400000 - 5000) }); h.drop(j); h.run(2);
    assert.equal(h.result(j.id).error.type, 'Expired');
  });
  test('entries that cannot be jobs are set aside without being opened', () => {
    const h = host(); withComp(h); h.run(1);
    const inbox = h.dir('inbox'), id = () => h.jobId();
    const badName = path.join(inbox, 'hello.json'); fs.writeFileSync(badName, '{}');
    const target = path.join(h.tmp, 'secret.json'); fs.writeFileSync(target, JSON.stringify(h.job('scenario_status')));
    const link = path.join(inbox, id() + '.json'); fs.symlinkSync(target, link);
    const fifo = path.join(inbox, id() + '.json'); execFileSync('mkfifo', [fifo]);
    const empty = path.join(inbox, id() + '.json'); fs.writeFileSync(empty, '');
    const bigId = id(), big = path.join(inbox, bigId + '.json'); fs.writeFileSync(big, '{"pad":"' + 'x'.repeat(262200) + '"}');
    const good = h.job('scenario_status'); h.drop(good);
    h.run(4);
    assert.equal(h.result(good.id).ok, true, 'a good job behind them still runs');
    for (const p of [badName, target, link, fifo, empty, big]) assert.ok(!h.opened.includes(p), 'opened ' + p);
    assert.deepEqual(h.ls('inbox').filter((n) => n.endsWith('.json')), []);
    assert.equal(h.ls('inbox').filter((n) => /^rejected-[0-9]+-[0-9]+\.rejected$/.test(n)).length, 5);
    assert.deepEqual(h.ls('failed').filter((n) => n.endsWith('.rejected.json')).map((n) => h.json('failed/' + n).reason).sort(), ['empty', 'empty', 'link', 'name', 'size']);
    assert.equal(h.result(bigId).error.type, 'TooLarge');
    assert.equal(fs.readFileSync(target, 'utf8').length > 10, true);
  });
  test('an id seen before is not run twice', () => {
    const h = host(); const c = withComp(h); h.run(1); let runs = 0;
    tool(h, 'x_count', 'read', () => { runs++; return h.into({}); });
    const j = h.job('x_count'); h.drop(j); h.run(2); h.drop(j); h.run(2);
    assert.equal(runs, 1); assert.deepEqual(h.json('failed/' + j.id + '.duplicate.json').reason, 'duplicate'); assert.deepEqual(h.ls('inbox'), []);
    fs.unlinkSync(path.join(h.dir('outbox'), j.id + '.json'));                 // the server read and removed the result
    h.drop(j); h.run(2); assert.equal(runs, 1, 'the done record still stops it'); assert.ok(c);
  });
  test('an id that failed is not run twice either: a failed change may have left some of its edits', () => {
    const h = host(); withComp(h); h.run(1); h.switchOn(); let runs = 0;
    tool(h, 'x_fail', 'change', (args, ctx) => { runs++; ctx.begin('Fail'); h.SCN.fail('ImportFailed', 'no'); });
    const j = h.job('x_fail'); h.drop(j); h.run(2);
    assert.equal(runs, 1); assert.equal(h.json('failed/' + j.id + '.json').error_type, 'ImportFailed');
    fs.unlinkSync(path.join(h.dir('outbox'), j.id + '.json'));                 // the server read and removed the result
    h.drop(j); h.run(2);
    assert.equal(runs, 1, 'the failed record stops it'); assert.equal(h.json('failed/' + j.id + '.duplicate.json').reason, 'duplicate');
    const again = h.job('x_fail'); h.drop(again); h.run(2); assert.equal(runs, 2, 'a new attempt under a new id runs');
  });
  test('a job withdrawn between the copy and the removal is not run', () => {
    for (const lies of [false, true]) {
      const h = host(); withComp(h); h.run(1); h.removeLies = lies; let runs = 0;
      tool(h, 'x_count', 'read', () => { runs++; return h.into({}); });
      const j = h.job('x_count');
      h.hooks.afterCopy = (src) => { if (src.endsWith(j.id + '.json') && src.includes('inbox')) fs.renameSync(src, path.join(h.dir('failed'), j.id + '.withdrawn.json')); };
      h.drop(j); h.run(3);
      assert.equal(runs, 0, 'removeLies=' + lies); assert.equal(h.result(j.id), null); assert.deepEqual(h.ls('running'), []);
    }
  });
  test('status.json names the job before its inbox file is removed, and is idle again after a withdrawal', () => {
    const h = host(); withComp(h); h.run(1); let seen = null;
    tool(h, 'x_count', 'read', () => h.into({}));
    const j = h.job('x_count');
    h.hooks.beforeRemove = (p) => { if (p.includes(path.sep + 'inbox' + path.sep) && p.endsWith(j.id + '.json')) seen = h.json('status.json'); };
    h.drop(j); h.run(2);
    assert.equal(seen.state, 'running'); assert.equal(seen.job.id, j.id); assert.ok(fs.existsSync(path.join(h.dir('outbox'), j.id + '.json')));
    assert.equal(h.json('status.json').state, 'idle');
    // withdrawn between the copy and the removal: the status goes back to idle and names no job
    const k = h.job('x_count');
    h.hooks.beforeRemove = null;
    h.hooks.afterCopy = (src) => { if (src.endsWith(k.id + '.json') && src.includes('inbox')) fs.renameSync(src, path.join(h.dir('failed'), k.id + '.withdrawn.json')); };
    h.drop(k); h.run(2);
    assert.equal(h.json('status.json').state, 'idle'); assert.equal(h.json('status.json').job, null); assert.equal(h.result(k.id), null);
  });
  test('a job the server could not withdraw in time runs once', () => {
    const h = host(); withComp(h); h.run(1); let runs = 0;
    tool(h, 'x_count', 'read', () => { runs++; return h.into({}); });
    const j = h.job('x_count'); h.drop(j); h.run(2);
    assert.throws(() => fs.renameSync(path.join(h.dir('inbox'), j.id + '.json'), path.join(h.dir('failed'), j.id + '.withdrawn.json')));
    assert.equal(runs, 1); assert.equal(h.result(j.id).ok, true);
  });
  test('done/ and failed/ keep the last 200 records', () => {
    const h = host(); h.run(1);
    for (let i = 0; i < 215; i++) fs.writeFileSync(path.join(h.dir('done'), String(1700000000000 + i) + '-0000000a.json'), '{}');
    withComp(h); for (let i = 0; i < 20; i++) h.call('scenario_status');
    assert.equal(h.ls('done').length, 200); assert.ok(!h.ls('done').includes('1700000000000-0000000a.json'));
  });
  test('when the result cannot be written the job stays in running/ and is reported at the next start', () => {
    const h = host(); withComp(h); h.run(1);
    h.failWrites = (p) => p.includes(path.sep + 'outbox' + path.sep);
    const j = h.job('scenario_status'); h.drop(j); h.run(2);
    assert.equal(h.result(j.id), null); assert.deepEqual(h.ls('running'), [j.id + '.json']);
    assert.match(h.panel('ping').result.last_error, /result not written/);
  });
  test('when the result file cannot be closed the job stays in running/, no half-written result is left, and it is reported at the next start', () => {
    const h = host(); withComp(h); h.run(1);
    h.failCloses = (p) => p.includes(path.sep + 'outbox' + path.sep);
    const j = h.job('scenario_status'); h.drop(j); h.run(2);
    assert.equal(h.result(j.id), null); assert.deepEqual(h.ls('running'), [j.id + '.json']); assert.deepEqual(h.ls('outbox'), []);
    assert.match(h.panel('ping').result.last_error, /result not written/);
    h.failCloses = null; const k = h.job('scenario_status'); h.drop(k); h.run(2);
    assert.equal(h.result(k.id).ok, true);
  });
  test('a status file that cannot be written when a job starts: the job is answered and not run, and the next job is taken', () => {
    const h = host(); const c = withComp(h); h.run(1); h.switchOn();
    const j = h.job('tag_layer', { layer_id: c.layers[0].id, provenance: { asset_id: 'asset_abc123456' } });
    // the write that names the job as running: the second status write once the job's copy is in running/
    let n = 0; h.failWrites = (p) => /status\.json/.test(p) && fs.existsSync(path.join(h.dir('running'), j.id + '.json')) && ++n === 2;
    h.drop(j); h.run(2);
    const r = h.result(j.id);
    assert.ok(r, 'the job is answered'); assert.deepEqual([r.ok, r.error.type, r.outcome, r.changed], [false, 'Internal', 'not_started', false]);
    assert.match(r.error.message, /status file/); assert.equal(c.layers[0].comment, '', 'the tool did not run'); assert.equal(n, 2);
    assert.deepEqual(h.ls('running'), []); assert.match(h.panel('ping').result.last_error, /status not written/);
    // the mailbox goes on: the bridge does not stay "running" a job that ended
    h.failWrites = null; const k = h.job('scenario_status'); h.drop(k); h.run(2);
    assert.equal(h.result(k.id).ok, true); assert.equal(JSON.parse(fs.readFileSync(path.join(h.root, 'status.json'), 'utf8')).state, 'idle');
  });
});

describe('m1 start after a stop', () => {
  function leftover(h, tool, withResult) {
    for (const d of ['running', 'outbox', 'done', 'failed', 'inbox']) fs.mkdirSync(h.dir(d), { recursive: true });
    const j = h.job(tool, { prompt: 'secret words' }); fs.writeFileSync(path.join(h.dir('running'), j.id + '.json'), JSON.stringify(j));
    if (withResult) fs.writeFileSync(path.join(h.dir('outbox'), j.id + '.json'), JSON.stringify({ id: j.id, ok: true }));
    return j;
  }
  test('a job left in running/ is reported JobInterrupted, never run again, and its arguments are not kept', () => {
    const h = host({ load: false }); const read = leftover(h, 'scenario_status', false), change = leftover(h, 'import_result', false), filed = leftover(h, 'scenario_status', true);
    h.load('test'); h.run(2);
    const r = h.result(read.id), c = h.result(change.id);
    assert.equal(r.error.type, 'JobInterrupted'); assert.equal(r.outcome, 'not_started'); assert.equal(r.changed, false);
    assert.equal(c.error.type, 'JobInterrupted'); assert.equal(c.outcome, 'unknown'); assert.equal(c.changed, null);
    assert.deepEqual(h.result(filed.id), { id: filed.id, ok: true }, 'a result already written is left as it is');
    assert.deepEqual(h.ls('failed').filter((n) => n.includes(filed.id)), [], 'a result that says ok is filed in done/ only');
    assert.equal(h.json('done/' + filed.id + '.json').ok, true); assert.deepEqual(h.ls('running'), []);
    for (const n of h.ls('failed').concat(h.ls('done'))) assert.ok(!fs.readFileSync(path.join(h.root, n.includes(filed.id) ? 'done' : 'failed', n), 'utf8').includes('secret words'));
  });
});

describe('m1 start after a stop (a result written, not filed)', () => {
  test('the record is filed from what the result says: a failure stays a failure, a change keeps its outcome, an unreadable result is not a success', () => {
    const h = host({ load: false });
    for (const d of ['running', 'outbox', 'done', 'failed', 'inbox']) fs.mkdirSync(h.dir(d), { recursive: true });
    const put = (tool, result) => {
      const j = h.job(tool, {}); fs.writeFileSync(path.join(h.dir('running'), j.id + '.json'), JSON.stringify(j));
      fs.writeFileSync(path.join(h.dir('outbox'), j.id + '.json'), typeof result === 'string' ? result : JSON.stringify(Object.assign({ id: j.id }, result)));
      return j;
    };
    const bad = put('import_result', { ok: false, error: { type: 'ImportFailed', message: 'no' }, outcome: 'partial', changed: true });
    const good = put('import_result', { ok: true, outcome: 'committed', changed: true, started: 5, finished: 6 });
    const torn = put('import_result', '{"id":');
    h.load('test'); h.run(2);
    const b = h.json('failed/' + bad.id + '.json');
    assert.deepEqual([b.ok, b.error_type, b.outcome, b.changed], [false, 'ImportFailed', 'partial', true]); assert.equal(h.json('done/' + bad.id + '.json'), null);
    const g = h.json('done/' + good.id + '.json');
    assert.deepEqual([g.ok, g.outcome, g.changed, g.started, g.finished], [true, 'committed', true, 5, 6]);
    const t = h.json('failed/' + torn.id + '.json');
    assert.deepEqual([t.ok, t.outcome, t.changed], [false, 'unknown', null]); assert.equal(h.json('done/' + torn.id + '.json'), null);
    assert.deepEqual(h.ls('running'), []);
  });
});

describe('m1 start after a stop (withdrawn)', () => {
  test('a withdrawn job whose copy stayed in running/ is deleted and not reported', () => {
    const h = host({ load: false });
    for (const d of ['running', 'outbox', 'done', 'failed', 'inbox']) fs.mkdirSync(h.dir(d), { recursive: true });
    const j = h.job('import_result', { prompt: 'secret words' });
    fs.writeFileSync(path.join(h.dir('running'), j.id + '.json'), JSON.stringify(j));
    fs.writeFileSync(path.join(h.dir('failed'), j.id + '.withdrawn.json'), JSON.stringify({ id: j.id }));
    h.load('test'); h.run(2);
    assert.equal(h.result(j.id), null); assert.deepEqual(h.ls('running'), []);
    assert.deepEqual(h.ls('failed'), [j.id + '.withdrawn.json']);
  });
});

describe('m1 one owner', () => {
  const other = (h, o = {}) => fs.writeFileSync(path.join(h.root, 'status.json'), JSON.stringify(Object.assign({ v: 1, instance: 'someone-else', pid: 777, heartbeat: h.now, state: 'idle', job: null }, o)));
  test('a second After Effects stands by while the first one is alive', () => {
    const h = host({ load: false }); other(h); h.processes[777] = AE_COMM; h.load('test');
    const j = h.job('scenario_status'); h.drop(j); h.run(3);
    assert.equal(h.result(j.id), null); assert.equal(h.json('status.json').instance, 'someone-else', 'a standby instance writes no heartbeat');
    assert.deepEqual(h.ls('inbox'), [j.id + '.json']);
  });
  test('it stands by on a stale heartbeat when the owner process is still After Effects, or its job is within 60 s of its deadline', () => {
    const alive = host({ load: false }); other(alive, { heartbeat: alive.now - 60000 }); alive.processes[777] = AE_COMM; alive.load('test'); alive.run(40);
    assert.equal(alive.json('status.json').instance, 'someone-else');
    const busy = host({ load: false }); other(busy, { heartbeat: busy.now - 60000, state: 'running', job: { id: 'x', expires: busy.now + 30000 } }); busy.load('test'); busy.run(40);
    assert.equal(busy.json('status.json').instance, 'someone-else');
    busy.run(400); assert.notEqual(busy.json('status.json').instance, 'someone-else', 'taken over once 60 s past the deadline');
  });
  test('it takes the mailbox when the owner is gone, and reports the job that owner left', () => {
    const h = host({ load: false }); other(h, { heartbeat: h.now - 60000 }); h.load('test');
    for (const d of ['running', 'outbox', 'failed', 'done', 'inbox']) fs.mkdirSync(h.dir(d), { recursive: true });
    const left = h.job('scenario_status'); fs.writeFileSync(path.join(h.dir('running'), left.id + '.json'), JSON.stringify(left));
    h.run(2);
    assert.notEqual(h.json('status.json').instance, 'someone-else'); assert.equal(h.result(left.id).error.type, 'JobInterrupted');
    assert.deepEqual(h.shell.slice(-1), ['/bin/ps -o comm= -p 777']);
  });
  test('an owner gives way to a fresh heartbeat from another instance', () => {
    const h = host(); withComp(h); h.run(2); other(h, { heartbeat: h.now + 10000 }); h.tick(10000);
    const j = h.job('scenario_status'); h.drop(j); h.run(3);
    assert.equal(h.result(j.id), null, 'standing by');
    h.run(60); assert.equal(h.result(j.id).ok, true, 'taken back once the other is stale and its process gone');
  });
  test('a process id that is not a whole number never reaches the shell', () => {
    const h = host({ load: false }); other(h, { heartbeat: h.now - 60000, pid: '1; touch /tmp/x' }); h.load('test'); h.run(2);
    assert.deepEqual(h.shell, ['/bin/ps -o pid=,comm= -p $PPID']);
  });
});

describe('m1 undo wrapper', () => {
  test('a changing tool needs the switch when an agent calls, and is committed as one named step', () => {
    const h = host(); const c = withComp(h); h.run(1);
    tool(h, 'x_change', 'change', (args, ctx) => { ctx.begin('Tag layer'); c.layers[0].comment = 'new'; ctx.touch('property', 'comment'); return h.into({ done: true }); });
    const off = h.call('x_change'); assert.equal(off.error.type, 'SwitchOff'); assert.equal(c.layers[0].comment, '');
    h.switchOn();
    const r = h.call('x_change');
    assert.deepEqual([r.ok, r.outcome, r.changed, r.undo_name], [true, 'committed', true, 'Scenario agent: Tag layer']);
    assert.deepEqual(h.history.map((x) => x.name), ['Scenario agent: Tag layer']); assert.equal(h.suppress, 0);
  });
  test('a failure after undoable changes is taken back by one Edit > Undo', () => {
    const h = host(); const c = withComp(h); h.run(1); h.switchOn();
    tool(h, 'x_fail', 'change', (args, ctx) => { ctx.begin('Import result'); c.layers[0].comment = 'one'; ctx.touch('property'); c.layers[1].enabled = false; ctx.touch('property'); h.SCN.fail('ImportFailed', 'no'); });
    const r = h.call('x_fail');
    assert.deepEqual([r.ok, r.error.type, r.outcome, r.changed, r.undo_name], [false, 'ImportFailed', 'rolled_back', false, null]); assert.deepEqual(r.stayed, []);
    assert.deepEqual(h.commands, [16]); assert.equal(c.layers[0].comment, ''); assert.equal(c.layers[1].enabled, true); assert.equal(h.history.length, 0);
  });
  test('a change of another kind beside undoable ones: Edit > Undo first; a comment still there is written back in a step of its own, a renderer still switched stays and is named', () => {
    // After Effects records neither write in this model: Undo takes the rest back, the comment is written back after, the renderer is left
    const h = host(); const c = withComp(h); h.run(1); h.switchOn(); h.noUndo.add('renderer'); h.noUndo.add('comment'); const was = c.renderer; let order = [];
    tool(h, 'x_mixed', 'change', (args, ctx) => {
      ctx.begin('Fit model');
      ctx.touch('property', 'the solo flag of layer b', null, () => c.layers[1].solo === true); c.layers[1].solo = true;
      ctx.touch('renderer', 'the renderer of comp Main', () => { order.push('renderer back'); c.renderer = was; }, () => c.renderer !== was); c.renderer = 'ADBE Calder';
      ctx.touch('comment', 'the comment of layer a', args.way ? () => { order.push('comment back, solo is ' + c.layers[1].solo); c.layers[0].comment = ''; } : null, () => c.layers[0].comment !== ''); c.layers[0].comment = 'kept';
      h.SCN.fail('ImportFailed', 'no');
    }, { type: 'object', additionalProperties: false, properties: { way: { type: 'boolean' } } });
    const r = h.call('x_mixed', { way: true });
    assert.deepEqual([r.outcome, r.changed, r.undo_name], ['partial', true, null]);
    assert.deepEqual(r.stayed, ['the renderer of comp Main; nothing else of the call is left in the project']);
    assert.deepEqual(h.commands, [16]); assert.deepEqual(order, ['comment back, solo is false'], 'the comment is written back after Undo took the rest; the renderer is never written by hand');
    assert.equal(c.renderer, 'ADBE Calder'); assert.equal(c.layers[1].solo, false); assert.equal(c.layers[0].comment, ''); assert.equal(h.history.length, 0);
    // a change of another kind with no way back is named too
    c.renderer = was; order = [];
    const p = h.call('x_mixed', {});
    assert.deepEqual([p.outcome, p.changed, p.undo_name], ['partial', true, null]);
    assert.deepEqual(p.stayed, ['the renderer of comp Main', 'the comment of layer a'], 'the renderer is not said to be all that is left'); assert.deepEqual(order, []);
    // the step of its own, seen: Undo did not take the comment back, and After Effects records the write that puts it back
    c.renderer = was; order = []; h.noUndo.delete('renderer'); h.hooks.beforeUndo = () => { h.noUndo.delete('comment'); };
    const own = h.call('x_mixed', { way: true }); h.hooks.beforeUndo = null;
    assert.deepEqual([own.outcome, own.changed, own.undo_name], ['rolled_back', false, null]); assert.deepEqual(own.stayed, []);
    assert.deepEqual(h.history.map((x) => x.name), ['Scenario agent: Restore'], 'one step, under the bridge\'s own name, holds the write back');
    assert.equal(c.layers[0].comment, ''); h.noUndo.add('renderer'); h.noUndo.add('comment'); h.history.length = 0; h.commands.length = 0;
    // an Edit > Undo that cannot run: nothing is taken back, nothing more is written, and the answer says so
    c.renderer = was; order = []; h.hooks.beforeUndo = () => { throw new Error('After Effects error: Undo is not available'); };
    const stuck = h.call('x_mixed', { way: true }); h.hooks.beforeUndo = null;
    assert.deepEqual([stuck.outcome, stuck.changed, stuck.undo_name], ['partial', true, 'Scenario agent: Fit model']);
    assert.equal(stuck.stayed[0], "Edit > Undo did not run: 'Scenario agent: Fit model' is still in the project"); assert.deepEqual(order, [], 'no write after an Undo that did not run');
    assert.deepEqual(stuck.stayed.slice(1), ['the renderer of comp Main', 'the comment of layer a']); assert.equal(c.layers[1].solo, true);
    c.layers[1].solo = false; c.layers[0].comment = ''; c.renderer = was; h.history.length = 0; h.commands.length = 0;
    // when After Effects records both writes, Undo takes everything back and nothing stays
    h.noUndo.clear(); c.renderer = was; c.layers[0].comment = ''; h.history.length = 0; h.commands.length = 0;
    const all = h.call('x_mixed', { way: true });
    assert.deepEqual([all.outcome, all.changed, all.undo_name], ['rolled_back', false, null]); assert.deepEqual(all.stayed, []); assert.deepEqual(order, []);
    assert.deepEqual(h.commands, [16]); assert.equal(c.renderer, was); assert.equal(c.layers[0].comment, ''); assert.equal(h.history.length, 0);
  });
  test('a group whose first write raised holds nothing: no Edit > Undo runs, and the person\'s last step stays (Skeptic round 3, 1)', () => {
    const h = host(); const c = withComp(h); h.run(1); h.switchOn();
    c.layers[0].comment = 'theirs';                           // the person's last step
    const steps = h.history.length;
    tool(h, 'x_first', 'change', (args, ctx) => {
      ctx.begin('Fit model');
      ctx.touch('property', 'the solo flag of layer b', null, () => c.layers[1].solo === true);
      throw new Error('After Effects error: layer is locked');
    });
    const r = h.call('x_first');
    assert.deepEqual([r.ok, r.outcome, r.changed, r.undo_name], [false, 'rolled_back', false, null]); assert.deepEqual(r.stayed, []);
    assert.deepEqual(h.commands, [], 'no Edit > Undo: it would have taken back the step below');
    assert.equal(c.layers[0].comment, 'theirs'); assert.equal(h.history.length, steps);
  });
  test('when Edit > Undo does not take the group back, nothing more is written: the other kinds stay and are named', () => {
    const h = host(); const c = withComp(h); h.run(1); h.switchOn(); h.noUndo.add('renderer'); const was = c.renderer; let wrote = 0;
    tool(h, 'x_mixed', 'change', (args, ctx) => {
      ctx.begin('Fit model');
      ctx.touch('property', 'the solo flag of layer b', null, () => c.layers[1].solo === true); c.layers[1].solo = true;
      ctx.touch('renderer', 'the renderer of comp Main', () => { wrote++; c.renderer = was; }, () => c.renderer !== was); c.renderer = 'ADBE Calder';
      h.SCN.fail('ImportFailed', 'no');
    });
    h.hooks.beforeUndo = () => false;                       // Undo runs and takes nothing back
    const r = h.call('x_mixed');
    assert.deepEqual([r.outcome, r.changed, r.undo_name], ['partial', true, 'Scenario agent: Fit model']);
    assert.equal(wrote, 0, 'the renderer is not written back while the layers of the call may still be there'); assert.equal(c.renderer, 'ADBE Calder');
    assert.deepEqual(r.stayed.slice(1), ['the solo flag of layer b', 'the renderer of comp Main']); assert.match(r.stayed[0], /^Edit > Undo ran and did not take/);
  });
  test('a look after Undo that cannot read the project counts the change as still there', () => {
    const h = host(); const c = withComp(h); h.run(1); h.switchOn();
    tool(h, 'x_blind', 'change', (args, ctx) => {
      ctx.begin('Fit model');
      ctx.touch('property', 'the solo flag of layer b', null, () => { throw new Error('Object is invalid'); }); c.layers[1].solo = true;
      h.SCN.fail('ImportFailed', 'no');
    });
    const r = h.call('x_blind');
    assert.deepEqual([r.ok, r.outcome, r.changed], [false, 'partial', true]); assert.deepEqual(r.stayed.slice(1), ['the solo flag of layer b']);
  });
  test('After Effects\' own error text reaches the agent without the paths it names', () => {
    const h = host(); withComp(h); h.run(1);
    tool(h, 'x_raise', 'read', () => { throw new Error('After Effects error: file "/Users/someone/Shots/secret plate.mov" is missing; see ~/Library/Logs/ae.log'); });
    const r = h.call('x_raise');
    assert.equal(r.error.type, 'Internal'); assert.doesNotMatch(r.error.message, /Users|secret|Library/);
    assert.match(r.error.message, /file "\(a path\)" is missing; see \(a path\)/);
  });
  test('an error before the group opens is not_started; a failure with nothing changed is rolled_back', () => {
    const h = host(); withComp(h); h.run(1); h.switchOn();
    tool(h, 'x_early', 'change', () => { h.SCN.fail('LayerNotFound', 'no layer'); });
    tool(h, 'x_empty', 'change', (args, ctx) => { ctx.begin('Tag layer'); h.SCN.fail('CommentFull', 'full'); });
    assert.equal(h.call('x_early').outcome, 'not_started');
    const r = h.call('x_empty'); assert.deepEqual([r.outcome, r.changed, r.undo_name], ['rolled_back', false, null]); assert.deepEqual(h.commands, []);
  });
  test('a tool cannot change outside a group, a reading tool cannot open one, and an error of After Effects is Internal', () => {
    const h = host(); const c = withComp(h); h.run(1); h.switchOn();
    tool(h, 'x_read', 'read', (args, ctx) => { ctx.begin('Capture'); });
    tool(h, 'x_loose', 'change', (args, ctx) => { ctx.touch('property'); });
    tool(h, 'x_native', 'read', () => { c.layer(99); });
    assert.equal(h.call('x_read').error.type, 'Internal'); assert.equal(h.call('x_loose').error.type, 'Internal');
    const n = h.call('x_native'); assert.equal(n.error.type, 'Internal'); assert.match(n.error.message, /^After Effects raised an error in x_native: /);
    assert.equal(h.history.length, 0); assert.equal(h.suppress, 0);
  });
  test('dialogs are suppressed during a job and released after it, also on failure', () => {
    const h = host(); withComp(h); h.run(1); let during = null;
    tool(h, 'x_peek', 'read', () => { during = h.suppress; h.SCN.fail('Internal', 'x'); });
    h.call('x_peek'); assert.equal(during, 1); assert.equal(h.suppress, 0);
  });
});

describe('m1 panel entry point', () => {
  test('answers JSON text and never throws', () => {
    const h = host();
    assert.deepEqual(Object.keys(h.panel('ping').result).sort(), ['last_error', 'owner', 'panel', 'poller', 'protocol', 'scripting_pref', 'version']);
    for (const name of ['nope', 'constructor', '__proto__', 'toString']) assert.equal(h.panel(name).error.type, 'InvalidParameter');
    assert.equal(JSON.parse(h.api.panelCall('ping', '{"a":')).ok, false);
    assert.equal(JSON.parse(h.api.panelCall('ping', '[1]')).ok, false);
    assert.equal(JSON.parse(h.api.panelCall(null)).ok, false);
  });
  test('a tool run from the panel is the person: no switch, and the step is named "Scenario: ..."', () => {
    const h = host(); const c = h.addComp({ name: 'Main', layers: [{ type: 'solid', name: 'a' }, { type: 'solid', name: 'b' }] }); h.project.activeItem = c; h.run(1);
    const d = path.join(h.dir('work'), '1795000000000-0000beef'); fs.mkdirSync(d, { recursive: true });
    const r = h.panel('run', { tool: 'export_frames', args: { frames: [0], layer_ids: [c.layers[0].id], dir: d } });
    assert.equal(r.ok, true); assert.equal(r.undo_name, 'Scenario: Capture'); assert.equal(h.json('status.json').state, 'idle');
    assert.equal(h.panel('run', { tool: 'nope', args: {} }).error.type, 'InvalidParameter');
    assert.equal(h.panel('run', { tool: 'scenario_status' }).error.type, 'InvalidParameter');
  });
  test('a panel call while an agent job runs is answered AfterEffectsBusy and runs nothing', () => {
    const h = host(); withComp(h); h.run(1); let seen = null;
    tool(h, 'x_look', 'read', () => { seen = h.panel('target'); return h.into({}); });
    const r = h.call('x_look');
    assert.equal(r.ok, true);
    assert.equal(seen.ok, false); assert.equal(seen.error.type, 'AfterEffectsBusy'); assert.equal(seen.outcome, 'not_started');
  });
  test('a poll that fires while a panel call runs starts no job; the job runs at the next poll', () => {
    const h = host(); withComp(h); h.run(1); let j = null, inbox = null, out = 'unset';
    tool(h, 'x_wait', 'read', () => {
      j = h.job('read_tags', { scope: 'project' }); h.drop(j);
      h.run(2);                                           // the scheduled task fires during the panel call
      inbox = h.ls('inbox'); out = h.result(j.id);
      return h.into({});
    });
    assert.equal(h.panel('run', { tool: 'x_wait', args: {} }).ok, true);
    assert.deepEqual(inbox, [j.id + '.json'], 'the job stayed in the inbox'); assert.equal(out, null, 'no result during the panel call');
    h.run(2);
    assert.equal(h.result(j.id).ok, true, 'it runs once the panel call is over');
  });
  test('the mailbox cannot reach the panel calls', () => {
    const h = host(); withComp(h); h.run(1);
    for (const name of ['settings_set', 'run', 'panel_state', 'ping']) assert.equal(h.call(name, { name: 'agents_may_modify', value: true }).error.type, 'InvalidParameter');
    assert.equal(h.panel('settings_get').result.agents_may_modify, false);
  });
});

describe('m1 build', () => {
  const py = (code) => execFileSync('python3', ['-c', 'import sys; sys.path.insert(0, sys.argv[1]); import build\n' + code, HOST_DIR], { encoding: 'utf8' });
  test('both files pass the checks', () => {
    assert.match(execFileSync('python3', [path.join(HOST_DIR, 'build.py'), '--check'], { encoding: 'utf8' }), /scenario_after_effects\.jsx: ok[\s\S]*scenario_after_effects\.test\.jsx: ok/);
  });
  test('the release check refuses what a user plugin must not do, and reads code only', () => {
    const out = JSON.parse(py(`import json
base = build.build(False)
plant = ["eval(x);", "new Function(x);", "$.evalFile(f);", "alert(1);", "app.open(f);", "app.newProject();", "app.project.close(CloseOptions.DO_NOT_SAVE_CHANGES);",
         "app.project.save();", "app.quit();", "app.purge(PurgeTarget.ALL_CACHES);", "app.executeCommand(2);", "system.callSystem(cmd);", "let a = 1;", "var f = (a) => a;", "x.trim();", "JSON.parse(t);", "g.__scenarioAETest = SCN;"]
ok = ["f.close();", "// eval(x) in a comment", 'var s = "app.project.save() in a string";', "app.executeCommand(16);", "var r = /eval\\\\(/;"]
print(json.dumps({"base": build.problems(base, True), "bad": [len(build.problems(base + "\\n" + p, True)) for p in plant],
                  "ok": [build.problems(base + "\\n" + p, True) for p in ok], "test": len(build.problems(build.build(True), True))}))`));
    assert.deepEqual(out.base, []); assert.ok(out.bad.every((n) => n >= 1), JSON.stringify(out.bad));
    assert.deepEqual(out.ok.map((x) => x.filter((m) => !/callSystem appears/.test(m))), out.ok.map(() => [])); assert.ok(out.test >= 1, 'the test file is refused as a release');
  });
  test('each source file parses as JavaScript by itself, and the build wraps them in one function scope', () => {
    const vm = require('node:vm'); const src = path.join(HOST_DIR, 'src');
    const files = fs.readdirSync(src).filter((f) => f.endsWith('.jsx')).sort();
    assert.ok(files.length > 2);
    for (const f of files) assert.doesNotThrow(() => new vm.Script(fs.readFileSync(path.join(src, f), 'utf8'), { filename: f }), f);
    for (const test of [false, true]) {
      const code = py(`print(build.build(${test ? 'True' : 'False'}), end="")`).split('\n').filter((l) => !/^\/\//.test(l)).join('\n').trim();
      assert.ok(code.startsWith('(function (g) {\n'), 'opens the scope'); assert.ok(code.endsWith('})($.global);'), 'closes the scope');
      assert.equal(code.split('})($.global);').length, 2, 'one scope only');
    }
  });
  test('the bridge takes its tool table from the catalog', () => {
    const h = host({ build: 'release' }); const catalog = JSON.parse(fs.readFileSync(path.join(HOST_DIR, '..', 'shared', 'catalog.json'), 'utf8'));
    const j = h.job('scenario_status', {}, { v: catalog.protocol }); h.addComp({}); h.run(1); h.drop(j); h.run(2);
    assert.equal(h.result(j.id).result.plugin_version, catalog.version);
  });
});
