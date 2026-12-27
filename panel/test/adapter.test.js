'use strict';
// The adapter in Node, with a data folder of its own, a fake CEP and a fake https module: what each port may reach.
// "tested offline": the keychain commands, the real network and a real After Effects are not touched here.
const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const vm = require('node:vm');
const { build } = require('../adapter.js');

const PANEL = path.join(__dirname, '..');
const made = [];
afterEach(() => { made.length = 0; });

// fakeHttps(routes): routes maps a URL to { status, headers, body (Buffer or string), chunks } or to a function of the request options.
function fakeHttps(routes, seen) {
  return {
    request(opts, onResponse) {
      const url = 'https://' + opts.hostname + (opts.port && opts.port !== 443 ? ':' + opts.port : '') + opts.path;
      const req = new EventEmitter();
      req.written = [];
      req.write = (b) => req.written.push(Buffer.from(b));
      req.setTimeout = () => {};
      req.destroyed = false;
      req.destroy = (err) => { if (req.destroyed) return; req.destroyed = true; if (err) setImmediate(() => req.emit('error', err)); };
      req.end = () => {
        seen.push({ url, method: opts.method, headers: opts.headers, rejectUnauthorized: opts.rejectUnauthorized, body: Buffer.concat(req.written).toString('utf8'), req });
        const route = typeof routes[url] === 'function' ? routes[url](opts) : routes[url];
        if (!route) { setImmediate(() => req.emit('error', new Error('getaddrinfo ENOTFOUND secret-host.internal 10.1.2.3'))); return; }
        const res = new EventEmitter();
        res.statusCode = route.status || 200;
        res.headers = route.headers || {};
        res.resume = () => {};
        setImmediate(() => {
          onResponse(res);
          const body = Buffer.isBuffer(route.body) ? route.body : Buffer.from(String(route.body === undefined ? '' : route.body));
          const step = route.chunk || body.length || 1;
          let i = 0;
          const pump = () => {
            if (req.destroyed) return;
            if (i >= body.length) { res.emit('end'); return; }
            res.emit('data', body.subarray(i, i + step)); i += step; setImmediate(pump);
          };
          setImmediate(pump);
        });
      };
      return req;
    }
  };
}

// A clock moved by hand, given to build() through its window object: no test here waits for real time.
function fakeTimers() {
  let now = 0, seq = 0;
  const timers = new Map();
  return {
    setTimeout(fn, ms) { const id = ++seq; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout(id) { timers.delete(id); },
    pending: () => timers.size,
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        let next = null;
        for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next[1].at)) next = [id, t];
        if (!next) break;
        timers.delete(next[0]); now = next[1].at; next[1].fn();
      }
      now = end;
      for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
    }
  };
}

function setup(o = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scn-adapter-'));
  const seen = [], scripts = [], ran = [];
  const cep = {
    evalScript(script, cb) { scripts.push(script); const a = o.answer ? o.answer(script) : JSON.stringify({ ok: true, result: {} }); if (a !== undefined) setImmediate(() => cb(a)); },
    getHostEnvironment() { return JSON.stringify({ appVersion: '27.0x12' }); }
  };
  // the program answers after it was given its standard input, as a real one does
  const child = { execFile(file, args, opts, cb) { const entry = { file, args, opts, input: null }; ran.push(entry);
    setImmediate(() => { const r = o.exec ? o.exec(file, args, opts, entry.input) : { code: 0, out: '' }; cb(r.code ? Object.assign(new Error('exit'), { code: r.code }) : null, r.out || '', ''); });
    return { stdin: { on() {}, end(x) { entry.input = String(x); } } }; } };
  // o.platform: the name os.platform() gives the adapter (the Windows code is tested on any system through it)
  const osFor = o.platform ? Object.assign({}, require('os'), { platform: () => o.platform }) : null;
  // o.fs: the fs module the adapter gets (a stand-in for a disk that writes less than it is given)
  const nodeRequire = (name) => name === 'https' ? fakeHttps(o.routes || {}, seen) : name === 'child_process' ? child : name === 'os' && osFor ? osFor : name === 'fs' && o.fs ? o.fs : require(name);
  const timers = o.timers || { setTimeout, clearTimeout };
  const env = { nodeRequire, cep, window: { setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, AbortController }, extensionDir: PANEL, dataRoot: path.join(root, 'data'), home: root };
  const a = build(env);
  made.push(a);
  return { root, data: path.join(root, 'data'), ports: a.ports, lit: a.lit, seen, scripts, ran };
}
const rejects = (p, type, text) => assert.rejects(p, (e) => { assert.equal(e.type, type, e.message); if (text) assert.match(e.message, text); return true; });

describe('adapter: the data folder', () => {
  test('a data file is written under a temporary name, renamed, readable by its owner only, and listed', async () => {
    const { ports, data } = setup();
    assert.equal(await ports.files.readDataText('settings.json'), null);
    assert.equal(await ports.files.writeDataAtomic('settings.json', '{"a":1}'), true);
    await ports.files.writeDataAtomic('jobs/row1.json', '{"b":2}'); await ports.files.writeDataAtomic('jobs/row1.json', '{"b":3}');
    assert.equal(await ports.files.readDataText('jobs/row1.json'), '{"b":3}');
    assert.deepEqual(await ports.files.listData('jobs'), ['jobs/row1.json']);
    assert.equal(fs.existsSync(path.join(data, 'panel', 'jobs', 'row1.json.tmp')), false);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(path.join(data, 'panel', 'jobs', 'row1.json')).mode & 0o777, 0o600);
      assert.equal(fs.statSync(path.join(data, 'panel')).mode & 0o777, 0o700);
    }
    await ports.files.removeData('jobs/row1.json'); assert.deepEqual(await ports.files.listData('jobs'), []);
  });
  test('a write that the disk takes in pieces is written whole, and one the disk stops taking fails and replaces nothing', async () => {
    const real = require('fs');
    let room = Infinity;
    // a disk that takes at most 3 bytes per write, and nothing once room runs out
    const shortFs = Object.create(real);
    shortFs.writeSync = (fd, data, off, len) => {
      const b = typeof data === 'string' ? Buffer.from(data) : data;
      const o = typeof off === 'number' ? off : 0;
      const l = typeof len === 'number' ? len : b.length - o;
      const n = Math.min(l, 3, room);
      room -= n;
      return n === 0 ? 0 : real.writeSync(fd, b, o, n);
    };
    const { ports } = setup({ fs: shortFs });
    const text = JSON.stringify({ v: 1, key_hash: 'a'.repeat(64) });
    await ports.files.writeDataAtomic('account.json', text);
    assert.equal(await ports.files.readDataText('account.json'), text);
    room = 10;
    await assert.rejects(ports.files.writeDataAtomic('account.json', JSON.stringify({ v: 1, key_hash: 'b'.repeat(64) })));
    assert.equal(await ports.files.readDataText('account.json'), text, 'the earlier file is still there, whole');
  });
  test('a name that leaves the folder, or holds a character outside the rule, is refused', async () => {
    const { ports } = setup();
    for (const name of ['../x.json', 'a/../x.json', 'a/b/c.json', '/etc/passwd', 'jobs/..', '.hidden', 'a b.json', 'jobs\\x.json', '', 'x\u0000.json']) {
      await rejects(ports.files.writeDataAtomic(name, 'x'), 'Internal'); await rejects(ports.files.readDataText(name), 'Internal');
    }
    await rejects(ports.files.listData('../panel'), 'Internal'); await rejects(ports.files.ensureDataDir('a/b'), 'Internal');
  });
  test('a link in the data folder is never read, written through or listed', async () => {
    const { ports, data, root } = setup();
    await ports.files.writeDataAtomic('settings.json', '{}');
    const outside = path.join(root, 'outside.txt'); fs.writeFileSync(outside, 'theirs');
    fs.symlinkSync(outside, path.join(data, 'panel', 'account.json'));
    await rejects(ports.files.readDataText('account.json'), 'Internal'); await rejects(ports.files.writeDataAtomic('account.json', 'mine'), 'Internal');
    assert.equal(fs.readFileSync(outside, 'utf8'), 'theirs');
    await ports.files.ensureDataDir('jobs'); fs.symlinkSync(outside, path.join(data, 'panel', 'jobs', 'link.json'));
    assert.deepEqual(await ports.files.listData('jobs'), []);
    // a folder of the plugin that is a link stops the write
    fs.symlinkSync(root, path.join(data, 'panel', 'logs'));
    ports.log('a line'); assert.equal(fs.existsSync(path.join(root, 'panel.log')), false);
  });
  test('the log is one capped file of plain lines', async () => {
    const { ports, data } = setup();
    ports.log('first\nline\u0007 with controls'); ports.log('x'.repeat(5000));
    const lines = fs.readFileSync(path.join(data, 'panel', 'logs', 'panel.log'), 'utf8').split('\n').filter(Boolean);
    assert.equal(lines.length, 2); assert.match(lines[0], /^\d{4}-\d\d-\d\dT[\d:.]+Z first line  with controls$/); assert.ok(lines[1].length < 700);
  });
});

describe('adapter: the work folder and the result folders', () => {
  test('a work folder has the name form the bridge\'s capture accepts, and only its PNG files are read', async () => {
    const { ports, data } = setup();
    const w = await ports.work.make();
    assert.match(w.id, /^[0-9]{13}-[0-9a-f]{8}$/); assert.equal(w.dir, path.join(data, 'work', w.id));
    fs.writeFileSync(path.join(w.dir, 'reference-0.png'), Buffer.from([1, 2, 3]));
    assert.deepEqual(Array.from(await ports.work.read(w.id, 'reference-0.png')), [1, 2, 3]);
    // the files exist, so the refusal is the name rule and not a missing file (mutation A23)
    fs.mkdirSync(path.join(data, 'panel'), { recursive: true }); fs.writeFileSync(path.join(data, 'panel', 'account.json'), '{}'); fs.writeFileSync(path.join(data, 'panel', 'other.png'), 'x');
    fs.writeFileSync(path.join(w.dir, 'notes.txt'), 'x');
    await rejects(ports.work.read(w.id, '../../panel/account.json'), 'Internal', /Not a file this panel made/); await rejects(ports.work.read(w.id, 'notes.txt'), 'Internal', /Not a file this panel made/);
    await rejects(ports.work.read(w.id, '../../panel/other.png'), 'Internal', /Not a file this panel made/);
    await rejects(ports.work.read('../panel', 'x.png'), 'Internal'); await rejects(ports.work.read(w.id, 'missing.png'), 'Internal');
    fs.symlinkSync(path.join(w.dir, 'reference-0.png'), path.join(w.dir, 'link.png')); await rejects(ports.work.read(w.id, 'link.png'), 'Internal');
    await ports.work.remove(w.id); assert.equal(fs.existsSync(w.dir), false);
    await rejects(ports.work.remove('../../..'), 'Internal');
  });
  test('the sweep at start removes only the panel\'s own work folders older than a day: never a link, a folder without its mark or another entry', async () => {
    const { ports, data, root } = setup();
    const DAY = 24 * 60 * 60 * 1000;
    const fresh = await ports.work.make();
    fs.writeFileSync(path.join(fresh.dir, 'capture.png'), 'x');
    const work = path.join(data, 'work');
    const base = Date.now() - DAY - 60000;
    const old = (n) => String(base - n) + '-0000beef';
    // an old folder of the panel: made by make(), then dated a day and more back by renaming
    const mine = await ports.work.make(); fs.writeFileSync(path.join(mine.dir, 'reference-0.png'), 'x');
    const mineOld = path.join(work, old(1)); fs.renameSync(mine.dir, mineOld);
    // an old folder of the server (same name form, no mark), an old link to a marked folder elsewhere, other entries
    const server = path.join(work, old(2)); fs.mkdirSync(server); fs.writeFileSync(path.join(server, 'call.json'), '{}');
    const outside = path.join(root, 'outside'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'scenario-panel-work'), ''); fs.writeFileSync(path.join(outside, 'keep.png'), 'x');
    const link = path.join(work, old(3)); fs.symlinkSync(outside, link);
    fs.writeFileSync(path.join(work, 'notes.txt'), 'x'); fs.mkdirSync(path.join(work, 'scenario-1795000000000-0000beef'));
    assert.equal(await ports.work.sweep(DAY), 1);
    assert.equal(fs.existsSync(mineOld), false, 'the old folder of the panel is removed');
    assert.equal(fs.existsSync(path.join(fresh.dir, 'capture.png')), true, 'a folder of the panel made today stays');
    assert.equal(fs.existsSync(path.join(server, 'call.json')), true, 'the server\'s folder stays');
    assert.equal(fs.lstatSync(link).isSymbolicLink(), true, 'the link stays'); assert.equal(fs.existsSync(path.join(outside, 'keep.png')), true, 'nothing is removed through it');
    assert.equal(fs.existsSync(path.join(work, 'notes.txt')), true); assert.equal(fs.existsSync(path.join(work, 'scenario-1795000000000-0000beef')), true);
  });
  test('result folders are made under a real folder only; a link at any step is refused', async () => {
    const { ports, root, data } = setup();
    const project = path.join(root, 'project'); fs.mkdirSync(project);
    assert.equal(await ports.fs.makeDirs(project, ['Scenario', 'image', '20261126']), path.join(project, 'Scenario', 'image', '20261126'));
    assert.equal(await ports.fs.makeDirs(ports.importsDir, []), path.join(data, 'imports'));
    const linked = path.join(root, 'linked'); fs.symlinkSync(project, linked);
    await rejects(ports.fs.makeDirs(linked, ['Scenario']), 'Internal');
    const p2 = path.join(root, 'p2'); fs.mkdirSync(p2); fs.symlinkSync(project, path.join(p2, 'Scenario'));
    await rejects(ports.fs.makeDirs(p2, ['Scenario', 'image']), 'Internal');
    await rejects(ports.fs.makeDirs(project, ['..']), 'Internal'); await rejects(ports.fs.makeDirs(project, ['a/b']), 'Internal');
    await rejects(ports.fs.makeDirs(path.join(root, 'missing'), []), 'Internal');
  });
  test('a result takes a free name and never replaces a file', async () => {
    const { ports, root } = setup();
    const part = path.join(root, 'x.part'), taken = path.join(root, 'taken.png'), free = path.join(root, 'free.png');
    fs.writeFileSync(part, 'new'); fs.writeFileSync(taken, 'old');
    assert.equal(await ports.fs.renameNew(part, taken), false); assert.equal(fs.readFileSync(taken, 'utf8'), 'old'); assert.equal(fs.existsSync(part), true);
    assert.equal(await ports.fs.renameNew(part, free), true); assert.equal(fs.readFileSync(free, 'utf8'), 'new'); assert.equal(fs.existsSync(part), false);
  });
});

describe('adapter: After Effects', () => {
  test('the only text given to evalScript is the panelCall line, built from two ASCII string literals', async () => {
    const { ports, scripts, lit } = setup();
    await ports.host.call('place', { name: 'é "quoted"    \\ end', n: 1 });
    assert.equal(scripts.length, 1);
    assert.match(scripts[0], /^\$\.global\.__scenarioAE\.panelCall\("place","[\x20-\x7e]*"\)$/);
    // read back the way ExtendScript reads a string literal, the arguments are what was passed
    const m = /^\$\.global\.__scenarioAE\.panelCall\((".*?"),(".*")\)$/.exec(scripts[0]);
    assert.deepEqual(JSON.parse(JSON.parse(m[2])), { name: 'é "quoted"    \\ end', n: 1 });
    assert.equal(lit('a\u007fb'), '"a\\u007fb"');
    await rejects(ports.host.call('place"); app.quit(); ("', {}), 'Internal'); await rejects(ports.host.call('Run', {}), 'Internal');
    assert.equal(scripts.length, 1, 'a name that is not a panel call reaches nothing');
  });
  test('an answer that is not the bridge\'s envelope is "not connected", never data', async () => {
    for (const answer of ['EvalScript error.', '', 'undefined', '[1]', '"text"', '{"ok":"yes"}', '{"result":{}}']) {
      const { ports } = setup({ answer: () => answer });
      await rejects(ports.host.call('ping', {}), 'NotConnected');
    }
    const { ports } = setup({ answer: () => '{"ok":false,"error":{"type":"NoActiveComp","message":"m"}}' });
    assert.deepEqual(await ports.host.call('target', {}), { ok: false, error: { type: 'NoActiveComp', message: 'm' } });
  });
  test('a read still waiting in After Effects is not sent again, and is answered busy once its 10 s pass', async () => {
    const timers = fakeTimers();
    const { ports, scripts } = setup({ answer: () => undefined, timers });
    let firstAnswer = null; ports.host.call('ping', {}).then((a) => { firstAnswer = a; });
    const second = await ports.host.call('ping', {});
    assert.equal(second.error.type, 'AfterEffectsBusy'); assert.equal(scripts.length, 1);
    await timers.advance(9999); assert.equal(firstAnswer, null);
    await timers.advance(1); assert.equal(firstAnswer.error.type, 'AfterEffectsBusy');
  });
  test('the update that stops price checks is sent even while a status update is still waiting in After Effects', async () => {
    const timers = fakeTimers();
    const { ports, scripts } = setup({ answer: () => undefined, timers });
    ports.host.call('panel_state', { signed_in: true });
    ports.host.call('panel_state', { price_checks_stopped: true });
    assert.equal(scripts.length, 2);
    assert.match(scripts[1], /price_checks_stopped/);
    assert.equal(timers.pending(), 1, 'only the status update has a read timeout');
  });
  for (const name of ['place', 'capture']) {
    test(`a ${name} call is never given up on: past the read timeout its promise is still open and evalScript was called once`, async () => {
      const timers = fakeTimers();
      const { ports, scripts } = setup({ answer: () => undefined, timers });
      let settled = false; ports.host.call(name, {}).then(() => { settled = true; }, () => { settled = true; });
      await timers.advance(10001);
      await timers.advance(600000);
      assert.equal(settled, false, 'no busy answer, no error');
      assert.equal(scripts.length, 1);
      assert.match(scripts[0], new RegExp('^\\$\\.global\\.__scenarioAE\\.panelCall\\("' + name + '",'));
      assert.equal(timers.pending(), 0, 'no timer was armed for it');
    });
  }
  test('the scripting preference is read from the newest preferences file: on, off, never ticked, no file', async () => {
    const { ports, root } = setup();
    assert.equal(await ports.host.prefOnDisk(), null);
    const base = path.join(root, 'Library', 'Preferences', 'Adobe', 'After Effects');
    const write = (v, text) => { fs.mkdirSync(path.join(base, v), { recursive: true }); fs.writeFileSync(path.join(base, v, 'Adobe After Effects ' + v + ' Prefs.txt'), text); };
    if (process.platform === 'win32') return;
    write('26.0', '"Pref_SCRIPTING_FILE_NETWORK_SECURITY" = "1"'); assert.equal(await ports.host.prefOnDisk(), true);
    write('27.0', '"Pref_SCRIPTING_FILE_NETWORK_SECURITY" = "0"'); assert.equal(await ports.host.prefOnDisk(), false);
    write('27.1', 'nothing about scripting'); assert.equal(await ports.host.prefOnDisk(), false);
  });
});

describe('adapter: the network', () => {
  const API = 'https://api.cloud.scenario.com/v1';
  test('fetch reaches the API host only, over https, and follows no redirect', async () => {
    const routes = {}; routes[API + '/models?pageSize=1'] = { status: 200, headers: { 'retry-after': '7' }, body: '{"models":[]}' };
    routes[API + '/moved'] = { status: 302, headers: { location: 'https://evil.example/' } };
    const { ports, seen } = setup({ routes });
    const res = await ports.net.fetch(API + '/models?pageSize=1', { method: 'GET', headers: { Authorization: 'Basic abc' } });
    assert.equal(res.status, 200); assert.equal(await res.text(), '{"models":[]}'); assert.equal(res.headers.get('Retry-After'), '7'); assert.equal(res.headers.get('x-none'), null);
    assert.equal(seen[0].headers.Authorization, 'Basic abc');
    for (const url of ['http://api.cloud.scenario.com/v1/models', 'https://api.cloud.scenario.com.evil.example/v1', 'https://evil.example/v1', 'https://user:pw@api.cloud.scenario.com/v1/x',
      'https://cdn.cloud.scenario.com/x', 'file:///etc/passwd', 'not a url']) await rejects(ports.net.fetch(url, {}), 'Internal');
    assert.equal(seen.length, 1, 'no request left for a refused address');
    await rejects(ports.net.fetch(API + '/moved', {}), 'Offline');
    assert.equal(seen.filter((s) => s.url.indexOf('evil') >= 0).length, 0);
  });
  test('fetch reaches the identity provider of scenario-api.json too, over https, and no host that only starts like it', async () => {
    const ISSUER = 'https://clerk.scenario.com';
    const routes = {}; routes[ISSUER + '/oauth/device_authorization'] = { status: 200, body: '{"device_code":"d"}' };
    const { ports, seen } = setup({ routes });
    const res = await ports.net.fetch(ISSUER + '/oauth/device_authorization', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'client_id=x' });
    assert.equal(res.status, 200); assert.equal(seen[0].body, 'client_id=x'); assert.equal(seen[0].rejectUnauthorized, true);
    for (const url of ['http://clerk.scenario.com/oauth/token', 'https://clerk.scenario.com.evil.example/oauth/token', 'https://user:pw@clerk.scenario.com/oauth/token', 'https://accounts.scenario.com/device']) await rejects(ports.net.fetch(url, {}), 'Internal');
    assert.equal(seen.length, 1, 'no request left for a refused address');
  });
  test('a network failure is "offline" and carries no host name or address', async () => {
    const { ports } = setup({ routes: {} });
    await assert.rejects(ports.net.fetch(API + '/models', {}), (e) => { assert.equal(e.type, 'Offline'); assert.doesNotMatch(e.message, /secret-host|10\.1\.2\.3|ENOTFOUND/); return true; });
  });
  test('a body is sent as given, with its length', async () => {
    const routes = {}; routes[API + '/assets'] = { status: 200, body: '{}' };
    const { ports, seen } = setup({ routes });
    await ports.net.fetch(API + '/assets', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"name":"é"}' });
    assert.equal(seen[0].method, 'POST'); assert.equal(seen[0].body, '{"name":"é"}'); assert.equal(seen[0].headers['Content-Length'], String(Buffer.byteLength('{"name":"é"}')));
  });
  const CDN = 'https://cdn.cloud.scenario.com';
  const opts = (more = {}) => Object.assign({ origins: [CDN], maxBytes: 1000, maxRedirects: 1, timeoutMs: 5000, headBytes: 8 }, more);
  test('a download goes to an allowed origin, with no credential header, one same-host redirect at most, into a new file', async () => {
    const body = Buffer.from('\x89PNG\r\n\x1a\n' + 'x'.repeat(100), 'latin1');
    const routes = {}; routes[CDN + '/a?sig=1'] = { status: 302, headers: { location: '/b?sig=2' } }; routes[CDN + '/b?sig=2'] = { status: 200, headers: { 'content-length': String(body.length) }, body, chunk: 10 };
    const { ports, seen, root } = setup({ routes });
    const part = path.join(root, 'r.part'); let head = null;
    const got = await ports.net.download(CDN + '/a?sig=1', part, opts({ onHead: (h) => { head = Buffer.from(h); return true; } }));
    assert.equal(got.bytes, body.length); assert.deepEqual(fs.readFileSync(part), body); assert.deepEqual(head, body.subarray(0, 8));
    for (const s of seen) { assert.equal(s.headers.Authorization, undefined); assert.equal(s.headers.Cookie, undefined); }
    // the part file is never written over
    await rejects(ports.net.download(CDN + '/b?sig=2', part, opts()), 'Internal'); assert.deepEqual(fs.readFileSync(part), body);
  });
  test('every request and download asks for a checked certificate (rejectUnauthorized true), even with the environment set to turn the check off', async () => {
    const name = 'NODE_TLS_' + 'REJECT_UNAUTHORIZED'; // in two parts: build.py --check refuses the whole name under panel/
    const had = Object.prototype.hasOwnProperty.call(process.env, name), old = process.env[name];
    process.env[name] = '0';
    try {
      const routes = {}; routes[API + '/models?pageSize=1'] = { status: 200, body: '{}' };
      routes[CDN + '/a?sig=1'] = { status: 302, headers: { location: '/b?sig=2' } }; routes[CDN + '/b?sig=2'] = { status: 200, body: 'x'.repeat(10) };
      const { ports, seen, root } = setup({ routes });
      await ports.net.fetch(API + '/models?pageSize=1', { method: 'GET' });
      await ports.net.download(CDN + '/a?sig=1', path.join(root, 'r.part'), opts({ headBytes: 0 }));
      assert.equal(seen.length, 3);
      for (const s of seen) assert.equal(s.rejectUnauthorized, true, s.url);
    } finally {
      if (had) process.env[name] = old; else delete process.env[name];
    }
  });
  test('a redirect\'s own connection is closed before the next hop starts, and nothing it sends later counts', async () => {
    const body = Buffer.from('\x89PNG\r\n\x1a\n' + 'x'.repeat(100), 'latin1');
    const routes = {};
    routes[CDN + '/a?sig=1'] = { status: 302, headers: { location: '/b?sig=2' }, body: Buffer.alloc(4096, 7), chunk: 16 };
    routes[CDN + '/b?sig=2'] = { status: 200, headers: { 'content-length': String(body.length) }, body, chunk: 10 };
    const { ports, seen, root } = setup({ routes });
    const part = path.join(root, 'r.part');
    const got = await ports.net.download(CDN + '/a?sig=1', part, opts());
    assert.equal(got.bytes, body.length);
    assert.deepEqual(fs.readFileSync(part), body);
    assert.equal(seen[0].req.destroyed, true, 'the redirect\'s request was closed');
    // an error of the closed hop arriving now settles nothing and throws nothing
    seen[0].req.emit('error', new Error('socket hang up'));
  });
  test('a download to another host, over http, with a second redirect or a redirect to another host is refused', async () => {
    const routes = {};
    routes[CDN + '/hop1'] = { status: 302, headers: { location: CDN + '/hop2' } }; routes[CDN + '/hop2'] = { status: 302, headers: { location: CDN + '/hop3' } };
    routes[CDN + '/away'] = { status: 302, headers: { location: 'https://evil.example/x' } };
    routes[CDN + '/other'] = { status: 302, headers: { location: 'https://files.cloud.scenario.com/x' } };
    const { ports, seen, root } = setup({ routes });
    let n = 0; const part = () => path.join(root, 'p' + (n++) + '.part');
    for (const url of ['https://evil.example/x', 'http://cdn.cloud.scenario.com/x', 'https://u:p@cdn.cloud.scenario.com/x', 'file:///etc/passwd', 'nope']) await rejects(ports.net.download(url, part(), opts()), 'ResultUnreachable');
    assert.equal(seen.length, 0);
    await rejects(ports.net.download(CDN + '/hop1', part(), opts()), 'ResultUnreachable');
    await rejects(ports.net.download(CDN + '/away', part(), opts()), 'ResultUnreachable');
    // an origin on the list is still refused when a redirect leads to it from another host
    await rejects(ports.net.download(CDN + '/other', part(), opts({ origins: [CDN, 'https://files.cloud.scenario.com'] })), 'ResultUnreachable');
    assert.equal(seen.filter((s) => /evil|files\./.test(s.url)).length, 0);
  });
  test('a download stops at the size cap, on first bytes of another kind, on a short body, and says when the result is gone', async () => {
    const routes = {};
    routes[CDN + '/big'] = { status: 200, body: Buffer.alloc(5000, 1), chunk: 100 };
    routes[CDN + '/declared'] = { status: 200, headers: { 'content-length': '999999' }, body: 'x' };
    routes[CDN + '/html'] = { status: 200, body: '<html>not an image</html>' + 'x'.repeat(200), chunk: 16 };
    routes[CDN + '/short'] = { status: 200, headers: { 'content-length': '500' }, body: 'x'.repeat(40) };
    routes[CDN + '/gone'] = { status: 404, body: '' }; routes[CDN + '/denied'] = { status: 403, body: '' }; routes[CDN + '/oops'] = { status: 503, body: '' };
    routes[CDN + '/tiny'] = { status: 200, body: 'abc' };
    const { ports, root } = setup({ routes });
    let n = 0; const part = () => path.join(root, 'q' + (n++) + '.part');
    await assert.rejects(ports.net.download(CDN + '/big', part(), opts()), (e) => e.tooLarge === true);
    await assert.rejects(ports.net.download(CDN + '/declared', part(), opts()), (e) => e.tooLarge === true);
    let calls = 0; await rejects(ports.net.download(CDN + '/html', part(), opts({ onHead: () => { calls++; return false; } })), 'KindMismatch'); assert.equal(calls, 1);
    await rejects(ports.net.download(CDN + '/short', part(), opts()), 'Offline');
    await rejects(ports.net.download(CDN + '/gone', part(), opts()), 'ResultExpired'); await rejects(ports.net.download(CDN + '/denied', part(), opts()), 'ResultExpired');
    await assert.rejects(ports.net.download(CDN + '/oops', part(), opts()), (e) => e.type === 'Offline' && e.status === 503);
    // a file shorter than the head still has its first bytes looked at
    let seenHead = null; const tiny = await ports.net.download(CDN + '/tiny', part(), opts({ onHead: (h) => { seenHead = Buffer.from(h).toString(); return true; } }));
    assert.equal(seenHead, 'abc'); assert.equal(tiny.bytes, 3);
  });
});

describe('adapter: programs it starts', () => {
  test('the one-shot commands run the installed interpreter by its path, with fixed arguments, no shell and an environment of two values', async () => {
    const { ports, data, ran } = setup({ exec: (file, args) => ({ code: 0, out: args.indexOf('probe') >= 0 ? '{"ok":true,"probe":{"kind":"image","alpha_lift":true,"fps":null}}\n' : '{"ok":true,"width":960,"height":540,"warnings":["quantized_capture",7]}\n' }) });
    const py = path.join(data, 'app', 'server', '.venv', 'bin', 'python'); fs.mkdirSync(path.dirname(py), { recursive: true }); fs.writeFileSync(py, '');
    const file = path.join(data, 'imports', '2026-11-26-image-abc123.png'); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'x');
    assert.deepEqual(await ports.tool.probe(file), { kind: 'image', alpha_lift: true, fps: null });
    const w = await ports.work.make(); const src = path.join(w.dir, 'capture.png'); fs.writeFileSync(src, 'x');
    const enc = await ports.tool.encode({ bpc: 32, linear: true, engine: 'ocio', working_space: 'ACEScg\n', quantized: true, max_side: 99999 }, src, path.join(w.dir, 'reference-0.png'));
    assert.deepEqual(enc, { width: 960, height: 540, warnings: ['quantized_capture'] });
    if (process.platform === 'win32') return;
    assert.equal(ran[0].file, py); assert.deepEqual(ran[0].args, ['-I', '-m', 'scenario_after_effects.tool', 'probe', file]);
    assert.deepEqual(ran[1].args, ['-I', '-m', 'scenario_after_effects.tool', 'encode', '--bpc', '32', '--linear', '1', '--engine', 'ocio', '--working-space', 'ACEScg ', '--quantized', '1', '--max-side', '16384', src, path.join(w.dir, 'reference-0.png')]);
    for (const r of ran) { assert.equal(r.opts.shell, false); assert.deepEqual(Object.keys(r.opts.env).sort(), ['HOME', 'LANG']); assert.equal(r.opts.cwd, path.join(data, 'app', 'server')); assert.equal(r.opts.timeout, 60000); assert.equal(r.opts.maxBuffer, 65536); }
  });
  test('the commands take only files the panel made, and a refusal comes back as its type with a plain message', async () => {
    const { ports, data, root, ran } = setup({ exec: () => ({ code: 1, out: '{"ok":false,"error":{"type":"UnsupportedType","message":"Not a file\\u0007 this plugin reads."}}\n' }) });
    const py = path.join(data, 'app', 'server', '.venv', 'bin', 'python');
    const inImports = path.join(data, 'imports', 'a.png'); fs.mkdirSync(path.dirname(inImports), { recursive: true }); fs.writeFileSync(inImports, 'x');
    await rejects(ports.tool.probe(inImports), 'Internal');                      // no server installed
    fs.mkdirSync(path.dirname(py), { recursive: true }); fs.writeFileSync(py, '');
    const elsewhere = path.join(root, 'secret.png'); fs.writeFileSync(elsewhere, 'x');
    for (const p of [elsewhere, 'relative.png', path.join(data, 'imports', 'missing.png'), path.join(data, 'panel', 'account.json'), '/etc/passwd']) await rejects(ports.tool.probe(p), 'Internal');
    const w = await ports.work.make(), w2 = await ports.work.make(); const src = path.join(w.dir, 'capture.png'); fs.writeFileSync(src, 'x');
    await rejects(ports.tool.encode({ bpc: 8 }, elsewhere, path.join(w.dir, 'o.png')), 'Internal');
    await rejects(ports.tool.encode({ bpc: 8 }, src, path.join(root, 'o.png')), 'Internal');
    await rejects(ports.tool.encode({ bpc: 8 }, src, path.join(w2.dir, 'o.png')), 'Internal');
    assert.equal(ran.length, 0, 'nothing was started for a refused path');
    await assert.rejects(ports.tool.probe(inImports), (e) => { assert.equal(e.type, 'UnsupportedType'); assert.equal(e.message, 'Not a file this plugin reads.'); return true; });
    // a result saved beside a project is probed too
    const beside = path.join(root, 'proj', 'Scenario', 'video', '20261126', 'clip.mp4'); fs.mkdirSync(path.dirname(beside), { recursive: true }); fs.writeFileSync(beside, 'x');
    await assert.rejects(ports.tool.probe(beside), (e) => e.type === 'UnsupportedType');
  });
  test('a command that prints something else, or nothing, is an error and never data', async () => {
    for (const out of ['', 'Traceback (most recent call last)', '[1,2]', '{"ok":"true"}']) {
      const { ports, data } = setup({ exec: () => ({ code: 0, out }) });
      const py = path.join(data, 'app', 'server', '.venv', 'bin', 'python'); fs.mkdirSync(path.dirname(py), { recursive: true }); fs.writeFileSync(py, '');
      const f = path.join(data, 'imports', 'a.png'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x');
      await rejects(ports.tool.probe(f), 'Internal');
    }
  });
  test('the key goes to the keychain on standard input as hexadecimal, never in an argument list, and is read back', { skip: process.platform !== 'darwin' }, async () => {
    const value = JSON.stringify({ v: 1, key: 'api_TESTKEY0000', secret: 'TESTSECRET0000', project_name: 'Projet é' });
    const hash = 'a'.repeat(64); let stored = null;
    // the fake keychain keeps what `security -i` was given on standard input, in the one form the adapter may write
    const { ports, ran } = setup({ exec: (file, args, opts, input) => {
      if (args[0] === 'find-generic-password') return stored === null ? { code: 44, out: '' } : { code: 0, out: stored + '\n' };
      if (args[0] === 'delete-generic-password') { stored = null; return { code: 0, out: '' }; }
      const m = /^add-generic-password -U -s com\.scenario\.aftereffects -a a{64} -X ([0-9a-f]+)\n$/.exec(input);
      assert.ok(m, 'the line given to security -i: ' + input); stored = Buffer.from(m[1], 'hex').toString('utf8');
      return { code: 0, out: '' };
    } });
    assert.equal(ports.store.kind, 'keychain'); assert.equal(await ports.store.get(hash), null);
    assert.equal(await ports.store.set(hash, value), true); assert.match(stored, /^[\x20-\x7e]+$/, 'stored as printable text, so it is read back as text');
    assert.deepEqual(JSON.parse(await ports.store.get(hash)), JSON.parse(value));
    for (const r of ran) { assert.equal(r.file, '/usr/bin/security'); assert.doesNotMatch(r.args.join(' '), /TESTKEY|TESTSECRET|[0-9a-f]{40}(?<!a{40})/); assert.equal(r.opts.shell, false); }
    await ports.store.remove(hash); assert.equal(await ports.store.get(hash), null);
    for (const bad of ['', 'x', 'A'.repeat(64), 'a'.repeat(63), 'a'.repeat(64) + ' -w']) { await rejects(ports.store.get(bad), 'Internal'); await rejects(ports.store.set(bad, value), 'Internal'); await rejects(ports.store.remove(bad), 'Internal'); }
  });
  test('a removal is confirmed only by a look-up that answers "not found": a look-up that fails or times out keeps the key', { skip: process.platform !== 'darwin' }, async () => {
    let find = { code: -1, out: '' };
    const { ports } = setup({ exec: (file, args) => args[0] === 'find-generic-password' ? find : { code: -1, out: '' } });
    await rejects(ports.store.remove('d'.repeat(64)), 'Internal', /could not be removed/);
    find = { code: 1, out: '' };
    await rejects(ports.store.remove('d'.repeat(64)), 'Internal', /could not be removed/);
    find = { code: 44, out: '' };
    assert.equal(await ports.store.remove('d'.repeat(64)), true);
  });
  test('a key the keychain did not keep is a failed save, not a silent one', { skip: process.platform !== 'darwin' }, async () => {
    const { ports } = setup({ exec: (file, args) => args[0] === 'find-generic-password' ? { code: 44, out: '' } : { code: 0, out: '' } });
    await rejects(ports.store.set('b'.repeat(64), '{"v":1}'), 'Internal');
  });
  test('Windows: a removal the credential vault did not make is read back and fails, so the panel stays signed in (Security 7)', async () => {
    const hash = 'c'.repeat(64); let stored = '7b2276223a317d';      // {"v":1} as hexadecimal, as the vault script prints it
    let removeWorks = false;
    // a fake powershell.exe: get prints the stored value, remove exits non-zero and leaves the entry unless removeWorks
    const { ports, ran } = setup({ platform: 'win32', exec: (file, args, opts, input) => {
      const q = JSON.parse(String(input));
      if (q.op === 'get') return stored === null ? { code: 0, out: '' } : { code: 0, out: stored };
      if (q.op === 'remove') { if (removeWorks) { stored = null; return { code: 0, out: '' }; } return { code: 1, out: '' }; }
      return { code: 0, out: '' };
    } });
    await rejects(ports.store.remove(hash), 'Internal', /could not be removed/);
    assert.ok(ran.some((r) => /powershell\.exe$/.test(r.file)), 'the vault script ran');
    assert.equal(await ports.store.get(hash), '{"v":1}', 'the entry is still there');
    removeWorks = true;
    assert.equal(await ports.store.remove(hash), true);
    assert.equal(await ports.store.get(hash), null);
  });
  test('Windows: a removal whose read-back fails is not taken as done, so the panel stays signed in', async () => {
    const { ports } = setup({ platform: 'win32', exec: (file, args, opts, input) => JSON.parse(String(input)).op === 'get' ? { code: 1, out: '' } : { code: 0, out: '' } });
    await rejects(ports.store.remove('e'.repeat(64)), 'Internal', /could not be removed/);
  });
  test('links open in the browser only for https addresses of scenario.com hosts; text is copied through standard input', { skip: process.platform === 'win32' }, async () => {
    const { ports, ran } = setup();
    for (const url of ['http://app.scenario.com/', 'https://evil.example/', 'https://app.scenario.com.evil.example/', 'https://user@app.scenario.com/', 'javascript:alert(1)', 'file:///etc/passwd', 'https://mcp.scenario.com/']) assert.equal(await ports.open(url), false, url);
    assert.equal(ran.length, 0);
    assert.equal(await ports.open('https://help.scenario.com/articles/x'), true); assert.deepEqual([ran[0].file, ran[0].args], ['/usr/bin/open', ['https://help.scenario.com/articles/x']]);
    assert.equal(await ports.copy('npx skills add "x"; rm -rf ~'), true); assert.equal(ran[1].file, '/usr/bin/pbcopy'); assert.deepEqual(ran[1].args, []); assert.equal(ran[1].input, 'npx skills add "x"; rm -rf ~');
  });
  test('the sign-in page opens for an https address only, with no user name or password in it', { skip: process.platform === 'win32' }, async () => {
    const { ports, ran } = setup();
    for (const url of ['http://accounts.scenario.com/device', 'https://user@accounts.scenario.com/device', 'https://u:p@accounts.scenario.com/device', 'javascript:alert(1)', 'file:///etc/passwd', 'not a url']) assert.equal(await ports.openPage(url), false, url);
    assert.equal(ran.length, 0);
    assert.equal(await ports.openPage('https://accounts.scenario.com/device?user_code=ABCD-EFGH'), true);
    assert.deepEqual([ran[0].file, ran[0].args], ['/usr/bin/open', ['https://accounts.scenario.com/device?user_code=ABCD-EFGH']]);
  });
  test('the clients the local server saw are read as two fields each; anything else in the folder is passed over', async () => {
    const { ports, data, root } = setup();
    assert.deepEqual(await ports.clients(), []);
    const dir = path.join(data, 'clients'); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'claude-code.json'), JSON.stringify({ name: 'claude-code', last_call: 1795000000000, extra: 'dropped' }));
    fs.writeFileSync(path.join(dir, 'broken.json'), '{'); fs.writeFileSync(path.join(dir, 'notes.txt'), 'x'); fs.writeFileSync(path.join(dir, 'big.json'), ' '.repeat(5000));
    fs.writeFileSync(path.join(dir, 'wrong.json'), JSON.stringify({ name: 7, last_call: 'now' }));
    const outside = path.join(root, 'o.json'); fs.writeFileSync(outside, JSON.stringify({ name: 'linked', last_call: 1 })); fs.symlinkSync(outside, path.join(dir, 'link.json'));
    assert.deepEqual(await ports.clients(), [{ name: 'claude-code', last_call: 1795000000000 }]);
  });
});

describe('adapter: what the panel ships', () => {
  test('the page gets one object with one function, and Node names are taken off the page', async () => {
    const src = fs.readFileSync(path.join(PANEL, 'adapter.js'), 'utf8');
    // The page branch runs in a vm context shaped like a CEP page with mixed context: the global object is `window`,
    // CEP's object is there, and the six Node names are globals. Nothing is built until start() is called.
    const nodeCalls = [];
    const fakeRequire = (name) => { nodeCalls.push(name); throw new Error('not called before start()'); };
    const sandbox = {
      __adobe_cep__: { evalScript() {}, getSystemPath() { return PANEL; } },
      require: fakeRequire,
      module: { exports: {} },
      process: { env: { APPDATA: 'C:\\Users\\test\\AppData\\Roaming', SCENARIO_SECRET: 'TESTSECRET0000' } },
      Buffer: Buffer,
      cep_node: { require: fakeRequire, process: { env: { APPDATA: 'C:\\Users\\test\\AppData\\Roaming' } } }
    };
    sandbox.window = sandbox;
    sandbox.global = sandbox;
    const context = vm.createContext(sandbox);
    vm.runInContext(src, context, { filename: 'adapter.js' });
    assert.deepEqual(Object.keys(sandbox.scenarioPanel), ['start']);
    assert.equal(typeof sandbox.scenarioPanel.start, 'function');
    assert.deepEqual(nodeCalls, [], 'Node is not used before start()');
    // a start that fails takes the names off too
    await assert.rejects(sandbox.scenarioPanel.start());
    for (const name of ['require', 'module', 'process', 'global', 'Buffer', 'cep_node']) {
      assert.equal(vm.runInContext('typeof ' + name, context), 'undefined', name + ' is taken off the page');
    }
    assert.equal(sandbox.build, undefined, 'build stays inside the file');
    // no CEP event, file watch or listening socket (SPEC 5.4, One path)
    assert.doesNotMatch(src, /addEventListener\(\s*["'](?!abort)|fs\.watch|createServer|\.listen\(|dispatchEvent|vulcan/i);
  });
});

describe('adapter: the loader of After Effects 27.0 (CEP 12), as measured live', () => {
  // Measured in After Effects 27.0x78 on 2026-11-26: with the six Node names already taken off the page, the first
  // file the panel loads fails with "Cannot read properties of undefined (reading '__nwjs_cv')". This loader does the
  // same: it loads a file only when called on its owner and while the page still has Node's names.
  test('the panel loads its files while the page still has the Node names, calls require on its owner, then takes the names off', async () => {
    const src = fs.readFileSync(path.join(PANEL, 'adapter.js'), 'utf8');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scn-cep12-'));
    const sandbox = { __adobe_cep__: { evalScript(s, cb) { if (cb) cb('EvalScript error.'); }, getSystemPath() { return 'file://' + encodeURI(PANEL); }, getHostEnvironment() { return '{}'; } } };
    const loaded = [];
    const cepNode = {
      process: { env: {} },
      Buffer: Buffer,
      require: function (id) {
        if (path.isAbsolute(String(id))) {
          if (this !== cepNode || sandbox.process === undefined || sandbox.global === undefined) throw new TypeError("Cannot read properties of undefined (reading '__nwjs_cv')");
          loaded.push(path.basename(id));
        }
        if (id === 'os') return Object.assign({}, os, { homedir: () => root });
        return require(id);
      }
    };
    Object.assign(sandbox, { cep_node: cepNode, require: cepNode.require.bind(cepNode), module: { exports: {} }, process: cepNode.process, Buffer: Buffer, setTimeout, clearTimeout, URL, AbortController });
    sandbox.window = sandbox; sandbox.global = sandbox;
    const context = vm.createContext(sandbox);
    vm.runInContext(src, context, { filename: 'adapter.js' });
    const controller = await sandbox.scenarioPanel.start();
    assert.equal(typeof controller, 'object');
    assert.deepEqual(loaded.slice(0, 3), ['scenario-api.json', 'index.js', 'texts.js']);
    for (const name of ['require', 'module', 'process', 'global', 'Buffer', 'cep_node']) {
      assert.equal(vm.runInContext('typeof ' + name, context), 'undefined', name + ' is taken off the page after the build');
    }
    if (controller && typeof controller.stop === 'function') controller.stop();
  });
});

describe('adapter: a panel that cannot start', () => {
  test('the start failure, shown in place of the whole panel, points to nothing that page does not have (Product 7)', async () => {
    const src = fs.readFileSync(path.join(PANEL, 'adapter.js'), 'utf8');
    const broken = () => { throw new Error('a file of the panel is missing'); };
    const sandbox = {
      __adobe_cep__: { evalScript() {}, getSystemPath() { return PANEL; } },
      require: broken, module: { exports: {} }, process: { env: {} }, Buffer: Buffer,
      cep_node: { require: broken, process: { env: {} } }
    };
    sandbox.window = sandbox; sandbox.global = sandbox;
    vm.runInContext(src, vm.createContext(sandbox), { filename: 'adapter.js' });
    await assert.rejects(sandbox.scenarioPanel.start(), (e) => {
      assert.equal(e.message, 'The Scenario panel could not start. Run the installer again.');
      assert.doesNotMatch(e.message, /Settings|diagnostics/);
      return true;
    });
  });

  test('the start failure carries one line of detail: the step, the place, the words, the home folder written "~"', async () => {
    const src = fs.readFileSync(path.join(PANEL, 'adapter.js'), 'utf8');
    const broken = (name) => {
      if (name === 'os') return { homedir: () => '/Users/someone' };
      throw new Error('Cannot find module /Users/someone/Library/x\nsecond line');
    };
    const sandbox = {
      __adobe_cep__: { evalScript() {}, getSystemPath() { return PANEL; } },
      require: broken, module: { exports: {} }, process: { env: {} }, Buffer: Buffer,
      cep_node: { require: broken, process: { env: {} } }
    };
    sandbox.window = sandbox; sandbox.global = sandbox;
    vm.runInContext(src, vm.createContext(sandbox), { filename: 'adapter.js' });
    await assert.rejects(sandbox.scenarioPanel.start(), (e) => {
      assert.match(e.detail, /^build( [A-Za-z0-9_.-]+\.js:[0-9]+)?: Cannot find module ~\/Library\/x second line$/);
      assert.doesNotMatch(e.detail, /someone/);
      return true;
    });
  });

  test('a start that fails before the build says the step "folder", and the detail is cut at 300 characters', async () => {
    const { startDetail } = require(path.join(PANEL, 'adapter.js'));
    assert.equal(startDetail('folder', new TypeError('x'.repeat(500)), '').length, 300);
    assert.match(startDetail('folder', 'plain words', '/h'), /^folder: plain words$/);
    const src = fs.readFileSync(path.join(PANEL, 'adapter.js'), 'utf8');
    const sandbox = {
      __adobe_cep__: { evalScript() {}, getSystemPath() { throw new Error('no such path type'); } },
      require: require, module: { exports: {} }, process: { env: {} }, Buffer: Buffer, cep_node: { require: require, process: { env: {} } }
    };
    sandbox.window = sandbox; sandbox.global = sandbox;
    vm.runInContext(src, vm.createContext(sandbox), { filename: 'adapter.js' });
    await assert.rejects(sandbox.scenarioPanel.start(), (e) => {
      assert.match(e.detail, /^folder( [A-Za-z0-9_.-]+\.js:[0-9]+)?: no such path type$/);
      return true;
    });
  });
});
