"""The tools of the local server, M2: tag_layer, import_result, swap_placeholder, fit_model, add_environment_light,
check_integration (SPEC 3.2).

Each tool is `async fn(server, args, client)`; args already passed validate.clean. Order of the checks (SPEC 3.1): arguments
and groups; path form; After Effects reachable; the switch; busy; files (existence, probe); then the bridge's own checks.
In a call with several steps the changing job is the last one: what comes before it (a file probe, a probe job, a capture,
the environment map) leaves nothing in the project that the call has to take back.
"""
import asyncio
import errno
import functools
import json
import os
import stat
import threading
import time

from . import catalog, media, paths
from .calls import stays_of
from .errors import ToolError, one_line, refused
from .tools import _new_folder, _out_dir, _warnings

PROBE_LIMIT_S = 60          # the file probes of one call (ffmpeg runs at most 30 s per file)
MEASURE_LIMIT_S = 60        # reading a frame and measuring it
MAP_LIMIT_S = 120           # building and writing the environment map
MATTE_ALPHA = 0.5           # alpha above 50 % counts as the object, as in the skills' layout check
CHANGE_KEYS = ("comp_id", "layer_ids", "names", "item_ids", "files_written", "changes", "warnings")
SF_DATALESS = media.SF_DATALESS
GATE_VIEW_MAX_PIXELS = 4096 * 4096      # a view of check_integration: five of them are held at once as float32 RGBA
_PIXEL_WORK = media.PIXEL_WORK         # one piece of pixel work at a time in the whole server (media.PIXEL_WORK)


# ---- shared ------------------------------------------------------------------------------------------------------------
def _provenance(p):
    """Size and depth of what an agent gives as provenance, before a job is written (the tag is at most a comment)."""
    if p is None:
        return

    def depth(v, d=1):
        if isinstance(v, dict):
            return max([d] + [depth(x, d + 1) for x in v.values()])
        if isinstance(v, list):
            return max([d] + [depth(x, d + 1) for x in v])
        return d
    if "asset_id" not in p and "job_id" not in p:
        raise refused("InvalidParameter", "provenance needs asset_id or job_id.")
    if depth(p) > catalog.PROVENANCE_MAX_DEPTH:
        raise refused("InvalidParameter", "provenance is nested deeper than %d levels." % catalog.PROVENANCE_MAX_DEPTH)
    if len(json.dumps(p, ensure_ascii=True, separators=(",", ":"))) > catalog.PROVENANCE_MAX_BYTES:
        raise refused("InvalidParameter", "provenance is larger than %d KB." % (catalog.PROVENANCE_MAX_BYTES // 1024))


def _stat(real, what="A file given to the tool"):
    """One look at a file already through the path rule: a regular file whose content is on this Mac."""
    try:
        st = os.lstat(real)
    except OSError:
        raise refused("FileNotFound", "%s does not exist." % what) from None
    if not stat.S_ISREG(st.st_mode):
        raise refused("FileNotFound", "%s is not a regular file." % what)
    if getattr(st, "st_flags", 0) & SF_DATALESS:
        # reading it would start a download of unknown size and length, and After Effects would wait on it in turn
        raise refused("FileNotFound", "%s is kept in a cloud folder and is not downloaded on this computer. Download it, then "
                      "call the tool again." % what)
    return st


def _file(path, what="A file given to the tool"):
    """The resolved path of an existing regular file (the path rule first, then one look at the file itself)."""
    real = paths.resolve(path)
    _stat(real, what)
    return real


def _same(a, b):
    return (a.st_size, a.st_mtime_ns, a.st_ino, a.st_dev) == (b.st_size, b.st_mtime_ns, b.st_ino, b.st_dev)


def _facts(st, frames=None):
    """What the bridge compares before it imports the file (host schema, `checked`)."""
    out = {"bytes": st.st_size, "modified_ms": st.st_mtime_ns // 1_000_000}
    if frames is not None:
        out["frames"] = frames
    return out


async def _settled(call, files):
    """The state of each file, read once every file is older than settle_s (a download or an export still being written is
    waited for, a little over settle_s at most). When the wait ends and a file is still younger than that, the call is
    refused FileChanged: a file still being written is never probed. What this check catches: a file written again with a
    new modification time or a new size, between this look and the look after the probe (_unchanged, which also compares
    the inode), and, in the bridge, a change of size or of a modification time more than 2 s away. What it does not catch:
    a process that rewrites or renames over the file with the same size within 2 s of its time, or sets the times back, after
    the look that follows the probe. It is a check against a file that changes, the trust is that of the user's own files."""
    settle = call.engine.t.settle_s
    end = time.monotonic() + settle + 1.0
    while True:
        stats = [_stat(f) for f in files]
        if settle <= 0 or time.time() - max(st.st_mtime for st in stats) >= settle:
            return stats
        if call.cancelled:
            call.step("probe_file")         # a cancelled call stops here (Cancelled, not started)
        if time.monotonic() >= end or call.left_s() <= 1:
            raise refused("FileChanged", "A file given to the tool is still being written: it changed less than %g s ago, or "
                          "its modification time is in the future. Call the tool again once it is finished." % settle)
        await asyncio.sleep(min(0.2, settle))


def _unchanged(files, before):
    """The files after the probe: the ones that were probed, or FileChanged."""
    after = [_stat(f) for f in files]
    if any(not _same(a, b) for a, b in zip(before, after)):
        raise refused("FileChanged")
    return after


def _made(folder):
    """A folder of this call, made by the server. A full disk is said as such, like every write of the plugin."""
    try:
        os.makedirs(folder, mode=0o700, exist_ok=True)
    except OSError as e:
        if e.errno == errno.ENOSPC:
            raise refused("DiskFull") from None
        raise refused("Internal", "A folder of the call could not be made in the plugin's folder.") from None
    return folder


async def _ready(eng, switch=True):
    status = await eng.reach()
    if switch:
        eng.switch_on(status)
    eng.busy(status)
    return status


async def _bounded(call, limit_s, fn, *args):
    """Pixel or file work of the server, in a worker thread, bounded by its own limit and by what the call has left."""
    stop = {"now": False}
    limit = min(float(limit_s), call.left_s())
    if limit <= 0:
        raise call._stopped("Timeout")

    def work():
        # wait for the pixel work before this one, giving up when this step is stopped
        while not _PIXEL_WORK.acquire(timeout=0.1):
            if stop["now"]:
                raise TimeoutError()
        try:
            if stop["now"]:
                raise TimeoutError()        # stopped while it waited, then got the lock: the work is not started
            return fn(*args, lambda: stop["now"])
        finally:
            _PIXEL_WORK.release()
    try:
        return await asyncio.wait_for(asyncio.to_thread(work), timeout=limit)
    except asyncio.TimeoutError:
        stop["now"] = True
        raise call._stopped("Timeout") from None
    except asyncio.CancelledError:
        stop["now"] = True
        raise


def _changed(call, result, extra=()):
    """The result of a changing tool from the changing job's answer: the shared fields, then the tool's own."""
    env = call.last or {}
    stayed = (call.stayed + stays_of(env))[:32]         # the steps before the change, then the change itself
    undo = env.get("undo_name") if isinstance(env.get("undo_name"), str) else None
    out = {"outcome": "partial" if env.get("outcome") == "partial" or stayed else "committed",
           "changed": env.get("changed") is True or bool(stayed),
           "undo_name": one_line(undo, 128) if undo else None}
    for k in CHANGE_KEYS:
        v = result.get(k)
        out[k] = v if k == "comp_id" else (v if isinstance(v, list) else [])
    for k in extra:
        if k in result:
            out[k] = result[k]
    if stayed:
        out["warnings"].append({"code": "not_restored", "message": one_line("; ".join(stayed), 300)})
    return out


def _warn(out, code, message):
    out["warnings"].append({"code": code, "message": message})


def _own_file(path, folder):
    return isinstance(path, str) and paths.inside(path, folder) and not paths.is_link(path)


async def _pinned(call, args, stage, status=None, comp=True):
    """The project and the comp of the call, fixed at its first step (the target stays the one the call started on,
    whatever the person selects or opens meanwhile).

    The project: every job of a changing call carries a project token, and the bridge refuses a job whose token is not the
    one of the project open then (ProjectChanged). The token is the one the caller gave (project_token), or the one a read
    job answers when the call starts. The comp: one named by id is fixed. One named by name is passed on as a name, and each
    job of the call looks it up again (SPEC 3.1); a layer named by name is looked up again by each job too. When no
    comp is named, the read job says which comp is active now, and every later job of the call names it by id. A comp the
    bridge only remembers (the Project panel has focus, `focused` false) is not taken: the call is refused NoActiveComp, as
    the tools that read the active comp in the bridge refuse it in that state. With comp false only the project is fixed
    (a call that works on a project item, not in a comp)."""
    out = {k: args[k] for k in ("comp_id", "comp_name", "project_token") if k in args}
    named = "comp_id" in out or "comp_name" in out
    if "project_token" in out and (named or not comp) and status is None:
        return out
    if status is None:
        status = await call.host("scenario_status", {}, stage, kind="read")
    if "project_token" not in out:
        project = status.get("project") if isinstance(status.get("project"), dict) else {}
        if not isinstance(project.get("token"), str) or not project["token"]:
            raise refused("Internal", "After Effects did not say which project is open.")
        out["project_token"] = project["token"]
    if named or not comp:
        return out
    active = status.get("active_comp") if isinstance(status.get("active_comp"), dict) else {}
    if not isinstance(active.get("id"), int) or isinstance(active.get("id"), bool) or active.get("focused") is not True:
        raise refused("NoActiveComp")
    out["comp_id"] = active["id"]
    return out


# ---- tag_layer ---------------------------------------------------------------------------------------------------------
async def tag_layer(srv, args, client):
    eng = srv.engine
    _provenance(args.get("provenance"))
    await _ready(eng)

    async def steps(call):
        # the comp goes with a layer: a call that tags a project item only fixes the project
        host_args = dict(args)
        host_args.update(await _pinned(call, args, "apply", comp="layer_id" in args or "layer_name" in args))
        result = await call.host("tag_layer", host_args, "apply", kind="change")
        return _changed(call, result, ("tag",))

    return await eng.answer(eng.start("tag_layer", client, steps))


# ---- import_result -----------------------------------------------------------------------------------------------------
def _probe_all(kind, files, back, sequence, cancelled):
    """Every file of one import, probed before After Effects is asked anything. Returns (facts per file, facts of the back
    plate, uncovered fraction)."""
    from . import probe
    each = "image" if kind == "layer_split" else kind
    facts = [probe.probe(f, each, sequence=sequence, cancelled=cancelled) for f in files]
    back_facts = probe.probe(back, "image", cancelled=cancelled) if back else None
    uncovered = None
    if kind == "layer_split":
        sizes = {(f.get("width"), f.get("height")) for f in facts}
        if len(sizes) != 1:
            raise refused("SizeMismatch", "The layers of a layer_split must all have one size.")
        if back_facts and (back_facts.get("width"), back_facts.get("height")) not in sizes:
            raise refused("SizeMismatch", "back_plate must have the size of the layers.")
        uncovered = probe.uncovered_fraction(files, cancelled=cancelled)
        uncovered = None if uncovered is None else float(uncovered)
    return facts, back_facts, uncovered


ALPHA_MAX_MPX = 67          # probe.ALPHA_MAX_PIXELS in millions, for the message
PROBE_SHOWN = ("format", "width", "height", "bit_depth", "has_alpha", "top_alpha", "fps", "frames", "duration", "pix_fmt", "codec",
               "sample_rate", "channels", "true_peak_db", "version", "json_bytes", "bin_bytes", "meshes", "animations", "eight_bit")


def _shown(facts):
    return {k: facts[k] for k in PROBE_SHOWN if facts.get(k) is not None}


async def import_result(srv, args, client):
    eng = srv.engine
    kind = args["kind"]
    _provenance(args.get("provenance"))
    given = list(args["paths"]) if "paths" in args else [args["path"]]
    for p in given + ([args["back_plate"]] if "back_plate" in args else []):
        paths.form(p)
    await _ready(eng)

    async def steps(call):
        call.step("probe_file")
        files = [_file(p) for p in given]
        back = _file(args["back_plate"], "back_plate") if "back_plate" in args else None
        sequence = kind == "video" and args.get("sequence") is True
        every = files + ([back] if back else [])
        # the comp the result goes to is the one active when the call starts, not the one active after the probe
        comp = await _pinned(call, args, "probe_file", comp=kind != "hdri" and args.get("place", True) is not False)
        call.step("probe_file")
        before = await _settled(call, every)
        facts, back_facts, uncovered = await _bounded(call, PROBE_LIMIT_S, _probe_all, kind, files, back, sequence)
        checked = [_facts(st) for st in _unchanged(every, before)]
        if sequence and isinstance(facts[0].get("frames"), int):
            checked[0]["frames"] = facts[0]["frames"]
        host_args = {k: v for k, v in args.items() if k not in ("path", "paths", "back_plate")}
        host_args.update(comp, checked=checked)
        if "paths" in args:
            host_args["paths"] = files
        else:
            host_args["path"] = files[0]
        if back:
            host_args["back_plate"] = back
        if kind in ("image", "layer_split"):
            host_args["alpha_lift"] = [f.get("alpha_lift") is True for f in facts]
        if kind == "video" and not sequence and isinstance(facts[0].get("fps"), (int, float)) and 1 <= facts[0]["fps"] <= 240:
            host_args["probed_fps"] = facts[0]["fps"]
        result = await call.host("import_result", host_args, "apply", kind="change")
        out = _changed(call, result, ("placed", "item", "renderer_switched", "model_fit", "tag"))
        out["probe"] = _shown(facts[0]) if len(facts) == 1 else [_shown(f) for f in facts]
        if uncovered is not None:
            out["uncovered_fraction"] = round(uncovered, 4)        # the warning below reads the value before rounding
            if uncovered > 0.0005 and not back:
                _warn(out, "uncovered_area", "%.1f %% of the frame is covered by no layer; back_plate closes it." % (uncovered * 100))
        from .probe import ALPHA_MAX_PIXELS
        big = any(isinstance(f.get("width"), int) and isinstance(f.get("height"), int)
                  and f["width"] * f["height"] > ALPHA_MAX_PIXELS for f in facts)
        if any(f.get("alpha_not_read") for f in facts) or (kind == "layer_split" and uncovered is None and big):
            _warn(out, "alpha_not_read", "The image is over %d million pixels: its alpha was not read, so its top alpha and the "
                  "uncovered area are not known and no alpha lift was applied." % (ALPHA_MAX_MPX))
        elif kind == "layer_split" and uncovered is None:
            _warn(out, "alpha_not_read", "A layer is a PSD whose alpha the server does not read (deeper than 8 bits): the "
                  "uncovered area is not known; check that the layers cover the frame, or give back_plate.")
        if kind == "audio" and isinstance(facts[0].get("true_peak_db"), (int, float)):
            peak = round(facts[0]["true_peak_db"] + args.get("gain_db", 0), 2)
            out["probe"]["true_peak_after_gain_db"] = peak
            if peak > -1:
                _warn(out, "audio_peak", "The true peak after gain is %.1f dBTP, above -1 dBTP." % peak)
        if kind == "hdri" and facts[0].get("eight_bit") is True:
            _warn(out, "hdri_8bit", "An 8-bit image used as an environment reads about 10 % brighter than the EXR.")
        return out

    return await eng.answer(eng.start("import_result", client, steps))


# ---- swap_placeholder --------------------------------------------------------------------------------------------------
def _probe_swap(real, kind, cancelled):
    from . import probe
    if kind is None:
        kind = probe.sniff(real)
        if kind not in ("image", "video"):
            raise refused("KindMismatch", "The file is neither an image nor a video.")
    return kind, probe.probe(real, kind, cancelled=cancelled)


async def swap_placeholder(srv, args, client):
    eng = srv.engine
    _provenance(args.get("provenance"))
    if "path" in args:
        paths.form(args["path"])
    await _ready(eng)

    async def steps(call):
        host_args = dict(args)
        if "path" in args:
            call.step("probe_file")
            real = _file(args["path"])
            host_args.update(await _pinned(call, args, "probe_file"))
            call.step("probe_file")
            before = await _settled(call, [real])
            kind, _read = await _bounded(call, PROBE_LIMIT_S, _probe_swap, real, args.get("kind"))
            host_args.update(path=real, kind=kind, checked=[_facts(st) for st in _unchanged([real], before)])
        else:
            # an item already in the project: no file to look at, the project and the comp are fixed all the same
            host_args.update(await _pinned(call, args, "apply"))
        result = await call.host("swap_placeholder", host_args, "apply", kind="change")
        return _changed(call, result, ("mode", "fit_comp_id", "scale", "short_by_frames", "looped", "tag"))

    return await eng.answer(eng.start("swap_placeholder", client, steps))


# ---- fit_model ---------------------------------------------------------------------------------------------------------
def matte_box(rgba):
    """The box of the visible object in a frame rendered alone: {x, y, w, h, cx, bottom} in pixels of the file, or None
    when no pixel is above half alpha."""
    import numpy as np
    mask = rgba[:, :, 3] > MATTE_ALPHA
    if not mask.any():
        return None
    rows, cols = np.where(mask.any(axis=1))[0], np.where(mask.any(axis=0))[0]
    x, y, w, h = int(cols[0]), int(rows[0]), int(cols[-1] - cols[0] + 1), int(rows[-1] - rows[0] + 1)
    return {"x": x, "y": y, "w": w, "h": h, "cx": x + w / 2.0, "bottom": y + h}


def _measure(path, cancelled):
    try:
        rgba, info = media.read_png(path)
        return matte_box(rgba), info
    except media.MediaError:
        raise refused("Internal", "The probe frame could not be read.") from None


FIT_ARGS = ("comp_id", "comp_name", "layer_id", "layer_name", "height_fraction", "x", "floor_y", "z", "rotate_y")


async def fit_model(srv, args, client):
    eng = srv.engine
    await _ready(eng)
    fit = {k: args[k] for k in FIT_ARGS if k in args}
    recenter = args.get("recenter", True)

    async def steps(call):
        extra = {"recentered": False, "recenter_offset_px": None, "warm_up_ms": None}
        notes, final = [], dict(fit)
        # the probe and the change work in one project and one comp: the one named, or the one active when the call starts
        final.update(await _pinned(call, args, "probe" if recenter else "apply"))
        if recenter:
            folder = _made(call.folder())
            p = await call.host("fit_probe", dict(final, dir=folder), "probe", kind="probe")
            extra["warm_up_ms"] = p.get("warm_up_ms")
            call.step("measure")
            if not _own_file(p.get("path"), folder):
                raise refused("Internal", "The probe did not return its frame.")
            box, info = await _bounded(call, MEASURE_LIMIT_S, _measure, p["path"])
            expected = p.get("expected") if isinstance(p.get("expected"), dict) else {}
            if box is None:
                raise refused("EmptyFootprint", "The model shows no pixel in the frame at the comp's current time, so its center cannot be measured.")
            comp_w = p.get("comp_width")
            k = comp_w / float(info["width"]) if isinstance(comp_w, (int, float)) and comp_w > 0 else 1.0
            if not isinstance(expected.get("x"), (int, float)) or not isinstance(expected.get("floor_y"), (int, float)):
                raise refused("Internal", "The probe did not return where it placed the model.")
            # where the visible object sits against where the fit put its footprint: [right of x, below the floor line]
            off = [round(box["cx"] * k - expected["x"], 2), round(box["bottom"] * k - expected["floor_y"], 2)]
            extra["recenter_offset_px"] = off
            if isinstance(p.get("fingerprint"), str):
                final["fingerprint"] = p["fingerprint"]
            if p.get("has_camera") is True or args.get("z", 0) != 0:
                notes.append({"code": "camera_recenter_not_applied", "message": "With a camera layer, or z other than 0, a screen offset "
                              "is not a position offset: the measured offset is reported and not applied."})
            elif off[0] != 0:
                final["offset"] = [-off[0], 0]
        result = await call.host("fit_model", final, "apply", kind="change")
        out = _changed(call, result, ("scale", "width_px", "height_px"))
        out.update(extra)
        out["recentered"] = "offset" in final and result.get("recentered") is True
        if out["recentered"]:
            out["changes"].append("The position was moved %s px horizontally so the visible object, not its footprint, sits at x." % final["offset"][0])
        out["warnings"].extend(notes)
        return out

    return await eng.answer(eng.start("fit_model", client, steps))


# ---- add_environment_light ---------------------------------------------------------------------------------------------
def _linear_rgb(rgba, info=None):
    """Linear RGB of a plate. A file is sRGB. A captured frame carries what the project says: the gain of a 32 bpc file is
    taken back, and a linearized project already holds linear values."""
    import numpy as np
    from . import envmap
    rgb = rgba[:, :, :3].astype(np.float32)
    if info is not None:
        scale = info.get("png_scale") if isinstance(info.get("png_scale"), (int, float)) and info.get("png_scale") > 0 else 1
        rgb = rgb / float(scale)
        if info.get("linearized") is True:
            return rgb
    return envmap.srgb_to_linear(np.clip(rgb, 0.0, 1.0)).astype(np.float32)


MAP_LEVELS = ("Scenario", "environment_map")


class _MapPlace:
    """Where one environment map is written, and what the call made to write it. With `fds` set every level of the folder
    is held open, from the project's folder down: the map is created through the last one, and what the call made is
    removed through the same descriptors, so a level swapped for a link after the checks redirects neither the write nor
    the removal. made: (index in fds of the level above, name) of each level the call made."""

    def __init__(self, folder, fds=None, made=(), note=None):
        self.folder, self.fds, self.made, self.note, self.path = folder, list(fds or []), list(made), note, None
        self.name = None                # the map's name once this call created it
        self.dead = False               # discarded: a worker thread that is still running must write nothing more
        self.lock = threading.Lock()    # a write and a removal never run at once

    @property
    def fd(self):
        return self.fds[-1] if self.fds else None

    def write(self, name, data):
        """A new file of that name in the folder, never one that exists, never through a link."""
        with self.lock:
            if self.dead:
                self._discard_held()        # a discard that found the lock taken left the clean-up to its holder
                raise TimeoutError()
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
            path = os.path.join(self.folder, name)
            fd = os.open(name, flags, 0o644, dir_fd=self.fd) if self.fd is not None else os.open(path, flags, 0o644)
            self.path, self.name = path, name
            try:
                with os.fdopen(fd, "wb") as f:
                    f.write(data)
            finally:
                if self.dead:
                    self._discard_held()    # discarded while this wrote, by a discard that did not wait: the file goes here

    def _close_all(self):
        for fd in self.fds:
            try:
                os.close(fd)
            except OSError:
                pass        # already closed: nothing left to release
        self.fds = []

    def close(self):
        with self.lock:
            self._close_all()

    def discard(self, wait=True):
        """Take back what the call wrote: the map, then each folder the call itself made, when empty, through the held
        descriptors. Safe to call twice. With wait false (on the event loop) it never waits for a write in progress: the
        place is marked dead, and the worker that holds the lock takes its file back itself once its write ends
        (_build_map looks at `dead` after the write)."""
        self.dead = True
        if not self.lock.acquire(blocking=wait):
            return
        try:
            self._discard_held()
        finally:
            self.lock.release()

    def _discard_held(self):
        """discard, with the lock held."""
        self.dead = True
        if self.name:
            try:
                if self.fd is not None:
                    os.unlink(self.name, dir_fd=self.fd)
                elif not self.made:
                    os.unlink(self.path)        # the plugin's own imports folder, held by nothing
            except OSError:
                pass        # already gone: nothing to remove
            self.name = None
        if self.fds:
            for parent, name in reversed(self.made):
                try:
                    os.rmdir(name, dir_fd=self.fds[parent])
                except OSError:
                    break
        self._close_all()


def _beside_project(parent, day):
    """<parent>/Scenario/environment_map/<day>, each level made if missing and opened without following a link. Returns a
    _MapPlace that holds every level open, or None when a level is a link, a file, or cannot be made (what the call made is
    then removed, through the same descriptors)."""
    if not hasattr(os, "O_DIRECTORY") or os.open not in os.supports_dir_fd or os.mkdir not in os.supports_dir_fd \
            or os.rmdir not in os.supports_dir_fd or os.unlink not in os.supports_dir_fd:
        return None                     # Windows (written, not run): the map goes to the plugin's imports folder
    made, cur, fds = [], parent, []
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    try:
        fds.append(os.open(parent, flags))
        for name in MAP_LEVELS + (day,):
            cur = os.path.join(cur, name)
            try:
                os.mkdir(name, 0o755, dir_fd=fds[-1])
                made.append((len(fds) - 1, name))
            except FileExistsError:
                pass        # the folder is already there
            fds.append(os.open(name, flags, dir_fd=fds[-1]))       # refuses a link and anything that is not a folder
        return _MapPlace(cur, fds, made)
    except OSError:
        place = _MapPlace(cur, fds, made)
        place.discard()
        return None


def _keeps_map(call, ended):
    """The map is this call's own file. Once the changing job is written, the project may point to it: it stays on any end
    of the call (a success, a cancel, a stop of the server, an end not known), except an error that says nothing of the
    call is in the project (not_started or rolled_back). Before the changing job is written, it never stays."""
    if not call.changing_written:
        return False
    return not (isinstance(ended, ToolError) and ended.fields.get("outcome") in ("not_started", "rolled_back"))


def _late_map(place, env):
    """The changing job of add_environment_light answered after the call ended with an end that was not known. The map was
    kept because the project might use it. An answer that says the job never started, or was taken back whole, means it
    does not: the map and the folders the call made are removed, through the descriptors held since the write. Any other
    answer, or none in a day, keeps the map."""
    nothing = False
    if isinstance(env, dict) and env.get("ok") is not True:
        e = env.get("error") if isinstance(env.get("error"), dict) else {}
        nothing = e.get("type") == "Expired" or (env.get("outcome") in ("not_started", "rolled_back") and not env.get("stayed")
                                                 and env.get("changed") is not True)
    if nothing:
        place.discard()
        return {"map_removed": True}
    place.close()
    return None


def _map_folder(eng, project_path):
    """Where the environment map goes: beside the saved project, else the plugin's imports folder (SPEC 2.3 Files)."""
    day = time.strftime("%Y%m%d", time.localtime(eng.now() / 1000.0))
    note = None
    if isinstance(project_path, str) and project_path:
        try:
            parent = os.path.dirname(paths.resolve(project_path))       # the path rule: no link, no network volume above
        except ToolError:
            parent = None
        place = _beside_project(parent, day) if parent else None
        if place is not None:
            return place
        note = "The map could not be written beside the project; it is in the plugin's imports folder."
    return _MapPlace(_made(eng.mb.dir("imports")), note=note)


def _build_map(plate, args, place, name, cancelled):
    """Measure the plate, build the map, write it in `place` under `name`. Returns the measured values."""
    from . import envmap
    try:
        lit = [float(v) for v in args["lit"]] if "lit" in args else envmap.box_mean(plate, args["plate_lit"])
        shadow = [float(v) for v in args["shadow"]] if "shadow" in args else envmap.box_mean(plate, args["plate_shadow"])
        focal, tilt = float(args.get("focal", 50)), float(args.get("tilt", 0))
        sky = [float(v) for v in args["sky_target"]] if "sky_target" in args else envmap.sky_from_shadow(shadow)
        if cancelled():
            raise TimeoutError()
        env = envmap.build(plate, args["sun"], lit, shadow, sky, focal=focal, tilt=tilt, width=int(args.get("width", 1024)))
        if cancelled():
            raise TimeoutError()
        data = envmap.encode_hdr(env)
        place.write(name, data)
        if cancelled() or place.dead:
            place.discard()                 # the step was stopped while this thread wrote: the file goes, here too
            raise TimeoutError()
    except envmap.EnvError as e:
        raise refused(e.type, e.message) from None
    except FileExistsError:
        raise refused("FileExists") from None       # not this call's file: never removed (place.name stays None)
    except OSError as e:
        if e.errno == errno.ENOSPC:
            raise refused("DiskFull") from None
        raise refused("Internal", "The environment map could not be written.") from None
    return {"lit": [round(float(v), 5) for v in lit], "shadow": [round(float(v), 5) for v in shadow],
            "sky_target": [round(float(v), 5) for v in sky], "sky_target_from": "given" if "sky_target" in args else "shadow"}


def _read_plate_file(real, cancelled):
    from . import probe
    facts = probe.probe(real, "image", cancelled=cancelled)
    if facts.get("format") not in ("png", "jpeg"):
        raise refused("KindMismatch", "The plate must be an sRGB PNG or JPEG.")
    try:
        if facts["format"] == "png":
            return media.read_rgba(real)
        return media.read_jpeg(real, facts["width"], facts["height"])
    except media.MediaError:
        raise refused("KindMismatch", "The plate could not be read as an 8-bit or 16-bit PNG, or a JPEG.") from None


def _read_frame(path, cancelled, max_pixels=media.DECODE_MAX_PIXELS):
    try:
        rgba, info = media.read_png(path, max_pixels)
        return rgba, info["bit_depth"]
    except media.MediaError:
        raise refused("Internal", "A captured frame could not be read.") from None


SKY_DEFAULT_WARNING = ("sky_target was not given: the sky that lights the shadows is the shadowed ground divided by 0.627, the "
                       "value After Effects 27.0 gave for one floor material under a white sky. It is a starting point, not a "
                       "calibration: compare a render with the plate and give sky_target, or adjust the light's intensity.")


async def add_environment_light(srv, args, client):
    eng = srv.engine
    if "plate_path" in args:
        paths.form(args["plate_path"])
    await _ready(eng)

    async def steps(call):
        info, warnings, reliable = None, [], True
        # a plate given as a file is looked at before After Effects is asked anything
        real = _file(args["plate_path"], "plate_path") if "plate_path" in args else None
        # one read job first: the comp of the call (the one named, else the one active now) and where the project is saved
        status = await call.host("scenario_status", {}, "capture" if "plate_layer_id" in args else "build_map", kind="read")
        comp = await _pinned(call, args, "build_map", status)
        project = status.get("project") if isinstance(status.get("project"), dict) else {}
        if "plate_layer_id" in args:
            folder = _made(call.folder())
            shot = await call.host("export_frames", dict(comp, frames=[args.get("frame", 0)], layer_ids=[args["plate_layer_id"]], dir=folder),
                                   "capture", kind="capture", capture_stop=True)
            frames = [f for f in shot.get("frames") or [] if isinstance(f, dict) and _own_file(f.get("path"), folder)]
            if not frames:
                raise refused("FrameTimeout", "The plate frame was not captured in the time the call had.")
            call.step("build_map")
            rgba, depth = await _bounded(call, MEASURE_LIMIT_S, _read_frame, frames[0]["path"])
            info = shot
            warnings = _warnings(shot, depth)
            reliable = not any(w["code"] in ("non_srgb_capture", "quantized_capture") for w in warnings)
        else:
            call.step("build_map")
            rgba = await _bounded(call, MEASURE_LIMIT_S, _read_plate_file, real)
        plate = _linear_rgb(rgba, info)
        call.step("build_map")
        place = _map_folder(eng, project.get("path"))
        ended = None                    # the ToolError the changing job ended with, if it ended with one
        try:
            measured = await _bounded(call, MAP_LIMIT_S, _build_map, plate, args, place, "environment_%s.hdr" % call.id)
            measured["reliable"] = reliable
            map_path = place.path
            host_args = dict(comp, map_path=map_path, sun=args["sun"], checked=[_facts(_stat(map_path, "The environment map"))])
            for k in ("intensity", "add_sun"):
                if k in args:
                    host_args[k] = args[k]
            try:
                result = await call.host("add_environment_light", host_args, "apply", kind="change")
            except ToolError as e:
                ended = e
                if _keeps_map(call, e):
                    e.message = one_line("%s The environment map the call wrote was kept: the project may use it." % e.message, 600)
                raise
        finally:
            if not _keeps_map(call, ended):
                # nothing of the call is in the project: nothing of it stays on disk. Never waited for on the event loop: a
                # map worker still writing takes its own file back when its write ends
                place.discard(wait=False)
            elif call.pending_job is not None:
                # the end is not known and the job may still answer: the folder stays held until it does, and an answer
                # that says nothing of the call is in the project takes the map back (build review round 3)
                call.on_late = functools.partial(_late_map, place)
            else:
                place.close()
        out = _changed(call, result, ("renderer_switched", "light_id", "sun_id"))
        out.update(calibrated=False, map_path=map_path, measured=measured)
        out["files_written"] = [map_path]
        out["warnings"].extend(warnings)
        if measured["sky_target_from"] == "shadow":
            _warn(out, "sky_target_default", SKY_DEFAULT_WARNING)
        if place.note:
            _warn(out, "map_in_imports", place.note)
        return out

    return await eng.answer(eng.start("add_environment_light", client, steps))


# ---- check_integration -------------------------------------------------------------------------------------------------
VIEW_KEYS = ("composite", "plate", "element", "shadow", "neutral")
GATE_OPTS = ("sun_px", "plate_shadow", "plate_lit", "plate_length", "light", "rendered", "no_shadow", "only")


def _view_size(path, what="A view"):
    """A view is at most GATE_VIEW_MAX_PIXELS: up to five of them are held at once. Said before any gate runs; the decode
    checks the same cap again on the bytes it decodes (media.read_rgba)."""
    try:
        info = media.png_info(path)
    except media.MediaError:
        raise refused("KindMismatch", "%s must be an sRGB PNG file, 8 or 16 bits." % what) from None
    if info["width"] * info["height"] > GATE_VIEW_MAX_PIXELS:
        raise refused("TooLarge", "%s is %d x %d pixels; the gates read frames up to %d million pixels (4096 x 4096)."
                      % (what, info["width"], info["height"], GATE_VIEW_MAX_PIXELS // 1_000_000))
    return info


def _view_file(real, cancelled):
    """A view given as a file: an sRGB PNG, 8 or 16 bits, read at its own depth."""
    try:
        return media.read_rgba(real, GATE_VIEW_MAX_PIXELS)
    except media.MediaError:
        raise refused("KindMismatch", "A view must be an sRGB PNG file, 8 or 16 bits, of at most 4096 x 4096 pixels.") from None


def _encoded(rgba, info):
    """A captured view as the gates read it: sRGB-encoded, straight alpha. Linear captures are encoded at full depth."""
    import numpy as np
    scale = info.get("png_scale") if isinstance(info.get("png_scale"), (int, float)) and info.get("png_scale") > 0 else 1
    rgb = rgba[:, :, :3] / float(scale)
    if info.get("linearized") is True:
        rgb = media.srgb_encode(rgb)
    return np.concatenate([np.clip(rgb, 0.0, 1.0), rgba[:, :, 3:4]], axis=-1).astype(np.float32)


def _judge(sets, opts, deadline, cancelled):
    """Run the gates on each frame's views. sets: [(label, {view: loader})]. Stops at the deadline: the frames judged so
    far are returned with incomplete true."""
    from . import gates
    frames, incomplete = [], False
    for label, loaders in sets:
        if cancelled() or time.monotonic() >= deadline:
            incomplete = True
            break
        try:
            views = {k: load() for k, load in loaders.items()}
            verdict = gates.judge(views, opts, cancelled=lambda: cancelled() or time.monotonic() >= deadline)
        except gates.GateError as e:
            raise refused(e.type, _sentence(e.message)) from None
        except TimeoutError:
            incomplete = True
            break
        # pass, fail or incomplete (gates.verdict_of): a frame on which a gate that applies was not measured is not a pass
        frames.append(dict(label, verdict=verdict["verdict"], gates=verdict["gates"], skipped=verdict["skipped"]))
    return frames, incomplete


def _sentence(text):
    text = one_line(text, 300)
    return text[:1].upper() + text[1:] + ("" if text.endswith(".") else ".")


def _gate_opts(args, forced):
    opts = {k: args[k] for k in GATE_OPTS if k in args}
    if forced:
        opts["skip"] = forced
    return opts


def _forced_skips(warnings, has_shadow_view=True):
    """The gates a capture cannot support (SPEC 3.2). On a quantized or 8-bit linear capture: the gates that read darks or
    gradients, and, without a shadow view, the gates that read a shadow derived from those darks. On a capture that is not
    sRGB: the gates that compare hue or absolute levels, and the gates whose ratios go through the sRGB curve (not measured
    on such a capture)."""
    from . import gates
    codes = {w["code"] for w in warnings}
    forced = {}
    dark = sorted(codes & {"quantized_capture", "linear_8bit_capture"})
    if dark:
        for name in gates.READS_DARKS:
            forced[name] = "The capture cannot be read in the darks (%s)." % ", ".join(dark)
        if not has_shadow_view:
            for name in gates.READS_DERIVED_SHADOW:
                forced.setdefault(name, "Without a shadow view the shadow is read in the darks of the capture, which cannot be "
                                        "read there (%s)." % ", ".join(dark))
    if "non_srgb_capture" in codes:
        for name in gates.READS_COLOUR:
            forced.setdefault(name, "The capture is not sRGB (non_srgb_capture): hue and absolute levels cannot be compared.")
        for name in gates.READS_RATIOS:
            forced.setdefault(name, "The capture is not sRGB (non_srgb_capture): the gate's ratios are read through the sRGB "
                                    "curve and were not measured on such a capture.")
    return [{"name": n, "reason": r} for n, r in forced.items()]


def _result(frames, incomplete, warnings, linear, folder, undo):
    """The answer of check_integration. verdict: fail when a judged frame fails; else incomplete when a frame is incomplete,
    when the call stopped short of time, or when no frame was judged; else pass."""
    from . import gates
    if any(f["verdict"] == "fail" for f in frames):
        verdict = "fail"
    elif incomplete or not frames or any(f["verdict"] != "pass" for f in frames):
        verdict = "incomplete"
    else:
        verdict = "pass"
    not_measured = sorted({x["name"] for f in frames if f["verdict"] == "incomplete" for x in f["skipped"]
                           if not str(x.get("reason", "")).startswith(gates.NOT_GATED)})
    if any(f["verdict"] == "incomplete" for f in frames):
        warnings = warnings + [{"code": "gates_not_measured", "message": "Not measured on at least one frame: %s. Each frame's "
                                "skipped list gives the reason. A frame with a gate that applies and was not measured is "
                                "incomplete, not a pass." % (", ".join(not_measured) if not_measured else "every gate")}]
    if incomplete:
        warnings = warnings + [{"code": "gates_incomplete", "message": "The call ran short of time: only the frames listed were judged, and the verdict cannot be a pass."}]
    return {"incomplete": incomplete, "frames": frames, "verdict": verdict, "note": gates.NOTE, "linear": linear, "undo_name": undo,
            "warnings": warnings, "dir": folder}


async def check_integration(srv, args, client):
    eng = srv.engine
    if "views" in args:
        for v in args["views"]:
            for k in VIEW_KEYS:
                if k in v:
                    paths.form(v[k])

        async def from_files(call):
            call.step("gates")
            sets = []
            for i, v in enumerate(args["views"]):
                real = {k: _file(v[k], "A view") for k in VIEW_KEYS if k in v}
                for p in real.values():
                    _view_size(p)
                loaders = {k: (lambda p=p: _view_file(p, None)) for k, p in real.items()}
                sets.append(({"frame": i, "views": {k: v[k] for k in VIEW_KEYS if k in v}}, loaders))
            deadline = time.monotonic() + min(float(catalog.GATES_LIMIT_S), call.left_s())
            frames, incomplete = await _bounded(call, catalog.GATES_LIMIT_S + 5, _judge, sets, _gate_opts(args, []), deadline)
            return _result(frames, incomplete, [], False, None, None)

        return await eng.answer(eng.start("check_integration", client, from_files))

    for k in ("neutral_path", "out_dir"):
        if k in args:
            paths.form(args[k])
    await _ready(eng)
    parent = _out_dir(args["out_dir"]) if "out_dir" in args else None

    async def from_capture(call):
        neutral = _file(args["neutral_path"], "neutral_path") if "neutral_path" in args else None
        if neutral:
            _view_size(neutral, "neutral_path")
        folder = _made(call.folder()) if parent is None else _new_folder(parent, "scenario-" + call.id)
        host_args = {k: args[k] for k in ("comp_id", "comp_name", "project_token", "frames", "times", "element_layer_ids",
                                          "plate_layer_ids", "neutral_comp_id") if k in args}
        if args.get("shadow_layer_ids"):
            host_args["shadow_layer_ids"] = args["shadow_layer_ids"]
        shot = await call.host("capture_views", dict(host_args, dir=folder), "capture", kind="capture", capture_stop=True)
        env = call.last or {}
        rows = []
        for f in shot.get("frames") or []:
            views = f.get("views") if isinstance(f, dict) and isinstance(f.get("views"), dict) else {}
            views = {k: views[k] for k in VIEW_KEYS if _own_file(views.get(k), folder)}
            if all(k in views for k in ("composite", "plate", "element")):
                rows.append((f, views))
        depth = None
        for _f, views in rows:
            try:
                depth = media.png_info(views["composite"])["bit_depth"]
                break
            except media.MediaError:
                continue
        for _f, views in rows:
            for p in views.values():
                _view_size(p, "A captured frame")       # every view of every row: a neutral view comes from another comp
        warnings = _warnings(shot, depth)
        if call.stayed:
            warnings.append({"code": "flags_not_restored", "message": one_line("; ".join(call.stayed), 300)})
        call.step("gates", after_last_job=True)
        sets = []
        for f, views in rows:
            loaders = {k: (lambda p=p: _encoded(_read_frame(p, None, GATE_VIEW_MAX_PIXELS)[0], shot)) for k, p in views.items()}
            if neutral and "neutral" not in loaders:
                loaders["neutral"] = lambda: _view_file(neutral, None)
                views = dict(views, neutral=neutral)
            sets.append(({"frame": f.get("frame"), "display_frame": f.get("display_frame"), "time": f.get("time"), "views": views}, loaders))
        left = min(float(catalog.GATES_LIMIT_S), call.left_s())
        if left <= 1 or not sets:
            frames, incomplete = [], True
        else:
            opts = _gate_opts(args, _forced_skips(warnings, bool(args.get("shadow_layer_ids"))))

            def judge(sets, opts, deadline, stopped):
                return _judge(sets, opts, deadline, lambda: stopped() or call.cancelled)
            try:
                # through the single pixel lock, like every decode of the server
                frames, incomplete = await _bounded(call, left + 5, judge, sets, opts, time.monotonic() + left)
            except ToolError as e:
                if e.type != "Timeout":
                    raise
                frames, incomplete = [], True
        incomplete = incomplete or shot.get("incomplete") is True or len(frames) < len(rows)
        undo = env.get("undo_name") if isinstance(env.get("undo_name"), str) else None
        return _result(frames, incomplete, warnings, shot.get("linearized") is True, folder, one_line(undo, 128) if undo else None)

    return await eng.answer(eng.start("check_integration", client, from_capture))


TOOLS = {"tag_layer": tag_layer, "import_result": import_result, "swap_placeholder": swap_placeholder, "fit_model": fit_model,
         "add_environment_light": add_environment_light, "check_integration": check_integration}
