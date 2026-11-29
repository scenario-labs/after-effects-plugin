"""The environment map of add_environment_light (SPEC 3.3): an equirect map built from the plate itself.

Carried over from the 3D skill's env_from_plate.py (procedure 17), same geometry, same clamps, same numbers. The sky comes
from the plate where the camera sees it, with the sun disc clamped (the parallel light carries the sun). Outside the frame
the sky follows the plate's own horizon profile by angle from the sun, mirrored about the sun's azimuth, and blends up to a
zenith color. The ground below is the plate's lit ground (toward the sun) and its shadowed ground (near the nadir and away
from the sun). The zenith is solved so the map's light on an up-facing floor has the hue of sky_target.

Orientation [measured on After Effects 27.0 with a model under probe maps]: the top of the map is up; u = 0.75 looks away
from the camera (into the plate), u = 0.5 to the left, u = 0 to the right, u = 0.25 toward the camera. Azimuth is in degrees
from straight away from the camera, negative to the left; elevation in degrees above the horizon. Colors are linear.

Differences with the script: the map is returned linear and not normalized (the script wrote an 8-bit sRGB PNG divided by
its peak); it is written as a Radiance .hdr file. The script's tuning arguments are fixed at its defaults. The script has no
default for sky_target (a required argument there); sky_from_shadow gives the tool's default from a measured fact.
"""
import os

import numpy as np

# the script's defaults (env_from_plate.py arguments)
CLAMP_DEG = 4.0         # radius around the sun replaced by its surroundings
FALL_DEG = 15.0         # angle over which the sky above the frame reaches the zenith color
FAR_GAIN = 0.75         # horizon opposite the sun, over the last horizon value the plate shows
FAR_DEG = 30.0          # angle over which the horizon falls to that value
ZENITH_MARGIN = 1.25    # above 1: the zenith keeps some of every channel
GROUND_GAIN = 0.557     # ground radiance over the plate ground value, in the sky's units
BAND_DEG = 3.5          # the seen sky below this elevation gives the horizon profile
FILM_MM = 36.0          # zoom = plate width x focal / 36
FLOOR_UNDER_WHITE_SKY = 0.627   # a floor of base colour 0.35 under a white upper half at 100 % renders at this [measured]; see sky_from_shadow

WIDTH_MIN, WIDTH_MAX = 512, 4096
FOCAL_MIN, FOCAL_MAX = 8.0, 400.0
TILT_MIN, TILT_MAX = -60.0, 60.0


class EnvError(Exception):
    """A refusal of the map builder. type is InvalidParameter or KindMismatch; message is one plain sentence."""

    def __init__(self, type, message):
        self.type = type
        self.message = message
        super().__init__("%s: %s" % (type, message))


def srgb_to_linear(a):
    """The exact sRGB curve, 0..1 to linear (media.srgb_encode is its inverse)."""
    a = np.asarray(a, dtype=np.float64)
    return np.where(a <= 0.04045, a / 12.92, ((np.maximum(a, 0.04045) + 0.055) / 1.055) ** 2.4)


def _plate(plate_linear):
    p = np.asarray(plate_linear)
    if p.ndim != 3 or p.shape[2] != 3 or p.shape[0] < 1 or p.shape[1] < 1 or not np.issubdtype(p.dtype, np.number):
        raise EnvError("KindMismatch", "The plate is not an RGB image.")
    p = p.astype(np.float64)
    if not np.isfinite(p).all():
        raise EnvError("InvalidParameter", "The plate holds values that are not finite.")
    return p


def _triple(value, name):
    try:
        t = np.asarray([float(v) for v in value], dtype=np.float64)
    except (TypeError, ValueError):
        raise EnvError("InvalidParameter", "%s must be three numbers (linear R, G, B)." % name) from None
    if t.shape != (3,) or not np.isfinite(t).all() or (t < 0).any():
        raise EnvError("InvalidParameter", "%s must be three finite numbers of 0 or more (linear R, G, B)." % name)
    return t


def _number(value, name, low, high):
    try:
        v = float(value)
    except (TypeError, ValueError):
        raise EnvError("InvalidParameter", "%s must be a number." % name) from None
    if not np.isfinite(v) or v < low or v > high:
        raise EnvError("InvalidParameter", "%s must be between %g and %g." % (name, low, high))
    return v


def box_mean(plate_linear, box):
    """Mean linear RGB inside box [x, y, w, h] in plate pixels: the pixels from round(x) to round(x + w) (excluded), same
    for y. A box that runs outside the plate, or holds no pixel, is refused."""
    p = _plate(plate_linear)
    ph, pw = p.shape[:2]
    try:
        x, y, w, h = (float(v) for v in box)
    except (TypeError, ValueError):
        raise EnvError("InvalidParameter", "A box is four numbers: x, y, width, height in plate pixels.") from None
    if not all(np.isfinite(v) for v in (x, y, w, h)) or min(x, y, w, h) < 0:
        raise EnvError("InvalidParameter", "A box is four finite numbers of 0 or more: x, y, width, height in plate pixels.")
    x0, y0, x1, y1 = int(round(x)), int(round(y)), int(round(x + w)), int(round(y + h))
    if x1 > pw or y1 > ph:
        raise EnvError("InvalidParameter", "The box runs outside the plate (%d x %d pixels)." % (pw, ph))
    if x1 <= x0 or y1 <= y0:
        raise EnvError("InvalidParameter", "The box holds no pixel.")
    return [float(c) for c in p[y0:y1, x0:x1].reshape(-1, 3).mean(0)]


def sky_from_shadow(shadow):
    """The default of sky_target: the shadowed ground over 0.627.

    What was measured [After Effects 27.0, FACTS 984]: a floor whose base colour is set to 0.35, facing up under a map
    whose upper half is white at 100 %, renders at 0.627. A later measurement [FACTS 991 to 993] explains the number: a
    base colour shades at its sRGB-encoded value, and encode(0.35) is about 0.626. So 0.627 is how After Effects reads that
    one base colour; it is not the albedo of a real ground, and the response to intensity is not linear [FACTS 987].
    The script's own example gives the same target, which is the same derivation and so no independent check.

    The default is therefore a starting point of the right order for a mid-grey ground, nothing more: the tool says so in
    a warning when it uses it, and the calibration of procedure 17 (not in this version) is what would solve the sky."""
    return [float(v) for v in _triple(shadow, "shadow") / FLOOR_UNDER_WHITE_SKY]


def _build(plate_linear, sun, lit, shadow, sky_target, focal=50.0, tilt=0.0, width=1024):
    """The map and the script's report values {peak, zenith, floorLight, sunClamp, seenPx}."""
    plate = _plate(plate_linear)
    if not isinstance(sun, dict) or "az" not in sun or "el" not in sun:
        raise EnvError("InvalidParameter", "sun must be {az, el} in degrees.")
    saz = _number(sun["az"], "sun.az", -180.0, 180.0)
    sel = _number(sun["el"], "sun.el", 0.0, 90.0)
    lit, shd, tgt = _triple(lit, "lit"), _triple(shadow, "shadow"), _triple(sky_target, "sky_target")
    if (tgt <= 0).any():
        # the zenith is solved per channel over sky_target: a zero channel has no hue to reach
        raise EnvError("InvalidParameter", "sky_target needs every channel above 0.")
    focal = _number(focal, "focal", FOCAL_MIN, FOCAL_MAX)
    tilt = _number(tilt, "tilt", TILT_MIN, TILT_MAX)
    if isinstance(width, bool) or not isinstance(width, (int, np.integer)) or not WIDTH_MIN <= width <= WIDTH_MAX:
        raise EnvError("InvalidParameter", "width must be a whole number from %d to %d." % (WIDTH_MIN, WIDTH_MAX))

    ph, pw = plate.shape[:2]
    zoom = pw * focal / FILM_MM
    t = np.radians(tilt)

    W, H = int(width), int(width) // 2
    u = (np.arange(W) + 0.5) / W
    v = (np.arange(H) + 0.5) / H
    az = (u - 0.75) * 360.0
    az = (az + 180.0) % 360.0 - 180.0
    el = 90.0 - v * 180.0
    AZ, EL = np.meshgrid(np.radians(az), np.radians(el))
    dx, dy, dz = np.sin(AZ) * np.cos(EL), -np.sin(EL), np.cos(AZ) * np.cos(EL)
    yc, zc = np.cos(t) * dy - np.sin(t) * dz, np.sin(t) * dy + np.cos(t) * dz
    with np.errstate(divide="ignore", invalid="ignore"):
        px, py = pw / 2 + zoom * dx / zc, ph / 2 + zoom * yc / zc
    horizon = ph / 2 - zoom * np.tan(t)
    with np.errstate(invalid="ignore"):
        seen = (zc > 0) & (px >= 0) & (px < pw - 1) & (py >= 0) & (py < horizon - 2) & (EL > 0)
    sky = np.zeros((H, W, 3))
    # px, py are inf or nan where zc is 0 or behind: those pixels are not seen, their index is not used
    xi = np.clip(np.nan_to_num(px, nan=0.0, posinf=pw - 1, neginf=0.0), 0, pw - 1).astype(int)
    yi = np.clip(np.nan_to_num(py, nan=0.0, posinf=ph - 1, neginf=0.0), 0, ph - 1).astype(int)
    sky[seen] = plate[yi[seen], xi[seen]]

    # sun disc: clamp to the 90th percentile of the ring just outside it
    gam = np.degrees(np.arccos(np.clip(np.sin(EL) * np.sin(np.radians(sel)) + np.cos(EL) * np.cos(np.radians(sel))
                                       * np.cos(AZ - np.radians(saz)), -1, 1)))
    band = seen & (np.degrees(EL) < BAND_DEG)
    if not band.any():
        # the script stops here too (no horizon value to extend); a 1 x 1 plate or a tilt that hides the horizon lands here
        raise EnvError("InvalidParameter", "The plate shows no sky just above the horizon through this focal and tilt: "
                                           "no horizon to extend.")
    ring = seen & (gam > CLAMP_DEG) & (gam < 2 * CLAMP_DEG)
    cap = np.percentile(sky[ring], 90, axis=0) if ring.any() else sky[seen].max(0)
    disc = seen & (gam <= CLAMP_DEG)
    sky[disc] = np.minimum(sky[disc], cap)

    # horizon profile by azimuth distance from the sun, from the seen band, mirrored about the sun
    daz = np.abs(((az - saz) + 180.0) % 360.0 - 180.0)
    prof_d = np.arange(0, 181)
    prof = np.zeros((181, 3))
    have = np.zeros(181, bool)
    Dg = np.broadcast_to(daz[None, :], (H, W))
    # one pass instead of the script's loop over d: a band pixel at distance x goes to d when |x - d| < 0.5 (same sets)
    xb = Dg[band]
    db = np.floor(xb + 0.5)
    ok = np.abs(xb - db) < 0.5
    db = db[ok].astype(int)
    vals = sky[band][ok]
    counts = np.bincount(db, minlength=181)[:181]
    for d in np.nonzero(counts)[0]:
        prof[d] = vals[db == d].mean(0)
        have[d] = True
    last = prof_d[have].max()
    far = prof[last] * FAR_GAIN
    for d in prof_d[~have]:
        if d < last:
            prof[d] = prof[have][np.argmin(np.abs(prof_d[have] - d))]
        else:
            prof[d] = far + (prof[last] - far) * np.exp(-(d - last) / FAR_DEG)
    hz = prof[np.clip(np.round(Dg).astype(int), 0, 180)]

    # above the band: the profile blends up to the zenith color with elevation
    k = np.exp(-np.clip(np.degrees(EL), 0, None) / FALL_DEG)
    base = np.where(seen[..., None], sky, 0)

    def sky_with(zen):
        model = zen + (hz - zen) * k[..., None]
        up = np.where(seen[..., None], base, model)
        return np.where((EL > 0)[..., None], up, 0)

    # solve the zenith so the up-facing floor's light has the hue of the target
    cosw = np.clip(np.sin(EL), 0, None) * np.cos(EL)
    wsum = cosw.sum()
    E0 = (sky_with(np.zeros(3)) * cosw[..., None]).sum((0, 1)) / wsum
    # the zenith reaches only the sky the plate does not show, with weight 1 - k (sky_with above)
    C = (np.where(seen, 0.0, 1 - k) * cosw).sum() / wsum
    if C < 1e-6:
        raise EnvError("InvalidParameter", "The plate shows the whole upper sky: no zenith to solve.")
    zen_dir = tgt / tgt.max()
    s = max((E0 / zen_dir).max() * ZENITH_MARGIN, 1e-6)
    zen = (s * zen_dir - E0) / C
    zen = np.clip(zen, 0, None)
    up = sky_with(zen)
    E = (up * cosw[..., None]).sum((0, 1)) / wsum

    # ground: lit toward the sun at low angles, shadowed near the nadir and away from the sun
    toward = np.clip(np.cos(AZ - np.radians(saz)), 0, None)
    near_h = np.clip(1 + np.degrees(EL) / 45.0, 0, 1)
    wl = (toward * near_h)[..., None]
    ground = shd + (lit - shd) * wl
    scale = float((E / tgt).mean()) * GROUND_GAIN
    env = np.where((EL > 0)[..., None], up, ground * scale)

    if not np.isfinite(env).all():
        raise EnvError("InvalidParameter", "These inputs give a map with values that are not finite.")
    out = env.astype(np.float32)
    if not np.isfinite(out).all():
        raise EnvError("InvalidParameter", "These inputs give a map too bright to store.")
    info = {"peak": float(env.max()), "zenith": [float(x) for x in zen], "floorLight": [float(x) for x in E],
            "sunClamp": [float(x) for x in cap], "seenPx": int(seen.sum())}
    return out, info


def build(plate_linear, sun, lit, shadow, sky_target, focal=50.0, tilt=0.0, width=1024):
    """The environment map: float32, height = width / 2, linear RGB, values above 1.0 kept.
    plate_linear: H x W x 3 linear RGB. sun: {az, el} in degrees. lit, shadow, sky_target: linear RGB triplets."""
    return _build(plate_linear, sun, lit, shadow, sky_target, focal, tilt, width)[0]


def encode_hdr(env):
    """The map as the bytes of a Radiance .hdr file (OpenCV, BGR order). RGBE keeps 8 bits of mantissa per pixel, shared by
    the three channels: a value is stored to within about 0.8 % of the pixel's brightest channel, and a channel far below
    the brightest one keeps few or none of its bits."""
    import cv2
    a = np.asarray(env)
    if a.ndim != 3 or a.shape[2] != 3 or a.shape[0] < 1 or a.shape[1] < 1:
        raise EnvError("KindMismatch", "The environment map is not an RGB image.")
    a = a.astype(np.float32)
    if not np.isfinite(a).all() or (a < 0).any():
        raise EnvError("InvalidParameter", "The environment map holds values that are negative or not finite.")
    ok, buf = cv2.imencode(".hdr", np.ascontiguousarray(a[:, :, ::-1]))
    if not ok:
        raise EnvError("InvalidParameter", "The environment map could not be encoded.")
    return buf.tobytes()


def write_hdr(path, env):
    """Write the map as a Radiance .hdr file. Never overwrites: an existing path is FileExistsError."""
    path = os.fspath(path)
    if not path.lower().endswith(".hdr"):
        raise EnvError("InvalidParameter", "The environment map is written as a .hdr file.")
    data = encode_hdr(env)
    # O_EXCL: an existing file, or a link put there meanwhile, is never written through
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    with os.fdopen(fd, "wb") as f:
        f.write(data)
    return path


def read_hdr(path):
    """A Radiance .hdr file back to float32 RGB."""
    import cv2
    img = cv2.imread(os.fspath(path), cv2.IMREAD_ANYDEPTH | cv2.IMREAD_COLOR)
    if img is None:
        raise EnvError("KindMismatch", "The file is not a readable .hdr image.")
    return np.ascontiguousarray(img[:, :, ::-1]).astype(np.float32)
