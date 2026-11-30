"""`python -I -m scenario_after_effects.tool`: the one-shot commands the panel runs (SPEC 2.3, 2.4). No MCP, no mailbox.

  probe <file>
      What a downloaded result is (kind, size, top alpha, frame rate, pixel format), as the server's import reads it.
  encode --bpc <8|16|32> --linear <0|1> --engine <adobe|ocio> --working-space <name> --quantized <0|1> [--max-side <n>] <file> <out>
      A captured frame as an 8-bit sRGB PNG to send as a reference: the gain of a 32 bpc capture taken back, linear values
      encoded, straight alpha kept, no ancillary chunk. A PNG does not carry the project's colour state, so the panel gives it.
      With --max-side (64 to 16384) a frame whose longer side is over n pixels is reduced to n, by area averaging.

One JSON object on standard output: {"ok": true, ...} or {"ok": false, "error": {"type", "message"}}. Exit status 0, 1 for a
refusal, 2 for a wrong command line. Paths are absolute and go through the path rule; `out` is never overwritten.
"""
import json
import os
import sys

ENGINES = ("adobe", "ocio")


def _usage():
    sys.stderr.write("usage: tool probe <file> | tool encode --bpc <8|16|32> --linear <0|1> --engine <adobe|ocio> "
                     "--working-space <name> --quantized <0|1> [--max-side <n>] <file> <out>\n")
    return 2


def _probe(path):
    from . import paths, probe
    from .errors import refused
    real = paths.resolve(path)
    kind = probe.sniff(real)
    if kind is None:
        probe.probe(real, "image")              # says what the file is, or that it is missing or too large
        raise refused("UnsupportedType")
    return {"ok": True, "probe": probe.probe(real, kind)}


def _encode(opts, src, out):
    import cv2
    import numpy as np
    from . import media, paths
    from .errors import refused
    from .tools import _warnings
    real, target = paths.resolve(src), paths.resolve(out)
    if not target.lower().endswith(".png"):
        raise refused("InvalidParameter", "The encoded frame is written as a .png file.")
    try:
        rgba, info = media.read_png(real)       # pixels, size and depth from one read of the file
    except media.MediaError:
        raise refused("KindMismatch", "The frame is not a PNG file of 8 or 16 bits.") from None
    state = {"linearized": opts["linear"], "color_engine": opts["engine"], "working_space": opts["working_space"],
             "quantized": opts["quantized"]}
    rgb = rgba[:, :, :3] * (10.0 if opts["bpc"] == 32 else 1.0)
    if opts["linear"]:
        rgb = media.srgb_encode(rgb)
    full = np.clip(np.concatenate([rgb, rgba[:, :, 3:4]], axis=-1), 0.0, 1.0)
    width, height, reduced = info["width"], info["height"], False
    side = opts.get("max_side")
    if side and max(width, height) > side:
        k = side / float(max(width, height))
        width, height, reduced = max(1, int(round(width * k))), max(1, int(round(height * k))), True
        # colour is averaged weighted by alpha, so a transparent pixel does not darken the edge of what it touches
        a = full[:, :, 3:4]
        small_a = cv2.resize(a, (width, height), interpolation=cv2.INTER_AREA).reshape(height, width, 1)
        small_c = cv2.resize(full[:, :, :3] * a, (width, height), interpolation=cv2.INTER_AREA)
        full = np.concatenate([np.where(small_a > 1e-6, small_c / np.maximum(small_a, 1e-6), 0.0), small_a], axis=-1)
    out8 = (np.clip(full, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8)
    done, data = cv2.imencode(".png", np.ascontiguousarray(out8[:, :, [2, 1, 0, 3]]))
    if not done:
        raise refused("Internal", "The frame could not be encoded.")
    # written under a name of its own, then given its name by a hard link, which never replaces a file: a reader sees the
    # whole frame or no file, and a write that fails leaves nothing under the name asked for
    part = "%s.%d.part" % (target, os.getpid())
    try:
        fd = os.open(part, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
    except FileExistsError:
        raise refused("FileExists") from None
    except OSError:
        raise refused("FileNotFound", "The folder of the encoded frame does not exist or cannot be written.") from None
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data.tobytes())
        os.link(part, target)
    except FileExistsError:
        raise refused("FileExists") from None
    except OSError as e:
        import errno
        if e.errno == errno.ENOSPC:
            raise refused("DiskFull") from None
        raise refused("Internal", "The encoded frame could not be written.") from None
    finally:
        try:
            os.unlink(part)
        except OSError:
            pass        # already gone
    return {"ok": True, "out": target, "width": width, "height": height, "reduced": reduced, "gain_applied": 10 if opts["bpc"] == 32 else 1,
            "warnings": _warnings(state, info["bit_depth"])}


def _encode_args(argv):
    """The fixed form the panel passes: five options with a value each, --max-side or not, then the two paths. None when it
    is not that."""
    names = {"--bpc": "bpc", "--linear": "linear", "--engine": "engine", "--working-space": "working_space", "--quantized": "quantized",
             "--max-side": "max_side"}
    opts, rest, i = {}, [], 0
    while i < len(argv):
        if argv[i] in names and i + 1 < len(argv) and names[argv[i]] not in opts:
            opts[names[argv[i]]] = argv[i + 1]
            i += 2
        elif argv[i].startswith("--"):
            return None
        else:
            rest.append(argv[i])
            i += 1
    side = opts.pop("max_side", None)
    if len(opts) != 5 or len(rest) != 2 or opts["bpc"] not in ("8", "16", "32") or opts["engine"] not in ENGINES \
            or opts["linear"] not in ("0", "1") or opts["quantized"] not in ("0", "1") or len(opts["working_space"]) > 255:
        return None
    if side is not None and not (side.isascii() and side.isdigit() and len(side) <= 5 and 64 <= int(side) <= 16384):
        return None
    return {"bpc": int(opts["bpc"]), "linear": opts["linear"] == "1", "engine": opts["engine"], "working_space": opts["working_space"],
            "quantized": opts["quantized"] == "1", "max_side": int(side) if side is not None else None}, rest[0], rest[1]


def main(argv=None):
    argv = sys.argv[1:] if argv is None else list(argv)
    from .errors import ToolError, scrub
    try:
        if len(argv) == 2 and argv[0] == "probe":
            result = _probe(argv[1])
        elif argv and argv[0] == "encode":
            parsed = _encode_args(argv[1:])
            if parsed is None:
                return _usage()
            result = _encode(*parsed)
        else:
            return _usage()
    except ToolError as e:
        result = {"ok": False, "error": e.error()}
    except Exception as e:                      # a fault of the command itself: its type only, never its text
        result = {"ok": False, "error": {"type": "Internal", "message": "The command raised an error it did not expect (%s)." % type(e).__name__}}
    sys.stdout.write(json.dumps(scrub(result), ensure_ascii=True) + "\n")
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    from scenario_after_effects.__main__ import _prepare
    _prepare()
    raise SystemExit(main())
