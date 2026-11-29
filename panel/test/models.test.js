"use strict";
// The models the panel offers, as data (SPEC 5.3), and the request each one
// gets: size by pixels or by aspect and tier, length for video, the fixed
// parameters, the reference input per kind, and the lines shown before the
// price. models.json is checked against every field the code reads.

const test = require("node:test");
const assert = require("node:assert/strict");
const models = require("../core/models.js");
const targetMod = require("../core/target.js");
const dryRun = require("../core/scenario/dry-run.js");
const DATA = require("../shared/models.json");

const clone = (v) => JSON.parse(JSON.stringify(v));

test("the shipped models.json passes the panel's own start check", () => {
  assert.deepEqual(models.problems(), []);
});

test("each kind offers three to five models, and the first is the default", () => {
  for (const kind of models.KINDS) {
    const l = models.list(kind);
    assert.ok(l.length >= 3 && l.length <= 5, kind + ": " + l.length);
    assert.equal(models.defaultOf(kind), l[0]);
  }
});

test("a list with fewer than three models of a kind fails the start check (SPEC 5.3: three to five)", () => {
  const d = clone(DATA);
  d.video = d.video.slice(0, 2);
  assert.deepEqual(models.problems(d), ["video: between three and five models"]);
  d.video = [];
  assert.deepEqual(models.problems(d), ["video: between three and five models"]);
});

test("every entry has every field the code reads, with the right type", () => {
  for (const kind of models.KINDS) {
    const ids = new Set();
    for (const m of models.list(kind)) {
      const w = kind + " " + m.id;
      assert.ok(dryRun.validModelId(m.id), w + ": id the price check accepts");
      assert.equal(ids.has(m.id), false, w + ": id appears once");
      ids.add(m.id);
      assert.equal(typeof m.name, "string");
      assert.ok(m.name.length > 0 && m.name.length <= 60, w);
      assert.ok(typeof m.blurb === "string" && m.blurb.length <= 80, w);
      assert.equal(typeof m.prompt.param, "string", w);
      assert.ok(Number.isInteger(m.prompt.max) && m.prompt.max > 0, w);
      assert.ok(m.fixed && typeof m.fixed === "object" && !Array.isArray(m.fixed), w + ": fixed");
      for (const k of Object.keys(m.fixed)) assert.notEqual(k, m.prompt.param, w + ": fixed never sets the prompt");
      if (m.size.rule === "pixels") {
        for (const k of ["width", "height"]) assert.equal(typeof m.size[k], "string", w);
        for (const k of ["step", "min", "max"]) assert.ok(Number.isInteger(m.size[k]) && m.size[k] > 0, w + " " + k);
      } else {
        assert.equal(m.size.rule, "aspect", w);
        assert.equal(typeof m.size.aspect.param, "string", w);
        assert.ok(m.size.aspect.values.length > 0);
        for (const v of m.size.aspect.values) assert.match(v, /^\d+:\d+$/, w);
        const t = m.size.tier;
        assert.equal(typeof t.param, "string", w);
        assert.ok(t.by === "long" || t.by === "short", w);
        assert.ok(Object.prototype.hasOwnProperty.call(t.px, t.cap), w + ": the cap is one of the tiers");
        for (const v of Object.values(t.px)) assert.ok(Number.isInteger(v) && v > 0, w);
      }
      if (kind === "video") {
        assert.equal(typeof m.duration.param, "string", w);
        for (const k of ["min", "max", "step"]) assert.ok(m.duration[k] > 0, w + " " + k);
        assert.ok(m.duration.max >= m.duration.min);
        assert.equal(typeof m.first_frame.param, "string", w + ": takes a first frame");
        assert.equal(m.first_frame.array, undefined, w + ": one frame, not a list");
      } else {
        assert.equal(typeof m.reference.param, "string", w);
        assert.equal(m.reference.array, true, w);
      }
    }
  }
});

test("no model data carries a price: every price comes from a price check", () => {
  const text = JSON.stringify(DATA.image) + JSON.stringify(DATA.video);
  assert.equal(/"(price|cost|cu)[a-z_]*"/i.test(text), false);
});

test("video is capped at 1080p: no tier above it is ever asked for, and a 4K layer is made at 1080p and scaled up, with a note", () => {
  for (const m of models.list("video")) {
    const t = m.size.tier;
    assert.equal(t.px[t.cap], 1080, m.id);
    const p = models.plan(m, "video", { width: 3840, height: 2160, seconds: 5 });
    assert.equal(p.params[t.param], t.cap, m.id);
    assert.deepEqual(p.notes, ["The model's largest size is smaller than the layer: the result is scaled up."]);
  }
});

test("audio is turned off where the model has a switch for it, and the model that always has sound says so", () => {
  const byId = Object.fromEntries(models.list("video").map((m) => [m.id, m]));
  assert.equal(byId["model_bytedance-seedance-2-5"].fixed.generateAudio, false);
  assert.equal(byId["model_alibaba-wan-3-0-prime"].fixed.audio, false);
  assert.match(byId["model_google-omni-1-2-flash"].blurb, /Always has sound/);
  const body = models.body(byId["model_bytedance-seedance-2-5"], "video", models.plan(byId["model_bytedance-seedance-2-5"], "video", { width: 1920, height: 1080, seconds: 5 }), "p", null);
  assert.equal(body.generateAudio, false);
});

test("the aspect line names the usual shapes, and any other shape as N:1 or 1:N", () => {
  assert.equal(models.aspectText(1920, 1080), "16:9");
  assert.equal(models.aspectText(1080, 1920), "9:16");
  assert.equal(models.aspectText(1000, 1000), "1:1");
  assert.equal(models.aspectText(2520, 1080), "21:9");
  assert.equal(models.aspectText(2560, 1080), "2.37:1", "1.6 % off 21:9 is outside the tolerance");
  assert.equal(models.aspectText(1998, 1080), "1.85:1");
  assert.equal(models.aspectText(1080, 2580), "1:2.39");
  assert.equal(models.aspectText(1366, 768), "16:9", "within 1.2 % reads as the usual shape");
  assert.equal(models.aspectText(1000, 3000), "1:3");
});

test("the length line rounds to whole seconds unless the tenth matters", () => {
  assert.equal(models.secondsText(6), "6 s");
  assert.equal(models.secondsText(6.04), "6 s");
  assert.equal(models.secondsText(6.5), "6.5 s");
  assert.equal(models.secondsText(0.5), "0.5 s");
  assert.equal(models.secondsText(10), "10 s");
});

test("pixel models take the layer's size, rounded to their step, with the long side brought down to their maximum", () => {
  const m = models.get("image", "model_openai-gpt-image-2-5-sunburst");
  let p = models.plan(m, "image", { width: 1024, height: 1024 });
  assert.deepEqual(p.params, { width: 1024, height: 1024, numOutputs: 1 });
  assert.equal(p.size_line, null, "nothing to say when the size is exact");
  p = models.plan(m, "image", { width: 1920, height: 1080 });
  assert.deepEqual(p.params, { width: 1920, height: 1088, numOutputs: 1 });
  assert.equal(p.size_line, "Model makes 1920x1088; the layer is 1920x1080: the result is scaled to fit.");
  p = models.plan(m, "image", { width: 7680, height: 4320 });
  assert.deepEqual([p.params.width, p.params.height], [3840, 2160]);
  p = models.plan(m, "image", { width: 8000, height: 10 });
  assert.deepEqual([p.params.width, p.params.height], [3840, 16], "never below the minimum");
  p = models.plan(m, "image", { width: 3, height: 5 });
  assert.deepEqual([p.params.width, p.params.height], [16, 16]);
});

test("a 1280x720 video target asks for 720p: the video tier is picked by the short side, never the long one", () => {
  for (const m of models.list("video")) {
    const t = m.size.tier;
    const want = Object.keys(t.px).find((n) => t.px[n] === 720);
    assert.ok(want, m.id + " lists a 720 tier");
    const p = models.plan(m, "video", { width: 1280, height: 720, seconds: 5 });
    assert.equal(p.params[t.param], want, m.id);
    assert.deepEqual(p.notes.filter((n) => /largest size/.test(n)), [], m.id + ": 720p covers the layer");
  }
});

test("sizeAspect never asks for a tier above the cap, even when the list holds larger ones", () => {
  const rule = { rule: "aspect", aspect: { param: "aspectRatio", values: ["16:9", "9:16"] }, tier: { param: "resolution", by: "short", px: { "720p": 720, "1080p": 1080, "1440p": 1440, "4K": 2160 }, cap: "1080p" } };
  let s = models.sizeAspect(rule, 3840, 2160);
  assert.equal(s.params.resolution, "1080p");
  assert.equal(s.covers, false, "the layer is larger than the cap: scaled up");
  s = models.sizeAspect(rule, 2560, 1440);
  assert.equal(s.params.resolution, "1080p");
  s = models.sizeAspect(rule, 1280, 720);
  assert.equal(s.params.resolution, "720p");
  assert.equal(s.covers, true);
});

test("a layer running from 1 to 3 s in a comp whose work area runs from 0 to 5 s is 2 s long: the length is the layer's, not the work area's", () => {
  const host = {
    project: { saved: true, path: "/Users/test/Projects/spot.aep", name: "spot.aep" },
    comp: { id: 1, name: "Main", width: 1920, height: 1080, fps: 24, work_start: 0, work_end: 5 },
    selected: 1,
    layer: { id: 7, name: "Plate", type: "footage", placeholder: false, source_name: "plate.mov", source_users: 1, width: 1920, height: 1080, in_s: 1, out_s: 3, covers_frame: true }
  };
  const d = targetMod.describe(host, null);
  assert.equal(d.seconds, 2);
  assert.equal(d.sub_line, "1920x1080 · 16:9 · 2 s");
  const m = models.defaultOf("video");
  const p = models.plan(m, "video", { width: d.size.width, height: d.size.height, seconds: d.seconds });
  assert.equal(p.duration, Math.max(m.duration.min, Math.ceil(2 / m.duration.step) * m.duration.step));
  // With no usable layer the work area is the length.
  const none = targetMod.describe(Object.assign({}, host, { selected: 0, layer: null }), null);
  assert.equal(none.seconds, 5);
});

test("aspect models take the nearest allowed ratio and the smallest tier that covers the layer, and say how it fits", () => {
  const m = models.get("image", "model_google-gemini-nano-banana-2-1");
  let p = models.plan(m, "image", { width: 1920, height: 1080 });
  assert.deepEqual(p.params, { aspectRatio: "16:9", resolution: "2K", numOutputs: 1 });
  assert.equal(p.size_line, "Model makes 16:9 at 2K; the layer is 1920x1080 (16:9): the result is scaled to fit.");
  p = models.plan(m, "image", { width: 1000, height: 1000 });
  assert.equal(p.params.resolution, "1K");
  p = models.plan(m, "image", { width: 1998, height: 1080 });
  assert.equal(p.params.aspectRatio, "16:9");
  assert.equal(p.size_line, "Model makes 16:9 at 2K; the layer is 1998x1080 (1.85:1): the result is scaled to cover it.");
  p = models.plan(m, "image", { width: 8000, height: 1000 });
  assert.equal(p.params.aspectRatio, "8:1");
  assert.equal(p.params.resolution, "4K");
  assert.equal(p.notes.length, 1, "8000 px is above 4K: scaled up");
});

test("video length is the shortest the model offers at or above the layer's, capped at its longest, and the line says so before the price", () => {
  const omni = models.get("video", "model_google-omni-1-2-flash");
  let p = models.plan(omni, "video", { width: 1920, height: 1080, seconds: 6 });
  assert.equal(p.params.duration, 6);
  assert.equal(p.duration_line, null);
  p = models.plan(omni, "video", { width: 1920, height: 1080, seconds: 5.5 });
  assert.equal(p.params.duration, 6);
  assert.equal(p.duration_line, "Model makes 6 s; the layer uses the first 5.5 s.");
  p = models.plan(omni, "video", { width: 1920, height: 1080, seconds: 1 });
  assert.equal(p.params.duration, 3);
  assert.equal(p.duration_line, "Model makes 3 s; the layer uses the first 1 s.");
  p = models.plan(omni, "video", { width: 1920, height: 1080, seconds: 20 });
  assert.equal(p.params.duration, 15);
  assert.equal(p.duration_line, "Model makes at most 15 s; the layer is 20 s: the last 5 s will be empty.");
  p = models.plan(omni, "video", { width: 1920, height: 1080 });
  assert.equal(p.params.duration, 3, "no length: the model's shortest");
  assert.equal(p.params.resolution, "1080p");
  assert.equal(p.params.aspectRatio, "16:9");
});

test("a layer a fraction of a frame over whole seconds (180 frames at 29.97 fps, 6.006 s) asks for the next step, and the line says so: no tolerance in v1", () => {
  // SPEC 5.3: the shortest length at or above the layer's. Whether a one-frame tolerance leaves the
  // last frame filled in After Effects is to measure live; until then the rule never leaves a gap.
  const m = models.list("video").find((x) => x.duration && x.duration.step === 1 && x.duration.max >= 7 && x.duration.min <= 6);
  assert.ok(m, "a video model with one-second steps");
  const p = models.plan(m, "video", { width: 1920, height: 1080, seconds: 180 / 29.97 });
  assert.equal(p.duration, 7);
  assert.equal(p.duration_line, "Model makes 7 s; the layer uses the first 6 s.");
  assert.equal(models.plan(m, "video", { width: 1920, height: 1080, seconds: 6 }).duration, 6, "exactly 6 s asks for 6 s");
});

test("the reference goes in the image models' list input, and in the video models' first frame", () => {
  const img = models.get("image", "model_openai-gpt-image-2-5-sunburst");
  const vid = models.get("video", "model_bytedance-seedance-2-5");
  assert.deepEqual(models.referenceInput(img, "image"), { param: "referenceImages", array: true });
  assert.deepEqual(models.referenceInput(vid, "video"), { param: "image" });
  assert.equal(models.referenceInput(img, "video"), null, "an image model takes no first frame");
  assert.equal(models.referenceInput({ ...vid, reference: undefined }, "image"), null);
  const pi = models.plan(img, "image", { width: 1024, height: 1024 });
  assert.deepEqual(models.body(img, "image", pi, "a kite", "asset_ref1"), { width: 1024, height: 1024, numOutputs: 1, prompt: "a kite", referenceImages: ["asset_ref1"] });
  const pv = models.plan(vid, "video", { width: 1920, height: 1080, seconds: 4 });
  assert.deepEqual(models.body(vid, "video", pv, "a kite", "asset_ref1"), { aspectRatio: "16:9", resolution: "1080p", duration: 4, generateAudio: false, prompt: "a kite", image: "asset_ref1" });
  assert.throws(() => models.body({ ...vid, first_frame: undefined }, "video", pv, "a kite", "asset_ref1"), /takes no image/);
});

test("the body is the planned parameters plus the prompt, and the plan's parameters are not changed by it", () => {
  const m = models.get("image", "model_ideogram-v4-6");
  const p = models.plan(m, "image", { width: 1920, height: 1080 });
  const before = clone(p.params);
  const b = models.body(m, "image", p, "x", null);
  assert.deepEqual(p.params, before);
  assert.equal(b.prompt, "x");
  assert.equal(b.referenceImages, undefined);
});

test("a model missing from the list is null, and planning for it is refused", () => {
  assert.equal(models.get("image", "model_does-not-exist"), null);
  assert.equal(models.get("audio", "model_openai-gpt-image-2-5-sunburst"), null);
  assert.equal(models.get("video", "model_openai-gpt-image-2-5-sunburst"), null, "an image model is not a video model");
  assert.deepEqual(models.list("audio"), []);
  assert.throws(() => models.plan(null, "image", { width: 10, height: 10 }));
  const m = models.defaultOf("image");
  assert.throws(() => models.plan(m, "image", { width: 0, height: 10 }), /no target size/);
  assert.throws(() => models.plan(m, "image", { width: NaN, height: 10 }), /no target size/);
  assert.throws(() => models.plan(m, "image", null), /no target size/);
});

test("a hostile model entry is caught by the start check rather than sent", () => {
  const d = clone(DATA);
  d.image[0].id = "model_x/../../v1/jobs";
  d.image[1].id = "../model_a";
  d.image[2].name = "x".repeat(61);
  d.image[3].prompt = { param: "prompt", max: 0 };
  assert.deepEqual(models.problems(d), ["image[0]: id", "image[1]: id", "image[2]: name", "image[3]: prompt"]);
});

test("a model name with markup or script is only data: the start check accepts it as text and plan and body never read it", () => {
  const d = clone(DATA);
  d.image[0].name = '<img src=x onerror="alert(1)">';
  assert.deepEqual(models.problems(d), []);
  const p = models.plan(d.image[0], "image", { width: 64, height: 64 });
  assert.equal(JSON.stringify(models.body(d.image[0], "image", p, "x", null)).includes("onerror"), false);
});

test("a missing or broken entry is reported, never a crash", () => {
  for (const kind of ["image", "video"]) {
    const d = clone(DATA);
    d[kind][1] = null;
    const out = models.problems(d);
    assert.ok(out.includes(kind + "[1]: id"), kind);
    assert.ok(out.includes(kind + "[1]: size"), kind);
  }
  const d = clone(DATA);
  d.video[0].duration = { param: "duration", min: 5, max: 3, step: 1 };
  d.video[1].size = { rule: "aspect", aspect: { param: "aspectRatio", values: ["16x9"] } };
  d.image[0].size.rule = "fill";
  assert.deepEqual(models.problems(d), ["image[0]: size", "video[0]: duration", "video[1]: size"]);
});

test("sound: the video models with a sound switch are sent silent; Grok Imagine Video 1.5 has no such parameter", () => {
  // Scenario's schema for model_xai-grok-imagine-video-1-5, read on 2026-11-26: prompt, image, numOutputs,
  // duration, aspectRatio, resolution. Nothing about sound, so nothing is sent; whether its clips carry
  // sound is not tested.
  const by = {};
  for (const m of DATA.video) by[m.id] = m.fixed || {};
  assert.equal(by["model_bytedance-seedance-2-5"].generateAudio, false);
  assert.equal(by["model_alibaba-wan-3-0-prime"].audio, false);
  assert.deepEqual(by["model_xai-grok-imagine-video-1-5"], { numOutputs: 1 });
});
