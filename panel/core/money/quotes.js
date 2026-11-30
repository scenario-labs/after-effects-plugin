"use strict";
// Adapted from the Scenario plugin for Photoshop (MIT, Copyright (c) 2026 Scenario), file plugin/src/forms/quotes.js:
// the quote id and the purge of old quotes.
// Quotes (SPEC 5.4, the Photoshop plugin's rules with the same numbers): one
// price check prices one exact request body and becomes a quote that is
// single use, lasts 120 s and is bound to a SHA-256 fingerprint of the model,
// the parameters (the uploaded reference included), the target, the After
// Effects project and a hash of the key. A change in any of them asks for a
// new quote. The body the quote priced is the body the paid request sends:
// it is kept here, in memory only, and never rebuilt between the two.
//
// A price check that comes back with a job id stops price checks until After
// Effects restarts (the caller keeps that mark in the bridge's memory).

var API = require("../../shared/scenario-api.json");
var errorsMod = require("../scenario/errors.js");
var priceChecks = require("../scenario/dry-run.js");
var price = require("./price.js");
var canonical = require("../util/canonical-json.js");
var sha = require("../util/sha256.js");
var utf8 = require("../util/utf8.js");
var texts = require("../texts.js");

var TTL_MS = API.quotes.ttl_ms;
var KEEP_MS = 10 * 60 * 1000;
var KINDS = ["exact", "range", "from"];

function copy(v) {
  return JSON.parse(JSON.stringify(v));
}

function bodyHash(body) {
  return sha.toHex(sha.sha256(utf8.encode(JSON.stringify(body))));
}

// req: { model_id, body, target, project }. acc: { key_hash }.
function fingerprint(acc, req) {
  return canonical.hash({
    model_id: req.model_id,
    parameters: req.body,
    target: req.target || null,
    project: req.project || null,
    key: acc.key_hash
  });
}

// o: { client, account() -> {key_hash} | null, random: {bytes(n)}, now(),
//      stopped() -> bool, onAlarm(jobId, req, account) (the account the
//      check was sent with: the job belongs to it, whatever is saved now) }
function createQuotes(o) {
  var now =
    o.now ||
    function () {
      return Date.now();
    };
  var store = {};

  function newId() {
    return "quote_" + sha.toHex(o.random.bytes(12));
  }

  function prune() {
    var t = now();
    for (var id in store) if (t - store[id].issued_at > KEEP_MS) delete store[id];
  }

  function view(q) {
    return {
      id: q.id,
      model_id: q.model_id,
      fingerprint: q.fingerprint,
      body_hash: q.body_hash,
      price_kind: q.price_kind,
      cost: price.exactString(q.cost_t),
      cost_max: q.max_t === null ? null : price.exactString(q.max_t),
      cost_t: q.cost_t,
      max_t: q.max_t,
      under: q.under,
      label: price.label(q.price_kind, q.cost_t, q.max_t, q.under),
      discount: q.discount,
      issued_at: q.issued_at,
      expires_at: q.expires_at,
      used: q.used
    };
  }

  // Runs one price check. req adds: price_kind (exact by default), max_cu
  // (a range's upper price, CU). Rejects with a ScenarioError.
  async function check(req) {
    if (o.stopped && o.stopped()) throw new errorsMod.ScenarioError("DryRunCreatedJob", "A price check created a job on Scenario. Price checks are stopped until After Effects restarts.");
    var acc = o.account();
    if (!acc) {
      var e = new errorsMod.ScenarioError("NotSignedIn", texts.T.no_account);
      e.beforeSend = true;
      throw e;
    }
    var body = copy(req.body);
    // No kind is an exact price; a kind this code does not know has no bound
    // it can compute, so it is a "from" price (always confirmed).
    var kind = req.price_kind === undefined || req.price_kind === null ? "exact" : KINDS.indexOf(req.price_kind) >= 0 ? req.price_kind : "from";
    var answer;
    try {
      answer = await priceChecks.priceCheck(o.client, req.model_id, body);
    } catch (err) {
      if (err && err.type === "DryRunCreatedJob" && o.onAlarm) o.onAlarm(err.jobId || null, { model_id: req.model_id, body: body }, acc);
      throw err;
    }
    prune();
    var costT = price.toThousandths(answer.cost);
    var maxT = kind === "range" && typeof req.max_cu === "number" && req.max_cu >= answer.cost ? price.toThousandths(req.max_cu) : null;
    if (kind === "range" && maxT === null) kind = "from";
    var issued = now();
    var q = {
      id: newId(),
      model_id: req.model_id,
      body: body,
      body_hash: bodyHash(body),
      fingerprint: fingerprint(acc, { model_id: req.model_id, body: body, target: req.target, project: req.project }),
      price_kind: kind,
      cost_t: costT,
      under: price.underOne(answer.cost),
      max_t: maxT,
      discount: answer.discount,
      issued_at: issued,
      expires_at: issued + TTL_MS,
      used: false
    };
    store[q.id] = q;
    return view(q);
  }

  function get(id) {
    return Object.prototype.hasOwnProperty.call(store, id) ? view(store[id]) : null;
  }

  // Why a quote cannot pay for this request now, or null when it can.
  // fp: the fingerprint of the request as it is at the click.
  function refusal(id, fp) {
    if (!Object.prototype.hasOwnProperty.call(store, id)) return "unknown";
    var q = store[id];
    if (q.used) return "used";
    if (now() >= q.expires_at) return "expired";
    if (fp !== q.fingerprint) return "changed";
    return null;
  }

  // Takes the quote for one paid request: single use. Returns { id, body,
  // body_hash, ... } with the exact body it priced, or throws.
  function take(id, fp) {
    var why = refusal(id, fp);
    if (why) {
      var e = new errorsMod.ScenarioError("QuoteInvalid", "The price is no longer valid (" + why + ").");
      e.beforeSend = true;
      e.why = why;
      throw e;
    }
    var q = store[id];
    q.used = true;
    var out = view(q);
    out.body = copy(q.body);
    return out;
  }

  function forget() {
    store = {};
  }

  return { check: check, get: get, refusal: refusal, take: take, forget: forget, fingerprintOf: function (req) {
    var acc = o.account();
    return acc ? fingerprint(acc, req) : null;
  } };
}

module.exports = { createQuotes: createQuotes, fingerprint: fingerprint, bodyHash: bodyHash, TTL_MS: TTL_MS };
