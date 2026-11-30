"""The rules that came out of build review round 1: what the server checks around a file, the comp a
call is fixed on, what a step before the change could not put back, the caps on what the server decodes, the three verdicts,
and that the two halves of the plugin agree on their lists."""
import json
import os
import re
import stat
import time

import numpy as np
import pytest

from conftest import TOKEN, BridgeError, aio
from scenario_after_effects import catalog, gates, probe, tools_change
from test_tools_change import (BASE, DONE, LAYERS, LIGHT, LIT_BOX, SHADOW_BOX, SUN, fit_probe, frame, no, ok, on, one_shot, plate_capture,
                               plate_file, png, sent, status, view_files)

HOST_SRC = os.path.join(os.path.dirname(__file__), "..", "..", "host", "src")
LIGHT_ARGS = {"sun": SUN, "plate_lit": LIT_BOX, "plate_shadow": SHADOW_BOX, "tilt": 6.5, "width": 512}


def real(tmp_path):
    return os.path.realpath(str(tmp_path))


# ---- a file is the one the server read ----------------------------------------------------------------------------------
@aio
async def test_a_file_that_changes_while_the_server_reads_it_is_not_imported(world, tmp_path, monkeypatch):
    srv, b = on(world)
    f = png(os.path.join(real(tmp_path), "a.png"), frame(96, 54, (0, 0, 96, 54)))
    read = probe.probe
    how = {"change": "size"}

    def changing(path, kind, **kw):
        out = read(path, kind, **kw)
        if how["change"] == "size":
            with open(path, "ab") as fh:
                fh.write(b"\x00")
        else:                                   # same bytes, written again later
            st = os.stat(path)
            os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns + 5_000_000_000))
        return out
    monkeypatch.setattr(probe, "probe", changing)
    for change in ("size", "time"):
        how["change"] = change
        for name, args in (("import_result", {"kind": "image", "path": f}), ("swap_placeholder", {"layer_id": 7, "path": f})):
            e = await no(srv, name, args, "FileChanged")
            assert e.content()["outcome"] == "not_started" and e.content()["changed"] is False and e.content()["stage"] == "probe_file", change
    assert b.ran == [], "no changing job was written"


@aio
async def test_a_file_still_being_written_is_waited_for(world, tmp_path):
    srv, b = on(world, settle_s=1.5)
    f = png(os.path.join(real(tmp_path), "a.png"), frame(96, 54, (0, 0, 96, 54)))
    age = {}

    def handler(a, j):
        age["s"] = time.time() - os.stat(a["path"]).st_mtime
        return dict(BASE)
    b.handlers["import_result"] = handler
    b.env_extra["import_result"] = DONE
    await ok(srv, "import_result", {"kind": "image", "path": f})
    assert age["s"] >= 1.5, "the file was read once it had been still for settle_s"
    # a file that has been still for longer is not waited for
    old = time.time() - 60
    os.utime(f, (old, old))
    t0 = time.monotonic()
    await ok(srv, "import_result", {"kind": "image", "path": f})
    assert time.monotonic() - t0 < 1.2
    assert catalog_default_settle() == 3.0


def catalog_default_settle():
    from scenario_after_effects.calls import Timing
    return Timing().settle_s


@aio
async def test_a_cloud_placeholder_is_refused_before_any_job(world, tmp_path, monkeypatch):
    """A file kept in a cloud folder and not downloaded (SF_DATALESS): reading it would start a download of unknown length."""
    srv, b = on(world)
    f = png(os.path.join(real(tmp_path), "a.png"), frame(96, 54, (0, 0, 96, 54)))
    lstat = os.lstat

    class Dataless:
        def __init__(self, st):
            self._st = st
            self.st_flags = getattr(st, "st_flags", 0) | tools_change.SF_DATALESS

        def __getattr__(self, name):
            return getattr(self._st, name)

    def fake(path, *a, **kw):
        st = lstat(path, *a, **kw)
        return Dataless(st) if os.fspath(path) == f else st
    monkeypatch.setattr(tools_change.os, "lstat", fake)
    assert tools_change.SF_DATALESS == 0x40000000
    for name, args in (("import_result", {"kind": "image", "path": f}), ("swap_placeholder", {"layer_id": 7, "path": f}),
                       ("add_environment_light", dict(LIGHT_ARGS, plate_path=f))):
        e = await no(srv, name, args, "FileNotFound")
        assert "not downloaded" in e.message and real(tmp_path) not in e.message and e.content()["outcome"] == "not_started"
    assert b.ran == [] and b.pins == [] and world.ls("inbox") == []


@aio
async def test_a_split_whose_third_file_is_broken_is_refused_before_any_changing_job(world, tmp_path):
    """QA 11: the refusal is the server's, at probe_file, with nothing imported; the bridge is not asked to import two files
    and take them back."""
    srv, b = on(world)
    d = real(tmp_path)
    one = png(os.path.join(d, "one.png"), frame(96, 54, (0, 0, 48, 54)))
    two = png(os.path.join(d, "two.png"), frame(96, 54, (0, 0, 96, 54)))
    with open(one, "rb") as f:
        head = f.read()[:40]
    broken = os.path.join(d, "three.png")
    with open(broken, "wb") as f:
        f.write(head)                           # a PNG signature and the start of a header, nothing else
    e = await no(srv, "import_result", {"kind": "layer_split", "paths": [one, two, broken]})
    assert e.type in ("KindMismatch", "UnsupportedType") and e.content()["outcome"] == "not_started" and e.content()["stage"] == "probe_file"
    assert b.ran == [] and [j["tool"] for j in b.pins] == ["scenario_status"]


# ---- the comp of a call ------------------------------------------------------------------------------------------------
@aio
async def test_a_call_with_no_comp_named_and_none_active_stops_at_its_first_read(world, tmp_path):
    srv, b = on(world)
    b.handlers["scenario_status"] = lambda a, j: {"active_comp": None, "project": {"path": None, "token": TOKEN}}
    f = png(os.path.join(real(tmp_path), "a.png"), frame(96, 54, (0, 0, 96, 54)))
    plate, _ = plate_file(real(tmp_path))
    for name, args in (("import_result", {"kind": "image", "path": f}), ("swap_placeholder", {"layer_id": 7, "path": f}),
                       ("fit_model", {"layer_id": 7}), ("add_environment_light", dict(LIGHT_ARGS, plate_path=plate))):
        b.ran.clear()
        e = await no(srv, name, args, "NoActiveComp")
        assert e.content()["outcome"] == "not_started" and e.content()["changed"] is False, name
        assert [j["tool"] for j in b.ran] == ["scenario_status"], name
    assert os.listdir(world.mb.dir("imports")) == []


@aio
async def test_the_comp_active_at_the_first_read_is_the_comp_of_every_later_job(world, tmp_path):
    """The person opens another comp while the server reads the file; the change still goes to the comp the call
    started on."""
    srv, b = on(world)
    f = png(os.path.join(real(tmp_path), "a.png"), frame(96, 54, (0, 0, 96, 54)))
    active = {"id": 3}
    b.handlers["scenario_status"] = lambda a, j: {"active_comp": {"id": active["id"], "name": "Main", "focused": True}, "project": {"path": None, "token": TOKEN}}
    read = probe.probe

    def slow(path, kind, **kw):
        active["id"] = 9                        # the person opens another comp during the probe
        return read(path, kind, **kw)
    b.handlers["import_result"] = lambda a, j: dict(BASE)
    b.env_extra["import_result"] = DONE
    import unittest.mock
    with unittest.mock.patch.object(probe, "probe", slow):
        await ok(srv, "import_result", {"kind": "image", "path": f})
    assert active["id"] == 9 and [j["tool"] for j in b.ran] == ["scenario_status", "import_result"]
    assert b.ran[1]["args"]["comp_id"] == 3


# ---- what a step before the change could not put back -------------------------------------------------------------------
@aio
async def test_a_probe_that_left_something_stops_the_call_before_the_change(world):
    srv, b = on(world)
    left = "A copy of comp Main (Scenario fit probe) stays in the project."
    b.handlers["fit_probe"] = fit_probe(expected_x=46.0)
    b.env_extra["fit_probe"] = {"stayed": [left]}
    b.handlers["fit_model"] = lambda a, j: dict(BASE)
    e = await no(srv, "fit_model", {"layer_id": 7}, "NotRestored")
    c = e.content()
    assert c["outcome"] == "partial" and c["changed"] is True and c["stayed"] == [left] and c["started"] is False
    # the probe's answer names no step (the fake answers a probe as the bridge does): the server invents none. What the
    # server does with a probe answer that names one is in test_round3.py
    assert "undo_name" not in c
    assert [j["tool"] for j in b.ran] == ["fit_probe"], "the changing job was not written"
    # a failure of a server step after such a probe says what stays too: nothing is rolled back by saying not_started
    b.ran.clear()
    b.handlers["fit_probe"] = fit_probe(box=None)
    e = await no(srv, "fit_model", {"layer_id": 7}, "EmptyFootprint")
    assert e.content()["outcome"] == "partial" and e.content()["changed"] is True and e.content()["stayed"] == [left]


@aio
async def test_a_capture_that_left_something_stops_the_environment_light_and_keeps_no_map(world):
    srv, b = on(world)
    left = "Layer 5 stays hidden."
    b.handlers["export_frames"] = plate_capture()
    b.env_extra["export_frames"] = {"undo_name": "Scenario agent: Capture", "stayed": [left]}
    b.handlers["add_environment_light"] = lambda a, j: dict(LIGHT)
    e = await no(srv, "add_environment_light", dict(LIGHT_ARGS, comp_id=3, plate_layer_id=9, frame=4), "NotRestored")
    assert e.content()["outcome"] == "partial" and e.content()["stayed"] == [left]
    assert len(b.pins) == 1 and [j["tool"] for j in b.ran] == ["export_frames"] and os.listdir(world.mb.dir("imports")) == []


@aio
async def test_the_map_stays_when_the_end_of_the_change_is_not_known(world, tmp_path):
    srv, b = on(world)
    plate, _ = plate_file(real(tmp_path))
    seen = {}

    def handler(a, j):
        seen["path"] = a["map_path"]
        raise BridgeError("Internal", "after a write", outcome="partial", changed=True)
    b.handlers["add_environment_light"] = handler
    e = await no(srv, "add_environment_light", dict(LIGHT_ARGS, plate_path=plate), "Internal")
    assert e.content()["outcome"] == "partial" and os.path.isfile(seen["path"]) and "was kept" in e.message


# ---- the probe ---------------------------------------------------------------------------------------------------------
def refused_with(type, fn, *a, **kw):
    from scenario_after_effects.errors import ToolError
    with pytest.raises(ToolError) as e:
        fn(*a, **kw)
    assert e.value.type == type, e.value.text()
    return e.value


def test_the_name_of_a_file_must_end_as_its_kind_does(tmp_path):
    from test_probe import GLB_DOC, make_glb, rgba_png
    def named(name):
        """A real PNG under any name."""
        with open(rgba_png(tmp_path / "source.png"), "rb") as f:
            data = f.read()
        (tmp_path / name).write_bytes(data)
        return str(tmp_path / name)
    for ext in catalog.NEVER_IMPORTED:
        p = named("a." + ext)
        for kind in ("image", "depth", "video", "audio", "hdri", "model3d"):
            e = refused_with("KindMismatch", probe.probe, p, kind)
            assert "never imported" in e.message
    p = named("picture.mp4")                             # a PNG named as a clip
    refused_with("KindMismatch", probe.probe, p, "image")
    p = named("noext")
    assert "no extension" in refused_with("KindMismatch", probe.probe, p, "image").message
    glb = make_glb(tmp_path / "model.gltf", GLB_DOC)     # a GLB named .gltf: After Effects would open it as text glTF
    refused_with("NotAModel", probe.probe, glb, "model3d")
    # upper case is the same ending
    assert probe.probe(named("B.PNG"), "image")["format"] == "png"
    # a name of control characters is never echoed whole
    odd = named("a." + "x" * 40)
    assert len(refused_with("KindMismatch", probe.probe, odd, "image").message) < 200


def test_a_glb_whose_json_repeats_a_key_is_not_a_model(tmp_path):
    """Two readers may keep different values of a repeated key: the server would check one document and After Effects open
    another."""
    from test_probe import GLB_DOC
    import struct

    def glb(name, text):
        body = text.encode() + b" " * (-len(text.encode()) % 4)
        data = struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(body) + 8 + 8) + struct.pack("<I4s", len(body), b"JSON") + body \
            + struct.pack("<I4s", 8, b"BIN\x00") + b"\x00" * 8
        p = tmp_path / name
        p.write_bytes(data)
        return str(p)
    # two values of "buffers", each one valid alone (no uri): only the repeated key can refuse it
    text = json.dumps(GLB_DOC)[:-1] + ', "buffers": [{"byteLength": 16}]}'
    e = refused_with("NotAModel", probe.probe, glb("twice.glb", text), "model3d")
    assert "same key twice" in e.message
    assert probe.probe(glb("once.glb", json.dumps(GLB_DOC)), "model3d")["meshes"] == 2


def _movie(path, moov_children):
    import struct

    def atom(kind, body=b""):
        return struct.pack(">I4s", 8 + len(body), kind) + body
    data = atom(b"ftyp", b"qt  " + b"\x00" * 8) + atom(b"moov", b"".join(atom(k, b"\x00" * 16) for k in moov_children)) + atom(b"mdat", b"\x00" * 32)
    with open(path, "wb") as f:
        f.write(data)
    return str(path)


@pytest.mark.parametrize("child, said", [(b"cmov", "compressed"), (b"rmra", "reference movie")])
def test_a_movie_whose_header_cannot_be_checked_is_refused_before_ffmpeg(tmp_path, monkeypatch, child, said):
    """QA 12 (cmov) and Security (rmra): a compressed movie header hides its data references, a reference movie names other
    movies to play in its place. Neither reaches ffmpeg."""
    monkeypatch.setattr(probe.subprocess, "run", lambda *a, **k: (_ for _ in ()).throw(AssertionError("ffmpeg was run")))
    p = _movie(tmp_path / "clip.mov", [b"mvhd", child])
    for kind in ("video", "audio"):
        assert said in refused_with("KindMismatch", probe.probe, p, kind).message


@pytest.mark.parametrize("top, lift", [(251, False), (252, True), (253, True), (254, False), (255, False)])
def test_the_alpha_lift_is_asked_only_where_it_was_measured(tmp_path, top, lift):
    from test_probe import rgba_png
    out = probe.probe(rgba_png(tmp_path / "a.png", top=top), "image")
    assert out["top_alpha"] == top and out["alpha_lift"] is lift
    assert probe.ALPHA_LIFT_TOPS == (252, 253)


@aio
async def test_an_image_too_large_for_its_alpha_to_be_read_is_imported_as_it_is_and_said(world, tmp_path, monkeypatch):
    srv, b = on(world)
    monkeypatch.setattr(probe, "ALPHA_MAX_PIXELS", 96 * 54 - 1)
    d = real(tmp_path)
    f = png(os.path.join(d, "a.png"), frame(96, 54, (0, 0, 96, 54), alpha=253 / 255))
    facts = probe.probe(f, "image")
    assert facts["alpha_not_read"] is True and facts["alpha_lift"] is False and facts["top_alpha"] is None
    b.handlers["import_result"] = lambda a, j: dict(BASE)
    b.env_extra["import_result"] = DONE
    out = await ok(srv, "import_result", {"kind": "image", "path": f})
    assert [w["code"] for w in out["warnings"]] == ["alpha_not_read"] and b.ran[-1]["args"]["alpha_lift"] == [False]
    # the layers of a split: the uncovered area is not computed above the cap, and the result does not claim one
    front = png(os.path.join(d, "front.png"), frame(96, 54, (0, 0, 48, 54)))
    back = png(os.path.join(d, "back.png"), frame(96, 54, (0, 0, 96, 54)))
    assert probe.uncovered_fraction([front, back]) is None
    out = await ok(srv, "import_result", {"kind": "layer_split", "paths": [front, back]})
    assert out.get("uncovered_fraction") is None and "uncovered_area" not in [w["code"] for w in out["warnings"]]


def test_the_caps_on_what_the_server_decodes():
    from scenario_after_effects import media
    assert media.DECODE_MAX_PIXELS == 36_000_000 and media.MAX_PIXELS == 268_000_000
    assert tools_change.GATE_VIEW_MAX_PIXELS == 4096 * 4096 and probe.ALPHA_MAX_PIXELS == 8192 * 8192


# ---- check_integration -------------------------------------------------------------------------------------------------
def test_what_a_capture_cannot_support_is_skipped():
    q = [{"code": "quantized_capture"}]
    names = lambda rows: sorted(r["name"] for r in rows)            # noqa: E731
    assert names(tools_change._forced_skips([])) == []
    assert names(tools_change._forced_skips(q)) == sorted(gates.READS_DARKS)
    # S6: without a shadow view the shadow is derived from the darks, which a quantized capture cannot give
    no_view = tools_change._forced_skips(q, has_shadow_view=False)
    assert names(no_view) == sorted(set(gates.READS_DARKS) | set(gates.READS_DERIVED_SHADOW)) == sorted(gates.GATES)
    assert names(tools_change._forced_skips([{"code": "linear_8bit_capture"}], False)) == sorted(gates.GATES)
    # S9: not sRGB
    ocio = tools_change._forced_skips([{"code": "non_srgb_capture"}])
    assert names(ocio) == sorted(set(gates.READS_COLOUR) | set(gates.READS_RATIOS))
    for row in no_view + ocio:
        assert not row["reason"].startswith(gates.NOT_GATED), "a gate the capture cannot support is not measured, not set aside"


def test_the_three_verdicts():
    passed, failed = {"name": "hue", "pass": True}, {"name": "light", "pass": False}
    not_measured = {"name": "density", "reason": "The capture cannot be read in the darks (quantized_capture)."}
    set_aside = {"name": "length", "reason": gates.NOT_GATED + "no_shadow"}
    assert gates.verdict_of([passed], []) == "pass"
    assert gates.verdict_of([passed], [set_aside]) == "pass"
    assert gates.verdict_of([passed], [not_measured]) == "incomplete"
    assert gates.verdict_of([], [set_aside]) == "incomplete", "no gate ran"
    assert gates.verdict_of([passed, failed], [not_measured]) == "fail"
    frame_of = lambda v: {"verdict": v, "skipped": [not_measured] if v == "incomplete" else []}     # noqa: E731
    r = tools_change._result
    assert r([frame_of("pass"), frame_of("pass")], False, [], False, "d", None)["verdict"] == "pass"
    assert r([frame_of("pass"), frame_of("incomplete")], False, [], False, "d", None)["verdict"] == "incomplete"
    assert r([frame_of("fail"), frame_of("incomplete")], True, [], False, "d", None)["verdict"] == "fail"
    assert r([frame_of("pass")], True, [], False, "d", None)["verdict"] == "incomplete", "fewer frames judged than asked"
    assert r([], False, [], False, "d", None)["verdict"] == "incomplete"
    out = r([frame_of("incomplete")], False, [], False, "d", None)
    assert [w["code"] for w in out["warnings"]] == ["gates_not_measured"] and "density" in out["warnings"][0]["message"]
    said = catalog.BY_NAME["check_integration"]["output"]["verdict"]
    assert all(v in said for v in ("pass", "fail", "incomplete"))


def test_a_shadow_view_with_nothing_in_it_skips_its_gates():
    from test_gates import scene
    views, opts = scene()
    views = dict(views, shadow=np.zeros_like(views["shadow"]))
    out = gates.judge(views, opts)
    skipped = {s["name"] for s in out["skipped"]}
    assert {"length", "softness"} <= skipped and out["verdict"] != "pass"


@aio
async def test_views_given_as_files_are_capped_and_a_deadline_in_the_gates_is_an_answer(world, tmp_path, monkeypatch):
    srv, b = on(world)
    srv.engine.t.answer_s = 60
    files, opts = view_files(os.path.join(real(tmp_path), "src"))
    args = dict(opts, views=[{k: files[k] for k in ("composite", "plate", "element", "shadow")}])
    # the time for the gates is over before the first frame: the call answers, with nothing judged and no pass
    monkeypatch.setattr(catalog, "GATES_LIMIT_S", 0)
    out = await ok(srv, "check_integration", args)
    assert out["incomplete"] is True and out["frames"] == [] and out["verdict"] == "incomplete"
    assert [w["code"] for w in out["warnings"]] == ["gates_incomplete"]
    monkeypatch.undo()
    # a view over the size the server holds five of at once
    monkeypatch.setattr(tools_change, "GATE_VIEW_MAX_PIXELS", 100)
    e = await no(srv, "check_integration", args, "TooLarge")
    assert e.content()["outcome"] == "not_started" and b.ran == []


# ---- the panel's encode command -----------------------------------------------------------------------------------------
def test_encode_reduces_a_frame_and_never_leaves_half_a_file(tmp_path):
    from scenario_after_effects import media
    d = real(tmp_path)
    home = os.path.join(d, "home")
    os.makedirs(home)
    src = png(os.path.join(d, "capture.png"), frame(960, 540, (0, 0, 960, 540), rgb=(0.5, 0.25, 0.125)))
    state = ["--bpc", "8", "--linear", "0", "--engine", "adobe", "--working-space", "", "--quantized", "0"]
    dst = os.path.join(d, "small.png")
    code, out, err = one_shot(home, "encode", *state, "--max-side", "320", src, dst)
    assert code == 0 and out["reduced"] is True and (out["width"], out["height"]) == (320, 180)
    info, rgba = media.png_info(dst), media.read_rgba(dst)
    assert (info["width"], info["height"]) == (320, 180) and abs(float(rgba[90, 160, 0]) - 0.5) < 0.01 and abs(float(rgba[90, 160, 2]) - 0.125) < 0.01
    # a frame already under the side is not touched
    code, out, err = one_shot(home, "encode", *state, "--max-side", "2048", src, os.path.join(d, "same.png"))
    assert code == 0 and out["reduced"] is False and out["width"] == 960
    # the file is there whole or not at all: a name that exists is never replaced, and no part file stays
    code, out, err = one_shot(home, "encode", *state, "--max-side", "320", src, dst)
    assert code == 1 and out["error"]["type"] == "FileExists"
    for bad in ("63", "16385", "0", "-1", "abc", "320.5"):
        code, out, err = one_shot(home, "encode", *state, "--max-side", bad, src, os.path.join(d, "bad.png"))
        assert code != 0, bad
    assert sorted(os.listdir(d)) == ["capture.png", "home", "same.png", "small.png"]
    assert stat.S_IMODE(os.stat(dst).st_mode) & 0o022 == 0


# ---- the two halves agree ------------------------------------------------------------------------------------------------
def _js_list(text, name):
    m = re.search(r"var %s = \[([^\]]*)\]" % re.escape(name), text)
    assert m, name
    return re.findall(r'"([^"]+)"', m.group(1))


def test_the_bridge_and_the_server_hold_the_same_lists_of_files():
    with open(os.path.join(HOST_SRC, "20_core.jsx"), encoding="utf-8") as f:
        text = f.read()
    assert _js_list(text, "NEVER") == catalog.NEVER_IMPORTED
    block = text[text.index("var KIND_FILES = {"):]
    img = re.search(r"var IMG = \{ ext: \[([^\]]*)\]", text)
    image_ext = re.findall(r'"([^"]+)"', img.group(1))
    for kind, wanted in catalog.FILE_EXTENSIONS.items():
        if kind in ("image", "depth", "layer_split"):
            assert re.search(r"\b%s: IMG\b" % kind, block), kind
            assert image_ext == wanted, kind
            continue
        m = re.search(r"\b%s: \{ ext: \[([^\]]*)\]" % kind, block)
        assert m, kind
        assert re.findall(r'"([^"]+)"', m.group(1)) == wanted, kind


def test_every_error_the_bridge_raises_is_a_known_type():
    with open(os.path.join(HOST_SRC, "..", "..", "shared", "errors.json"), encoding="utf-8") as f:
        types = json.load(f)["types"]
    known = set(types) if isinstance(types, dict) else {t["type"] for t in types}
    raised = set()
    for name in sorted(os.listdir(HOST_SRC)):
        if name.endswith(".jsx"):
            with open(os.path.join(HOST_SRC, name), encoding="utf-8") as f:
                raised |= set(re.findall(r'SCN\.fail\("([A-Za-z]+)"', f.read()))
    assert raised and raised <= known | {"Expired", "BadJson"}, sorted(raised - known)


def test_a_host_job_takes_what_its_public_tool_takes():
    """An argument the public schema accepts and the server passes on as it is must be accepted by the bridge with the same
    limits: same schema object on both sides, not a copy that can drift."""
    passed_on = {"import_result": "import_result", "swap_placeholder": "swap_placeholder", "tag_layer": "tag_layer",
                 "read_tags": "read_tags", "scenario_status": "scenario_status"}
    for host, public in passed_on.items():
        theirs = catalog.HOST[host]["inputSchema"]["properties"]
        for name, schema in catalog.STRICT_INPUT[public]["properties"].items():
            assert theirs.get(name) == schema, "%s.%s" % (host, name)
    for name, schema in catalog.STRICT_INPUT["fit_model"]["properties"].items():
        if name != "recenter":                  # the server's own: it decides the probe
            assert catalog.HOST["fit_model"]["inputSchema"]["properties"][name] == schema, name
            assert catalog.HOST["fit_probe"]["inputSchema"]["properties"][name] == schema, name
    for host, public, names in (("add_environment_light", "add_environment_light", ("comp_id", "comp_name", "sun", "intensity", "add_sun")),
                                ("capture_views", "check_integration", ("comp_id", "comp_name", "frames", "element_layer_ids", "plate_layer_ids",
                                                                        "shadow_layer_ids", "neutral_comp_id")),
                                ("export_frames", "export_frames", ("comp_id", "comp_name", "frames", "spread", "layer_ids", "layer_names"))):
        for name in names:
            if name in catalog.STRICT_INPUT[public]["properties"]:
                assert catalog.HOST[host]["inputSchema"]["properties"][name] == catalog.STRICT_INPUT[public]["properties"][name], (host, name)
    # the files' facts go with every job that imports a file
    for host in ("import_result", "swap_placeholder", "add_environment_light"):
        assert catalog.HOST[host]["inputSchema"]["properties"]["checked"]["items"]["required"] == ["bytes", "modified_ms"]


@aio
async def test_what_the_server_sends_is_what_the_bridge_schema_takes(world, tmp_path):
    """The fake bridge of these tests refuses a job the host schema refuses (conftest): one call of each changing tool, and
    nothing was refused."""
    srv, b = on(world)
    d = real(tmp_path)
    f = png(os.path.join(d, "a.png"), frame(96, 54, (0, 0, 96, 54)))
    plate, _ = plate_file(d)
    b.handlers["import_result"] = lambda a, j: dict(BASE)
    b.handlers["swap_placeholder"] = lambda a, j: dict(BASE)
    b.handlers["tag_layer"] = lambda a, j: dict(BASE)
    b.handlers["fit_probe"] = fit_probe(expected_x=46.0)
    b.handlers["fit_model"] = lambda a, j: dict(BASE)
    b.handlers["add_environment_light"] = lambda a, j: dict(LIGHT)
    for t in ("import_result", "swap_placeholder", "tag_layer", "fit_model", "add_environment_light"):
        b.env_extra[t] = DONE
    await ok(srv, "import_result", {"kind": "image", "path": f, "fit": "cover", "provenance": {"asset_id": "asset_1"}})
    await ok(srv, "swap_placeholder", {"layer_id": 7, "path": f, "loop": True})
    await ok(srv, "tag_layer", {"layer_id": 7, "provenance": {"job_id": "job_1"}})
    await ok(srv, "fit_model", {"layer_id": 7, "height_fraction": 0.4, "x": 920})
    await ok(srv, "add_environment_light", dict(LIGHT_ARGS, plate_path=plate, add_sun={"intensity": 300}))
    assert b.check_schema is True and b.refused_by_schema == []
    assert {j["tool"] for j in b.ran} == {"import_result", "swap_placeholder", "tag_layer", "fit_probe", "fit_model", "add_environment_light"}
    assert all("checked" in j["args"] for j in b.ran if j["tool"] in ("import_result", "swap_placeholder", "add_environment_light"))
    assert sent(b.ran[0])["comp_id"] == 3
