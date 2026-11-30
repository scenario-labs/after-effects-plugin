"""The changing tools of M2 through the server's own entry (SPEC 3.1, 3.2), against the fake bridge: "tested offline".

The fake bridge answers what a handler returns: it is not After Effects. What these tests support is the server's side:
the order of the checks, what is sent to the bridge, what the server measures itself, and what a result or an error says.
"""
import json
import os
import time

import cv2
import numpy as np
import pytest

from conftest import TOKEN, BridgeError, aio
from scenario_after_effects import catalog, probe, tools_change

PROV = {"asset_id": "asset_abc123", "job_id": "job_1", "model_name": "Model X"}
BASE = {"comp_id": 3, "layer_ids": [7], "names": ["Layer"], "item_ids": [], "files_written": [], "changes": ["done"], "warnings": []}
DONE = {"changed": True, "undo_name": "Scenario agent: Action"}


async def ok(srv, name, args=None):
    result, error = await srv.call(name, args or {}, "pytest")
    assert error is None, error.text()
    return result


async def no(srv, name, args=None, type=None):
    result, error = await srv.call(name, args or {}, "pytest")
    assert result is None and error is not None
    if type:
        assert error.type == type, error.text()
    assert "\n" not in error.text() and error.text().startswith(error.type + ": ")
    # every error a tool answers in these tests is one its documentation lists
    assert error.type in catalog.BY_NAME[name]["errors"], "%s answered %s, which its error list does not name" % (name, error.type)
    return error


def sent(job):
    """The arguments of a job without `checked`, after a look at its form: one {bytes, modified_ms} per file, as the host
    schema wants them (test_the_server_sends_what_it_read_of_each_file compares the values with the files)."""
    args = dict(job["args"])
    assert args.pop("project_token") == TOKEN, "every job of a changing call names the project the call started on"
    for c in args.pop("checked", []):
        assert set(c) <= {"bytes", "modified_ms", "frames"} and isinstance(c["bytes"], int) and isinstance(c["modified_ms"], int)
    return args


def on(world, **kw):
    """A server and a bridge with the switch on."""
    srv, b = world.server(answer_s=5, **kw), world.bridge()
    b.switches["agents_may_modify"] = True
    b.check_schema = True
    b.beat()
    return srv, b


def png(path, rgba, depth=8):
    """Write float RGBA (H x W x 4, 0..1) as a PNG."""
    scale = 65535 if depth == 16 else 255
    a = (np.clip(np.asarray(rgba, dtype=np.float64), 0, 1) * scale + 0.5).astype(np.uint16 if depth == 16 else np.uint8)
    done, data = cv2.imencode(".png", a[:, :, [2, 1, 0, 3]])
    assert done
    with open(path, "wb") as f:
        f.write(data.tobytes())
    return path


def frame(w=96, h=54, box=None, rgb=(0.5, 0.5, 0.5), alpha=1.0):
    """A transparent frame with one box [x, y, w, h] of colour."""
    img = np.zeros((h, w, 4), dtype=np.float32)
    if box:
        x, y, bw, bh = box
        img[y:y + bh, x:x + bw, :3] = rgb
        img[y:y + bh, x:x + bw, 3] = alpha
    return img


# ---- what every changing tool shares
CASES = {
    "tag_layer": {"layer_id": 7, "provenance": PROV},
    "fit_model": {"layer_id": 7},
    "swap_placeholder": {"layer_id": 7, "item_id": 4},
    "import_result": {"kind": "image", "path": "/nowhere/a.png"},
    "add_environment_light": {"plate_path": "/nowhere/p.png", "sun": {"az": 0, "el": 10}, "lit": [0.3, 0.2, 0.1], "shadow": [0.1, 0.1, 0.1]},
}


@aio
async def test_every_m2_tool_is_in_the_build(world):
    assert set(tools_change.TOOLS) == {"tag_layer", "import_result", "swap_placeholder", "fit_model", "add_environment_light", "check_integration"}
    from scenario_after_effects import tools
    assert set(tools.TOOLS) | set(tools_change.TOOLS) == {t["name"] for t in catalog.TOOLS}


@pytest.mark.parametrize("name", sorted(CASES))
@aio
async def test_the_order_of_the_checks(world, name):
    srv = world.server()
    args = CASES[name]
    # arguments first, with nothing running
    await no(srv, name, dict(args, no_such_argument=1), "InvalidParameter")
    world.sys.after_effects = False
    await no(srv, name, args, "NotRunning")
    world.sys.after_effects = True
    b = world.bridge()
    e = await no(srv, name, args, "SwitchOff")
    assert e.content()["outcome"] == "not_started" and e.content()["changed"] is False and b.ran == []
    # a path that is not absolute is refused before After Effects is asked anything
    for key in ("path", "plate_path"):
        if key in args:
            world.sys.after_effects = False
            await no(srv, name, dict(args, **{key: "relative/a.png"}), "PathNotAbsolute")
            world.sys.after_effects = True
    # the switch comes before the file
    b.switches["agents_may_modify"] = True
    b.beat()
    if name in ("import_result", "add_environment_light"):
        await no(srv, name, args, "FileNotFound")
        assert b.ran == [] and b.pins == [], "the file is looked at before After Effects is asked anything"
    assert world.ls("inbox") == []


@aio
async def test_a_held_after_effects_refuses_before_any_job(world):
    srv, b = on(world)
    b.hold()
    for name, args in CASES.items():
        e = await no(srv, name, args, "AfterEffectsBusy")
        assert e.content()["outcome"] == "not_started"
    assert world.ls("inbox") == [] and b.ran == []


# ---- tag_layer
@aio
async def test_tag_layer_sends_one_changing_job_and_reports_it(world):
    srv, b = on(world)
    b.handlers["tag_layer"] = lambda a, j: dict(BASE, tag={"asset_id": "asset_abc123"}, tagged_item_id=4, private="x")
    b.env_extra["tag_layer"] = DONE
    out = await ok(srv, "tag_layer", {"layer_id": 7, "provenance": PROV, "kind": "image"})
    # one read job first fixes the project and, as no comp was named, the comp; the changing job names both
    assert [j["tool"] for j in b.pins] == ["scenario_status"] and b.pins[0]["args"] == {}
    assert [j["tool"] for j in b.ran] == ["tag_layer"] and sent(b.ran[0]) == {"layer_id": 7, "provenance": PROV, "kind": "image", "comp_id": 3}
    assert out == {"outcome": "committed", "changed": True, "undo_name": "Scenario agent: Action", "comp_id": 3, "layer_ids": [7],
                   "names": ["Layer"], "item_ids": [], "files_written": [], "changes": ["done"], "warnings": [], "tag": {"asset_id": "asset_abc123"}}


@aio
async def test_tag_layer_identical_tag_and_partial_and_failure(world):
    srv, b = on(world)
    b.handlers["tag_layer"] = lambda a, j: dict(BASE, changes=[], tag={"asset_id": "asset_abc123"})
    b.env_extra["tag_layer"] = {"changed": False, "undo_name": None}
    out = await ok(srv, "tag_layer", {"layer_id": 7, "provenance": PROV})
    assert out["changed"] is False and out["undo_name"] is None and out["outcome"] == "committed"
    b.env_extra["tag_layer"] = {"changed": True, "outcome": "partial", "undo_name": None, "stayed": ["the comment of layer 7"]}
    out = await ok(srv, "tag_layer", {"layer_id": 7, "provenance": PROV})
    assert out["outcome"] == "partial" and out["warnings"] == [{"code": "not_restored", "message": "the comment of layer 7"}]

    def full(a, j):
        raise BridgeError("CommentFull", "no room", outcome="rolled_back", changed=False, undo_name=None)
    b.handlers["tag_layer"] = full
    e = await no(srv, "tag_layer", {"layer_id": 7, "provenance": PROV}, "CommentFull")
    assert e.content()["outcome"] == "rolled_back" and e.content()["changed"] is False and e.content()["started"] is True


@aio
async def test_provenance_is_checked_before_any_job(world):
    srv, b = on(world)
    deep = {"asset_id": "a"}
    cur = deep
    for _ in range(9):
        cur["parameters"] = {}
        cur = cur["parameters"]
    cases = [{"model_name": "no ids"}, deep, {"asset_id": "a", "parameters": {"blob": "x" * 9000}}]
    for p in cases:
        for name, args in (("tag_layer", {"layer_id": 7, "provenance": p}), ("swap_placeholder", {"layer_id": 7, "item_id": 4, "provenance": p}),
                           ("import_result", {"kind": "image", "path": "/nowhere/a.png", "provenance": p})):
            e = await no(srv, name, args, "InvalidParameter")
            assert e.content()["outcome"] == "not_started"
    assert b.ran == [] and world.ls("inbox") == []
    # the limit itself passes: 8 levels, and close to 8 KB
    fine = {"asset_id": "a", "parameters": {"a": {"b": {"c": {"d": {"e": {"f": 1}}}}}, "blob": "x" * 7000}}
    b.handlers["tag_layer"] = lambda a, j: dict(BASE)
    await ok(srv, "tag_layer", {"layer_id": 7, "provenance": fine})


# ---- fit_model
def fit_probe(box=(40, 20, 16, 24), expected_x=48.0, floor_y=44.0, camera=False, size=(96, 54), comp=(1920, 1080), write=True, where=None):
    def handler(args, job):
        path = os.path.join(where or args["dir"], "probe.png")
        if write:
            png(path, frame(size[0], size[1], box))
        return {"comp_id": 3, "layer_id": 7, "fingerprint": "fp-1", "frame": 0, "has_camera": camera, "comp_width": comp[0], "comp_height": comp[1],
                "expected": {"x": expected_x * comp[0] / size[0], "floor_y": floor_y * comp[1] / size[1], "z": 0, "scale": 100, "width_px": 300, "height_px": 500},
                "warm_up_ms": 800, "path": path, "capture": {}}
    return handler


FIT_DONE = dict(BASE, scale=212.5, width_px=310, height_px=540, recentered=True)


@aio
async def test_fit_model_measures_the_matte_and_corrects_x_only(world):
    srv, b = on(world)
    # the visible object: columns 40 to 55 (center 48), rows 20 to 43 (bottom 44), in a 96 x 54 probe of a 1920 x 1080 comp;
    # the fit put the footprint's base at x 46 (probe pixels), floor at 44: the object sits 2 probe pixels = 40 comp px right
    b.handlers["fit_probe"] = fit_probe(expected_x=46.0)
    b.handlers["fit_model"] = lambda a, j: dict(FIT_DONE)
    b.env_extra["fit_model"] = DONE
    out = await ok(srv, "fit_model", {"layer_id": 7, "height_fraction": 0.4, "x": 920})
    probe, change = b.ran
    # no comp was named: one read job first says which comp is active, and the probe and the change both name it
    assert [j["tool"] for j in b.pins] == ["scenario_status"] and b.pins[0]["args"] == {}
    assert probe["tool"] == "fit_probe" and sent(probe) == {"comp_id": 3, "layer_id": 7, "height_fraction": 0.4, "x": 920,
                                                            "dir": world.mb.work(b.pins[0]["id"])}
    assert change["tool"] == "fit_model" and sent(change) == {"comp_id": 3, "layer_id": 7, "height_fraction": 0.4, "x": 920,
                                                              "fingerprint": "fp-1", "offset": [-40.0, 0]}
    assert out["recentered"] is True and out["recenter_offset_px"] == [40.0, 0.0] and out["warm_up_ms"] == 800
    assert out["scale"] == 212.5 and out["outcome"] == "committed" and out["undo_name"] == "Scenario agent: Action"
    assert any("-40.0 px" in c for c in out["changes"]) and out["warnings"] == []
    rec = world.record(b.pins[0]["id"])
    assert rec["jobs"] == [b.pins[0]["id"], probe["id"], change["id"]] and rec["changing_written"] is True


@aio
async def test_fit_model_reports_and_does_not_apply_with_a_camera_or_depth(world):
    srv, b = on(world)
    b.handlers["fit_model"] = lambda a, j: dict(FIT_DONE, recentered=False)
    b.env_extra["fit_model"] = DONE
    for probe, extra in ((fit_probe(expected_x=46.0, camera=True), {}), (fit_probe(expected_x=46.0), {"z": 200})):
        b.ran.clear()
        b.handlers["fit_probe"] = probe
        out = await ok(srv, "fit_model", dict({"layer_id": 7}, **extra))
        assert "offset" not in b.ran[1]["args"] and b.ran[1]["args"]["fingerprint"] == "fp-1"
        assert out["recentered"] is False and out["recenter_offset_px"] == [40.0, 0.0]
        assert [w["code"] for w in out["warnings"]] == ["camera_recenter_not_applied"]


@aio
async def test_fit_model_without_recenter_is_one_job(world):
    srv, b = on(world)
    b.handlers["fit_model"] = lambda a, j: dict(FIT_DONE, recentered=False)
    b.env_extra["fit_model"] = DONE
    out = await ok(srv, "fit_model", {"layer_id": 7, "recenter": False, "rotate_y": 30})
    # one job changes; the read job before it fixes the project and the comp (Skeptic round 3, 4)
    assert [j["tool"] for j in b.pins] == ["scenario_status"]
    assert [j["tool"] for j in b.ran] == ["fit_model"] and sent(b.ran[0]) == {"layer_id": 7, "rotate_y": 30, "comp_id": 3}
    assert out["recentered"] is False and out["recenter_offset_px"] is None and out["warm_up_ms"] is None


@aio
async def test_fit_model_stops_before_the_change_when_the_probe_shows_nothing(world):
    srv, b = on(world)
    b.handlers["fit_probe"] = fit_probe(box=None)
    e = await no(srv, "fit_model", {"layer_id": 7}, "EmptyFootprint")
    assert e.content()["outcome"] == "not_started" and e.content()["changed"] is False and e.content()["stage"] == "measure"
    assert [j["tool"] for j in b.ran] == ["fit_probe"]
    # a frame that is half transparent everywhere is no object either (alpha above 50 % counts)
    b.handlers["fit_probe"] = lambda a, j: dict(fit_probe(write=False)(a, j), _=png(os.path.join(a["dir"], "probe.png"), frame(96, 54, (0, 0, 96, 54), alpha=0.4)))
    await no(srv, "fit_model", {"layer_id": 7}, "EmptyFootprint")


@aio
async def test_fit_model_reads_only_the_probe_frame_of_its_own_folder(world, tmp_path):
    srv, b = on(world)
    outside = str(tmp_path / "elsewhere")
    os.makedirs(outside)
    b.handlers["fit_probe"] = fit_probe(where=outside)
    e = await no(srv, "fit_model", {"layer_id": 7}, "Internal")
    assert e.content()["outcome"] == "not_started" and [j["tool"] for j in b.ran] == ["fit_probe"]

    def linked(args, job):
        real = png(os.path.join(outside, "real.png"), frame(96, 54, (40, 20, 16, 24)))
        out = fit_probe(write=False)(args, job)
        os.symlink(real, out["path"])
        return out
    b.handlers["fit_probe"] = linked
    await no(srv, "fit_model", {"layer_id": 7}, "Internal")

    def not_a_png(args, job):
        out = fit_probe(write=False)(args, job)
        with open(out["path"], "wb") as f:
            f.write(b"GIF89a" + b"\x00" * 64)
        return out
    b.handlers["fit_probe"] = not_a_png
    await no(srv, "fit_model", {"layer_id": 7}, "Internal")


@aio
async def test_fit_model_passes_on_what_the_bridge_refuses(world):
    srv, b = on(world)

    def classic(a, j):
        raise BridgeError("RendererNotAdvanced", "Composition Settings")
    b.handlers["fit_probe"] = classic
    e = await no(srv, "fit_model", {"layer_id": 7}, "RendererNotAdvanced")
    assert e.content()["outcome"] == "not_started" and e.content()["started"] is False
    b.handlers["fit_probe"] = fit_probe()

    def moved(a, j):
        raise BridgeError("TargetChanged", "moved", outcome="not_started", changed=False)
    b.handlers["fit_model"] = moved
    e = await no(srv, "fit_model", {"layer_id": 7}, "TargetChanged")
    assert e.content()["outcome"] == "not_started" and e.content()["changed"] is False


def test_matte_box():
    assert tools_change.matte_box(frame(96, 54)) is None
    box = tools_change.matte_box(frame(96, 54, (40, 20, 16, 24)))
    assert box == {"x": 40, "y": 20, "w": 16, "h": 24, "cx": 48.0, "bottom": 44}
    json.dumps(box)


# ---- import_result
IMPORTED = dict(BASE, item_ids=[12], placed=True, item={"id": 12, "name": "Scenario image", "width": 96, "height": 54}, tag={"asset_id": "asset_abc123"})


def imported(a, j):
    return dict(IMPORTED)


@aio
async def test_import_result_probes_first_and_sends_what_it_found(world, tmp_path):
    srv, b = on(world)
    b.handlers["import_result"] = imported
    b.env_extra["import_result"] = DONE
    real = os.path.realpath(str(tmp_path))
    f = png(os.path.join(real, "a.png"), frame(96, 54, (10, 10, 40, 30), alpha=253 / 255))
    out = await ok(srv, "import_result", {"kind": "image", "path": f, "provenance": PROV, "fit": "cover"})
    job = b.ran[0]
    assert [j["tool"] for j in b.pins] == ["scenario_status"], "the comp is fixed before the probe"
    assert job["tool"] == "import_result" and sent(job) == {"kind": "image", "path": f, "provenance": PROV, "fit": "cover", "alpha_lift": [True],
                                                             "comp_id": 3}
    st = os.stat(f)
    assert job["args"]["checked"] == [{"bytes": st.st_size, "modified_ms": st.st_mtime_ns // 1_000_000}]
    assert out["probe"] == {"format": "png", "width": 96, "height": 54, "bit_depth": 8, "has_alpha": True, "top_alpha": 253}
    assert out["placed"] is True and out["item"]["id"] == 12 and out["tag"] == {"asset_id": "asset_abc123"} and out["outcome"] == "committed"
    rec = world.record(b.pins[0]["id"])
    assert rec["state"] == "done" and rec["changing_written"] is True
    # a link to the file is followed by the path rule: the job gets the file's own path
    os.symlink(f, os.path.join(real, "alias.png"))
    b.ran.clear()
    await ok(srv, "import_result", {"kind": "depth", "path": os.path.join(real, "alias.png")})
    assert sent(b.ran[0]) == {"kind": "depth", "path": f, "comp_id": 3}
    # a comp named by the caller is the comp of every job: the read job fixes the project only
    b.ran.clear(), b.pins.clear()
    await ok(srv, "import_result", {"kind": "image", "path": f, "comp_name": "Shot 2"})
    assert len(b.pins) == 1 and sent(b.ran[0]) == {"kind": "image", "path": f, "comp_name": "Shot 2", "alpha_lift": [True]}
    # a caller that names the comp and the project needs no read job: the bridge checks the token it was given
    b.ran.clear(), b.pins.clear()
    await ok(srv, "import_result", {"kind": "image", "path": f, "comp_name": "Shot 2", "project_token": "1795000000000-7"})
    assert b.pins == [] and b.ran[0]["args"]["project_token"] == "1795000000000-7" and b.ran[0]["args"]["comp_name"] == "Shot 2"
    # a result that is not placed needs no comp: the project is fixed all the same
    b.ran.clear(), b.pins.clear()
    await ok(srv, "import_result", {"kind": "image", "path": f, "place": False})
    assert len(b.pins) == 1 and "comp_id" not in b.ran[0]["args"] and b.ran[0]["args"]["project_token"] == TOKEN


@aio
async def test_import_result_refuses_a_wrong_file_before_any_job_that_changes(world, tmp_path):
    srv, b = on(world)
    real = os.path.realpath(str(tmp_path))
    f = png(os.path.join(real, "a.png"), frame(96, 54, (10, 10, 40, 30)))
    with open(os.path.join(real, "list.mp4"), "w") as t:
        t.write("#EXTM3U\n" + f + "\n")
    with open(os.path.join(real, "text.glb"), "w") as t:
        t.write("not a model")
    for args, type in (({"kind": "video", "path": f}, "KindMismatch"), ({"kind": "audio", "path": f}, "KindMismatch"),
                       ({"kind": "model3d", "path": f}, "NotAModel"), ({"kind": "video", "path": os.path.join(real, "list.mp4")}, "KindMismatch"),
                       ({"kind": "model3d", "path": os.path.join(real, "text.glb")}, "NotAModel"),
                       ({"kind": "image", "path": os.path.join(real, "missing.png")}, "FileNotFound"),
                       ({"kind": "image", "path": real}, "FileNotFound")):
        e = await no(srv, "import_result", args, type)
        assert e.content()["outcome"] == "not_started" and e.content()["stage"] == "probe_file" and real not in e.message
    assert b.ran == [] and world.ls("inbox") == []
    # a file that is missing, or is not a file, is refused before After Effects is asked anything; a file of the wrong kind
    # is refused by the probe, after the one read job that fixes the comp
    assert len(b.pins) == 5 and all(j["tool"] == "scenario_status" for j in b.pins)


@aio
async def test_import_result_layer_split_checks_sizes_and_reports_the_uncovered_area(world, tmp_path):
    srv, b = on(world)
    b.handlers["import_result"] = imported
    b.env_extra["import_result"] = DONE
    real = os.path.realpath(str(tmp_path))
    front = png(os.path.join(real, "front.png"), frame(96, 54, (0, 0, 48, 54), alpha=253 / 255))
    back = png(os.path.join(real, "back.png"), frame(96, 54, (24, 0, 48, 54)))
    small = png(os.path.join(real, "small.png"), frame(48, 27, (0, 0, 48, 27)))
    plate = png(os.path.join(real, "plate.png"), frame(96, 54, (0, 0, 96, 54)))
    out = await ok(srv, "import_result", {"kind": "layer_split", "paths": [front, back]})
    assert sent(b.ran[0]) == {"kind": "layer_split", "paths": [front, back], "alpha_lift": [True, False], "comp_id": 3}
    assert len(b.ran[0]["args"]["checked"]) == 2
    assert out["uncovered_fraction"] == 0.25 and [w["code"] for w in out["warnings"]] == ["uncovered_area"]
    assert [p["top_alpha"] for p in out["probe"]] == [253, 255]
    b.ran.clear()
    out = await ok(srv, "import_result", {"kind": "layer_split", "paths": [front, back], "back_plate": plate})
    assert b.ran[0]["args"]["back_plate"] == plate and out["uncovered_fraction"] == 0.25 and out["warnings"] == []
    assert len(b.ran[0]["args"]["checked"]) == 3, "the two layers, then the back plate"
    b.ran.clear()
    await no(srv, "import_result", {"kind": "layer_split", "paths": [front, small]}, "SizeMismatch")
    await no(srv, "import_result", {"kind": "layer_split", "paths": [front, back], "back_plate": small}, "SizeMismatch")
    assert b.ran == []


@aio
async def test_a_layer_split_with_a_psd_whose_alpha_is_not_read_claims_no_uncovered_area(world, tmp_path):
    from pathlib import Path
    from test_probe import psd16
    srv, b = on(world)
    b.handlers["import_result"] = imported
    b.env_extra["import_result"] = DONE
    real = os.path.realpath(str(tmp_path))
    deep = psd16(Path(real) / "deep.psd", 96, 54)
    front = png(os.path.join(real, "front.png"), frame(96, 54, (0, 0, 48, 54)))
    out = await ok(srv, "import_result", {"kind": "layer_split", "paths": [deep, front]})
    assert "uncovered_fraction" not in out and [w["code"] for w in out["warnings"]] == ["alpha_not_read"]
    assert "PSD" in out["warnings"][0]["message"] and "million pixels" not in out["warnings"][0]["message"]


@aio
async def test_import_result_video_audio_model_and_hdri(world, tmp_path, monkeypatch):
    from scenario_after_effects import probe
    from test_probe import GLB_DOC, make_glb
    srv, b = on(world)
    b.handlers["import_result"] = imported
    b.env_extra["import_result"] = DONE
    real = os.path.realpath(str(tmp_path))
    facts = {"video": {"kind": "video", "format": "mp4", "bytes": 10, "width": 64, "height": 48, "fps": 24000 / 1001, "frames": 24,
                       "duration": 1.0, "pix_fmt": "yuv420p", "has_alpha": False, "codec": "h264"},
             "audio": {"kind": "audio", "format": "wav", "bytes": 10, "duration": 1.0, "sample_rate": 48000, "channels": 2,
                       "true_peak_db": -3.5, "codec": "pcm_s16le"}}
    real_probe = probe.probe
    monkeypatch.setattr(probe, "probe", lambda path, kind, sequence=False, cancelled=None:
                        dict(facts[kind], sequence=sequence) if kind in facts else real_probe(path, kind, sequence, cancelled))
    clip = png(os.path.join(real, "clip.mp4"), frame(8, 8))             # the probe is replaced for video and audio
    out = await ok(srv, "import_result", {"kind": "video", "path": clip, "fps": 24})
    assert sent(b.ran[-1]) == {"kind": "video", "path": clip, "fps": 24, "probed_fps": 24000 / 1001, "comp_id": 3} and out["probe"]["fps"] == 24000 / 1001
    await ok(srv, "import_result", {"kind": "video", "path": clip, "fps": 24, "sequence": True})
    assert "probed_fps" not in b.ran[-1]["args"] and b.ran[-1]["args"]["sequence"] is True
    assert b.ran[-1]["args"]["checked"][0]["frames"] == 24, "a sequence: the frames the server counted go with the file's facts"
    out = await ok(srv, "import_result", {"kind": "audio", "path": clip, "gain_db": 3})
    assert out["probe"]["true_peak_after_gain_db"] == -0.5 and [w["code"] for w in out["warnings"]] == ["audio_peak"]
    out = await ok(srv, "import_result", {"kind": "audio", "path": clip})
    assert out["probe"]["true_peak_after_gain_db"] == -3.5 and out["warnings"] == []
    glb = make_glb(os.path.join(real, "m.glb"), GLB_DOC)
    out = await ok(srv, "import_result", {"kind": "model3d", "path": glb, "model_fit": {"height_fraction": 0.4}})
    assert sent(b.ran[-1]) == {"kind": "model3d", "path": glb, "model_fit": {"height_fraction": 0.4}, "comp_id": 3}
    assert out["probe"]["meshes"] == 2 and out["probe"]["animations"] == 1
    sky = png(os.path.join(real, "sky.png"), frame(64, 32, (0, 0, 64, 32)))
    out = await ok(srv, "import_result", {"kind": "hdri", "path": sky})
    assert [w["code"] for w in out["warnings"]] == ["hdri_8bit"] and out["probe"]["eight_bit"] is True
    assert "comp_id" not in b.ran[-1]["args"], "an hdri is imported only: no comp"


@aio
async def test_import_result_passes_on_a_rolled_back_failure(world, tmp_path):
    srv, b = on(world)
    f = png(os.path.join(os.path.realpath(str(tmp_path)), "a.png"), frame(96, 54, (10, 10, 40, 30)))

    def failed(a, j):
        raise BridgeError("ImportFailed", "After Effects refused the file", outcome="rolled_back", changed=False)
    b.handlers["import_result"] = failed
    e = await no(srv, "import_result", {"kind": "image", "path": f}, "ImportFailed")
    assert e.content()["outcome"] == "rolled_back" and e.content()["started"] is True and e.content()["stage"] == "apply"


# ---- swap_placeholder
SWAPPED = dict(BASE, mode="fit_comp", fit_comp_id=31, scale=120.0, short_by_frames=0, looped=False, tag={"asset_id": "asset_abc123"})


@aio
async def test_swap_placeholder_reads_the_kind_from_the_file(world, tmp_path):
    from test_probe import GLB_DOC, make_glb
    srv, b = on(world)
    b.handlers["swap_placeholder"] = lambda a, j: dict(SWAPPED)
    b.env_extra["swap_placeholder"] = DONE
    real = os.path.realpath(str(tmp_path))
    f = png(os.path.join(real, "a.png"), frame(96, 54, (10, 10, 40, 30)))
    out = await ok(srv, "swap_placeholder", {"layer_id": 7, "path": f, "loop": True})
    assert sent(b.ran[0]) == {"layer_id": 7, "path": f, "loop": True, "kind": "image", "comp_id": 3} and len(b.pins) == 1
    assert len(b.ran[0]["args"]["checked"]) == 1
    assert out["mode"] == "fit_comp" and out["fit_comp_id"] == 31 and out["looped"] is False and out["outcome"] == "committed"
    b.ran.clear()
    await ok(srv, "swap_placeholder", {"layer_id": 7, "item_id": 4})
    assert sent(b.ran[0]) == {"layer_id": 7, "item_id": 4, "comp_id": 3} and len(b.pins) == 2, "an item already in the project needs no probe; the project and the comp are fixed all the same (Skeptic round 3, 4)"
    b.ran.clear()
    glb = make_glb(os.path.join(real, "m.glb"), GLB_DOC)
    await no(srv, "swap_placeholder", {"layer_id": 7, "path": glb}, "KindMismatch")
    await no(srv, "swap_placeholder", {"layer_id": 7, "path": f, "kind": "video"}, "KindMismatch")
    await no(srv, "swap_placeholder", {"layer_id": 7, "path": os.path.join(real, "none.png")}, "FileNotFound")
    assert b.ran == []


# ---- add_environment_light
SUN = {"az": -17.0, "el": 4.0}
LIT_BOX, SHADOW_BOX = [100, 200, 20, 20], [300, 250, 20, 20]
LIGHT = dict(BASE, layer_ids=[21, 22], names=["Scenario environment", "Scenario sun"], item_ids=[40], renderer_switched=True, light_id=21, sun_id=22)


def plate_file(folder, name="plate.png"):
    from test_envmap import synthetic_plate_8bit
    rgb = synthetic_plate_8bit()
    path = os.path.join(folder, name)
    done, data = cv2.imencode(os.path.splitext(name)[1], np.ascontiguousarray(rgb[:, :, ::-1]))
    assert done
    with open(path, "wb") as f:
        f.write(data.tobytes())
    return path, rgb


def status(project_path=None):
    return lambda a, j: {"active_comp": {"id": 3, "name": "Main", "focused": True}, "project": {"name": "p.aep" if project_path else None, "path": project_path, "token": TOKEN}}


@aio
async def test_add_environment_light_builds_the_map_from_a_file(world, tmp_path):
    from scenario_after_effects import envmap
    srv, b = on(world)
    real = os.path.realpath(str(tmp_path))
    plate, rgb = plate_file(real)
    b.handlers["scenario_status"] = status()
    b.handlers["add_environment_light"] = lambda a, j: dict(LIGHT, exists=os.path.isfile(a["map_path"]))
    b.env_extra["add_environment_light"] = DONE
    out = await ok(srv, "add_environment_light", {"comp_id": 3, "plate_path": plate, "sun": SUN, "plate_lit": LIT_BOX, "plate_shadow": SHADOW_BOX,
                                                  "tilt": 6.5, "width": 512, "add_sun": {"intensity": 300}})
    read, change = b.ran
    assert read["tool"] == "scenario_status" and change["tool"] == "add_environment_light"
    path = change["args"]["map_path"]
    assert sent(change) == {"comp_id": 3, "map_path": path, "sun": SUN, "add_sun": {"intensity": 300}}
    st = os.stat(path)
    assert change["args"]["checked"] == [{"bytes": st.st_size, "modified_ms": st.st_mtime_ns // 1_000_000}], "the map as the server wrote it"
    assert path == os.path.join(world.mb.dir("imports"), "environment_%s.hdr" % read["id"]) and out["map_path"] == path
    # the sky was not given: the default is used and the result says it is a starting point
    assert [w["code"] for w in out["warnings"]] == ["sky_target_default"]
    assert out["files_written"] == [path] and out["calibrated"] is False and out["light_id"] == 21 and out["sun_id"] == 22
    assert out["renderer_switched"] is True and out["outcome"] == "committed"
    env = envmap.read_hdr(path)
    assert env.shape == (256, 512, 3) and np.isfinite(env).all()
    m = out["measured"]
    lin = envmap.srgb_to_linear(rgb / 255.0)
    assert m["lit"] == pytest.approx(lin[200:220, 100:120].reshape(-1, 3).mean(0), abs=1e-4)
    assert m["shadow"] == pytest.approx(lin[250:270, 300:320].reshape(-1, 3).mean(0), abs=1e-4)
    assert m["sky_target"] == pytest.approx(np.array(m["shadow"]) / 0.627, rel=1e-3) and m["sky_target_from"] == "shadow" and m["reliable"] is True
    # given triplets instead of boxes, and a JPEG plate
    jpg, _ = plate_file(real, "plate.jpg")
    b.ran.clear()
    out = await ok(srv, "add_environment_light", {"plate_path": jpg, "sun": SUN, "lit": [0.3, 0.2, 0.15], "shadow": [0.15, 0.13, 0.13],
                                                  "sky_target": [0.23, 0.21, 0.21], "tilt": 6.5, "width": 512})
    assert out["measured"] == {"lit": [0.3, 0.2, 0.15], "shadow": [0.15, 0.13, 0.13], "sky_target": [0.23, 0.21, 0.21],
                               "sky_target_from": "given", "reliable": True}
    assert out["warnings"] == [] and [j["tool"] for j in b.ran] == ["scenario_status", "add_environment_light"]
    # no comp named: the comp active at the first read is the comp of the change
    assert b.ran[1]["args"]["comp_id"] == 3


@aio
async def test_add_environment_light_writes_beside_a_saved_project(world, tmp_path):
    srv, b = on(world)
    real = os.path.realpath(str(tmp_path))
    plate, _ = plate_file(real)
    os.makedirs(os.path.join(real, "show"))
    b.handlers["scenario_status"] = status(os.path.join(real, "show", "shot.aep"))
    b.handlers["add_environment_light"] = lambda a, j: dict(LIGHT)
    b.env_extra["add_environment_light"] = DONE
    args = {"plate_path": plate, "sun": SUN, "plate_lit": LIT_BOX, "plate_shadow": SHADOW_BOX, "tilt": 6.5, "width": 512}
    out = await ok(srv, "add_environment_light", args)
    folder = os.path.dirname(out["map_path"])
    assert os.path.dirname(folder) == os.path.join(real, "show", "Scenario", "environment_map") and len(os.path.basename(folder)) == 8
    assert os.path.isfile(out["map_path"]) and [w["code"] for w in out["warnings"]] == ["sky_target_default"]
    # a project reached through a link: the path is resolved first, the map goes beside the real project
    os.symlink(os.path.join(real, "show"), os.path.join(real, "alias"))
    b.handlers["scenario_status"] = status(os.path.join(real, "alias", "shot.aep"))
    out = await ok(srv, "add_environment_light", args)
    assert os.path.dirname(out["map_path"]) == os.path.join(real, "show", "Scenario", "environment_map", os.path.basename(folder))
    b.handlers["scenario_status"] = status("relative/shot.aep")
    out = await ok(srv, "add_environment_light", args)
    assert os.path.dirname(out["map_path"]) == world.mb.dir("imports")
    assert [w["code"] for w in out["warnings"]] == ["sky_target_default", "map_in_imports"]


@aio
async def test_add_environment_light_never_writes_through_a_link_beside_the_project(world, tmp_path):
    """Security round 1: a level of <project folder>/Scenario/environment_map/<day> that is a link (or a file) is not
    followed. The map goes to the plugin's own folder, the result says so, and nothing the call made stays beside the project."""
    srv, b = on(world)
    real = os.path.realpath(str(tmp_path))
    plate, _ = plate_file(real)
    b.handlers["add_environment_light"] = lambda a, j: dict(LIGHT)
    b.env_extra["add_environment_light"] = DONE
    args = {"plate_path": plate, "sun": SUN, "plate_lit": LIT_BOX, "plate_shadow": SHADOW_BOX, "tilt": 6.5, "width": 512}
    elsewhere = os.path.join(real, "elsewhere")
    os.makedirs(elsewhere)
    cases = {}
    # 1: Scenario itself is a link
    cases["first"] = os.path.join(real, "first")
    os.makedirs(cases["first"])
    os.symlink(elsewhere, os.path.join(cases["first"], "Scenario"))
    # 2: Scenario is a real folder, environment_map inside it is a link: Scenario was there before the call and stays
    cases["second"] = os.path.join(real, "second")
    os.makedirs(os.path.join(cases["second"], "Scenario"))
    os.symlink(elsewhere, os.path.join(cases["second"], "Scenario", "environment_map"))
    # 3: Scenario is a file
    cases["third"] = os.path.join(real, "third")
    os.makedirs(cases["third"])
    open(os.path.join(cases["third"], "Scenario"), "w").close()
    for name, show in cases.items():
        before = sorted(os.listdir(show))
        b.handlers["scenario_status"] = status(os.path.join(show, "shot.aep"))
        out = await ok(srv, "add_environment_light", args)
        assert os.path.dirname(out["map_path"]) == world.mb.dir("imports"), name
        assert [w["code"] for w in out["warnings"]] == ["sky_target_default", "map_in_imports"], name
        assert sorted(os.listdir(show)) == before and os.listdir(elsewhere) == [], name
    # 4: the day folder is a link the call would have to go through: the levels the call made above it are removed
    show = os.path.join(real, "fourth")
    os.makedirs(os.path.join(show, "Scenario", "environment_map"))
    day = time.strftime("%Y%m%d", time.localtime(srv.engine.now() / 1000.0))
    os.symlink(elsewhere, os.path.join(show, "Scenario", "environment_map", day))
    b.handlers["scenario_status"] = status(os.path.join(show, "shot.aep"))
    out = await ok(srv, "add_environment_light", args)
    assert os.path.dirname(out["map_path"]) == world.mb.dir("imports") and os.listdir(elsewhere) == []


@aio
async def test_add_environment_light_leaves_no_folder_it_made_when_the_change_does_not_happen(world, tmp_path):
    srv, b = on(world)
    real = os.path.realpath(str(tmp_path))
    plate, _ = plate_file(real)
    show = os.path.join(real, "show")
    os.makedirs(show)
    b.handlers["scenario_status"] = status(os.path.join(show, "shot.aep"))
    args = {"plate_path": plate, "sun": SUN, "plate_lit": LIT_BOX, "plate_shadow": SHADOW_BOX, "tilt": 6.5, "width": 512}

    def refuse(a, j):
        assert os.path.isfile(a["map_path"]) and a["map_path"].startswith(os.path.join(show, "Scenario", "environment_map"))
        raise BridgeError("ClassicRenderer", "classic")
    b.handlers["add_environment_light"] = refuse
    await no(srv, "add_environment_light", args, "ClassicRenderer")
    assert os.listdir(show) == [], "the map and the three folders the call made are gone"
    # a folder that was there before the call is not the call's to remove
    os.makedirs(os.path.join(show, "Scenario"))
    await no(srv, "add_environment_light", args, "ClassicRenderer")
    assert os.listdir(show) == ["Scenario"] and os.listdir(os.path.join(show, "Scenario")) == []


@aio
async def test_add_environment_light_keeps_no_map_when_nothing_stays_in_the_project(world, tmp_path):
    srv, b = on(world)
    plate, _ = plate_file(os.path.realpath(str(tmp_path)))
    b.handlers["scenario_status"] = status()
    args = {"plate_path": plate, "sun": SUN, "plate_lit": LIT_BOX, "plate_shadow": SHADOW_BOX, "tilt": 6.5, "width": 512}
    seen = {}

    def fail(outcome):
        def handler(a, j):
            seen["path"] = a["map_path"]
            raise BridgeError("ClassicRenderer", "classic", outcome=outcome, changed=outcome == "partial")
        return handler
    for outcome, kept in (("not_started", False), ("rolled_back", False), ("partial", True)):
        b.handlers["add_environment_light"] = fail(outcome)
        e = await no(srv, "add_environment_light", args, "ClassicRenderer")
        assert e.content()["outcome"] == outcome and os.path.exists(seen["path"]) is kept, outcome
    # what the plate cannot give is refused before the changing job
    b.ran.clear()
    await no(srv, "add_environment_light", dict(args, plate_lit=[630, 350, 40, 40]), "InvalidParameter")
    await no(srv, "add_environment_light", dict(args, tilt=40), "InvalidParameter")
    assert [j["tool"] for j in b.ran] == ["scenario_status", "scenario_status"] and os.listdir(world.mb.dir("imports")) == [os.path.basename(seen["path"])]


def plate_capture(bpc=8, depth=8, linear=False, engine="adobe", space="", quantized=False, write=True):
    from test_envmap import synthetic_plate_8bit
    from scenario_after_effects import envmap

    def handler(args, job):
        frames = []
        if write:
            rgb = synthetic_plate_8bit() / 255.0
            if linear:
                rgb = envmap.srgb_to_linear(rgb)
            if bpc == 32:
                rgb = rgb * 0.1
            p = png(os.path.join(args["dir"], "frame_00004_layer_9.png"), np.concatenate([rgb, np.ones(rgb.shape[:2] + (1,))], axis=-1), depth)
            frames.append({"path": p, "frame": args["frames"][0], "display_frame": args["frames"][0], "time": 0.0, "layer_id": 9, "wait_ms": 300})
        return {"bpc": bpc, "linearized": linear, "working_space": space, "color_engine": engine, "png_scale": 0.1 if bpc == 32 else 1,
                "background": [0, 0, 0], "renderer": "classic", "quantized": quantized, "comp_id": 3, "dir": args["dir"], "frames": frames,
                "incomplete": not write}
    return handler


@aio
async def test_add_environment_light_reads_a_captured_plate_as_the_project_wrote_it(world):
    srv, b = on(world)
    b.handlers["scenario_status"] = status()
    b.handlers["add_environment_light"] = lambda a, j: dict(LIGHT)
    b.env_extra["add_environment_light"] = DONE
    b.env_extra["export_frames"] = {"undo_name": "Scenario agent: Capture"}
    args = {"comp_id": 3, "plate_layer_id": 9, "frame": 4, "sun": SUN, "plate_lit": LIT_BOX, "plate_shadow": SHADOW_BOX, "tilt": 6.5, "width": 512}
    measured = []
    for kw in (dict(), dict(bpc=16, depth=16, linear=True), dict(bpc=32, depth=16, linear=True)):
        b.ran.clear()
        b.handlers["export_frames"] = plate_capture(**kw)
        out = await ok(srv, "add_environment_light", args)
        read, shot, change = b.ran
        # one read job first (the comp and where the project is), then the capture, then the change
        assert [read["tool"], shot["tool"], change["tool"]] == ["scenario_status", "export_frames", "add_environment_light"]
        assert sent(shot) == {"comp_id": 3, "frames": [4], "layer_ids": [9], "dir": world.mb.work(read["id"])} and "stop_at" in shot
        assert out["measured"]["reliable"] is True and [w["code"] for w in out["warnings"]] == ["sky_target_default"]
        measured.append(out["measured"]["lit"] + out["measured"]["shadow"])
    # the same plate through an sRGB 8-bit, a linear 16-bit and a linear 32 bpc project gives the same linear values
    assert measured[1] == pytest.approx(measured[0], abs=2e-3) and measured[2] == pytest.approx(measured[0], abs=2e-3)
    b.handlers["export_frames"] = plate_capture(bpc=32, depth=16, engine="ocio", space="ACEScg", quantized=True)
    out = await ok(srv, "add_environment_light", args)
    assert out["measured"]["reliable"] is False
    assert sorted(w["code"] for w in out["warnings"]) == ["non_srgb_capture", "quantized_capture", "sky_target_default"]

    # a failure of the changing job after the capture names the capture step
    def failed(a, j):
        raise BridgeError("ClassicRenderer", "classic")
    b.handlers["export_frames"] = plate_capture()
    b.handlers["add_environment_light"] = failed
    e = await no(srv, "add_environment_light", args, "ClassicRenderer")
    assert e.content()["undo_name"] == "Scenario agent: Capture" and e.content()["outcome"] == "not_started"
    # no frame written: the call stops before the changing job
    b.ran.clear()
    b.handlers["export_frames"] = plate_capture(write=False)
    e = await no(srv, "add_environment_light", args, "FrameTimeout")
    assert [j["tool"] for j in b.ran] == ["scenario_status", "export_frames"] and e.content()["undo_name"] == "Scenario agent: Capture"


# ---- check_integration
def view_files(folder, **kw):
    from test_gates import scene
    views, opts = scene(**kw)
    os.makedirs(folder, exist_ok=True)
    return {k: png(os.path.join(folder, k + ".png"), v) for k, v in views.items()}, opts


def judged(files, opts):
    from scenario_after_effects import gates, media
    return gates.judge({k: media.read_rgba(p) for k, p in files.items()}, opts)


@aio
async def test_check_integration_on_files_needs_no_after_effects(world, tmp_path):
    srv = world.server(answer_s=30)
    world.sys.after_effects = False
    real = os.path.realpath(str(tmp_path))
    good, opts = view_files(os.path.join(real, "good"))
    pale, _ = view_files(os.path.join(real, "pale"), shadow_tint=(0.85, 0.86, 0.9))
    out = await ok(srv, "check_integration", dict(opts, views=[good, pale]))
    assert world.ls("inbox") == [] and out["dir"] is None and out["undo_name"] is None and out["linear"] is False and out["incomplete"] is False
    assert [f["frame"] for f in out["frames"]] == [0, 1] and out["frames"][0]["views"] == good
    for f, files in zip(out["frames"], (good, pale)):
        want = judged(files, opts)
        assert f["verdict"] == want["verdict"] and f["gates"] == want["gates"] and f["skipped"] == want["skipped"]
    assert out["frames"][1]["verdict"] == "fail" and out["verdict"] == "fail" and "necessary" in out["note"]
    assert any(g["name"] == "density" and g["pass"] is False for g in out["frames"][1]["gates"])
    # without the neutral view its gates are skipped and named; asking for one of them is NeutralMissing
    bare = {k: v for k, v in good.items() if k != "neutral"}
    out = await ok(srv, "check_integration", dict(opts, views=[bare]))
    assert {"light", "shade", "rim", "material"} <= {s["name"] for s in out["frames"][0]["skipped"]}
    await no(srv, "check_integration", dict(opts, views=[bare], only=["rim"]), "NeutralMissing")
    small = png(os.path.join(real, "small.png"), frame(48, 27, (0, 0, 48, 27)))
    await no(srv, "check_integration", dict(opts, views=[dict(good, plate=small)]), "SizeMismatch")
    await no(srv, "check_integration", dict(opts, views=[dict(good, plate=os.path.join(real, "none.png"))]), "FileNotFound")
    await no(srv, "check_integration", dict(opts, views=[dict(good, plate="plate.png")]), "PathNotAbsolute")
    jpg = os.path.join(real, "plate.jpg")
    cv2.imwrite(jpg, np.zeros((300, 480, 3), np.uint8))
    await no(srv, "check_integration", dict(opts, views=[dict(good, plate=jpg)]), "KindMismatch")
    await no(srv, "check_integration", dict(opts, views=[good], comp_id=3), "InvalidParameter")


def views_capture(files, bpc=8, linear=False, engine="adobe", space="", quantized=False, incomplete=False, shadow=True, frames=(0, 47)):
    from scenario_after_effects import envmap, media

    def handler(args, job):
        rows = []
        for n in frames:
            views = {}
            for k, src in files.items():
                if k == "shadow" and not shadow or k == "neutral" and "neutral_comp_id" not in args:
                    continue
                rgba = media.read_rgba(src)
                if linear:
                    rgba[:, :, :3] = envmap.srgb_to_linear(rgba[:, :, :3])
                if bpc == 32:
                    rgba[:, :, :3] *= 0.1
                views[k] = png(os.path.join(args["dir"], "f%05d_%s.png" % (n, k)), rgba, 16 if bpc > 8 else 8)
            rows.append({"frame": n, "display_frame": n, "time": n / 24, "views": views, "wait_ms": 900})
        return {"bpc": bpc, "linearized": linear, "working_space": space, "color_engine": engine, "png_scale": 0.1 if bpc == 32 else 1,
                "background": [0, 0, 0], "renderer": "advanced", "quantized": quantized, "comp_id": 3, "dir": args["dir"], "frames": rows,
                "incomplete": incomplete, "renders_per_frame": len(rows[0]["views"]) if rows else 0}
    return handler


LAYERS = {"comp_id": 3, "element_layer_ids": [7], "plate_layer_ids": [1, 2], "shadow_layer_ids": [5]}


@aio
async def test_check_integration_captures_then_judges(world, tmp_path):
    srv, b = on(world, )
    srv.engine.t.answer_s = 60
    real = os.path.realpath(str(tmp_path))
    files, opts = view_files(os.path.join(real, "src"))
    b.handlers["capture_views"] = views_capture(files)
    b.env_extra["capture_views"] = {"undo_name": "Scenario agent: Capture"}
    out = await ok(srv, "check_integration", dict(LAYERS, **opts, neutral_comp_id=8, frames=[0, 47]))
    job = b.ran[0]
    assert job["tool"] == "capture_views" and job["args"] == dict(LAYERS, neutral_comp_id=8, frames=[0, 47], dir=world.mb.work(job["id"]))
    assert job["stop_at"] == job["expires"] - 240000 and out["dir"] == world.mb.work(job["id"]) and out["undo_name"] == "Scenario agent: Capture"
    assert [f["frame"] for f in out["frames"]] == [0, 47] and out["incomplete"] is False and out["warnings"] == [] and out["linear"] is False
    want = judged(files, opts)
    assert out["frames"][0]["gates"] == want["gates"] and out["verdict"] == want["verdict"]
    assert sorted(out["frames"][0]["views"]) == ["composite", "element", "neutral", "plate", "shadow"]
    assert world.record(job["id"])["state"] == "done" and world.record(job["id"])["stage"] == "gates"
    # a neutral view from a file, in out_dir
    neutral = files["neutral"]
    os.makedirs(os.path.join(real, "out"))
    b.ran.clear()
    out = await ok(srv, "check_integration", dict(LAYERS, **opts, neutral_path=neutral, frames=[0], out_dir=os.path.join(real, "out")))
    assert "neutral_comp_id" not in b.ran[0]["args"] and out["dir"] == os.path.join(real, "out", "scenario-" + b.ran[0]["id"])
    assert out["frames"][0]["views"]["neutral"] == neutral and out["frames"][0]["gates"] == want["gates"]
    await no(srv, "check_integration", dict(LAYERS, **opts, neutral_path=os.path.join(real, "none.png")), "FileNotFound")


@aio
async def test_check_integration_skips_what_a_capture_cannot_support(world, tmp_path):
    from scenario_after_effects import gates
    srv, b = on(world)
    srv.engine.t.answer_s = 60
    files, opts = view_files(os.path.join(os.path.realpath(str(tmp_path)), "src"))
    b.env_extra["capture_views"] = {"undo_name": "Scenario agent: Capture"}
    args = dict(LAYERS, **opts, neutral_comp_id=8, frames=[0])
    # linear 16-bit and linear 32 bpc captures are encoded before the gates: same verdict as the sRGB files
    want = judged(files, opts)
    for kw in (dict(bpc=16, linear=True), dict(bpc=32, linear=True)):
        b.handlers["capture_views"] = views_capture(files, frames=(0,), **kw)
        out = await ok(srv, "check_integration", args)
        got = out["frames"][0]
        assert out["linear"] is True and out["warnings"] == [] and got["verdict"] == want["verdict"]
        assert [(g["name"], g["pass"]) for g in got["gates"]] == [(g["name"], g["pass"]) for g in want["gates"]], kw
    b.handlers["capture_views"] = views_capture(files, frames=(0,), bpc=32, quantized=True)
    out = await ok(srv, "check_integration", args)
    skipped = {s["name"]: s["reason"] for s in out["frames"][0]["skipped"]}
    assert set(gates.READS_DARKS) <= set(skipped) and "quantized_capture" in skipped["density"]
    assert {g["name"] for g in out["frames"][0]["gates"]} == set(gates.GATES) - set(gates.READS_DARKS)
    # gates that apply were not measured: the frame, and the call, are incomplete, never a pass
    assert out["frames"][0]["verdict"] == "incomplete" and out["verdict"] == "incomplete" and out["incomplete"] is False
    assert sorted(w["code"] for w in out["warnings"]) == ["gates_not_measured", "quantized_capture"]
    assert all(n in [w for w in out["warnings"] if w["code"] == "gates_not_measured"][0]["message"] for n in gates.READS_DARKS)
    b.handlers["capture_views"] = views_capture(files, frames=(0,), engine="ocio", space="ACEScg")
    out = await ok(srv, "check_integration", args)
    skipped = {s["name"] for s in out["frames"][0]["skipped"]}
    # not sRGB: hue and absolute levels cannot be compared, and the ratio gates were not measured on such a capture (S9)
    assert skipped == set(gates.READS_COLOUR) | set(gates.READS_RATIOS)
    assert sorted(w["code"] for w in out["warnings"]) == ["gates_not_measured", "non_srgb_capture"] and out["verdict"] == "incomplete"
    # every gate skipped: the frame is not a pass and not a fail, it is incomplete
    b.handlers["capture_views"] = views_capture(files, frames=(0,), bpc=32, quantized=True)
    out = await ok(srv, "check_integration", dict(args, only=["density", "hue"]))
    assert out["frames"][0]["gates"] == [] and out["frames"][0]["verdict"] == "incomplete" and out["verdict"] == "incomplete"
    assert "gates_not_measured" in [w["code"] for w in out["warnings"]]


@aio
async def test_check_integration_incomplete_is_never_a_pass(world, tmp_path):
    srv, b = on(world)
    srv.engine.t.answer_s = 60
    real = os.path.realpath(str(tmp_path))
    files, opts = view_files(os.path.join(real, "src"))
    b.env_extra["capture_views"] = {"undo_name": "Scenario agent: Capture", "stayed": ["layer 5 stays hidden"]}
    b.handlers["capture_views"] = views_capture(files, frames=(0,), incomplete=True)
    out = await ok(srv, "check_integration", dict(LAYERS, **opts, neutral_comp_id=8, frames=[0, 47]))
    # two frames asked, one judged (S10): the frame judged passes, the call does not
    assert out["incomplete"] is True and out["verdict"] == "incomplete" and len(out["frames"]) == 1 and out["frames"][0]["verdict"] == "pass"
    assert sorted(w["code"] for w in out["warnings"]) == ["flags_not_restored", "gates_incomplete"]
    # views outside the call's folder are not read
    outside = dict(files)

    def elsewhere(args, job):
        return dict(views_capture(files, frames=())(args, job), frames=[{"frame": 0, "display_frame": 0, "time": 0, "views": outside, "wait_ms": 1}])
    b.handlers["capture_views"] = elsewhere
    out = await ok(srv, "check_integration", dict(LAYERS, **opts, frames=[0]))
    assert out["frames"] == [] and out["incomplete"] is True and out["verdict"] == "incomplete"


# ---- the one-shot commands of the panel
def one_shot(home, *argv, isolated=True):
    import subprocess
    import sys
    run = subprocess.run([sys.executable] + (["-I"] if isolated else []) + ["-m", "scenario_after_effects.tool"] + list(argv),
                         env={"HOME": home, "LANG": "en_US.UTF-8", "SECRET_TOKEN": "x"}, capture_output=True, text=True, timeout=120)
    return run.returncode, (json.loads(run.stdout) if run.stdout.strip() else None), run.stderr


def test_one_shot_probe_and_encode(tmp_path):
    from scenario_after_effects import media
    real = os.path.realpath(str(tmp_path))
    home = os.path.join(real, "home")
    os.makedirs(home)
    f = png(os.path.join(real, "a.png"), frame(96, 54, (10, 10, 40, 30), alpha=253 / 255))
    code, out, err = one_shot(home, "probe", f)
    assert code == 0 and out == {"ok": True, "probe": {"kind": "image", "format": "png", "bytes": os.path.getsize(f), "width": 96, "height": 54,
                                                        "bit_depth": 8, "has_alpha": True, "top_alpha": 253, "alpha_lift": True}}
    code, out, err = one_shot(home, "probe", os.path.join(real, "none.png"))
    assert code == 1 and out["ok"] is False and out["error"]["type"] == "FileNotFound" and real not in out["error"]["message"]
    with open(os.path.join(real, "notes.txt"), "w") as t:
        t.write("hello")
    code, out, err = one_shot(home, "probe", os.path.join(real, "notes.txt"))
    assert code == 1 and out["error"]["type"] in ("KindMismatch", "UnsupportedType")
    code, out, err = one_shot(home, "probe", "a.png")
    assert code == 1 and out["error"]["type"] == "PathNotAbsolute"
    # a linear 32 bpc capture: one tenth of the linear values in a 16-bit file
    lin = frame(96, 54, (0, 0, 96, 54), rgb=(0.02140, 0.02140, 0.02140))         # 0.2140 linear is 0.5 in sRGB
    src = png(os.path.join(real, "capture.png"), lin, 16)
    dst = os.path.join(real, "reference.png")
    state = ["--bpc", "32", "--linear", "1", "--engine", "adobe", "--working-space", "sRGB IEC61966-2.1", "--quantized", "0"]
    code, out, err = one_shot(home, "encode", *state, src, dst)
    assert code == 0 and out == {"ok": True, "out": dst, "width": 96, "height": 54, "gain_applied": 10, "warnings": [], "reduced": False}
    assert sorted(os.listdir(real)) == ["a.png", "capture.png", "home", "notes.txt", "reference.png"], "no part file left"
    info, rgba = media.png_info(dst), media.read_rgba(dst)
    assert info["bit_depth"] == 8 and abs(float(rgba[20, 20, 0]) - 0.5) < 0.01 and float(rgba[20, 20, 3]) == 1.0
    with open(dst, "rb") as fh:
        data = fh.read()
    assert not any(c in data for c in (b"tEXt", b"iTXt", b"zTXt", b"eXIf", b"iCCP")), "no ancillary chunk"
    code, out, err = one_shot(home, "encode", *state, src, dst)
    assert code == 1 and out["error"]["type"] == "FileExists"
    state[5], state[9] = "ocio", "1"
    code, out, err = one_shot(home, "encode", *state, src, os.path.join(real, "second.png"))
    assert code == 0 and sorted(w["code"] for w in out["warnings"]) == ["non_srgb_capture", "quantized_capture"]
    for bad in (["encode", src, dst], ["encode", "--bpc", "12"] + state[2:] + [src, dst], ["nothing"], []):
        code, out, err = one_shot(home, *bad)
        assert code == 2 and out is None and "usage" in err
    code, out, err = one_shot(home, "probe", f, isolated=False)
    assert code == 3 and "isolated" in err
    assert not os.path.exists(os.path.join(home, "Library", "Application Support", "Scenario", "After Effects", "inbox")), "no mailbox"


def test_encode_reports_the_size_and_depth_of_the_pixels_it_read(tmp_path, monkeypatch):
    from scenario_after_effects import media, tool
    real = os.path.realpath(str(tmp_path))
    src = png(os.path.join(real, "f.png"), frame(64, 32, (0, 0, 64, 32)))
    # a file replaced between two reads would give the header of one file and the pixels of the other
    monkeypatch.setattr(media, "png_info", lambda *a, **k: {"width": 1920, "height": 1080, "bit_depth": 16, "color_type": 6, "bytes": 1})
    opts = {"bpc": 8, "linear": True, "engine": "adobe", "working_space": "sRGB IEC61966-2.1", "quantized": False, "max_side": None}
    out = tool._encode(opts, src, os.path.join(real, "out.png"))
    assert (out["width"], out["height"]) == (64, 32) and cv2.imread(out["out"]).shape[:2] == (32, 64)
    assert [w["code"] for w in out["warnings"]] == ["linear_8bit_capture"], "the depth of the file that was read: 8 bits"


# ---- the error lists against the raise sites
def test_every_type_a_tool_raises_itself_is_in_its_error_list():
    import inspect
    import re
    from scenario_after_effects import probe, tools
    raised = re.compile(r'(?:refused|ToolError|_stopped)\(\s*"(\w+)"')

    def types_of(fn, module, seen=None):
        """The literal error types in a function and in the module's own functions it names, followed to the end."""
        seen = set() if seen is None else seen
        if fn in seen:
            return set()
        seen.add(fn)
        src = inspect.getsource(fn)
        found = set(raised.findall(src))
        for name, other in vars(module).items():
            if inspect.isfunction(other) and other.__module__ == module.__name__ and other is not fn and re.search(r"\b%s\b" % re.escape(name), src):
                found |= types_of(other, module, seen)
        return found

    for module in (tools, tools_change):
        for name, fn in module.TOOLS.items():
            if name == "scenario_status":
                continue                    # it builds its 'reason' text from refusals and answers connected false
            listed = set(catalog.BY_NAME[name]["errors"])
            missing = types_of(fn, module) - listed
            assert not missing, "%s raises %s, which its error list does not name" % (name, sorted(missing))
    # the file probe: import_result reaches all of it
    probe_types = set(raised.findall(inspect.getsource(probe))) - {"Cancelled"}
    missing = probe_types - set(catalog.BY_NAME["import_result"]["errors"])
    assert not missing, "import_result can answer %s through the file probe" % sorted(missing)
    # every gate refusal is one check_integration lists
    assert {"SizeMismatch", "NeutralMissing", "InvalidParameter"} <= set(catalog.BY_NAME["check_integration"]["errors"])


# ---- a full disk
@aio
async def test_a_full_disk_is_said_as_such_and_nothing_starts(world, tmp_path, monkeypatch):
    import errno
    from scenario_after_effects import envmap, mailbox
    srv, b = on(world)
    plate, _ = plate_file(os.path.realpath(str(tmp_path)))
    b.handlers["scenario_status"] = status()
    args = {"plate_path": plate, "sun": SUN, "plate_lit": LIT_BOX, "plate_shadow": SHADOW_BOX, "tilt": 6.5, "width": 512}

    new = tools_change._MapPlace.write

    def full(self, name, data):
        new(self, name, b"half")
        raise OSError(errno.ENOSPC, "No space left on device")
    monkeypatch.setattr(tools_change._MapPlace, "write", full)
    e = await no(srv, "add_environment_light", args, "DiskFull")
    assert e.content()["outcome"] == "not_started" and e.content()["changed"] is False and e.content()["stage"] == "build_map"
    assert [j["tool"] for j in b.ran] == ["scenario_status"] and os.listdir(world.mb.dir("imports")) == [], "half a map is removed"
    monkeypatch.undo()
    # the job file itself cannot be written: no job, nothing in the inbox
    b.ran.clear()
    real_open = os.open

    def no_room(path, flags, mode=0o777, **kw):
        if os.fspath(path).startswith(world.mb.dir("inbox")):
            raise OSError(errno.ENOSPC, "No space left on device")
        return real_open(path, flags, mode, **kw)
    monkeypatch.setattr(mailbox.os, "open", no_room)
    for name, a in (("tag_layer", {"layer_id": 7, "provenance": PROV}), ("fit_model", {"layer_id": 7}), ("read_tags", {})):
        e = await no(srv, name, a, "DiskFull")
        assert e.content()["outcome"] == "not_started" and e.content()["changed"] is False
    assert b.ran == [] and world.ls("inbox") == []


@aio
async def test_import_result_layer_split_warns_on_a_share_that_rounds_down_to_the_limit(world, tmp_path):
    # 52 pixels of 100 000 are covered by no layer: 0.00052, above the 0.0005 limit, shown as 0.0005
    srv, b = on(world)
    b.handlers["import_result"] = imported
    b.env_extra["import_result"] = DONE
    real = os.path.realpath(str(tmp_path))
    front = png(os.path.join(real, "front.png"), frame(400, 250, (0, 0, 400, 249)))
    back = png(os.path.join(real, "back.png"), frame(400, 250, (0, 0, 348, 250)))
    assert probe.uncovered_fraction([front, back]) == pytest.approx(0.00052)
    out = await ok(srv, "import_result", {"kind": "layer_split", "paths": [front, back]})
    assert out["uncovered_fraction"] == 0.0005 and [w["code"] for w in out["warnings"]] == ["uncovered_area"]
