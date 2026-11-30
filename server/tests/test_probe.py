"""The file probe (SPEC 2.3 Media limits, 3.2 import_result). Fixtures are made in tmp_path with numpy, Pillow, OpenCV and
the bundled ffmpeg (run as an argument list)."""
import json
import os
import re
import struct
import subprocess
import zlib

import cv2
import numpy as np
import pytest
from PIL import Image

from scenario_after_effects import media, probe
from scenario_after_effects.errors import ToolError

FFMPEG = media.ffmpeg_path()
needs_ffmpeg = pytest.mark.skipif(FFMPEG is None, reason="the bundled ffmpeg is not installed")


MISSING_IN_BUILD = re.compile(r"Unknown encoder|Encoder .*not found|Unknown input format|No such filter")


def ff(*args):
    """True when ffmpeg wrote the fixture. False only when this ffmpeg build lacks an encoder, an input format or a filter
    the fixture needs (the tests that need it are then skipped); any other failure, a full disk among them, fails."""
    run = subprocess.run([FFMPEG, "-hide_banner", "-nostdin", "-loglevel", "error", "-y"] + list(args),
                         stdin=subprocess.DEVNULL, capture_output=True, timeout=60, check=False)
    if run.returncode == 0:
        return True
    err = run.stderr.decode("utf-8", "replace")
    if MISSING_IN_BUILD.search(err):
        return False
    pytest.fail("ffmpeg could not write a fixture: %s" % err[-500:])


def refused_with(type, fn, *a, **kw):
    with pytest.raises(ToolError) as e:
        fn(*a, **kw)
    assert e.value.type == type, e.value.text()
    assert "/" not in e.value.message           # no path in a message
    return e.value


def rgba_png(path, w=16, h=12, top=255, depth=8):
    img = np.zeros((h, w, 4), dtype=np.uint16 if depth == 16 else np.uint8)
    full = 65535 if depth == 16 else 255
    img[:, :, :3] = full // 2
    img[:, : w // 2, 3] = full * top // 255 if depth == 16 else top
    assert cv2.imwrite(str(path), img)
    return str(path)


def chunk(ctype, data):
    return struct.pack(">I", len(data)) + ctype + data + struct.pack(">I", zlib.crc32(ctype + data) & 0xFFFFFFFF)


def make_glb(path, doc, bin_data=b"\x00" * 8, pad_json=True, length_delta=0):
    js = json.dumps(doc).encode()
    if pad_json:
        js += b" " * (-len(js) % 4)
    body = struct.pack("<II", len(js), 0x4E4F534A) + js
    if bin_data is not None:
        body += struct.pack("<II", len(bin_data), 0x004E4942) + bin_data
    data = b"glTF" + struct.pack("<II", 2, 12 + len(body) + length_delta) + body
    with open(path, "wb") as f:
        f.write(data)
    return str(path)


GLB_DOC = {"asset": {"version": "2.0"}, "buffers": [{"byteLength": 8}], "meshes": [{}, {}], "animations": [{}]}


@pytest.fixture(scope="module")
def media_dir(tmp_path_factory):
    if FFMPEG is None:
        pytest.skip("the bundled ffmpeg is not installed")
    d = tmp_path_factory.mktemp("media")
    out = {}
    if ff("-f", "lavfi", "-i", "testsrc=size=64x48:rate=24:duration=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(d / "v24.mp4")):
        out["mp4"] = str(d / "v24.mp4")
    if ff("-f", "lavfi", "-i", "testsrc=size=64x48:rate=25:duration=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(d / "v25.mov")):
        out["mov"] = str(d / "v25.mov")
    if ff("-f", "lavfi", "-i", "testsrc=size=64x48:rate=25:duration=1,format=yuva444p10le", "-c:v", "prores_ks", "-profile:v",
          "4444", "-pix_fmt", "yuva444p10le", str(d / "prores.mov")):
        out["prores"] = str(d / "prores.mov")
    if ff("-f", "lavfi", "-i", "testsrc=size=64x48:rate=25:duration=1,format=rgba", "-c:v", "png", str(d / "pngcodec.mov")):
        out["pngmov"] = str(d / "pngcodec.mov")
    if ff("-f", "lavfi", "-i", "testsrc=size=64x48:rate=25:duration=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(d / "v.mkv")):
        out["mkv"] = str(d / "v.mkv")
    if ff("-f", "lavfi", "-i", "testsrc=size=64x48:rate=25:duration=1,format=yuva420p", "-c:v", "libvpx-vp9", "-pix_fmt",
          "yuva420p", str(d / "alpha.webm")):
        out["webm_alpha"] = str(d / "alpha.webm")
    # sine's default amplitude is 1/8: a true peak of 20*log10(1/8) = -18.06 dBTP
    if ff("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", "-c:a", "pcm_s16le", str(d / "a.wav")):
        out["wav"] = str(d / "a.wav")
    if ff("-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "flac", str(d / "a.flac")):
        out["flac"] = str(d / "a.flac")
    if ff("-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "libmp3lame", str(d / "a.mp3")):
        out["mp3"] = str(d / "a.mp3")
    if ff("-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "aac", str(d / "a.m4a")):
        out["m4a"] = str(d / "a.m4a")
    return out


@needs_ffmpeg
def test_a_fixture_ffmpeg_cannot_write_fails_and_a_missing_encoder_skips(tmp_path):
    src = ["-f", "lavfi", "-i", "testsrc=size=64x48:rate=24:duration=1"]
    assert ff(*src, "-c:v", "no_such_encoder", str(tmp_path / "x.mp4")) is False
    with pytest.raises(pytest.fail.Exception):
        ff(*src, "-c:v", "png", str(tmp_path / "no-such-folder" / "x.mov"))


def need(media_dir, key):
    if key not in media_dir:
        pytest.skip("the bundled ffmpeg could not make the %s fixture" % key)
    return media_dir[key]


# ---------------------------------------------------------------- images

def test_png_with_alpha_253_gives_alpha_lift(tmp_path):
    out = probe.probe(rgba_png(tmp_path / "a.png", top=253), "image")
    assert out == {"kind": "image", "format": "png", "bytes": os.path.getsize(tmp_path / "a.png"), "width": 16, "height": 12,
                   "bit_depth": 8, "has_alpha": True, "top_alpha": 253, "alpha_lift": True}
    json.dumps(out)


def test_png_full_alpha_no_lift_and_opaque_png(tmp_path):
    out = probe.probe(rgba_png(tmp_path / "a.png", top=255), "image")
    assert out["top_alpha"] == 255 and out["alpha_lift"] is False
    assert cv2.imwrite(str(tmp_path / "rgb.png"), np.zeros((5, 7, 3), np.uint8))
    out = probe.probe(str(tmp_path / "rgb.png"), "depth")
    assert out["kind"] == "depth" and out["has_alpha"] is False and out["top_alpha"] is None and out["alpha_lift"] is False
    assert (out["width"], out["height"]) == (7, 5)


def test_png_16_bit_reads_top_alpha_on_the_255_scale(tmp_path):
    out = probe.probe(rgba_png(tmp_path / "a16.png", top=253, depth=16), "image")
    assert out["bit_depth"] == 16 and out["top_alpha"] == 253 and out["alpha_lift"] is True


def test_palette_png_with_trns_has_alpha(tmp_path):
    im = Image.new("P", (8, 8), 0)
    im.putpalette([0, 0, 0, 255, 0, 0] + [0] * 762)
    im.paste(1, (0, 0, 4, 8))
    im.save(tmp_path / "p.png", transparency=0)
    out = probe.probe(str(tmp_path / "p.png"), "image")
    assert out["has_alpha"] is True and out["top_alpha"] == 255


@pytest.mark.parametrize("fmt,ext,alpha", [("JPEG", "jpg", False), ("WEBP", "webp", True), ("TIFF", "tif", True)])
def test_other_image_formats(tmp_path, fmt, ext, alpha):
    mode = "RGBA" if alpha else "RGB"
    im = Image.new(mode, (10, 6), (10, 20, 30, 200) if alpha else (10, 20, 30))
    p = tmp_path / ("x." + ext)
    im.save(p, fmt, **({"lossless": True} if fmt == "WEBP" else {}))
    out = probe.probe(str(p), "image")
    assert (out["width"], out["height"], out["has_alpha"]) == (10, 6, alpha)
    assert out["top_alpha"] == (200 if alpha else None)


def test_png_header_over_the_pixel_cap_is_refused_before_decode(tmp_path, monkeypatch):
    ihdr = struct.pack(">IIBBBBB", 30000, 30000, 8, 6, 0, 0, 0)
    data = media.PNG_SIGNATURE + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(b"\x00" * 100)) + chunk(b"IEND", b"")
    (tmp_path / "big.png").write_bytes(data)

    def no_decode(*a, **k):
        raise AssertionError("decoded")
    monkeypatch.setattr(cv2, "imdecode", no_decode)
    monkeypatch.setattr(Image.Image, "load", no_decode)
    e = refused_with("TooLarge", probe.probe, str(tmp_path / "big.png"), "image")
    assert "30000 x 30000" in e.message
    refused_with("TooLarge", probe.uncovered_fraction, [str(tmp_path / "big.png")])


def test_size_cap_before_parsing(tmp_path, monkeypatch):
    p = rgba_png(tmp_path / "a.png")
    monkeypatch.setitem(probe.CAPS, "image", 100)
    monkeypatch.setattr(probe, "_signature", lambda head: (_ for _ in ()).throw(AssertionError("parsed")))
    refused_with("TooLarge", probe.probe, p, "image")


@pytest.mark.parametrize("kind", ["video", "audio", "model3d"])
def test_size_cap_per_kind(tmp_path, monkeypatch, kind):
    p = tmp_path / ("f." + {"video": "mp4", "audio": "wav", "model3d": "glb"}[kind])
    p.write_bytes(b"\x00" * 64)
    monkeypatch.setitem(probe.CAPS, kind, 63)
    refused_with("TooLarge", probe.probe, str(p), kind)


def test_caps_are_the_spec_values():
    assert probe.CAPS["image"] == 200 * 1024 ** 2 and probe.CAPS["video"] == 4 * 1024 ** 3
    assert probe.CAPS["audio"] == 500 * 1024 ** 2 and probe.CAPS["model3d"] == 500 * 1024 ** 2


def test_missing_file_and_link(tmp_path):
    refused_with("FileNotFound", probe.probe, str(tmp_path / "none.png"), "image")
    rgba_png(tmp_path / "a.png")
    os.symlink(tmp_path / "a.png", tmp_path / "link.png")
    refused_with("FileNotFound", probe.probe, str(tmp_path / "link.png"), "image")
    refused_with("FileNotFound", probe.probe, str(tmp_path), "image")


# ---------------------------------------------------------------- wrong kinds

def test_wrong_kind_pairs(tmp_path, media_dir):
    png = rgba_png(tmp_path / "a.png")
    glb = make_glb(tmp_path / "m.glb", GLB_DOC)
    refused_with("KindMismatch", probe.probe, png, "video")          # an image given as video
    refused_with("KindMismatch", probe.probe, png, "audio")
    refused_with("NotAModel", probe.probe, png, "model3d")
    refused_with("KindMismatch", probe.probe, glb, "image")
    refused_with("KindMismatch", probe.probe, need(media_dir, "mp4"), "image")
    refused_with("KindMismatch", probe.probe, need(media_dir, "mp4"), "hdri")
    refused_with("KindMismatch", probe.probe, need(media_dir, "wav"), "video")      # audio given as video
    e = refused_with("KindMismatch", probe.probe, need(media_dir, "mp4"), "audio")  # a video stream given as audio
    assert "video stream" in e.message
    refused_with("KindMismatch", probe.probe, need(media_dir, "m4a"), "video")      # MP4 container with no video stream
    refused_with("KindMismatch", probe.probe, need(media_dir, "wav"), "image")
    (tmp_path / "t.txt").write_bytes(b"hello")
    refused_with("KindMismatch", probe.probe, str(tmp_path / "t.txt"), "image")
    refused_with("NotAModel", probe.probe, str(tmp_path / "t.txt"), "model3d")


# ---------------------------------------------------------------- video

def test_mp4_24_fps(media_dir):
    out = probe.probe(need(media_dir, "mp4"), "video")
    assert out["format"] == "mp4" and out["codec"] == "h264" and out["pix_fmt"] == "yuv420p"
    assert (out["width"], out["height"], out["fps"], out["frames"]) == (64, 48, 24.0, 24)
    assert out["has_alpha"] is False and abs(out["duration"] - 1.0) < 0.05
    json.dumps(out)


def test_mov_25_fps(media_dir):
    out = probe.probe(need(media_dir, "mov"), "video")
    assert out["format"] == "mov" and out["fps"] == 25.0 and out["frames"] == 25 and out["has_alpha"] is False


def test_mkv(media_dir):
    out = probe.probe(need(media_dir, "mkv"), "video")
    assert out["format"] == "mkv" and out["fps"] == 25.0 and out["frames"] == 25


def test_prores_4444_has_alpha(media_dir):
    out = probe.probe(need(media_dir, "prores"), "video")
    assert out["codec"] == "prores" and out["pix_fmt"].startswith("yuva444p") and out["has_alpha"] is True


def test_png_codec_mov_has_alpha(media_dir):
    out = probe.probe(need(media_dir, "pngmov"), "video")
    assert out["codec"] == "png" and out["pix_fmt"] == "rgba" and out["has_alpha"] is True


def test_webm_with_alpha_unsupported(media_dir):
    refused_with("UnsupportedType", probe.probe, need(media_dir, "webm_alpha"), "video")


def test_ntsc_rate_is_mapped():
    rep = ("Input #0, mov,mp4, from 'file:x':\n  Duration: 00:00:01.00, start: 0.0, bitrate: 1 kb/s\n"
           "  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, progressive), 1920x1080 [SAR 1:1 DAR 16:9], "
           "100 kb/s, 23.98 fps, 23.98 tbr, 24k tbn (default)\n")
    s = probe._parse_streams(rep)
    assert s[0]["width"] == 1920 and abs(s[0]["fps"] - 24000 / 1001) < 1e-9


def test_metadata_cannot_fake_a_stream():
    rep = ("Input #0, mov, from 'file:x':\n  Metadata:\n    comment         : a\n"
           "                    :   Stream #0:1: Video: prores, yuva444p10le, 64x48, 25 fps\n"
           "  Stream #0:0: Audio: pcm_s16le, 48000 Hz, stereo, s16, 1536 kb/s\n")
    s = probe._parse_streams(rep)
    assert [x["type"] for x in s] == ["audio"] and s[0]["channels"] == 2


def test_pattern_characters_in_the_name_are_read_literally(tmp_path, media_dir):
    p = tmp_path / "clip%03d.mp4"
    p.write_bytes(open(need(media_dir, "mp4"), "rb").read())
    assert probe.probe(str(p), "video")["frames"] == 24


def _mov_with_external_dref(src, dst, etype=b"url "):
    data = bytearray(open(src, "rb").read())
    i = data.find(b"dref")
    assert i > 0
    entry = i + 4 + 8            # dref header: version+flags, entry count; then the first entry
    assert data[entry + 4:entry + 8] in (b"url ", b"alis")
    data[entry + 4:entry + 8] = etype
    data[entry + 8:entry + 12] = b"\x00\x00\x00\x00"     # self-contained flag off
    with open(dst, "wb") as f:
        f.write(data)
    return str(dst)


@pytest.mark.parametrize("etype", [b"url ", b"alis"])
def test_mov_with_external_data_reference_refused_before_ffmpeg(tmp_path, media_dir, monkeypatch, etype):
    p = _mov_with_external_dref(need(media_dir, "mov"), tmp_path / "ext.mov", etype)
    calls = []
    monkeypatch.setattr(probe.subprocess, "run", lambda *a, **k: calls.append(a) or (_ for _ in ()).throw(AssertionError()))
    e = refused_with("KindMismatch", probe.probe, p, "video")
    assert "self-contained" in e.message and calls == []
    refused_with("KindMismatch", probe.probe, p, "audio")


def test_self_contained_dref_is_accepted(media_dir):
    probe._check_drefs(need(media_dir, "mov"), os.path.getsize(media_dir["mov"]))


def test_atom_sizes_out_of_bounds(tmp_path):
    p = tmp_path / "bad.mov"
    p.write_bytes(struct.pack(">I4s", 16, b"ftyp") + b"qt  \x00\x00\x00\x00" + struct.pack(">I4s", 9999, b"moov"))
    refused_with("KindMismatch", probe.probe, str(p), "video")


@pytest.mark.parametrize("text", ["#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:1.0,\n{target}\n#EXT-X-ENDLIST\n",
                                  "ffconcat version 1.0\nfile '{target}'\n",
                                  "file '{target}'\n"])
@pytest.mark.parametrize("ext", ["m3u8", "mp4", "txt"])
def test_playlists_are_refused_without_ffmpeg(tmp_path, media_dir, monkeypatch, text, ext):
    # the file the playlist names is a valid video: following it would make the probe succeed
    target = need(media_dir, "mp4")
    assert probe.probe(target, "video")["frames"] == 24
    p = tmp_path / ("list." + ext)
    p.write_text(text.format(target=target))
    calls = []
    real = subprocess.run
    monkeypatch.setattr(probe.subprocess, "run", lambda *a, **k: calls.append(a) or real(*a, **k))
    refused_with("KindMismatch", probe.probe, str(p), "video")
    refused_with("KindMismatch", probe.probe, str(p), "audio")
    assert calls == []


def test_ffmpeg_missing(media_dir, monkeypatch):
    monkeypatch.setattr(media, "ffmpeg_path", lambda: None)
    refused_with("FfmpegMissing", probe.probe, need(media_dir, "mp4"), "video")
    refused_with("FfmpegMissing", probe.probe, need(media_dir, "wav"), "audio")


def test_every_ffmpeg_run_is_restricted(media_dir, monkeypatch):
    seen = []
    real = subprocess.run

    def spy(args, **kw):
        seen.append((args, kw))
        return real(args, **kw)
    monkeypatch.setattr(probe.subprocess, "run", spy)
    monkeypatch.setenv("PYTHONPATH", "/somewhere")
    monkeypatch.setenv("IMAGEIO_FFMPEG_EXE", "/planted")
    probe.probe(need(media_dir, "mp4"), "video")
    probe.probe(need(media_dir, "mkv"), "video")
    probe.probe(need(media_dir, "wav"), "audio")
    probe.probe(need(media_dir, "m4a"), "audio")
    assert len(seen) >= 8
    for args, kw in seen:
        assert isinstance(args, list) and all(isinstance(a, str) for a in args)
        assert args[0] == media.ffmpeg_path() and os.path.isabs(args[0])
        assert kw.get("shell") is False and kw.get("stdin") == subprocess.DEVNULL and kw.get("timeout") == 30
        assert set(kw["env"]) <= {"HOME", "TMPDIR", "LANG"}
        assert "-nostdin" in args
        w = args.index("-protocol_whitelist")
        assert args[w + 1] == "file"
        i = args.index("-i")
        assert w < i and args[i + 1].startswith("file:/")
        assert "-f" in args[:i]                         # the demuxer is named, never guessed by ffmpeg
        assert args[args.index("-f") + 1] in ("mov", "matroska", "wav", "mp3", "aac", "flac")


def test_no_shell_anywhere():
    here = os.path.dirname(__file__)
    src = os.path.join(here, "..", "src", "scenario_after_effects", "probe.py")
    for path in (src, __file__):
        text = open(path, encoding="utf-8").read()
        for bad in ("shell" + "=True", "os." + "system", "os." + "popen", "Pop" + "en("):
            assert bad not in text, (path, bad)


# ---------------------------------------------------------------- audio

def test_wav_true_peak_near_known_amplitude(media_dir):
    out = probe.probe(need(media_dir, "wav"), "audio")
    assert out["format"] == "wav" and out["sample_rate"] == 48000 and out["channels"] == 1 and out["codec"] == "pcm_s16le"
    assert abs(out["true_peak_db"] - (-18.06)) < 0.5 and abs(out["duration"] - 1.0) < 0.05
    json.dumps(out)


@pytest.mark.parametrize("key,fmt", [("flac", "flac"), ("mp3", "mp3"), ("m4a", "m4a")])
def test_other_audio(media_dir, key, fmt):
    out = probe.probe(need(media_dir, key), "audio")
    assert out["format"] == fmt and out["channels"] == 1 and out["true_peak_db"] is not None


def test_true_peak_that_passes_its_bound_is_none(media_dir, monkeypatch):
    real = subprocess.run

    def slow(args, **kw):
        if any("ebur128" in a for a in args):
            raise subprocess.TimeoutExpired(args, kw.get("timeout"))
        return real(args, **kw)
    monkeypatch.setattr(probe.subprocess, "run", slow)
    out = probe.probe(need(media_dir, "wav"), "audio")
    assert out["true_peak_db"] is None and out["sample_rate"] == 48000


def _exit_one_on(monkeypatch, word):
    """ffmpeg's own report is kept, its exit code is 1 for the runs whose arguments carry `word`."""
    real = subprocess.run

    def stopped(args, **kw):
        run = real(args, **kw)
        if any(word in a for a in args):
            run.returncode = 1
        return run
    monkeypatch.setattr(probe.subprocess, "run", stopped)


def test_true_peak_of_a_run_that_exits_non_zero_is_none(media_dir, monkeypatch):
    # the loudness run stopped before the end of the file: the peak it printed so far is not the file's peak
    _exit_one_on(monkeypatch, "ebur128")
    out = probe.probe(need(media_dir, "wav"), "audio")
    assert out["true_peak_db"] is None and out["sample_rate"] == 48000 and abs(out["duration"] - 1.0) < 0.05


def test_frame_count_of_a_run_that_exits_non_zero_is_none(media_dir, monkeypatch):
    path = need(media_dir, "mp4")
    assert probe.probe(path, "video")["frames"]
    _exit_one_on(monkeypatch, "copy")
    out = probe.probe(path, "video")
    assert out["frames"] is None and out["width"] and out["fps"]


def test_frames_are_counted_on_the_stream_that_gave_the_size_not_on_cover_art(media_dir, monkeypatch):
    # cover art listed before the motion stream: the count maps the motion stream by its number, never 0:v:0
    report = ("Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'file:x':\n  Duration: 00:00:01.00, start: 0.0, bitrate: 1 kb/s\n"
              "  Stream #0:0[0x0]: Video: png, rgb24(pc), 32x32 [SAR 1:1 DAR 1:1], 90k tbr, 90k tbn (attached pic)\n"
              "  Stream #0:1[0x2](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 64x48, 17 kb/s, 24 fps, "
              "24 tbr, 12288 tbn (default)\n")
    maps = []

    def run(fmt, path, tail_args):
        if not tail_args:
            return report, report, 1
        maps.append(tail_args[tail_args.index("-map") + 1])
        return "", "frame=   24 fps=0.0 q=-1.0 Lsize=N/A time=00:00:01.00", 0
    monkeypatch.setattr(probe, "_run_ffmpeg", run)
    out = probe.probe(need(media_dir, "mp4"), "video")
    assert maps == ["0:1"] and (out["width"], out["height"], out["frames"]) == (64, 48, 24)


# ---------------------------------------------------------------- GLB

def test_glb_counts(tmp_path):
    out = probe.probe(make_glb(tmp_path / "m.glb", GLB_DOC), "model3d")
    assert out["kind"] == "model3d" and out["version"] == 2 and out["meshes"] == 2 and out["animations"] == 1
    assert out["bin_bytes"] == 8 and out["json_bytes"] % 4 == 0
    assert probe.sniff(str(tmp_path / "m.glb")) == "model3d"


def test_glb_uri_top_level_and_nested(tmp_path):
    doc = dict(GLB_DOC, buffers=[{"byteLength": 8, "uri": "data.bin"}])
    refused_with("NotAModel", probe.probe, make_glb(tmp_path / "a.glb", doc), "model3d")
    doc = dict(GLB_DOC, images=[{"uri": "https://example.invalid/t.png"}])
    refused_with("NotAModel", probe.probe, make_glb(tmp_path / "b.glb", doc), "model3d")
    doc = dict(GLB_DOC, extensions={"X": {"deep": [{"a": {"uri": "file:///etc/passwd"}}]}})
    refused_with("NotAModel", probe.probe, make_glb(tmp_path / "c.glb", doc), "model3d")
    refused_with("NotAModel", probe.probe, make_glb(tmp_path / "d.glb", {"asset": {}, "uri": ""}), "model3d")


def test_glb_bad_lengths(tmp_path):
    refused_with("NotAModel", probe.probe, make_glb(tmp_path / "a.glb", GLB_DOC, length_delta=4), "model3d")
    refused_with("NotAModel", probe.probe, make_glb(tmp_path / "b.glb", GLB_DOC, length_delta=-4), "model3d")
    # a chunk length that runs past the end of the file
    data = bytearray(open(make_glb(tmp_path / "c.glb", GLB_DOC), "rb").read())
    data[12:16] = struct.pack("<I", 10 ** 6)
    (tmp_path / "c.glb").write_bytes(bytes(data))
    refused_with("NotAModel", probe.probe, str(tmp_path / "c.glb"), "model3d")


def test_glb_misaligned_bin_chunk(tmp_path):
    def glb(name, js, bin_len):
        body = struct.pack("<II", len(js), 0x4E4F534A) + js + struct.pack("<II", bin_len, 0x004E4942) + b"\x00" * bin_len
        (tmp_path / name).write_bytes(b"glTF" + struct.pack("<II", 2, 12 + len(body)) + body)
        return str(tmp_path / name)
    js = json.dumps(GLB_DOC).encode()
    js += b" " * (-len(js) % 4)
    # the JSON chunk aligned, the BIN chunk last and 7 bytes long: only its own end is off a 4-byte boundary
    e = refused_with("NotAModel", probe.probe, glb("m.glb", js, 7), "model3d")
    assert "aligned" in e.message
    assert probe.probe(glb("ok.glb", js, 8), "model3d")["bin_bytes"] == 8
    # a JSON chunk whose length is off a 4-byte boundary
    e = refused_with("NotAModel", probe.probe, glb("j.glb", js + b" ", 8), "model3d")
    assert "aligned" in e.message


def test_glb_version_json_and_depth(tmp_path):
    data = bytearray(open(make_glb(tmp_path / "v1.glb", GLB_DOC), "rb").read())
    data[4:8] = struct.pack("<I", 1)
    (tmp_path / "v1.glb").write_bytes(bytes(data))
    refused_with("NotAModel", probe.probe, str(tmp_path / "v1.glb"), "model3d")
    p = tmp_path / "deep.glb"
    js = b"[" * 100000 + b"]" * 100000
    body = struct.pack("<II", len(js), 0x4E4F534A) + js
    p.write_bytes(b"glTF" + struct.pack("<II", 2, 12 + len(body)) + body)
    refused_with("NotAModel", probe.probe, str(p), "model3d")


def test_glb_json_chunk_cap(tmp_path, monkeypatch):
    monkeypatch.setattr(probe, "GLB_JSON_CAP", 16)
    refused_with("NotAModel", probe.probe, make_glb(tmp_path / "m.glb", GLB_DOC), "model3d")


# ---------------------------------------------------------------- hdri

def _exr(path, w, h, channels=("B", "G", "R")):
    def attr(name, atype, value):
        return name + b"\x00" + atype + b"\x00" + struct.pack("<i", len(value)) + value
    chl = b"".join(c.encode() + b"\x00" + struct.pack("<iBxxxii", 1, 0, 1, 1) for c in channels) + b"\x00"
    head = b"\x76\x2f\x31\x01" + b"\x02\x00\x00\x00" + attr(b"channels", b"chlist", chl) + \
        attr(b"dataWindow", b"box2i", struct.pack("<4i", 0, 0, w - 1, h - 1)) + b"\x00"
    with open(path, "wb") as f:
        f.write(head + b"\x00" * 64)
    return str(path)


def test_hdri_exr_and_hdr_by_signature_only(tmp_path, monkeypatch):
    monkeypatch.setattr(cv2, "imdecode", lambda *a, **k: (_ for _ in ()).throw(AssertionError("decoded")))
    out = probe.probe(_exr(tmp_path / "e.exr", 64, 32), "hdri")
    assert out == {"kind": "hdri", "format": "exr", "bytes": os.path.getsize(tmp_path / "e.exr"), "width": 64, "height": 32,
                   "eight_bit": False}
    (tmp_path / "h.hdr").write_bytes(b"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 16 +X 32\n" + b"\x00" * 64)
    out = probe.probe(str(tmp_path / "h.hdr"), "hdri")
    assert (out["format"], out["width"], out["height"], out["eight_bit"]) == ("hdr", 32, 16, False)
    assert probe.sniff(str(tmp_path / "h.hdr")) == "hdri"
    refused_with("KindMismatch", probe.probe, str(tmp_path / "e.exr"), "image")


def test_hdri_header_over_the_pixel_cap_is_refused(tmp_path):
    (tmp_path / "big.hdr").write_bytes(b"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 12000 +X 24000\n" + b"\x00" * 64)
    e = refused_with("TooLarge", probe.probe, str(tmp_path / "big.hdr"), "hdri")
    assert "24000 x 12000" in e.message
    refused_with("TooLarge", probe.probe, _exr(tmp_path / "big.exr", 24000, 12000), "hdri")
    (tmp_path / "zero.hdr").write_bytes(b"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 0 +X 32\n" + b"\x00" * 64)
    refused_with("KindMismatch", probe.probe, str(tmp_path / "zero.hdr"), "hdri")
    assert probe.probe(_exr(tmp_path / "ok.exr", 16384, 8192), "hdri")["width"] == 16384        # a 16K map is under the cap


def test_hdri_eight_bit_images(tmp_path):
    out = probe.probe(rgba_png(tmp_path / "a.png"), "hdri")
    assert out["format"] == "png" and out["eight_bit"] is True
    out = probe.probe(rgba_png(tmp_path / "b.png", depth=16), "hdri")
    assert out["eight_bit"] is False
    Image.new("RGB", (4, 4)).save(tmp_path / "c.jpg")
    assert probe.probe(str(tmp_path / "c.jpg"), "hdri")["eight_bit"] is True


# ---------------------------------------------------------------- sequences

def _sequence(folder, n=3, ext="png"):
    folder.mkdir()
    for i in range(1, n + 1):
        rgba_png(folder / ("shot_%04d.%s" % (i, ext)))
    return str(folder / ("shot_0001.%s" % ext))


def test_sequence_counts_frames(tmp_path):
    first = _sequence(tmp_path / "seq")
    out = probe.probe(first, "video", sequence=True)
    assert out["frames"] == 3 and out["fps"] is None and out["has_alpha"] is True and out["width"] == 16


@pytest.mark.parametrize("stranger", ["notes.txt", "shot_0004.jpg", "other_0001.png", ".hidden", "shot_0005.png.bak",
                                      "._shot_0002.png"])
def test_sequence_not_alone(tmp_path, stranger):
    first = _sequence(tmp_path / "seq")
    (tmp_path / "seq" / stranger).write_bytes(b"x")
    refused_with("SequenceNotAlone", probe.probe, first, "video", sequence=True)


def test_sequence_subfolder_and_link_are_strangers(tmp_path):
    first = _sequence(tmp_path / "seq")
    (tmp_path / "seq" / "sub").mkdir()
    refused_with("SequenceNotAlone", probe.probe, first, "video", sequence=True)
    first = _sequence(tmp_path / "seq2")
    os.symlink(tmp_path / "seq" / "shot_0002.png", tmp_path / "seq2" / "shot_0009.png")
    refused_with("SequenceNotAlone", probe.probe, first, "video", sequence=True)


def test_sequence_tolerates_ds_store(tmp_path):
    first = _sequence(tmp_path / "seq")
    (tmp_path / "seq" / ".DS_Store").write_bytes(b"\x00\x00\x00\x01Bud1")
    assert probe.probe(first, "video", sequence=True)["frames"] == 3


def test_sequence_first_frame_must_be_an_image(tmp_path, media_dir):
    (tmp_path / "s").mkdir()
    p = tmp_path / "s" / "f_0001.mp4"
    p.write_bytes(open(need(media_dir, "mp4"), "rb").read())
    refused_with("KindMismatch", probe.probe, str(p), "video", sequence=True)
    (tmp_path / "t").mkdir()
    rgba_png(tmp_path / "t" / "noframe.png")
    refused_with("KindMismatch", probe.probe, str(tmp_path / "t" / "noframe.png"), "video", sequence=True)


def test_exr_sequence(tmp_path):
    (tmp_path / "e").mkdir()
    for i in range(1, 5):
        _exr(tmp_path / "e" / ("r.%03d.exr" % i), 8, 4, ("A", "B", "G", "R"))
    out = probe.probe(str(tmp_path / "e" / "r.001.exr"), "video", sequence=True)
    assert out["frames"] == 4 and out["has_alpha"] is True and (out["width"], out["height"]) == (8, 4)


# ---------------------------------------------------------------- sniff, layer split, cancel

def test_sniff(tmp_path, media_dir):
    assert probe.sniff(rgba_png(tmp_path / "a.png")) == "image"
    assert probe.sniff(need(media_dir, "mp4")) == "video"
    assert probe.sniff(need(media_dir, "mkv")) == "video"
    assert probe.sniff(need(media_dir, "wav")) == "audio"
    assert probe.sniff(need(media_dir, "mp3")) == "audio"
    assert probe.sniff(_exr(tmp_path / "e.exr", 2, 2)) == "hdri"
    (tmp_path / "p.m3u8").write_text("#EXTM3U\n")
    assert probe.sniff(str(tmp_path / "p.m3u8")) is None
    assert probe.sniff(str(tmp_path / "missing")) is None


def _layer(path, w, h, box):
    img = np.zeros((h, w, 4), np.uint8)
    x0, y0, x1, y1 = box
    img[y0:y1, x0:x1, 3] = 255
    cv2.imwrite(str(path), img)
    return str(path)


def test_uncovered_fraction(tmp_path):
    a = _layer(tmp_path / "a.png", 8, 4, (0, 0, 2, 4))
    b = _layer(tmp_path / "b.png", 8, 4, (2, 0, 4, 4))
    assert probe.uncovered_fraction([a, b]) == pytest.approx(0.5)
    c = _layer(tmp_path / "c.png", 8, 4, (4, 0, 8, 4))
    assert probe.uncovered_fraction([a, b, c]) == 0.0
    cv2.imwrite(str(tmp_path / "opaque.png"), np.zeros((4, 8, 3), np.uint8))
    assert probe.uncovered_fraction([a, str(tmp_path / "opaque.png")]) == 0.0


def psd16(path, w, h):
    """A 16-bit RGB PSD header with a fourth channel (alpha), and nothing the probe reads after it."""
    path.write_bytes(b"8BPS" + struct.pack(">H6xHIIHH", 1, 4, h, w, 16, 3) + b"\x00" * 64)
    return str(path)


def test_uncovered_fraction_with_a_psd_alpha_not_read_is_not_known(tmp_path):
    deep = psd16(tmp_path / "deep.psd", 8, 4)
    a = _layer(tmp_path / "a.png", 8, 4, (0, 0, 2, 4))
    assert probe.probe(deep, "image")["top_alpha"] is None
    # the PSD's alpha is not read: it is not taken as opaque, whatever its place in the list
    assert probe.uncovered_fraction([deep, a]) is None
    assert probe.uncovered_fraction([a, deep]) is None
    # another layer that covers the whole frame settles it
    full = _layer(tmp_path / "full.png", 8, 4, (0, 0, 8, 4))
    assert probe.uncovered_fraction([deep, full]) == 0.0


def test_uncovered_fraction_size_mismatch(tmp_path):
    a = _layer(tmp_path / "a.png", 8, 4, (0, 0, 2, 4))
    b = _layer(tmp_path / "b.png", 8, 5, (0, 0, 2, 4))
    refused_with("SizeMismatch", probe.uncovered_fraction, [a, b])


def test_cancelled(tmp_path):
    refused_with("Cancelled", probe.probe, rgba_png(tmp_path / "a.png"), "image", cancelled=lambda: True)
