"""envmap: the environment map of add_environment_light, against the 3D skill's env_from_plate.py (tested offline)."""
import json
import math
import os
import subprocess
import sys

import cv2
import numpy as np
import pytest

from scenario_after_effects import envmap
from scenario_after_effects.envmap import EnvError, box_mean, build, read_hdr, sky_from_shadow, srgb_to_linear, write_hdr
from scenario_after_effects.media import srgb_encode

# a checkout of the Scenario skills for After Effects (its skills/ folder), for the comparison with the skill's own script.
# Made absolute here, so a relative SCENARIO_AE_SKILLS_DIR names the same file for the skip check and for the script run
# in tmp_path
ORIGINAL = os.path.abspath(os.path.join(os.environ.get("SCENARIO_AE_SKILLS_DIR") or "no-skills-checkout",
                                        "scenario-after-effects-3d", "scripts", "env_from_plate.py"))
# the example of the script's own usage line (procedure 17, terrace plate)
LIT, SHADOW, TARGET = [0.316, 0.205, 0.147], [0.147, 0.134, 0.133], [0.234, 0.214, 0.212]
SUN = {"az": -17.0, "el": 4.0}
FOCAL, TILT = 50.0, 6.5


def synthetic_plate_8bit(pw=640, ph=360, focal=FOCAL, tilt=TILT, sun=SUN):
    """An sRGB 8-bit plate: a blue sky brighter toward the horizon, a bright sun disc, a warm ground below the horizon."""
    zoom = pw * focal / 36.0
    horizon = ph / 2 - zoom * math.tan(math.radians(tilt))
    yy, xx = np.mgrid[0:ph, 0:pw].astype(np.float64)
    lin = np.zeros((ph, pw, 3))
    up = np.clip((horizon - yy) / max(horizon, 1), 0, 1)[..., None]
    lin[:] = np.array([0.55, 0.62, 0.80]) * (1 - up) + np.array([0.18, 0.30, 0.65]) * up
    lin += 0.05 * np.sin(xx / 37.0)[..., None]
    ground = yy >= horizon
    lin[ground] = (np.array([0.30, 0.20, 0.14]) * (0.6 + 0.4 * np.cos(xx / 50.0))[..., None])[ground]
    sx = pw / 2 + zoom * math.tan(math.radians(sun["az"]))
    sy = horizon - zoom * math.tan(math.radians(sun["el"]))
    lin[(xx - sx) ** 2 + (yy - sy) ** 2 < 49] = 1.0
    return (srgb_encode(np.clip(lin, 0, 1)) * 255 + 0.5).astype(np.uint8)


def plate_linear_from_8bit(rgb8):
    return srgb_to_linear(rgb8.astype(np.float64) / 255.0).astype(np.float32)


@pytest.fixture(scope="module")
def plate():
    return plate_linear_from_8bit(synthetic_plate_8bit())


@pytest.fixture(scope="module")
def env(plate):
    return build(plate, SUN, LIT, SHADOW, TARGET, FOCAL, TILT, 1024)


def test_srgb_to_linear_inverts_media_encode():
    a = np.linspace(0, 1, 1001)
    assert np.abs(srgb_encode(srgb_to_linear(a)) - a).max() < 1e-9
    assert srgb_to_linear(np.array([0.04045]))[0] == pytest.approx(0.04045 / 12.92)


def test_size_and_finite(env):
    assert env.shape == (512, 1024, 3)
    assert env.dtype == np.float32
    assert np.isfinite(env).all()
    assert (env >= 0).all()


@pytest.mark.parametrize("width", [512, 2048])
def test_other_widths(plate, width):
    e = build(plate, SUN, LIT, SHADOW, TARGET, FOCAL, TILT, width)
    assert e.shape == (width // 2, width, 3)


def test_upper_half_sky_lower_half_ground(env):
    H, W = env.shape[:2]
    lit, shd = np.array(LIT), np.array(SHADOW)
    # the nadir row is the shadowed ground: same hue as shadow
    scale = env[-1, :, :].astype(np.float64).mean(0) / shd
    assert scale.std() / scale.mean() < 1e-4
    s = scale.mean()
    # every pixel of the lower half is s x (shadow + (lit - shadow) x w), w in 0..1
    low = env[H // 2:].reshape(-1, 3).astype(np.float64)
    w = (low - s * shd) / (s * (lit - shd))
    assert np.abs(w - w[:, :1]).max() < 1e-3
    assert w.min() > -1e-4 and w.max() < 1 + 1e-3
    # the upper half is the plate's blue sky, not the ground's hue
    up = env[: H // 2].reshape(-1, 3).mean(0)
    assert up[2] > up[0]
    assert low.mean(0)[0] > low.mean(0)[2]


def test_sun_side_ground_brighter_by_the_scripts_ratio(env):
    H, W = env.shape[:2]
    lit, shd = np.array(LIT), np.array(SHADOW)
    az = ((np.arange(W) + 0.5) / W - 0.75) * 360.0
    az = (az + 180.0) % 360.0 - 180.0
    row = H // 2                                    # first row below the horizon
    el = 90.0 - (row + 0.5) / H * 180.0
    near_h = min(max(1 + el / 45.0, 0), 1)
    sun_col = int(np.argmin(np.abs(((az - SUN["az"]) + 180) % 360 - 180)))
    far_col = int(np.argmin(np.abs(((az - SUN["az"] - 180) + 180) % 360 - 180)))
    def ground(col):
        toward = max(math.cos(math.radians(az[col] - SUN["az"])), 0)
        return shd + (lit - shd) * toward * near_h
    want = ground(sun_col) / ground(far_col)
    got = env[row, sun_col].astype(np.float64) / env[row, far_col]
    assert np.allclose(got, want, rtol=1e-5)
    assert (got > 1.5).all() or (got[0] > 2 and got[2] > 1.05)    # lit / shadow of the example: 2.15, 1.53, 1.11


def test_azimuth_convention(plate):
    """Negative azimuth is left: the sun at -60 lights the ground at u = 0.75 - 60/360, left of 'into the plate'."""
    e = build(plate, {"az": -60, "el": 10}, LIT, SHADOW, TARGET, FOCAL, TILT, 1024)
    row = 256
    left = e[row, int((0.75 - 60 / 360) * 1024)]
    right = e[row, int((0.75 + 60 / 360) * 1024)]
    assert left[0] > right[0] * 1.5


def test_seen_sky_is_the_plate(plate, env):
    """A direction the camera sees takes the plate's pixel (the script's nearest-pixel lookup)."""
    ph, pw = plate.shape[:2]
    zoom = pw * FOCAL / 36.0
    t = math.radians(TILT)
    H, W = env.shape[:2]
    i, j = 248, 796                                # el = 2.6, az = 9.8: in frame (top row is 5 degrees up), away from the sun
    az, el = math.radians(((j + 0.5) / W - 0.75) * 360), math.radians(90 - (i + 0.5) / H * 180)
    dx, dy, dz = math.sin(az) * math.cos(el), -math.sin(el), math.cos(az) * math.cos(el)
    yc, zc = math.cos(t) * dy - math.sin(t) * dz, math.sin(t) * dy + math.cos(t) * dz
    px, py = pw / 2 + zoom * dx / zc, ph / 2 + zoom * yc / zc
    assert 0 <= px < pw - 1 and 0 <= py < ph / 2 - zoom * math.tan(t) - 2
    assert np.allclose(env[i, j], plate[int(py), int(px)], atol=1e-6)


def test_hdr_round_trip_keeps_values_above_one_and_channel_order(tmp_path, env):
    hot = env * (4.0 / max(float(env.max()), 1e-6))     # a map that surely goes above 1.0
    p = tmp_path / "env.hdr"
    write_hdr(str(p), hot)
    back = read_hdr(str(p))
    assert back.shape == hot.shape and back.dtype == np.float32
    assert back.max() > 3.9
    # Radiance: 8-bit mantissas over a shared exponent, error under 1/128 of the pixel's largest channel
    err = np.abs(back - hot) / np.maximum(hot.max(axis=2, keepdims=True), 1e-6)
    assert err.max() < 1 / 128
    red = np.zeros((8, 16, 3), np.float32)
    red[..., 0] = 2.5
    q = tmp_path / "red.hdr"
    write_hdr(str(q), red)
    r = read_hdr(str(q))
    assert r[..., 0].min() == pytest.approx(2.5, rel=1 / 128)
    assert r[..., 1].max() == 0 and r[..., 2].max() == 0


def test_write_hdr_never_overwrites(tmp_path, env):
    p = tmp_path / "env.hdr"
    p.write_bytes(b"keep")
    with pytest.raises(FileExistsError):
        write_hdr(str(p), env)
    assert p.read_bytes() == b"keep"
    with pytest.raises(EnvError) as e:
        write_hdr(str(tmp_path / "env.exr"), env)
    assert e.value.type == "InvalidParameter"


def test_box_mean_known_patch():
    p = np.zeros((10, 20, 3), np.float32)
    p[2:5, 3:7] = [0.2, 0.4, 0.8]
    assert box_mean(p, [3, 2, 4, 3]) == pytest.approx([0.2, 0.4, 0.8])
    assert box_mean(p, [3, 2, 8, 3]) == pytest.approx([0.1, 0.2, 0.4])
    assert box_mean(p, [0, 0, 20, 10]) == pytest.approx([0.2 * 12 / 200, 0.4 * 12 / 200, 0.8 * 12 / 200])


@pytest.mark.parametrize("box", [[15, 2, 10, 3], [0, 8, 4, 5], [30, 30, 2, 2], [3, 2, 0, 3], [3, 2, 0.2, 3], [-1, 0, 2, 2],
                                 [0, 0, float("nan"), 2], [1, 2, 3]])
def test_box_outside_or_empty_is_refused(box):
    p = np.zeros((10, 20, 3), np.float32)
    with pytest.raises(EnvError) as e:
        box_mean(p, box)
    assert e.value.type == "InvalidParameter"
    assert "/" not in e.value.message


def test_sky_target_default_gives_the_target_of_the_scripts_example():
    # the script's own usage line: shadow 0.147, 0.134, 0.133 goes with sky target 0.234, 0.214, 0.212
    got = sky_from_shadow(SHADOW)
    assert all(abs(g - t) / t < 0.005 for g, t in zip(got, TARGET))
    with pytest.raises(EnvError):
        sky_from_shadow([0.1, -0.1, 0.1])


@pytest.mark.parametrize("kw", [
    dict(plate=np.full((1, 1, 3), 0.5, np.float32)),
    dict(tilt=60.0), dict(tilt=12.0),
    dict(sky_target=[0.2, 0.0, 0.1]), dict(lit=[float("inf"), 0, 0]), dict(shadow=[-0.1, 0.1, 0.1]),
    dict(width=100), dict(width=8192), dict(width=1024.5), dict(focal=2), dict(sun={"az": 0}), dict(sun={"az": 0, "el": 95}),
])
def test_odd_inputs_refused_never_broken(plate, kw):
    args = dict(plate=plate, sun=SUN, lit=LIT, shadow=SHADOW, sky_target=TARGET, focal=FOCAL, tilt=TILT, width=512)
    args.update(kw)
    with pytest.raises(EnvError) as e:
        build(args["plate"], args["sun"], args["lit"], args["shadow"], args["sky_target"], args["focal"], args["tilt"], args["width"])
    assert e.value.type == "InvalidParameter"


@pytest.mark.parametrize("sun", [{"az": 0, "el": 0}, {"az": -17, "el": 90}, {"az": 180, "el": 0}, {"az": -180, "el": 45}])
@pytest.mark.parametrize("tilt", [-60.0, -10.0, 0.0, 8.0])
def test_sun_and_tilt_limits_stay_finite(plate, sun, tilt):
    e = build(plate, sun, LIT, SHADOW, TARGET, FOCAL, tilt, 512)
    assert np.isfinite(e).all() and (e >= 0).all()


def test_tiny_plate_with_a_horizon(plate):
    """A small plate that still shows a band above the horizon builds a finite map."""
    small = cv2.resize(plate, (32, 18), interpolation=cv2.INTER_AREA)
    e = build(small, SUN, LIT, SHADOW, TARGET, FOCAL, 0.0, 512)
    assert np.isfinite(e).all()


def test_plate_not_rgb_is_kind_mismatch():
    with pytest.raises(EnvError) as e:
        build(np.zeros((10, 10), np.float32), SUN, LIT, SHADOW, TARGET)
    assert e.value.type == "KindMismatch"


def test_deterministic(plate, env):
    again = build(plate, SUN, LIT, SHADOW, TARGET, FOCAL, TILT, 1024)
    assert np.array_equal(env, again)


RUNNER = r"""
import importlib.util, os, sys
import numpy as np
spec = importlib.util.spec_from_file_location("env_from_plate", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
seen = {}
orig = mod.l2s
def l2s(a):
    # the script calls l2s once, on the map divided by its peak: keep that array before it is clipped and quantized
    seen["norm"] = np.array(a, dtype=np.float64)
    return orig(a)
mod.l2s = l2s
sys.argv = ["env_from_plate.py"] + sys.argv[2:]
mod.main()
np.save(os.environ["ENV_NORM_OUT"], seen["norm"])
"""


@pytest.mark.skipif(not os.path.isfile(ORIGINAL), reason="SCENARIO_AE_SKILLS_DIR does not name a checkout of the skills")
@pytest.mark.parametrize("case", [
    dict(sun="-17,4", tilt=TILT, width=1024),
    dict(sun="35,20", tilt=0.0, width=512),
    dict(sun="-120,60", tilt=3.0, width=768),
    dict(sun="60,0", tilt=-60.0, width=512),
])
def test_matches_the_original_script(tmp_path, case):
    rgb8 = synthetic_plate_8bit(tilt=case["tilt"], sun={"az": float(case["sun"].split(",")[0]),
                                                        "el": float(case["sun"].split(",")[1])})
    plate_png = tmp_path / "plate.png"
    cv2.imwrite(str(plate_png), rgb8[:, :, ::-1])
    out_png = tmp_path / "env.png"
    norm_npy = tmp_path / "norm.npy"
    runner = tmp_path / "runner.py"
    runner.write_text(RUNNER)
    args = [str(plate_png), str(out_png), "--focal", str(FOCAL), "--tilt", str(case["tilt"]), "--sun=" + case["sun"],
            "--lit", ",".join(map(str, LIT)), "--shadow", ",".join(map(str, SHADOW)),
            "--sky-target", ",".join(map(str, TARGET)), "--width", str(case["width"])]
    env_vars = {"PATH": os.environ.get("PATH", ""), "ENV_NORM_OUT": str(norm_npy)}
    run = subprocess.run([sys.executable, "-I", str(runner), ORIGINAL] + args, capture_output=True, text=True, timeout=300,
                         env=env_vars, cwd=str(tmp_path))
    assert run.returncode == 0, run.stderr[-2000:]
    report = json.loads(run.stdout.strip().splitlines()[-1])
    theirs = np.load(norm_npy)

    sun = {"az": float(case["sun"].split(",")[0]), "el": float(case["sun"].split(",")[1])}
    ours, info = envmap._build(plate_linear_from_8bit(rgb8), sun, LIT, SHADOW, TARGET, FOCAL, case["tilt"], case["width"])
    assert ours.shape == theirs.shape
    assert info["peak"] == pytest.approx(report["peak"], abs=1e-5)
    assert info["seenPx"] == report["seenPx"]
    for key in ("zenith", "floorLight", "sunClamp"):
        assert info[key] == pytest.approx(report[key], abs=1e-4)
    diff = np.abs(ours.astype(np.float64) / info["peak"] - theirs)
    assert diff.max() < 1e-6, diff.max()
    # the script's own PNG, 8-bit sRGB of the normalized map
    png = cv2.imread(str(out_png), cv2.IMREAD_COLOR)[:, :, ::-1].astype(int)
    mine = (srgb_encode(ours.astype(np.float64) / info["peak"]) * 255 + 0.5).astype(int)
    assert np.abs(png - mine).max() <= 1
    print("case", case, "max normalized difference", diff.max(), "max 8-bit difference", np.abs(png - mine).max())
