"use strict";
// The models the panel offers and the request each one gets (SPEC 5.3).
// Everything about a model is data (shared/models.json): this file only
// applies the three rules that file names.
//
//   size, rule pixels   the target's size, the long side brought down to the
//                       model's maximum, each side rounded to the step;
//   size, rule aspect   the allowed ratio nearest the target's, and the
//                       smallest tier that covers the target's long or short
//                       side, up to the cap;
//   duration            the shortest length at or above the target's, capped
//                       at the model's longest.
//
// The lines the panel shows before the price come from here, so the person
// reads what will be asked for before spending.

var DATA = require("../shared/models.json");

var KINDS = ["image", "video"];

function own(o, k) {
  return Object.prototype.hasOwnProperty.call(o, k);
}

function list(kind, data) {
  var d = data || DATA;
  return KINDS.indexOf(kind) >= 0 && Array.isArray(d[kind]) ? d[kind] : [];
}

function get(kind, id, data) {
  var l = list(kind, data);
  for (var i = 0; i < l.length; i++) if (l[i].id === id) return l[i];
  return null;
}

function defaultOf(kind, data) {
  var l = list(kind, data);
  return l.length ? l[0] : null;
}

function ratioValue(text) {
  var m = /^(\d+):(\d+)$/.exec(text);
  return m && Number(m[2]) > 0 ? Number(m[1]) / Number(m[2]) : null;
}

// "16:9" for the usual shapes, else "1.85:1".
function aspectText(w, h) {
  var known = ["1:1", "4:3", "3:2", "16:9", "21:9", "2:1", "5:4", "3:4", "2:3", "9:16", "4:5", "1:2"];
  var r = w / h;
  for (var i = 0; i < known.length; i++) if (Math.abs(ratioValue(known[i]) / r - 1) < 0.012) return known[i];
  return r >= 1 ? trim(r, 2) + ":1" : "1:" + trim(1 / r, 2);
}

function trim(n, digits) {
  var s = n.toFixed(digits);
  return s.indexOf(".") >= 0 ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}

function secondsText(s) {
  return trim(s, Math.abs(s - Math.round(s)) > 0.049 ? 1 : 0) + " s";
}

function sizePixels(rule, w, h) {
  var long = Math.max(w, h);
  var k = long > rule.max ? rule.max / long : 1;
  function side(v) {
    var out = Math.round((v * k) / rule.step) * rule.step;
    return Math.max(rule.min > rule.step ? Math.ceil(rule.min / rule.step) * rule.step : rule.step, Math.min(rule.max, out));
  }
  var out = { width: side(w), height: side(h) };
  var params = {};
  params[rule.width] = out.width;
  params[rule.height] = out.height;
  return { params: params, made: out.width + "x" + out.height, exact: out.width === w && out.height === h };
}

function sizeAspect(rule, w, h) {
  var want = Math.log(w / h);
  var best = null;
  var bestGap = Infinity;
  var values = rule.aspect.values;
  for (var i = 0; i < values.length; i++) {
    var r = ratioValue(values[i]);
    if (r === null) continue;
    var gap = Math.abs(Math.log(r) - want);
    if (gap < bestGap - 1e-9) {
      bestGap = gap;
      best = values[i];
    }
  }
  var params = {};
  if (best !== null) params[rule.aspect.param] = best;
  var tier = null;
  if (rule.tier) {
    var need = rule.tier.by === "short" ? Math.min(w, h) : Math.max(w, h);
    var names = Object.keys(rule.tier.px);
    names.sort(function (a, b) {
      return rule.tier.px[a] - rule.tier.px[b];
    });
    var capPx = own(rule.tier.px, rule.tier.cap) ? rule.tier.px[rule.tier.cap] : Infinity;
    for (var t = 0; t < names.length; t++) {
      if (rule.tier.px[names[t]] > capPx) break;
      tier = names[t];
      if (rule.tier.px[names[t]] >= need) break;
    }
    if (tier !== null) params[rule.tier.param] = tier;
  }
  var exactShape = best !== null && bestGap < 0.012;
  return { params: params, made: (best || "") + (best && tier ? " at " : "") + (tier || ""), exact: false, same_shape: exactShape, covers: tier === null || rule.tier.px[tier] >= (rule.tier.by === "short" ? Math.min(w, h) : Math.max(w, h)) };
}

function durationOf(rule, seconds) {
  var want = Math.ceil(seconds / rule.step - 1e-6) * rule.step;
  var made = Math.max(rule.min, Math.min(rule.max, want));
  var params = {};
  params[rule.param] = made;
  return { params: params, made: made };
}

// target: { width, height, seconds (video) }. Returns { params, size_line,
// duration_line, duration (seconds made, video), notes: [text] }.
function plan(model, kind, target) {
  if (!model || !target || !(target.width > 0) || !(target.height > 0)) throw new Error("no target size");
  var params = {};
  var notes = [];
  var k;
  var size = model.size.rule === "pixels" ? sizePixels(model.size, target.width, target.height) : sizeAspect(model.size, target.width, target.height);
  for (k in size.params) if (own(size.params, k)) params[k] = size.params[k];
  var wanted = target.width + "x" + target.height;
  var sizeLine = null;
  if (model.size.rule === "pixels") {
    if (!size.exact) sizeLine = "Model makes " + size.made + "; the layer is " + wanted + ": the result is scaled to fit.";
  } else {
    sizeLine = "Model makes " + size.made + "; the layer is " + wanted + " (" + aspectText(target.width, target.height) + "): the result is scaled to " + (size.same_shape ? "fit." : "cover it.");
    if (!size.covers) notes.push("The model's largest size is smaller than the layer: the result is scaled up.");
  }
  var out = { params: params, size_line: sizeLine, duration_line: null, duration: null, notes: notes };
  if (kind === "video" && model.duration) {
    var seconds = target.seconds > 0 ? target.seconds : model.duration.min;
    var d = durationOf(model.duration, seconds);
    for (k in d.params) if (own(d.params, k)) params[k] = d.params[k];
    out.duration = d.made;
    if (d.made > seconds + 0.049) out.duration_line = "Model makes " + secondsText(d.made) + "; the layer uses the first " + secondsText(seconds) + ".";
    else if (d.made < seconds - 0.049) out.duration_line = "Model makes at most " + secondsText(d.made) + "; the layer is " + secondsText(seconds) + ": the last " + secondsText(seconds - d.made) + " will be empty.";
  }
  if (model.fixed) for (k in model.fixed) if (own(model.fixed, k)) params[k] = model.fixed[k];
  return out;
}

// The input that takes the panel's reference image, or null when the model
// takes none for this kind.
function referenceInput(model, kind) {
  if (kind === "video") return model.first_frame || null;
  return model.reference || null;
}

// The request body: the planned parameters, the prompt, and the reference's
// asset id when there is one.
function body(model, kind, planned, prompt, referenceAssetId) {
  var out = {};
  for (var k in planned.params) if (own(planned.params, k)) out[k] = planned.params[k];
  out[model.prompt.param] = prompt;
  if (referenceAssetId) {
    var input = referenceInput(model, kind);
    if (!input) throw new Error("this model takes no image");
    out[input.param] = input.array ? [referenceAssetId] : referenceAssetId;
  }
  return out;
}

// What the model's row needs from the data, checked once at start: a wrong
// data file stops the panel's generate form instead of sending a wrong body.
function problems(data) {
  var d = data || DATA;
  var out = [];
  for (var i = 0; i < KINDS.length; i++) {
    var l = list(KINDS[i], d);
    if (l.length < 3 || l.length > 5) out.push(KINDS[i] + ": between three and five models");
    for (var j = 0; j < l.length; j++) {
      var m = l[j];
      var where = KINDS[i] + "[" + j + "]";
      if (!m || typeof m.id !== "string" || !/^model_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(m.id)) out.push(where + ": id");
      if (!m || typeof m.name !== "string" || !m.name || m.name.length > 60) out.push(where + ": name");
      if (!m || typeof m.blurb !== "string" || m.blurb.length > 80) out.push(where + ": blurb");
      if (!m || !m.prompt || typeof m.prompt.param !== "string" || !(m.prompt.max > 0)) out.push(where + ": prompt");
      var s = m && m.size;
      if (!s || (s.rule !== "pixels" && s.rule !== "aspect")) out.push(where + ": size");
      else if (s.rule === "pixels" && !(s.step > 0 && s.max >= s.step && typeof s.width === "string" && typeof s.height === "string")) out.push(where + ": size");
      else if (s.rule === "aspect" && !(s.aspect && Array.isArray(s.aspect.values) && s.aspect.values.length && s.aspect.values.every(ratioValue))) out.push(where + ": size");
      if (KINDS[i] === "video" && !(m && m.duration && m.duration.step > 0 && m.duration.max >= m.duration.min)) out.push(where + ": duration");
    }
  }
  return out;
}

module.exports = { list: list, get: get, defaultOf: defaultOf, plan: plan, body: body, referenceInput: referenceInput, problems: problems, aspectText: aspectText, secondsText: secondsText, sizeAspect: sizeAspect, KINDS: KINDS };
