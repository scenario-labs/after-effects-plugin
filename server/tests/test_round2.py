"""The rules that came out of build review round 2: the comp a call may take, the map kept or
removed, one pixel job at a time and the caps on what is decoded, the file a probe reads, the frames of a sequence, what
another client may read, GLB keys, removal through held folders, the queue of one server, host messages, string lengths
counted as the bridge counts them, and the error list of every tool. Against the fake bridge: "tested offline"."""
import asyncio
import inspect
import json
import os
import re
import struct
import subprocess
import sys
import threading
import time
import zlib

import numpy as np
import pytest

from conftest import TOKEN, BridgeError, aio, until
from scenario_after_effects import catalog, media, probe, tools, tools_change
from scenario_after_effects.errors import ToolError
from test_probe import GLB_DOC, make_glb, media_dir, need, rgba_png  # noqa: F401  (media_dir is a fixture)
from test_tools_change import (BASE, DONE, LAYERS, LIGHT, LIT_BOX, SHADOW_BOX, SUN, frame, no, ok, on, one_shot, plate_capture,
                               plate_file, png, status, view_files, views_capture)

LIGHT_ARGS = {"sun": SUN, "plate_lit": LIT_BOX, "plate_shadow": SHADOW_BOX, "tilt": 6.5, "width": 512}
HOST_SRC = os.path.join(os.path.dirname(__file__), "..", "..", "host", "src")


def real(tmp_path):
    return os.path.realpath(str(tmp_path))


def refused_with(type, fn, *a, **kw):
    with pytest.raises(ToolError) as e:
        fn(*a, **kw)
    assert e.value.type == type, e.value.text()
    return e.value


def png_header(path, width, height, depth=8, color=6):
    """A PNG signature and IHDR chunk claiming a size, nothing after it: a decoder would have to be called to find out."""
    ihdr = struct.pack(">IIBBBBB", width, height, depth, color, 0, 0, 0)
    data = media.PNG_SIGNATURE + struct.pack(">I", 13) + b"IHDR" + ihdr + struct.pack(">I", zlib.crc32(b"IHDR" + ihdr))
    with open(path, "wb") as f:
        f.write(data + b"\x00" * 64)
    return str(path)


@pytest.fixture
def no_decode(monkeypatch):
    import cv2

    def boom(*a, **k):
        raise AssertionError("a decoder was called")
    monkeypatch.setattr(cv2, "imdecode", boom)


# ---- Skeptic 4: a remembered comp is not the comp of a call ------------------------------------------------------------
@aio
async def test_a_comp_only_remembered_by_the_bridge_is_not_taken(world, tmp_path):
    srv, b = on(world)
    b.handlers["scenario_status"] = lambda a, j: {"active_comp": {"id": 3, "name": "Main", "focused": False}, "project": {"path": None, "token": TOKEN}}
    f = png(os.path.join(real(tmp_path), "a.png"), frame(96, 54, (0, 0, 96, 54)))
    plate, _ = plate_file(real(tmp_path))
    for name, args in (("import_result", {"kind": "image", "path": f}), ("swap_placeholder", {"layer_id": 7, "path": f}),
                       ("fit_model", {"layer_id": 7}), ("add_environment_light", dict(LIGHT_ARGS, plate_path=plate))):
        b.ran.clear()
        e = await no(srv, name, args, "NoActiveComp")
        assert e.content()["outcome"] == "not_started" and [j["tool"] for j in b.ran] == ["scenario_status"], name
    # the single-job calls that name no comp are refused the same way, before their changing job (Skeptic round 3, 4)
    for name, args in (("tag_layer", {"layer_id": 7, "provenance": {"asset_id": "asset_abc123"}}),
                       ("swap_placeholder", {"layer_id": 7, "item_id": 4}), ("fit_model", {"layer_id": 7, "recenter": False})):
        b.ran.clear()
        e = await no(srv, name, args, "NoActiveComp")
        assert e.content()["outcome"] == "not_started" and [j["tool"] for j in b.ran] == ["scenario_status"], name
    # a comp named by id is the call's comp, focused or not: the read job only says which project is open
    b.ran.clear()
    b.handlers["import_result"] = lambda a, j: dict(BASE)
    await ok(srv, "import_result", {"kind": "image", "path": f, "comp_id": 3})
    assert [j["tool"] for j in b.ran] == ["scenario_status", "import_result"] and b.ran[1]["args"]["project_token"] == TOKEN
    # a project item tagged without a layer needs no comp: no active comp is asked for
    b.ran.clear()
    b.handlers["tag_layer"] = lambda a, j: dict(BASE)
    await ok(srv, "tag_layer", {"item_id": 4, "provenance": {"asset_id": "asset_abc123"}})
    assert [j["tool"] for j in b.ran] == ["scenario_status", "tag_layer"]
    assert b.ran[1]["args"] == {"item_id": 4, "provenance": {"asset_id": "asset_abc123"}, "project_token": TOKEN}


# ---- Skeptic 5, QA 4: the map stays once the changing job may have used it --------------------------------------------
def _maps(world):
    return [n for n in os.listdir(world.mb.dir("imports")) if n.endswith(".hdr")]


@aio
async def test_the_map_stays_when_the_server_stops_during_the_changing_job(world, tmp_path):
    srv, b = on(world)
    plate, _ = plate_file(real(tmp_path))
    b.delay["add_environment_light"] = 3
    b.handlers["add_environment_light"] = lambda a, j: dict(LIGHT)
    task = asyncio.get_running_loop().create_task(srv.call("add_environment_light", dict(LIGHT_ARGS, plate_path=plate), "pytest"))
    await until(lambda: any(c.changing_written for c in srv.engine.calls.values()) and world.ls("inbox") == [], 10)
    await srv.engine.close()                    # the client quits: the call's task is cancelled
    task.cancel()
    await asyncio.sleep(0.2)
    assert len(_maps(world)) == 1, "After Effects may hold a light whose source is this map"
    b.dead = True


@aio
async def test_the_map_stays_on_a_timeout_of_the_changing_job(world, tmp_path):
    srv, b = on(world, limits={"add_environment_light": 2.5})
    plate, _ = plate_file(real(tmp_path))
    b.delay["add_environment_light"] = 4
    b.handlers["add_environment_light"] = lambda a, j: dict(LIGHT)
    e = await no(srv, "add_environment_light", dict(LIGHT_ARGS, plate_path=plate), "Timeout")
    assert e.content()["outcome"] == "unknown" and e.content()["started"] is True
    assert len(_maps(world)) == 1


@aio
async def test_a_map_written_after_its_step_stopped_is_removed(world, tmp_path, monkeypatch):
    srv, b = on(world)
    plate, _ = plate_file(real(tmp_path))
    monkeypatch.setattr(tools_change, "MAP_LIMIT_S", 0.4)
    write = tools_change._MapPlace.write
    done = threading.Event()

    def late(self, name, data):
        try:
            time.sleep(0.8)                     # the step is stopped while this thread still works
            write(self, name, data)
        finally:
            done.set()
    monkeypatch.setattr(tools_change._MapPlace, "write", late)
    e = await no(srv, "add_environment_light", dict(LIGHT_ARGS, plate_path=plate), "Timeout")
    assert e.content()["outcome"] == "not_started"
    assert await asyncio.to_thread(done.wait, 5), "the late write was reached and ended"
    await asyncio.sleep(0.2)
    assert _maps(world) == [] and b.ran == []

    wrote = threading.Event()

    def after(self, name, data):
        write(self, name, data)
        wrote.set()                             # the map is on disk
        time.sleep(0.8)                         # stopped right after the file was written
    monkeypatch.setattr(tools_change._MapPlace, "write", after)
    await no(srv, "add_environment_light", dict(LIGHT_ARGS, plate_path=plate), "Timeout")
    assert await asyncio.to_thread(wrote.wait, 5), "the map was written before its step was stopped"
    await asyncio.sleep(1.0)
    assert _maps(world) == []


# ---- Skeptic 6, Security 4, QA 6 and 7: one pixel job at a time, every cap on what is decoded --------------------------
class _Call:
    def __init__(self):
        self.cancelled = False

    def left_s(self):
        return 30.0

    def _stopped(self, type):
        return ToolError(type)


@aio
async def test_two_pixel_steps_never_run_side_by_side(world):
    inside, most = [0], [0]

    def work(cancelled):
        inside[0] += 1
        most[0] = max(most[0], inside[0])
        time.sleep(0.2)
        inside[0] -= 1
        return True
    await asyncio.gather(*[tools_change._bounded(_Call(), 5, work) for _ in range(3)])
    assert most[0] == 1


@aio
async def test_a_pixel_step_stopped_while_it_waits_for_the_lock_never_starts(world):
    ran = []
    media.PIXEL_WORK.acquire()                  # another pixel job holds the lock past this step's limit
    try:
        with pytest.raises(ToolError) as e:
            await tools_change._bounded(_Call(), 0.3, lambda cancelled: ran.append(1))
        assert e.value.type == "Timeout"
    finally:
        media.PIXEL_WORK.release()              # let go while the stopped worker still waits for it
    await asyncio.sleep(0.5)
    assert ran == [], "a worker that gets the lock after its step was stopped does no work"


def test_a_discard_on_the_event_loop_never_waits_for_a_map_being_written(tmp_path, monkeypatch):
    d = real(tmp_path)
    place = tools_change._MapPlace(d)
    writing, finish = threading.Event(), threading.Event()
    real_fdopen = os.fdopen

    def slow_fdopen(fd, *a, **k):
        f = real_fdopen(fd, *a, **k)

        class Slow:
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                f.close()

            def write(self, data):
                writing.set()
                finish.wait(5)                  # a disk that takes its time
                return f.write(data)
        return Slow()
    monkeypatch.setattr(tools_change.os, "fdopen", slow_fdopen)
    worker = threading.Thread(target=place.write, args=("environment_x.hdr", b"map"))
    worker.start()
    assert writing.wait(5)
    monkeypatch.undo()
    t0 = time.monotonic()
    place.discard(wait=False)                   # what the call's end does on the event loop
    assert time.monotonic() - t0 < 0.5 and place.dead
    assert os.path.exists(os.path.join(d, "environment_x.hdr")), "the write is still going on"
    finish.set()
    worker.join(5)
    assert not worker.is_alive() and os.listdir(d) == [], "the writer took its own file back once its write ended"


@aio
async def test_the_gates_of_a_capture_and_the_contact_sheet_hold_the_pixel_lock(world, tmp_path, monkeypatch):
    srv, b = on(world)
    srv.engine.t.answer_s = 60
    files, opts = view_files(os.path.join(real(tmp_path), "src"))
    b.handlers["capture_views"] = views_capture(files, frames=(0,))
    held = []
    judge = tools_change._judge

    def spy(*a, **k):
        held.append(media.PIXEL_WORK.locked())
        return judge(*a, **k)
    monkeypatch.setattr(tools_change, "_judge", spy)
    out = await ok(srv, "check_integration", dict(LAYERS, **opts, neutral_comp_id=8, frames=[0]))
    assert held == [True] and len(out["frames"]) == 1
    # the gates passed their limit: the call is done and incomplete, as before the lock
    monkeypatch.setattr(tools_change, "_judge", lambda *a, **k: time.sleep(1.5) or ([], False))
    monkeypatch.setattr(catalog, "GATES_LIMIT_S", 0.3)
    monkeypatch.setattr(tools_change, "_bounded", _short(tools_change._bounded))
    out = await ok(srv, "check_integration", dict(LAYERS, **opts, neutral_comp_id=8, frames=[0]))
    assert out["incomplete"] is True and out["verdict"] == "incomplete" and out["frames"] == []
    # the contact sheet
    sheet = []
    made = media.contact_sheet
    monkeypatch.setattr(media, "contact_sheet", lambda *a, **k: sheet.append(media.PIXEL_WORK.locked()) or made(*a, **k))
    src = png(os.path.join(real(tmp_path), "f.png"), frame(96, 54, (0, 0, 96, 54)))
    assert await tools._sheet([{"path": src, "frame": 0}], os.path.join(real(tmp_path), "sheet.png"), 200, {}, [], 5) is None
    assert sheet == [True]


def _short(bounded):
    async def b(call, limit_s, fn, *args):
        return await bounded(call, min(limit_s, 0.5), fn, *args)
    return b


def test_each_decode_cap_holds_before_any_decoder_runs(tmp_path, no_decode):
    # png_info and read_rgba: 36 million pixels
    over = png_header(tmp_path / "over.png", 6001, 6000)
    with pytest.raises(media.MediaError):
        media.png_info(over)
    with pytest.raises(media.MediaError):
        media.read_rgba(over)
    assert media.png_info(png_header(tmp_path / "at.png", 6000, 6000))["width"] == 6000
    # read_jpeg: 36 million pixels, the size read from the bytes it decodes
    jpg = tmp_path / "over.jpg"
    jpg.write_bytes(b"\xff\xd8\xff\xc0" + struct.pack(">HBHHB", 17, 8, 6000, 6001, 3) + b"\x01\x11\x00\x02\x11\x00\x03\x11\x00" + b"\x00" * 64)
    assert media.jpeg_size(jpg.read_bytes()) == (6001, 6000)
    with pytest.raises(media.MediaError):
        media.read_jpeg(str(jpg), 6001, 6000)
    with pytest.raises(media.MediaError):
        media.read_jpeg(str(jpg), 100, 100)             # a size the caller read elsewhere is not the size of these bytes
    # a view of check_integration: 4096 x 4096
    view = png_header(tmp_path / "view.png", 4097, 4096)
    refused_with("TooLarge", tools_change._view_size, view)
    refused_with("KindMismatch", tools_change._view_file, view, None)
    refused_with("Internal", tools_change._read_frame, view, None, tools_change.GATE_VIEW_MAX_PIXELS)
    # the probe's alpha decode reads the size again from the bytes it decodes
    small = rgba_png(tmp_path / "small.png", 16, 12)
    refused_with("KindMismatch", probe._alpha_plane, small, "png", {"has_alpha": True, "width": 8, "height": 8})


def test_a_frame_is_read_once(tmp_path, monkeypatch):
    src = png(os.path.join(str(tmp_path), "f.png"), frame(32, 18, (0, 0, 32, 18)))
    opened = []
    real_open = media.open_regular
    monkeypatch.setattr(media, "open_regular", lambda p: opened.append(p) or real_open(p))
    rgba, info = media.read_png(src)
    assert opened == [src] and rgba.shape == (18, 32, 4) and info["width"] == 32


@aio
async def test_every_captured_view_of_every_row_is_size_checked(world, tmp_path, monkeypatch):
    srv, b = on(world)
    srv.engine.t.answer_s = 60
    files, opts = view_files(os.path.join(real(tmp_path), "src"))
    base = views_capture(files)
    w, h = media.png_info(files["composite"])["width"], media.png_info(files["composite"])["height"]
    monkeypatch.setattr(tools_change, "GATE_VIEW_MAX_PIXELS", w * h)

    def bigger_neutral(args, job):
        out = base(args, job)
        p = out["frames"][1]["views"]["neutral"]        # the second row's neutral view, from a comp of another size
        png(p, frame(w + 8, h, (0, 0, 8, 8)))
        return out
    b.handlers["capture_views"] = bigger_neutral
    judged = []
    judge = tools_change._judge
    monkeypatch.setattr(tools_change, "_judge", lambda *a, **k: judged.append(1) or judge(*a, **k))
    await no(srv, "check_integration", dict(LAYERS, **opts, neutral_comp_id=8, frames=[0, 47]), "TooLarge")
    assert judged == [], "no gate ran"


@aio
async def test_fewer_frames_judged_than_captured_is_incomplete(world, tmp_path, monkeypatch):
    srv, b = on(world)
    srv.engine.t.answer_s = 60
    files, opts = view_files(os.path.join(real(tmp_path), "src"))
    b.handlers["capture_views"] = views_capture(files)
    judge = tools_change._judge
    monkeypatch.setattr(tools_change, "_judge", lambda sets, *a: judge(sets[:1], *a))
    out = await ok(srv, "check_integration", dict(LAYERS, **opts, neutral_comp_id=8, frames=[0, 47]))
    assert len(out["frames"]) == 1 and out["incomplete"] is True and out["verdict"] == "incomplete"


def test_opencv_refuses_what_is_over_its_own_limit_once_the_server_has_prepared(tmp_path):
    home = tmp_path / "home"
    home.mkdir()
    big = tmp_path / "big.png"
    w, h = 8193, 8192                           # one column over 8192 x 8192
    raw = (b"\x00" + b"\x00" * w) * h
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 0, 0, 0, 0)
    idat = zlib.compress(raw, 6)

    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))
    big.write_bytes(media.PNG_SIGNATURE + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b""))
    code = ("import sys\nimport scenario_after_effects.__main__ as m\nassert 'cv2' not in sys.modules\n%s"
            "import os, cv2, numpy as np\ndata = np.fromfile(%r, dtype=np.uint8)\n"
            "try:\n    img = cv2.imdecode(data, cv2.IMREAD_UNCHANGED)\nexcept cv2.error:\n    img = None\n"
            "print(os.environ.get('OPENCV_IO_MAX_IMAGE_PIXELS'), img is None)\n")
    env = {"HOME": str(home), "LANG": "en_US.UTF-8"}
    run = subprocess.run([sys.executable, "-I", "-c", code % ("m._prepare()\n", str(big))], env=env, capture_output=True, text=True, timeout=120)
    assert run.returncode == 0, run.stderr
    assert run.stdout.split() == ["67108864", "True"]
    # the same decode without the limit: OpenCV's default lets it through, so the limit is what refused it above
    run = subprocess.run([sys.executable, "-I", "-c", code % ("", str(big))], env=env, capture_output=True, text=True, timeout=120)
    assert run.returncode == 0, run.stderr
    assert run.stdout.split() == ["None", "False"]


# ---- Skeptic 8a, Security 1: a file still being written is refused -----------------------------------------------------
@aio
async def test_a_file_that_never_stops_changing_is_refused(world, tmp_path):
    srv, b = on(world, settle_s=0.6)
    f = png(os.path.join(real(tmp_path), "a.png"), frame(96, 54, (0, 0, 96, 54)))
    stop = threading.Event()

    def writer():
        while not stop.is_set():
            os.utime(f, None)
            time.sleep(0.1)
    t = threading.Thread(target=writer, daemon=True)
    t.start()
    try:
        b.handlers["import_result"] = lambda a, j: dict(BASE)
        e = await no(srv, "import_result", {"kind": "image", "path": f}, "FileChanged")
        assert "still being written" in e.message and e.content()["outcome"] == "not_started"
        assert [j["tool"] for j in b.ran] == []
    finally:
        stop.set()
        t.join()


@aio
async def test_the_newest_of_several_files_is_waited_for(world, tmp_path):
    srv, b = on(world, settle_s=1.0)
    d = real(tmp_path)
    old = png(os.path.join(d, "a.png"), frame(96, 54, (0, 0, 96, 54)))
    os.utime(old, (time.time() - 60, time.time() - 60))
    fresh = png(os.path.join(d, "b.png"), frame(96, 54, (0, 0, 40, 54)))
    ages = {}

    def handler(a, j):
        ages["s"] = min(time.time() - os.stat(p).st_mtime for p in a["paths"])
        return dict(BASE)
    b.handlers["import_result"] = handler
    await ok(srv, "import_result", {"kind": "layer_split", "paths": [old, fresh]})
    assert ages["s"] >= 1.0


@aio
async def test_a_file_replaced_by_another_of_the_same_size_and_time_is_not_imported(world, tmp_path, monkeypatch):
    srv, b = on(world)
    d = real(tmp_path)
    f = png(os.path.join(d, "a.png"), frame(96, 54, (0, 0, 96, 54)))
    twin = os.path.join(d, "twin.png")
    with open(f, "rb") as src, open(twin, "wb") as dst:
        dst.write(src.read())
    st = os.stat(f)
    os.utime(twin, ns=(st.st_atime_ns, st.st_mtime_ns))
    read = probe.probe

    def swap(path, kind, **kw):
        out = read(path, kind, **kw)
        os.rename(twin, f)                      # another file, same size, same time
        return out
    monkeypatch.setattr(probe, "probe", swap)
    b.handlers["import_result"] = lambda a, j: dict(BASE)
    await no(srv, "import_result", {"kind": "image", "path": f}, "FileChanged")
    assert b.ran == []


# ---- Skeptic 8c, Security 5: each frame of a sequence is looked at ------------------------------------------------------
def _seq(folder, n=3):
    os.makedirs(folder)
    for i in range(1, n + 1):
        rgba_png(os.path.join(folder, "shot_%04d.png" % i))
    return os.path.join(folder, "shot_0001.png")


def test_a_frame_that_is_not_a_regular_file_or_not_downloaded_is_refused(tmp_path, monkeypatch):
    first = _seq(str(tmp_path / "fifo"))
    os.mkfifo(str(tmp_path / "fifo" / "shot_0004.png"))
    refused_with("SequenceNotAlone", probe.probe, first, "video", sequence=True)
    first = _seq(str(tmp_path / "cloud"))
    cloud = os.path.join(str(tmp_path / "cloud"), "shot_0002.png")
    lstat = os.lstat

    class Flagged:
        def __init__(self, st):
            self._st = st

        def __getattr__(self, k):
            if k == "st_flags":
                return getattr(self._st, "st_flags", 0) | media.SF_DATALESS
            return getattr(self._st, k)
    monkeypatch.setattr(probe.os, "lstat", lambda p, *a, **k: Flagged(lstat(p)) if os.fspath(p) == cloud else lstat(p, *a, **k))
    e = refused_with("FileNotFound", probe.probe, first, "video", sequence=True)
    assert "cloud" in e.message


# ---- Security 2: one open per probe, never waiting on a FIFO -----------------------------------------------------------
def _never_blocks(fn, *a):
    out = {}

    def run():
        try:
            out["value"] = fn(*a)
        except BaseException as e:
            out["error"] = e
    t = threading.Thread(target=run, daemon=True)
    t.start()
    t.join(3)
    return not t.is_alive(), out


def test_a_fifo_is_refused_at_once_by_every_reader(tmp_path):
    fifo = str(tmp_path / "f.png")
    os.mkfifo(fifo)
    try:
        for fn in (media.png_info, media.read_rgba, probe._open, lambda p: media.read_jpeg(p, 8, 8), probe.sniff):
            ended, out = _never_blocks(fn, fifo)
            assert ended, "a reader waited on a FIFO"
            assert "value" not in out or out["value"] is None
    finally:
        try:                                    # a reader still waiting (a regression) is let go
            os.close(os.open(fifo, os.O_WRONLY | os.O_NONBLOCK))
        except OSError:
            pass


@aio
async def test_a_fifo_swapped_in_during_the_probe_never_holds_the_pixel_lock(world, tmp_path, monkeypatch):
    srv, b = on(world)
    d = real(tmp_path)
    f = png(os.path.join(d, "a.png"), frame(96, 54, (0, 0, 96, 54), alpha=0.5))
    header = probe._image_header

    def swap(path, fmt, head):
        out = header(path, fmt, head)
        os.unlink(path)
        os.mkfifo(path)                         # every later reader of the path would wait on it
        return out
    monkeypatch.setattr(probe, "_image_header", swap)
    b.handlers["import_result"] = lambda a, j: dict(BASE)
    t0 = time.monotonic()
    e = await no(srv, "import_result", {"kind": "image", "path": f})
    assert e.type in ("FileChanged", "FileNotFound") and time.monotonic() - t0 < 10
    assert not media.PIXEL_WORK.locked() and b.ran == []


def test_every_reader_of_one_probe_reads_the_file_that_was_opened(tmp_path, monkeypatch):
    f = rgba_png(tmp_path / "a.png", 16, 12)
    other = rgba_png(tmp_path / "other.png", 40, 30)
    header = probe._image_header

    def swap(path, fmt, head):
        out = header(path, fmt, head)
        os.rename(other, path)                  # the alpha decode would read a file of another size
        return out
    monkeypatch.setattr(probe, "_image_header", swap)
    facts = probe.probe(f, "image")
    assert (facts["width"], facts["height"], facts["top_alpha"]) == (16, 12, 255)


def test_ffmpeg_reads_the_file_the_probe_opened(tmp_path, monkeypatch, media_dir):
    src = need(media_dir, "mov") if "mov" in media_dir else need(media_dir, "mp4")
    ext = os.path.splitext(src)[1]
    f = str(tmp_path / ("v" + ext))
    with open(src, "rb") as a, open(f, "wb") as b:
        b.write(a.read())
    want = probe.probe(f, "video")
    drefs = probe._check_drefs
    runs = []

    def swap(path, size):
        drefs(path, size)
        with open(str(tmp_path / "junk"), "wb") as j:
            j.write(b"\x00\x00\x00\x08free" * 64)
        os.rename(str(tmp_path / "junk"), path)     # ffmpeg, run on the path, would read this
    run = subprocess.run

    def spy(args, **kw):
        runs.append([a for a in args if a.startswith("file:")])
        return run(args, **kw)
    monkeypatch.setattr(probe, "_check_drefs", swap)
    monkeypatch.setattr(probe.subprocess, "run", spy)
    facts = probe.probe(f, "video")
    assert facts == want and facts["width"] == 64 and facts["frames"] > 0
    assert runs and all(r[0].startswith("file:/dev/fd/") for r in runs)


# ---- Security 6: another client's call ---------------------------------------------------------------------------------
@aio
async def test_a_call_is_read_only_by_the_client_that_started_it(world):
    srv, b = world.server(answer_s=0.2, owner=7001), world.bridge()
    b.delay["read_tags"] = 1.0
    b.handlers["read_tags"] = lambda a, j: {"layers": []}
    first = await ok(srv, "read_tags", {})
    cid = first["call_id"]
    # while it runs: the other client sees the tool and its age, not the id
    await until(lambda: b.job is not None and b.job.get("call") == cid)
    other, _ = await srv.call("scenario_status", {}, "other-agent")
    mine, _ = await srv.call("scenario_status", {}, "pytest")
    assert "call_id" not in other["busy"] and other["busy"]["tool"] == "read_tags" and mine["busy"]["call_id"] == cid
    _, e = await srv.call("wait_for_call", {"call_id": cid, "timeout": 3}, "other-agent")
    assert e is not None and e.type == "JobNotFound"
    out, e = await srv.call("wait_for_call", {"call_id": cid, "timeout": 3}, "pytest")
    assert e is None and out["state"] == "done"
    # the record, read by another server: never for another client, and for the same client only once the server that
    # wrote it is gone (Security round 3, 10: two sessions of one client say the same name)
    other_eng = world.engine(owner=7002)
    for name in ("other-agent", "pytest"):
        with pytest.raises(ToolError) as x:
            await other_eng.wait(cid, 0, name)
        assert x.value.type == "JobNotFound", name
    world.sys.alive.discard(srv.engine.owner["pid"])
    with pytest.raises(ToolError) as x:
        await other_eng.wait(cid, 0, "other-agent")
    assert x.value.type == "JobNotFound"
    assert (await other_eng.wait(cid, 0, "pytest"))["state"] == "done"


# ---- Security 7, QA 5: GLB keys ----------------------------------------------------------------------------------------
def _glb_text(path, text):
    body = text.encode() + b" " * (-len(text.encode()) % 4)
    data = struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(body) + 8 + 8) + struct.pack("<I4s", len(body), b"JSON") + body \
        + struct.pack("<I4s", 8, b"BIN\x00") + b"\x00" * 8
    with open(path, "wb") as f:
        f.write(data)
    return str(path)


def test_a_glb_key_or_string_with_a_null_or_a_hidden_uri_is_refused(tmp_path):
    clean = json.dumps(GLB_DOC)
    for i, extra in enumerate(('"uri\\u0000": "smb://h/x.bin"', '"u\\u0001ri": "x.bin"', '"name": "a\\u0000b"', '"k\\u0000": 1')):
        text = clean[:-1] + ', "extras": {%s}}' % extra
        refused_with("NotAModel", probe.probe, _glb_text(tmp_path / ("k%d.glb" % i), text), "model3d")
    assert probe.probe(make_glb(tmp_path / "ok.glb", GLB_DOC), "model3d")["meshes"] == 2


def test_a_glb_whose_first_copy_of_a_key_holds_the_uri_is_not_a_model(tmp_path):
    """A reader that keeps the first of two equal keys would open the other file; Python keeps the last, clean one."""
    text = '{"buffers": [{"byteLength": 8, "uri": "../../elsewhere.bin"}], ' + json.dumps(GLB_DOC)[1:]
    assert json.loads(text)["buffers"] == [{"byteLength": 8}]
    e = refused_with("NotAModel", probe.probe, _glb_text(tmp_path / "first.glb", text), "model3d")
    assert "same key twice" in e.message, "refused for the repeated key, whichever copy a check would read first"


# ---- Security 8: what is made through a held folder is removed through it ----------------------------------------------
def test_the_map_and_its_folders_are_removed_through_the_held_folders(tmp_path):
    d = real(tmp_path)
    os.makedirs(os.path.join(d, "show"))
    place = tools_change._beside_project(os.path.join(d, "show"), "20261126")
    assert place is not None and len(place.made) == 3
    place.write("environment_x.hdr", b"map")
    # after the checks, a level is swapped for a link to a folder holding a file of the same name
    os.rename(os.path.join(d, "show", "Scenario"), os.path.join(d, "moved"))
    decoy = os.path.join(d, "decoy", "environment_map", "20261126")
    os.makedirs(decoy)
    with open(os.path.join(decoy, "environment_x.hdr"), "wb") as f:
        f.write(b"not the call's")
    os.symlink(os.path.join(d, "decoy"), os.path.join(d, "show", "Scenario"))
    place.discard()
    assert os.path.isfile(os.path.join(decoy, "environment_x.hdr")), "nothing is removed through the link"
    assert not os.path.exists(os.path.join(d, "moved", "environment_map")), "the call's own map and folders are gone"


def test_a_scenario_folder_is_never_made_through_a_link(tmp_path):
    d = real(tmp_path)
    os.makedirs(os.path.join(d, "real"))
    os.symlink(os.path.join(d, "real"), os.path.join(d, "out"))
    refused_with("FileNotFound", tools._new_folder, os.path.join(d, "out"), "scenario-1")
    assert os.listdir(os.path.join(d, "real")) == []
    assert tools._new_folder(os.path.join(d, "real"), "scenario-1") == os.path.join(d, "real", "scenario-1")
    refused_with("FileExists", tools._new_folder, os.path.join(d, "real"), "scenario-1")


# ---- Security 9: the queue of one server, host messages ----------------------------------------------------------------
@aio
async def test_a_server_with_two_jobs_waiting_refuses_a_third_call(world):
    srv, b = world.server(answer_s=0.1), world.bridge()
    b.handlers["read_tags"] = lambda a, j: {"layers": []}
    b.paused = True
    for _ in range(2):
        out = await ok(srv, "read_tags", {})
        assert out["still_running"] is True
    assert len(world.ls("inbox")) == 2
    e = await no(srv, "read_tags", {}, "AfterEffectsBusy")
    assert "two jobs" in e.message or "2 jobs" in e.message
    assert len(world.ls("inbox")) == 2
    b.paused = False
    await until(lambda: world.ls("inbox") == [], 5)
    await ok(srv, "read_tags", {})


@aio
async def test_a_host_message_shows_no_path_the_call_did_not_send(world, tmp_path):
    srv, b = on(world)
    f = png(os.path.join(real(tmp_path), "a.png"), frame(96, 54, (0, 0, 96, 54)))

    def fail(a, j):
        raise BridgeError("ImportFailed", 'After Effects: cannot import "%s" next to "/Users/someone/Secret Show/plate.mov"' % a["path"])
    b.handlers["import_result"] = fail
    e = await no(srv, "import_result", {"kind": "image", "path": f}, "ImportFailed")
    assert f in e.message and "Secret Show" not in e.message and "/Users/someone" not in e.message and "<path>" in e.message


def test_a_file_inside_a_folder_the_call_sent_is_not_shown():
    from scenario_after_effects.errors import scrub_paths
    assert scrub_paths('cannot write "/sent/dir/Secret Show.mov".', ["/sent/dir"]) == 'cannot write "/sent/dir<path>".'
    assert scrub_paths('cannot write /sent/dir/Secret Show.mov', ["/sent/dir"]) == 'cannot write /sent/dir<path>'
    assert scrub_paths('wrote /sent/dir and "/sent/dir"', ["/sent/dir"]) == 'wrote /sent/dir and "/sent/dir"'


# ---- QA 3: a later step that fails after an earlier one left something ---------------------------------------------------
@aio
async def test_a_later_step_that_fails_keeps_what_an_earlier_step_left(world):
    b, eng = world.bridge(), world.engine(limits={"export_frames": 5})
    b.handlers["read_tags"] = lambda a, j: {"layers": []}
    b.env_extra["read_tags"] = {"stayed": ["Layer 5 stays hidden."]}

    def fail(a, j):
        raise BridgeError("FrameTimeout", "no frame", outcome="rolled_back", changed=False, stayed=["Layer 6 stays locked."])
    b.handlers["export_frames"] = fail

    async def steps(call):
        await call.host("read_tags", {}, "read", kind="read")
        return await call.host("export_frames", {}, "capture", kind="capture")
    with pytest.raises(ToolError) as e:
        await eng.answer(eng.start("export_frames", "pytest", steps))
    c = e.value.content()
    assert c["outcome"] == "partial" and c["changed"] is True and c["stayed"] == ["Layer 5 stays hidden.", "Layer 6 stays locked."]


# ---- QA 8: string lengths counted as the bridge counts them ------------------------------------------------------------
@aio
async def test_a_name_too_long_for_the_bridge_is_refused_by_the_server(world):
    srv, b = on(world)
    limit = catalog.BY_NAME["tag_layer"]["inputSchema"]["properties"]["comp_name"]
    limit = next(s["maxLength"] for s in limit.get("anyOf", [limit]) if "maxLength" in s)
    emoji = "\U0001F600" * 200                  # 200 characters, 400 UTF-16 units
    assert len(emoji) <= limit < len(emoji) * 2
    e = await no(srv, "tag_layer", {"comp_name": emoji, "layer_id": 7, "provenance": {"asset_id": "a"}}, "InvalidParameter")
    assert e.message.startswith("comp_name is out of range (maxLength") and b.ran == [] and world.ls("inbox") == []
    assert b.refused_by_schema == []
    from scenario_after_effects.validate import utf16_units
    assert utf16_units("a\ud800b") == 3 and utf16_units("\U0001F600") == 2


# ---- QA 9: the error list of every tool holds what its jobs can answer ---------------------------------------------------
def _host_raises():
    text = ""
    for n in sorted(os.listdir(HOST_SRC)):
        if n.endswith(".jsx") and n not in ("80_panel.jsx", "95_test.jsx"):
            with open(os.path.join(HOST_SRC, n), encoding="utf-8") as f:
                text += f.read() + "\n"

    def body(i):
        j, depth = text.index("{", i), 0
        for k in range(j, len(text)):
            depth += {"{": 1, "}": -1}.get(text[k], 0)
            if depth == 0:
                return text[j:k + 1]
    funcs = {}
    for m in re.finditer(r"function\s+(\w+)\s*\(|SCN\.tools\.(\w+)\s*=\s*function\s*\(|\b(\w+)\s*:\s*function\s*\(", text):
        key = "tool:" + m.group(2) if m.group(2) else (m.group(1) or m.group(3))
        funcs.setdefault(key, []).append(body(m.end()))

    def raised(key, seen):
        if key in seen:
            return set()
        seen.add(key)
        out = set()
        for b in funcs.get(key, []):
            out |= set(re.findall(r'SCN\.fail\(\s*"(\w+)"', b))
            code = re.sub(r'"(?:\\.|[^"\\])*"', '""', b)            # names inside text are not calls
            for c in set(re.findall(r"\b(\w+)\s*\(", code)):
                if c in funcs:
                    out |= raised(c, seen)
        return out
    return {t: raised("tool:" + t, set()) for t in catalog.HOST}


def test_every_tool_lists_every_error_its_jobs_can_answer():
    by_host = _host_raises()
    assert by_host["fit_probe"] >= {"FileNotFound", "FileExists", "NetworkPath", "PathNotAbsolute"}

    def jobs_of(fn, module, seen=None):
        seen = set() if seen is None else seen
        if fn in seen:
            return set()
        seen.add(fn)
        src = inspect.getsource(fn)
        found = set(re.findall(r'\.host\(\s*"(\w+)"', src))
        for name, other in vars(module).items():
            if inspect.isfunction(other) and other.__module__ == module.__name__ and other is not fn and re.search(r"\b%s\b" % re.escape(name), src):
                found |= jobs_of(other, module, seen)
        return found
    for module in (tools, tools_change):
        for name, fn in module.TOOLS.items():
            if name == "scenario_status":
                continue                        # it answers connected false with the reason
            can = set().union(*[by_host[j] for j in jobs_of(fn, module)]) if jobs_of(fn, module) else set()
            missing = can - set(catalog.BY_NAME[name]["errors"])
            assert not missing, "%s can answer %s through its jobs, which its error list does not name" % (name, sorted(missing))


# ---- QA 13, 15, 16 ------------------------------------------------------------------------------------------------------
@aio
async def test_a_quantized_capture_makes_the_map_unreliable(world):
    srv, b = on(world)
    b.handlers["scenario_status"] = status()
    b.handlers["add_environment_light"] = lambda a, j: dict(LIGHT)
    b.handlers["export_frames"] = plate_capture(bpc=32, depth=16, quantized=True)
    out = await ok(srv, "add_environment_light", dict(LIGHT_ARGS, comp_id=3, plate_layer_id=9, frame=4))
    assert out["measured"]["reliable"] is False and "quantized_capture" in [w["code"] for w in out["warnings"]]


def test_encode_reduces_one_pixel_over_and_keeps_edge_colour(tmp_path):
    d = real(tmp_path)
    home = os.path.join(d, "home")
    os.makedirs(home)
    state = ["--bpc", "8", "--linear", "0", "--engine", "adobe", "--working-space", "", "--quantized", "0"]
    src = png(os.path.join(d, "wide.png"), frame(321, 100, (0, 0, 321, 100)))
    code, out, err = one_shot(home, "encode", *state, "--max-side", "320", src, os.path.join(d, "w.png"))
    assert code == 0 and out["reduced"] is True and out["width"] == 320
    # red on a transparent black border, reduced 4 to 1: a cell half covered keeps its red, at half alpha
    edge = png(os.path.join(d, "edge.png"), frame(256, 256, (10, 10, 236, 236), rgb=(1.0, 0.0, 0.0)))
    code, out, err = one_shot(home, "encode", *state, "--max-side", "64", edge, os.path.join(d, "e.png"))
    assert code == 0 and out["width"] == 64
    rgba = media.read_rgba(os.path.join(d, "e.png"))
    a = rgba[2, 32, 3]
    assert 0.3 < a < 0.7 and rgba[2, 32, 0] > 0.95, (float(a), float(rgba[2, 32, 0]))


def test_a_client_name_is_short_and_plain():
    from scenario_after_effects.server import client_name
    assert client_name("x" * 200) == "x" * 48
    assert client_name("Claude\x00\n\x1b[31m Code") == "Claude31m Code"
    assert client_name("‮\ud800") == "unknown"


@aio
async def test_the_client_name_a_job_carries_is_the_filtered_one(world):
    srv, b = world.server(answer_s=5), world.bridge()
    b.handlers["read_tags"] = lambda a, j: {"layers": []}
    out, e = await srv.call("read_tags", {}, "agent\n" + "y" * 200)
    assert e is None and b.ran[0]["client"] == ("agent" + "y" * 200)[:48]


@pytest.mark.parametrize("mode", ["legacy", "auto"])
def test_a_session_gives_the_job_the_name_the_client_gave(world, mode, monkeypatch):
    """With a handshake (legacy) and without one (auto: protocol 2026-07-28, the name comes with each request), in process."""
    import mcp.server._otel as otel
    from mcp import Client
    from mcp.types import Implementation
    spans = []
    monkeypatch.setattr(otel, "otel_span", lambda *a, **k: spans.append(k.get("name")))

    async def session(name):
        srv, b = world.server(answer_s=5), world.bridge()
        b.handlers["read_tags"] = lambda a, j: {"layers": []}
        info = Implementation(name=name, version="1") if name else None
        async with Client(srv.mcp, mode=mode, client_info=info) as c:
            listed = await c.list_tools()
            out = await c.call_tool("read_tags", {})
            bad = await c.call_tool("read_tags", {"scope": "galaxy"})
            return c.protocol_version, listed, out, bad, b.ran

    version, listed, out, bad, ran = asyncio.run(session("agent\n" + "y" * 200))
    assert version == ("2025-11-25" if mode == "legacy" else "2026-07-28")
    assert [t.name for t in listed.tools] == [t["name"] for t in catalog.TOOLS]
    assert out.is_error is False and json.loads(out.content[0].text) == out.structured_content
    assert bad.is_error is True and bad.structured_content["error"]["type"] == "InvalidParameter", "the server checks the arguments itself"
    assert [j["client"] for j in ran] == [("agent" + "y" * 200)[:48]], "one job, under the filtered name"
    assert spans == [], "the library's tracing step is not in the server's request path"
