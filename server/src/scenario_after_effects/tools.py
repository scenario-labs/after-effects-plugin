"""The tools of the local server, M1: scenario_status, read_tags, export_frames, wait_for_call (SPEC 3.2).

Each tool is `async fn(server, args, client)`. args already passed validate.clean. The order of the checks is the one of
SPEC 3.1: arguments and groups; path form; After Effects reachable; the switch; busy; files; then the bridge's own checks.
"""
import asyncio
import errno
import os
import stat

from . import catalog, media, paths
from .errors import ToolError, one_line, refused

NOT_IMPLEMENTED = "This tool is not in this build yet."
SRGB_NAMES = ("", "none")


def _age_s(now, then):
    return round(max(0, now - then) / 1000.0, 1) if isinstance(then, (int, float)) else None


def _may_wait(eng, call_id, client):
    """True when wait_for_call would answer this client for this call: a call of this server started by this client, or
    the record of a server that is gone, of the same client."""
    if not isinstance(call_id, str):
        return False
    call = eng.calls.get(call_id)
    if call is not None:
        return call.client == client
    try:
        rec = eng.read_record(call_id)
    except (ToolError, OSError):
        return False
    return isinstance(rec, dict) and eng._readable(rec, client)


# ---- scenario_status ---------------------------------------------------------------------------------------------------
async def scenario_status(srv, args, client):
    eng = srv.engine
    out = {"connected": False, "server_version": catalog.VERSION, "ffmpeg": media.ffmpeg_path() is not None}
    try:
        status = await eng.reach()
    except ToolError as e:
        out["reason"] = e.text()
        return out
    now = eng.now()

    def from_heartbeat(status):
        out.update(connected=True, plugin_version=one_line(status.get("version"), 32),
                   after_effects_version=one_line(status.get("after_effects_version"), 32),
                   heartbeat_age_s=_age_s(eng.now(), status.get("heartbeat")),
                   switches=status.get("switches") if isinstance(status.get("switches"), dict) else None)
        job = eng.running_job(status)
        if job is not None:
            expires = job.get("expires")
            out["busy"] = {"tool": one_line(job.get("tool"), 64) if job.get("tool") else None,
                           "age_s": _age_s(eng.now(), job.get("started")),
                           "overdue": isinstance(expires, (int, float)) and eng.now() > expires}
            # the call id only for a call this client could wait for: another agent's call, and a call of another
            # session of the same client, are shown by their tool and age
            if _may_wait(eng, job.get("call"), client):
                out["busy"]["call_id"] = job.get("call")
        return out

    if eng.running_job(status) is not None:
        return from_heartbeat(status)           # answered from the heartbeat, without queueing behind the job
    try:
        eng.busy(status)
    except ToolError as e:
        out["reason"] = e.text()
        return out

    async def steps(call):
        return await call.host("scenario_status", args, None, kind="read")

    call = eng.start("scenario_status", client, steps, keeps_record=False)
    try:
        result = await eng.answer(call)
    except ToolError as e:
        if e.type == "Timeout":                 # past its own 10 s: the last heartbeat, marked stale
            out["stale"] = True
            return from_heartbeat(eng.mb.status() or status)
        if e.type == "JobInterrupted":
            out["reason"] = refused("NotConnected").text()
            return out
        if e.type in ("InvalidParameter", "CompNotFound"):
            raise ToolError(e.type, e.message)
        raise ToolError("Internal", e.message if e.type == "Internal" else "After Effects answered %s to a status read." % e.type)
    if result.get("still_running"):             # cannot happen within 10 s; answered as stale all the same
        out["stale"] = True
        return from_heartbeat(eng.mb.status() or status)
    out.update(connected=True, heartbeat_age_s=_age_s(now, status.get("heartbeat")))
    for k in ("plugin_version", "after_effects_version", "os", "signed_in", "project_name", "uncertain_jobs", "switches", "project",
              "comps", "active_comp", "comp", "selected_layers", "truncated"):
        if k in result:
            out[k] = result[k]
    return out


# ---- read_tags ---------------------------------------------------------------------------------------------------------
async def read_tags(srv, args, client):
    eng = srv.engine
    eng.busy(await eng.reach())

    async def steps(call):
        result = await call.host("read_tags", args, "read", kind="read")
        return {k: result[k] for k in ("layers", "items", "truncated") if k in result}

    return await eng.answer(eng.start("read_tags", client, steps))


# ---- export_frames -----------------------------------------------------------------------------------------------------
def _out_dir(path):
    """An existing folder that is not a symbolic link (SPEC 2.3 Files). Returns its resolved path.
    Nothing is looked up through a link that was not checked first: the folders above are walked by the path rule, and the
    folder itself is looked at only under its resolved parent."""
    normal = paths.form(path)
    parent, leaf = os.path.split(normal)
    if not leaf:
        raise refused("InvalidParameter", "out_dir is the root of a volume. Give a folder.")
    here = os.path.join(paths.resolve(parent), leaf)
    real = paths.resolve(here)                  # rule 3 on the joined path, then one lstat of a folder whose parent holds no link
    if real != here:
        raise refused("InvalidParameter", "out_dir is a symbolic link. Give the folder itself.")
    try:
        st = os.lstat(real)
    except OSError:
        raise refused("FileNotFound", "out_dir does not exist.") from None
    if not stat.S_ISDIR(st.st_mode):
        raise refused("InvalidParameter", "out_dir is not a folder.")
    return real


def _new_folder(parent, name):
    """A new folder in out_dir, made through a descriptor of out_dir opened without following a link: a level swapped for a
    link after _out_dir looked at it is refused, never followed."""
    try:
        if hasattr(os, "O_DIRECTORY") and os.mkdir in os.supports_dir_fd:
            fd = os.open(parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                os.mkdir(name, 0o700, dir_fd=fd)
            finally:
                os.close(fd)
        else:
            os.mkdir(os.path.join(parent, name), 0o700)     # Windows (written, not run)
    except FileExistsError:
        raise refused("FileExists") from None
    except OSError as e:
        if e.errno == errno.ENOSPC:
            raise refused("DiskFull") from None
        raise refused("FileNotFound", "A folder for the frames could not be made in out_dir.") from None
    return os.path.join(parent, name)


def _warnings(info, png_depth):
    out = []
    if info.get("linearized") is True and png_depth == 8:
        out.append({"code": "linear_8bit_capture", "message": "The project is linearized and the frames are 8-bit: the darks "
                    "cannot be encoded without loss."})
    space = str(info.get("working_space") or "").strip().lower()
    if info.get("color_engine") == "ocio" or not (space in SRGB_NAMES or space.startswith("srgb")):
        out.append({"code": "non_srgb_capture", "message": "The project uses OCIO or a working space other than sRGB: the "
                    "frames are not colour-accurate and must not be read as sRGB."})
    if info.get("quantized") is True:
        out.append({"code": "quantized_capture", "message": "An Advanced 3D comp at 32 bpc, or one nested in the comp: the "
                    "frames hold about 25 levels."})
    return out


async def export_frames(srv, args, client):
    eng = srv.engine
    isolate = "layer_ids" in args or "layer_names" in args
    if "out_dir" in args:
        paths.form(args["out_dir"])                             # path form, before After Effects is asked anything
    status = await eng.reach()
    if isolate:
        eng.switch_on(status)
    eng.busy(status)
    parent = _out_dir(args["out_dir"]) if "out_dir" in args else None
    want_sheet = args.get("sheet", True)
    max_px = args.get("max_px", 1600)
    host_args = {k: v for k, v in args.items() if k not in ("out_dir", "sheet", "max_px")}

    async def steps(call):
        if parent is None:
            folder = call.folder()
            os.makedirs(folder, mode=0o700, exist_ok=True)
        else:
            folder = _new_folder(parent, "scenario-" + call.id)
        result = await call.host("export_frames", dict(host_args, dir=folder), "capture",
                                 kind="capture" if isolate else "read", capture_stop=True)
        env = call.last or {}
        # only files the job lists, and only inside the folder made for this call
        frames, missing = [], False
        for f in result.get("frames") or []:
            if isinstance(f, dict) and isinstance(f.get("path"), str) and paths.inside(f["path"], folder) and not paths.is_link(f["path"]):
                if not os.path.isfile(f["path"]):
                    missing = True          # listed by the job, gone since: never answered as a frame
                    continue
                frames.append({k: f[k] for k in ("path", "frame", "display_frame", "time", "layer_id", "wait_ms") if k in f})
        bpc = result.get("bpc")
        depth = None
        for f in frames:
            try:
                depth = media.png_info(f["path"])["bit_depth"]
                break
            except media.MediaError:
                continue
        out = {"frames": frames, "comp_id": result.get("comp_id"), "incomplete": result.get("incomplete") is True or missing, "bpc": bpc,
               "png_bit_depth": depth, "linear": result.get("linearized") is True, "gain_applied": 10 if bpc == 32 else 1,
               "sheet": None, "dir": folder, "undo_name": env.get("undo_name") if isolate else None,
               "warnings": _warnings(result, depth)}
        if call.stayed:
            out["warnings"].append({"code": "flags_not_restored", "message": one_line("; ".join(call.stayed), 300)})
        if want_sheet and frames:
            call.step("sheet", after_last_job=True)
            limit = min(float(catalog.SHEET_LIMIT_S), call.left_s())
            why = await _sheet(frames, os.path.join(folder, "sheet.png"), max_px, result, out["warnings"], limit) if limit > 1 else "time"
            if why is None:
                out["sheet"] = os.path.join(folder, "sheet.png")
            else:
                out["incomplete"] = True
                out["warnings"].append({"code": "sheet_skipped", "message": SHEET_SKIPPED[why]})
        return out

    return await eng.answer(eng.start("export_frames", client, steps))


SHEET_SKIPPED = {"time": "No time was left for the contact sheet; the frames are in dir.",
                 "failed": "The contact sheet could not be made (a frame could not be read, or the sheet could not be "
                           "written: the disk may be full); the frames are in dir."}


async def _sheet(frames, out_path, max_px, info, warnings, limit_s):
    """The contact sheet, in a worker thread, bounded. None when it was made; "time" when it was not made in time, "failed"
    when it could not be made (a frame not read, the sheet not written)."""
    stop = {"now": False}
    rows = []
    for f in frames:
        label = "f %s" % f.get("display_frame", f.get("frame"))
        if "layer_id" in f:
            label += "  layer %s" % f["layer_id"]
        rows.append({"path": f["path"], "label": label})
    codes = [w["code"] for w in warnings]
    notes = ["Comp background shown; the PNG files are written transparent."]
    if "non_srgb_capture" in codes:
        notes.append("Not colour-accurate: OCIO or a working space other than sRGB.")
    if "quantized_capture" in codes:
        notes.append("Quantized: an Advanced 3D comp at 32 bpc holds about 25 levels.")
    if "linear_8bit_capture" in codes:
        notes.append("Linear values in 8-bit files: the darks are lost.")
    bg = info.get("background") if isinstance(info.get("background"), list) and len(info.get("background")) == 3 else [0, 0, 0]
    scale = info.get("png_scale") if isinstance(info.get("png_scale"), (int, float)) and info.get("png_scale") > 0 else 1
    def work():
        # the single pixel lock of the server (media.PIXEL_WORK), waited for within this step's own limit
        while not media.PIXEL_WORK.acquire(timeout=0.1):
            if stop["now"]:
                raise media.MediaError("stopped")
        try:
            return media.contact_sheet(rows, out_path, max_px, 1.0 / scale, info.get("linearized") is True,
                                       [float(x) if isinstance(x, (int, float)) else 0.0 for x in bg], notes, lambda: stop["now"])
        finally:
            media.PIXEL_WORK.release()
    try:
        await asyncio.wait_for(asyncio.to_thread(work), timeout=limit_s)
        return None
    except asyncio.TimeoutError:
        stop["now"] = True
        return "time"
    except (media.MediaError, OSError, Warning):
        stop["now"] = True
        return "failed"
    except asyncio.CancelledError:
        stop["now"] = True
        raise


# ---- wait_for_call -----------------------------------------------------------------------------------------------------
async def wait_for_call(srv, args, client):
    srv.engine.mb.ensure()
    return await srv.engine.wait(args["call_id"], args.get("timeout", 45), client)


TOOLS = {"scenario_status": scenario_status, "read_tags": read_tags, "export_frames": export_frames, "wait_for_call": wait_for_call}
