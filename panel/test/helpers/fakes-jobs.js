"use strict";
// Fakes for the money, jobs, download and models tests of the panel's core.
// Nothing here touches the network or a real timer longer than one tick of
// the event loop. Every fake records what it was asked, so a test can check
// that a paid request was never sent.
//
//   createClock      a clock moved by hand, with the timers the runner uses;
//   createDataFolder the panel's data folder in memory, writes under a
//                    temporary name then renamed, with switches for a full
//                    disk, a failed write, a crash between the two steps and
//                    an unreadable file;
//   createScenario   a scripted Scenario client (client.request), with jobs,
//                    assets, the jobs list and price checks;
//   createFiles      a file system in memory for downloads (folders, links,
//                    rename that never replaces);
//   createNet        the adapter's download function, scripted per call;
//   createHost       After Effects as the runner sees it (place, find_tag);
//   createJobsWorld  the real ledger, resolver, downloader and runner wired to
//                    the fakes above, with restart() on the same data.

const path = require("node:path");
const errorsMod = require("../../core/scenario/errors.js");
const ledgerMod = require("../../core/jobs/ledger.js");
const resolveMod = require("../../core/jobs/resolve.js");
const runnerMod = require("../../core/jobs/runner.js");
const downloadMod = require("../../core/download.js");
const sha = require("../../core/util/sha256.js");
const utf8 = require("../../core/util/utf8.js");

const KEY_HASH = "keyhash_api_TESTKEY000";
const OTHER_KEY_HASH = "keyhash_api_TESTKEY001";
const START = Date.parse("2026-11-26T10:00:00.000Z");

// Lets every pending promise chain run: a few turns of the event loop.
async function flush(turns = 30) {
  for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
}

// ---- clock and timers

function createClock(start = START) {
  let t = start;
  let seq = 0;
  const timers = new Map();
  const scheduled = [];
  function setTimeout(fn, ms) {
    const id = ++seq;
    timers.set(id, { at: t + ms, fn, ms });
    scheduled.push(ms);
    return id;
  }
  function clearTimeout(id) {
    timers.delete(id);
  }
  // Moves the clock by ms, running each timer that falls due, in order, and
  // letting its work finish before the next one. The clock never goes back: a
  // timer that was overdue (after set()) runs at the current time.
  async function advance(ms) {
    const target = t + ms;
    for (;;) {
      let next = null;
      for (const [id, tm] of timers) if (tm.at <= target && (!next || tm.at < next[1].at)) next = [id, tm];
      if (!next) break;
      timers.delete(next[0]);
      t = Math.max(t, next[1].at);
      next[1].fn();
      await flush();
    }
    t = target;
    await flush();
  }
  return {
    now: () => t,
    set: (v) => {
      t = v;
    },
    advance,
    timers: { setTimeout, clearTimeout },
    pending: () => [...timers.values()].map((x) => x.ms),
    scheduled
  };
}

function createRandom() {
  let n = 0;
  return {
    bytes(len) {
      const out = new Uint8Array(len);
      n++;
      for (let i = 0; i < len; i++) out[i] = (n * 37 + i * 11) & 0xff;
      return out;
    }
  };
}

// ---- the panel's data folder

function createDataFolder() {
  const files = new Map();
  const state = { full: false, failMode: null, failLeft: 0, crashAfterTmp: false, readThrows: new Set(), writes: [] };
  const host = {
    async ensureDataDir() {
      return true;
    },
    async listData(dir) {
      const out = [];
      for (const k of files.keys()) if (k.startsWith(dir + "/")) out.push(k.slice(dir.length + 1));
      return out;
    },
    async readDataText(name) {
      if (state.readThrows.has(name)) throw new Error("EACCES: permission denied");
      return files.has(name) ? files.get(name) : null;
    },
    // Atomic: the text goes to <name>.tmp, then is renamed over <name>.
    async writeDataAtomic(name, text) {
      state.writes.push({ name, text });
      if (state.full) return false;
      if (state.failLeft > 0) {
        state.failLeft--;
        if (state.failMode === "throw") throw new Error("ENOSPC: no space left on device");
        return false;
      }
      files.set(name + ".tmp", text);
      if (state.crashAfterTmp) throw new Error("the process stopped between the write and the rename");
      files.set(name, text);
      files.delete(name + ".tmp");
      return true;
    },
    async removeData(name) {
      return files.delete(name);
    }
  };
  return {
    host,
    files,
    state,
    // The next n writes fail: "false" (the adapter answers false) or "throw".
    failNext(n = 1, mode = "false") {
      state.failLeft = n;
      state.failMode = mode;
    },
    record(id) {
      const t = files.get("jobs/" + id + ".json");
      return t ? JSON.parse(t) : null;
    }
  };
}

// ---- Scenario

function scenarioError(status, message, type) {
  const e = new errorsMod.ScenarioError(type || (status === 404 ? "Internal" : status === 401 ? "Unauthorized" : "Internal"), "Scenario answered HTTP " + status + ": " + message, { status, scenarioMessage: message });
  return e;
}

function offline() {
  return new errorsMod.ScenarioError("Offline", "No connection to Scenario.");
}

// A job record as GET /v1/jobs/{id} answers it.
function jobBody(o) {
  return {
    jobId: o.jobId,
    jobType: o.jobType || "custom",
    status: o.status,
    progress: o.progress === undefined ? null : o.progress,
    createdAt: o.createdAt || new Date(START).toISOString(),
    billing: { cuCost: o.cuCost === undefined ? 12 : o.cuCost, cuDiscount: o.cuDiscount || 0, cuCostDetails: o.cuCostDetails, disableRefund: o.disableRefund === true },
    metadata: { input: o.input || { modelId: o.modelId || "model_openai-gpt-image-2-5-sunburst" }, assetIds: o.assetIds || [], error: o.error, hint: o.hint }
  };
}

// The scripted client. Every request is recorded. jobs: id -> list of
// answers given in turn (the last repeats); an answer is a jobBody object, an
// Error to throw, or a function. assets: id -> url or Error. list: pages of
// GET /jobs. prices: answers to price checks, in turn.
function createScenario() {
  const calls = [];
  const jobs = new Map();
  const assets = new Map();
  const texts = new Map();
  const list = { pages: [], error: null };
  const prices = [];
  async function request(method, p, opts = {}) {
    calls.push({ method, path: p, opts });
    await Promise.resolve();
    if (method === "POST" && /^\/generate\/custom\//.test(p)) {
      const next = prices.length > 1 ? prices.shift() : prices[0];
      if (typeof next === "function") return next(p, opts);
      if (next instanceof Error) throw next;
      if (next && next.hold) return next.hold;
      return next || { status: 269, body: { creativeUnitsCost: 12, creativeUnitsDiscount: 0, costDetails: {} } };
    }
    let m = /^\/jobs\/(.+)$/.exec(p);
    if (method === "GET" && m) {
      const q = jobs.get(m[1]);
      if (!q) throw scenarioError(404, "Job not found");
      const a = q.length > 1 ? q.shift() : q[0];
      const v = typeof a === "function" ? a() : a;
      if (v instanceof Error) throw v;
      return { status: 200, body: { job: v } };
    }
    if (method === "GET" && p === "/jobs") {
      if (list.error) throw list.error;
      const token = opts.query && opts.query.paginationToken;
      const i = token ? Number(token.slice(1)) : 0;
      const page = list.pages[i] || [];
      return { status: 200, body: { jobs: page, nextPaginationToken: i + 1 < list.pages.length ? "p" + (i + 1) : null } };
    }
    m = /^\/assets\/(.+)$/.exec(p);
    if (method === "GET" && m) {
      if (texts.has(m[1])) return { status: 200, body: { asset: { id: m[1], metadata: { preview: texts.get(m[1]), hasFullPreview: true } } } };
      const a = assets.get(m[1]);
      if (a === undefined) throw scenarioError(404, "Asset not found");
      const v = typeof a === "function" ? a() : a;
      if (v instanceof Error) throw v;
      return { status: 200, body: { asset: { id: m[1], url: v, mimeType: "image/png", metadata: { width: 1024, height: 1024 } } } };
    }
    throw scenarioError(404, "Route " + p + " not found");
  }
  return {
    client: { request },
    calls,
    jobs,
    assets,
    texts,
    list,
    prices,
    setJob(id, ...answers) {
      jobs.set(id, answers);
    },
    posts: () => calls.filter((c) => c.method === "POST"),
    paidPosts: () => calls.filter((c) => c.method === "POST" && c.opts && c.opts.paid)
  };
}

// ---- files for downloads (posix paths)

function createFiles() {
  const files = new Map();
  const dirs = new Set(["/"]);
  const links = new Set();
  const log = [];
  const fs = {
    async exists(p) {
      return files.has(p) || dirs.has(p);
    },
    // Makes base/names..., refusing a link at any step.
    async makeDirs(base, names) {
      let cur = base;
      if (links.has(cur)) throw new Error("a symbolic link");
      dirs.add(cur);
      for (const n of names) {
        cur = path.posix.join(cur, n);
        if (links.has(cur)) throw new Error("a symbolic link");
        dirs.add(cur);
      }
      return cur;
    },
    async renameNew(from, to) {
      log.push(["rename", from, to]);
      if (files.has(to)) return false;
      if (!files.has(from)) throw new Error("ENOENT " + from);
      files.set(to, files.get(from));
      files.delete(from);
      return true;
    },
    async remove(p) {
      log.push(["remove", p]);
      files.delete(p);
    }
  };
  return { fs, files, dirs, links, log, path: { join: (...a) => path.posix.join(...a) } };
}

// File heads by kind.
const HEAD = {
  png: () => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]),
  jpg: () => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]),
  webp: () => Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]),
  mp4: () => Uint8Array.from([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0]),
  mov: () => Uint8Array.from([0, 0, 0, 0x14, 0x66, 0x74, 0x79, 0x70, 0x71, 0x74, 0x20, 0x20, 0, 0, 0, 0]),
  avif: () => Uint8Array.from([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66, 0, 0, 0, 0]),
  heic: () => Uint8Array.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0, 0, 0, 0]),
  html: () => utf8.encode("<!doctype html><html>")
};

function fileOf(head, size) {
  const out = new Uint8Array(size || 64);
  out.set(head.subarray(0, Math.min(head.length, out.length)));
  return out;
}

// The adapter's download, scripted. Each answer: { bytes } (the file), or
// { error } (thrown before any byte), or a function(url, part, opts). It
// streams in chunks: onHead with the first headBytes, the cap checked as the
// bytes arrive, the part file written as it goes (so a failure leaves a part).
function createNet(files) {
  const answers = [];
  const calls = [];
  async function download(url, part, opts) {
    calls.push({ url, part, opts });
    const a = answers.length > 1 ? answers.shift() : answers[0];
    if (!a) throw new Error("no scripted answer");
    if (typeof a === "function") return a(url, part, opts, files);
    if (a.error) throw a.error;
    const bytes = a.bytes;
    files.files.set(part, bytes.subarray(0, Math.min(bytes.length, 8)));
    if (opts.onHead && opts.onHead(bytes.subarray(0, opts.headBytes)) === false) {
      if (a.onRefuse === "return") return { bytes: Math.min(bytes.length, opts.headBytes) };
      throw new Error("the transfer was stopped after its first bytes");
    }
    let got = 0;
    const chunk = Math.max(1, a.chunk || bytes.length);
    while (got < bytes.length) {
      got = Math.min(bytes.length, got + chunk);
      if (got > opts.maxBytes) {
        const e = new Error("the file is over the size cap");
        e.tooLarge = true;
        throw e;
      }
      if (a.cutAt && got >= a.cutAt) throw new Error("the connection dropped");
    }
    files.files.set(part, bytes);
    return { bytes: bytes.length };
  }
  return { net: { download }, answers, calls };
}

// ---- After Effects, as the runner sees it

function createHost() {
  const calls = [];
  const answers = { place: [], find_tag: [] };
  return {
    calls,
    answers,
    async call(name, args) {
      calls.push({ name, args });
      const q = answers[name] || [];
      const a = q.length > 1 ? q.shift() : q[0];
      if (typeof a === "function") return a(args);
      if (a instanceof Error) throw a;
      if (a) return a;
      if (name === "place") return { ok: true, result: { comp_id: 1, comp_name: "Main", layer_id: 7, undo_name: "Scenario: Place image" } };
      if (name === "find_tag") return { ok: true, result: { found: false } };
      return { ok: false, error: { type: "Internal", message: "unknown call" } };
    },
    placed: () => calls.filter((c) => c.name === "place")
  };
}

function hashText(text) {
  return sha.toHex(sha.sha256(utf8.encode(text)));
}

const PROMPT = "a red kite over a grey sea";
const MODEL = "model_openai-gpt-image-2-5-sunburst";

// The fields the Generate click writes before it sends (controller.js pay()).
function paidFields(over = {}) {
  return Object.assign(
    {
      state: "submitting",
      kind: "image",
      model_id: MODEL,
      model_name: "GPT Image 2.5 Sunburst",
      key_hash: KEY_HASH,
      idempotency_key: "quote_0102030405060708090a0b0c",
      fingerprint: "fp_" + "a".repeat(60),
      body_hash: "b".repeat(64),
      parameters: { width: 1024, height: 1024, numOutputs: 1 },
      prompt_param: "prompt",
      prompt_sha256: hashText(PROMPT),
      price_kind: "exact",
      cu_quoted: "12",
      cu_quoted_max: null,
      reference_asset_id: null,
      mode: "above",
      project_path: "/Users/test/Projects/spot.aep",
      project_name: "spot.aep",
      comp_id: 1,
      comp_name: "Main",
      layer_id: 7,
      claimed_at: new Date(START).toISOString(),
      error: null
    },
    over
  );
}

// The real jobs modules over the fakes. opts: { projectPath, projectDir,
// account (key hash or null) }. restart() makes new modules on the same data
// folder, Scenario, files and clock: the panel opening again.
function createJobsWorld(opts = {}) {
  const clock = opts.clock || createClock();
  const data = opts.data || createDataFolder();
  const scenario = opts.scenario || createScenario();
  const files = opts.files || createFiles();
  const net = opts.net || createNet(files);
  const host = opts.host || createHost();
  const random = createRandom();
  const acc = { key_hash: opts.account === undefined ? KEY_HASH : opts.account };
  const errors = [];
  const logs = [];
  const prompts = new Map();
  const probe = { answer: null, calls: [] };
  const world = { clock, data, scenario, files, net, host, acc, errors, logs, prompts, probe, sleeps: [], keyRefused: 0 };

  function build() {
    const log = (t) => logs.push(t);
    const ledger = ledgerMod.createLedger({ host: data.host, random, now: clock.now, log, importsDir: "/plugin/imports" });
    const resolver = resolveMod.createResolver({ client: scenario.client, ledger, now: clock.now, log });
    const downloader = downloadMod.createDownloader({
      client: scenario.client,
      net: net.net,
      fs: files.fs,
      path: files.path,
      now: clock.now,
      sleep: async (ms) => {
        world.sleeps.push(ms);
      },
      importsDir: "/plugin/imports"
    });
    const runner = runnerMod.createRunner({
      client: scenario.client,
      ledger,
      downloader,
      resolver,
      host,
      tool: {
        async probe(p) {
          probe.calls.push(p);
          if (probe.answer) return typeof probe.answer === "function" ? probe.answer(p) : probe.answer;
          return { kind: /\.(mp4|mov)$/.test(p) ? "video" : "image", fps: null, alpha_lift: false };
        }
      },
      account: () => (acc.key_hash ? { key_hash: acc.key_hash } : null),
      prompts: { get: (id) => prompts.get(id) },
      projectPath: () => (opts.projectPath === undefined ? "/Users/test/Projects/spot.aep" : opts.projectPath),
      projectDir: () => (opts.projectDir === undefined ? "/Users/test/Projects" : opts.projectDir),
      pluginVersion: "0.1.0",
      now: clock.now,
      timers: clock.timers,
      log,
      recordError: (t) => errors.push(t),
      onKeyRefused: () => world.keyRefused++
    });
    Object.assign(world, { ledger, resolver, downloader, runner });
  }
  build();
  // A paid record written as the click writes it, then the answer applied.
  world.paid = async function (over = {}) {
    const rec = await world.ledger.create(paidFields(over.fields));
    if (over.job_id !== null) {
      await world.ledger.update(rec.local_id, { state: "queued", job_id: over.job_id || "job_one", submitted_at: new Date(clock.now()).toISOString() });
    }
    return world.ledger.get(rec.local_id);
  };
  world.restart = async function () {
    world.runner.stop();
    build();
    await world.ledger.load();
    return world;
  };
  return world;
}

module.exports = {
  START,
  KEY_HASH,
  OTHER_KEY_HASH,
  PROMPT,
  MODEL,
  HEAD,
  flush,
  createClock,
  createRandom,
  createDataFolder,
  createScenario,
  createFiles,
  createNet,
  createHost,
  createJobsWorld,
  scenarioError,
  offline,
  jobBody,
  fileOf,
  hashText,
  paidFields
};
