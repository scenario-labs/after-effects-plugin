"use strict";
// What the panel says about where a result will land (SPEC 5.3), from the
// bridge's description of the active comp and the selected layer. Pure: the
// bridge reads After Effects, this file only decides and words.
//
// host: { project: {saved, path, name}, comp: {id, name, width, height,
//         fps, work_start, work_end} | null, selected (count),
//         layer: {id, name, type, placeholder, source_name, source_users,
//                 width, height, in_s, out_s, covers_frame, guide, hidden,
//                 zero_opacity, track_matte} | null }

var texts = require("./texts.js");
var models = require("./models.js");

var T = texts.T;
var SHOWS = ["solid", "footage", "comp", "placeholder"];

function shows(layer) {
  return !!layer && SHOWS.indexOf(layer.type) >= 0;
}

// The mode a target starts in. chosen: the person's pick, kept while it
// still applies.
function modeFor(host, chosen) {
  var layer = host && host.selected === 1 ? host.layer : null;
  if (!host || !host.comp || !shows(layer)) return "new";
  if (chosen === "replace" || chosen === "above") return chosen;
  return layer.placeholder ? "replace" : "above";
}

function describe(host, chosen) {
  var out = { valid: false, line: T.no_comp, sub_line: null, mode: null, modes: [], mode_line: null, notes: [], size: null, seconds: null, ids: null, comp_name: null, covers_frame: true };
  if (!host || !host.comp) return out;
  var comp = host.comp;
  var layer = host.selected === 1 ? host.layer : null;
  var mode = modeFor(host, chosen);
  out.mode = mode;
  out.comp_name = texts.plain(comp.name, 64);
  if (host.selected > 1) {
    out.line = T.several;
    return out;
  }
  out.valid = true;
  var usable = shows(layer);
  if (usable) {
    out.line = texts.fill(T.target, { layer: texts.plain(layer.name, 64), comp: out.comp_name });
    out.modes = [
      { id: "replace", label: T.mode_replace, selected: mode === "replace" },
      { id: "above", label: T.mode_above, selected: mode === "above" }
    ];
    out.size = { width: Math.max(1, Math.round(layer.width)), height: Math.max(1, Math.round(layer.height)) };
    out.seconds = Math.max(0, layer.out_s - layer.in_s);
    out.covers_frame = layer.covers_frame !== false;
    if (mode === "replace") out.mode_line = layer.source_users > 1 && layer.source_name ? texts.fill(T.line_replace, { source: texts.plain(layer.source_name, 64) }) : T.line_replace_single;
    else out.mode_line = texts.fill(T.line_above, { layer: texts.plain(layer.name, 64) });
    var flags = ["guide", "hidden", "zero_opacity", "track_matte"];
    for (var i = 0; i < flags.length; i++) if (layer[flags[i]]) out.notes.push(T.wont_show[flags[i]]);
  } else {
    out.line = texts.fill(T.target_new, { comp: out.comp_name });
    out.size = { width: comp.width, height: comp.height };
    out.seconds = Math.max(0, comp.work_end - comp.work_start);
    out.mode_line = (layer ? (T.not_a_target[layer.type] || T.not_a_target.other) + " " : "") + T.line_new;
  }
  out.sub_line = out.size.width + "x" + out.size.height + " · " + models.aspectText(out.size.width, out.size.height) + (out.seconds > 0 ? " · " + models.secondsText(out.seconds) : "");
  out.ids = { project_path: host.project && host.project.saved ? host.project.path : null, comp_id: comp.id, layer_id: usable ? layer.id : null, mode: mode };
  return out;
}

// The Generate button's action words for a mode and a kind.
function action(mode, kind) {
  if (mode === "replace") return T.action.replace;
  return T.action[(mode === "above" ? "above_" : "new_") + (kind === "video" ? "video" : "image")];
}

// The reference tick for a mode, a kind and a model: its label, or null
// when the model takes no image.
function referenceLabel(mode, kind, model) {
  if (mode === "new" || !models.referenceInput(model, kind)) return null;
  if (kind === "video") return T.reference_frame;
  return mode === "replace" ? T.reference_behind : T.reference_layer;
}

function referenceCaption(mode, kind, coversFrame) {
  if (mode === "above") return T.reference_alone;
  if (coversFrame) return null;
  return kind === "video" ? T.reference_full_video : T.reference_full;
}

module.exports = { describe: describe, modeFor: modeFor, action: action, referenceLabel: referenceLabel, referenceCaption: referenceCaption, shows: shows };
