"use strict";
// Fake ports for the controller tests (core/controller.js create(ports)).
// Nothing here opens a socket, touches the disk or talks to After Effects.
//
//   net.fetch   the mock Scenario of mock-scenario.js, routed here: a POST to
//               /v1/generate/custom/<id> with "?dryRun=true" is a price check,
//               any other POST to /v1/generate is a paid request and is
//               counted; POST /v1/assets is the reference upload; GET
//               /v1/jobs/<id> and /v1/assets/<id> serve the runner.
//   host        After Effects through panelCall: ping, settings_get,
//               settings_set, panel_state, target, hold, capture, place,
//               find_tag, with scripted answers per name and a log of calls.
//   tool        encode (writes a PNG of a scripted size into the work
//               folder) and probe.
//   work        make, read, remove, all recorded.
//   files       the data folder of fakes-jobs.js (ledger, account.json,
//               settings.json), in memory.
//   clock       a clock and timers moved by hand (fakes-jobs.js).
//
// Every value is fake: the key is api_TESTKEY0000, never a real one.

const path = require("node:path");
const controllerMod = require("../../core/controller.js");
const accountMod = require("../../core/auth/account.js");
const clientMod = require("../../core/scenario/client.js");
const { createMockScenario, answers, projectRecord, fakeStore } = require("./mock-scenario.js");
const { installOAuth } = require("./mock-oauth.js");
const { createClock, createRandom, createDataFolder, createFiles, createNet, flush, HEAD, fileOf } = require("./fakes-jobs.js");

const KEY = "api_TESTKEY0000";
const SECRET = "secret_TESTSECRET0000";
const KEY_HASH = accountMod.keyHash(KEY);
const BASIC = clientMod.basicToken({ key: KEY, secret: SECRET });
const PROMPT = "a lighthouse at dusk, TESTPROMPT0001";
const PROJECT_PATH = "/Users/test/Projects/spot.aep";
const VERSION = controllerMod.VERSION;
const DRY = "?dryRun=true";

// A price check's query: the flag alone, or with the project of a browser sign-in after it.
function isDry(r) {
  return r.search === DRY || /^\?dryRun=true&projectId=[^&]+$/.test(r.search);
}

// A PNG of the given size in pixels and in bytes (header and IHDR only).
function png(width, height, length = 64) {
  const b = new Uint8Array(Math.max(length, 24));
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  b[16] = (width >>> 24) & 255;
  b[17] = (width >>> 16) & 255;
  b[18] = (width >>> 8) & 255;
  b[19] = width & 255;
  b[20] = (height >>> 24) & 255;
  b[21] = (height >>> 16) & 255;
  b[22] = (height >>> 8) & 255;
  b[23] = height & 255;
  return b;
}

// The bridge's description of a target: one footage layer in a saved project.
function target(over = {}) {
  const t = {
    project: { saved: true, path: PROJECT_PATH, name: "spot.aep" },
    comp: { id: 1, name: "Main", width: 1920, height: 1080, fps: 24, work_start: 0, work_end: 5 },
    selected: 1,
    layer: { id: 7, name: "Plate", type: "footage", placeholder: false, source_name: "plate.mov", source_users: 1, width: 1920, height: 1080, in_s: 0, out_s: 5, covers_frame: true, guide: false, hidden: false, zero_opacity: false, track_matte: false }
  };
  if (over.project) Object.assign(t.project, over.project);
  if (over.comp === null) t.comp = null;
  else if (over.comp) Object.assign(t.comp, over.comp);
  if (over.layer === null) t.layer = null;
  else if (over.layer) Object.assign(t.layer, over.layer);
  if (over.selected !== undefined) t.selected = over.selected;
  return t;
}

function clone(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

// ---- After Effects through panelCall

function createHostFake(world) {
  const log = [];
  const queues = {};
  const state = {
    version: VERSION,
    scripting_pref: true,
    price_checks_stopped: false,
    target: target(),
    bridge: { leave_prompts: false, leave_prices: false, agents_may_modify: false, agents_may_switch_renderer: false, available: true },
    pref_on_disk: null,
    hold_token: "holdtoken_TEST0001",
    capture: {}
  };
  function defaults(name, args) {
    switch (name) {
      case "ping":
        return { ok: true, result: { version: state.version, scripting_pref: state.scripting_pref, panel: { price_checks_stopped: state.price_checks_stopped } } };
      case "settings_get":
        return { ok: true, result: clone(state.bridge) };
      case "settings_set":
        state.bridge[args.name] = args.value;
        return { ok: true, result: clone(state.bridge) };
      case "panel_state":
        return { ok: true, result: {} };
      case "target":
        return state.target ? { ok: true, result: clone(state.target) } : { ok: false, error: { type: "NoComp", message: "no comp" } };
      case "hold":
        return { ok: true, result: { token: state.hold_token } };
      case "capture":
        return { ok: true, result: Object.assign({ path: args.dir + "/capture.png", bpc: 8, linearized: false, color_engine: "adobe", working_space: "sRGB IEC61966-2.1", quantized: false, width: 1920, height: 1080 }, state.capture) };
      case "place":
        return { ok: true, result: { comp_id: 1, comp_name: "Main", layer_id: 8, undo_name: "Scenario: Place image" } };
      case "find_tag":
        return { ok: true, result: { found: false } };
      default:
        return { ok: false, error: { type: "Internal", message: "unknown call" } };
    }
  }
  return {
    log,
    queues,
    state,
    // Scripts the next answers for one call name (the last one stays). An
    // answer is an object, an Error to throw, or a function(args) that may
    // return a promise (an answer that comes when the test says).
    on(name, ...list) {
      queues[name] = list;
    },
    async call(name, args) {
      log.push({ name, args: clone(args) });
      if (world.onHostCall) world.onHostCall(name, args);
      const q = queues[name];
      if (q && q.length) {
        const a = q.length > 1 ? q.shift() : q[0];
        const v = typeof a === "function" ? await a(args) : a;
        if (v instanceof Error) throw v;
        return clone(v);
      }
      return defaults(name, args);
    },
    async prefOnDisk() {
      return state.pref_on_disk;
    },
    calls: (name) => log.filter((c) => c.name === name)
  };
}

// ---- the world

// opts: { signedIn (default true), target, platform, clients }
function createWorld(opts = {}) {
  const world = {};
  const clock = createClock();
  const data = createDataFolder();
  const store = fakeStore({ kind: opts.storeKind || "keychain" });
  const dl = createFiles();
  const net = createNet(dl);
  const mock = createMockScenario({ accounts: [{ key: KEY, secret: SECRET, projects: [projectRecord(KEY)] }] });
  const host = createHostFake(world);
  if (opts.target !== undefined) host.state.target = opts.target;
  const random = createRandom();

  // Scenario's answers, consumed in turn (the last one stays); a function
  // gets the request. Defaults: a 12 CU price, an accepted job, an asset.
  const scen = { prices: [], paid: [], uploads: [], jobs: [], beforePaid: [], beforePrice: [] };
  function take(list) {
    if (!list.length) return undefined;
    return list.length > 1 ? list.shift() : list[0];
  }
  const fallback = (r) => {
    if (r.method === "POST" && /^\/v1\/generate\//i.test(r.path)) {
      if (isDry(r)) {
        for (const fn of scen.beforePrice) fn(r);
        const a = take(scen.prices);
        const v = typeof a === "function" ? a(r) : a;
        return v || answers.quote(12);
      }
      for (const fn of scen.beforePaid) fn(r);
      const a = take(scen.paid);
      const v = typeof a === "function" ? a(r) : a;
      return v || answers.jobAccepted("job_TESTPAID0001", 12);
    }
    if (r.method === "POST" && r.path === "/v1/assets") {
      const a = take(scen.uploads);
      const v = typeof a === "function" ? a(r) : a;
      return v || answers.ok({ asset: { id: "asset_TESTREF0001", metadata: { width: 1920, height: 1080 } } });
    }
    let m = /^\/v1\/jobs\/(job_[A-Za-z0-9_-]+)$/.exec(r.path);
    if (r.method === "GET" && m) {
      const a = take(scen.jobs);
      const v = typeof a === "function" ? a(r, m[1]) : a;
      return v || answers.job(m[1], "queued");
    }
    m = /^\/v1\/assets\/(asset_[A-Za-z0-9_-]+)$/.exec(r.path);
    if (r.method === "GET" && m) return answers.asset(m[1]);
    return undefined;
  };
  mock.setFallback(fallback);
  // Sign in with Scenario (opts.oauth: mock-oauth.js options): the identity provider on the same fake.
  const idp = opts.oauth ? installOAuth(mock, Object.assign({ then: fallback }, opts.oauth)) : null;
  const pages = [];

  // The work folder and the encoder.
  const work = { made: [], removed: [], swept: [], files: new Map(), seq: 0 };
  const enc = { calls: [], size: null, warnings: [] };
  const workPort = {
    async make() {
      work.seq++;
      const w = { id: "work_" + work.seq, dir: "/plugin/work/work_" + work.seq };
      work.made.push(w);
      return w;
    },
    async read(id, name) {
      const w = work.made.find((x) => x.id === id);
      return w ? work.files.get(w.dir + "/" + name) || null : null;
    },
    async remove(id) {
      work.removed.push(id);
    },
    async sweep(maxAgeMs) {
      work.swept.push(maxAgeMs);
      return 0;
    }
  };
  const probe = { calls: [], answer: null };
  const tool = {
    // enc.size(opts, call number) -> { width, height, bytes }; by default a
    // small PNG of the capture's size, or of max_side when it is set.
    async encode(o, src, dest) {
      enc.calls.push({ opts: clone(o), src, dest });
      const n = enc.calls.length;
      const base = { width: 1920, height: 1080, bytes: 64 };
      const s = enc.size ? enc.size(o, n) : base;
      const k = o.max_side ? o.max_side / Math.max(s.width, s.height) : 1;
      const w = Math.max(1, Math.floor(s.width * k));
      const h = Math.max(1, Math.floor(s.height * k));
      work.files.set(dest, png(w, h, s.bytes));
      return { width: w, height: h, warnings: enc.warnings.slice() };
    },
    async probe(p) {
      probe.calls.push(p);
      if (probe.answer) return typeof probe.answer === "function" ? probe.answer(p) : probe.answer;
      return { kind: /\.(mp4|mov)$/.test(p) ? "video" : "image", fps: null, alpha_lift: false };
    }
  };
  net.answers.push({ bytes: fileOf(HEAD.png(), 64) });

  const opened = [];
  const copied = [];
  const logs = [];
  const clientsSeen = { list: opts.clients || [] };
  const signals = [];

  const ports = {
    files: data.host,
    store,
    // Every request's abort signal is kept, so a test can see a timeout abort it.
    net: {
      fetch: (url, init) => {
        signals.push(init && init.signal ? init.signal : null);
        return mock.fetch(url, init);
      },
      AbortController: globalThis.AbortController,
      download: net.net.download
    },
    host,
    tool,
    work: workPort,
    fs: dl.fs,
    path: path.posix,
    open: async (url) => {
      opened.push(url);
      return true;
    },
    copy: async (text) => {
      copied.push(text);
      return true;
    },
    random,
    now: clock.now,
    timers: clock.timers,
    sleep: async () => {},
    platform: opts.platform || { os: "macOS 26.1", host: "27.0", appDir: "/Applications/Scenario for After Effects" },
    importsDir: "/plugin/imports",
    log: (t) => logs.push(t),
    clients: async () => clientsSeen.list
  };
  if (idp) {
    ports.oauthTarget = idp.target;
    ports.oauthSleep = async () => {};
    ports.openPage = async (url) => {
      pages.push(url);
      return true;
    };
  }

  if (opts.signedIn !== false) {
    data.files.set("account.json", JSON.stringify({ v: 1, key_hash: KEY_HASH }));
    store.entries.set(KEY_HASH, JSON.stringify({ v: 1, key: KEY, secret: SECRET, project_name: "Fall campaign", project_id: "project_TEST0001" }));
  }

  const ctl = controllerMod.create(ports);

  Object.assign(world, {
    ctl,
    clock,
    data,
    store,
    mock,
    host,
    scen,
    work,
    enc,
    probe,
    net,
    dl,
    opened,
    copied,
    logs,
    clientsSeen,
    signals,
    idp,
    pages,
    ports,
    flush,
    // Paid requests: every POST to /generate that is not the price check.
    paid: () => mock.requests.filter((r) => r.method === "POST" && /^\/v1\/generate\//i.test(r.path) && !isDry(r)),
    priceChecks: () => mock.requests.filter((r) => r.method === "POST" && /^\/v1\/generate\//i.test(r.path) && isDry(r)),
    uploads: () => mock.requests.filter((r) => r.method === "POST" && r.path === "/v1/assets"),
    // The ledger rows as written on disk (the fake data folder).
    disk() {
      const out = [];
      for (const [k, v] of data.files) if (/^jobs\/[0-9a-f-]{36}\.json$/.test(k)) out.push(JSON.parse(v));
      return out;
    },
    rows: () => ctl.view().jobs,
    async start() {
      await ctl.start();
      await flush();
      return world;
    },
    // Signed in, a prompt typed, the debounce run: a valid quote on screen.
    async quoted(prompt = PROMPT) {
      if (!world.started) {
        world.started = true;
        await world.start();
      }
      ctl.setPrompt(prompt);
      await clock.advance(600);
      return ctl.view();
    },
    async settle(ms = 0) {
      await flush();
      if (ms) await clock.advance(ms);
      await flush();
    }
  });
  return world;
}

module.exports = { createWorld, createHostFake, target, png, KEY, SECRET, KEY_HASH, BASIC, PROMPT, PROJECT_PATH, VERSION, DRY, flush, answers };
