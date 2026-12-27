"use strict";
// What happens to a job after its paid request was answered (SPEC 5.4, 5.5):
// polling, the charge, the download, placing, and the three things only the
// person does with an Unknown row. Nothing here sends a paid request: the one
// place that does is the Generate click in controller.js.
//
//   queued, generating   polled until Scenario gives a final status;
//   succeeded            charged as Scenario's record says, then downloaded;
//   downloading          one result file, by fresh link, to its local name;
//   ready                placed when the project and the target are still
//                        there, else the row says why and offers Place here;
//   applying             the bridge places it and tags it; the answer says
//                        which Edit > Undo step it named, what Undo is not
//                        known to take back, and what stayed in the project.
//
// A row whose job ran for another key is left alone until that key signs in
// again. After Effects being busy does not fail a placement: the row waits.

var API = require("../../shared/scenario-api.json");
var jobsApi = require("../scenario/jobs-api.js");
var paidMod = require("../scenario/paid.js");
var charges = require("../money/charges.js");
var texts = require("../texts.js");

var T = texts.T;
var CFG = API.jobs;
var BUSY_RETRY_MS = 2000;
// A placement with no answer from After Effects after this long says it waits for After Effects (SPEC 5.5).
var BUSY_TEXT_AFTER_MS = 5000;
var LINES_KEPT = 10;
var HOST_GONE = ["LayerGone", "CompGone", "ProjectNotOpen"];

// o: { client, ledger, downloader, resolver, host: {call(name, args)},
//      tool: {probe(path)}, account() -> {key_hash} | null, prompts: {get(id)},
//      projectPath() -> path of the open saved project or null,
//      projectDir() -> its folder or null,
//      pluginVersion, now(), timers: {setTimeout, clearTimeout}, log,
//      recordError(type), onPlaced(rec, placed), onKeyRefused() }
function createRunner(o) {
  var now =
    o.now ||
    function () {
      return Date.now();
    };
  var setT = (o.timers && o.timers.setTimeout) || setTimeout;
  var clearT = (o.timers && o.timers.clearTimeout) || clearTimeout;
  var log = o.log || function () {};
  var recordError = o.recordError || function () {};
  var timers = {};
  var working = {};
  var stopped = false;

  function iso() {
    return new Date(now()).toISOString();
  }

  // A row this account follows: made with the key now saved, or by the person now signed in with Scenario, in
  // whichever of their projects (its requests name that project).
  function mine(rec) {
    var acc = o.account();
    if (!acc || !rec) return false;
    if (rec.key_hash === acc.key_hash) return true;
    return !!(acc.person_hash && rec.person_hash === acc.person_hash && rec.scenario_project);
  }

  function clientOf(rec) {
    return jobsApi.forRow(o.client, rec);
  }

  function later(id, ms, fn) {
    if (stopped) return;
    if (timers[id]) clearT(timers[id]);
    timers[id] = setT(function () {
      delete timers[id];
      fn().catch(function (e) {
        log("jobs: a step failed (" + ((e && e.type) || "error") + ")");
      });
    }, ms);
  }

  // One step at a time per row.
  async function once(id, fn) {
    if (working[id]) return working[id];
    var p = (async function () {
      try {
        return await fn();
      } finally {
        delete working[id];
      }
    })();
    working[id] = p;
    return p;
  }

  function pollDelay(rec) {
    var since = now() - Date.parse(rec.claimed_at || rec.created_at);
    // 2 s for the first minute, 5 s until ten minutes, then 15 s (SPEC 5.4, as the Photoshop plugin)
    return since > CFG.poll_slow_after_ms ? CFG.poll_slow_ms : since > CFG.poll_mid_after_ms ? CFG.poll_mid_ms : CFG.poll_ms;
  }

  // ---- polling

  async function poll(id) {
    return once(id, async function () {
      var rec = o.ledger.get(id);
      if (!rec || (rec.state !== "queued" && rec.state !== "generating") || !rec.job_id || !mine(rec)) return rec;
      var read;
      try {
        read = await jobsApi.getJob(clientOf(rec), rec.job_id);
      } catch (e) {
        if (e && e.type === "JobNotFound") {
          recordError("JobNotFound");
          return o.ledger.update(id, { state: "uncertain", error: "Unknown: Scenario does not list this job for the current key." });
        }
        if (e && e.type === "Unauthorized") {
          // Polling stops here; the row and the account say why.
          recordError("Unauthorized");
          if (o.onKeyRefused) o.onKeyRefused();
          return o.ledger.update(id, { key_refused: true });
        }
        later(id, e && e.type === "Offline" ? CFG.poll_offline_ms : pollDelay(rec), function () {
          return poll(id);
        });
        return rec;
      }
      if (rec.key_refused) await o.ledger.update(id, { key_refused: false });
      return settle(id, read);
    });
  }

  // Applies a job read to its row and moves on.
  async function settle(id, read) {
    var rec = o.ledger.get(id);
    if (!rec) return null;
    if (read.status === "queued" || read.status === "generating" || read.status === null) {
      var patch = { progress: read.progress };
      if (read.status && read.status !== rec.state) patch.state = read.status;
      if (patch.state || read.progress !== rec.progress) rec = await o.ledger.update(id, patch);
      later(id, pollDelay(rec), function () {
        return poll(id);
      });
      return rec;
    }
    var money = charges.settle(read.status, read);
    if (read.status === "succeeded") {
      if (!read.asset_ids.length) {
        recordError("Internal");
        return o.ledger.update(id, Object.assign(money, { state: "failed", error: "Scenario finished the job without a result.", finished_at: iso() }));
      }
      rec = await o.ledger.update(id, Object.assign(money, { state: "succeeded", progress: 1, asset_ids: read.asset_ids.slice(0, 16), outputs: [{ asset_id: read.asset_ids[0], path: null, state: "pending" }], finished_at: iso(), error: null }));
      return fetch(id);
    }
    // failed or blocked
    recordError(read.status === "blocked" ? "Blocked" : "JobFailed");
    var text = read.status === "blocked" ? T.blocked : texts.plain(read.error || read.hint || "The job failed on Scenario.");
    return o.ledger.update(id, Object.assign(money, { state: read.status, error: text, finished_at: iso() }));
  }

  // ---- download

  async function fetch(id) {
    return once("d:" + id, async function () {
      var rec = o.ledger.get(id);
      if (!rec || ["succeeded", "downloading", "download_failed"].indexOf(rec.state) < 0 || !mine(rec)) return rec;
      var out = (rec.outputs || [])[0];
      if (!out || !out.asset_id) return o.ledger.update(id, { state: "download_failed", download_final: true, error: T.result_gone });
      rec = await o.ledger.update(id, { state: "downloading", error: null, download_final: false });
      var got;
      try {
        got = await o.downloader.download(rec, out.asset_id, sameProject(rec) ? o.projectDir() : null);
      } catch (e) {
        var type = (e && e.type) || "Internal";
        recordError(e && e.downloadFailed ? "DownloadFailed" : type);
        var gone = type === "ResultExpired";
        var text = gone ? T.result_gone : type === "ResultUnreachable" ? T.unreachable : e && e.downloadFailed ? T.download_stopped : texts.plain((e && e.message) || "The download failed.");
        return o.ledger.update(id, { state: "download_failed", download_final: gone || type === "ResultUnreachable" || type === "KindMismatch", error: text });
      }
      rec = await o.ledger.update(id, { state: "ready", outputs: [{ asset_id: out.asset_id, path: got.path, state: "saved", bytes: got.bytes }], in_project_folder: got.in_project, error: null });
      // A row that went through a restart or a sign-out, or that the person linked to a job, is
      // offered for placing, never placed by itself: the click that chose its target is no longer the last one.
      if (rec.recovered_from || rec.linked_at || rec.signed_out_at) return rec;
      return place(id, false);
    });
  }

  // ---- placing

  function sameProject(rec) {
    var p = o.projectPath ? o.projectPath() : null;
    return !!rec.project_path && !!p && p === rec.project_path;
  }

  function tagOf(rec, prompt) {
    var tag = {
      schema: "1",
      assetId: rec.outputs[0].asset_id,
      jobId: rec.job_id || undefined,
      modelId: rec.model_id,
      modelName: rec.model_name,
      kind: rec.kind,
      createdAt: rec.finished_at || rec.created_at,
      cuQuoted: rec.cu_quoted || undefined,
      cuCharged: rec.cu_charged || undefined,
      parameters: rec.parameters || {},
      origin: "person",
      pluginVersion: o.pluginVersion
    };
    if (rec.reference_asset_id) tag.inputAssetIds = [rec.reference_asset_id];
    if (prompt) tag.prompt = prompt;
    return JSON.parse(JSON.stringify(tag));
  }

  // The prompt for the tag: from this session's memory, else from the job
  // Scenario recorded (the ledger holds no prompt). null when neither gives it.
  async function promptFor(rec) {
    var kept = o.prompts && o.prompts.get(rec.local_id);
    if (typeof kept === "string") return kept;
    if (!rec.job_id || !rec.prompt_param) return null;
    try {
      var read = await jobsApi.getJob(clientOf(rec), rec.job_id);
      var got = read.input ? read.input[rec.prompt_param] : null;
      if (typeof got !== "string") return null;
      if (!/^asset_[A-Za-z0-9_-]{1,128}$/.test(got)) return got;
      var t = await jobsApi.getText(clientOf(rec), got);
      return t && t.full ? t.text : null;
    } catch (e) {
      return null;
    }
  }

  // A row closed while it was being placed: its tagged layer is looked for, and nothing is placed
  // here. Found: the row is applied. Not found: the look is done. No answer: asked again later.
  async function looked(id, rec, out) {
    var found = null;
    try {
      found = await o.host.call("find_tag", { asset_id: out.asset_id });
    } catch (e) {
      found = null;
    }
    if (found && found.ok && found.result && found.result.found) return o.ledger.update(id, { state: "applied", placement_checked: true, placed: { comp_id: found.result.comp_id, layer_id: found.result.layer_id }, error: null });
    if (!found || !found.ok) return rec;
    return o.ledger.update(id, { placement_checked: true });
  }

  // On reopening (SPEC 5.4): the row becomes applied when its layer is there; else it waits for Place.
  function lookPlaced(id) {
    return once("p:" + id, async function () {
      var rec = o.ledger.get(id);
      var out = rec && (rec.outputs || [])[0];
      if (!rec || rec.state !== "ready" || rec.placement_checked !== false || !out || !out.asset_id) return rec;
      return looked(id, rec, out);
    });
  }

  // What the bridge's answer says beyond ok: the warnings' messages, the outcome, what stayed in the project.
  function lines(list, max) {
    var out = [];
    if (!Array.isArray(list)) return out;
    for (var i = 0; i < list.length && out.length < LINES_KEPT; i++) {
      var t = list[i] && typeof list[i] === "object" ? list[i].message : list[i];
      if (typeof t === "string" && t) out.push(texts.plain(t, max || 300));
    }
    return out;
  }

  function outcomeOf(answer, result) {
    var src = result && typeof result === "object" ? result : answer || {};
    var warnings = result && Array.isArray(result.warnings) ? result.warnings : [];
    var noUndo = null;
    for (var i = 0; i < warnings.length; i++) if (warnings[i] && warnings[i].code === "no_undo_step" && typeof warnings[i].message === "string") noUndo = texts.plain(warnings[i].message, 400);
    return {
      place_outcome: typeof src.outcome === "string" ? src.outcome : null,
      place_stayed: lines(src.stayed, 200),
      place_warnings: lines(warnings, 400),
      place_no_undo: noUndo
    };
  }

  // here: true places as a new layer in the active comp (the person's
  // choice when the project or the target is gone).
  async function place(id, here) {
    return once("p:" + id, async function () {
      var rec = o.ledger.get(id);
      if (!rec || ["ready", "apply_failed", "applying"].indexOf(rec.state) < 0) return rec;
      var out = (rec.outputs || [])[0];
      if (!out || !out.path) return o.ledger.update(id, { state: "download_failed", download_final: false, error: "The result file is no longer on this computer." });
      if (rec.placement_checked === false) {
        // After a restart in the middle of a placement: look for its layer once.
        rec = await looked(id, rec, out);
        if (rec.state !== "ready" || rec.placement_checked === false) return rec;
      }
      var probe;
      try {
        probe = await o.tool.probe(out.path);
      } catch (e) {
        recordError((e && e.type) || "Internal");
        return o.ledger.update(id, { state: "apply_failed", place_here: false, error: texts.plain((e && e.message) || "The result file could not be read.") });
      }
      if (!probe || probe.kind !== rec.kind) {
        recordError("KindMismatch");
        return o.ledger.update(id, { state: "apply_failed", place_here: false, error: "The result file is not " + (rec.kind === "video" ? "a video" : "an image") + "." });
      }
      var prompt = await promptFor(rec);
      rec = await o.ledger.update(id, { state: "applying", waiting_for_host: false, error: null, place_outcome: null, place_stayed: [], place_warnings: [], place_no_undo: null });
      var args = {
        token: rec.target_token || null,
        project_path: rec.project_path || null,
        comp_id: rec.comp_id || null,
        layer_id: rec.layer_id || null,
        mode: here ? "new" : rec.mode,
        here: !!here,
        kind: rec.kind,
        path: out.path,
        alpha_lift: probe.alpha_lift === true,
        fps: typeof probe.fps === "number" ? probe.fps : null,
        tag: tagOf(rec, prompt)
      };
      var answer;
      var answered = false;
      // No answer for a while: After Effects is busy (a dialog, a preview). The call is never sent again; the row says it waits.
      var slow = setT(function () {
        if (answered) return;
        var now2 = o.ledger.get(id);
        if (now2 && now2.state === "applying" && !now2.waiting_for_host) o.ledger.update(id, { waiting_for_host: true }).catch(function () {});
      }, BUSY_TEXT_AFTER_MS);
      try {
        answer = await o.host.call("place", args);
      } catch (e) {
        answer = { ok: false, error: { type: "NotConnected", message: T.link_missing } };
      }
      answered = true;
      clearT(slow);
      var told = outcomeOf(answer, answer && answer.ok ? answer.result : null);
      if (answer && answer.ok) {
        var r = answer.result || {};
        rec = await o.ledger.update(id, Object.assign(told, { state: "applied", waiting_for_host: false, place_here: false, error: null, placed: { comp_id: r.comp_id || null, comp_name: texts.plain(r.comp_name || "", 256), layer_id: r.layer_id || null, undo_name: texts.plain(r.undo_name || "", 80), mode: args.mode }, placed_at: iso() }));
        if (o.onPlaced) o.onPlaced(rec);
        return rec;
      }
      var err = (answer && answer.error) || { type: "Internal", message: "After Effects gave no answer." };
      if (err.type === "AfterEffectsBusy") {
        rec = await o.ledger.update(id, { state: "applying", waiting_for_host: true });
        later("p:" + id, BUSY_RETRY_MS, function () {
          return place(id, here);
        });
        return rec;
      }
      recordError(err.type || "Internal");
      if (HOST_GONE.indexOf(err.type) >= 0) {
        var text = err.type === "ProjectNotOpen" ? texts.fill(T.other_project, { project: texts.plain(rec.project_name || "an unsaved project", 64) }) : err.type === "LayerGone" ? T.layer_gone : T.comp_gone;
        return o.ledger.update(id, Object.assign(told, { state: "apply_failed", waiting_for_host: false, place_here: true, error: text }));
      }
      return o.ledger.update(id, Object.assign(told, { state: "apply_failed", waiting_for_host: false, place_here: false, error: texts.plain(err.message || "After Effects could not place the result.") }));
    });
  }

  // ---- Unknown rows: only the person decides

  async function checkAgain(id) {
    var rec = o.ledger.get(id);
    if (!rec || rec.state !== "uncertain" || !mine(rec)) return null;
    return o.resolver.check(id);
  }

  async function link(id, jobId) {
    var rec = o.ledger.get(id);
    var c = o.resolver.lastCheck(id);
    if (!rec || rec.state !== "uncertain" || !mine(rec) || !paidMod.validJobId(jobId)) return rec;
    if (!c || !c.candidates.some(function (x) { return x.job_id === jobId; })) return rec;
    var other = o.ledger.findByJobId(jobId);
    if (other && other.local_id !== id) return rec;
    await o.ledger.update(id, { state: "queued", job_id: jobId, error: null, linked_at: iso() });
    o.resolver.forget(id);
    return poll(id);
  }

  async function markNotSent(id) {
    var rec = o.ledger.get(id);
    var c = o.resolver.lastCheck(id);
    if (!rec || rec.state !== "uncertain") return rec;
    if (!c || !c.complete || !o.resolver.fresh(c) || c.candidates.some(function (x) { return x.exact; })) return rec;
    var m = charges.notSent();
    o.resolver.forget(id);
    return o.ledger.update(id, { state: "not_sent", error: "Not sent: marked by you after Scenario listed no matching job.", cu_charged: m.cu_charged, refunded: m.refunded, finished_at: iso() });
  }

  async function dismiss(id) {
    var rec = o.ledger.get(id);
    if (!rec || rec.state !== "download_failed" || !rec.download_final) return rec;
    return o.ledger.update(id, { state: "failed", error: rec.error || T.result_gone, dismissed_at: iso() });
  }

  // Continues every row that can continue by itself (after the ledger was
  // read, and after a sign-in). Nothing is placed by itself: a row that was
  // ready before the restart stays ready until the person clicks Place.
  function resume() {
    stopped = false;
    var rows = o.ledger.all();
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (!mine(r)) continue;
      if (r.state === "queued" || r.state === "generating") poll(r.local_id).catch(function () {});
      else if (r.state === "succeeded" || r.state === "downloading") fetch(r.local_id).catch(function () {});
      else if (r.state === "ready" && r.placement_checked === false) lookPlaced(r.local_id).catch(function () {});
    }
  }

  function stop() {
    stopped = true;
    for (var id in timers) {
      clearT(timers[id]);
      delete timers[id];
    }
  }

  // Sign-out: polling stops, and every row whose job was still running is marked, so after the next
  // sign-in it waits for Place like a recovered row instead of landing by itself long after the click.
  function signOut() {
    stop();
    var rows = o.ledger.all();
    var writes = [];
    for (var i = 0; i < rows.length; i++) {
      if (["queued", "generating", "succeeded", "downloading"].indexOf(rows[i].state) < 0 || rows[i].signed_out_at) continue;
      writes.push(o.ledger.update(rows[i].local_id, { signed_out_at: iso() }).catch(function () {}));
    }
    return Promise.all(writes);
  }

  return {
    track: function (id) {
      return poll(id);
    },
    resumeDownload: function (id) {
      return fetch(id);
    },
    place: place,
    checkAgain: checkAgain,
    link: link,
    markNotSent: markNotSent,
    dismiss: dismiss,
    resume: resume,
    stop: stop,
    signOut: signOut,
    tagOf: tagOf
  };
}

module.exports = { createRunner: createRunner };
