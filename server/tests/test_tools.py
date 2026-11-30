"""The tools of M1 through the server's own entry (SPEC 3.1, 3.2), against the fake bridge: "tested offline"."""
import asyncio
import json
import os
import threading
import time

import cv2
import numpy as np
import pytest

from conftest import BridgeError, aio, until
from scenario_after_effects import catalog, media, tools


@pytest.fixture(autouse=True)
def _jobs_checked_against_the_host_schema(monkeypatch):
    """Every job a tool of this file writes is checked against the host schema, as the bridge does."""
    import conftest
    monkeypatch.setattr(conftest.FakeBridge, "schema_by_default", True)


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
    return error


STATUS = {"plugin_version": "0.1.0", "protocol": 1, "after_effects_version": "27.0x60", "os": "Macintosh OS 15", "signed_in": None,
          "project_name": None, "uncertain_jobs": None, "switches": {"agents_may_modify": False, "agents_may_switch_renderer": False, "available": True},
          "project": {"name": None, "path": None, "unsaved_changes": False, "items": 2, "bpc": 8, "color_engine": "adobe", "working_space": "", "linearized": False},
          "comps": [{"id": 3, "name": "Main", "folder": ""}], "active_comp": {"id": 3, "name": "a\ud800b", "focused": True, "layers": []},
          "selected_layers": [], "truncated": False}


# ---- scenario_status
@aio
async def test_status_answers_connected_false_with_the_first_reason_that_applies(world):
    srv = world.server()
    world.sys.after_effects = False
    out = await ok(srv, "scenario_status")
    assert out["connected"] is False and out["reason"].startswith("NotRunning: ") and out["server_version"] == catalog.VERSION
    assert isinstance(out["ffmpeg"], bool)
    world.sys.after_effects, world.sys.pref = True, False
    assert (await ok(srv, "scenario_status"))["reason"].startswith("ScriptingPrefOff: ")
    world.sys.pref = True
    assert (await ok(srv, "scenario_status"))["reason"].startswith("NotConnected: ")
    b = world.bridge(version=2)
    assert "protocol 1" in (await ok(srv, "scenario_status"))["reason"] and (await ok(srv, "scenario_status"))["reason"].startswith("VersionMismatch: ")
    b.v = 1
    b.die()
    assert (await ok(srv, "scenario_status"))["reason"].startswith("NotConnected: "), "a heartbeat whose process is gone"
    assert world.ls("inbox") == []


@aio
async def test_status_reports_permissions_and_a_held_application(world):
    srv, b = world.server(), world.bridge()
    os.chmod(world.root, 0o755)
    assert (await ok(srv, "scenario_status"))["reason"].startswith("MailboxPermissions: ")
    os.chmod(world.root, 0o700)
    b.hold()
    assert (await ok(srv, "scenario_status"))["reason"].startswith("AfterEffectsBusy: ")
    assert world.ls("inbox") == []


@aio
async def test_status_reads_the_project_through_one_job_and_keeps_no_record(world):
    srv, b = world.server(), world.bridge()
    b.handlers["scenario_status"] = lambda a, j: dict(STATUS, comp={"id": a["comp_id"], "layers": []}) if "comp_id" in a else dict(STATUS)
    out = await ok(srv, "scenario_status", {"comp_id": None})
    assert out["connected"] is True and out["active_comp"]["name"] == "a�b" and out["comps"] == STATUS["comps"]
    assert "protocol" not in out and "comp" not in out and out["heartbeat_age_s"] < 6 and b.ran[0]["args"] == {}
    json.dumps(out).encode("utf-8")                     # a lone surrogate in a name does not stop the answer
    out = await ok(srv, "scenario_status", {"comp_id": 3})
    assert out["comp"] == {"id": 3, "layers": []} and b.ran[1]["args"] == {"comp_id": 3}
    assert world.ls("work") == [] and world.ls("outbox") == []

    def missing(a, j):
        raise BridgeError("CompNotFound", "No comp has id 9.")
    b.handlers["scenario_status"] = missing
    e = await no(srv, "scenario_status", {"comp_id": 9}, "CompNotFound")
    assert e.message == "No comp has id 9."
    await no(srv, "scenario_status", {"comp_id": 0}, "InvalidParameter")
    await no(srv, "scenario_status", {"comp": 1}, "InvalidParameter")


@aio
async def test_status_answers_from_the_heartbeat_while_a_job_runs(world):
    eng = world.engine(limits={"read_tags": 5})
    srv, b = world.server(eng), world.bridge()
    b.delay["read_tags"] = 0.5
    first = asyncio.get_running_loop().create_task(srv.call("read_tags", {}, "pytest"))
    await until(lambda: b.job is not None and b.job["tool"] == "read_tags")
    out = await ok(srv, "scenario_status")
    assert out["connected"] is True and out["busy"]["tool"] == "read_tags" and out["busy"]["overdue"] is False
    assert out["busy"]["call_id"] == b.job["call"] and "project" not in out and "stale" not in out
    assert out["switches"] == b.switches and world.ls("inbox") == [], "it does not queue behind the job"
    await first
    b.job = {"id": "x", "call": "1700000000000-0000000a", "tool": "export_frames", "started": eng.now() - 9000, "expires": eng.now() - 1000}
    b.dead = True
    b.beat()
    out = await ok(srv, "scenario_status")
    assert out["busy"]["overdue"] is True and out["busy"]["age_s"] >= 9


@aio
async def test_status_past_its_own_time_answers_stale_and_withdraws_its_job(world):
    srv, b = world.server(limits={"scenario_status": 0.2}), world.bridge()
    b.paused = True
    out = await ok(srv, "scenario_status")
    assert out["connected"] is True and out["stale"] is True and "project" not in out
    assert world.ls("inbox") == [] and len(world.ls("failed")) == 1
    b.paused = False
    await asyncio.sleep(0.1)
    assert b.ran == []


# ---- read_tags
@aio
async def test_read_tags(world):
    srv, b = world.server(), world.bridge()
    b.handlers["read_tags"] = lambda a, j: {"layers": [{"comp_id": 3, "layer_id": 7, "tag": {"asset_id": "asset_1"}, "form": 1}], "items": [], "truncated": False, "x": 1}
    out = await ok(srv, "read_tags", {"scope": "comp", "comp_id": 3, "comp_name": None})
    assert out == {"layers": [{"comp_id": 3, "layer_id": 7, "tag": {"asset_id": "asset_1"}, "form": 1}], "items": [], "truncated": False}
    assert b.ran[0]["args"] == {"scope": "comp", "comp_id": 3} and b.ran[0]["client"] == "pytest"
    await no(srv, "read_tags", {"scope": "project", "comp_id": 3}, "InvalidParameter")
    assert len(b.ran) == 1

    def none(a, j):
        raise BridgeError("NoActiveComp", "No comp is active.")
    b.handlers["read_tags"] = none
    e = await no(srv, "read_tags", {}, "NoActiveComp")
    assert e.content()["outcome"] == "not_started" and e.content()["changed"] is False and e.content()["error"]["type"] == "NoActiveComp"
    world.sys.after_effects = False
    await no(srv, "read_tags", {}, "NotRunning")


# ---- export_frames
def write_png(path, depth=8, value=0.5, alpha=1.0, size=(48, 27)):
    scale = 65535 if depth == 16 else 255
    img = np.zeros((size[1], size[0], 4), dtype=np.uint16 if depth == 16 else np.uint8)
    img[:, :, :3] = int(round(value * scale))
    img[:, :, 3] = int(round(alpha * scale))
    ok_, data = cv2.imencode(".png", img)
    assert ok_
    with open(path, "wb") as f:
        f.write(data.tobytes())


def capture(bpc=8, depth=8, linear=False, engine="adobe", space="", quantized=False, incomplete=False, value=0.5, extra=None):
    def handler(args, job):
        frames = []
        for i, f in enumerate(args.get("frames", [0, 12])):
            p = os.path.join(args["dir"], "frame_%05d.png" % f)
            write_png(p, depth, value)
            frames.append({"path": p, "frame": f, "display_frame": f, "time": f / 24, "wait_ms": 250})
        return {"bpc": bpc, "linearized": linear, "working_space": space, "color_engine": engine, "png_scale": 0.1 if bpc == 32 else 1,
                "background": [0.2, 0.2, 0.2], "renderer": "classic", "quantized": quantized, "comp_id": 3, "dir": args["dir"],
                "frames": frames + (extra or []), "incomplete": incomplete}
    return handler


@aio
async def test_export_frames_writes_in_its_own_folder_and_builds_a_sheet(world):
    srv, b = world.server(answer_s=5), world.bridge()
    b.handlers["export_frames"] = capture()
    out = await ok(srv, "export_frames", {"comp_id": 3, "frames": [0, 12], "out_dir": None, "max_px": 512})
    job = b.ran[0]
    assert job["args"] == {"comp_id": 3, "frames": [0, 12], "dir": out["dir"]} and out["dir"] == world.mb.work(job["id"])
    assert job["stop_at"] == job["expires"] - 240000 and 899000 < job["expires"] - job["created"] <= 900000      # counted from the call
    assert [f["frame"] for f in out["frames"]] == [0, 12] and all(os.path.isfile(f["path"]) for f in out["frames"])
    assert out["sheet"] == os.path.join(out["dir"], "sheet.png") and out["incomplete"] is False and out["undo_name"] is None
    assert out["bpc"] == 8 and out["png_bit_depth"] == 8 and out["linear"] is False and out["gain_applied"] == 1 and out["warnings"] == []
    info = media.png_info(out["sheet"])
    assert max(info["width"], info["height"]) <= 512 and info["bit_depth"] == 8
    assert world.record(job["id"])["state"] == "done"


def test_an_out_dir_through_a_link_looks_nothing_up_behind_it(tmp_path, monkeypatch):
    # check 4c, N1: lstat of the whole path would make the kernel follow the link and consult the automount map
    import sys
    from scenario_after_effects.errors import ToolError
    if sys.platform != "darwin":
        pytest.skip("the automount forms are macOS's")
    tree = os.path.realpath(str(tmp_path))
    os.symlink("/System/Volumes/Data/home/somekey", os.path.join(tree, "door"))
    os.symlink(os.path.join(tree, "real"), os.path.join(tree, "alias"))
    os.makedirs(os.path.join(tree, "real", "frames"))
    os.symlink(os.path.join(tree, "real", "frames"), os.path.join(tree, "real", "frames-link"))
    seen, real_lstat = [], os.lstat

    def spy(path, *a, **k):
        seen.append(os.fspath(path))
        return real_lstat(path, *a, **k)
    monkeypatch.setattr(os, "lstat", spy)
    with pytest.raises(ToolError) as e:
        tools._out_dir(os.path.join(tree, "door", "frames"))
    assert e.value.type == "NetworkPath"
    assert not [p for p in seen if p.startswith(os.path.join(tree, "door") + os.sep) or p.startswith("/System/Volumes")], seen
    # a link above the folder is followed after its target was checked; the folder itself may not be a link
    assert tools._out_dir(os.path.join(tree, "alias", "frames")) == os.path.join(tree, "real", "frames")
    with pytest.raises(ToolError) as e:
        tools._out_dir(os.path.join(tree, "real", "frames-link"))
    assert e.value.type == "InvalidParameter" and "symbolic link" in e.value.message
    with pytest.raises(ToolError) as e:
        tools._out_dir(os.path.join(tree, "real", "missing"))
    assert e.value.type == "FileNotFound"
    with pytest.raises(ToolError) as e:
        tools._out_dir("/")
    assert e.value.type == "InvalidParameter"


@aio
async def test_export_frames_in_an_out_dir(world, tmp_path):
    srv, b = world.server(answer_s=5), world.bridge()
    b.handlers["export_frames"] = capture()
    target = os.path.realpath(str(tmp_path / "shots"))
    os.makedirs(target)
    os.symlink(os.path.realpath(str(tmp_path)), str(tmp_path / "door"))
    out = await ok(srv, "export_frames", {"out_dir": str(tmp_path / "door" / "shots") + "/", "sheet": False})
    assert out["dir"] == os.path.join(target, "scenario-" + b.ran[0]["id"]) and out["sheet"] is None and len(out["frames"]) == 2
    os.symlink(target, str(tmp_path / "link"))
    e = await no(srv, "export_frames", {"out_dir": str(tmp_path / "link")}, "InvalidParameter")
    assert "symbolic link" in e.message
    await no(srv, "export_frames", {"out_dir": str(tmp_path / "missing")}, "FileNotFound")
    open(str(tmp_path / "file"), "w").close()
    await no(srv, "export_frames", {"out_dir": str(tmp_path / "file")}, "InvalidParameter")
    assert len(b.ran) == 1


@aio
async def test_the_order_of_the_checks(world, tmp_path):
    """Each refusal comes from the first check that fails: arguments, path form, reachable, switch, busy, files, bridge."""
    srv = world.server()
    world.sys.after_effects = False
    missing = str(tmp_path / "missing")
    await no(srv, "export_frames", {"frames": [1], "times": [1.0], "out_dir": "/net/host/x"}, "InvalidParameter")
    await no(srv, "export_frames", {"layer_ids": [1], "out_dir": "/net/host/x"}, "NetworkPath")
    await no(srv, "export_frames", {"layer_ids": [1], "out_dir": "relative/x"}, "PathNotAbsolute")
    await no(srv, "export_frames", {"layer_ids": [1], "out_dir": missing}, "NotRunning")
    world.sys.after_effects = True
    b = world.bridge()
    b.hold()
    await no(srv, "export_frames", {"layer_ids": [1], "out_dir": missing}, "SwitchOff")
    b.switches["agents_may_modify"] = True
    b.hold()
    await no(srv, "export_frames", {"layer_ids": [1], "out_dir": missing}, "AfterEffectsBusy")
    b.revive(4242)
    await asyncio.sleep(0.05)
    await no(srv, "export_frames", {"layer_ids": [1], "out_dir": missing}, "FileNotFound")
    assert b.ran == [] and world.ls("inbox") == []

    def bridge_check(a, j):
        raise BridgeError("LayerNotFound", "No layer has id 1 in comp 'Main'.")
    b.handlers["export_frames"] = bridge_check
    e = await no(srv, "export_frames", {"layer_ids": [1]}, "LayerNotFound")
    assert e.fields["outcome"] == "not_started" and len(b.ran) == 1


@aio
async def test_layer_isolation_needs_the_switch_and_reports_its_undo_step(world):
    srv, b = world.server(answer_s=5), world.bridge()
    b.handlers["export_frames"] = capture()
    b.env_extra["export_frames"] = {"undo_name": "Scenario agent: Capture", "changed": False}
    e = await no(srv, "export_frames", {"layer_names": ["hero"]}, "SwitchOff")
    assert b.ran == [] and e.fields == {"outcome": "not_started", "changed": False, "started": False}
    assert len((await ok(srv, "export_frames", {"sheet": False}))["frames"]) == 2, "without isolation it is a read: allowed"
    b.switches["agents_may_modify"] = True
    await asyncio.sleep(0.05)
    out = await ok(srv, "export_frames", {"layer_names": ["hero"], "sheet": False})
    assert out["undo_name"] == "Scenario agent: Capture" and b.ran[-1]["args"]["layer_names"] == ["hero"]


@aio
async def test_only_files_the_job_lists_inside_the_call_folder_are_used(world, tmp_path):
    srv, b = world.server(answer_s=5), world.bridge()
    outside = str(tmp_path / "outside.png")
    write_png(outside)
    b.handlers["export_frames"] = capture(extra=[{"path": outside, "frame": 99}, {"path": "/etc/passwd", "frame": 98}, {"frame": 97}, "x"])
    out = await ok(srv, "export_frames", {})
    assert [f["frame"] for f in out["frames"]] == [0, 12]


@pytest.mark.parametrize("bpc,depth,linear,gain", [(8, 8, False, 1), (16, 16, False, 1), (32, 16, True, 10), (16, 8, True, 1)])
@aio
async def test_the_sheet_at_each_bit_depth(world, bpc, depth, linear, gain):
    srv, b = world.server(answer_s=5), world.bridge()
    # a mid grey as each project writes it: at 32 bpc the file holds one tenth of the linear value
    stored = {(8, False): 0.5, (16, False): 0.5, (32, True): 0.0214, (16, True): 0.214}[(bpc, linear)]
    b.handlers["export_frames"] = capture(bpc=bpc, depth=depth, linear=linear, value=stored)
    out = await ok(srv, "export_frames", {"frames": [0], "max_px": 256})
    assert out["bpc"] == bpc and out["png_bit_depth"] == depth and out["linear"] is linear and out["gain_applied"] == gain
    codes = [w["code"] for w in out["warnings"]]
    assert codes == (["linear_8bit_capture"] if linear and depth == 8 else [])
    sheet = cv2.imread(out["sheet"], cv2.IMREAD_UNCHANGED)
    grey = int(sheet[sheet.shape[0] // 3, sheet.shape[1] // 2, 0])
    assert 120 <= grey <= 135, "the sheet shows the frame as a viewer sees it (sRGB, gain taken back): %d" % grey


@aio
async def test_colour_warnings_travel_with_the_frames(world):
    srv, b = world.server(answer_s=5), world.bridge()
    b.handlers["export_frames"] = capture(bpc=32, depth=16, engine="ocio", space="ACEScg", quantized=True)
    out = await ok(srv, "export_frames", {"frames": [0]})
    assert [w["code"] for w in out["warnings"]] == ["non_srgb_capture", "quantized_capture"] and out["sheet"]
    b.handlers["export_frames"] = capture(space="sRGB IEC61966-2.1")
    assert (await ok(srv, "export_frames", {"frames": [0], "sheet": False}))["warnings"] == []


@aio
async def test_a_capture_short_of_time_is_done_incomplete_with_a_sheet(world):
    srv, b = world.server(answer_s=5), world.bridge()
    b.handlers["export_frames"] = capture(incomplete=True)
    out = await ok(srv, "export_frames", {"frames": [0, 12, 24]})
    assert out["incomplete"] is True and out["sheet"] and len(out["frames"]) == 3

    def nothing(a, j):                                  # taken after its stop time: no frame, no sheet
        return dict(capture()(dict(a, frames=[]), j), incomplete=True)
    b.handlers["export_frames"] = nothing
    out = await ok(srv, "export_frames", {})
    assert out["incomplete"] is True and out["frames"] == [] and out["sheet"] is None and out["png_bit_depth"] is None


@aio
async def test_the_deadline_during_the_sheet_ends_done_without_it(world, monkeypatch):
    srv, b = world.server(limits={"export_frames": 2.5}, answer_s=5), world.bridge()
    b.delay["export_frames"] = 0.4
    b.handlers["export_frames"] = capture()
    entered, stopped = threading.Event(), threading.Event()

    def outlasting(rows, out_path, max_px, gain, linear, background, notes, cancelled):
        # a sheet that would outlast the call: it runs until its step is stopped (bounded, so a failure cannot hang)
        entered.set()
        end = time.monotonic() + 10
        while not cancelled() and time.monotonic() < end:
            time.sleep(0.02)
        if cancelled():
            stopped.set()
        raise media.MediaError("stopped")
    monkeypatch.setattr(media, "contact_sheet", outlasting)
    out = await ok(srv, "export_frames", {})
    assert entered.is_set(), "the sheet step started with time left"
    assert out["incomplete"] is True and out["sheet"] is None and len(out["frames"]) == 2
    assert [w["code"] for w in out["warnings"]] == ["sheet_skipped"] and out["warnings"][0]["message"] == tools.SHEET_SKIPPED["time"]
    assert await asyncio.to_thread(stopped.wait, 5), "the worker saw its step stopped"
    assert world.record(b.ran[0]["id"])["state"] == "done"


@aio
async def test_a_sheet_that_cannot_be_written_is_not_said_to_be_short_of_time(world, monkeypatch):
    import errno
    srv, b = world.server(answer_s=5), world.bridge()
    b.handlers["export_frames"] = capture()

    def full(*a, **k):
        raise OSError(errno.ENOSPC, "No space left on device")
    monkeypatch.setattr(media, "contact_sheet", full)
    out = await ok(srv, "export_frames", {})
    assert out["incomplete"] is True and out["sheet"] is None and len(out["frames"]) == 2
    assert [w["code"] for w in out["warnings"]] == ["sheet_skipped"] and out["warnings"][0]["message"] == tools.SHEET_SKIPPED["failed"]


@aio
async def test_a_frame_the_job_lists_that_is_not_on_disk_is_left_out_and_said_incomplete(world):
    srv, b = world.server(answer_s=5), world.bridge()

    def one_gone(a, j):
        out = capture()(a, j)
        out["frames"].append({"path": os.path.join(a["dir"], "frame_00099.png"), "frame": 99})      # never written
        return out
    b.handlers["export_frames"] = one_gone
    out = await ok(srv, "export_frames", {"sheet": False})
    assert [f["frame"] for f in out["frames"]] == [0, 12] and out["incomplete"] is True
    b.handlers["export_frames"] = capture()
    assert (await ok(srv, "export_frames", {"sheet": False}))["incomplete"] is False


@aio
async def test_export_frames_answers_still_running_then_wait_for_call(world):
    srv, b = world.server(), world.bridge()
    b.delay["export_frames"] = 0.8
    b.handlers["export_frames"] = capture()
    out = await ok(srv, "export_frames", {})
    assert out["still_running"] is True and out["stage"] == "capture" and sorted(out) == ["call_id", "stage", "still_running"]
    v = await ok(srv, "wait_for_call", {"call_id": out["call_id"], "timeout": 0})
    assert v["state"] == "running" and v["still_running"] is True
    v = await ok(srv, "wait_for_call", {"call_id": out["call_id"], "timeout": 5})
    assert v["state"] == "done" and v["tool"] == "export_frames" and v["result"]["sheet"] and len(b.ran) == 1
    await no(srv, "wait_for_call", {"call_id": "1700000000000-0000000a"}, "JobNotFound")
    for bad in ["../x", "%2F", "/etc/passwd", "1700000000000-0000000a\n"]:
        await no(srv, "wait_for_call", {"call_id": bad}, "InvalidParameter")
    await no(srv, "wait_for_call", {"call_id": out["call_id"], "timeout": 171}, "InvalidParameter")


# ---- the server's entry
@aio
async def test_the_server_entry(world):
    srv = world.server()
    assert [t.name for t in srv.list_tools()] == [t["name"] for t in catalog.TOOLS]
    assert all(t.title and t.output_schema and t.annotations for t in srv.list_tools())
    e = await no(srv, "no_such_tool", {}, "InvalidParameter")
    assert e.content() == {"error": {"type": "InvalidParameter", "message": "This server has no tool named no_such_tool."},
                           "outcome": "not_started", "changed": False, "started": False}
    from scenario_after_effects import tools_change
    assert set(tools.TOOLS) | set(tools_change.TOOLS) == set(catalog.BY_NAME), "every tool of the catalog is in the build"
    result, error = await srv.call("scenario_status", {}, "Claude Code <script>\n../x" + "y" * 80)
    names = world.ls("clients")
    assert names == ["pytest.json", "Claude Code script..x" + "y" * 27 + ".json"] or sorted(names)[0].startswith("Claude Code script..x")
    assert all("/" not in n and len(n) <= 53 for n in names)
