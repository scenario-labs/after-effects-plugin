"use strict";
// Resolving an Unknown (`uncertain`) job (SPEC 5.4, No double charge). Only
// the person resolves one, in Jobs. Adapted from the Scenario plugin for
// Photoshop (MIT, Copyright (c) 2026 Scenario), file plugin/src/jobs/resolve.js.
//
// check(local_id) looks the job up on Scenario:
//   - by the job id the record already holds (a price check that created a
//     job): that job is the one candidate;
//   - otherwise by time window: GET /v1/jobs with createdAfter set to the
//     claim time minus 10 minutes, paged newest first, keeping model jobs
//     (jobType `custom`) created until the claim time plus 60 minutes, and
//     leaving out jobs another record of this ledger already holds.
// A candidate matches exactly when its metadata.input names the record's
// model, every parameter the record sent (the uploaded reference included)
// and the same prompt. The ledger holds no prompt, only its SHA-256: the
// candidate's prompt is hashed and compared, and a prompt Scenario stored as
// a text asset is read once (its metadata.preview) and hashed the same way.
// One exact match, and only one, is pre-selected. A scan that stops at the
// page limit, or a read that fails, is incomplete.
//
// Link this job continues the job (polling, download, placing). Mark not
// sent is allowed only after a complete check within the last 10 minutes
// found no exact match, so a paid result is never written off while Scenario
// lists a job that matches it.

var API = require("../../shared/scenario-api.json");
var jobsApi = require("../scenario/jobs-api.js");
var assetsMod = require("../scenario/assets.js");
var canonical = require("../util/canonical-json.js");
var sha = require("../util/sha256.js");
var utf8 = require("../util/utf8.js");

var CFG = API.jobs;

function same(a, b) {
  if (a === undefined || b === undefined) return a === b;
  try {
    return canonical.stringify(a) === canonical.stringify(b);
  } catch (e) {
    return false;
  }
}

// o: { client, ledger, now() -> ms, log, blockedTexts (tests) }
function createResolver(o) {
  var log = o.log || function () {};
  var now =
    o.now ||
    function () {
      return Date.now();
    };
  var last = {};
  var texts = {};
  var running = {};

  function iso(ms) {
    return new Date(ms === undefined ? now() : ms).toISOString();
  }

  // rec: the row the look-up is for; its requests name its own Scenario project (jobs-api.js forRow).
  async function promptText(rec, id) {
    if (Object.prototype.hasOwnProperty.call(texts, id)) return texts[id];
    var t = await jobsApi.getText(jobsApi.forRow(o.client, rec), id);
    texts[id] = t;
    return t;
  }

  function hashOf(text) {
    return sha.toHex(sha.sha256(utf8.encode(text)));
  }

  // True when the job's recorded input matches what this record sent.
  async function matches(rec, row) {
    var params = rec.parameters;
    if (!params || typeof params !== "object") return false;
    if (!row.input || row.model_id !== rec.model_id) return false;
    for (var k in params) {
      if (!Object.prototype.hasOwnProperty.call(params, k)) continue;
      if (!same(params[k], row.input[k])) return false;
    }
    if (typeof rec.prompt_sha256 !== "string" || typeof rec.prompt_param !== "string") return false;
    var got = row.input[rec.prompt_param];
    if (typeof got !== "string") return false;
    if (hashOf(got) === rec.prompt_sha256) return true;
    if (!assetsMod.validAssetId(got)) return false;
    var t = await promptText(rec, got);
    return !!t && t.full && hashOf(t.text) === rec.prompt_sha256;
  }

  function candidate(row, exact, via) {
    return {
      job_id: row.job_id,
      created_at: row.created_at,
      status: row.status,
      remote_status: row.remote_status,
      model_id: row.model_id,
      cu_cost: row.cu_cost,
      results: row.asset_ids.length,
      exact: !!exact,
      via: via
    };
  }

  async function scan(rec, out) {
    var claim = Date.parse(rec.claimed_at || rec.created_at);
    if (isNaN(claim)) claim = now();
    var from = claim - CFG.window.before_ms;
    var to = claim + CFG.window.after_ms;
    var token = null;
    var pages = 0;
    var rows = [];
    do {
      var page = await jobsApi.listJobs(jobsApi.forRow(o.client, rec), { created_after: iso(from), page_token: token, page_size: CFG.page_size });
      pages++;
      for (var i = 0; i < page.jobs.length; i++) rows.push(page.jobs[i]);
      token = page.next;
    } while (token && pages < CFG.max_pages);
    out.complete = !token;
    out.pages = pages;
    out.window = { from: iso(from), to: iso(to) };
    for (var j = 0; j < rows.length; j++) {
      var r = rows[j];
      var at = Date.parse(r.created_at);
      if (r.job_type !== CFG.model_job_type || isNaN(at) || at < from || at > to) continue;
      var other = o.ledger.findByJobId(r.job_id);
      if (other && other.local_id !== rec.local_id) continue;
      out.candidates.push(candidate(r, await matches(rec, r), "time window"));
    }
  }

  // Resolves { local_id, checked_at, complete, candidates, preselected,
  // window, error }. Never throws for Scenario's answers: a failed read
  // makes the check incomplete, with the reason in `error`.
  async function check(id) {
    if (running[id]) return running[id];
    var p = (async function () {
      var rec = o.ledger.get(id);
      var out = { local_id: id, checked_at: iso(), complete: false, candidates: [], preselected: null, window: null, error: null };
      if (!rec) {
        out.error = "No such job.";
        return out;
      }
      try {
        if (rec.job_id) {
          var read = await jobsApi.getJob(jobsApi.forRow(o.client, rec), rec.job_id, o.blockedTexts);
          out.candidates.push(candidate(read, true, "job id"));
          out.complete = true;
        } else {
          await scan(rec, out);
        }
      } catch (e) {
        out.complete = false;
        out.error = ((e && e.type) || "Internal") + ": " + ((e && e.message) || String(e));
        log("jobs: Unknown check incomplete (" + ((e && e.type) || "error") + ")");
      }
      var exact = out.candidates.filter(function (c) {
        return c.exact;
      });
      out.preselected = exact.length === 1 ? exact[0].job_id : null;
      out.candidates.sort(function (a, b) {
        return (b.exact ? 1 : 0) - (a.exact ? 1 : 0) || String(a.created_at).localeCompare(String(b.created_at));
      });
      last[id] = out;
      return out;
    })();
    running[id] = p;
    try {
      return await p;
    } finally {
      delete running[id];
    }
  }

  function lastCheck(id) {
    return last[id] ? JSON.parse(JSON.stringify(last[id])) : null;
  }

  // A check recent enough to mark a job not sent from: less than 10 minutes
  // old (SPEC 5.4).
  function fresh(c) {
    return !!c && now() - Date.parse(c.checked_at) < CFG.check_valid_ms;
  }

  function forget(id) {
    delete last[id];
  }

  return { check: check, lastCheck: lastCheck, fresh: fresh, forget: forget, matches: matches, isChecking: function (id) {
    return !!running[id];
  } };
}

module.exports = { createResolver: createResolver };
