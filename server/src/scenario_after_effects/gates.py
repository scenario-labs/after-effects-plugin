"""The ten gates of check_integration (SPEC 3.2): is an element lit, shadowed and finished like the plate it sits in?

Carried from the compositing skill's integration_check.py (the Scenario skills for After Effects): same measures, same thresholds,
same pass rules. What the script did around them (file reading, argument parsing, printing, the readings `route`,
`exposure`, `bakedLight`, `litLumaNoRatio`, the self test) is not here. Script options the tool does not expose keep the
script's defaults: no --object-height (the matte's bounding box gives the height), no --comp-rim, no --ground-shadow
(plate_shadow is the ground box), --ground-albedo 0.35.

Views: float32 arrays H x W x 4, 0..1, sRGB-encoded, straight alpha. The script read PNG files with Pillow's
convert("RGB"), which drops the alpha without compositing: the RGB channels are used as they are. A matte is the alpha
when the alpha is not all opaque, else the red channel (the script's matte_of).

No file access, no printing, no global state. Deterministic: the script's seeded generators are kept.
"""
import math

import numpy as np

GATES = ["light", "shade", "rim", "density", "hue", "length", "softness", "contact", "finish", "material"]

# light, shade and rim read the ratio element / neutral; material reads composite / neutral per material (script: "needs
# --elem, --neutral and a source", "needs --neutral and a matte core"). finish reads the neutral only on its rendered
# branch, and falls back to the plate rows rule without it.
NEEDS_NEUTRAL = ["light", "shade", "rim", "material"]
# the five gates --no-shadow marks "na" (script: for k in ("density", "hue", "length", "softness", "contact"))
NEEDS_SHADOW = ["density", "hue", "length", "softness", "contact"]
# gates that read darks (shadow cores, blacks, the shade third) or gradients (plane fit, profiles, edge widths)
READS_DARKS = ["light", "shade", "rim", "density", "hue", "softness", "finish", "material"]
# gates that compare hue (B/R) or absolute levels (blacks against 0.02, linear light through the sRGB curve)
READS_COLOUR = ["hue", "finish", "material"]
# gates whose ratios go through the sRGB curve: on a capture that is not sRGB their values are not the ones the limits were
# set on. Not measured on such a capture, so they are skipped there with the colour gates.
READS_RATIOS = ["light", "shade", "rim", "density"]
# gates that read a shadow: without a shadow view the shadow is derived from composite over plate, in the darks
READS_DERIVED_SHADOW = ["length", "softness", "contact"]

NOT_GATED = "not gated: "       # how the reason of a gate that does not apply starts (the script's "na")
NOTE = ("A pass is necessary, not sufficient: the thresholds were calibrated on synthetic and physically lit references and "
        "on two real composites, and the full-size frame decides.")

RIMQ = 0.5
LIMITS = {"lightAngle": 45.0, "lightStrength": 0.15, "shade": 0.75, "density": 0.10, "hue": 0.10,
          "lengthTol": 0.30, "softness": 1.3, "gap": 2.0, "overhang": 0.04, "black": 0.02, "edge": 0.8, "rim": 2.0, "rimWidth": 0.12, "rimHard": 0.15,
          "material": 4.0, "backSector": 30.0, "faceOverEdge": 1.1, "sideOverSun": 1.3, "occFloor": 0.05, "darkAlbedo": 0.1, "clipShare": 0.005,
          "contactCoverage": 0.9}   # [measured] calibrated in the skill's script
MIN_PX = 20          # fewest pixels a selection needs before a gate reads it
GROUND_ALBEDO = 0.35  # the script's --ground-albedo default (concrete)
LIGHTS = ("back", "side", "front")


class GateError(Exception):
    """type is SizeMismatch, NeutralMissing or InvalidParameter (errors.json)."""

    def __init__(self, type, message):
        self.type = type
        self.message = message
        super().__init__("%s: %s" % (type, message))


# ---------------------------------------------------------------- the script's helpers, unchanged

def luma(a):
    return a[..., 0] * 0.2126 + a[..., 1] * 0.7152 + a[..., 2] * 0.0722


def box_sum(m, r):
    p = np.pad(m.astype(np.float64), r + 1, mode="edge")
    c = p.cumsum(0).cumsum(1)
    k = 2 * r + 1
    s = c[k:, k:] - c[:-k, k:] - c[k:, :-k] + c[:-k, :-k]
    return s[:m.shape[0], :m.shape[1]]


def dilate(mask, r):
    return box_sum(mask, r) > 0 if r > 0 else mask.copy()


def erode(mask, r):
    return box_sum(mask, r) >= (2 * r + 1) ** 2 - 1e-6 if r > 0 else mask.copy()


def blur(a, r, n=3):
    for _ in range(n):
        a = box_sum(a, r) / (2 * r + 1) ** 2
    return a.astype(np.float32)


def sample(img, xs, ys):
    h, w = img.shape
    xs = np.clip(xs, 0, w - 1.001)
    ys = np.clip(ys, 0, h - 1.001)
    x0, y0 = np.floor(xs).astype(int), np.floor(ys).astype(int)
    fx, fy = xs - x0, ys - y0
    return (img[y0, x0] * (1 - fx) * (1 - fy) + img[y0, x0 + 1] * fx * (1 - fy)
            + img[y0 + 1, x0] * (1 - fx) * fy + img[y0 + 1, x0 + 1] * fx * fy)


def edge_widths(img, pts, normals, reach=8, min_step=0.06):
    """Width of a step across each point along its normal: |step| / steepest 1 px change. 1.0 = a razor edge."""
    out = []
    offs = np.arange(-reach, reach + 1, 1.0)
    for (y, x), (ny, nx) in zip(pts, normals):
        prof = sample(img, x + offs * nx, y + offs * ny)
        step = abs(prof[:4].mean() - prof[-4:].mean())
        g = np.abs(np.diff(prof)).max()
        if step >= min_step and g > 1e-6:
            out.append(step / g)
    return out


def r3(v):
    return None if v is None else round(float(v), 3)


def _gate(value, limit, ok, **extra):
    d = {"value": r3(value) if isinstance(value, (int, float, np.floating, np.integer)) else value, "limit": limit, "pass": bool(ok)}
    d.update(extra)
    return d


def _skip(reason):
    return {"pass": None, "skipped": reason}


NO_FOOT = "the element has no resting column in the middle of its width"


def _boxmean(img, box):
    x, y, w, h = [int(float(v)) for v in box]
    return img[y:y + h, x:x + w].reshape(-1, img.shape[-1]).mean(0) if img.ndim == 3 else img[y:y + h, x:x + w].mean()


def rim_profile(m, ratio, d, med, rng):
    """Profile of the ratio inward from the edge points facing the source: half width at half maximum (px), that width
    over the local radius (half the chord inward), and inner-edge hardness (largest 1 px drop of the normalized profile
    after its peak; a stroke drops at once, light on a turning surface fades)."""
    gy, gx = np.gradient(blur(m, 2))
    gn = np.hypot(gx, gy) + 1e-9
    iny, inx = gy / gn, gx / gn                                  # inward: alpha rises inside
    face = -(inx * d[0] + iny * d[1])                           # outward normal toward the source
    mb = m > 0.5
    pts = np.argwhere((((m > 0.4) & (m < 0.6)) | (mb & ~erode(mb, 1))) & (face > 0.6))
    if len(pts) > 400:
        pts = pts[rng.choice(len(pts), 400, replace=False)]
    widths, rel, hard, peaks = [], [], [], []
    for y, x in pts:
        ny, nx = iny[y, x], inx[y, x]
        steps = np.arange(0, 400, 1.0)
        ms = sample(m, x + steps * nx, y + steps * ny)
        out = np.nonzero(ms[3:] < 0.5)[0]
        chord = (out[0] + 3) if out.size else 400
        D = int(min(120, max(chord, 6)))
        dd = np.arange(2, D, 1.0)
        prof = sample(ratio, x + dd * nx, y + dd * ny)
        if prof.size < 6:
            continue
        top = int(np.argmax(prof[:max(3, len(prof) // 2)]))
        pk = prof[top]
        if pk - med < 0.2 * med:
            continue
        pn = (prof - med) / (pk - med)
        below = np.nonzero(pn[top:] < 0.5)[0]
        if not below.size:
            continue
        hw = float(top + below[0])
        widths.append(hw)
        peaks.append(pk / max(med, 1e-4))
        rel.append(hw / max(chord / 2.0, 1.0))
        seg = pn[top:min(len(pn), top + below[0] + 6)]
        hard.append(float(np.max(seg[:-1] - seg[1:])) if seg.size > 1 else 1.0)
    if not widths:
        return None
    return {"points": len(widths), "halfWidthPx": r3(np.median(widths)), "widthOverRadius": r3(np.median(rel)),
            "innerHardness": r3(np.median(hard)), "peakOverCore": r3(np.median(peaks))}


def srgb_lin(a):
    return np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4)


def chroma_clusters(img, k=5):
    """k-means on chromaticity plus half the luma: one label per material (seeded, repeatable)."""
    c = np.c_[img / np.maximum(img.sum(1, keepdims=True), 1e-4), 0.5 * luma(img)[:, None]]
    cen = c[np.random.default_rng(0).choice(len(c), k, replace=False)]
    for _ in range(20):
        lab = np.argmin(((c[:, None] - cen[None]) ** 2).sum(-1), 1)
        cen = np.array([c[lab == j].mean(0) if (lab == j).any() else cen[j] for j in range(k)])
    return lab


def footprint(m):
    """Resting columns: lowest matte row within 5 % of the element height of its lowest row (middle 80 % of width)."""
    ys, xs = np.nonzero(m)
    top, bot, x0, x1 = ys.min(), ys.max(), xs.min(), xs.max()
    mg = (x1 - x0) // 10
    pts = []
    for x in range(x0 + mg, x1 - mg + 1):
        col = np.nonzero(m[:, x])[0]
        if col.size and col.max() >= bot - 0.05 * (bot - top):
            pts.append((col.max(), x))
    return np.array(pts, float), (top, bot, x0, x1)


def _pts_mask(pts, H, W):
    mk = np.zeros((H, W), bool)
    mk[pts[:, 0].astype(int).clip(0, H - 1), pts[:, 1].astype(int).clip(0, W - 1)] = True
    return mk


def _matte_of(view):
    """The script's matte_of: the alpha when it is not all opaque, else the red channel."""
    if view.shape[2] == 4:
        a = view[..., 3]
        if a.min() < 0.999:
            return a
    return view[..., 0]


# ---------------------------------------------------------------- inputs

def _views(views):
    if not isinstance(views, dict):
        raise GateError("InvalidParameter", "views must be a dict of arrays")
    for k in ("composite", "plate", "element"):
        if views.get(k) is None:
            raise GateError("InvalidParameter", "the %s view is required" % k)
    out, size = {}, None
    for k in ("composite", "plate", "element", "shadow", "neutral"):
        v = views.get(k)
        if v is None:
            continue
        v = np.asarray(v)
        if v.ndim != 3 or v.shape[2] not in (3, 4) or v.shape[0] < 1 or v.shape[1] < 1:
            raise GateError("InvalidParameter", "the %s view must be H x W x 4 (or 3)" % k)
        if v.shape[0] < 2 or v.shape[1] < 2:
            # the gates that read gradients (light, rim, finish) need two pixels along each side
            raise GateError("InvalidParameter", "the %s view must be at least 2 x 2 pixels" % k)
        if size is None:
            size = v.shape[:2]
        elif v.shape[:2] != size:
            raise GateError("SizeMismatch", "the %s view is %d x %d, the composite is %d x %d"
                            % (k, v.shape[1], v.shape[0], size[1], size[0]))
        v = v.astype(np.float32, copy=False)
        if not np.isfinite(v).all():
            raise GateError("InvalidParameter", "the %s view holds values that are not finite" % k)
        out[k] = v
    return out


def _number(name, v):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise GateError("InvalidParameter", "%s must be a finite number" % name)
    return float(v)


def _box(name, v, H, W):
    if v is None:
        return None
    if not isinstance(v, (list, tuple)) or len(v) != 4:
        raise GateError("InvalidParameter", "%s must be [x, y, w, h]" % name)
    x, y, w, h = [int(_number(name, e)) for e in v]
    # a box that holds no plate pixel would give a mean of nothing (NaN in the script)
    if w < 1 or h < 1 or x < 0 or y < 0 or x >= W or y >= H:
        raise GateError("InvalidParameter", "%s holds no pixel of the plate (%d x %d)" % (name, W, H))
    return [x, y, w, h]


def _names(name, v):
    if not isinstance(v, (list, tuple)):
        raise GateError("InvalidParameter", "%s must be a list of gate names" % name)
    unknown = sorted({str(n) for n in v} - set(GATES))
    if unknown:
        raise GateError("InvalidParameter", "%s takes gate names from %s; got %s" % (name, ", ".join(GATES), ", ".join(unknown)))
    return list(v)


def _opts(opts, H, W):
    opts = dict(opts or {})
    o = {}
    sun = opts.get("sun_px")
    if sun is not None:
        if not isinstance(sun, (list, tuple)) or len(sun) != 2:
            raise GateError("InvalidParameter", "sun_px must be [x, y]")
        sun = [_number("sun_px", e) for e in sun]
    o["sun"] = sun
    o["plate_shadow"] = _box("plate_shadow", opts.get("plate_shadow"), H, W)
    o["plate_lit"] = _box("plate_lit", opts.get("plate_lit"), H, W)
    pl = opts.get("plate_length")
    o["plate_length"] = _number("plate_length", pl) if pl is not None else None
    if o["plate_length"] is not None and o["plate_length"] <= 0:
        o["plate_length"] = None          # the script divides by it: 0 is no expected length
    light = opts.get("light") or "back"
    if light not in LIGHTS:
        raise GateError("InvalidParameter", "light must be back, side or front")
    o["light"] = light
    o["rendered"] = bool(opts.get("rendered"))
    ns = opts.get("no_shadow")
    if ns is not None and not isinstance(ns, str):
        raise GateError("InvalidParameter", "no_shadow must be a reason (a string)")
    o["no_shadow"] = ns.strip() if ns and ns.strip() else None
    only = opts.get("only")
    if only is not None:
        only = set(_names("only", only))
        if not only:
            raise GateError("InvalidParameter", "only takes at least one gate name")
    o["only"] = only
    forced = {}
    for e in opts.get("skip") or []:
        if not isinstance(e, dict) or "name" not in e:
            raise GateError("InvalidParameter", "skip takes {name, reason} entries")
        _names("skip", [e["name"]])
        forced.setdefault(e["name"], str(e.get("reason") or "skipped by the caller"))
    o["skip"] = forced
    return o


def _check(cancelled):
    if cancelled is not None and cancelled():
        raise TimeoutError("the gates were cancelled")


# ---------------------------------------------------------------- the gates

def _measure(v, a, cancelled):
    """The script's run(), on arrays: returns the gate dict in the script's own shape (value, limit, pass, extras;
    skipped; na)."""
    comp = v["composite"][..., :3]
    plate = v["plate"][..., :3]
    elem = v["element"][..., :3]
    neutral = v["neutral"][..., :3] if "neutral" in v else None
    m = _matte_of(v["element"])
    H, W = comp.shape[:2]
    only = a["only"]
    g = {}
    mb = m > 0.5
    if mb.sum() < MIN_PX:
        reason = "the element's matte holds fewer than %d px over 0.5: no element to measure" % MIN_PX
        return {k: _skip(reason) for k in (GATES if only is None else only)}
    ys, xs = np.nonzero(mb)
    cy, cx = ys.mean(), xs.mean()
    ext = max(ys.max() - ys.min(), xs.max() - xs.min()) + 1
    core = erode(m > 0.98, max(2, int(0.03 * ext)))

    # source direction on screen: given, else the centroid of the plate's brightest 0.5 %
    if a["sun"]:
        sx, sy = a["sun"]
    else:
        lp = luma(plate)
        t = np.quantile(lp, 0.995)
        yy, xx = np.nonzero(lp >= t)
        sx, sy = xx.mean(), yy.mean()
    d = np.array([sx - cx, sy - cy])
    d = d / (np.linalg.norm(d) + 1e-9)

    # 1, 2, 3: light direction, shade side and rim, from the ratio as lit / neutral
    if only is None or only & {"light", "shade", "rim"}:
        _check(cancelled)
        if neutral is None:
            g["light"] = g["shade"] = g["rim"] = _skip("needs the neutral view (the element under flat white light)")
        elif (core & (luma(neutral) > 0.03)).sum() < MIN_PX:
            g["light"] = g["shade"] = g["rim"] = _skip("the matte core (opaque, eroded) holds too few lit pixels to measure")
        else:
            le, ln = luma(elem), luma(neutral)
            ok = core & (ln > 0.03)
            ratio = np.where(ok, le / np.maximum(ln, 1e-4), 0)
            yy, xx = np.nonzero(ok)
            rv = ratio[ok]
            A = np.c_[xx - cx, yy - cy, np.ones_like(xx, float)]
            coef = np.linalg.lstsq(A, rv, rcond=None)[0]
            gv = coef[:2]
            proj = (xx - cx) * d[0] + (yy - cy) * d[1]
            span = proj.max() - proj.min()
            strength = np.linalg.norm(gv) * span / max(rv.mean(), 1e-4)
            ang = math.degrees(math.acos(np.clip(np.dot(gv / (np.linalg.norm(gv) + 1e-12), d), -1, 1)))
            g["light"] = _gate(ang, LIMITS["lightAngle"], ang <= LIMITS["lightAngle"] and strength >= LIMITS["lightStrength"],
                               strength=r3(strength), mode="angle")
            facing, away = rv[proj > proj.max() - span / 3], rv[proj < proj.min() + span / 3]
            # rim: the opaque edge band facing the source, against the core (albedo divided out)
            op = m > 0.98
            bw = max(3, int(0.015 * ext))
            band = op & ~erode(op, bw) & (ln > 0.03)
            mgy, mgx = np.gradient(blur(m, 2))
            outn = -(mgx * d[0] + mgy * d[1]) / (np.hypot(mgx, mgy) + 1e-9)
            rat_all = le / np.maximum(ln, 1e-4)
            med = np.median(rv)
            sh = away.mean() / max(facing.mean(), 1e-4) if facing.size and away.size else None
            g["shade"] = _gate(sh, LIMITS["shade"], sh is not None and sh <= LIMITS["shade"])
            _check(cancelled)
            rp = rim_profile(m, np.where(op & (ln > 0.03), rat_all, med), d, med, np.random.default_rng(1))
            if rp is None:
                g["rim"] = _gate(None, LIMITS["rim"], False, empty=True)
            else:
                okr = (rp["peakOverCore"] >= LIMITS["rim"] and rp["widthOverRadius"] >= LIMITS["rimWidth"]
                       and rp["innerHardness"] <= LIMITS["rimHard"])
                g["rim"] = _gate(rp["peakOverCore"], LIMITS["rim"], okr, widthOverRadius=rp["widthOverRadius"],
                                 innerHardness=rp["innerHardness"])
            if a["light"] == "back":
                _check(cancelled)
                # back light: the gradient lies between the source's screen direction and straight up (sun crescent
                # plus sky on the top), and the silhouette's center is no brighter than its edge facing the source
                gn = gv / (np.linalg.norm(gv) + 1e-12)
                sa = math.degrees(math.atan2(d[0] * gn[1] - d[1] * gn[0], d @ gn))          # source to gradient
                su = math.degrees(math.atan2(-d[0], -d[1]))                                  # source to screen up
                if sa * su >= 0 and abs(sa) <= abs(su):
                    beyond = 0.0
                elif sa * su >= 0:
                    beyond = abs(sa) - abs(su)
                else:
                    beyond = abs(sa)
                dist = np.zeros(m.shape, np.float32)
                cur, k9, step = op.copy(), 0, max(1, int(ext / 200))
                stalled = False
                while cur.any():
                    dist[cur] = k9
                    nxt = erode(cur, step)
                    # erode() pads with the edge: a matte that fills the frame never shrinks
                    if nxt.sum() == cur.sum():
                        stalled = True
                        break
                    cur = nxt
                    k9 += step
                inner = op & (dist >= 0.6 * dist.max()) & (ln > 0.03)
                fe = band & (outn > 0.5)
                face = (float(np.median(rat_all[inner]) / max(np.median(rat_all[fe]), 1e-4))
                        if inner.sum() > 20 and fe.sum() > 20 and not stalled else None)
                # side: the edge on the far side over the edge on the source's side, read only for a source clearly left or right
                ox = -mgx / (np.hypot(mgx, mgy) + 1e-9) * np.sign(d[0])
                ss, os_ = band & (ox > 0.5), band & (ox < -0.5)
                side = (float(np.median(rat_all[os_]) / max(np.median(rat_all[ss]), 1e-4))
                        if abs(d[0]) >= 0.5 and ss.sum() > 20 and os_.sum() > 20 else None)
                weak = strength < LIMITS["lightStrength"]
                side_ok = side is None or side <= LIMITS["sideOverSun"]
                dir_ok = beyond <= LIMITS["backSector"] or (weak and a["rendered"])
                face_ok = face is None or face <= LIMITS["faceOverEdge"]
                str_ok = not weak or a["rendered"]
                g["light"] = _gate(r3(beyond), LIMITS["backSector"], dir_ok and face_ok and side_ok and str_ok, mode="back",
                                   strength=r3(strength), faceOverEdge=r3(face), farSideOverSourceSide=r3(side))
                if stalled:
                    g["light"] = _skip("the opaque matte fills the frame: no edge to read the center against")
                if a["rendered"]:
                    g["shade"]["pass"] = None
                    g["shade"]["na"] = "rendered back light: shade read, not gated (the sun reaches only the edge)"
            if a["light"] == "front":
                st = np.linalg.norm(gv) * span / max(rv.mean(), 1e-4)
                g["light"] = _gate(st, LIMITS["lightStrength"], st < LIMITS["lightStrength"], mode="front")
                g["shade"] = {"pass": None, "na": "front light"}
                g["rim"] = {"pass": None, "na": "front light"}
            if a["rendered"] and a["light"] != "front":
                # the script's --comp-rim is not a tool option: a rendered rim is read, never gated
                g["rim"]["pass"] = None
                g["rim"]["na"] = "rendered: rim read, not gated"
            elif a["light"] == "side":
                g["rim"]["pass"] = None
                g["rim"]["na"] = "side light: rim reported, gated only for back light"

    # shadow matte: given, else derived from the darkening of the plate outside the element
    _check(cancelled)
    s = None
    if "shadow" in v:
        s = _matte_of(v["shadow"])
    else:
        rr = luma(comp) / np.maximum(luma(plate), 1e-3)
        s = np.clip(1 - rr, 0, 1) * (~dilate(mb, 2))
        s[s < 0.03] = 0
    sn = None
    if s is not None and (s > 0).sum() > 50:
        pk = np.quantile(s[s > 0], 0.99)
        sn = np.clip(s / max(pk, 1e-4), 0, 1) * (~dilate(mb, 1))
    fp, (top, bot, x0, x1) = footprint(mb)
    objh = float(bot - top + 1)
    elem_w = float(x1 - x0 + 1)
    # a leaning element whose lowest point sits in the outer tenths of its width has no resting column: the shadow has
    # no start to measure from, so the gates that need one (length, softness, contact) say so and are skipped
    nofoot = sn is not None and fp.size == 0
    u = None
    if sn is not None and not nofoot:
        sy_, sx_ = np.nonzero(sn > 0.25)
        wts = sn[sy_, sx_]
        fc = fp.mean(0)
        # no pixel over 0.25 (a shadow wholly under the element) gives NaN here: length and contact read u only through
        # such pixels, so it is never used then
        with np.errstate(invalid="ignore", divide="ignore"):
            u = np.array([(sx_ * wts).sum() / wts.sum() - fc[1], (sy_ * wts).sum() / wts.sum() - fc[0]])
            u = u / (np.linalg.norm(u) + 1e-9)

    # 4, 5: density and hue
    if only is None or "density" in only or "hue" in only:
        sc = None
        if sn is not None:
            sc = sn > 0.8
            if sc.sum() < 20:
                sc = sn > 0.5
        if sn is None or not (a["plate_shadow"] and a["plate_lit"]):
            g["density"] = g["hue"] = _skip("needs a shadow (given or derived) and the plate_shadow and plate_lit boxes")
        elif not sc.any():
            # a shadow that lies wholly under the element leaves no core outside it: no density or hue to read
            g["density"] = g["hue"] = _skip("the shadow has no core outside the element")
        else:
            lc, lpl = luma(comp)[sc], luma(plate)[sc]
            dens = np.median(lc / np.maximum(lpl, 1e-3))
            ps, pl = _boxmean(plate, a["plate_shadow"]), _boxmean(plate, a["plate_lit"])
            pdens = luma(ps[None, None])[0, 0] / max(luma(pl[None, None])[0, 0], 1e-4)
            g["density"] = _gate(abs(dens - pdens), LIMITS["density"], abs(dens - pdens) <= LIMITS["density"],
                                 cast=r3(dens), plate=r3(pdens))
            cc, pc = comp[sc].mean(0), plate[sc].mean(0)
            cast_shift = (cc[2] / max(cc[0], 1e-4)) / (pc[2] / max(pc[0], 1e-4))
            plate_shift = (ps[2] / max(ps[0], 1e-4)) / (pl[2] / max(pl[0], 1e-4))
            if not (math.isfinite(cast_shift) and math.isfinite(plate_shift) and cast_shift > 0 and plate_shift > 0):
                # a pure black shadow core, or a plate box with no blue or no red, has no blue to red ratio to compare
                g["hue"] = _skip("the shadow core or a plate box has no colour to compare")
            else:
                hg = abs(math.log(cast_shift / plate_shift))
                g["hue"] = _gate(hg, LIMITS["hue"], hg <= LIMITS["hue"], cast=r3(cast_shift), plate=r3(plate_shift))

    # 6, 7: length and softness
    lengthinfo = None
    sy_ = sx_ = None
    if sn is not None and u is not None:
        sy_, sx_ = np.nonzero(sn > 0.25)
    # a shadow view with no pixel above a quarter of its peak has no length to read: the gates below say so and are skipped
    if sy_ is not None and sy_.size > 0:
        start = (fp[:, 1] * u[0] + fp[:, 0] * u[1]).mean()
        projs = sx_ * u[0] + sy_ * u[1]
        L = projs.max() - start
        edge = sn > 0.25
        clipped = bool(edge[:2].any() or edge[-2:].any() or edge[:, :2].any() or edge[:, -2:].any())
        lengthinfo = (start, L, clipped)
    if only is None or "length" in only:
        if lengthinfo is None or not a["plate_length"]:
            g["length"] = _skip(NO_FOOT if nofoot else "needs a shadow and plate_length")
        else:
            start, L, clipped = lengthinfo
            ratio = L / objh
            exp = a["plate_length"]
            if clipped:
                fc = fp.mean(0)
                tip = (fc[1] + u[0] * exp * objh, fc[0] + u[1] * exp * objh)
                tip_out = not (0 <= tip[0] < W and 0 <= tip[1] < H)
                ok = ratio >= exp * (1 - LIMITS["lengthTol"]) or tip_out
                g["length"] = _gate(ratio, exp, ok, clipped=True, tipOutside=tip_out)
            else:
                ok = abs(ratio / exp - 1) <= LIMITS["lengthTol"]
                g["length"] = _gate(ratio, exp, ok, clipped=False)
    if only is None or "softness" in only:
        _check(cancelled)
        if lengthinfo is None:
            g["softness"] = _skip(NO_FOOT if nofoot else "needs a shadow (the shadow view, or one derived from the plate)")
        else:
            start, L, clipped = lengthinfo
            yy, xx = np.mgrid[0:H, 0:W]
            pr = (xx * u[0] + yy * u[1] - start) / max(L, 1)
            hard = sn > 0.5
            bnd = hard & ~erode(hard, 1)
            band = (sn > 0.15) & (sn < 0.85)
            wd = []
            for lo, hi in ((0.0, 0.33), (0.67, 1.01)):
                z = (pr >= lo) & (pr < hi)
                nb = (bnd & z).sum()
                wd.append(band[z].sum() / nb if nb > 10 else None)
            ok = None not in wd and wd[1] / max(wd[0], 1e-3) >= LIMITS["softness"]
            g["softness"] = _gate(wd[1] / max(wd[0], 1e-3) if None not in wd else None, LIMITS["softness"], ok,
                                  near=r3(wd[0]), far=r3(wd[1]), clipped=clipped)

    # 8: contact
    if only is None or "contact" in only:
        _check(cancelled)
        if sn is None or u is None:
            g["contact"] = _skip(NO_FOOT if nofoot else "needs a shadow (the shadow view, or one derived from the plate)")
        else:
            sfull = np.clip(s / max(np.quantile(s[s > 0], 0.99), 1e-4), 0, 1)
            gaps, sampled = [], fp[::2]
            for yb, x in sampled:
                yb, x = int(yb), int(x)
                col = np.nonzero(sfull[max(yb - 3, 0):, x] > 0.5)[0]
                if col.size:
                    gaps.append(col[0] - min(3, yb))
            gap = max(gaps) if gaps else None
            # a resting column with no shadow below it has no contact: count it against the coverage
            cover = len(gaps) / max(len(sampled), 1)
            near = (sn > 0.25) & dilate(np.zeros_like(mb) | _pts_mask(fp, H, W), max(4, int(0.12 * objh)))
            ny, nx = np.nonzero(near)
            back = -u
            over = ((nx * back[0] + ny * back[1]).max() - (fp[:, 1] * back[0] + fp[:, 0] * back[1]).max()) if nx.size else 0.0
            over = max(over, 0.0) / elem_w
            ok = (gap is not None and gap <= LIMITS["gap"] and over <= LIMITS["overhang"]
                  and cover >= LIMITS["contactCoverage"])
            g["contact"] = _gate(gap, LIMITS["gap"], ok, overhang=r3(over), coverage=r3(cover))

    # 9: blacks and edges
    rows = np.zeros_like(mb)
    rows[top:bot + 1] = True
    rows &= ~dilate(mb, 3)
    if sn is not None:
        rows &= ~(sn > 0.1)
    if (only is None or "finish" in only) and (core.sum() < MIN_PX or rows.sum() < MIN_PX):
        g["finish"] = _skip("needs a matte core and plate pixels beside the element in its rows (%d px each)" % MIN_PX)
    elif only is None or "finish" in only:
        _check(cancelled)
        ref = plate
        lc = luma(comp)
        eblack = np.quantile(lc[core], 0.01)
        pblack = np.quantile(luma(ref)[rows], 0.002)
        # element edge: profiles across the matte boundary in the composite
        mbl = blur(m, 1)
        gy, gx = np.gradient(mbl)
        bpts = np.argwhere((m > 0.3) & (m < 0.7) | (mb & ~erode(mb, 1)))
        rng = np.random.default_rng(0)
        if len(bpts) > 600:
            bpts = bpts[rng.choice(len(bpts), 600, replace=False)]
        nrm = np.array([(gy[y, x], gx[y, x]) for y, x in bpts])
        nn = np.linalg.norm(nrm, axis=1) + 1e-9
        keep = nn > 1e-3
        ew = edge_widths(lc, bpts[keep], -(nrm[keep] / nn[keep, None]))
        # plate: sharpest edges in a ring around the element (same depth)
        lr = luma(ref)
        ring = dilate(mb, max(8, int(0.25 * ext))) & ~dilate(mb, 6)
        if sn is not None:
            ring &= ~(sn > 0.1)
        py, px = np.gradient(lr)
        mag = np.hypot(px, py) * ring
        thr = np.quantile(mag[ring], 0.98) if ring.sum() > 100 else 0
        ppts = np.argwhere(mag >= max(thr, 1e-6))
        if len(ppts) > 600:
            ppts = ppts[rng.choice(len(ppts), 600, replace=False)]
        pn = np.array([(py[y, x], px[y, x]) for y, x in ppts]) if len(ppts) else np.zeros((0, 2))
        pw = edge_widths(lr, ppts, pn / (np.linalg.norm(pn, axis=1)[:, None] + 1e-9)) if len(ppts) else []
        e_med = float(np.median(ew)) if ew else None
        p_sharp = float(np.quantile(pw, 0.2)) if pw else None
        ok_b = eblack >= pblack - LIMITS["black"]
        ok_e = e_med is not None and p_sharp is not None and e_med >= LIMITS["edge"] * p_sharp
        fval, extra = eblack - pblack, {"rule": "plate rows"}
        gbox = a["plate_shadow"]
        if a["rendered"] and neutral is not None and gbox:
            # a render on the ground: its blacks follow its own darkest albedo in the plate's light, so a navy part
            # may sit below the ground's darkest pixel. Floor: below both the plate's black at the subject's distance
            # or closer (a band from just above the base to 0.3 of the element below it, with its occlusion shadows)
            # and that albedo in the shade light at an occlusion of 0.1: crushed. Ceiling, for a dark material:
            # above that albedo in full light plus the plate's near black (haze and ground): milky.
            band = np.zeros_like(mb)
            band[max(0, bot - int(0.1 * ext)):min(H, bot + int(0.3 * ext) + 1)] = True
            band &= ~dilate(mb, 3)
            if sn is not None:
                band &= ~(sn > 0.1)
            plin = srgb_lin(ref)
            bp = float(srgb_lin(np.array(np.quantile(luma(ref)[band], 0.002)))) if band.sum() > 50 else float(srgb_lin(np.array(pblack)))
            dk = core & (lc <= eblack + 1e-6)
            a1 = float(np.median(luma(srgb_lin(neutral[dk]))))
            es = float(luma(_boxmean(plin, gbox))) / GROUND_ALBEDO
            el = float(luma(_boxmean(plin, a["plate_lit"]))) / GROUND_ALBEDO if a["plate_lit"] else None

            def enc(x):
                return float(np.where(x <= 0.0031308, 12.92 * x, 1.055 * max(x, 0) ** (1 / 2.4) - 0.055))
            cl8 = luma(srgb_lin(comp[core]))
            nl8 = luma(srgb_lin(neutral[core]))
            lit_ok = nl8 >= 0.05
            # a ground box that reads pure black gives no shade light to divide by: the occlusion test is left out
            q_light = float(np.quantile(cl8[lit_ok] / nl8[lit_ok], 0.01)) / es if lit_ok.sum() > 50 and es > 0 else None
            clip = float((lc[core] <= 1.5 / 255).mean())
            floor = enc(bp)
            crushed = eblack < floor - LIMITS["black"] and (clip > LIMITS["clipShare"] or (q_light is not None and q_light < LIMITS["occFloor"]))
            ceil = enc(a1 * el + bp) if el is not None and a1 <= LIMITS["darkAlbedo"] else None
            ok_b = not crushed and (ceil is None or eblack <= ceil + LIMITS["black"])
            fval = eblack - floor
            extra = {"rule": "albedo (rendered)", "floor": r3(floor), "ceiling": r3(ceil)}
        g["finish"] = _gate(r3(fval), -LIMITS["black"], ok_b and ok_e, elemBlack=r3(eblack), plateBlack=r3(pblack),
                            blacksPass=bool(ok_b), elemEdgePx=r3(e_med), plateSharpEdgePx=r3(p_sharp), edgesPass=bool(ok_e), **extra)

    # 10: material, in linear light, on the composite inside the core
    if (only is None or "material" in only) and (neutral is None or core.sum() < MIN_PX):
        g["material"] = _skip("needs the neutral view and a matte core of %d px or more" % MIN_PX)
    elif only is None or "material" in only:
        _check(cancelled)
        cl, nl = srgb_lin(comp[core]), srgb_lin(neutral[core])
        yy9, xx9 = np.nonzero(core)
        if a["light"] != "front":
            pj = (xx9 - cx) * d[0] + (yy9 - cy) * d[1]
            shd = pj < pj.min() + (pj.max() - pj.min()) / 3
        else:
            shd = np.ones(len(xx9), bool)
        nlum = luma(nl)
        lab = chroma_clusters(neutral[core])
        mats = []
        for j in range(5):
            sel = (lab == j) & shd & (nlum > 0.02)
            if sel.sum() < max(100, 0.02 * shd.sum()):
                continue
            ech = []
            for ch in range(3):
                okc = sel & (nl[:, ch] > 0.02)
                ech.append(float(np.median(cl[okc, ch] / nl[okc, ch])) if okc.sum() > 100 else None)
            mats.append([r3(e) for e in ech])      # the script rounds each light before the spread
        spread = None
        for ch in range(3):
            vals = [mt[ch] for mt in mats if mt[ch] is not None]
            if len(vals) >= 2:
                sp = max(vals) / max(min(vals), 1e-4)
                spread = sp if spread is None else max(spread, sp)
        if spread is None:
            g["material"] = {"pass": None, "na": "one material on the shade side"}
        else:
            g["material"] = _gate(r3(spread), LIMITS["material"], spread <= LIMITS["material"], materials=len(mats))

    for k in (GATES if only is None else sorted(only)):
        if k not in g:
            g[k] = _skip("selected but not measured")
    if a["no_shadow"]:
        for k in NEEDS_SHADOW:
            if k in g:
                g[k] = {"pass": None, "na": a["no_shadow"]}
    return g


# ---------------------------------------------------------------- results

def _f(v):
    """JSON-safe number: a float rounded as the script rounds, None when not finite."""
    if v is None or isinstance(v, str):
        return v
    v = float(v)
    return round(v, 3) if math.isfinite(v) else None


def _yes(b):
    return "yes" if b else "no"


def _note(name, e):
    """One plain sentence: what was measured, with the readings that also decide the pass."""
    if name == "light":
        if e.get("mode") == "back":
            return ("Back light: degrees of the light gradient beyond the sector from the source to straight up; strength %s "
                    "(min 0.15), center over the edge facing the source %s (max 1.1), far side over source side %s (max 1.3)."
                    % (_f(e["strength"]), _f(e["faceOverEdge"]), _f(e["farSideOverSourceSide"])))
        if e.get("mode") == "front":
            return "Front light: strength of the side light the relight added, across the element."
        return ("Angle in degrees between the light gradient on the element (element over neutral) and the source direction; "
                "strength %s (min 0.15)." % _f(e["strength"]))
    if name == "shade":
        return "Light on the third of the element facing away from the source over the third facing it."
    if name == "rim":
        if e.get("empty"):
            return "No edge point facing the source carries light above the core."
        return ("Rim peak over the core, from the edge facing the source; half width over local radius %s (min 0.12), "
                "inner hardness %s (max 0.15)." % (_f(e["widthOverRadius"]), _f(e["innerHardness"])))
    if name == "density":
        return ("Gap between the cast shadow's density (composite over plate, %s) and the plate's own shadow (%s)."
                % (_f(e["cast"]), _f(e["plate"])))
    if name == "hue":
        return ("Absolute log gap between the cast shadow's blue-to-red shift (%s) and the plate shadow's (%s)."
                % (_f(e["cast"]), _f(e["plate"])))
    if name == "length":
        if e.get("clipped"):
            return ("Cast shadow length over element height against plate_length; the shadow leaves the frame, so the value "
                    "is a lower bound (expected tip outside the frame: %s)." % _yes(e["tipOutside"]))
        return "Cast shadow length over element height against plate_length, within 30 %."
    if name == "softness":
        return ("Shadow edge width in its far third over its near third (%s px near, %s px far)%s."
                % (_f(e["near"]), _f(e["far"]), ", far third read up to the frame edge" if e.get("clipped") else ""))
    if name == "contact":
        return ("Worst gap in px between the resting columns and the shadow; coverage %s (min 0.9), overhang against the "
                "shadow direction %s of the element width (max 0.04)." % (_f(e["coverage"]), _f(e["overhang"])))
    if name == "finish":
        if e.get("rule") == "albedo (rendered)":
            blacks = "element black %s against the rendered floor %s and ceiling %s" % (_f(e["elemBlack"]), _f(e["floor"]), _f(e["ceiling"]))
        else:
            blacks = "element black %s minus plate black %s" % (_f(e["elemBlack"]), _f(e["plateBlack"]))
        return ("Blacks: %s (pass %s); edges: element %s px against the plate's sharp edges %s px, min 0.8 times (pass %s)."
                % (blacks, _yes(e["blacksPass"]), _f(e["elemEdgePx"]), _f(e["plateSharpEdgePx"]), _yes(e["edgesPass"])))
    if name == "material":
        return ("Largest over smallest light (composite over neutral, linear, worst channel) across %d materials on the shade side."
                % e["materials"])
    return ""


def verdict_of(gates, skipped):
    """fail: a gate that ran failed. incomplete: none failed, and a gate that applies was not measured (skipped for a view
    that is missing, a capture that cannot support it, or a reading that could not be made), or no gate ran at all.
    pass: every gate that applies ran and passed. A gate the caller set aside as not applying ("not gated": no_shadow, a
    light the gate is not made for) does not make a frame incomplete; neither does a gate left out with `only`."""
    if any(not g["pass"] for g in gates):
        return "fail"
    if not gates or any(not str(x.get("reason", "")).startswith(NOT_GATED) for x in skipped):
        return "incomplete"
    return "pass"


def judge(views, opts=None, cancelled=None):
    """Run the gates on one frame. Returns {verdict (pass, fail or incomplete: verdict_of), gates: [{name, pass, value, limit,
    note}], skipped: [{name, reason}]}.

    Raises GateError (SizeMismatch, NeutralMissing, InvalidParameter), or TimeoutError when `cancelled()` turns true
    between gates. Keys of `opts` other than the tool's are ignored."""
    _check(cancelled)
    v = _views(views)
    H, W = v["composite"].shape[:2]
    a = _opts(opts, H, W)
    if "neutral" not in v and a["only"]:
        asked = sorted((a["only"] & set(NEEDS_NEUTRAL)) - set(a["skip"]))
        if asked:
            raise GateError("NeutralMissing", "only asks for %s, which need the neutral view" % ", ".join(asked))
    g = _measure(v, a, cancelled)
    gates, skipped = [], []
    for name in GATES:
        if name not in g:
            continue
        e = g[name]
        if name in a["skip"]:
            skipped.append({"name": name, "reason": a["skip"][name]})
        elif "skipped" in e:
            skipped.append({"name": name, "reason": e["skipped"]})
        elif "na" in e:
            # the script's "na": not gated for a stated reason, never counted as a failure
            reason = NOT_GATED + e["na"]
            if e.get("value") is not None:
                reason += " (read %s)" % _f(e["value"])
            skipped.append({"name": name, "reason": reason})
        else:
            gates.append({"name": name, "pass": bool(e["pass"]), "value": _f(e["value"]),
                          "limit": _f(e["limit"]), "note": _note(name, e)})
    return {"verdict": verdict_of(gates, skipped), "gates": gates, "skipped": skipped}
