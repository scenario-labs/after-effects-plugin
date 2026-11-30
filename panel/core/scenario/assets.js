"use strict";
// The reference upload (SPEC 5.3, 5.5): POST /v1/assets on the API host, the
// file as base64 in the body, hidden from the Library. The route and its
// limits come from the Scenario plugin for Photoshop (MIT, Copyright (c) 2026
// Scenario), file plugin/src/scenario/assets.js: the body is {image: <base64,
// no data: prefix>, name, hide: true}, the answer {asset: {id, metadata:
// {width, height}}}, and a file must stay under 4,000,000 bytes (measured
// live from Photoshop on 2026-10-19; not measured again from After Effects).

var API = require("../../shared/scenario-api.json");
var errorsMod = require("./errors.js");
var b64 = require("../util/base64url.js");

var ASSET_ID = /^asset_[A-Za-z0-9_-]{1,128}$/;
var PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function validAssetId(id) {
  return typeof id === "string" && ASSET_ID.test(id);
}

function isPng(bytes) {
  if (!bytes || bytes.length < 24) return false;
  for (var i = 0; i < PNG_MAGIC.length; i++) if (bytes[i] !== PNG_MAGIC[i]) return false;
  return true;
}

// Width and height from the IHDR chunk, or null.
function pngSize(bytes) {
  if (!isPng(bytes)) return null;
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) return null;
  var w = ((bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]) >>> 0;
  var h = ((bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]) >>> 0;
  if (!w || !h) return null;
  return { width: w, height: h };
}

function fits(bytes) {
  return !!bytes && bytes.length > 0 && bytes.length < API.uploads.max_file_bytes;
}

// Uploads a PNG the panel encoded. Resolves { asset_id, width, height }.
// Anything that is not a PNG, or does not fit, is refused before it leaves.
async function uploadReference(client, bytes, name) {
  if (!(bytes instanceof Uint8Array) || !isPng(bytes) || !pngSize(bytes)) {
    var bad = new errorsMod.ScenarioError("InvalidParameter", "The reference is not a PNG image.");
    bad.beforeSend = true;
    throw bad;
  }
  if (!fits(bytes)) {
    var big = new errorsMod.ScenarioError("InvalidParameter", "The reference is over Scenario's 4 MB upload limit.");
    big.beforeSend = true;
    big.tooLarge = true;
    throw big;
  }
  if (typeof name !== "string" || !/^[A-Za-z0-9._-]{1,80}\.png$/.test(name)) {
    var n = new errorsMod.ScenarioError("Internal", "The reference has no valid name.");
    n.beforeSend = true;
    throw n;
  }
  var res;
  try {
    res = await client.request("POST", "/assets", { body: { image: b64.encodeStandard(bytes), name: name, hide: true } });
  } catch (err) {
    if (err && err.status === 413) {
      var e = new errorsMod.ScenarioError("InvalidParameter", "Scenario refused the reference as too large (413).", { status: 413, scenarioMessage: err.scenarioMessage });
      e.tooLarge = true;
      throw e;
    }
    throw err;
  }
  var asset = res.body && res.body.asset;
  if (!asset || !validAssetId(asset.id)) throw new errorsMod.ScenarioError("Internal", "Scenario's upload answer had no asset id.");
  var meta = asset.metadata && typeof asset.metadata === "object" ? asset.metadata : {};
  return { asset_id: asset.id, width: typeof meta.width === "number" ? meta.width : null, height: typeof meta.height === "number" ? meta.height : null };
}

module.exports = { uploadReference: uploadReference, validAssetId: validAssetId, isPng: isPng, pngSize: pngSize, fits: fits };
