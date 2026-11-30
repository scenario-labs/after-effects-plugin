// Live test helpers for After Effects 27.0 (ExtendScript, ES3). Test code: not part of the plugin, never shipped.
// Loaded by each test script with $.evalFile. Every script writes its answer as JSON to the file named in LIVE_OUT
// and catches its own errors, so that no alert opens in After Effects.
var LIVE = {};
LIVE.str = function (v) {
    var i, out, k, c, s;
    if (v === null || v === undefined) { return "null"; }
    if (typeof v === "number") { return isFinite(v) ? String(v) : "null"; }
    if (typeof v === "boolean") { return v ? "true" : "false"; }
    if (typeof v === "string") {
        out = "\"";
        for (i = 0; i < v.length; i++) {
            c = v.charCodeAt(i); s = v.charAt(i);
            if (s === "\"" || s === "\\") { out += "\\" + s; }
            else if (c < 32 || c > 126) { out += "\\u" + ("0000" + c.toString(16)).slice(-4); }
            else { out += s; }
        }
        return out + "\"";
    }
    if (v instanceof Array) {
        out = [];
        for (i = 0; i < v.length; i++) { out.push(LIVE.str(v[i])); }
        return "[" + out.join(",") + "]";
    }
    out = [];
    for (k in v) { if (v.hasOwnProperty(k)) { out.push(LIVE.str(String(k)) + ":" + LIVE.str(v[k])); } }
    return "{" + out.join(",") + "}";
};
LIVE.write = function (path, value) {
    var f = new File(path);
    f.encoding = "UTF-8";
    f.open("w");
    f.write(LIVE.str(value));
    f.close();
};
LIVE.tryGet = function (fn) { try { return fn(); } catch (e) { return "ERR " + String(e); } };
LIVE.val = function (p) {
    var v;
    try { v = p.value; } catch (e) { return "ERR"; }
    if (v instanceof Array) { return [].concat(v); }
    if (typeof v === "number" || typeof v === "string" || typeof v === "boolean") { return v; }
    return String(v);
};
// LIVE.params(g, depth): the values of a property group's properties by match name, groups inside it included (to
// depth 4), so that a changed effect parameter shows in a comparison of two dumps
LIVE.params = function (g, depth) {
    var o = {}, i, p, k;
    for (i = 1; i <= g.numProperties; i++) {
        p = g.property(i);
        k = o.hasOwnProperty(p.matchName) ? p.matchName + "#" + i : p.matchName;
        if (p.propertyType === PropertyType.PROPERTY) { o[k] = LIVE.val(p); }
        else if (depth < 4) { o[k] = LIVE.params(p, depth + 1); }
    }
    return o;
};
LIVE.layer = function (l) {
    var o = {}, t, names = [], params = [], i, fx, m;
    o.id = l.id; o.index = l.index; o.name = l.name; o.match = l.matchName;
    o.enabled = l.enabled; o.locked = l.locked; o.shy = l.shy; o.solo = LIVE.tryGet(function () { return l.solo; });
    o.selected = l.selected; o.comment = l.comment;
    o.inPoint = l.inPoint; o.outPoint = l.outPoint; o.startTime = l.startTime; o.stretch = l.stretch;
    o.parent = l.parent ? l.parent.id : null;
    o.source = LIVE.tryGet(function () { return l.source ? l.source.id : null; });
    o.guide = LIVE.tryGet(function () { return l.guideLayer; });
    o.threeD = LIVE.tryGet(function () { return l.threeDLayer; });
    o.adjustment = LIVE.tryGet(function () { return l.adjustmentLayer; });
    o.hasVideo = LIVE.tryGet(function () { return l.hasVideo; });
    o.hasAudio = LIVE.tryGet(function () { return l.hasAudio; });
    o.matte = LIVE.tryGet(function () { return l.trackMatteLayer ? l.trackMatteLayer.id : null; });
    o.lightType = LIVE.tryGet(function () { return l.lightType !== undefined ? String(l.lightType) : null; });
    t = LIVE.tryGet(function () { return l.property("ADBE Transform Group"); });
    if (t && typeof t !== "string") {
        o.anchor = LIVE.tryGet(function () { return LIVE.val(t.property("ADBE Anchor Point")); });
        o.position = LIVE.tryGet(function () { return LIVE.val(t.property("ADBE Position")); });
        o.scale = LIVE.tryGet(function () { return LIVE.val(t.property("ADBE Scale")); });
        o.rotation = LIVE.tryGet(function () { return LIVE.val(t.property("ADBE Rotate Z")); });
        o.rotateY = LIVE.tryGet(function () { return LIVE.val(t.property("ADBE Rotate Y")); });
        o.opacity = LIVE.tryGet(function () { return LIVE.val(t.property("ADBE Opacity")); });
        o.posKeys = LIVE.tryGet(function () { return t.property("ADBE Position").numKeys; });
        o.posExpr = LIVE.tryGet(function () { return t.property("ADBE Position").expression; });
    }
    fx = LIVE.tryGet(function () { return l.property("ADBE Effect Parade"); });
    if (fx && typeof fx !== "string") {
        for (i = 1; i <= fx.numProperties; i++) {
            names.push(fx.property(i).matchName);
            params.push(LIVE.tryGet((function (e) { return function () { return LIVE.params(e, 1); }; })(fx.property(i))));
        }
    }
    o.effects = names;
    o.effectParams = params;
    m = LIVE.tryGet(function () { return l.property("ADBE Mask Parade"); });
    o.masks = (m && typeof m !== "string") ? m.numProperties : 0;
    return o;
};
LIVE.item = function (it) {
    var o = {}, i, ls = [];
    o.id = it.id; o.name = it.name; o.type = it.typeName; o.comment = it.comment;
    o.folder = it.parentFolder ? it.parentFolder.id : null; o.selected = it.selected;
    if (it instanceof CompItem) {
        o.width = it.width; o.height = it.height; o.fps = it.frameRate; o.duration = it.duration;
        o.renderer = it.renderer; o.displayStartFrame = LIVE.tryGet(function () { return it.displayStartFrame; });
        o.time = it.time; o.workAreaStart = it.workAreaStart; o.workAreaDuration = it.workAreaDuration;
        o.bg = [].concat(it.bgColor);
        for (i = 1; i <= it.numLayers; i++) { ls.push(LIVE.layer(it.layer(i))); }
        o.layers = ls;
    } else if (it instanceof FootageItem) {
        o.width = it.width; o.height = it.height; o.duration = it.duration; o.fps = it.frameRate;
        o.file = LIVE.tryGet(function () { return it.file ? it.file.fsName : null; });
        o.placeholder = LIVE.tryGet(function () { return it.mainSource instanceof PlaceholderSource; });
        o.alphaMode = LIVE.tryGet(function () { return String(it.mainSource.alphaMode); });
        o.hasAlpha = LIVE.tryGet(function () { return it.mainSource.hasAlpha; });
        o.conformFps = LIVE.tryGet(function () { return it.mainSource.conformFrameRate; });
        o.usedIn = LIVE.tryGet(function () { return it.usedIn.length; });
    } else if (it instanceof FolderItem) {
        o.numItems = it.numItems;
    }
    return o;
};
LIVE.dump = function () {
    var p = app.project, o = {}, i, items = [], rq = [], r;
    o.file = p.file ? p.file.fsName : null;
    o.dirty = LIVE.tryGet(function () { return p.dirty; });
    o.bpc = p.bitsPerChannel; o.numItems = p.numItems;
    o.linear = LIVE.tryGet(function () { return p.linearizeWorkingSpace; });
    o.workingSpace = LIVE.tryGet(function () { return p.workingSpace; });
    o.active = (p.activeItem ? p.activeItem.id : null);
    for (i = 1; i <= p.numItems; i++) { items.push(LIVE.item(p.item(i))); }
    o.items = items;
    for (i = 1; i <= p.renderQueue.numItems; i++) {
        r = p.renderQueue.item(i);
        rq.push({ comp: r.comp.id, render: r.render, status: String(r.status) });
    }
    o.renderQueue = rq;
    return o;
};
