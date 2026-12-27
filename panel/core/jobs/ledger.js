"use strict";
// The job ledger (SPEC 5.4): one JSON file per job in the panel's data
// folder, jobs/<row id>.json, written under a temporary name and renamed. It
// is the source of truth across restarts of the panel and of After Effects.
// Adapted from the Scenario plugin for Photoshop (MIT, Copyright (c) 2026
// Scenario), file plugin/src/jobs/ledger.js: same statuses, same restart
// rules, without `canceled` and `cancel_requested` (v1 cancels no job).
//
// When the records are read back (the copy with the higher revision wins when
// a write stopped between the temporary file and the rename):
//   submitting                          -> uncertain (a job may exist)
//   uploading_inputs, awaiting_approval -> not_sent
//   applying                            -> ready, with placement_checked
//                                          false: the runner first looks for
//                                          a layer tagged with the result,
//                                          then applied
//   queued, generating without a job id -> uncertain
// queued and generating resume polling; succeeded and downloading resume the
// download (the runner does both); download_failed, ready, apply_failed and
// uncertain stay. Nothing lands in a project by itself after a restart.
//
// A record holds (fields written by controller.js, runner.js and this file):
//   ids and times    local_id, revision, created_at, claimed_at, submitted_at,
//                    finished_at, placed_at, recovered_from, recovered_at,
//                    linked_at, signed_out_at, dismissed_at;
//   the request      state, key_hash (a hash of the key, never the key; for a
//                    browser sign-in, of the identity provider, the subject
//                    and the project), person_hash and scenario_project (a
//                    browser sign-in's job only: a hash of the identity
//                    provider and the subject, and the id of the Scenario
//                    project the job was made in), kind,
//                    model_id, model_name, parameters (without the prompt),
//                    prompt_param, prompt_sha256, body_hash, fingerprint,
//                    idempotency_key (the quote id), reference_asset_id,
//                    from_price_check;
//   the target       mode, project_path and project_name (the After Effects
//                    project at the click), comp_id, comp_name, layer_id,
//                    target_token (what the bridge's hold answered);
//   the money        price_kind, cu_quoted, cu_quoted_max, cu_record,
//                    cu_discount, no_refund, cu_charged, refunded;
//   the job          job_id, progress, asset_ids, outputs (asset id, local
//                    path of the downloaded file, state, bytes), download_final,
//                    in_project_folder, key_refused, error;
//   the placement    waiting_for_host, place_here, placement_checked, placed
//                    (comp id and name, layer id, undo step name, mode),
//                    place_outcome, place_stayed, place_warnings, place_no_undo
//                    (what the bridge said beyond ok).
// Never a key, a secret, a signed link, a header or a prompt.

var charges = require("../money/charges.js");

var DIR = "jobs";
var STATES = ["uploading_inputs", "awaiting_approval", "submitting", "queued", "generating", "succeeded", "downloading", "download_failed", "ready", "applying", "apply_failed", "applied", "failed", "blocked", "not_sent", "uncertain"];
var FINAL = ["applied", "failed", "blocked", "not_sent"];
// A request that may still spend, or may already have: a second identical
// request waits for it ("A matching request may already be running").
var IN_FLIGHT = ["uploading_inputs", "awaiting_approval", "submitting", "uncertain"];
var ACTIVE = ["uploading_inputs", "awaiting_approval", "submitting", "queued", "generating", "succeeded", "downloading", "applying"];
var LOCAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
var PROMPT_KEYS = ["prompt", "negativeprompt"];
var FILE_NAME = /^\d{4}-\d{2}-\d{2}-(image|video)-[A-Za-z0-9]{1,6}(-\d{1,3})?\.(png|jpg|webp|mp4|mov)$/;

function copy(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

// A saved result path the panel can trust again after a restart: absolute,
// in normal form, named as the panel names its downloads, and either in the
// plugin's imports folder or in <somewhere>/Scenario/<kind>/<YYYYMMDD>/.
function safeFile(p, importsDir) {
  if (typeof p !== "string" || p.length > 1024 || /[\u0000-\u001f\u007f]/.test(p)) return false;
  var s = p.replace(/\\/g, "/");
  if (!/^(\/|[A-Za-z]:\/)/.test(s) || s.indexOf("//") >= 0 || /(^|\/)\.\.?(\/|$)/.test(s)) return false;
  var cut = s.lastIndexOf("/");
  var dir = s.slice(0, cut);
  var name = s.slice(cut + 1);
  var m = FILE_NAME.exec(name);
  if (!m) return false;
  if (importsDir && dir === String(importsDir).replace(/\\/g, "/").replace(/\/+$/, "")) return true;
  return new RegExp("/Scenario/" + m[1] + "/\\d{8}$").test(dir);
}

function stripPrompts(v, depth) {
  if (!v || typeof v !== "object" || depth > 8) return;
  for (var k in v) {
    if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
    if (PROMPT_KEYS.indexOf(String(k).toLowerCase()) >= 0) delete v[k];
    else stripPrompts(v[k], depth + 1);
  }
}

// Light checks on a record read from disk. Returns the record, or null.
function sane(rec, importsDir) {
  if (!rec || typeof rec !== "object" || Array.isArray(rec) || STATES.indexOf(rec.state) < 0) return null;
  if (rec.outputs !== undefined && rec.outputs !== null && !Array.isArray(rec.outputs)) return null;
  var outs = rec.outputs || [];
  for (var i = 0; i < outs.length; i++) {
    if (!outs[i] || typeof outs[i] !== "object") return null;
    if (outs[i].path !== null && outs[i].path !== undefined && !safeFile(outs[i].path, importsDir)) {
      outs[i].path = null;
      outs[i].state = "pending";
    }
  }
  delete rec.prompt;
  delete rec.negativePrompt;
  stripPrompts(rec.parameters, 0);
  return rec;
}

// o: { host: {readDataText, writeDataAtomic, listData, ensureDataDir,
//      removeData}, random: {bytes(n)}, now() -> ms, log, importsDir }
function createLedger(o) {
  var records = {};
  var chains = {};
  var listeners = [];
  var log = o.log || function () {};
  var now =
    o.now ||
    function () {
      return Date.now();
    };
  var loaded = false;

  function iso() {
    return new Date(now()).toISOString();
  }

  function newId() {
    var b = o.random.bytes(16);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    var h = "";
    for (var i = 0; i < 16; i++) h += (b[i] < 16 ? "0" : "") + b[i].toString(16);
    return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
  }

  function notify(rec) {
    for (var i = 0; i < listeners.length; i++) {
      try {
        listeners[i](copy(rec));
      } catch (e) {
        log("jobs: a listener failed");
      }
    }
  }

  // Writes are serialized per record, so two updates never interleave. Resolves the revision this write
  // committed, never a later one still waiting for its own write.
  function write(rec) {
    var id = rec.local_id;
    var text = JSON.stringify(rec);
    var prev = chains[id] || Promise.resolve();
    var next = prev.then(function () {
      return o.host.writeDataAtomic(DIR + "/" + id + ".json", text);
    });
    chains[id] = next.then(
      function () {},
      function () {}
    );
    return next.then(function (ok) {
      if (ok === false) throw new Error("the job record could not be written");
      return JSON.parse(text);
    });
  }

  async function readOrNull(name) {
    try {
      return await o.host.readDataText(name);
    } catch (e) {
      return null;
    }
  }

  async function load() {
    if (loaded) return all();
    loaded = true;
    try {
      await o.host.ensureDataDir(DIR);
    } catch (e) {
      log("jobs: data folder unavailable");
    }
    var names = [];
    try {
      names = (await o.host.listData(DIR)) || [];
    } catch (e) {
      names = [];
    }
    var ids = {};
    for (var i = 0; i < names.length; i++) {
      var m = /^([0-9a-f-]{36})\.json(\.tmp)?$/.exec(names[i]);
      if (m && LOCAL_ID.test(m[1])) ids[m[1]] = true;
    }
    var changed = [];
    for (var id in ids) {
      // A file that cannot be read is skipped like an unreadable one, and
      // left on disk: one bad file never stops the others from loading.
      var text = await readOrNull(DIR + "/" + id + ".json");
      // A write cut between the temporary file and the rename leaves the
      // newer record in the temporary file: the higher revision of the
      // copies that pass the checks wins.
      var tmp = await readOrNull(DIR + "/" + id + ".json.tmp");
      var rec = null;
      var pick = [text, tmp];
      for (var p = 0; p < pick.length; p++) {
        if (!pick[p]) continue;
        try {
          var v = JSON.parse(pick[p]);
          if (v && v.local_id === id) v = sane(v, o.importsDir);
          if (v && v.local_id === id && (!rec || (v.revision || 0) > (rec.revision || 0))) rec = v;
        } catch (e) {
          // an unreadable copy is skipped
        }
      }
      if (!rec) {
        log("jobs: a record was skipped (unreadable)");
        continue;
      }
      var before = rec.state;
      var touched = false;
      if (FINAL.indexOf(before) < 0 && before !== "uncertain" && before !== "download_failed" && before !== "ready" && before !== "apply_failed") {
        rec.recovered_from = before;
        rec.recovered_at = iso();
        touched = true;
      }
      if (rec.state === "submitting") {
        rec.state = "uncertain";
        rec.error = "Unknown: the panel closed while the request was being sent. A job may exist on Scenario.";
      } else if (rec.state === "uploading_inputs" || rec.state === "awaiting_approval") {
        rec.state = "not_sent";
        rec.error = "Not sent: the panel closed before the request was sent.";
        var c = charges.notSent();
        rec.cu_charged = c.cu_charged;
        rec.refunded = c.refunded;
        rec.finished_at = rec.finished_at || iso();
      } else if (rec.state === "applying") {
        rec.state = "ready";
        rec.placement_checked = false;
      } else if ((rec.state === "queued" || rec.state === "generating") && !rec.job_id) {
        rec.state = "uncertain";
        rec.error = "Unknown: the job id was not saved before the panel closed. A job may exist on Scenario.";
      }
      records[id] = rec;
      if (rec.state !== before || touched) {
        changed.push(rec);
        log("jobs: restart: " + id.slice(0, 8) + " " + before + (rec.state !== before ? " -> " + rec.state : ", resumes"));
      }
    }
    for (var k = 0; k < changed.length; k++) {
      changed[k].revision = (changed[k].revision || 0) + 1;
      try {
        await write(changed[k]);
      } catch (e) {
        log("jobs: restart transition not saved");
      }
    }
    log("jobs: " + Object.keys(records).length + " record(s) read" + (changed.length ? ", " + changed.length + " changed by the restart" : ""));
    return all();
  }

  function all() {
    var list = [];
    for (var id in records) list.push(copy(records[id]));
    list.sort(function (a, b) {
      return String(b.created_at).localeCompare(String(a.created_at)) || String(b.local_id).localeCompare(String(a.local_id));
    });
    return list;
  }

  function get(id) {
    return Object.prototype.hasOwnProperty.call(records, id) ? copy(records[id]) : null;
  }

  function findByJobId(jobId) {
    if (!jobId) return null;
    for (var id in records) if (records[id].job_id === jobId) return copy(records[id]);
    return null;
  }

  function findByKey(key) {
    if (!key) return null;
    for (var id in records) if (records[id].idempotency_key === key) return copy(records[id]);
    return null;
  }

  // A record with the same fingerprint whose request may still spend, or
  // may already have. except: a row id to leave out (the row being sent).
  function inFlight(fingerprint, except) {
    if (!fingerprint) return null;
    for (var id in records) if (id !== except && records[id].fingerprint === fingerprint && IN_FLIGHT.indexOf(records[id].state) >= 0) return copy(records[id]);
    return null;
  }

  // Claims a new record: written before anything is sent. The in-memory
  // record exists at once, so a second click in the same moment sees it.
  function create(fields) {
    var rec = copy(fields);
    delete rec.prompt;
    delete rec.negativePrompt;
    stripPrompts(rec.parameters, 0);
    rec.local_id = newId();
    rec.revision = 1;
    rec.created_at = rec.created_at || iso();
    rec.claimed_at = rec.claimed_at || rec.created_at;
    records[rec.local_id] = rec;
    // A record that cannot be written is dropped: nothing is sent for it.
    var done = write(rec).catch(function (e) {
      delete records[rec.local_id];
      // Its temporary copy would load as a claimed request after a restart.
      if (o.host && typeof o.host.removeData === "function") {
        Promise.resolve(o.host.removeData(DIR + "/" + rec.local_id + ".json.tmp")).catch(function () {});
      }
      throw e;
    });
    notify(rec);
    return done;
  }

  function update(id, patch) {
    var rec = records[id];
    if (!rec) return Promise.reject(new Error("no such job"));
    // Not sent means no job exists: a row that holds a job id was sent and
    // may be charged, so it is never written off this way.
    if (patch.state === "not_sent" && (Object.prototype.hasOwnProperty.call(patch, "job_id") ? patch.job_id : rec.job_id)) return Promise.reject(new Error("a row that holds a Scenario job id is never marked not sent"));
    for (var k in patch) if (Object.prototype.hasOwnProperty.call(patch, k)) rec[k] = copy(patch[k]);
    delete rec.prompt;
    delete rec.negativePrompt;
    stripPrompts(rec.parameters, 0);
    rec.revision = (rec.revision || 0) + 1;
    var done = write(rec);
    notify(rec);
    return done;
  }

  function counts() {
    var out = {};
    for (var id in records) out[records[id].state] = (out[records[id].state] || 0) + 1;
    return out;
  }

  function count(state) {
    var n = 0;
    for (var id in records) if (!state || records[id].state === state) n++;
    return n;
  }

  return {
    load: load,
    all: all,
    get: get,
    findByKey: findByKey,
    findByJobId: findByJobId,
    inFlight: inFlight,
    create: create,
    update: update,
    count: count,
    counts: counts,
    onChange: function (fn) {
      listeners.push(fn);
    },
    DIR: DIR
  };
}

module.exports = { createLedger: createLedger, IN_FLIGHT: IN_FLIGHT, LOCAL_ID: LOCAL_ID, STATES: STATES, FINAL: FINAL, ACTIVE: ACTIVE, safeFile: safeFile };
