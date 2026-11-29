"""Pixel work on captured frames (SPEC 2.3 Media limits, 3.2 export_frames): the PNG header, the contact sheet.

A frame is checked before it is decoded: signature, size from the IHDR chunk, a pixel cap. 16-bit files are decoded with
OpenCV from bytes already read (Pillow opens a 16-bit RGBA PNG as 8-bit and loses the darks of a linear capture).
"""
import errno
import importlib.util
import math
import os
import stat
import struct
import threading
import warnings

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
MAX_IMAGE_BYTES = 200 * 1024 * 1024
MAX_PIXELS = 268_000_000         # what may be imported (the probe reads the header; After Effects decodes)
DECODE_MAX_PIXELS = 36_000_000   # what this server decodes itself, as float32 RGBA (an 8K UHD frame is 33 million)
SHEET_MAX_CELLS = 64
SF_DATALESS = 0x40000000         # macOS: a file kept in a cloud folder whose content is not on this Mac (reading it downloads it)
OPENCV_MAX_PIXELS = 8192 * 8192  # OpenCV's own limit, set in the environment before it is imported (__main__._prepare)
# One piece of pixel work at a time in the whole server: every decode the server makes in a worker thread takes it (the
# probe, the map, the measure of fit_model, the gates of check_integration, the contact sheet). A step that passed its limit
# leaves its thread running (a thread cannot be stopped): the next step waits for it, inside its own limit, so the memory of
# two decodes is never held at once.
PIXEL_WORK = threading.Lock()


class MediaError(Exception):
    pass


def ffmpeg_path():
    """The ffmpeg binary inside the installed imageio_ffmpeg package, by its absolute path; None when it is not there.
    Never through IMAGEIO_FFMPEG_EXE, get_ffmpeg_exe() or PATH; the package itself is not imported."""
    try:
        spec = importlib.util.find_spec("imageio_ffmpeg")
    except (ImportError, ValueError):
        return None
    if spec is None or not spec.submodule_search_locations:
        return None
    folder = os.path.join(list(spec.submodule_search_locations)[0], "binaries")
    try:
        names = sorted(n for n in os.listdir(folder) if n.startswith("ffmpeg"))
    except OSError:
        return None
    for name in names:
        path = os.path.join(folder, name)
        try:
            st = os.lstat(path)
        except OSError:
            continue
        if stat.S_ISREG(st.st_mode) and os.access(path, os.X_OK):
            return path
    return None


def open_regular(path):
    """A descriptor on a regular file, opened once: never through a link, and without waiting on a FIFO or a device (the
    open does not block, then the descriptor is checked to be a regular file and made blocking again). Every reader of one
    look at a file reads through this one descriptor, so they all read the same file. Raises OSError."""
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise OSError(errno.EINVAL, "not a regular file")
        if hasattr(os, "O_NONBLOCK"):
            import fcntl
            fcntl.fcntl(fd, fcntl.F_SETFL, fcntl.fcntl(fd, fcntl.F_GETFL) & ~os.O_NONBLOCK)
    except BaseException:
        os.close(fd)
        raise
    return fd


def _read_once(path, cap):
    """(bytes, fstat) of a regular file of at most cap bytes, read through one descriptor."""
    try:
        with os.fdopen(open_regular(path), "rb") as f:
            st = os.fstat(f.fileno())
            if st.st_size > cap:
                raise MediaError("file too large")
            data = f.read(cap + 1)
    except OSError:
        raise MediaError("cannot be read") from None
    if len(data) > cap:
        raise MediaError("file too large")
    return data, st


def _ihdr(head, max_pixels=DECODE_MAX_PIXELS):
    """{width, height, bit_depth, color_type} from the first 33 bytes of a PNG, within the pixel cap."""
    if len(head) < 33 or head[:8] != PNG_SIGNATURE or head[12:16] != b"IHDR":
        raise MediaError("not a PNG file")
    width, height, depth, color = struct.unpack(">IIBB", head[16:26])
    if width < 1 or height < 1 or width * height > max_pixels or depth not in (8, 16):
        raise MediaError("size or bit depth not accepted")
    return {"width": width, "height": height, "bit_depth": depth, "color_type": color}


def png_info(path, max_pixels=DECODE_MAX_PIXELS):
    """{width, height, bit_depth, color_type, bytes} from the IHDR chunk. Raises MediaError on anything that is not a PNG
    of an accepted size. Reads 33 bytes."""
    try:
        with os.fdopen(open_regular(path), "rb") as f:
            st = os.fstat(f.fileno())
            if st.st_size > MAX_IMAGE_BYTES:
                raise MediaError("file too large")
            head = f.read(33)
    except OSError:
        raise MediaError("cannot be read") from None
    return dict(_ihdr(head, max_pixels), bytes=st.st_size)


def read_rgba(path, max_pixels=DECODE_MAX_PIXELS):
    """A frame as float32 RGBA in 0..1, straight alpha, at the file's own depth. The bytes are read once; the size is
    taken from those bytes and checked against the cap before the same bytes are decoded."""
    return read_png(path, max_pixels)[0]


def read_png(path, max_pixels=DECODE_MAX_PIXELS):
    """(float32 RGBA, header facts) of a PNG, both from one read of the file (read_rgba)."""
    import cv2
    import numpy as np
    data, st = _read_once(path, MAX_IMAGE_BYTES)
    info = dict(_ihdr(data[:33], max_pixels), bytes=st.st_size)
    img = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_UNCHANGED)
    del data
    if img is None or img.shape[0] != info["height"] or img.shape[1] != info["width"]:
        raise MediaError("cannot be decoded")
    scale = 65535.0 if img.dtype == np.uint16 else 255.0
    img = img.astype(np.float32) / scale
    if img.ndim == 2:
        img = np.stack([img, img, img, np.ones_like(img)], axis=-1)
    elif img.shape[2] == 3:
        img = np.concatenate([img[:, :, ::-1], np.ones(img.shape[:2] + (1,), dtype=np.float32)], axis=-1)
    else:
        img = img[:, :, [2, 1, 0, 3]]
    return img, info


JPEG_SOF = set(range(0xC0, 0xD0)) - {0xC4, 0xC8, 0xCC}       # the frame headers; C4, C8 and CC are other segments


def jpeg_size(data):
    """(width, height) from the first frame header of JPEG bytes, or None."""
    if not data.startswith(b"\xff\xd8"):
        return None
    i, n = 2, len(data)
    while i + 4 <= n:
        if data[i] != 0xFF:
            return None
        marker = data[i + 1]
        if marker == 0xFF:              # fill byte
            i += 1
            continue
        if marker in (0x01,) or 0xD0 <= marker <= 0xD9:
            i += 2
            continue
        (length,) = struct.unpack(">H", data[i + 2:i + 4])
        if length < 2:
            return None
        if marker in JPEG_SOF:
            if i + 9 > n:
                return None
            height, width = struct.unpack(">HH", data[i + 5:i + 9])
            return width, height
        i += 2 + length
    return None


def read_jpeg(path, width, height, max_pixels=DECODE_MAX_PIXELS):
    """A JPEG as float32 RGBA in 0..1 (alpha 1), pixels as stored (the EXIF orientation is not applied). The bytes are read
    once; the size is read from those bytes, must be the width and height the caller read from the header, and is checked
    against the pixel cap before the same bytes are decoded."""
    import cv2
    import numpy as np
    data, st = _read_once(path, MAX_IMAGE_BYTES)
    if len(data) != st.st_size or not data.startswith(b"\xff\xd8\xff"):
        raise MediaError("not a JPEG file")
    size = jpeg_size(data)
    if size is None or size != (width, height):
        raise MediaError("size not accepted")
    if width < 1 or height < 1 or width * height > max_pixels:
        raise MediaError("size not accepted")
    img = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
    del data
    if img is None or img.ndim != 3 or img.shape[:2] != (height, width) or img.dtype != np.uint8:
        raise MediaError("cannot be decoded")
    rgb = img[:, :, ::-1].astype(np.float32) / 255.0
    return np.concatenate([rgb, np.ones(rgb.shape[:2] + (1,), dtype=np.float32)], axis=-1)


def srgb_encode(linear):
    import numpy as np
    linear = np.clip(linear, 0.0, 1.0)
    return np.where(linear <= 0.0031308, linear * 12.92, 1.055 * np.power(linear, 1 / 2.4) - 0.055)


def for_viewing(rgba, gain=1.0, linear=False, background=(0.0, 0.0, 0.0)):
    """A captured frame as an 8-bit sRGB image to look at: the gain taken back (32 bpc files hold one tenth of the values),
    linear values encoded, and the comp background put under it (the PNG is written transparent)."""
    import numpy as np
    rgb = rgba[:, :, :3] * float(gain)
    alpha = np.clip(rgba[:, :, 3:4], 0.0, 1.0)
    bg = np.asarray(background, dtype=np.float32).reshape(1, 1, 3)
    if linear:
        # the comp background is a display colour: blend in display space after encoding
        rgb = srgb_encode(rgb)
    rgb = np.clip(rgb, 0.0, 1.0) * alpha + bg * (1.0 - alpha)
    return (np.clip(rgb, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8)


def contact_sheet(frames, out_path, max_px=1600, gain=1.0, linear=False, background=(0, 0, 0), notes=(), cancelled=None):
    """One image with every frame, labelled, longest side max_px. frames: list of {path, label}. notes: lines written under
    the grid (what a viewer must know: not colour-accurate, quantized, background shown). cancelled() true stops the work
    and nothing is written. Returns {width, height, cells}. Never overwrites."""
    from PIL import Image, ImageDraw, ImageFont
    warnings.simplefilter("error", Image.DecompressionBombWarning)
    frames = list(frames)[:SHEET_MAX_CELLS]
    if not frames:
        raise MediaError("no frame")
    first = png_info(frames[0]["path"])
    aspect = first["width"] / first["height"]
    n = len(frames)
    cols = max(1, min(n, int(math.ceil(math.sqrt(n * max(0.25, min(4.0, 1.0 / aspect * 16 / 9)))))))
    rows = int(math.ceil(n / cols))
    pad, label_h = 8, 18
    note_h = (16 * len(notes) + 8) if notes else 0
    # cell size so that the longest side of the sheet is max_px
    cell_w = (max_px - pad * (cols + 1)) / cols
    cell_h = cell_w / aspect
    total_h = rows * (cell_h + label_h + pad) + pad + note_h
    if total_h > max_px:
        k = (max_px - pad - note_h - rows * (label_h + pad)) / (rows * cell_h)
        cell_w, cell_h = cell_w * k, cell_h * k
    cell_w, cell_h = max(16, int(cell_w)), max(16, int(cell_h))
    width = cols * cell_w + pad * (cols + 1)
    height = rows * (cell_h + label_h + pad) + pad + note_h
    sheet = Image.new("RGB", (width, height), (24, 24, 24))
    draw = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.load_default(size=12)
    except TypeError:
        font = ImageFont.load_default()
    for i, fr in enumerate(frames):
        if cancelled is not None and cancelled():
            raise MediaError("stopped")
        x = pad + (i % cols) * (cell_w + pad)
        y = pad + (i // cols) * (cell_h + label_h + pad)
        try:
            img = Image.fromarray(for_viewing(read_rgba(fr["path"]), gain, linear, background), "RGB")
            img.thumbnail((cell_w, cell_h), Image.LANCZOS)
            sheet.paste(img, (x + (cell_w - img.width) // 2, y + (cell_h - img.height) // 2))
        except MediaError:
            draw.rectangle([x, y, x + cell_w - 1, y + cell_h - 1], outline=(160, 60, 60))
            draw.text((x + 6, y + 6), "unreadable", fill=(220, 120, 120), font=font)
        draw.text((x + 2, y + cell_h + 2), str(fr.get("label", ""))[:48], fill=(220, 220, 220), font=font)
    for j, line in enumerate(notes):
        draw.text((pad, height - note_h + 4 + 16 * j), str(line)[:200], fill=(200, 200, 140), font=font)
    if cancelled is not None and cancelled():
        raise MediaError("stopped")
    fd = os.open(out_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as f:
        sheet.save(f, format="PNG")
    return {"width": width, "height": height, "cells": n}
