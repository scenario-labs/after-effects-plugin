"use strict";
// Result downloads (SPEC 5.5). Each attempt reads the asset record for a
// fresh signed link (kept in memory only), checks that the link's host is one
// of Scenario's download hosts, and streams it, with no credential header and
// at most one redirect to the same host, to a temporary name. The first bytes
// must be a file of the job's kind, the size is capped while streaming, the
// local name is made here, and the temporary file is renamed to it without
// ever replacing a file. Three attempts with back-off; a link on another
// host stops at once (ResultUnreachable), an asset gone from Scenario too
// (ResultExpired). The attempts, the fresh link per attempt and the two
// final cases are the Photoshop plugin's (its scenario/download.js).

var API = require("../shared/scenario-api.json");
var errorsMod = require("./scenario/errors.js");
var jobsApi = require("./scenario/jobs-api.js");

var CFG = API.downloads;
var HEAD_BYTES = 32;
var STILL_BRANDS = ["heic", "heix", "heim", "heis", "mif1", "msf1", "avif", "avis"];

function originOf(url) {
  var m = /^(https:\/\/[^\/?#@\\\s]+)(?:[\/?#]|$)/i.exec(String(url));
  return m ? m[1].toLowerCase() : null;
}

function ascii(b, at, n) {
  var s = "";
  for (var i = 0; i < n && at + i < b.length; i++) s += String.fromCharCode(b[at + i]);
  return s;
}

// What a file is by its first bytes: { kind, ext } or null.
function sniff(b) {
  if (!b || b.length < 12) return null;
  if (b[0] === 0x89 && ascii(b, 1, 3) === "PNG" && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return { kind: "image", ext: "png" };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { kind: "image", ext: "jpg" };
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return { kind: "image", ext: "webp" };
  // HEIF and AVIF images share the ftyp box with videos: their brands are not videos.
  if (ascii(b, 4, 4) === "ftyp" && STILL_BRANDS.indexOf(ascii(b, 8, 4)) >= 0) return null;
  if (ascii(b, 4, 4) === "ftyp") return { kind: "video", ext: ascii(b, 8, 4) === "qt  " ? "mov" : "mp4" };
  return null;
}

function pad(n) {
  return n < 10 ? "0" + n : String(n);
}

function dayOf(ms) {
  var d = new Date(ms);
  return { dashed: d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()), plain: String(d.getFullYear()) + pad(d.getMonth() + 1) + pad(d.getDate()) };
}

// The last six letters and digits of an id.
function tail6(id) {
  var s = String(id).replace(/[^A-Za-z0-9]/g, "");
  return s.slice(-6) || "result";
}

// <YYYY-MM-DD>-<kind>-<tail6>.<ext>, then -2, -3 on a name already taken.
function localName(day, kind, assetId, ext, n) {
  return day + "-" + kind + "-" + tail6(assetId) + (n > 1 ? "-" + n : "") + "." + ext;
}

// o: { client, net: {download(url, part, opts) -> {bytes, head}},
//      fs: {exists(p), makeDirs(base, [names]) (refuses a link at any step),
//           renameNew(from, to) (never replaces; false when `to` exists),
//           remove(p)},
//      path: {join}, now(), sleep(ms), importsDir, origins (tests) }
function createDownloader(o) {
  var origins = (o.origins || CFG.origins).map(function (x) {
    return String(x).toLowerCase();
  });
  var now =
    o.now ||
    function () {
      return Date.now();
    };
  var sleep =
    o.sleep ||
    function (ms) {
      return new Promise(function (resolve) {
        setTimeout(resolve, ms);
      });
    };

  function allowed(url) {
    return origins.indexOf(originOf(url)) >= 0;
  }

  // Where a result of this kind is written: beside the saved project, else
  // in the plugin's imports folder with the note the panel shows.
  // projectDir: the folder of the open, saved After Effects project, or null.
  async function folderFor(kind, projectDir) {
    var day = dayOf(now());
    if (projectDir) {
      try {
        return { dir: await o.fs.makeDirs(projectDir, ["Scenario", kind, day.plain]), in_project: true, day: day };
      } catch (e) {
        // a folder that is a link, or cannot be made: the plugin's folder
      }
    }
    return { dir: await o.fs.makeDirs(o.importsDir, []), in_project: false, day: day };
  }

  function final(type, text) {
    var e = new errorsMod.ScenarioError(type, text);
    e.final = true;
    return e;
  }

  // A number per download attempt of this panel: two attempts in the same millisecond for ids with the same
  // tail still get two partial files.
  var attempts = 0;

  // Downloads one asset of a job. Resolves { path, ext, bytes, in_project }.
  // rec: { kind }. onAttempt(n) reports each attempt.
  async function download(rec, assetId, projectDir, onAttempt) {
    var kind = rec.kind === "video" ? "video" : "image";
    var cap = CFG.max_bytes[kind];
    var last = null;
    for (var attempt = 1; attempt <= CFG.attempts; attempt++) {
      if (onAttempt) onAttempt(attempt);
      var part = null;
      var refused = false;
      try {
        var info = await jobsApi.getAsset(jobsApi.forRow(o.client, rec), assetId);
        if (!allowed(info.url)) throw final("ResultUnreachable", "Stored on a host this plugin can't reach.");
        var where = await folderFor(kind, projectDir);
        part = o.path.join(where.dir, ".scenario-" + tail6(assetId) + "-" + now() + "-" + ++attempts + ".part");
        var found = null;
        var got = await o.net.download(info.url, part, {
          origins: origins,
          maxBytes: cap,
          maxRedirects: CFG.max_redirects,
          timeoutMs: CFG.timeout_ms,
          headBytes: HEAD_BYTES,
          // Called once the first bytes are in: false stops the transfer.
          onHead: function (head) {
            found = sniff(head);
            refused = !found || found.kind !== kind;
            return !refused;
          }
        });
        if (!found || found.kind !== kind) throw final("KindMismatch", "The file Scenario returned is not " + (kind === "video" ? "a video" : "an image") + " this plugin can place.");
        if (!got || !(got.bytes > 0)) throw new Error("the download was empty");
        var path = null;
        for (var n = 1; n <= 999 && !path; n++) {
          var candidate = o.path.join(where.dir, localName(where.day.dashed, kind, assetId, found.ext, n));
          if (await o.fs.renameNew(part, candidate)) path = candidate;
        }
        if (!path) throw final("Internal", "No free file name for the result.");
        return { path: path, ext: found.ext, bytes: got.bytes, in_project: where.in_project };
      } catch (err) {
        // The first bytes were of another kind: final, whether the adapter
        // then returned or rejected the stopped transfer.
        if (refused && !(err && err.final)) err = final("KindMismatch", "The file Scenario returned is not " + (kind === "video" ? "a video" : "an image") + " this plugin can place.");
        last = err;
        if (part) {
          try {
            await o.fs.remove(part);
          } catch (e) {
            // a leftover part file has a name no later download reuses
          }
        }
        if (err && (err.type === "ResultUnreachable" || err.type === "ResultExpired" || err.final || err.tooLarge)) throw err;
        if (attempt < CFG.attempts) await sleep(CFG.backoff_ms[attempt - 1] || 3000);
      }
    }
    var stopped = new errorsMod.ScenarioError("Internal", "Download stopped after " + CFG.attempts + " attempts.");
    stopped.downloadFailed = true;
    stopped.cause_type = last && last.type ? last.type : null;
    throw stopped;
  }

  return { download: download, allowed: allowed, folderFor: folderFor };
}

module.exports = { createDownloader: createDownloader, sniff: sniff, originOf: originOf, localName: localName, tail6: tail6, dayOf: dayOf };
