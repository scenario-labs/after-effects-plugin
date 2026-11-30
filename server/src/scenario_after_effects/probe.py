"""The file probe (SPEC 2.3 Media limits, 3.2 import_result): what a generated file is, read before After Effects imports it.

The file comes from an agent, so this module is a security boundary. It follows no reference to another file or to the
network, decodes nothing over the caps, and runs ffmpeg only as an argument list (never a shell), by the absolute path
media.ffmpeg_path() gives, with -nostdin, -protocol_whitelist file, a demuxer named with -f after the container signature
was checked here, the input as file:<absolute path>, 30 s per run and a small environment.

Order of the checks, for every kind: the file itself (lstat, a regular file, opened without following a link), the size cap
of the kind, the signature of the first bytes, then the header, then (only when needed and within the pixel cap) a decode.
Messages are one plain sentence and never quote the file's content or a path.
"""
import contextlib
import json
import math
import os
import re
import stat
import struct
import subprocess
import threading
import warnings

from . import catalog, media
from .errors import ToolError, one_line, refused

CAPS = {
    "image": 200 * 1024 ** 2,
    "depth": 200 * 1024 ** 2,
    "layer_split": 200 * 1024 ** 2,
    "video": 4 * 1024 ** 3,
    "audio": 500 * 1024 ** 2,
    "model3d": 500 * 1024 ** 2,
    "hdri": 500 * 1024 ** 2,         # not in the spec: an equirectangular EXR at 16K is over the image cap
}
MAX_PIXELS = media.MAX_PIXELS
ALPHA_MAX_PIXELS = 8192 * 8192       # above it the alpha channel is not decoded (about 0.5 GB at 16 bits per channel)
ALPHA_LIFT_TOPS = (252, 253)         # the top alphas at which the lift was measured
RUN_TIMEOUT_S = 30
STDERR_HEAD = 64 * 1024              # stream facts are at the start of ffmpeg's report
STDERR_TAIL = 4 * 1024               # the frame count and the loudness summary are at its end
HEAD_BYTES = 64
GLB_JSON_CAP = 64 * 1024 ** 2
GLB_MAX_CHUNKS = 64
JSON_MAX_DEPTH = 256
ATOM_MAX_CHILDREN = 4096
ATOM_MAX_TOP = 4096
DREF_MAX_ENTRIES = 64
SEQUENCE_MAX_FILES = 100_000
TOLERATED_IN_SEQUENCE = (".DS_Store",)   # the Finder writes it in any folder it shows; After Effects never reads it as a frame
ENV_KEYS = ("HOME", "TMPDIR", "LANG")

IMAGE_FORMATS = ("png", "jpeg", "webp", "tiff", "psd")
SEQUENCE_FORMATS = ("png", "jpeg", "tiff", "exr")
VIDEO_FORMATS = ("mov", "mp4", "mkv", "webm")
AUDIO_FORMATS = ("wav", "mp3", "aac", "flac", "m4a")
# the demuxer named with -f for each container this module accepts; nothing else reaches ffmpeg
DEMUXERS = {"mov": ["-f", "mov", "-enable_drefs", "0"], "mp4": ["-f", "mov", "-enable_drefs", "0"],
            "m4a": ["-f", "mov", "-enable_drefs", "0"], "mkv": ["-f", "matroska"], "webm": ["-f", "matroska"],
            "wav": ["-f", "wav"], "mp3": ["-f", "mp3"], "aac": ["-f", "aac"], "flac": ["-f", "flac"]}
DESCRIBE = {"png": "a PNG image", "jpeg": "a JPEG image", "webp": "a WebP image", "tiff": "a TIFF image", "psd": "a PSD image",
            "exr": "an OpenEXR image", "hdr": "a Radiance HDR image", "mov": "a QuickTime movie", "mp4": "an MP4 movie",
            "mkv": "a Matroska movie", "webm": "a WebM movie", "wav": "a WAV audio file", "mp3": "an MP3 audio file",
            "aac": "an AAC audio file", "flac": "a FLAC audio file", "m4a": "an MP4 audio file", "glb": "a GLB model",
            "gif": "a GIF image", "playlist": "a playlist", "concat": "a concat list", "ogg": "an Ogg file", "avi": "an AVI movie",
            "gltf": "a glTF text file"}
QT_TOP = (b"ftyp", b"moov", b"mdat", b"free", b"skip", b"wide", b"pnot", b"uuid")
ALPHA_PIX = re.compile(r"^(yuva|gbrap|rgba|bgra|argb|abgr|ya\d|ayuv|pal8)")
NTSC = {23.98: 24000 / 1001, 29.97: 30000 / 1001, 47.95: 48000 / 1001, 59.94: 60000 / 1001, 119.88: 120000 / 1001}
CHANNEL_LAYOUTS = {"mono": 1, "stereo": 2, "2.1": 3, "3.0": 3, "quad": 4, "4.0": 4, "5.0": 5, "5.0(side)": 5, "5.1": 6,
                   "5.1(side)": 6, "6.1": 7, "7.1": 8, "7.1(wide)": 8}

try:
    from PIL import Image
    # Pillow's own bomb check at the spec's cap: a warning (over the cap) is an error, above twice the cap Pillow refuses
    if Image.MAX_IMAGE_PIXELS is None or Image.MAX_IMAGE_PIXELS < MAX_PIXELS:
        Image.MAX_IMAGE_PIXELS = MAX_PIXELS
    warnings.filterwarnings("error", category=Image.DecompressionBombWarning)
except ImportError:          # pragma: no cover, Pillow is a locked dependency
    Image = None


# ---------------------------------------------------------------- the file itself

def _stat(path):
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        raise refused("FileNotFound", "The file does not exist.") from None
    except OSError:
        raise refused("FileNotFound", "The file cannot be read.") from None
    if not stat.S_ISREG(st.st_mode):
        raise refused("FileNotFound", "The path does not name a regular file.")
    return st


_HELD = threading.local()           # path -> descriptor of the files the probe running in this thread holds open


def _open_fd(path):
    """One descriptor on a regular file: never through a link, never waiting on a FIFO or a device (media.open_regular)."""
    try:
        return media.open_regular(path)
    except FileNotFoundError:
        raise refused("FileNotFound", "The file does not exist.") from None
    except OSError:
        raise refused("FileNotFound", "The file cannot be read, is a link, or is not a regular file.") from None


def _held_fd(path):
    return getattr(_HELD, "files", {}).get(path)


@contextlib.contextmanager
def _hold(paths):
    """Every file of one probe opened once, for the whole probe: each reader below (the header, the alpha, the data
    references, the GLB chunks, ffmpeg) reads through that descriptor, so all of them read the same file, whatever is
    renamed over the path meanwhile. Yields the fstat of each file."""
    files = getattr(_HELD, "files", None)
    if files is None:
        files = _HELD.files = {}
    mine = []
    try:
        stats = []
        for p in paths:
            if p in files:
                stats.append(os.fstat(files[p]))
                continue
            fd = _open_fd(p)
            files[p] = fd
            mine.append(p)
            stats.append(os.fstat(fd))
        yield stats
    finally:
        for p in mine:
            try:
                os.close(files.pop(p))
            except OSError:
                pass        # already closed


def _open(path):
    """The file as a binary stream from its start: through the descriptor the probe holds, else opened once here."""
    fd = _held_fd(path)
    if fd is not None:
        fd = os.dup(fd)
        os.lseek(fd, 0, os.SEEK_SET)
    else:
        fd = _open_fd(path)
    return os.fdopen(fd, "rb")


def _head(path, n=HEAD_BYTES):
    with _open(path) as f:
        return f.read(n)


def _cap(st, kind):
    cap = CAPS.get(kind, CAPS["image"])
    if st.st_size > cap:
        raise refused("TooLarge", "The file is %s, over the %s limit for %s." % (_size_text(st.st_size), _size_text(cap), kind))
    if st.st_size == 0:
        raise refused("KindMismatch", "The file is empty.")


def _size_text(n):
    for unit, k in (("GB", 1024 ** 3), ("MB", 1024 ** 2), ("KB", 1024)):
        if n >= k:
            return "%.0f %s" % (n / k, unit) if n % k == 0 else "%.1f %s" % (n / k, unit)
    return "%d bytes" % n


def _cancel_check(cancelled):
    if cancelled is not None and cancelled():
        raise refused("Cancelled", "The call was cancelled during the file probe.")


# ---------------------------------------------------------------- signatures

def _signature(head):
    """The format named by the first bytes, or None. Text formats ffmpeg would follow (playlists, concat lists) are named so
    that the refusal can say what was found."""
    if head.startswith(media.PNG_SIGNATURE):
        return "png"
    if head.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp"
    if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
        return "wav"
    if head[:4] == b"RIFF" and head[8:12] == b"AVI ":
        return "avi"
    if head[:4] in (b"II*\x00", b"MM\x00*"):
        return "tiff"
    if head[:4] == b"8BPS":
        return "psd"
    if head[:4] == b"\x76\x2f\x31\x01":
        return "exr"
    if head.startswith(b"#?RADIANCE") or head.startswith(b"#?RGBE"):
        return "hdr"
    if head[:4] == b"glTF":
        return "glb"
    if head[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    if head[:4] == b"fLaC":
        return "flac"
    if head[:4] == b"OggS":
        return "ogg"
    if head[:4] == b"\x1a\x45\xdf\xa3":
        return _ebml_doctype(head)
    if len(head) >= 12 and head[4:8] in QT_TOP:
        if head[4:8] == b"ftyp":
            brand = head[8:12]
            if brand == b"qt  ":
                return "mov"
            if brand in (b"M4A ", b"M4B "):
                return "m4a"
            return "mp4"
        return "mov"
    if head.startswith(b"ID3"):
        return "mp3"            # an ID3 tag; what follows it is checked by _audio_after_id3
    if len(head) >= 2 and head[0] == 0xFF and head[1] & 0xE0 == 0xE0:
        layer = (head[1] >> 1) & 0x3
        return "aac" if layer == 0 else "mp3"
    text = head.lstrip(b"\xef\xbb\xbf \t\r\n").lower()
    if text.startswith(b"#extm3u") or text.startswith(b"#ext-x"):
        return "playlist"
    if text.startswith(b"ffconcat") or text.startswith(b"file ") or text.startswith(b"file\t"):
        return "concat"
    if text.startswith(b"{") and b"asset" in text:
        return "gltf"
    return None


def _ebml_doctype(head):
    i = head.find(b"\x42\x82")
    if i < 0 or i + 3 > len(head):
        return "mkv"
    size_byte = head[i + 2]
    if size_byte & 0x80:
        n = size_byte & 0x7F
        doc = head[i + 3:i + 3 + n]
        if doc == b"webm":
            return "webm"
    return "mkv"


def sniff(path):
    """The kind a file is, by its first bytes only: image, video, audio, model3d, hdri or None."""
    try:
        st = os.lstat(path)
        if not stat.S_ISREG(st.st_mode):
            return None
        head = _head(path)
    except Exception:
        return None
    fmt = _signature(head)
    if fmt in IMAGE_FORMATS:
        return "image"
    if fmt in ("exr", "hdr"):
        return "hdri"
    if fmt in VIDEO_FORMATS:
        return "video"
    if fmt in AUDIO_FORMATS:
        return "audio"
    if fmt == "glb":
        return "model3d"
    return None


def _found(fmt):
    return DESCRIBE.get(fmt, "a file of a type the probe does not read") if fmt else "a file of a type the probe does not read"


def _mismatch(fmt, wanted):
    return refused("KindMismatch", "The file is %s, not %s." % (_found(fmt), wanted))


# ---------------------------------------------------------------- image headers

def _png_header(f, size):
    """{width, height, bit_depth, has_alpha} from IHDR and the chunks before IDAT (tRNS gives alpha to a palette or a
    grey or RGB image). Reads chunk headers only, seeking over their data."""
    f.seek(0)
    head = f.read(33)
    if len(head) < 33 or head[:8] != media.PNG_SIGNATURE or head[12:16] != b"IHDR":
        raise refused("KindMismatch", "The file has a PNG signature but no valid header.")
    width, height, depth, color = struct.unpack(">IIBB", head[16:26])
    if depth not in (1, 2, 4, 8, 16) or color not in (0, 2, 3, 4, 6):
        raise refused("KindMismatch", "The file's PNG header is not valid.")
    has_alpha = color in (4, 6)
    pos = 33
    for _ in range(4096):
        if pos + 8 > size:
            break
        f.seek(pos)
        h = f.read(8)
        if len(h) < 8:
            break
        length, ctype = struct.unpack(">I4s", h)
        if ctype in (b"IDAT", b"IEND"):
            break
        if ctype == b"tRNS":
            has_alpha = True
        pos += 12 + length
    return {"width": width, "height": height, "bit_depth": depth, "has_alpha": has_alpha, "color_type": color}


def _png_size(data):
    """(width, height) of PNG bytes, from their IHDR chunk, or None."""
    if len(data) < 33 or data[:8] != media.PNG_SIGNATURE or data[12:16] != b"IHDR":
        return None
    return struct.unpack(">II", data[16:24])


def _psd_header(head):
    if len(head) < 26:
        raise refused("KindMismatch", "The file has a PSD signature but no valid header.")
    version, channels, height, width, depth, mode = struct.unpack(">H6xHIIHH", head[4:26])
    if version not in (1, 2) or depth not in (1, 8, 16, 32):
        raise refused("KindMismatch", "The file's PSD header is not valid.")
    base = {0: 1, 1: 1, 2: 1, 3: 3, 4: 4, 7: 1, 8: 1, 9: 3}.get(mode, 3)
    return {"width": width, "height": height, "bit_depth": depth, "has_alpha": channels > base}


PILLOW_NAMES = {"jpeg": "JPEG", "webp": "WEBP", "tiff": "TIFF", "psd": "PSD", "png": "PNG"}


def _pillow_open(f, fmt):
    """Pillow on a file this module opened itself (no link followed), and only the reader of the format the signature named."""
    return Image.open(f, formats=[PILLOW_NAMES[fmt]])


def _pillow_header(path, fmt):
    """Size, mode and bits from Pillow's lazy open (the header only; no pixel is decoded)."""
    try:
        with _open(path) as f, _pillow_open(f, fmt) as im:
            width, height = im.size
            mode = im.mode
            bits = 8
            tag = getattr(im, "tag_v2", None)
            if tag is not None:
                b = tag.get(258)
                if isinstance(b, (tuple, list)) and b:
                    bits = int(b[0])
                elif isinstance(b, int):
                    bits = b
            elif mode in ("I;16", "I;16B", "I;16L", "I"):
                bits = 16
            has_alpha = mode in ("RGBA", "LA", "PA", "RGBa", "La") or (mode == "P" and "transparency" in im.info)
            if tag is not None and not has_alpha:
                extra = tag.get(338)          # ExtraSamples: 1 associated alpha, 2 unassociated
                has_alpha = bool(extra) and (extra in (1, 2) or (isinstance(extra, tuple) and any(e in (1, 2) for e in extra)))
            return {"width": width, "height": height, "bit_depth": bits, "has_alpha": has_alpha, "mode": mode}
    except (Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise refused("TooLarge", "The image's header claims more than %d million pixels." % (MAX_PIXELS // 1_000_000)) from None
    except ToolError:
        raise
    except Exception:
        raise refused("KindMismatch", "The file has an image signature but its header cannot be read.") from None


def _image_header(path, fmt, head):
    if fmt == "png":
        with _open(path) as f:
            info = _png_header(f, os.fstat(f.fileno()).st_size)
    elif fmt == "psd":
        info = _psd_header(head)
    else:
        info = _pillow_header(path, fmt)
    if info["width"] < 1 or info["height"] < 1:
        raise refused("KindMismatch", "The image's header gives no size.")
    if info["width"] * info["height"] > MAX_PIXELS:
        raise refused("TooLarge", "The image's header claims %d x %d pixels, over the %d million pixel limit."
                      % (info["width"], info["height"], MAX_PIXELS // 1_000_000))
    return info


# ---------------------------------------------------------------- image decode (alpha only)

def _alpha_plane(path, fmt, info, cancelled=None):
    """The alpha channel at the file's own depth, as (array, full) where full is the value of an opaque pixel (255, 65535
    or 1.0), or None when the image has none or is over ALPHA_MAX_PIXELS (the decode is then not made: the alpha stays
    unknown). No float copy is made. PNG and TIFF are decoded by OpenCV from bytes already read; WebP and PSD by Pillow
    with its bomb warning as an error. OpenEXR never reaches a decoder."""
    import numpy as np
    if not info["has_alpha"] or info["width"] * info["height"] > ALPHA_MAX_PIXELS:
        return None
    _cancel_check(cancelled)
    if fmt in ("png", "tiff"):
        import cv2
        with _open(path) as f:
            data = f.read(CAPS["image"] + 1)
        if len(data) > CAPS["image"] or _signature(data[:HEAD_BYTES]) != fmt:
            raise refused("KindMismatch", "The file changed while it was read.")
        if fmt == "png" and _png_size(data) != (info["width"], info["height"]):
            # the size is read again from the bytes about to be decoded: the cap holds for what is decoded
            raise refused("KindMismatch", "The file changed while it was read.")
        img = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_UNCHANGED)
        del data
        if img is not None and img.ndim == 3 and img.shape[0] == info["height"] and img.shape[1] == info["width"]:
            if img.shape[2] == 4:
                a = img[:, :, 3]
            elif img.shape[2] == 2:
                a = img[:, :, 1]
            else:
                a = None
            if a is not None:
                a = np.ascontiguousarray(a)         # the plane alone: the colour channels are let go with img
                del img
                if a.dtype == np.uint8:
                    return a, 255
                if a.dtype == np.uint16:
                    return a, 65535
                return a, 1.0
        if fmt == "png":
            if img is None:
                raise refused("KindMismatch", "The PNG image cannot be decoded.")
            return None
    if fmt == "psd" and info.get("bit_depth", 8) != 8:
        return None     # Pillow reads 8-bit PSD only; After Effects reads the rest, the top alpha stays unknown
    try:
        with _open(path) as f, _pillow_open(f, fmt) as im:
            if im.size != (info["width"], info["height"]):
                raise refused("KindMismatch", "The file changed while it was read.")
            im.load()
            if im.mode == "P":
                im = im.convert("RGBA")
            bands = im.getbands()
            if "A" not in bands:
                return None
            return np.asarray(im.getchannel("A"), dtype=np.uint8), 255
    except (Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise refused("TooLarge", "The image is over the %d million pixel limit." % (MAX_PIXELS // 1_000_000)) from None
    except ToolError:
        raise
    except Exception:
        raise refused("KindMismatch", "The image cannot be decoded.") from None


def _image(path, kind, st, fmt, head, cancelled):
    info = _image_header(path, fmt, head)
    out = {"kind": kind, "format": fmt, "bytes": st.st_size, "width": info["width"], "height": info["height"],
           "bit_depth": info["bit_depth"], "has_alpha": bool(info["has_alpha"]), "top_alpha": None, "alpha_lift": False}
    if out["has_alpha"] and info["width"] * info["height"] > ALPHA_MAX_PIXELS:
        out["alpha_not_read"] = True        # over the size the server decodes: the top alpha stays unknown, nothing is lifted
        return out
    alpha = _alpha_plane(path, fmt, info, cancelled)
    if alpha is not None:
        plane, full = alpha
        top = int(round(min(1.0, max(0.0, float(plane.max()) / full)) * 255.0))
        out["top_alpha"] = top
        # measured at 252 and 253 [RESULTS, Tool Inventory]; 254 is not measured and is left as it is
        out["alpha_lift"] = top in ALPHA_LIFT_TOPS
    elif out["has_alpha"] and fmt != "psd":
        out["has_alpha"] = False     # the header announced alpha the decoded image does not carry
    return out


# ---------------------------------------------------------------- hdri headers (no pixel work)

def _exr_header(path):
    """Width, height and channel names from the header attributes. Bounded: 64 KB, 512 attributes."""
    with _open(path) as f:
        data = f.read(64 * 1024)
    pos, width, height, channels = 8, None, None, []
    for _ in range(512):
        end = data.find(b"\x00", pos, pos + 256)
        if end < 0:
            break
        name = data[pos:end]
        if not name:
            break
        tend = data.find(b"\x00", end + 1, end + 257)
        if tend < 0 or tend + 5 > len(data):
            break
        atype = data[end + 1:tend]
        (size,) = struct.unpack("<i", data[tend + 1:tend + 5])
        vpos = tend + 5
        if size < 0 or vpos + size > len(data):
            break
        value = data[vpos:vpos + size]
        if name == b"dataWindow" and atype == b"box2i" and size == 16:
            x0, y0, x1, y1 = struct.unpack("<4i", value)
            if x1 >= x0 and y1 >= y0:
                width, height = x1 - x0 + 1, y1 - y0 + 1
        elif name == b"channels" and atype == b"chlist":
            p = 0
            for _ in range(128):
                e = value.find(b"\x00", p)
                if e <= p:
                    break
                channels.append(value[p:e].decode("latin-1"))
                p = e + 1 + 16
        pos = vpos + size
    return {"width": width, "height": height, "channels": channels}


def _hdr_header(path):
    with _open(path) as f:
        data = f.read(64 * 1024)
    m = re.search(rb"\n\n([-+][YX]) (\d{1,6}) ([-+][YX]) (\d{1,6})\n", data)
    if not m:
        return {"width": None, "height": None}
    a, b = int(m.group(2)), int(m.group(4))
    if m.group(1)[1:] == b"Y":
        return {"width": b, "height": a}
    return {"width": a, "height": b}


def _hdri(path, st, fmt, head):
    out = {"kind": "hdri", "format": fmt, "bytes": st.st_size, "width": None, "height": None, "eight_bit": False}
    if fmt == "exr":
        h = _exr_header(path)
        out.update(width=h["width"], height=h["height"])
    elif fmt == "hdr":
        out.update(_hdr_header(path))
    elif fmt in ("png", "jpeg", "tiff"):
        info = _image_header(path, fmt, head)
        out.update(width=info["width"], height=info["height"], eight_bit=fmt == "jpeg" or info["bit_depth"] <= 8)
    else:
        raise _mismatch(fmt, "an HDRI (EXR, HDR, or a PNG, JPEG or TIFF image)")
    w, h = out["width"], out["height"]
    if w is not None and h is not None:
        # the size an EXR or HDR header gives: the import cap holds for it as for any image After Effects imports. A
        # header the bounded readers above cannot find a size in is left to After Effects, as before
        if w < 1 or h < 1:
            raise refused("KindMismatch", "The HDRI's header gives no size.")
        if w * h > MAX_PIXELS:
            raise refused("TooLarge", "The HDRI's header claims %d x %d pixels, over the %d million pixel limit."
                          % (w, h, MAX_PIXELS // 1_000_000))
    return out


# ---------------------------------------------------------------- QuickTime data references

def _atoms(f, start, end, limit):
    """(type, data start, atom end) of the atoms between start and end, every size checked against the parent."""
    pos, n = start, 0
    while pos + 8 <= end:
        n += 1
        if n > limit:
            raise refused("KindMismatch", "The movie holds more atoms than the probe reads.")
        f.seek(pos)
        h = f.read(8)
        if len(h) < 8:
            raise refused("KindMismatch", "The movie's atom structure is cut short.")
        size, atype = struct.unpack(">I4s", h)
        hdr = 8
        if size == 1:
            big = f.read(8)
            if len(big) < 8:
                raise refused("KindMismatch", "The movie's atom structure is cut short.")
            (size,) = struct.unpack(">Q", big)
            hdr = 16
        elif size == 0:
            size = end - pos
        if size < hdr or pos + size > end:
            raise refused("KindMismatch", "The movie's atom sizes do not fit the file.")
        yield atype, pos + hdr, pos + size
        pos += size


def _check_drefs(path, size):
    """Refuse a QuickTime or MP4 file whose data references point outside it (moov > trak > mdia > minf > dinf > dref),
    whose movie header is compressed (cmov) and so cannot be checked, or that is a reference movie (rmra: a list of other
    movies, by address or by path)."""
    with _open(path) as f:
        for atype, s, e in _atoms(f, 0, size, ATOM_MAX_TOP):
            if atype != b"moov":
                continue
            for t, ts, te in _atoms(f, s, e, ATOM_MAX_CHILDREN):
                if t == b"cmov":
                    raise refused("KindMismatch", "The movie's header is compressed, so its data references cannot be checked.")
                if t == b"rmra":
                    raise refused("KindMismatch", "The movie is a reference movie: it names other movies to play in its place.")
                if t != b"trak":
                    continue
                for m, ms, me in _atoms(f, ts, te, ATOM_MAX_CHILDREN):
                    if m != b"mdia":
                        continue
                    for i, is_, ie in _atoms(f, ms, me, ATOM_MAX_CHILDREN):
                        if i != b"minf":
                            continue
                        for d, ds, de in _atoms(f, is_, ie, ATOM_MAX_CHILDREN):
                            if d != b"dinf":
                                continue
                            for r, rs, re_ in _atoms(f, ds, de, ATOM_MAX_CHILDREN):
                                if r == b"dref":
                                    _check_dref(f, rs, re_)


def _check_dref(f, start, end):
    if end - start < 8:
        raise refused("KindMismatch", "The movie's data reference table is cut short.")
    f.seek(start)
    _vf, count = struct.unpack(">II", f.read(8))
    if count > DREF_MAX_ENTRIES:
        raise refused("KindMismatch", "The movie's data reference table is too long.")
    seen = 0
    for etype, es, ee in _atoms(f, start + 8, end, DREF_MAX_ENTRIES):
        seen += 1
        if ee - es < 4:
            raise refused("KindMismatch", "A data reference of the movie is cut short.")
        f.seek(es)
        flags = struct.unpack(">I", f.read(4))[0] & 0xFFFFFF
        if not flags & 1:
            raise refused("KindMismatch", "The movie refers to media outside the file (a data reference that is not "
                                          "self-contained); export it self-contained.")
    if seen != count:
        raise refused("KindMismatch", "The movie's data reference table does not match its count.")


# ---------------------------------------------------------------- ffmpeg

def _small_env():
    return {k: os.environ[k] for k in ENV_KEYS if k in os.environ}


def _ffmpeg():
    exe = media.ffmpeg_path()
    if not exe or not os.path.isabs(exe):
        raise refused("FfmpegMissing", "The ffmpeg program of the installed package is missing.")
    return exe


def _run_ffmpeg(fmt, path, tail_args):
    """ffmpeg on one input, as an argument list. Returns (head, tail, exit code), head and tail being those of its report on
    stderr, or None when the run passed its time limit. A non-zero exit is expected for a run without an output; a counting
    or loudness run that exits non-zero stopped before the end of the file, and its figures are not used. ffmpeg reads the
    file through a copy of the descriptor the probe holds, passed to it and named /dev/fd/<n> (macOS gives a copy of that
    descriptor, not a new lookup of the path): it reads the file the probe checked, whatever is renamed over the path
    meanwhile."""
    exe = _ffmpeg()
    fd = _open_fd(path) if _held_fd(path) is None else os.dup(_held_fd(path))
    try:
        os.lseek(fd, 0, os.SEEK_SET)
        source = "file:/dev/fd/%d" % fd if os.path.isdir("/dev/fd") else "file:" + os.path.abspath(path)
        args = [exe, "-hide_banner", "-nostdin", "-protocol_whitelist", "file"] + DEMUXERS[fmt] + ["-i", source] + list(tail_args)
        try:
            run = subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True, timeout=RUN_TIMEOUT_S, env=_small_env(),
                                 shell=False, check=False, pass_fds=(fd,))
        except subprocess.TimeoutExpired:
            return None
        except OSError:
            raise refused("FfmpegMissing", "The ffmpeg program of the installed package cannot be run.") from None
    finally:
        os.close(fd)
    err = run.stderr
    return err[:STDERR_HEAD].decode("utf-8", "replace"), err[-STDERR_TAIL:].decode("utf-8", "replace"), run.returncode


STREAM_LINE = re.compile(r"^ {2,4}Stream #0:(\d+)(?:\[[^\]]*\])?(?:\([^)]*\))?: (Video|Audio|Data|Subtitle|Attachment): (.*)$")
DURATION = re.compile(r"^ {2}Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)", re.M)


def _split_top(text):
    """Split ffmpeg's stream description on commas outside parentheses."""
    parts, depth, cur = [], 0, []
    for ch in text:
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth = max(0, depth - 1)
        if ch == "," and depth == 0:
            parts.append("".join(cur).strip())
            cur = []
        else:
            cur.append(ch)
    parts.append("".join(cur).strip())
    return parts


def _parse_streams(report):
    """Streams of input #0 from ffmpeg's report: [{index, type, codec, pix_fmt, width, height, fps, sample_rate, channels,
    attached_pic, alpha_mode}], index being the stream's number in the file (what `-map 0:<index>` names). Defensive: a
    line that does not parse gives None fields, never an exception."""
    streams, cur = [], None
    in_input = False
    for line in report.splitlines():
        if line.startswith("Input #0"):
            in_input = True
            continue
        if line.startswith("Output #") or line.startswith("Stream mapping"):
            break
        if not in_input:
            continue
        m = STREAM_LINE.match(line)
        if m:
            parts = _split_top(m.group(3))
            s = {"index": int(m.group(1)), "type": m.group(2).lower(), "codec": None, "pix_fmt": None, "width": None,
                 "height": None, "fps": None, "sample_rate": None, "channels": None, "attached_pic": "(attached pic)" in line, "alpha_mode": False}
            first = parts[0].split()
            s["codec"] = first[0][:32] if first else None
            if s["type"] == "video":
                if len(parts) > 1 and re.match(r"^[a-z0-9_]+(\(|$)", parts[1]):
                    s["pix_fmt"] = parts[1].split("(")[0][:32]
                for p in parts[1:]:
                    sz = re.match(r"^(\d{1,6})x(\d{1,6})\b", p)
                    if sz and s["width"] is None:
                        s["width"], s["height"] = int(sz.group(1)), int(sz.group(2))
                    fp = re.match(r"^(\d+(?:\.\d+)?)(k?) fps$", p)
                    if fp:
                        v = float(fp.group(1)) * (1000 if fp.group(2) else 1)
                        s["fps"] = NTSC.get(round(v, 2), v)
            elif s["type"] == "audio":
                for p in parts[1:]:
                    hz = re.match(r"^(\d{1,7}) Hz$", p)
                    if hz:
                        s["sample_rate"] = int(hz.group(1))
                    elif p in CHANNEL_LAYOUTS:
                        s["channels"] = CHANNEL_LAYOUTS[p]
                    else:
                        ch = re.match(r"^(\d{1,3}) channels", p)
                        if ch:
                            s["channels"] = int(ch.group(1))
            streams.append(s)
            cur = s
            continue
        if cur is not None and re.match(r"^ {6,8}alpha_mode\s*: 1\s*$", line):
            cur["alpha_mode"] = True
    return streams


def _duration(report):
    m = DURATION.search(report)
    if not m:
        return None
    d = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
    return round(d, 6) if math.isfinite(d) else None


def _frame_count(tail):
    found = re.findall(r"frame=\s*(\d+)", tail)
    return int(found[-1]) if found else None


def _true_peak(tail):
    m = re.search(r"True peak:\s*\n\s*Peak:\s*(-?[\d.]+|-?inf) dBFS", tail)
    if not m:
        return None
    try:
        v = float(m.group(1))
    except ValueError:
        return None
    return round(v, 2) if math.isfinite(v) else None


# ---------------------------------------------------------------- video and audio

def _video(path, st, fmt, cancelled):
    if fmt in ("mov", "mp4", "m4a"):
        _check_drefs(path, st.st_size)
    _cancel_check(cancelled)
    info = _run_ffmpeg(fmt, path, [])
    if info is None:
        raise refused("Timeout", "The file probe did not finish within %d s; nothing was imported." % RUN_TIMEOUT_S)
    streams = _parse_streams(info[0])
    videos = [s for s in streams if s["type"] == "video" and not s["attached_pic"]]
    if not videos:
        if any(s["type"] == "audio" for s in streams):
            raise refused("KindMismatch", "The file is %s with no video stream, only audio." % _found(fmt))
        raise refused("KindMismatch", "The file is %s with no video stream ffmpeg can read." % _found(fmt))
    v = videos[0]
    pix = v["pix_fmt"]
    has_alpha = bool(pix and ALPHA_PIX.match(pix) and pix != "pal8") or v["alpha_mode"]
    if v["alpha_mode"] and fmt in ("webm", "mkv"):
        raise refused("UnsupportedType", "After Effects does not import WebM with alpha; convert it to a ProRes 4444 MOV "
                                         "or a PNG sequence.")
    _cancel_check(cancelled)
    count = _run_ffmpeg(fmt, path, ["-map", "0:%d" % v["index"], "-c", "copy", "-f", "null", "-"])
    frames = _frame_count(count[1]) if count is not None and count[2] == 0 else None
    return {"kind": "video", "format": fmt, "bytes": st.st_size, "width": v["width"], "height": v["height"],
            "fps": float(v["fps"]) if v["fps"] else None, "frames": frames, "duration": _duration(info[0]),
            "pix_fmt": pix, "has_alpha": has_alpha, "codec": v["codec"]}


def _audio_fmt(path, fmt):
    """An ID3 tag can precede MP3 or ADTS AAC: look at the frame after it."""
    if fmt != "mp3":
        return fmt
    with _open(path) as f:
        head = f.read(10)
        if head[:3] != b"ID3" or len(head) < 10:
            return fmt
        size = (head[6] & 0x7F) << 21 | (head[7] & 0x7F) << 14 | (head[8] & 0x7F) << 7 | (head[9] & 0x7F)
        f.seek(10 + size + (10 if head[5] & 0x10 else 0))
        sync = f.read(2)
    if len(sync) == 2 and sync[0] == 0xFF and sync[1] & 0xE0 == 0xE0:
        return "aac" if (sync[1] >> 1) & 0x3 == 0 else "mp3"
    return fmt


def _audio(path, st, fmt, cancelled):
    fmt = _audio_fmt(path, fmt)
    if fmt in ("mov", "mp4", "m4a"):
        _check_drefs(path, st.st_size)
    _cancel_check(cancelled)
    info = _run_ffmpeg(fmt, path, [])
    if info is None:
        raise refused("Timeout", "The file probe did not finish within %d s; nothing was imported." % RUN_TIMEOUT_S)
    streams = _parse_streams(info[0])
    if any(s["type"] == "video" and not s["attached_pic"] for s in streams):
        raise refused("KindMismatch", "The file is %s with a video stream; import it as video." % _found(fmt))
    audios = [s for s in streams if s["type"] == "audio"]
    if not audios:
        raise refused("KindMismatch", "The file is %s with no audio stream ffmpeg can read." % _found(fmt))
    a = audios[0]
    _cancel_check(cancelled)
    peak = _run_ffmpeg(fmt, path, ["-map", "0:a:0", "-af", "ebur128=peak=true:framelog=verbose", "-f", "null", "-"])
    return {"kind": "audio", "format": fmt, "bytes": st.st_size, "duration": _duration(info[0]),
            "sample_rate": a["sample_rate"], "channels": a["channels"],
            "true_peak_db": _true_peak(peak[1]) if peak is not None and peak[2] == 0 else None, "codec": a["codec"]}


# ---------------------------------------------------------------- image sequences

CONTROL = re.compile(r"[\x00-\x1f\x7f]")
SEQ_NAME = re.compile(r"^(.*?)(\d+)(\.[^./]+)$", re.S)


def _sequence(path, st, fmt, head, cancelled):
    if fmt not in SEQUENCE_FORMATS:
        raise refused("KindMismatch", "The first frame of a sequence is %s, not a PNG, JPEG, TIFF or EXR image." % _found(fmt))
    folder, name = os.path.split(path)
    m = SEQ_NAME.match(name)
    if not m:
        raise refused("KindMismatch", "The first frame's name ends with no frame number before its extension.")
    prefix, ext = m.group(1), m.group(3)
    frames = 0
    try:
        with os.scandir(folder) as it:
            for n, entry in enumerate(it):
                if n >= SEQUENCE_MAX_FILES:
                    raise refused("TooLarge", "The sequence's folder holds more than %d files." % SEQUENCE_MAX_FILES)
                if n % 1024 == 0:
                    _cancel_check(cancelled)
                e = SEQ_NAME.match(entry.name)
                is_frame = bool(e) and e.group(1) == prefix and e.group(3) == ext
                if is_frame:
                    # each frame looked at, never opened: a regular file whose content is on this Mac
                    fst = os.lstat(os.path.join(folder, entry.name))
                    if not stat.S_ISREG(fst.st_mode):
                        raise refused("SequenceNotAlone", "A frame of the sequence is not a regular file (a link, a folder "
                                                          "or a special file); put the frames alone in their folder.")
                    if getattr(fst, "st_flags", 0) & media.SF_DATALESS:
                        raise refused("FileNotFound", "A frame of the sequence is kept in a cloud folder and is not downloaded "
                                                      "on this computer. Download the folder, then call the tool again.")
                    frames += 1
                elif entry.name in TOLERATED_IN_SEQUENCE and entry.is_file(follow_symlinks=False):
                    continue
                else:
                    raise refused("SequenceNotAlone", "The sequence's folder holds a file or folder that is not a frame of "
                                                      "this sequence; put the frames alone in their folder.")
    except OSError:
        raise refused("FileNotFound", "The sequence's folder cannot be listed.") from None
    if fmt == "exr":
        h = _exr_header(path)
        width, height = h["width"], h["height"]
        has_alpha, bits = "A" in h["channels"], None
    else:
        info = _image_header(path, fmt, head)
        width, height, has_alpha, bits = info["width"], info["height"], bool(info["has_alpha"]), info["bit_depth"]
    return {"kind": "video", "format": fmt, "bytes": st.st_size, "width": width, "height": height, "fps": None,
            "frames": frames, "duration": None, "pix_fmt": None, "has_alpha": has_alpha, "codec": fmt, "sequence": True,
            "bit_depth": bits}


# ---------------------------------------------------------------- GLB

def _glb(path, st):
    size = st.st_size
    with _open(path) as f:
        head = f.read(12)
        if len(head) < 12 or head[:4] != b"glTF":
            raise refused("NotAModel", "The file is not a GLB model (no glTF binary header).")
        version, length = struct.unpack("<II", head[4:12])
        if version != 2:
            raise refused("NotAModel", "The GLB is version %d; only version 2 is read." % version)
        if length != size:
            raise refused("NotAModel", "The GLB header's total length does not match the file size.")
        pos, chunks, json_bytes, bin_bytes, doc = 12, 0, None, 0, None
        while pos < length:
            chunks += 1
            if chunks > GLB_MAX_CHUNKS:
                raise refused("NotAModel", "The GLB holds more chunks than the probe reads.")
            if pos % 4:
                raise refused("NotAModel", "A GLB chunk is not aligned to 4 bytes; the model would fail to import.")
            if pos + 8 > length:
                raise refused("NotAModel", "A GLB chunk header is cut short.")
            f.seek(pos)
            clen, ctype = struct.unpack("<II", f.read(8))
            if pos + 8 + clen > length:
                raise refused("NotAModel", "A GLB chunk's length runs past the end of the file.")
            if clen % 4:
                # both ends of every chunk sit on a 4-byte boundary (glTF 2.0, GLB); the last chunk has no next one to
                # show a misaligned end, so its length is checked here
                raise refused("NotAModel", "A GLB chunk's length is not a multiple of 4 bytes, so it is not aligned; the "
                                           "model would fail to import.")
            if chunks == 1:
                if ctype != 0x4E4F534A:
                    raise refused("NotAModel", "The GLB's first chunk is not its JSON chunk.")
                if clen > GLB_JSON_CAP:
                    raise refused("NotAModel", "The GLB's JSON chunk is over the %d MB the probe reads." % (GLB_JSON_CAP // 1024 ** 2))
                json_bytes = clen
                raw = f.read(clen)
                if len(raw) != clen:
                    raise refused("NotAModel", "The GLB's JSON chunk is cut short.")
                doc = _glb_json(raw)
            elif ctype == 0x004E4942:
                if chunks != 2:
                    raise refused("NotAModel", "The GLB's BIN chunk is not its second chunk.")
                if (pos + 8) % 4:
                    raise refused("NotAModel", "The GLB's BIN chunk is not aligned to 4 bytes; the model would fail to import.")
                bin_bytes = clen
            elif ctype == 0x4E4F534A:
                raise refused("NotAModel", "The GLB holds a second JSON chunk.")
            pos += 8 + clen
    if doc is None:
        raise refused("NotAModel", "The GLB has no JSON chunk.")
    meshes, anims = doc.get("meshes"), doc.get("animations")
    return {"kind": "model3d", "format": "glb", "bytes": size, "version": version, "json_bytes": json_bytes,
            "bin_bytes": bin_bytes, "meshes": len(meshes) if isinstance(meshes, list) else 0,
            "animations": len(anims) if isinstance(anims, list) else 0}


class _Repeated(Exception):
    pass


def _no_repeat(pairs):
    out = {}
    for k, v in pairs:
        if k in out:
            raise _Repeated()
        out[k] = v
    return out


def _glb_json(raw):
    try:
        text = raw.rstrip(b" \x00").decode("utf-8")
        doc = json.loads(text, object_pairs_hook=_no_repeat)
    except _Repeated:
        # two readers of one document can each keep a different one of two equal keys: what this check reads would not be
        # what After Effects reads
        raise refused("NotAModel", "The GLB's JSON chunk names the same key twice in one object.") from None
    except (UnicodeDecodeError, ValueError, RecursionError):
        raise refused("NotAModel", "The GLB's JSON chunk is not valid JSON.") from None
    if not isinstance(doc, dict):
        raise refused("NotAModel", "The GLB's JSON chunk is not a glTF document.")
    # any "uri" key at any depth: buffers and images must be in the BIN chunk, never in another file or on the network. A
    # reader that keeps keys as C strings ends a key at U+0000: a key or a string holding it is refused, and so is a key
    # that reads "uri" once its control characters are removed
    stack = [(doc, 0)]
    while stack:
        node, depth = stack.pop()
        if depth > JSON_MAX_DEPTH:
            raise refused("NotAModel", "The GLB's JSON chunk is nested too deeply.")
        if isinstance(node, dict):
            for k in node:
                if "\x00" in k:
                    raise refused("NotAModel", "The GLB's JSON chunk holds a key with a null character.")
                if k == "uri" or CONTROL.sub("", k) == "uri":
                    raise refused("NotAModel", "The GLB refers to a file or an address outside it (a 'uri'); buffers and "
                                               "images must be inside the GLB.")
            stack.extend((v, depth + 1) for v in node.values())
        elif isinstance(node, str):
            if "\x00" in node:
                raise refused("NotAModel", "The GLB's JSON chunk holds a string with a null character.")
        elif isinstance(node, list):
            stack.extend((v, depth + 1) for v in node)
    return doc


# ---------------------------------------------------------------- entry points

WANTED = {"image": "an image (PNG, JPEG, WebP, TIFF or PSD)", "depth": "an image (PNG, JPEG, WebP, TIFF or PSD)",
          "video": "a video (MP4, MOV or MKV)", "audio": "an audio file (WAV, MP3, AAC or FLAC)", "model3d": "a GLB model"}


def _extension(path, kind):
    """The file's name must end as a file of the kind does, and never as a project, a template, a preset or a script: After
    Effects decides how to open a file by its name, so the name is checked as well as the first bytes. The bridge applies
    the same lists again (host/src/20_core.jsx)."""
    name = os.path.basename(path)
    ext = name.rsplit(".", 1)[1].lower() if "." in name[1:] else ""
    if ext in catalog.NEVER_IMPORTED:
        raise refused("KindMismatch", "A project, template, preset or script file is never imported.")
    wanted = catalog.FILE_EXTENSIONS[kind]
    if ext not in wanted:
        if kind == "model3d":
            raise refused("NotAModel", "The file's name does not end with .glb.")
        raise refused("KindMismatch", "The file's name ends with %s; a file of this kind ends with .%s."
                      % ("." + one_line(ext, 16) if ext else "no extension", ", .".join(wanted)))


def probe(path, kind, sequence=False, cancelled=None):
    """What the file is, read before After Effects imports it. path: absolute, already through paths.resolve. kind: one of
    catalog.KINDS except layer_split. Returns JSON-safe values; raises ToolError (errors.refused)."""
    if kind not in ("image", "depth", "video", "audio", "model3d", "hdri"):
        raise refused("InvalidParameter", "The probe does not read the kind given.")
    if not isinstance(path, str) or not os.path.isabs(path):
        raise refused("PathNotAbsolute", "The probe needs an absolute path.")
    if sequence and kind != "video":
        raise refused("InvalidParameter", "Only a video can be an image sequence.")
    _cancel_check(cancelled)
    _stat(path)                 # a missing file, a link or a folder is said as such, whatever its name
    _extension(path, "sequence" if sequence else kind)
    with _hold([path]) as (st,):        # one open for the whole probe: every reader below reads this file
        return _probe_held(path, kind, sequence, cancelled, st)


def _probe_held(path, kind, sequence, cancelled, st):
    _cap(st, "image" if sequence else kind)
    head = _head(path)
    fmt = _signature(head)
    if kind == "model3d":
        if fmt != "glb":
            raise refused("NotAModel", "The file is %s, not a GLB model." % _found(fmt))
        return _glb(path, st)
    if kind == "hdri":
        if fmt not in ("exr", "hdr", "png", "jpeg", "tiff"):
            raise _mismatch(fmt, "an HDRI (EXR, HDR, or a PNG, JPEG or TIFF image)")
        return _hdri(path, st, fmt, head)
    if kind in ("image", "depth"):
        if fmt not in IMAGE_FORMATS:
            raise _mismatch(fmt, WANTED[kind])
        return _image(path, kind, st, fmt, head, cancelled)
    if kind == "video":
        if sequence:
            return _sequence(path, st, fmt, head, cancelled)
        if fmt not in VIDEO_FORMATS:
            if fmt in IMAGE_FORMATS or fmt in ("exr", "hdr"):
                raise refused("KindMismatch", "The file is %s, not a video; an image sequence needs sequence true." % _found(fmt))
            raise _mismatch(fmt, WANTED["video"])
        return _video(path, st, fmt, cancelled)
    if fmt not in AUDIO_FORMATS and fmt not in ("mov", "mp4"):
        raise _mismatch(fmt, WANTED["audio"])
    return _audio(path, st, fmt, cancelled)


def uncovered_fraction(paths, cancelled=None):
    """layer_split: the share of the frame (0..1) where every layer's alpha is 0, or None when the layers are over
    ALPHA_MAX_PIXELS, or when a layer's alpha is not read (a PSD deeper than 8 bits) and the other layers do not cover the
    whole frame (not measured). Each layer is checked as an image first; sizes that differ are refused before any decode."""
    paths = list(paths)
    if not paths:
        raise refused("InvalidParameter", "No layer was given.")
    for p in paths:
        if not isinstance(p, str) or not os.path.isabs(p):
            raise refused("PathNotAbsolute", "The probe needs an absolute path.")
        _stat(p)
    with _hold(paths) as stats:         # each layer opened once: its header and its alpha are read from one file
        return _uncovered_held(paths, stats, cancelled)


def _uncovered_held(paths, stats, cancelled):
    import numpy as np
    headers = []
    for p, st in zip(paths, stats):
        _cancel_check(cancelled)
        _cap(st, "image")
        head = _head(p)
        fmt = _signature(head)
        if fmt not in IMAGE_FORMATS:
            raise _mismatch(fmt, "an image (PNG, JPEG, WebP, TIFF or PSD)")
        headers.append((p, fmt, _image_header(p, fmt, head)))
    w, h = headers[0][2]["width"], headers[0][2]["height"]
    if any(i["width"] != w or i["height"] != h for _p, _f, i in headers):
        raise refused("SizeMismatch", "The layers do not have the same pixel size.")
    if w * h > ALPHA_MAX_PIXELS:
        return None             # over the size the server decodes: not measured
    uncovered = np.ones((h, w), dtype=bool)
    unread = False
    for p, fmt, info in headers:
        _cancel_check(cancelled)
        alpha = _alpha_plane(p, fmt, info, cancelled)
        if alpha is None and fmt == "psd" and info["has_alpha"]:
            unread = True       # a PSD whose alpha is not read (deeper than 8 bits): not known to cover anything
            continue
        if alpha is None:
            return 0.0          # an opaque layer covers the whole frame
        a, full = alpha
        if a.shape != (h, w):
            raise refused("SizeMismatch", "The layers do not have the same pixel size.")
        uncovered &= (a == 0) if full != 1.0 else (a < 0.5 / 255.0)     # alpha 0 at the file's own depth
        del a, alpha
        if not uncovered.any():
            return 0.0
    return None if unread else float(uncovered.mean())
