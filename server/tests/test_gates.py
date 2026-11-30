"""The ten gates of check_integration (gates.py), on synthetic views, and against the skill's own script."""
import argparse
import contextlib
import io
import json
import math
import os
import types
from pathlib import Path

import numpy as np
import pytest

from scenario_after_effects import catalog, gates
from scenario_after_effects.gates import GATES, GateError, judge

# a checkout of the Scenario skills for After Effects (its skills/ folder), for the comparison with the skill's own script
SCRIPT = (Path(os.environ.get("SCENARIO_AE_SKILLS_DIR") or "no-skills-checkout")
          / "scenario-after-effects-compositing/scripts/integration_check.py")


# ---------------------------------------------------------------- a small synthetic scene

def _blur(a, r, n=2):
    return gates.blur(a.astype(np.float32), r, n)

def scene(W=480, H=300, shadow_tint=(0.42, 0.45, 0.56), shadow_dir=(0.93, 0.37), near_r=1, far_r=6,
          gain=1.0, length=2.0, lift=0.0):
    """A sphere resting on textured ground, sun low on the left behind it (sun_px off frame). The plate carries a post with
    its own soft cast shadow; the element casts one the same way, soft at its far end. Returns the views and the options."""
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    hz = 90
    rng = np.random.default_rng(3)
    plate = np.zeros((H, W, 3), np.float32)
    plate[:] = np.array([0.95, 0.62, 0.35], np.float32) * (0.6 + 0.4 * (1 - yy[..., None] / hz))
    tex = _blur(rng.random((H, W)), 2)
    ground = np.array([0.78, 0.62, 0.48], np.float32) * (0.75 + 1.0 * (tex[..., None] - 0.5))
    plate[yy > hz] = ground[yy > hz]
    cracks = (np.abs(np.sin(xx * 0.09 + yy * 0.031)) < 0.03) & (yy > hz + 10)
    plate[cracks] = 0.03
    u = np.array(shadow_dir, np.float32); u /= np.linalg.norm(u)
    tint = np.array(shadow_tint, np.float32)
    plate_tint = np.array([0.42, 0.45, 0.56], np.float32)

    def cast(base, ln, width, nr, fr):
        along = (xx - base[0]) * u[0] + (yy - base[1]) * u[1]
        across = -(xx - base[0]) * u[1] + (yy - base[1]) * u[0]
        hard = (along >= 0) & (along <= ln) & (np.abs(across) < width * np.clip(1 - along / (3 * ln), 0, 1))
        t = np.clip(along / ln, 0, 1)
        return _blur(hard, nr) * (1 - t) + _blur(hard, fr) * t

    post = (380.0, 150.0)
    ps = cast(post, 2.0 * 50, 12, 1, 6)
    plate = plate * (1 - ps[..., None] * (1 - plate_tint))
    plate[(np.abs(xx - post[0]) < 3) & (yy < post[1]) & (yy > post[1] - 50)] = [0.05, 0.04, 0.04]
    plate = np.stack([_blur(plate[..., c], 1) for c in range(3)], -1)

    c, R = (130.0, 160.0), 40.0
    dx, dy = (xx - c[0]) / R, (yy - c[1]) / R
    inside = dx ** 2 + dy ** 2 < 1
    nz = np.sqrt(np.clip(1 - dx ** 2 - dy ** 2, 0, 1))
    alb = np.where(((dx > 0.1) & (dy < 0.35))[..., None], [0.92, 0.86, 0.74], [0.82, 0.18, 0.12]).astype(np.float32)
    L = np.array([-0.78, -0.25, -0.57]); L /= np.linalg.norm(L)
    ndl = np.clip(dx * L[0] + dy * L[1] + nz * L[2], 0, 1)
    lit = alb * (0.18 * np.array([0.75, 0.75, 0.85]) + 0.95 * ndl[..., None] * np.array([1.0, 0.8, 0.55]))
    lit = np.clip((0.05 + lit * 0.95) * gain + lift, 0, 1).astype(np.float32)
    matte = _blur(inside, 1)
    contact = (c[0], c[1] + R)
    s = cast(contact, length * 2 * R, 0.75 * R, near_r, far_r)
    occ = ((xx - contact[0]) / (0.42 * R)) ** 2 + ((yy - contact[1] + 3) / 12) ** 2 < 1
    s = np.maximum(s, _blur(occ, 1))
    s *= 1 - matte
    comp = plate * (1 - s[..., None] * (1 - tint))
    comp = comp * (1 - matte[..., None]) + lit * matte[..., None]
    def rgba(rgb, a=None):
        a = np.ones(rgb.shape[:2], np.float32) if a is None else a
        return np.concatenate([rgb, a[..., None]], -1).astype(np.float32)
    views = {"composite": rgba(comp), "plate": rgba(plate), "element": rgba(lit, matte),
             "neutral": rgba(alb * 0.8 * matte[..., None], matte), "shadow": rgba(np.repeat(s[..., None], 3, -1))}
    m = (post[0] + u[0] * 50, post[1] + u[1] * 50)
    opts = {"sun_px": [-80.0, 70.0], "plate_shadow": [int(m[0]) - 3, int(m[1]) - 3, 6, 6],
            "plate_lit": [int(m[0] + 30 * u[1]) - 3, int(m[1] - 30 * u[0]) - 3, 6, 6], "plate_length": length, "light": "back"}
    return views, opts


def by_name(res):
    return {g["name"]: g for g in res["gates"]}


def check_shape(res, only=None):
    names = [g["name"] for g in res["gates"]] + [s["name"] for s in res["skipped"]]
    assert len(names) == len(set(names))
    want = set(GATES) if only is None else set(only)
    assert want <= set(names) <= set(GATES)
    json.dumps(res, allow_nan=False)
    for g in res["gates"]:
        assert set(g) == {"name", "pass", "value", "limit", "note"}
        assert isinstance(g["pass"], bool) and isinstance(g["note"], str) and g["note"]
        assert "\u2014" not in g["note"]
    for s in res["skipped"]:
        assert set(s) == {"name", "reason"} and s["reason"]


# ---------------------------------------------------------------- interface

def test_names_match_the_catalog():
    assert GATES == catalog.GATES
    for lst in (gates.NEEDS_NEUTRAL, gates.NEEDS_SHADOW, gates.READS_DARKS, gates.READS_COLOUR):
        assert set(lst) <= set(GATES) and lst == [g for g in GATES if g in lst]
    assert gates.NEEDS_SHADOW == ["density", "hue", "length", "softness", "contact"]
    assert "necessary" in gates.NOTE and "\u2014" not in gates.NOTE


def test_well_integrated_scene_passes_every_gate():
    views, opts = scene()
    res = judge(views, opts)
    check_shape(res)
    assert res["skipped"] == []
    assert all(g["pass"] for g in res["gates"]), res["gates"]
    assert res["verdict"] == "pass"


def test_every_gate_lands_somewhere_and_json_is_strict():
    views, opts = scene(lift=0.4)
    res = judge(views, opts)
    check_shape(res)
    assert res["verdict"] == ("fail" if any(not x["pass"] for x in res["gates"]) else "pass")


def test_pale_shadow_fails_density():
    views, opts = scene(shadow_tint=(0.85, 0.88, 0.95))
    g = by_name(judge(views, opts))
    assert not g["density"]["pass"] and g["density"]["value"] > 0.10


def test_grey_shadow_fails_hue():
    views, opts = scene(shadow_tint=(0.45, 0.45, 0.45))
    g = by_name(judge(views, opts))
    assert g["density"]["pass"] and not g["hue"]["pass"]


def test_hard_far_end_fails_softness():
    # a shadow soft at the base and hard at its far end, against a plate shadow that softens with distance
    views, opts = scene(near_r=6, far_r=1)
    g = by_name(judge(views, opts))
    assert not g["softness"]["pass"] and g["softness"]["value"] < 1.3


def test_short_shadow_fails_length():
    views, opts = scene()
    opts["plate_length"] = 4.0
    g = by_name(judge(views, opts))
    assert not g["length"]["pass"] and g["length"]["value"] < 4.0 * 0.7


def test_washed_out_element_fails_light_and_rim():
    # the element lifted far above the plate's light: the ratio to the neutral flattens
    views, opts = scene(lift=0.4)
    res = judge(views, opts)
    g = by_name(res)
    assert res["verdict"] == "fail"
    assert not g["light"]["pass"] and not g["rim"]["pass"]


def test_size_mismatch():
    views, opts = scene()
    views["shadow"] = views["shadow"][:-2]
    with pytest.raises(GateError) as e:
        judge(views, opts)
    assert e.value.type == "SizeMismatch"


def test_neutral_missing_with_only():
    views, opts = scene()
    del views["neutral"]
    with pytest.raises(GateError) as e:
        judge(views, dict(opts, only=["material", "density"]))
    assert e.value.type == "NeutralMissing"


def test_neutral_missing_without_only_skips_and_names():
    views, opts = scene()
    del views["neutral"]
    res = judge(views, opts)
    check_shape(res)
    skipped = {s["name"] for s in res["skipped"]}
    assert set(gates.NEEDS_NEUTRAL) <= skipped


def test_only_limits_the_gates():
    views, opts = scene()
    res = judge(views, dict(opts, only=["density"]))
    names = {g["name"] for g in res["gates"]} | {s["name"] for s in res["skipped"]}
    assert "density" in names and names <= {"density", "hue"}   # density and hue are read together, as in the script


def test_forced_skip_is_honoured():
    views, opts = scene()
    skip = [{"name": n, "reason": "quantized_capture"} for n in gates.READS_DARKS]
    res = judge(views, dict(opts, skip=skip))
    check_shape(res)
    sk = {s["name"]: s["reason"] for s in res["skipped"]}
    for n in gates.READS_DARKS:
        assert sk[n] == "quantized_capture"
    assert not {g["name"] for g in res["gates"]} & set(gates.READS_DARKS)


def test_no_shadow_marks_the_shadow_gates():
    views, opts = scene()
    res = judge(views, dict(opts, no_shadow="floating UI"))
    sk = {s["name"]: s["reason"] for s in res["skipped"]}
    for n in gates.NEEDS_SHADOW:
        assert "floating UI" in sk[n]


def test_shadow_derived_when_no_shadow_view():
    views, opts = scene()
    del views["shadow"]
    res = judge(views, opts)
    check_shape(res)
    assert "density" in by_name(res)


def test_invalid_parameters():
    views, opts = scene()
    for bad in ({"only": ["nope"]}, {"light": "top"}, {"plate_shadow": [1, 2, 3]}, {"plate_lit": [9999, 0, 4, 4]},
                {"sun_px": [float("nan"), 1]}, {"skip": [{"name": "nope"}]}):
        with pytest.raises(GateError) as e:
            judge(views, dict(opts, **bad))
        assert e.value.type == "InvalidParameter"


def test_cancelled_raises_timeout():
    views, opts = scene()
    calls = {"n": 0}

    def cancelled():
        calls["n"] += 1
        return calls["n"] > 2
    with pytest.raises(TimeoutError):
        judge(views, opts, cancelled=cancelled)


def test_deterministic():
    views, opts = scene()
    assert judge(views, opts) == judge(views, opts)


# ---------------------------------------------------------------- against the skill's own script

def _original():
    """The script loaded from source into a fresh module (no bytecode written next to it), its file reading replaced by
    an in-memory store."""
    if not SCRIPT.exists():
        pytest.skip("SCENARIO_AE_SKILLS_DIR does not name a checkout of the skills")
    mod = types.ModuleType("integration_check_original")
    mod.__file__ = str(SCRIPT)
    exec(compile(SCRIPT.read_text(encoding="utf-8"), str(SCRIPT), "exec"), mod.__dict__)
    store = {}
    mod.rgb = lambda p: store[p][0]
    mod.matte_of = lambda p: store[p][1]
    return mod, store


def _q(a):
    """The script's _save then rgb(): 8-bit quantization."""
    return ((np.clip(a, 0, 1) * 255 + 0.5).astype(np.uint8)).astype(np.float32) / 255.0


def _run_original(mod, store, sc, **kw):
    q = {k: _q(sc[k]) for k in ("comp", "plate", "elem", "neutral", "matte") if k in sc}
    if "shadow" in sc:
        q["shadow"] = _q(sc["shadow"])
    for k, a in q.items():
        rgb = np.repeat(a[..., None], 3, -1) if a.ndim == 2 else a
        store[k] = (rgb, rgb[..., 0])
    ns = argparse.Namespace(comp="comp", plate="plate", elem="elem", matte="matte", neutral="neutral",
                            shadow="shadow" if "shadow" in q else None, sun=sc.get("sun"), plate_shadow=sc.get("plate_shadow"),
                            plate_lit=sc.get("plate_lit"), plate_length=sc.get("plate_length"), object_height=None, only=kw.get("only"),
                            no_shadow=None, light=kw.get("light", "back"), out=None, selftest=None, rendered=kw.get("rendered", False),
                            comp_rim=False, ground_shadow=None, ground_albedo=0.35)
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        mod.run(ns)
    orig = json.loads(buf.getvalue())

    def rgba(rgb, a=None):
        a = np.ones(rgb.shape[:2], np.float32) if a is None else a
        return np.concatenate([rgb, a[..., None]], -1).astype(np.float32)
    views = {"composite": rgba(q["comp"]), "plate": rgba(q["plate"]), "element": rgba(q["elem"], q["matte"]),
             "neutral": rgba(q["neutral"])}
    if "shadow" in q:
        views["shadow"] = rgba(np.repeat(q["shadow"][..., None], 3, -1))
    box = lambda s: [int(float(v)) for v in s.split(",")] if s else None
    opts = {"sun_px": [float(v) for v in sc["sun"].split(",")] if sc.get("sun") else None,
            "plate_shadow": box(sc.get("plate_shadow")), "plate_lit": box(sc.get("plate_lit")),
            "plate_length": sc.get("plate_length"), "light": kw.get("light", "back"), "rendered": kw.get("rendered", False)}
    if kw.get("only"):
        opts["only"] = kw["only"].split(",")
    return orig, judge(views, opts)


def _compare(orig, port):
    """Every gate the script ran: same pass, same value. Returns the largest value difference."""
    pg, ps = by_name(port), {s["name"]: s for s in port["skipped"]}
    worst = 0.0
    for name, og in orig["gates"].items():
        if og.get("pass") is None:
            assert name in ps, name
            continue
        assert name in pg, (name, og)
        assert pg[name]["pass"] == og["pass"], (name, og, pg[name])
        if og["value"] is None:
            assert pg[name]["value"] is None
        else:
            # a value that is not finite on either side is a mismatch: max() with NaN would keep the previous worst
            assert pg[name]["value"] is not None and math.isfinite(og["value"]), (name, og, pg[name])
            worst = max(worst, abs(pg[name]["value"] - og["value"]))
    assert port["verdict"] == ("fail" if orig["failed"] else "pass")
    return worst


# the script's own planted variants (its --selftest) and the gate each must fail
VARIANTS = {"good": [], "pale": ["density"], "neutralhue": ["hue"], "short": ["length"], "uniform": ["softness"],
            "wide": ["contact"], "crushed": ["finish"], "stroke": ["rim"], "offcolor": ["material"],
            "frontlit": ["light", "shade", "rim"]}


@pytest.mark.parametrize("variant", sorted(VARIANTS))
def test_port_matches_original_script(variant):
    mod, store = _original()
    sc = mod._scene(variant)
    orig, port = _run_original(mod, store, sc)
    assert sorted(orig["failed"]) == sorted(VARIANTS[variant])
    worst = _compare(orig, port)
    assert worst <= 1e-6, worst
    assert sorted(g["name"] for g in port["gates"] if not g["pass"]) == sorted(VARIANTS[variant])


def test_port_matches_original_rendered_blacks():
    mod, store = _original()
    for alter in ("none", "crushed", "milky"):
        sc = mod._ground_scene(0.35, "mixed" if alter != "milky" else "dark", 0, False)
        if alter == "crushed":
            sc["comp"] = np.where(sc["matte"][..., None] > 0.5, np.clip((sc["comp"] - 0.12) / 0.88, 0, 1), sc["comp"])
        if alter == "milky":
            sc["comp"] = np.where(sc["matte"][..., None] > 0.5, sc["comp"] * 0.7 + 0.3, sc["comp"])
        orig, port = _run_original(mod, store, sc, only="finish", rendered=True)
        assert orig["gates"]["finish"]["blacksPass"] == (alter == "none")
        assert _compare(orig, port) <= 1e-6


# ---------------------------------------------------------------- inputs with nothing to measure

def _flat(n=200):
    plate = np.full((n, n, 4), 0.5, np.float32)
    plate[..., 3] = 1
    return plate, np.zeros((n, n, 4), np.float32)


def test_element_with_no_resting_column_skips_the_gates_that_need_one():
    # a leaning bar whose lowest point is at its far left: no column of the middle of its width reaches the ground
    plate, elem = _flat()
    for x in range(40, 160):
        y = 160 - (x - 40) // 2
        elem[y - 10:y, x, :] = 1.0
    elem[150:162, 40:42, :] = 1.0
    comp = plate.copy()
    comp[..., :3] = np.where(elem[..., 3:4] > 0, 0.8, plate[..., :3])
    comp[165:175, 30:170, :3] = 0.2
    assert gates.footprint(elem[..., 3] > 0.5)[0].size == 0
    res = judge({"composite": comp, "plate": plate, "element": elem},
                {"plate_length": 2.0, "only": ["length", "softness", "contact"]})
    check_shape(res, only=["length", "softness", "contact"])
    assert res["gates"] == [] and res["verdict"] == "incomplete"
    assert {s["name"]: s["reason"] for s in res["skipped"]} == dict.fromkeys(["length", "softness", "contact"], gates.NO_FOOT)
    check_shape(judge({"composite": comp, "plate": plate, "element": elem}))


def test_pure_black_shadow_core_skips_hue():
    plate, elem = _flat()
    elem[60:150, 80:120, :] = 1
    comp = plate.copy()
    comp[60:150, 80:120, :3] = 0.8
    comp[150:170, 70:140, :3] = 0.0
    res = judge({"composite": comp, "plate": plate, "element": elem},
                {"plate_shadow": [0, 0, 20, 20], "plate_lit": [0, 180, 20, 20], "only": ["density", "hue"]})
    check_shape(res, only=["density", "hue"])
    assert [s["name"] for s in res["skipped"]] == ["hue"] and "no colour" in res["skipped"][0]["reason"]
    assert by_name(res)["density"]["pass"] is False


def test_pure_black_ground_box_in_a_rendered_finish_is_judged():
    plate, elem = _flat()
    plate[0:20, 0:20, :3] = 0.0
    elem[60:150, 80:120, :] = 1
    comp = plate.copy()
    comp[60:150, 80:120, :3] = 0.6
    comp[150:160, 70:140, :3] = 0.3
    neutral = elem.copy()
    neutral[..., :3] = np.where(elem[..., 3:4] > 0, 0.7, 0)
    res = judge({"composite": comp, "plate": plate, "element": elem, "neutral": neutral},
                {"plate_shadow": [0, 0, 20, 20], "plate_lit": [0, 180, 20, 20], "rendered": True, "only": ["finish"]})
    check_shape(res, only=["finish"])
    assert [g["name"] for g in res["gates"]] == ["finish"]


def test_a_shadow_wholly_under_the_element_skips_density_and_hue():
    # a given shadow matte of more than 50 px, every one of them under the element: no core is left outside it
    views, opts = scene()
    m = views["element"][..., 3]
    views["shadow"] = np.concatenate([np.repeat(m[..., None], 3, -1), np.ones(m.shape + (1,), np.float32)], -1)
    res = judge(views, dict(opts, only=["density", "hue"]))
    check_shape(res, only=["density", "hue"])
    assert res["gates"] == [] and res["verdict"] == "incomplete"
    assert {s["name"] for s in res["skipped"]} == {"density", "hue"}
    assert all("no core outside the element" in s["reason"] for s in res["skipped"])


def test_a_view_one_pixel_high_or_wide_is_refused():
    for shape in ((1, 128, 4), (128, 1, 4)):
        v = np.zeros(shape, np.float32)
        v[..., 3] = 1
        elem = np.zeros(shape, np.float32)
        elem.reshape(-1, 4)[40:80] = [0.6, 0.6, 0.6, 1.0]        # an opaque strip, lit as its neutral is
        with pytest.raises(GateError) as e:
            judge({"composite": v, "plate": v, "element": elem, "neutral": elem}, {"only": ["light"]})
        assert e.value.type == "InvalidParameter" and "2 x 2" in e.value.message
