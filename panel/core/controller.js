"use strict";
// The panel's state and its actions (SPEC 5). The page renders view() and
// calls the actions; it holds no state of its own beyond which screen is
// open. Everything that touches the outside goes through the ports the
// adapter gives: After Effects (panelCall), Scenario (the client), the data
// folder, the credential store, the one-shot commands.
//
// Money (SPEC 5.4). The only code that sends a paid request is pay(), and
// pay() is reached only from generate() and confirm(): the click handler of
// the Generate button and of its confirmation. No timer, event, file or
// answer from After Effects calls either. A click with no valid price asks
// for a price and spends nothing.

var API = require("../shared/scenario-api.json");
var VERSION = require("../shared/version.json").version;
var errorsMod = require("./scenario/errors.js");
var clientMod = require("./scenario/client.js");
var paidMod = require("./scenario/paid.js");
var assetsMod = require("./scenario/assets.js");
var quotesMod = require("./money/quotes.js");
var price = require("./money/price.js");
var charges = require("./money/charges.js");
var ledgerMod = require("./jobs/ledger.js");
var resolveMod = require("./jobs/resolve.js");
var runnerMod = require("./jobs/runner.js");
var downloadMod = require("./download.js");
var accountMod = require("./auth/account.js");
var authMod = require("./auth/auth.js");
var oauthMod = require("./auth/oauth.js");
var split = require("./auth/split.js");
var redactMod = require("./util/redact.js");
var sha = require("./util/sha256.js");
var utf8 = require("./util/utf8.js");
var models = require("./models.js");
var targetMod = require("./target.js");
var texts = require("./texts.js");
var connect = require("./connect.js");

var T = texts.T;
var SETTINGS_FILE = "settings.json";
var CONFIRM_DEFAULT = 100;
var JOBS_SHOWN = 6;
// Rows that wait for the person or may still spend: always in the Jobs list, whatever their age.
var NEEDS_PERSON = ["uncertain", "ready", "apply_failed", "download_failed"];
// After Effects answers hold within this, or the click sends nothing.
var HOLD_TIMEOUT_MS = 15000;
// The panel's own reference folders in work/ older than this are removed at start.
var WORK_MAX_AGE_MS = 24 * 60 * 60 * 1000;
var ERRORS_KEPT = 20;
// A job of the same request in one of these states: a second click asks first (the confirmation card).
var RUNNING = ["submitting", "queued", "generating"];
// Running rows that only the key that made them follows.
var UNFOLLOWED = ["queued", "generating", "succeeded", "downloading"];

function hashText(text) {
  return sha.toHex(sha.sha256(utf8.encode(text)));
}

function withoutPrompt(body, param) {
  var out = {};
  for (var k in body) if (Object.prototype.hasOwnProperty.call(body, k) && k !== param) out[k] = body[k];
  return out;
}

// ports: see adapter.js. { files, store, net, host, tool, work, fs, path,
//          open(url), copy(text), random, now(), timers, platform, importsDir }
function create(ports) {
  var now =
    ports.now ||
    function () {
      return Date.now();
    };
  var setT = (ports.timers && ports.timers.setTimeout) || setTimeout;
  var clearT = (ports.timers && ports.timers.clearTimeout) || clearTimeout;
  var listeners = [];
  var redactor = redactMod.createRedactor();
  var logLines = [];

  function log(text) {
    logLines.push(redactor.apply(String(text)));
    if (logLines.length > 200) logLines.shift();
    if (ports.log) ports.log(redactor.apply(String(text)));
  }

  // jobs_seen_at: when the Jobs screen was last opened (ms); a failed or blocked row newer than that counts in the header.
  var settings = { confirm_above: CONFIRM_DEFAULT, kind: "image", model: {}, errors: [], jobs_seen_at: 0 };
  // The Jobs visit before the last one (ms), this session: a failed or blocked row that ended after it stays in the
  // list after the visit clears the header's count. Null until Jobs is opened: the list then uses jobs_seen_at.
  var listSince = null;
  var bridge = { leave_prompts: false, leave_prices: false, agents_may_modify: false, agents_may_switch_renderer: false, available: true };
  // state: checking until the first ping answers, then ok, missing, pref_off
  // or version. busy: the last read found After Effects busy (a render, a
  // dialog); the state and the target stay as they were until it answers.
  var link = { state: "checking", version: null, pref_on_disk: null, busy: false };
  var host = null; // the bridge's last description of the target
  var form = { prompt: "", mode_choice: null, reference: false };
  var ref = null; // { work_id, state, width, height, bytes, asset_id, target_key, warnings, version }
  var refVersion = 0;
  var quote = { state: "none", id: null, key: null, error: null, type: null };
  var rows = {}; // model id -> { key, label }
  var confirmFor = null; // quote id the confirmation card is open for
  var confirmRunning = false; // the card is open because a job with this request is already running
  var followed = null; // row id of the last paid click answered queued: its status is the line under the button
  var busy = { paying: false, uploading: false, signing: null };
  var message = null; // one line under the button
  var pausedUntil = 0;
  var checksStopped = false;
  var awaiting = null; // row id holding an uploaded reference
  var prompts = {}; // row id -> prompt, this session only
  var last = null; // the last placement of this session
  var signIn = null; // the last sign-in outcome
  // The browser sign-in on screen: { phase: "starting" | "code" | "reading" | "choose", code, page, teams, current }
  var browserView = null;
  var accountRev = 0; // moves at every change of the saved account or its project
  var debounce = null;
  var started = false;
  var clients = [];

  var oauth = oauthMod.createOAuth({
    fetch: ports.net.fetch,
    AbortController: ports.net.AbortController || null,
    timers: { setTimeout: setT, clearTimeout: clearT, now: now },
    redactor: redactor,
    target: ports.oauthTarget || null,
    sleep: ports.oauthSleep
  });
  var account = accountMod.createAccount({
    store: ports.store,
    files: ports.files,
    redactor: redactor,
    oauth: oauth,
    makeSession: function (s) {
      return oauthMod.createSession({ oauth: oauth, refresh_token: s.refresh_token, access_token: s.access_token, expires_at: s.expires_at, now: now, save: s.save, onEnd: s.onEnd });
    }
  });
  var client = clientMod.createClient({
    fetch: ports.net.fetch,
    AbortController: ports.net.AbortController || null,
    timers: ports.timers,
    redactor: redactor,
    credentials: function () {
      return account.credentials();
    },
    sleep: ports.sleep
  });
  var auth = authMod.createAuth({
    client: client,
    account: account,
    redactor: redactor,
    log: log,
    recordError: recordError,
    oauth: oauth,
    openPage: function (url) {
      return ports.openPage ? ports.openPage(url) : Promise.resolve(false);
    },
    now: now
  });
  var ledger = ledgerMod.createLedger({ host: ports.files, random: ports.random, now: now, log: log, importsDir: ports.importsDir });
  var quotes = quotesMod.createQuotes({
    client: client,
    account: function () {
      return account.current();
    },
    random: ports.random,
    now: now,
    stopped: function () {
      return checksStopped;
    },
    onAlarm: function (jobId, req, made) {
      alarm(jobId, req, made).catch(function () {});
    }
  });
  var resolver = resolveMod.createResolver({ client: client, ledger: ledger, now: now, log: log });
  var downloader = downloadMod.createDownloader({ client: client, net: ports.net, fs: ports.fs, path: ports.path, now: now, sleep: ports.sleep, importsDir: ports.importsDir });
  var runner = runnerMod.createRunner({
    client: client,
    ledger: ledger,
    downloader: downloader,
    resolver: resolver,
    host: ports.host,
    tool: ports.tool,
    account: function () {
      return account.current();
    },
    prompts: {
      get: function (id) {
        return Object.prototype.hasOwnProperty.call(prompts, id) ? prompts[id] : null;
      }
    },
    projectPath: function () {
      return host && host.project && host.project.saved ? host.project.path : null;
    },
    projectDir: function () {
      return host && host.project && host.project.saved && host.project.path ? ports.path.dirname(host.project.path) : null;
    },
    pluginVersion: VERSION,
    now: now,
    timers: ports.timers,
    log: log,
    recordError: recordError,
    onPlaced: function (rec) {
      last = { id: rec.local_id };
      changed();
    },
    // A job read refused the key: the account says so as a refused sign-in does.
    onKeyRefused: function () {
      signIn = { ok: false, state: refusedState() };
      changed();
    }
  });

  ledger.onChange(function () {
    tellBridge();
    changed();
  });
  account.onChange(function () {
    accountRev++;
    tellBridge();
  });

  // What Scenario refusing the saved account reads as: a key and its secret, or a sign-in with Scenario.
  function isBrowser() {
    var acc = account.current();
    return !!(acc && acc.kind === "browser");
  }
  function refusedState() {
    return isBrowser() ? "browser_refused" : "key_refused";
  }
  // The identity provider refused the refresh token: the sign-in is gone here too, as after Sign out.
  account.onEnd(function () {
    log("browser sign-in: ended by Scenario's sign-in");
    recordError("NotSignedIn");
    signIn = { ok: false, state: "session_ended" };
    afterSignOut().then(function () {
      formChanged();
      changed();
    });
  });

  function changed() {
    for (var i = 0; i < listeners.length; i++) {
      try {
        listeners[i]();
      } catch (e) {
        // the page's fault is its own
      }
    }
  }

  function recordError(type) {
    if (typeof type !== "string" || !/^[A-Za-z]{1,40}$/.test(type)) type = "Internal";
    settings.errors.push(type);
    while (settings.errors.length > ERRORS_KEPT) settings.errors.shift();
    saveSettings();
  }

  function saveSettings() {
    Promise.resolve(ports.files.writeDataAtomic(SETTINGS_FILE, JSON.stringify(settings))).catch(function () {});
  }

  async function loadSettings() {
    var v = null;
    try {
      v = JSON.parse((await ports.files.readDataText(SETTINGS_FILE)) || "null");
    } catch (e) {
      v = null;
    }
    if (!v || typeof v !== "object") return;
    if (typeof v.confirm_above === "number" && v.confirm_above >= 0 && v.confirm_above <= 1000000) settings.confirm_above = v.confirm_above;
    if (models.KINDS.indexOf(v.kind) >= 0) settings.kind = v.kind;
    if (v.model && typeof v.model === "object") for (var i = 0; i < models.KINDS.length; i++) if (models.get(models.KINDS[i], v.model[models.KINDS[i]])) settings.model[models.KINDS[i]] = v.model[models.KINDS[i]];
    if (typeof v.jobs_seen_at === "number" && isFinite(v.jobs_seen_at) && v.jobs_seen_at >= 0) settings.jobs_seen_at = v.jobs_seen_at;
    if (Array.isArray(v.errors)) settings.errors = v.errors.filter(function (x) { return typeof x === "string" && /^[A-Za-z]{1,40}$/.test(x); }).slice(-ERRORS_KEPT);
  }

  // ---- After Effects

  async function call(name, args) {
    try {
      var out = await ports.host.call(name, args || {});
      if (out && typeof out === "object" && typeof out.ok === "boolean") return out;
    } catch (e) {
      // no answer: the bridge is not there
    }
    return { ok: false, error: { type: "NotConnected", message: T.link_missing } };
  }

  // Tells the bridge what scenario_status reports about the panel: three
  // values, kept in the bridge's memory only.
  function tellBridge() {
    if (link.state !== "ok") return;
    var acc = account.current();
    call("panel_state", { signed_in: !!acc, project_name: acc ? acc.project_name : null, uncertain_jobs: ledger.count("uncertain"), panel_version: VERSION }).catch(function () {});
  }

  function isBusy(answer) {
    return !!answer && answer.ok === false && !!answer.error && answer.error.type === "AfterEffectsBusy";
  }

  async function refreshLink() {
    var ping = await call("ping", {});
    var before = link.state;
    if (isBusy(ping)) {
      // Busy is not "bridge missing": keep what was known.
      link.busy = true;
      return link.state;
    }
    link.busy = false;
    if (ping.ok && ping.result) {
      link.version = typeof ping.result.version === "string" ? ping.result.version : null;
      if (ping.result.scripting_pref === false) link.state = "pref_off";
      else if (link.version !== VERSION) link.state = "version";
      else link.state = "ok";
      if (ping.result.panel && ping.result.panel.price_checks_stopped === true) checksStopped = true;
    } else {
      link.state = "missing";
      try {
        link.pref_on_disk = ports.host.prefOnDisk ? await ports.host.prefOnDisk() : null;
      } catch (e) {
        link.pref_on_disk = null;
      }
      if (link.pref_on_disk === false) link.state = "pref_off";
    }
    if (link.state === "ok") {
      var s = await call("settings_get", {});
      if (s.ok && s.result) for (var k in bridge) if (Object.prototype.hasOwnProperty.call(s.result, k)) bridge[k] = s.result[k];
      if (before !== "ok") tellBridge();
    }
    return link.state;
  }

  // The page calls this on a timer (about once a second while it is shown).
  async function refresh() {
    var state = await refreshLink();
    var next = null;
    if (state === "ok" && !link.busy) {
      var t = await call("target", {});
      if (isBusy(t)) link.busy = true;
      next = t.ok ? t.result : null;
    }
    if (!link.busy) {
      var before = JSON.stringify(host);
      host = next;
      if (JSON.stringify(host) !== before) formChanged();
    }
    try {
      clients = ports.clients ? await ports.clients() : [];
    } catch (e) {
      clients = [];
    }
    changed();
  }

  // ---- the form

  function kind() {
    return settings.kind;
  }

  function model() {
    return models.get(kind(), settings.model[kind()]) || models.defaultOf(kind());
  }

  function described() {
    return targetMod.describe(host, form.mode_choice);
  }

  function targetKey(d) {
    return d && d.ids ? JSON.stringify([d.ids.project_path, d.ids.comp_id, d.ids.layer_id, d.ids.mode, kind()]) : null;
  }

  function referenceWanted(d) {
    return form.reference && !!targetMod.referenceLabel(d.mode, kind(), model());
  }

  // The request as it stands: null when something is missing.
  function request(d) {
    var m = model();
    var prompt = form.prompt.trim();
    if (!d.valid || !m || !prompt || prompt.length > m.prompt.max) return null;
    var planned;
    try {
      planned = models.plan(m, kind(), { width: d.size.width, height: d.size.height, seconds: d.seconds });
    } catch (e) {
      return null;
    }
    var wantsRef = referenceWanted(d);
    if (wantsRef && !(ref && ref.asset_id && ref.target_key === targetKey(d))) return { needs_upload: true, model: m, planned: planned };
    var body = models.body(m, kind(), planned, prompt, wantsRef ? ref.asset_id : null);
    return { model: m, kind: kind(), planned: planned, body: body, target: d.ids, project: d.ids.project_path, key: JSON.stringify([m.id, body, d.ids]) };
  }

  function dropAwaiting(reason) {
    if (!awaiting) return;
    var id = awaiting;
    awaiting = null;
    var rec = ledger.get(id);
    if (rec && (rec.state === "awaiting_approval" || rec.state === "uploading_inputs")) {
      var c = charges.notSent();
      ledger.update(id, { state: "not_sent", error: reason, cu_charged: c.cu_charged, refunded: c.refunded, finished_at: new Date(now()).toISOString() }).catch(function () {});
    }
  }

  function dropReference() {
    if (ref && ref.work_id) Promise.resolve(ports.work.remove(ref.work_id)).catch(function () {});
    ref = null;
    refVersion++;
  }

  // Anything the price depends on changed.
  function formChanged() {
    var d = described();
    if (ref && (ref.target_key !== targetKey(d) || !referenceWanted(d))) {
      dropReference();
      dropAwaiting("Not sent: the target changed before the request was sent.");
    }
    confirmFor = null;
    confirmRunning = false;
    message = null;
    quote = { state: "none", id: null, key: null, error: null, type: null };
    if (debounce) clearT(debounce);
    debounce = null;
    if (!canAsk()) return;
    var r = request(d);
    if (!r || r.needs_upload) return;
    quote = { state: "checking", id: null, key: r.key, error: null, type: null };
    debounce = setT(function () {
      debounce = null;
      priceNow().catch(function () {});
    }, API.quotes.debounce_ms);
  }

  function canAsk() {
    return link.state === "ok" && !!account.current() && !checksStopped && models.problems().length === 0;
  }

  function explain(err) {
    var type = (err && err.type) || "Internal";
    if (type === "Unauthorized") return T.state[refusedState()];
    if (type === "Forbidden") return texts.fill(T.forbidden, { message: texts.plain(err.scenarioMessage || "forbidden") });
    if (type === "InsufficientCredits") return T.not_enough;
    if (type === "PlanLimit") return T.state.plan_limit;
    if (type === "RateLimited") return T.state.busy;
    if (type === "Offline") return T.state.offline;
    if (type === "ModelUnavailable") return T.model_gone;
    if (type === "DryRunCreatedJob") return T.checks_stopped;
    return texts.plain((err && err.message) || "Scenario gave no answer.");
  }

  // One price check for the form as it stands. Spends nothing.
  async function priceNow() {
    if (!canAsk()) return;
    var d = described();
    var r = request(d);
    if (!r || r.needs_upload) return;
    quote = { state: "checking", id: null, key: r.key, error: null, type: null };
    changed();
    var q;
    try {
      q = await quotes.check({ model_id: r.model.id, body: r.body, target: r.target, project: r.project, price_kind: r.model.price_kind, max_cu: r.model.price_max_cu });
    } catch (e) {
      var still = request(described());
      if (!still || still.key !== r.key) return;
      recordError((e && e.type) || "Internal");
      quote = { state: "failed", id: null, key: r.key, error: explain(e), type: (e && e.type) || "Internal" };
      changed();
      return;
    }
    var cur = request(described());
    if (!cur || cur.key !== r.key) return; // the form moved on: this price is for nothing shown
    quote = { state: "quoted", id: q.id, key: r.key, error: null, type: null };
    rows[r.model.id] = { key: rowKey(described()), label: q.label, note: null };
    changed();
  }

  // A model row's price is for this target: the size and the length the models plan from are in its key.
  function rowKey(d) {
    return JSON.stringify([form.prompt.trim(), d.ids, d.size, d.seconds, ref ? ref.asset_id : null]);
  }

  // Prices the other models' rows for this target (the model list is open).
  async function priceRows() {
    if (!canAsk()) return;
    var d = described();
    var list = models.list(kind());
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      var prompt = form.prompt.trim();
      if (!d.valid || !prompt || prompt.length > m.prompt.max) continue;
      var wantsRef = form.reference && !!targetMod.referenceLabel(d.mode, kind(), m);
      if (wantsRef && !(ref && ref.asset_id && ref.target_key === targetKey(d))) continue;
      var planned = models.plan(m, kind(), { width: d.size.width, height: d.size.height, seconds: d.seconds });
      var key = rowKey(d);
      if (rows[m.id] && rows[m.id].key === key) continue;
      // this request's own placeholder: only it is taken away when the request is dropped
      var waiting = { key: key, label: "…", note: null };
      rows[m.id] = waiting;
      changed();
      // A price that comes back after a sign-out, another key or another project is not this account's: it is dropped,
      // also when the same account or project is back by then (the rows were cleared at the change).
      var rev = accountRev;
      var stale = function () {
        if (accountRev === rev && account.current()) return false;
        // its own "…" goes with it, so the row is priced again; a newer price or a newer request's "…" is left alone
        if (rows[m.id] === waiting) delete rows[m.id];
        return true;
      };
      try {
        var q = await quotes.check({ model_id: m.id, body: models.body(m, kind(), planned, prompt, wantsRef ? ref.asset_id : null), target: d.ids, project: d.ids.project_path, price_kind: m.price_kind, max_cu: m.price_max_cu });
        if (stale()) {
          changed();
          return;
        }
        rows[m.id] = { key: key, label: q.label, note: null };
      } catch (e) {
        if (stale()) {
          changed();
          return;
        }
        rows[m.id] = { key: key, label: T.no_price, note: explain(e) };
        if (e && e.type === "DryRunCreatedJob") break;
      }
      changed();
    }
  }

  // A price check that came back with a job: price checks stop until After
  // Effects restarts, and the job is kept as an Unknown row the person sees.
  // made: the account the price check was sent with. The job was created in its project, so the row records that
  // account, also when another project or account was saved while the check was on its way.
  async function alarm(jobId, req, made) {
    checksStopped = true;
    recordError("DryRunCreatedJob");
    call("panel_state", { price_checks_stopped: true }).catch(function () {});
    var acc = made || account.current();
    var m = models.get("image", req.model_id) || models.get("video", req.model_id);
    try {
      await ledger.create({
        state: "uncertain",
        error: T.checks_stopped,
        job_id: paidMod.validJobId(jobId) ? jobId : null,
        from_price_check: true,
        key_hash: acc ? acc.key_hash : null,
        person_hash: acc && acc.person_hash ? acc.person_hash : null,
        scenario_project: acc && acc.kind === "browser" ? acc.project_id : null,
        model_id: req.model_id,
        model_name: m ? m.name : req.model_id,
        kind: m && models.get("video", req.model_id) ? "video" : "image",
        parameters: withoutPrompt(req.body, m ? m.prompt.param : "prompt"),
        prompt_param: m ? m.prompt.param : "prompt",
        prompt_sha256: m && typeof req.body[m.prompt.param] === "string" ? hashText(req.body[m.prompt.param]) : null
      });
    } catch (e) {
      // the mark in the bridge still stops price checks
    }
    changed();
  }

  // ---- the reference (SPEC 5.3)

  // The tick: captures and encodes now, so the person sees what would be
  // uploaded before anything leaves this computer.
  async function setReference(on) {
    form.reference = !!on;
    if (!on) {
      formChanged();
      changed();
      return;
    }
    var d = described();
    if (!d.valid || !referenceWanted(d) || link.state !== "ok") {
      formChanged();
      changed();
      return;
    }
    dropReference();
    dropAwaiting("Not sent: the reference changed before the request was sent.");
    var mine = { work_id: null, state: "capturing", width: null, height: null, bytes: null, asset_id: null, target_key: targetKey(d), warnings: [], version: ++refVersion, error: null };
    ref = mine;
    formChanged();
    changed();
    try {
      var work = await ports.work.make();
      // Unticked or replaced while the folder was being made: nothing else will remove it.
      if (ref !== mine) {
        Promise.resolve(ports.work.remove(work.id)).catch(function () {});
        return;
      }
      mine.work_id = work.id;
      var cap = await call("capture", { comp_id: d.ids.comp_id, layer_id: d.ids.layer_id, view: d.mode === "replace" ? "behind" : "alone", dir: work.dir });
      if (!cap.ok) throw new errorsMod.ScenarioError(cap.error.type || "Internal", texts.plain(cap.error.message || "After Effects could not capture the frame."));
      // Captured, but something the capture changed stayed in the project: the reference is not used, and what stayed is said.
      if (cap.outcome === "partial") throw new errorsMod.ScenarioError("Internal", texts.fill(T.capture_partial, { what: stayedText(cap.stayed) }));
      var c = cap.result;
      if (ports.path.dirname(String(c.path)) !== work.dir) throw new errorsMod.ScenarioError("Internal", "The capture is not where the panel asked for it.");
      var side = null;
      var enc = null;
      var bytes = null;
      for (var step = 0; step <= API.uploads.reduce_steps; step++) {
        var name = "reference-" + step + ".png";
        enc = await ports.tool.encode({ bpc: c.bpc, linear: !!c.linearized, engine: c.color_engine === "ocio" ? "ocio" : "adobe", working_space: String(c.working_space || ""), quantized: !!c.quantized, max_side: side }, c.path, ports.path.join(work.dir, name));
        bytes = await ports.work.read(work.id, name);
        if (assetsMod.fits(bytes)) break;
        var long = Math.max(enc.width, enc.height);
        side = Math.floor(long * API.uploads.reduce_step);
        bytes = null;
        if (side < API.uploads.min_long_side_px) break;
      }
      if (ref !== mine) return;
      var size = bytes ? assetsMod.pngSize(bytes) : null;
      if (!bytes || !size) throw new errorsMod.ScenarioError("InvalidParameter", "The reference does not fit Scenario's upload limit.");
      mine.bytes = bytes;
      mine.width = size.width;
      mine.height = size.height;
      var warn = (enc && enc.warnings) || [];
      if (warn.indexOf("quantized_capture") >= 0) mine.warnings.push(T.reference_quantized);
      if (warn.indexOf("non_srgb_capture") >= 0) mine.warnings.push(T.reference_non_srgb);
      if (c.width && size.width < c.width) mine.warnings.push(texts.fill(T.reference_reduced, { w: size.width, h: size.height }));
      mine.state = "ready";
      mine.version = ++refVersion;
    } catch (e) {
      if (ref !== mine) return;
      recordError((e && e.type) || "Internal");
      mine.state = "failed";
      mine.error = texts.plain((e && e.message) || "The reference could not be made.");
      if (mine.work_id) Promise.resolve(ports.work.remove(mine.work_id)).catch(function () {});
      mine.work_id = null;
    }
    changed();
  }

  function stayedText(list) {
    var out = [];
    if (Array.isArray(list)) for (var i = 0; i < list.length && i < 10; i++) if (typeof list[i] === "string" && list[i]) out.push(texts.plain(list[i], 200));
    return out.length ? out.join("; ") : T.something_stayed;
  }

  // The first click with a reference: uploads it, then asks for the price.
  // No paid request is sent here.
  async function uploadThenPrice() {
    var d = described();
    var mine = ref;
    if (!mine || mine.state !== "ready" || !mine.bytes || busy.uploading) return;
    var m = model();
    var acc = account.current();
    busy.uploading = true;
    mine.state = "uploading";
    changed();
    var row = null;
    try {
      row = await ledger.create(rowFields(d, m, acc, { state: "uploading_inputs" }));
      awaiting = row.local_id;
      // The key the row was made for is still the one signed in, checked with nothing awaited between here and the
      // moment the client reads the key for the upload: otherwise the frame is not sent.
      var still = account.current();
      if (!still || !acc || still.key_hash !== acc.key_hash) {
        var moved = new errorsMod.ScenarioError("NotSignedIn", still ? T.not_sent_key_changed : T.not_sent_signed_out);
        moved.beforeSend = true;
        moved.notSent = true;
        throw moved;
      }
      var up = await assetsMod.uploadReference(client, mine.bytes, API.uploads.name_prefix + row.local_id.slice(0, 8) + ".png");
      if (ref !== mine) throw new errorsMod.ScenarioError("Internal", "The target changed during the upload.");
      mine.asset_id = up.asset_id;
      mine.state = "uploaded";
      await ledger.update(row.local_id, { state: "awaiting_approval", reference_asset_id: up.asset_id });
    } catch (e) {
      recordError((e && e.type) || "Internal");
      if (ref === mine) {
        mine.state = "ready";
        message = explain(e);
      }
      if (row) {
        awaiting = awaiting === row.local_id ? null : awaiting;
        var c = charges.notSent();
        ledger.update(row.local_id, { state: "not_sent", error: e && e.notSent ? e.message : "Not sent: the reference could not be uploaded.", cu_charged: c.cu_charged, refunded: c.refunded }).catch(function () {});
      }
      busy.uploading = false;
      changed();
      return;
    } finally {
      // The encoded file is deleted after upload or failure; the bytes stay
      // in memory for the thumbnail until the reference is dropped.
      if (mine.work_id) Promise.resolve(ports.work.remove(mine.work_id)).catch(function () {});
      mine.work_id = null;
    }
    busy.uploading = false;
    await priceNow();
  }

  function rowFields(d, m, acc, extra) {
    var out = {
      key_hash: acc ? acc.key_hash : null,
      // a browser sign-in's job: the person, and the Scenario project its requests name (jobs-api.js forRow)
      person_hash: acc && acc.person_hash ? acc.person_hash : null,
      scenario_project: acc && acc.kind === "browser" ? acc.project_id : null,
      kind: kind(),
      model_id: m.id,
      model_name: m.name,
      mode: d.ids.mode,
      project_path: d.ids.project_path,
      project_name: host && host.project ? texts.plain(host.project.name || "", 256) : null,
      comp_id: d.ids.comp_id,
      comp_name: d.comp_name,
      layer_id: d.ids.layer_id
    };
    for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) out[k] = extra[k];
    return out;
  }

  // ---- the two clicks that can spend

  function needsConfirm(q) {
    if (q.price_kind === "from") return true;
    var range = q.price_kind === "range" && q.max_t !== null;
    return price.above(range ? q.max_t : q.cost_t, range ? false : !!q.under, price.toThousandths(settings.confirm_above));
  }

  // The Generate button.
  async function generate() {
    if (busy.paying || busy.uploading || checksStopped) return;
    message = null;
    followed = null;
    var d = described();
    if (link.state !== "ok" || !account.current() || !d.valid) return;
    var r = request(d);
    if (!r) return;
    if (r.needs_upload) {
      if (ref && ref.state === "ready") await uploadThenPrice();
      return;
    }
    var q = quote.id ? quotes.get(quote.id) : null;
    var fp = quotes.fingerprintOf({ model_id: r.model.id, body: r.body, target: r.target, project: r.project });
    if (!q || quote.key !== r.key || quotes.refusal(q.id, fp)) {
      // No price, or a price that expired or was for something else: check
      // the price again and spend nothing.
      await priceNow();
      return;
    }
    // A job of this very request (same fingerprint) is still running: the card asks first, and nothing is sent.
    var running = runningLike(fp);
    if (running || needsConfirm(q)) {
      confirmFor = q.id;
      confirmRunning = !!running;
      changed();
      return;
    }
    await pay(q, r, fp, d);
  }

  function runningLike(fp) {
    var all = ledger.all();
    for (var i = 0; i < all.length; i++) if (all[i].fingerprint === fp && RUNNING.indexOf(all[i].state) >= 0) return all[i];
    return null;
  }

  // The confirmation card's button.
  async function confirm() {
    if (busy.paying || !confirmFor || checksStopped) return;
    var id = confirmFor;
    confirmFor = null;
    confirmRunning = false;
    var d = described();
    var r = request(d);
    var q = quotes.get(id);
    var fp = r && !r.needs_upload ? quotes.fingerprintOf({ model_id: r.model.id, body: r.body, target: r.target, project: r.project }) : null;
    if (!r || r.needs_upload || !q || quote.id !== id || quote.key !== r.key || quotes.refusal(id, fp)) {
      // The price expired while the card was open: check again, spend nothing.
      await priceNow();
      return;
    }
    await pay(q, r, fp, d);
  }

  function cancelConfirm() {
    confirmFor = null;
    confirmRunning = false;
    changed();
  }

  // Holds the target of the click in After Effects. Resolves { ok, token } or { ok: false, text }: no
  // answer within HOLD_TIMEOUT_MS is a refusal, and an answer that comes later is ignored.
  function holdTarget(d) {
    return new Promise(function (resolve) {
      var done = false;
      var timer = setT(function () {
        if (done) return;
        done = true;
        resolve({ ok: false, text: T.hold_timeout });
      }, HOLD_TIMEOUT_MS);
      call("hold", { comp_id: d.ids.comp_id, layer_id: d.ids.layer_id }).then(function (held) {
        if (done) return;
        done = true;
        clearT(timer);
        if (!held.ok) resolve({ ok: false, text: "Not sent: " + texts.plain((held.error && held.error.message) || "After Effects did not keep the target.") });
        else resolve({ ok: true, token: held.result && typeof held.result.token === "string" ? held.result.token : null });
      });
    });
  }

  // A click that stopped before its quote was taken: the row says not sent. The row waiting with an
  // uploaded reference takes the outcome; else a new row records it. Returns true when the awaiting row was used.
  async function notSentBeforeTake(d, r, acc, text) {
    var c = charges.notSent();
    var patch = { state: "not_sent", error: text, cu_charged: c.cu_charged, refunded: c.refunded, finished_at: new Date(now()).toISOString() };
    var used = false;
    try {
      if (awaiting && ledger.get(awaiting) && ledger.get(awaiting).state === "awaiting_approval") {
        var id = awaiting;
        awaiting = null;
        used = true;
        await ledger.update(id, patch);
      } else {
        await ledger.create(rowFields(d, r.model, acc, Object.assign({ kind: r.kind }, patch)));
      }
    } catch (e) {
      // nothing was sent: a row that could not be written says nothing false
    }
    return used;
  }

  // Sends the one paid request of a click. Reached from generate() and
  // confirm() only. Order: the target is held, then the quote is taken and
  // the row is written as submitting, then the paid request leaves.
  async function pay(q, r, fp, d) {
    if (busy.paying) return;
    if (now() < pausedUntil) {
      message = texts.fill(T.paused, { n: Math.ceil((pausedUntil - now()) / 1000) });
      changed();
      return;
    }
    if (ledger.inFlight(fp, awaiting)) {
      message = T.matching_running;
      changed();
      return;
    }
    busy.paying = true;
    changed();
    var acc = account.current();
    var rowId = null;
    var taken = null;
    // keep: the click stopped before its quote was taken and no reference row was closed: the quote stays usable.
    var keep = false;
    // sent: the paid request may have left this computer. answer: what Scenario said. From there on nothing may
    // call the row "not sent" unless Scenario itself refused the request, or the client refused it before sending.
    var sent = false;
    var answer = null;
    var jobId = null;
    try {
      // The target is held by id from the click; the placement falls back to the project's path only when
      // After Effects no longer knows the token (a restart). Held before the quote is taken: a hold that fails
      // or does not answer spends nothing and leaves the quote usable.
      var held = await holdTarget(d);
      var cur = account.current();
      if (!held.ok || !cur || !acc || cur.key_hash !== acc.key_hash) {
        var why = !held.ok ? held.text : T.not_sent_signed_out;
        keep = !(await notSentBeforeTake(d, r, acc, why)) && held.ok === false;
        message = why;
        return;
      }
      taken = quotes.take(q.id, fp);
      var param = r.model.prompt.param;
      var fields = rowFields(d, r.model, acc, {
        state: "submitting",
        // the kind of the request that is paid, not the setting, which can change while the target is held
        kind: r.kind,
        idempotency_key: taken.id,
        fingerprint: fp,
        body_hash: taken.body_hash,
        parameters: withoutPrompt(taken.body, param),
        prompt_param: param,
        prompt_sha256: hashText(String(taken.body[param])),
        price_kind: taken.price_kind,
        cu_quoted: taken.cost,
        cu_quoted_max: taken.cost_max,
        reference_asset_id: ref && ref.asset_id ? ref.asset_id : null,
        target_token: held.token,
        claimed_at: new Date(now()).toISOString(),
        error: null
      });
      // The row is on disk before anything is sent.
      if (awaiting && ledger.get(awaiting) && ledger.get(awaiting).state === "awaiting_approval") {
        rowId = awaiting;
        await ledger.update(rowId, fields);
      } else {
        rowId = (await ledger.create(fields)).local_id;
      }
      awaiting = null;
      prompts[rowId] = String(taken.body[param]);
      // The key the price and the row were made for is still the one signed in, checked with nothing awaited between
      // here and the moment the client reads the key for the request: otherwise nothing is sent.
      var still = account.current();
      if (!still || still.key_hash !== acc.key_hash) {
        var why2 = still ? T.not_sent_key_changed : T.not_sent_signed_out;
        var none0 = charges.notSent();
        message = why2;
        await ledger.update(rowId, { state: "not_sent", error: why2, cu_charged: none0.cu_charged, refunded: none0.refunded, finished_at: new Date(now()).toISOString() });
        return;
      }
      sent = true;
      var res = await paidMod.submit(client, r.model.id, taken.body);
      answer = res.status;
      if (res.status === "queued") {
        jobId = res.job_id;
        followed = rowId;
        await ledger.update(rowId, { state: "queued", job_id: res.job_id, submitted_at: new Date(now()).toISOString() });
        runner.track(rowId).catch(function () {});
      } else if (res.status === "not_sent") {
        recordError((res.error && res.error.type) || "Internal");
        if (res.pause_s) pausedUntil = now() + res.pause_s * 1000;
        var none = charges.notSent();
        await ledger.update(rowId, { state: "not_sent", error: texts.plain(res.reason), cu_charged: none.cu_charged, refunded: none.refunded, finished_at: new Date(now()).toISOString() });
        message = texts.plain(res.reason);
      } else {
        recordError("Uncertain");
        if (res.alarm) {
          checksStopped = true;
          call("panel_state", { price_checks_stopped: true }).catch(function () {});
        }
        await ledger.update(rowId, { state: "uncertain", error: "Unknown: " + texts.plain(res.reason) });
      }
    } catch (e) {
      recordError((e && e.type) || "Internal");
      // The client refused the paid request before sending it (a sign-out in the meantime, a broken path):
      // nothing left this computer.
      var unsent = !!(e && e.beforeSend) && answer === null;
      if (sent && answer !== "not_sent" && !unsent) {
        // The request left. A job Scenario accepted keeps its id and is followed; with no answer the row is Unknown and
        // only the person resolves it. A write that fails again leaves "submitting" on disk, which reopens as Unknown.
        message = jobId ? null : "Unknown: the request was sent and its answer could not be recorded. Resolve it in Jobs.";
        if (rowId) {
          var after = jobId ? { state: "queued", job_id: jobId, submitted_at: new Date(now()).toISOString() } : { state: "uncertain", error: "Unknown: the request was sent and its answer could not be recorded." };
          ledger
            .update(rowId, after)
            .then(function () {
              if (jobId) runner.track(rowId).catch(function () {});
            })
            .catch(function () {});
        }
        return;
      }
      // Refused before anything left this computer, or refused by Scenario.
      var text = e && e.type === "NotSignedIn" ? (e.accountChanged ? T.not_sent_account_changed : T.not_sent_signed_out) : "Not sent: " + texts.plain((e && e.message) || "the request could not be prepared.");
      message = e && e.type === "QuoteInvalid" ? null : text;
      if (rowId) {
        var n = charges.notSent();
        ledger.update(rowId, { state: "not_sent", error: text, cu_charged: n.cu_charged, refunded: n.refunded }).catch(function () {});
      }
    } finally {
      busy.paying = false;
      if (keep) {
        // Nothing was taken: the price on screen still pays for the next click.
        changed();
      } else {
        // The reference was for that request: the next one captures again.
        dropReference();
        form.reference = false;
        quote = { state: "none", id: null, key: null, error: null, type: null };
        rows = {};
        // formChanged() clears the line under the button: the click's outcome stays.
        var said = message;
        formChanged();
        message = said;
        changed();
      }
    }
  }

  // ---- account

  // What a sign-out leaves behind it in this panel, once the key is gone from memory: the reference and its
  // waiting row, the prices, and every job still running, marked so it waits for Place after the next sign-in.
  async function afterSignOut() {
    // the model list's prices were another account's or another project's
    rows = {};
    dropReference();
    dropAwaiting(T.not_sent_signed_out);
    quotes.forget();
    try {
      await runner.signOut();
    } catch (e) {
      // a row that could not be marked is left as it was
    }
  }

  async function saveAndTest(keyText, secretText) {
    busy.signing = { n: 1, of: 2 };
    signIn = null;
    changed();
    var before = account.current();
    var out = await auth.saveAndTest(keyText, secretText, {
      onStep: function (n, of) {
        busy.signing = { n: n, of: of };
        changed();
      }
    });
    busy.signing = null;
    signIn = out;
    if (out.ok) {
      var after = account.current();
      // A different key saved while signed in is a sign-out of the first key, then a sign-in: the first key's
      // running jobs wait for Place when it signs in again, never land by themselves.
      if (before && after && before.key_hash !== after.key_hash) await afterSignOut();
      if (account.leftBehindOnce()) {
        recordError("KeyNotRemoved");
        signIn = { ok: true, note: "old_key_kept" };
      }
      runner.resume();
      formChanged();
    }
    changed();
    return { ok: !!out.ok };
  }

  // ---- Sign in with Scenario

  // After a browser sign-in or a project change was saved: as after Save and test. The same person choosing another
  // of their projects is not a sign-out: jobs still running in the first project are followed and land as they
  // would have. What was priced or uploaded for the first project is dropped, since the next request goes to the other.
  async function afterSaved(before) {
    var after = account.current();
    var samePerson = !!(before && after && before.person_hash && before.person_hash === after.person_hash);
    if (before && after && before.key_hash !== after.key_hash) {
      if (samePerson) {
        rows = {};
        dropReference();
        dropAwaiting(T.not_sent_project_changed);
        quotes.forget();
      } else await afterSignOut();
    }
    if (account.leftBehindOnce()) {
      recordError("KeyNotRemoved");
      signIn = { ok: true, note: "old_key_kept" };
    }
    runner.resume();
    formChanged();
  }

  async function signInWithBrowser() {
    if (busy.signing || browserView) return { ok: false };
    signIn = null;
    browserView = { phase: "starting" };
    changed();
    var before = account.current();
    var me = browserView;
    var out = await auth.signInWithBrowser({
      onCode: function (c) {
        if (browserView !== me) return;
        me.phase = "code";
        me.code = c.user_code;
        me.page = c.page;
        changed();
      },
      onStep: function () {
        if (browserView !== me) return;
        me.phase = "reading";
        changed();
      },
      // The one project is being saved: Cancel is off until that ends.
      onSaving: function () {
        if (browserView !== me) return;
        me.saving = true;
        changed();
      }
    });
    if (browserView !== me) return { ok: false };
    if (out.ok && out.choose) {
      browserView = { phase: "choose", teams: out.teams, current: null };
      changed();
      return { ok: true };
    }
    browserView = null;
    signIn = out.state === "cancelled" ? null : out;
    if (out.ok) await afterSaved(before);
    changed();
    return { ok: !!out.ok };
  }

  // Cancel, or leaving the sign-in: nothing is saved, and a sign-in waiting for its project is revoked. While a
  // project is being saved there is nothing to cancel: the sign-in screen stays until the save ends.
  function cancelBrowser() {
    if (auth.cancelBrowser() === false) return;
    browserView = null;
    changed();
  }

  // Choose another project, for the saved browser sign-in: the chooser opens on its projects.
  async function chooseAnotherProject() {
    var c = account.current();
    if (!c || c.kind !== "browser" || busy.signing || browserView) return { ok: false };
    signIn = null;
    browserView = { phase: "reading" };
    changed();
    var me = browserView;
    var out = await auth.listChoices();
    if (browserView !== me) return { ok: false };
    if (!out.ok) {
      browserView = null;
      signIn = out;
      changed();
      return { ok: false };
    }
    browserView = { phase: "choose", teams: out.teams, current: c.project_id };
    changed();
    return { ok: true };
  }

  async function chooseProject(projectId) {
    if (!browserView || browserView.phase !== "choose" || browserView.saving) return { ok: false };
    var me = browserView;
    me.saving = true;
    changed();
    var before = account.current();
    var out = await auth.chooseProject(String(projectId));
    me.saving = false;
    signIn = out;
    // Not saved: the list stays, with what went wrong, while there is still a sign-in to choose for (the one waiting
    // for its project, or the saved one). Choosing again tries again; Cancel ends a sign-in that waits.
    var cur = account.current();
    var canRetry = !out.ok && (auth.waiting() || !!(cur && cur.kind === "browser"));
    if (browserView === me && !canRetry) browserView = null;
    if (out.ok) await afterSaved(before);
    changed();
    return { ok: !!out.ok };
  }

  // The sign-in page again, for a browser that did not open or a tab that was closed.
  function openSignInPage() {
    return browserView && browserView.page && ports.openPage ? ports.openPage(browserView.page) : Promise.resolve(false);
  }

  function copySignInCode() {
    return browserView && browserView.code ? ports.copy(browserView.code) : Promise.resolve(false);
  }

  async function testConnection() {
    busy.signing = { n: 1, of: 2 };
    changed();
    var out = await auth.testConnection({
      onStep: function (n, of) {
        busy.signing = { n: n, of: of };
        changed();
      }
    });
    busy.signing = null;
    signIn = out;
    changed();
    return { ok: !!out.ok };
  }

  // Sign out: the keychain entry is removed first. From the click on, the account gives out no key, so nothing
  // can be paid, and polling pauses. Removed: the panel forgets the key and a job still running waits for Place
  // after the next sign-in. Not removed: the panel stays signed in, says the key is still saved and where, and
  // polling goes on.
  async function signOut() {
    // A project of the saved sign-in is being saved: Sign out waits for another click once that ends, so the removal
    // never runs between that save's entry and its pointer.
    if (browserView && browserView.saving) return;
    runner.stop();
    signIn = null;
    if (browserView) cancelBrowser();
    var wasBrowser = !!(account.current() && account.current().kind === "browser");
    changed();
    try {
      await auth.signOut();
    } catch (e) {
      recordError(e && e.keyKept ? "KeyNotRemoved" : "Internal");
      if (e && e.keyKept) signIn = { ok: false, state: ports.store.kind === "file" ? "kept_file" : wasBrowser ? "sign_in_kept" : "key_kept" };
      runner.resume();
      changed();
      return;
    }
    await afterSignOut();
    formChanged();
    changed();
  }

  // ---- settings

  async function setBridge(name, value) {
    if (["agents_may_modify", "agents_may_switch_renderer", "leave_prompts", "leave_prices"].indexOf(name) < 0) return;
    var out = await call("settings_set", { name: name, value: !!value });
    if (out.ok && out.result) {
      for (var k in bridge) if (Object.prototype.hasOwnProperty.call(out.result, k)) bridge[k] = out.result[k];
    } else if (!out.ok) recordError(out.error.type || "Internal");
    changed();
  }

  function setConfirmAbove(n) {
    n = Number(n);
    if (!isFinite(n) || n < 0 || n > 1000000) return;
    settings.confirm_above = Math.round(n * 1000) / 1000;
    saveSettings();
    changed();
  }

  // ---- jobs

  async function job(action, id, arg) {
    var rec = ledger.get(id);
    if (!rec) return;
    if (action === "place") await runner.place(id, false);
    else if (action === "place_here") await runner.place(id, true);
    else if (action === "resume") await runner.resumeDownload(id);
    else if (action === "check_again") {
      await runner.checkAgain(id);
      changed();
    } else if (action === "link") await runner.link(id, arg);
    else if (action === "mark_not_sent") await runner.markNotSent(id);
    else if (action === "dismiss") await runner.dismiss(id);
    else if (action === "copy_error") await ports.copy(redactor.apply(texts.status(rec) + (rec.job_id ? " (" + rec.job_id + ")" : "")));
  }

  // The Jobs screen was opened: failed and blocked rows up to now stop counting in the header, and a failure shown
  // under the button goes.
  function jobsSeen() {
    listSince = settings.jobs_seen_at;
    settings.jobs_seen_at = now();
    saveSettings();
    var rec = followed ? ledger.get(followed) : null;
    if (!rec || ledgerMod.ACTIVE.indexOf(rec.state) < 0) followed = null;
    changed();
  }

  // ---- diagnostics (SPEC 5.2): versions, system, switches, counts, error
  // types. Never a prompt, a name, an id, a path, a key or a token.
  function diagnostics() {
    var c = ledger.counts();
    var lines = [
      "Scenario for After Effects " + VERSION,
      "Scenario script in After Effects: " + (link.version || "not loaded") + " (" + link.state + ")",
      "System: " + texts.plain((ports.platform && ports.platform.os) || "unknown", 80),
      "After Effects: " + texts.plain((ports.platform && ports.platform.host) || "unknown", 40),
      texts.fill(T.diag_signed_in, { how: account.current() ? (account.current().kind === "browser" ? T.diag_signed_in_how.browser : T.diag_signed_in_how.key) : T.diag_signed_in_how.none, store: ports.store.kind || "keychain" }),
      "Agents may modify the project: " + (bridge.agents_may_modify ? "on" : "off"),
      "Agents may switch a comp to Advanced 3D: " + (bridge.agents_may_switch_renderer ? "on" : "off"),
      "Leave prompts out: " + (bridge.leave_prompts ? "on" : "off") + ", leave prices out: " + (bridge.leave_prices ? "on" : "off"),
      "Price checks stopped: " + (checksStopped ? "yes" : "no"),
      "Jobs: " + (Object.keys(c).sort().map(function (k) { return k + " " + c[k]; }).join(", ") || "none"),
      "Last errors: " + (settings.errors.join(", ") || "none")
    ];
    return redactor.apply(lines.join("\n"));
  }

  // ---- the view

  function jobRow(rec) {
    var c = rec.state === "uncertain" ? resolver.lastCheck(rec.local_id) : null;
    var names = texts.actions(rec, { check: c, fresh: c ? resolver.fresh(c) : false });
    var out = {
      id: rec.local_id,
      title: texts.title(rec),
      status: texts.status(rec),
      detail: texts.detail(rec),
      attention: needsPerson(rec),
      actions: names.map(function (a) {
        return { name: a, label: T.act[a], disabled: a === "place_here" && !(host && host.comp), hint: a === "place_here" && !(host && host.comp) ? T.click_comp_first : null };
      }),
      note: rowNote(rec),
      lines: placeLines(rec, true),
      check: null
    };
    if (c) {
      var exact = c.candidates.filter(function (x) { return x.exact; });
      out.check = {
        text: !c.complete && c.error ? texts.fill(T.check_incomplete, { text: texts.plain(c.error) }) : exact.length === 1 ? T.check_one : exact.length > 1 ? texts.fill(T.check_many, { n: exact.length }) : c.candidates.length ? texts.fill(T.check_others, { n: c.candidates.length }) : T.check_none,
        preselected: c.preselected,
        candidates: c.candidates.slice(0, 10).map(function (x) {
          return { job_id: x.job_id, label: (x.created_at ? x.created_at.replace("T", " ").slice(0, 19) : "") + " · " + (x.exact ? "matches" : "does not match") + " · " + (x.remote_status || "") };
        })
      };
    }
    return out;
  }

  // A row the person has to act on: Unknown, waiting for Place, placement or download failed, key refused, and a failed or
  // blocked row that ended after the Jobs screen was last opened. The header counts these.
  function needsPerson(rec) {
    if (["uncertain", "apply_failed", "download_failed", "ready"].indexOf(rec.state) >= 0) return true;
    if (rec.key_refused && (rec.state === "queued" || rec.state === "generating")) return true;
    if (rec.state === "failed" || rec.state === "blocked") {
      var at = Date.parse(rec.finished_at || rec.created_at || "");
      return !(at <= settings.jobs_seen_at);
    }
    return false;
  }

  function rowNote(rec) {
    if (rec.key_refused && (rec.state === "queued" || rec.state === "generating")) return isBrowser() ? T.job_sign_in_refused : T.job_key_refused;
    // Nothing polls a running job of another key, or any job while signed out.
    if (UNFOLLOWED.indexOf(rec.state) >= 0) {
      var acc = account.current();
      // a job a browser sign-in made says "account", one a key made says "key"
      if (!acc) return rec.person_hash ? T.job_not_followed_signed_out_browser : T.job_not_followed_signed_out;
      var samePerson = !!(acc.person_hash && rec.person_hash === acc.person_hash && rec.scenario_project);
      if (rec.key_hash !== acc.key_hash && !samePerson) return rec.person_hash ? T.job_not_followed_other_account : T.job_not_followed_other_key;
    }
    if (rec.state !== "applied" && rec.state !== "ready") return null;
    return rec.in_project_folder === false ? T.unsaved_note : null;
  }

  function sentence(t) {
    t = String(t || "").trim();
    return t && !/[.!?]$/.test(t) ? t + "." : t;
  }

  // The line under the button for the last paid click: its live status while it runs; how it ended when it did not
  // end placed. Placed: the Last line says it.
  function followLine() {
    var rec = followed ? ledger.get(followed) : null;
    if (!rec || rec.state === "applied") return null;
    if (ledgerMod.ACTIVE.indexOf(rec.state) >= 0) {
      var live = rec.state === "queued" ? "Queued on Scenario" : rec.state === "generating" ? "Generating on Scenario" + (typeof rec.progress === "number" && rec.progress > 0 && rec.progress < 1 ? ", " + Math.round(rec.progress * 100) + "%" : "") : rec.state === "applying" ? "Placing the result" : texts.status(rec);
      return texts.fill(T.follow_running, { status: live });
    }
    var st = texts.status(rec);
    if (rec.state === "failed") st = st === T.follow_failed_plain ? st : texts.fill(T.follow_failed, { reason: st });
    var out = sentence(st);
    var money = rec.state === "failed" || rec.state === "blocked" ? texts.detail(rec) : "";
    if (money) out += " " + sentence(money);
    return out + " " + T.see_jobs;
  }

  // What the bridge said about a placement beyond ok: its warnings, then what stayed in the project.
  // withNoUndo: false leaves out the warning shown beside the Undo line.
  function placeLines(rec, withNoUndo) {
    var out = [];
    var w = Array.isArray(rec.place_warnings) ? rec.place_warnings : [];
    for (var i = 0; i < w.length; i++) if (withNoUndo || w[i] !== rec.place_no_undo) out.push(w[i]);
    var st = Array.isArray(rec.place_stayed) ? rec.place_stayed : [];
    for (var j = 0; j < st.length; j++) out.push(texts.fill(T.stayed, { what: st[j] }));
    return out;
  }

  // The Jobs list: every row that needs the person or is still in flight, and every failed or blocked row that ended
  // since the visit before this one (the rows the header counted when Jobs was opened), then the newest other rows
  // until the list holds JOBS_SHOWN rows. One list, newest first.
  function shownJobs(all) {
    var since = listSince === null ? settings.jobs_seen_at : listSince;
    var needs = function (x) {
      if (NEEDS_PERSON.indexOf(x.state) >= 0 || ledgerMod.ACTIVE.indexOf(x.state) >= 0) return true;
      if (x.state !== "failed" && x.state !== "blocked") return false;
      var at = Date.parse(x.finished_at || x.created_at || "");
      return !(at <= since);
    };
    var room = JOBS_SHOWN - all.filter(needs).length;
    return all.filter(function (x) {
      if (needs(x)) return true;
      return room-- > 0;
    });
  }

  function view() {
    var acc = account.current();
    var d = described();
    var m = model();
    var k = kind();
    var r = request(d);
    var act = targetMod.action(d.valid ? d.mode : "new", k);
    var q = quote.id ? quotes.get(quote.id) : null;
    var expired = !!q && now() >= q.expires_at;
    var refLabel = d.valid && m ? targetMod.referenceLabel(d.mode, k, m) : null;
    var linkText = link.state === "pref_off" ? T.link_pref_off : link.state === "missing" ? T.link_missing : link.state === "version" ? T.link_version : null;
    var planned = r && r.planned ? r.planned : null;
    var button = { label: act, enabled: false, busy: false };
    var under = [];
    var promptLen = form.prompt.trim().length;
    if (busy.paying) button = { label: act + " · …", enabled: false, busy: true };
    else if (link.state !== "ok" || !acc || !d.valid) button = { label: act, enabled: false, busy: false };
    else if (checksStopped) {
      button = { label: act, enabled: false, busy: false };
      under.push(T.checks_stopped);
    } else if (!promptLen) button = { label: T.fill_prompt, enabled: false, busy: false };
    else if (m && promptLen > m.prompt.max) {
      button = { label: act, enabled: false, busy: false };
      under.push(texts.fill(T.prompt_too_long, { n: m.prompt.max }));
    } else if (r && r.needs_upload) button = { label: texts.fill(T.upload_then_price, { action: act }), enabled: !!ref && ref.state === "ready" && !busy.uploading, busy: busy.uploading || (!!ref && (ref.state === "capturing" || ref.state === "uploading")) };
    else if (quote.state === "checking") button = { label: act + " · …", enabled: false, busy: true };
    else if (quote.state === "quoted" && q) {
      button = { label: act + " · " + q.label, enabled: true, busy: false };
      if (q.price_kind === "from") under.push(T.charge_can_be_higher);
      if (m && m.no_refund) under.push(T.no_refund);
    } else button = { label: act, enabled: quote.state === "failed" ? false : true, busy: false };
    if (planned && planned.size_line) under.unshift(planned.size_line);
    if (planned && planned.duration_line) under.unshift(planned.duration_line);
    if (planned) for (var n = 0; n < planned.notes.length; n++) under.push(planned.notes[n]);
    if (message) under.push(message);
    var follow = followLine();
    if (follow && follow !== message) under.push(follow);
    if (link.busy) under.push(T.host_busy);
    var conf = null;
    // Price checks stopped: the card is not shown, and confirm() refuses on its own.
    if (confirmFor && q && q.id === confirmFor && !checksStopped) {
      // The model, and for a video the length paid for (planned.duration: what the model makes).
      var what = (m ? m.name : "") + (k === "video" && planned && planned.duration ? ", " + models.secondsText(planned.duration) : "");
      var n = q.price_kind === "range" && q.max_t !== null ? price.display(q.max_t) : price.amount(q.cost_t, q.under);
      var cost = q.price_kind === "from" ? texts.fill(T.confirm_from, { what: what, n: price.amount(q.cost_t, q.under) }) : needsConfirm(q) ? texts.fill(T.confirm, { what: what, n: n, limit: price.display(price.toThousandths(settings.confirm_above)) }) : texts.fill(T.confirm_plain, { what: what, n: n });
      conf = {
        text: (confirmRunning ? T.confirm_running + " " : "") + cost,
        action: act + " · " + q.label,
        cancel: T.cancel
      };
    }
    var all = ledger.all();
    var lastRec = last ? ledger.get(last.id) : null;
    return {
      version: VERSION,
      header: {
        title: T.product + (acc ? " · " + (acc.project_name || (acc.kind === "browser" ? T.scenario_project : "key …" + acc.key_last4)) : ""),
        dot: link.state === "ok" ? (acc ? "ok" : "idle") : "off",
        agents_can_edit: !!bridge.agents_may_modify,
        attention: all.filter(needsPerson).length
      },
      link: { state: link.state, text: linkText, version: link.version, busy: !!link.busy },
      account: {
        signed_in: !!acc,
        kind: acc ? acc.kind || "key" : null,
        project_name: acc ? acc.project_name : null,
        key_last4: acc ? acc.key_last4 : null,
        // a browser sign-in: "Team / Project" and who signed in
        project_line: acc && acc.kind === "browser" ? texts.fill(T.project_line, { project: (acc.team_name ? acc.team_name + " / " : "") + (acc.project_name || T.scenario_project) }) : null,
        signed_in_as: acc && acc.kind === "browser" ? (acc.email ? texts.fill(T.signed_in_as, { email: acc.email }) : T.signed_in_browser) : null,
        stored: ports.store.kind === "file" ? T.stored_file : acc && acc.kind === "browser" ? T.stored_keychain_browser : T.stored_keychain,
        browser: browserView ? browserLines(browserView) : null,
        testing: busy.signing ? texts.fill(T.testing, busy.signing) : null,
        outcome: outcomeOf()
      },
      target: { valid: d.valid, line: d.line, sub_line: d.sub_line, modes: d.modes, mode_line: d.mode_line, notes: d.notes },
      form: {
        kind: k,
        kinds: models.KINDS.map(function (x) { return { id: x, label: x === "video" ? T.kind_video : T.kind_image, selected: x === k }; }),
        models: models.list(k).map(function (x, i) {
          // a row priced for another prompt, target or reference shows no price
          var row = rows[x.id] && promptLen && d.valid && rows[x.id].key === rowKey(d) ? rows[x.id] : null;
          return { id: x.id, name: x.name, blurb: x.blurb, recommended: i === 0, selected: !!m && x.id === m.id, price: row ? row.label : T.price_after_prompt, price_note: row ? row.note || null : null };
        }),
        prompt: form.prompt,
        reference: refLabel ? { label: refLabel, ticked: form.reference, state: ref ? ref.state : "none", width: ref ? ref.width : null, height: ref ? ref.height : null, caption: targetMod.referenceCaption(d.mode, k, d.covers_frame), warnings: ref ? ref.warnings.slice() : [], error: ref ? ref.error : null, version: ref ? ref.version : 0 } : null
      },
      button: button,
      under: under,
      // A refused key: Retry cannot succeed; the way out is in Settings.
      price_error: quote.state === "failed" ? (quote.type === "Unauthorized" ? { text: texts.fill(T.price_failed, { text: quote.error }) + " " + (isBrowser() ? T.browser_refused_next : T.key_refused_next), retry: null, settings: T.open_settings } : { text: texts.fill(T.price_failed, { text: quote.error }), retry: T.retry, settings: null }) : null,
      price_expired: quote.state === "quoted" && expired,
      confirm: conf,
      last: lastRec && lastRec.placed ? { line: texts.fill(T.last, { kind: texts.kindWord(lastRec.kind), price: charges.words(lastRec), comp: lastRec.placed.comp_name || lastRec.comp_name || "" }), undo: lastRec.placed.undo_name ? texts.fill(T.undo, { name: lastRec.placed.undo_name }) : null, undo_note: lastRec.place_no_undo || null, lines: placeLines(lastRec, false) } : null,
      jobs: shownJobs(all).map(jobRow),
      settings: {
        confirm_above: settings.confirm_above,
        switches: { available: bridge.available !== false, agents_may_modify: !!bridge.agents_may_modify, agents_may_switch_renderer: !!bridge.agents_may_switch_renderer },
        leave_prompts: !!bridge.leave_prompts,
        leave_prices: !!bridge.leave_prices,
        bridge_ok: link.state === "ok",
        pref: link.state === "ok" ? true : link.pref_on_disk,
        clients: connect.rows(clients, now(), VERSION, ports.platform || {})
      }
    };
  }

  // The last sign-in outcome in words: { ok, text }, or null.
  function outcomeOf() {
    return signIn ? (signIn.ok ? { ok: true, text: T.connected + (signIn.note && T.state[signIn.note] ? " " + T.state[signIn.note] : "") } : { ok: false, text: (T.state[signIn.state] || T.state.failed) + (signIn.scenario_message && ["cannot_generate", "failed", "browser_failed", "browser_check_failed"].indexOf(signIn.state) >= 0 ? " " + texts.plain(signIn.scenario_message) : "") }) : null;
  }

  // What the panel shows of the browser sign-in on screen.
  function browserLines(b) {
    var failed = b.phase === "choose" && !b.saving && signIn && !signIn.ok ? outcomeOf() : null;
    var out = { phase: b.phase, code: b.phase === "code" && b.code ? b.code : null, line: null, error: failed ? failed.text : null, can_cancel: !b.saving, teams: null, saving: !!b.saving };
    if (b.phase === "starting") out.line = T.browser_starting;
    else if (b.phase === "code") out.line = T.browser_code_wait;
    else if (b.phase === "reading") out.line = b.saving ? T.browser_saving : T.browser_reading;
    else if (b.phase === "choose") {
      out.line = b.saving ? T.browser_saving : T.browser_choose_note;
      out.teams = (b.teams || []).map(function (t) {
        return {
          name: t.name,
          none: t.projects.length ? null : T.browser_choose_none,
          projects: t.projects.map(function (p) {
            return { id: p.id, name: p.name, current: p.id === b.current };
          })
        };
      });
    }
    return out;
  }

  async function start() {
    if (started) return;
    started = true;
    await loadSettings();
    // Reference frames the panel left in work/ (closed before an upload) go after a day.
    try {
      if (ports.work && ports.work.sweep) await ports.work.sweep(WORK_MAX_AGE_MS);
    } catch (e) {
      log("work: old reference folders could not be removed");
    }
    await account.load();
    await ledger.load();
    await refresh();
    runner.resume();
    formChanged();
    changed();
  }

  return {
    start: start,
    view: view,
    refresh: refresh,
    onChange: function (fn) {
      listeners.push(fn);
    },
    // the form
    setPrompt: function (text) {
      text = String(text === null || text === undefined ? "" : text);
      if (text === form.prompt) return;
      form.prompt = text;
      formChanged();
      changed();
    },
    setKind: function (k) {
      if (models.KINDS.indexOf(k) < 0 || k === settings.kind) return;
      settings.kind = k;
      rows = {};
      saveSettings();
      formChanged();
      changed();
    },
    setModel: function (id) {
      if (!models.get(kind(), id)) return;
      settings.model[kind()] = id;
      saveSettings();
      formChanged();
      changed();
    },
    setMode: function (mode) {
      if (mode !== "replace" && mode !== "above") return;
      form.mode_choice = mode;
      formChanged();
      changed();
    },
    setReference: setReference,
    referenceBytes: function () {
      return ref && ref.bytes ? ref.bytes : null;
    },
    priceRows: priceRows,
    retryPrice: priceNow,
    // the two clicks that can spend
    generate: generate,
    confirm: confirm,
    cancelConfirm: cancelConfirm,
    // account
    splitPaste: function (text) {
      return split.splitPair(text);
    },
    saveAndTest: saveAndTest,
    signInWithBrowser: signInWithBrowser,
    cancelBrowser: cancelBrowser,
    chooseAnotherProject: chooseAnotherProject,
    chooseProject: chooseProject,
    openSignInPage: openSignInPage,
    copySignInCode: copySignInCode,
    testConnection: testConnection,
    signOut: signOut,
    // settings
    setBridge: setBridge,
    setConfirmAbove: setConfirmAbove,
    diagnostics: diagnostics,
    copy: function (what) {
      var text = what === "admin_request" ? T.admin_request_text : what === "skills" ? T.skills_command : what === "diagnostics" ? diagnostics() : connect.entry(what, VERSION, ports.platform || {});
      return text ? ports.copy(text) : Promise.resolve(false);
    },
    open: function (name) {
      var url = typeof name === "string" && Object.prototype.hasOwnProperty.call(API.links, name) && name !== "hosts" && name.charAt(0) !== "$" ? API.links[name] : null;
      return url ? ports.open(url) : Promise.resolve(false);
    },
    job: job,
    jobsSeen: jobsSeen,
    stop: function () {
      runner.stop();
      if (debounce) clearT(debounce);
    },
    texts: T
  };
}

module.exports = { create: create, VERSION: VERSION };
