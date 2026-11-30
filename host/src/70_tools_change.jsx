    // ---- Tools that change the project (SPEC 3.2, 4) -------------------------------------------------------------------
    // Shared rules. Everything that can be refused is refused before ctx.begin(), so a refusal is "not_started". Inside the
    // group, each change to something that existed before the call is recorded with ctx.touch(kind, what, restore, still)
    // BEFORE the write it covers, so a write that fails half way is taken back like the others. A change of a kind Edit > Undo
    // takes back (an import, a layer add, a source swap, a property value, a comp made here) has no restore function: Undo is
    // its only way back, and still() is the look that says whether Undo took it. A comment and a renderer have both; an item or a layer the call
    // creates is recorded as soon as it exists, and the writes on it are not recorded, since they leave with it. The first
    // recorded change of each tool is of a kind measured undoable (an import, a layer add, a source swap, a property value),
    // except tag_layer, which only writes comments. A lock is put back by the tool itself on every path.
    (function () {
        var NAME = 256, R = SCN.core.RENDERER, FIT_MARK = "scenario fit comp for layer ";
        var MAP = [["asset_id", "assetId"], ["job_id", "jobId"], ["model_id", "modelId"], ["model_name", "modelName"], ["trained_model_ids", "trainedModelIds"],
            ["input_asset_ids", "inputAssetIds"], ["prompt", "prompt"], ["negative_prompt", "negativePrompt"], ["parameters", "parameters"],
            ["cu_quoted", "cuQuoted"], ["cu_charged", "cuCharged"], ["created_at", "createdAt"]];

        // ---- small helpers
        function tg(l) { return l.property("ADBE Transform Group"); }
        function r4(v) { return typeof v === "number" ? String(Math.round(v * 10000) / 10000) : String(v); }
        function vec(v) {
            var out = [], i;
            if (!(v instanceof Array)) { return r4(v); }
            for (i = 0; i < v.length; i++) { out.push(r4(v[i])); }
            return out.join(",");
        }
        function clean(s, n) { return SCN.cap(String(s).replace(/[\x00-\x1f\x7f]/g, " "), n); }
        function warn(out, code, message) { out.warnings.push({ code: code, message: message }); }
        // put(p, v, c): a property value at the comp's current time; a property with keys gets its key there
        function put(p, v, c) { if (p.numKeys > 0) { p.setValueAtTime(c.time, v); } else { p.setValue(v); } }
        function putPosition(l, v, c) {
            var t = tg(l), p = t.property("ADBE Position"), names = ["ADBE Position_0", "ADBE Position_1", "ADBE Position_2"], i, sep = false;
            try { sep = !!p.dimensionsSeparated; } catch (e) { sep = false; }
            if (!sep) { put(p, v, c); return; }
            for (i = 0; i < v.length; i++) { put(t.property(names[i]), v[i], c); }
        }
        // unlocked(l, fn): run fn with the layer unlocked, then lock it again; the lock is the tool's to put back, never Undo's
        function unlocked(l, fn) {
            var was = false;
            try { was = !!l.locked; } catch (e) { was = false; }
            if (!was) { return fn(); }
            // counted: a lock written off and on is a write the undo group may record, so the bridge names the step
            SCN.locks = (SCN.locks || 0) + 1;
            // the unlock is inside the guard: a write that lands and then raises is locked again too
            try { l.locked = false; return fn(); } finally { if (l.locked !== true) { l.locked = true; } }
        }
        function hasCamera(c) {
            var i, l;
            for (i = 1; i <= c.numLayers; i++) { l = c.layer(i); if (l instanceof CameraLayer && l.enabled) { return true; } }
            return false;
        }
        // needsSwitch(c): the Advanced 3D rule, the part that refuses. true when the comp has to be switched.
        function needsSwitch(c) {
            if (c.renderer === R.advanced) { return false; }
            if (SCN.core.deep3d(c) && !SCN.settings.get("agents_may_switch_renderer")) { SCN.fail("ClassicRenderer", SCN.msg.ClassicRenderer); }
            return true;
        }
        // switchRenderer(c, ctx, out): the part that changes. Edit > Undo takes a renderer switch back after a finished call (measured live, 2026-11-26); after a failed call it is not measured,
        // so the kind is not counted as undoable, and it has no restore function: a comp the call switched is never written
        // back to Classic by hand (a model in a Classic comp raises a dialog [measured], and a hand write after Undo would
        // leave Edit > Redo able to bring one back). When Undo does not take the switch back, it stays and the answer says so.
        function switchRenderer(c, ctx, out) {
            var had = SCN.core.deep3d(c), was = c.renderer, cid = c.id;
            ctx.touch("renderer", "comp " + SCN.name(c.name) + " is now on the Advanced 3D renderer", null,
                function () { var cc = SCN.core.itemById(cid); return cc instanceof CompItem && cc.renderer !== was; });
            c.renderer = R.advanced;
            out.renderer_switched = true;
            out.changes.push("Comp " + SCN.name(c.name) + " was switched to the Advanced 3D renderer, which a model and a layer-sourced environment light need." +
                (had ? " Its 3D layers, cameras and lights may render differently, and layer motion blur is not available there." : ""));
        }

        // ---- tags from what an agent gave
        // links(v): no link and no local path in a tag (SPEC 7): such strings are dropped at any depth of parameters
        function links(v, flag, depth) {
            var out, k, i, x;
            depth = depth || 0;
            if (typeof v === "string") {
                if (v.indexOf("://") >= 0 || /^(\/|~\/|[A-Za-z]:[\\\/]|\\\\)/.test(v)) { flag.removed = true; return undefined; }
                return v;
            }
            if (v === null || typeof v !== "object") { return v; }
            if (depth > 8) { flag.removed = true; return undefined; }
            if (v instanceof Array) {
                out = [];
                for (i = 0; i < v.length; i++) { x = links(v[i], flag, depth + 1); if (x !== undefined) { out.push(x); } }
                return out;
            }
            out = {};
            for (k in v) { if (SCN.own(v, k)) { x = links(v[k], flag, depth + 1); if (x !== undefined) { out[k] = x; } } }
            return out;
        }
        function tagFrom(p, kind, origin, out) {
            var t = { schema: "1" }, i, flag = { removed: false };
            if (!SCN.plain(p) || (!SCN.has(p, "asset_id") && !SCN.has(p, "job_id"))) { SCN.fail("InvalidParameter", "provenance needs asset_id or job_id."); }
            for (i = 0; i < MAP.length; i++) { if (SCN.has(p, MAP[i][0])) { t[MAP[i][1]] = p[MAP[i][0]]; } }
            if (SCN.own(t, "parameters")) { t.parameters = links(t.parameters, flag, 0); }
            if (kind) { t.kind = kind; }
            t.origin = SCN.cap(origin, 64);
            t.pluginVersion = SCN.version;
            if (flag.removed) { warn(out, "tag_values_removed", "Links and file paths in provenance.parameters were left out of the tag."); }
            return t;
        }
        function tagOpts() { return { leave_prompts: SCN.settings.get("leave_prompts"), leave_prices: SCN.settings.get("leave_prices") }; }
        // shown(tag): the tag as a result carries it: capped, without the prompts (the agent has them)
        function shown(tag) {
            var t = SCN.tags.capped(tag, { truncated: false });
            delete t.prompt; delete t.negativePrompt;
            return t;
        }
        function composeFor(comment, tag, out) {
            var r = SCN.tags.compose(comment, tag, tagOpts());
            if (r.prompt_cut) { warn(out, "prompt_cut", "The prompt was cut so the tag fits the comment (4,000 characters)."); }
            return r;
        }
        // gone(id), layerGone(c, id): the look Edit > Undo is followed by: true while the item or the layer is still in the project
        // Each look reads through objects looked up again by id: an object held from before Edit > Undo can be invalid after it.
        function gone(id) { return function () { return SCN.core.itemById(id) !== null; }; }
        function layerGone(c, id) {
            var cid = c.id;
            return function () { var cc = SCN.core.itemById(cid); return cc instanceof CompItem && SCN.core.layerIn(cc, id) !== null; };
        }
        // fresh(cid, lid): the layer, looked up again; it raises when the layer cannot be found, which a look counts as "still there"
        function fresh(cid, lid) {
            var cc = SCN.core.itemById(cid), x = cc instanceof CompItem ? SCN.core.layerIn(cc, lid) : null;
            if (!x) { SCN.fail("Internal", "The layer could not be found again."); }
            return x;
        }
        function footageItem(id) {
            var it = SCN.core.itemById(id);
            if (!it || it instanceof CompItem || it instanceof FolderItem) { SCN.fail("ItemNotFound", "No footage item has id " + id + " (a comp or a folder is not one)."); }
            return it;
        }
        // binFor(name, ctx): the project folder for what the tool adds. Made first when it is missing, so that taking the call
        // back by hand removes it last, once it is empty.
        function binFor(name, ctx) {
            var found = SCN.core.items(function (it) { return it instanceof FolderItem && it.name === name && it.parentFolder === app.project.rootFolder; }), f;
            if (found.length) { return found[0]; }
            f = app.project.items.addFolder(name);
            ctx.touch("item_add", "the project folder " + SCN.name(name), null, gone(f.id));
            return f;
        }
        function base(c) { return { comp_id: c ? c.id : null, layer_ids: [], names: [], item_ids: [], files_written: [], changes: [], warnings: [] }; }

        // ---- tag_layer
        SCN.tools.tag_layer = function (args, ctx) {
            var c = null, l = null, it = null, out = base(null), tag, forLayer = null, forItem = null, same = true, oldL, oldI;
            if (SCN.has(args, "layer_id") || SCN.has(args, "layer_name")) { c = SCN.core.findComp(args); l = SCN.core.findLayer(c, args); out.comp_id = c.id; }
            else if (SCN.has(args, "comp_id") || SCN.has(args, "comp_name")) { SCN.fail("InvalidParameter", "comp_id and comp_name go with a layer."); }
            if (SCN.has(args, "item_id")) { it = footageItem(args.item_id); }
            if (!l && !it) { SCN.fail("InvalidParameter", "Give a layer (layer_id or layer_name), an item_id, or both."); }
            tag = tagFrom(args.provenance, SCN.has(args, "kind") ? args.kind : null, ctx.origin, out);
            // both comments are composed before anything is written: both are written or neither
            if (l) { oldL = String(l.comment); forLayer = composeFor(oldL, tag, out); if (forLayer.comment !== oldL) { same = false; } }
            if (it) { oldI = String(it.comment); forItem = composeFor(oldI, tag, out); if (forItem.comment !== oldI) { same = false; } }
            out.tag = shown((forLayer || forItem).tag);
            if (l) { out.layer_ids.push(l.id); out.names.push(SCN.cap(l.name, NAME)); }
            if (it) { out.tagged_item_id = it.id; }
            if (same) { return out; }
            ctx.begin("Tag layer");
            if (l && forLayer.comment !== oldL) {
                ctx.touch("comment", "the comment of layer " + SCN.name(l.name), function () { unlocked(l, function () { if (String(l.comment) !== oldL) { l.comment = oldL; } }); },
                    function () { return String(fresh(c.id, l.id).comment) !== oldL; });
                unlocked(l, function () { l.comment = forLayer.comment; });
            }
            ctx.fault("layer");
            if (it && forItem.comment !== oldI) {
                ctx.touch("comment", "the comment of item " + SCN.name(it.name), function () { if (String(it.comment) !== oldI) { it.comment = oldI; } },
                    function () { return String(SCN.core.itemById(it.id).comment) !== oldI; });
                it.comment = forItem.comment;
            }
            ctx.fault("item");
            return out;
        };

        // ---- import_result
        // importOne(f, sequence, ctx): one import. An item is recorded as soon as it exists; an import that raises, or returns
        // nothing, after it added items is looked for in the project (ids that were not there before), so the call takes
        // those items back too.
        function importOne(f, sequence, ctx) {
            var io, it = null, p = app.project, had = {}, n0 = p.numItems, i, why = null;
            function record(x) { ctx.touch("import", "the imported item " + SCN.name(x.name), null, gone(x.id)); }
            for (i = 1; i <= n0; i++) { had[p.item(i).id] = true; }
            try {
                io = new ImportOptions(f);
                if (sequence) { io.sequence = true; io.forceAlphabetical = true; }
                it = p.importFile(io);
            } catch (e) { it = null; why = "After Effects could not load the file: " + clean(SCN.noPaths(e && e.message !== undefined ? e.message : e), 200); }
            if (!it) {
                if (p.numItems > n0) { for (i = 1; i <= p.numItems; i++) { if (!had[p.item(i).id]) { record(p.item(i)); } } }
                SCN.fail("ImportFailed", why || "After Effects imported nothing from the file.");
            }
            record(it);
            return it;
        }
        function num(x, k) { var v = null; try { v = x[k]; } catch (e) { v = null; } return typeof v === "number" && isFinite(v) ? v : null; }
        function itemRow(it) {
            var d = { id: it.id, name: SCN.cap(it.name, NAME), width: num(it, "width"), height: num(it, "height"), duration: num(it, "duration"),
                fps: num(it, "frameRate"), native_fps: null, has_alpha: null, alpha_mode: null, is_still: null }, s;
            try {
                s = it.mainSource;
                d.is_still = !!s.isStill; d.has_alpha = !!s.hasAlpha; d.native_fps = num(s, "nativeFrameRate");
                d.alpha_mode = s.alphaMode === AlphaMode.STRAIGHT ? "straight" : (s.alphaMode === AlphaMode.PREMULTIPLIED ? "premultiplied" : "ignore");
            } catch (e) {}
            return d;
        }
        function isStill(it) { var s = false; try { s = !!it.mainSource.isStill; } catch (e) { s = false; } return s; }
        // footprint(l, c): the model's front footprint at scale 100; it ignores rotation and scale [measured]
        function footprint(l, c) {
            var r = null;
            try { r = l.sourceRectAtTime(c.time, false); } catch (e) { r = null; }
            if (!r || !(r.width > 0) || !(r.height > 0)) { SCN.fail("EmptyFootprint", "The model of layer " + SCN.name(l.name) + " has no measurable footprint in this comp."); }
            return r;
        }
        // fitValues(l, c, o): anchor at the bottom center of the footprint, scale to a fraction of the frame height, stand on floor_y
        function fitValues(l, c, o) {
            var r = footprint(l, c), h = c.height * (SCN.has(o, "height_fraction") ? o.height_fraction : 0.5), s = h / r.height * 100;
            return { anchor: [r.left + r.width / 2, r.top + r.height, 0], scale: s,
                position: [SCN.has(o, "x") ? o.x : c.width / 2, SCN.has(o, "floor_y") ? o.floor_y : c.height * 0.75, SCN.has(o, "z") ? o.z : 0],
                rotate_y: SCN.has(o, "rotate_y") ? o.rotate_y : null, width_px: r.width * s / 100, height_px: h };
        }
        function applyFit(l, c, v, dx, dy, mid) {
            var t = tg(l);
            put(t.property("ADBE Anchor Point"), v.anchor, c);
            if (mid) { mid(); }
            put(t.property("ADBE Scale"), [v.scale, v.scale, v.scale], c);
            putPosition(l, [v.position[0] + dx, v.position[1] + dy, v.position[2]], c);
            if (v.rotate_y !== null) { put(t.property("ADBE Rotate Y"), v.rotate_y, c); }
        }

        SCN.tools.import_result = function (args, ctx) {
            var kind = args.kind, placed = kind !== "hdri" && args.place !== false, c = null, files = [], back = null, backItem = null, i, f, tag = null,
                composed = null, state, items = [], it, l, start = 0, sw = false, lift = SCN.has(args, "alpha_lift") ? args.alpha_lift : [], folder, nm,
                PLACE = ["comp_id", "comp_name", "fit", "position", "scale", "start_s", "model_fit"], out, added = [], v, fps, was,
                seq = kind === "video" && args.sequence === true, seen = SCN.has(args, "checked") ? args.checked : [];
            // ---- refusals, before the group. Each file passes the bridge's own check (extension, first bytes, never a project
            // or a script file) and, when the server sent what it read at its probe, is still the file that was probed.
            if (kind === "layer_split") {
                if (!SCN.has(args, "paths") || SCN.has(args, "path")) { SCN.fail("InvalidParameter", "layer_split takes paths, front first."); }
                for (i = 0; i < args.paths.length; i++) { files.push(SCN.core.importable(args.paths[i], "layer_split", seen[i])); }
                if (SCN.has(args, "back_plate")) { back = SCN.core.importable(args.back_plate, "image", seen[args.paths.length]); }
            } else {
                if (!SCN.has(args, "path") || SCN.has(args, "paths") || SCN.has(args, "back_plate")) { SCN.fail("InvalidParameter", "This kind takes one path."); }
                files.push(SCN.core.importable(args.path, seq ? "sequence" : kind, seen[0]));
                if (seq) {
                    i = SCN.core.sequenceFrames(files[0]);
                    if (SCN.plain(seen[0]) && typeof seen[0].frames === "number" && i !== seen[0].frames) { SCN.fail("FileChanged", SCN.msg.FileChanged); }
                }
            }
            if (!placed) {
                for (i = 0; i < PLACE.length; i++) { if (SCN.has(args, PLACE[i])) { SCN.fail("InvalidParameter", PLACE[i] + " does not apply when the result is not placed."); } }
            } else {
                c = SCN.core.findComp(args);
                if (SCN.has(args, "start_s")) {
                    f = Math.round(args.start_s * c.frameRate);
                    if (f > SCN.core.frameCount(c) - 1) { SCN.fail("TimeOutOfRange", "start_s is at or past the end of comp " + SCN.name(c.name) + " (" + r4(c.duration) + " s)."); }
                    start = f / c.frameRate;
                }
                if (kind === "model3d") { sw = needsSwitch(c); }
            }
            out = base(c); out.placed = placed;
            if (SCN.has(args, "provenance")) { tag = tagFrom(args.provenance, kind, ctx.origin, out); composed = composeFor("", tag, out); out.tag = shown(composed.tag); }
            nm = SCN.has(args, "name") ? clean(args.name, 120) : (function () {
                var p = SCN.has(args, "provenance") ? args.provenance : null, t = "Scenario " + kind, id = p ? (SCN.has(p, "asset_id") ? p.asset_id : p.job_id) : "";
                if (p && SCN.has(p, "model_name")) { t += " " + p.model_name; }
                if (id) { t += " " + id.substring(Math.max(0, id.length - 6)); }
                return clean(t, 120);
            })();
            function conform(x) {
                var src = null;
                try { src = x.mainSource; } catch (e) { src = null; }
                if (!src) { return; }
                if ((kind === "image" || kind === "video" || kind === "layer_split") && src.hasAlpha) {
                    if (args.alpha === "premultiplied") {
                        src.alphaMode = AlphaMode.PREMULTIPLIED;
                        if (SCN.has(args, "matte_color")) { src.premulColor = args.matte_color; }
                    } else if (src.alphaMode !== AlphaMode.STRAIGHT) {
                        src.alphaMode = AlphaMode.STRAIGHT;
                        out.changes.push("The alpha of " + SCN.name(x.name) + " is read as straight.");
                    }
                }
                if (kind === "video" && !src.isStill) {
                    fps = SCN.has(args, "fps") ? args.fps : (SCN.has(args, "probed_fps") ? args.probed_fps : null);
                    was = x.frameRate;
                    if (fps !== null && (seq || Math.abs(was - fps) > 0.001)) {
                        src.conformFrameRate = fps;
                        out.changes.push("The frame rate of " + SCN.name(x.name) + " was conformed to " + r4(fps) + " fps (After Effects read " + r4(was) + ").");
                    }
                }
            }
            function addLayer(item, layerName) {
                var x = c.layers.add(item);
                ctx.touch("layer_add", "the layer " + SCN.name(layerName) + " in comp " + SCN.name(c.name), null, layerGone(c, x.id));
                x.name = layerName;
                if (start) { x.startTime = start; }
                if (composed) { x.comment = composed.comment; }
                added.push(x);
                return x;
            }
            function size(x, item) {
                var t = tg(x), fit = SCN.has(args, "fit") ? args.fit : "contain", k = null;
                if (SCN.has(args, "scale")) { k = args.scale; }
                else if (fit !== "none" && item.width > 0 && item.height > 0) {
                    k = (fit === "cover" ? Math.max(c.width / item.width, c.height / item.height) : Math.min(c.width / item.width, c.height / item.height)) * 100;
                }
                if (k !== null && Math.abs(k - 100) > 0.0001) { t.property("ADBE Scale").setValue([k, k]); }
                if (SCN.has(args, "position")) { t.property("ADBE Position").setValue(args.position); }
                if (k !== null && k > 105) { warn(out, "upscaled", "Layer " + SCN.name(x.name) + " is shown at " + r4(k) + " % of its pixels."); }
            }
            function liftAlpha(x) {
                var fx = x.property("ADBE Effect Parade").addProperty("ADBE Easy Levels2");
                fx.property("ADBE Easy Levels2-0001").setValue(5);
                fx.property("ADBE Easy Levels2-0004").setValue(0.98);
                out.changes.push("The opaque areas of " + SCN.name(x.name) + " are at 252 or 253 of 255: a Levels effect on its alpha (Input White 0.98) makes them fully opaque.");
                warn(out, "alpha_lifted", "A Levels effect on the alpha was added to layer " + SCN.name(x.name) + ".");
            }
            state = SCN.session.state(c);
            ctx.begin("Import result");
            try {
                folder = binFor(SCN.has(args, "bin") ? clean(args.bin, 120) : "Scenario", ctx);
                for (i = 0; i < files.length; i++) { items.push(importOne(files[i], seq, ctx)); ctx.fault("import"); }
                if (back) { backItem = importOne(back, false, ctx); }
                // the items are new: these writes leave with the import
                for (i = 0; i < items.length; i++) {
                    it = items[i];
                    it.parentFolder = folder;
                    it.name = items.length > 1 ? SCN.cap(nm, 112) + " " + (i + 1) : nm;
                    conform(it);
                    if (composed) { it.comment = composed.comment; }
                    out.item_ids.push(it.id);
                }
                if (backItem) { backItem.parentFolder = folder; backItem.name = SCN.cap(nm, 112) + " back"; conform(backItem); out.item_ids.push(backItem.id); }
                ctx.fault("conform");
                if (placed) {
                    if (sw) { switchRenderer(c, ctx, out); }
                    if (kind === "model3d") {
                        l = addLayer(items[0], nm);
                        if (SCN.has(args, "model_fit")) {
                            v = fitValues(l, c, args.model_fit);
                            applyFit(l, c, v, 0, 0);
                            out.model_fit = { scale: v.scale, width_px: v.width_px, height_px: v.height_px, recentered: false };
                            out.changes.push("The model was fitted by its footprint; fit_model measures the visible matte and corrects the center.");
                        }
                    } else if (kind === "audio") {
                        l = addLayer(items[0], nm);
                        if (SCN.has(args, "gain_db") && args.gain_db !== 0) { l.property("ADBE Audio Group").property("ADBE Audio Levels").setValue([args.gain_db, args.gain_db]); }
                    } else {
                        // back to front, so the first path ends on top
                        if (backItem) { size(addLayer(backItem, backItem.name), backItem); }
                        for (i = items.length - 1; i >= 0; i--) {
                            l = addLayer(items[i], items[i].name);
                            size(l, items[i]);
                            if (kind === "depth") { l.enabled = false; out.changes.push("The depth layer is placed hidden."); }
                            if (lift[i] === true) { liftAlpha(l); }
                        }
                    }
                    ctx.fault("place");
                    // front first in the result
                    for (i = added.length - 1; i >= 0; i--) { out.layer_ids.push(added[i].id); out.names.push(SCN.cap(added[i].name, NAME)); }
                }
                out.item = itemRow(items[0]);
            } finally {
                SCN.session.restore(state);
            }
            if (kind === "model3d" && !SCN.own(out, "renderer_switched")) { out.renderer_switched = false; }
            return out;
        };

        // ---- swap_placeholder
        function walk(g, fn, depth) {
            var i, p, n = 0;
            depth = depth || 0;
            try { n = g.numProperties; } catch (e) { n = 0; }
            if (depth > 12) { return; }
            for (i = 1; i <= n; i++) {
                p = g.property(i);
                if (p.propertyType === PropertyType.PROPERTY) { fn(p); } else { walk(p, fn, depth + 1); }
            }
        }
        // print(l): what must survive a swap. Compared with diff().
        function print(l) {
            var f = { index: l.index, name: l.name, enabled: l.enabled, inPoint: l.inPoint, outPoint: l.outPoint, startTime: l.startTime, stretch: l.stretch,
                parent: l.parent ? l.parent.id : 0, threeD: !!l.threeDLayer, effects: "", masks: 0, keys: 0, expressions: 0, matte: 0 }, fx, i, names = [];
            try { fx = l.property("ADBE Effect Parade"); for (i = 1; i <= fx.numProperties; i++) { names.push(fx.property(i).matchName); } } catch (e1) {}
            f.effects = names.join("|");
            try { f.masks = l.property("ADBE Mask Parade").numProperties; } catch (e2) {}
            try { if (l.hasTrackMatte && l.trackMatteLayer) { f.matte = l.trackMatteLayer.id; } } catch (e3) {}
            walk(l, function (p) {
                try { f.keys += p.numKeys; } catch (e4) {}
                try { if (p.canSetExpression && p.expression !== "") { f.expressions++; } } catch (e5) {}
            });
            return f;
        }
        function diff(a, b) {
            var out = [], k;
            for (k in a) {
                if (!SCN.own(a, k)) { continue; }
                if (typeof a[k] === "number" && typeof b[k] === "number") { if (Math.abs(a[k] - b[k]) > 0.0005) { out.push(k + " " + r4(a[k]) + " -> " + r4(b[k])); } }
                else if (a[k] !== b[k]) { out.push(k); }
            }
            return out;
        }
        function usedBy(item) {
            var cs = SCN.core.comps(), n = 0, i, j;
            for (i = 0; i < cs.length; i++) { for (j = 1; j <= cs[i].numLayers; j++) { try { if (cs[i].layer(j).source === item) { n++; } } catch (e) {} } }
            return n;
        }
        SCN.tools.swap_placeholder = function (args, ctx) {
            var c = SCN.core.findComp(args), l = SCN.core.findLayer(c, args), type = SCN.core.layerType(l), out = base(c), it = null, f = null, src, pw, ph,
                tag = null, composed = null, before, named = l.name, state, sr, k, ta, tb, offset, srcEnd, span, clipDur, still, reuse, fc = null, inner = null, s, tr, P, old,
                oldComment = String(l.comment), d, folder = null, loop, inPlace, was, end, cid = c.id, lid = l.id, fcid = null, innerId = null;
            if (SCN.inList(["text", "shape", "camera", "light", "null", "adjustment", "audio", "model3d"], type)) {
                SCN.fail("NoSourceSize", "Layer " + SCN.name(l.name) + " is a " + type + " layer: it is not a placeholder that can be swapped.");
            }
            src = l.source; pw = src ? src.width : 0; ph = src ? src.height : 0;
            if (!(pw > 0) || !(ph > 0)) { SCN.fail("NoSourceSize", "Layer " + SCN.name(l.name) + " has no source size: it is not a placeholder that can be swapped."); }
            if (SCN.has(args, "item_id") === SCN.has(args, "path")) { SCN.fail("InvalidParameter", "Give path or item_id."); }
            if (SCN.has(args, "item_id")) {
                it = footageItem(args.item_id);
                if (!it.hasVideo) { SCN.fail("ItemNotFound", "Item " + args.item_id + " has no picture."); }
                if (it === src) { SCN.fail("InvalidParameter", "The layer already uses that item."); }
            } else { f = SCN.core.importable(args.path, "swap", SCN.has(args, "checked") ? args.checked[0] : null); }
            if (SCN.has(args, "provenance")) {
                tag = tagFrom(args.provenance, SCN.has(args, "kind") ? args.kind : null, ctx.origin, out);
                composed = composeFor(oldComment, tag, out);
                out.tag = shown(composed.tag);
            }
            before = print(l);
            state = SCN.session.state(c);
            reuse = src instanceof CompItem && String(src.comment) === FIT_MARK + l.id && usedBy(src) === 1 && src.numLayers === 1;
            if (reuse && it && src.layer(1).source === it) { SCN.fail("InvalidParameter", "The layer already uses that item."); }
            ctx.begin("Replace placeholder");
            try {
                unlocked(l, function () {
                    if (f) {
                        folder = binFor("Scenario", ctx);
                        it = importOne(f, false, ctx);
                        it.parentFolder = folder;
                        try { if (it.mainSource.hasAlpha && it.mainSource.alphaMode !== AlphaMode.STRAIGHT) { it.mainSource.alphaMode = AlphaMode.STRAIGHT; } } catch (e0) {}
                        if (tag) { it.comment = composeFor("", tag, { warnings: [] }).comment; }
                        out.item_ids.push(it.id);
                    }
                    ctx.fault("import");
                    if (!(it.width > 0) || !(it.height > 0)) { SCN.fail("ImportFailed", "The asset has no picture size."); }
                    // source time = (comp time - startTime) x 100 / stretch; a reversed layer reads its source backward
                    sr = l.stretch ? 100 / l.stretch : 1; k = Math.abs(sr);
                    ta = (l.inPoint - l.startTime) * sr; tb = (l.outPoint - l.startTime) * sr;
                    offset = Math.max(0, Math.min(ta, tb)); srcEnd = Math.max(ta, tb); span = srcEnd - offset;
                    still = isStill(it); clipDur = still ? span : it.duration;
                    out.mode = "direct"; out.fit_comp_id = null; out.scale = 100; out.short_by_frames = 0; out.looped = false;
                    // a still has no source time: its size decides alone. A clip must also start with the layer and cover what the layer reads.
                    if (!reuse && it.width === pw && it.height === ph && (still || (offset === 0 && clipDur + 0.0005 >= srcEnd))) {
                        ctx.touch("replace_source", "the source of layer " + SCN.name(named), null, function () { return fresh(cid, lid).source !== src; });
                        l.replaceSource(it, false);
                    } else {
                        // a fit comp of the placeholder's size and length: a shorter clip would pull the layer's out point in [measured]
                        s = (args.fit === "contain" ? Math.min(pw / it.width, ph / it.height) : Math.max(pw / it.width, ph / it.height)) * 100;
                        loop = args.loop === true && !still && clipDur + 0.0005 < span;
                        inPlace = false;
                        // the fit comp the layer already has is used again only for the plain case: no loop now, none inside it,
                        // and long enough for what the layer reads today. Every write on its asset layer is recorded.
                        if (reuse) { inner = src.layer(1); inPlace = !loop && !inner.timeRemapEnabled && src.duration + 0.0005 >= srcEnd; }
                        if (inPlace) {
                            fc = src; old = inner.source; fcid = fc.id; innerId = inner.id;
                            was = { start: inner.startTime, inP: inner.inPoint, outP: inner.outPoint, scale: tg(inner).property("ADBE Scale").value };
                            // the look covers every write on the asset layer: its source, its start, its scale, its in and out points
                            ctx.touch("replace_source", "the asset inside the fit comp of layer " + SCN.name(named), null, function () {
                                var x = fresh(fcid, innerId);
                                return x.source !== old || x.startTime !== was.start || vec(tg(x).property("ADBE Scale").value) !== vec(was.scale) ||
                                    Math.abs(x.inPoint - was.inP) > 0.0005 || Math.abs(x.outPoint - was.outP) > 0.0005;
                            });
                            ctx.touch("property", "the name and the in and out points of layer " + SCN.name(named), null, function () {
                                var y = fresh(cid, lid);
                                return y.name !== named || Math.abs(y.inPoint - before.inPoint) > 0.0005 || Math.abs(y.outPoint - before.outPoint) > 0.0005;
                            });
                            // the asset layer may be locked, like the person's own layer: its lock is put back the same way
                            unlocked(inner, function () {
                                inner.replaceSource(it, false);
                                ctx.fault("inner");
                                inner.startTime = offset;
                                tg(inner).property("ADBE Scale").setValue([s, s]);
                                // the asset layer covers what the person's layer reads
                                end = still ? fc.duration : Math.min(fc.duration, offset + clipDur);
                                if (Math.abs(inner.inPoint - offset) > 0.0005 || Math.abs(inner.outPoint - end) > 0.0005) { inner.inPoint = offset; inner.outPoint = end; }
                            });
                            out.changes.push("The layer already had a fit comp: the asset inside it was replaced.");
                        } else {
                            if (reuse) {
                                out.changes.push("The layer's earlier fit comp does not suit this asset (a loop, or a longer read): a new fit comp was made, and the earlier one stays in the project, unused.");
                            }
                            folder = folder || binFor("Scenario", ctx);
                            fc = app.project.items.addComp(clean("Scenario fit " + named, 120), pw, ph, 1, Math.max(c.frameDuration, srcEnd), c.frameRate);
                            ctx.touch("item_add", "the fit comp " + SCN.name(fc.name), null, gone(fc.id));
                            fc.parentFolder = folder;
                            fc.comment = FIT_MARK + l.id;
                            inner = fc.layers.add(it);
                            out.item_ids.push(fc.id);
                            inner.startTime = offset;
                            tg(inner).property("ADBE Scale").setValue([s, s]);
                            if (loop) {
                                // loop inside the fit comp, never on the person's layer: the end key is placed, the default one is not reliable [measured]
                                P = Math.round(it.duration * it.frameRate) / it.frameRate;
                                inner.timeRemapEnabled = true;
                                inner.outPoint = srcEnd;
                                tr = inner.property("ADBE Time Remapping");
                                tr.setValueAtTime(offset + P, P);
                                while (tr.numKeys > 2 && tr.keyTime(tr.numKeys) > offset + P + 0.1 / it.frameRate) { tr.removeKey(tr.numKeys); }
                                while (tr.numKeys > 2) { tr.removeKey(2); }
                                tr.expression = "loopOut(\"cycle\")";
                                out.looped = true;
                            }
                            ctx.touch("replace_source", "the source of layer " + SCN.name(named), null, function () { return fresh(cid, lid).source !== src; });
                            l.replaceSource(fc, false);
                        }
                        out.mode = "fit_comp"; out.fit_comp_id = fc.id; out.scale = Math.round(s * 100) / 100;
                        if (s > 105) { warn(out, "upscaled", "The asset is shown at " + r4(out.scale) + " % of its pixels inside the fit comp."); }
                    }
                    ctx.fault("swap");
                    // the layer's name and points are covered by the record made before its source was replaced
                    if (l.name !== named) { l.name = named; }
                    // a drift under 0.0005 s is left alone: writing the in point back shifts the out point a frame [measured]
                    if (Math.abs(l.inPoint - before.inPoint) > 0.0005 || Math.abs(l.outPoint - before.outPoint) > 0.0005) { l.inPoint = before.inPoint; l.outPoint = before.outPoint; }
                    if (clipDur + 0.0005 < span) {
                        out.short_by_frames = Math.round((span - clipDur) / k * c.frameRate);
                        if (!out.looped) { warn(out, "clip_short", "The clip is " + out.short_by_frames + " frame(s) shorter than the layer; loop true repeats it."); }
                    }
                    d = diff(before, print(l));
                    if (d.length) { SCN.fail("FieldsChanged", "The swap changed fields of layer " + SCN.name(named) + " other than its source (" + SCN.cap(d.join("; "), 300) + "); it was taken back."); }
                    // the comment last: every change before it is of a kind Edit > Undo takes back
                    if (composed && composed.comment !== oldComment) {
                        ctx.touch("comment", "the comment of layer " + SCN.name(named), function () { unlocked(l, function () { if (String(l.comment) !== oldComment) { l.comment = oldComment; } }); },
                            function () { return String(fresh(cid, lid).comment) !== oldComment; });
                        l.comment = composed.comment;
                    }
                    ctx.fault("tag");
                });
            } finally {
                SCN.session.restore(state);
            }
            out.layer_ids.push(l.id); out.names.push(SCN.cap(l.name, NAME));
            return out;
        };

        // ---- fit_model, and the probe that measures the visible matte first
        function modelLayer(c, args) {
            var l = SCN.core.findLayer(c, args);
            if (!SCN.core.isModel(l)) { SCN.fail("NotAModelLayer", "Layer " + SCN.name(l.name) + " is not a 3D model layer."); }
            if (l.parent) { SCN.fail("LayerHasParent", "Layer " + SCN.name(l.name) + " has a parent: fit_model does not fit a parented layer in this version."); }
            if (c.renderer !== R.advanced) { SCN.fail("RendererNotAdvanced", SCN.msg.RendererNotAdvanced); }
            return l;
        }
        // fingerprint(l): transform, source, parent and timing, so the changing job can tell the layer is the one that was measured
        function fingerprint(l) {
            var t = tg(l), p = [l.id, l.index, l.source ? l.source.id : 0, l.parent ? l.parent.id : 0, r4(l.inPoint), r4(l.outPoint), r4(l.startTime), r4(l.stretch)],
                names = ["ADBE Anchor Point", "ADBE Position", "ADBE Scale", "ADBE Orientation", "ADBE Rotate X", "ADBE Rotate Y", "ADBE Rotate Z"], i, v;
            for (i = 0; i < names.length; i++) {
                try { v = vec(t.property(names[i]).value); } catch (e) { v = "-"; }
                p.push(v);
            }
            return p.join("|");
        }
        function fitOut(c, l, v) {
            var out = base(c);
            out.scale = v.scale; out.width_px = v.width_px; out.height_px = v.height_px;
            out.layer_ids.push(l.id); out.names.push(SCN.cap(l.name, NAME));
            return out;
        }
        // fit_probe: on a copy of the comp, fit the model by its footprint and render it alone; then close the group and take
        // it back in the same job, so no item and no layer stays. The server measures the matte in the file.
        SCN.tools.fit_probe = function (args, ctx) {
            var c = SCN.core.findComp(args), l = modelLayer(c, args), dir = SCN.core.captureFolder(args.dir), v = fitValues(l, c, args),
                limit = SCN.has(args, "frame_limit_ms") ? args.frame_limit_ms : 180000, state = SCN.session.state(c), keep = {}, d, x, warm, shot,
                f = Math.max(0, Math.min(SCN.core.frameCount(c) - 1, Math.floor(c.time * c.frameRate + 0.5))),
                out = { comp_id: c.id, layer_id: l.id, fingerprint: fingerprint(l), frame: f, has_camera: hasCamera(c), comp_width: c.width, comp_height: c.height,
                    expected: { x: v.position[0], floor_y: v.position[1], z: v.position[2], scale: v.scale, width_px: v.width_px, height_px: v.height_px } };
            ctx.begin("Fit model probe");
            try {
                d = c.duplicate();
                ctx.touch("item_add", "a temporary copy of comp " + SCN.name(c.name), null, gone(d.id));
                x = d.layer(l.index);
                if (x.locked) { x.locked = false; }
                d.time = c.time;
                applyFit(x, d, v, 0, 0);
                keep[x.id] = true;
                SCN.session.sure(SCN.session.alone(d, keep), ctx);   // the copy goes: nothing to put back when the model is alone
                ctx.fault("render");
                // the first Advanced 3D frame of a scene is slow and is discarded [measured]
                warm = SCN.capture.frame(d, f, new File(dir.fsName + "/warm_up.png"), limit, ctx.left);
                shot = SCN.capture.frame(d, f, new File(dir.fsName + "/probe.png"), limit, ctx.left);
                out.warm_up_ms = warm.wait_ms; out.path = shot.path; out.capture = SCN.capture.info(d);
            } finally {
                // time and selection first, inside the group; then the group is closed and taken back
                try { SCN.session.restore(state); } finally { ctx.takeBack(); }
            }
            return out;
        };
        SCN.tools.fit_model = function (args, ctx) {
            var c = SCN.core.findComp(args), l = modelLayer(c, args), v = fitValues(l, c, args), dx = 0, dy = 0, out = fitOut(c, l, v), state, cid = c.id, lid = l.id;
            if (SCN.has(args, "fingerprint") && args.fingerprint !== fingerprint(l)) { SCN.fail("TargetChanged", SCN.msg.TargetChanged); }
            // the offset is a screen offset measured without a camera: a camera enabled since the probe makes it no position
            // offset, so it is not applied (recentered false), as with a camera at the probe
            if (SCN.has(args, "offset") && !hasCamera(c)) { dx = args.offset[0]; dy = args.offset[1]; }
            state = SCN.session.state(c);
            ctx.begin("Fit model");
            try {
                unlocked(l, function () {
                    var t = tg(l), was = { a: t.property("ADBE Anchor Point").value, s: t.property("ADBE Scale").value, p: t.property("ADBE Position").value,
                        r: t.property("ADBE Rotate Y").value };
                    // recorded before the first of the four writes: one that raises after another is taken back with it
                    ctx.touch("property", "the anchor, scale, position and Y rotation of layer " + SCN.name(l.name), null, function () {
                        // still in the project while one of the four values differs from what it was; read through the layer
                        // looked up again
                        var t2 = tg(fresh(cid, lid));
                        return vec(t2.property("ADBE Anchor Point").value) !== vec(was.a) || vec(t2.property("ADBE Scale").value) !== vec(was.s) ||
                            vec(t2.property("ADBE Position").value) !== vec(was.p) || vec(t2.property("ADBE Rotate Y").value) !== vec(was.r);
                    });
                    applyFit(l, c, v, dx, dy, function () { ctx.fault("apply_mid"); });
                    ctx.fault("apply");
                });
            } finally {
                SCN.session.restore(state);
            }
            out.recentered = dx !== 0 || dy !== 0;
            return out;
        };

        // ---- add_environment_light: the server built the map; this imports it and adds the light
        SCN.tools.add_environment_light = function (args, ctx) {
            var c = SCN.core.findComp(args), f = SCN.core.mapFile(args.map_path, SCN.has(args, "checked") ? args.checked[0] : null, ctx.call), sw = needsSwitch(c), out = base(c), state = SCN.session.state(c), it, s, l, lo, sun,
                o, r = Math.PI / 180, far = 20000, target, pos, nm = "Scenario environment", folder;
            out.renderer_switched = false; out.sun_id = null;
            ctx.begin("Add environment light");
            try {
                folder = binFor("Scenario", ctx);
                it = importOne(f, false, ctx);
                it.parentFolder = folder;
                it.name = clean(nm + " map " + it.id, 120);
                out.item_ids.push(it.id);
                ctx.fault("import");
                if (sw) { switchRenderer(c, ctx, out); }
                // the light, then its source layer, hidden
                l = c.layers.addLight(nm, [c.width / 2, c.height / 2]);
                ctx.touch("layer_add", "the environment light in comp " + SCN.name(c.name), null, layerGone(c, l.id));
                l.lightType = LightType.ENVIRONMENT;
                lo = l.property("ADBE Light Options Group");
                lo.property("ADBE Light Intensity").setValue(SCN.has(args, "intensity") ? args.intensity : 100);
                // a spot or the sun carries the contact shadow; a second soft shadow muddies it [measured]
                try { lo.property("ADBE Casts Shadows").setValue(0); } catch (e0) {}
                s = c.layers.add(it);
                ctx.touch("layer_add", "the hidden source layer of the environment light", null, layerGone(c, s.id));
                s.name = nm + " source"; s.enabled = false;
                l.lightSource = s;
                ctx.fault("light");
                out.light_id = l.id;
                out.layer_ids.push(l.id, s.id); out.names.push(l.name, s.name);
                if (SCN.has(args, "add_sun")) {
                    o = args.add_sun;
                    target = SCN.has(o, "target") ? o.target : [c.width / 2, c.height * 0.75, 0];
                    pos = [target[0] + far * Math.sin(args.sun.az * r) * Math.cos(args.sun.el * r), target[1] - far * Math.sin(args.sun.el * r),
                        target[2] + far * Math.cos(args.sun.az * r) * Math.cos(args.sun.el * r)];
                    sun = c.layers.addLight("Scenario sun", [c.width / 2, c.height / 2]);
                    ctx.touch("layer_add", "the sun light in comp " + SCN.name(c.name), null, layerGone(c, sun.id));
                    sun.lightType = LightType.PARALLEL;
                    tg(sun).property("ADBE Position").setValue(pos);
                    tg(sun).property("ADBE Anchor Point").setValue(target);
                    lo = sun.property("ADBE Light Options Group");
                    // an explicit 0 stays 0
                    lo.property("ADBE Light Intensity").setValue(SCN.has(o, "intensity") ? o.intensity : 100);
                    if (SCN.has(o, "color")) { lo.property("ADBE Light Color").setValue(o.color); }
                    lo.property("ADBE Casts Shadows").setValue(o.shadows === false ? 0 : 1);
                    lo.property("ADBE Light Shadow Darkness").setValue(100);
                    out.sun_id = sun.id;
                    out.layer_ids.push(sun.id); out.names.push(sun.name);
                    ctx.fault("sun");
                }
            } finally {
                SCN.session.restore(state);
            }
            return out;
        };

        // ---- capture_views: the views check_integration judges, one set per frame. Layers are shown alone by group (plate,
        // element, shadow) and put back; the composite is the comp as it is; the neutral view comes from another comp.
        SCN.tools.capture_views = function (args, ctx) {
            var c = SCN.core.findComp(args), dir = SCN.core.captureFolder(args.dir), limit = SCN.has(args, "frame_limit_ms") ? args.frame_limit_ms : 180000,
                el = SCN.core.findLayers(c, args.element_layer_ids, null), pl = SCN.core.findLayers(c, args.plate_layer_ids, null),
                sh = SCN.has(args, "shadow_layer_ids") ? SCN.core.findLayers(c, args.shadow_layer_ids, null) : [], neutral = null, frames = [], seen = {}, given,
                n = SCN.core.frameCount(c), first = 0, last = n - 1, i, j, a, b, views, state, out = SCN.capture.info(c), left = 0, row, base0 = dir.fsName + "/", perFrame,
                spoiled = false;
            function ids(list) { var m = {}, q; for (q = 0; q < list.length; q++) { m[list[q].id] = true; } return m; }
            // shot(..., isolated): a view that shows the comp as it is (the composite, the neutral comp) is not taken once a flag
            // could not be written back (spoiled): it would show the comp as the person did not leave it. A view of layers alone
            // writes and checks every flag first, so it is still right.
            function shot(target, f, name, key, isolated) {
                var r;
                if (ctx.overdue() || (spoiled && !isolated)) { return false; }
                ctx.fault("frame");
                try { r = SCN.capture.frame(target, f, new File(base0 + name), limit, ctx.left); }
                catch (e) { if (e.scnType === "FrameTimeout" && e.scnDetails && e.scnDetails.cut) { return false; } throw e; }
                row.views[key] = r.path; row.wait_ms += r.wait_ms;
                return true;
            }
            function alone(list, f, name, key) {
                var back, ok, rec, n0 = 0;
                rec = ctx.touch("flag", "layer visibility");
                back = SCN.session.alone(c, ids(list));
                rec.none = back.count === 0;
                SCN.session.sure(back, ctx);
                try { ok = shot(c, f, name, key, true); } finally { n0 = back(); left += n0; if (n0 > 0) { spoiled = true; } }
                return ok;
            }
            if (!el.length || !pl.length) { SCN.fail("InvalidParameter", "Give element_layer_ids and plate_layer_ids."); }
            if (SCN.has(args, "neutral_comp_id")) {
                neutral = SCN.core.itemById(args.neutral_comp_id);
                if (!(neutral instanceof CompItem)) { SCN.fail("CompNotFound", "No comp has id " + args.neutral_comp_id + "."); }
            }
            if (SCN.has(args, "frames") || SCN.has(args, "times")) { given = SCN.core.resolveFrames(c, args, 2); }
            else {
                // the first and the last frame where every element layer is active
                for (i = 0; i < el.length; i++) {
                    a = Math.ceil(Math.min(el[i].inPoint, el[i].outPoint) * c.frameRate - 0.0001);
                    b = Math.round(Math.max(el[i].inPoint, el[i].outPoint) * c.frameRate) - 1;
                    first = Math.max(first, a); last = Math.min(last, b);
                }
                if (first > last) { SCN.fail("TimeOutOfRange", "No frame of comp " + SCN.name(c.name) + " has every element layer active. Give frames or times."); }
                given = first === last ? [first] : [first, last];
            }
            for (i = 0; i < given.length; i++) { if (!seen[given[i]]) { seen[given[i]] = true; frames.push(given[i]); } }
            perFrame = 3 + (sh.length ? 1 : 0) + (neutral ? 1 : 0);
            if (frames.length * perFrame > SCN.maxRenders) {
                SCN.fail("InvalidParameter", "This call asks for " + (frames.length * perFrame) + " renders (frames x views); at most " + SCN.maxRenders + " per call.");
            }
            if (neutral) {
                for (i = 0; i < frames.length; i++) {
                    if (frames[i] > SCN.core.frameCount(neutral) - 1) { SCN.fail("TimeOutOfRange", "Frame " + frames[i] + " is outside the neutral comp " + SCN.name(neutral.name) + "."); }
                }
            }
            out.comp_id = c.id; out.dir = dir.fsName; out.frames = []; out.incomplete = false; out.renders_per_frame = perFrame;
            state = SCN.session.state(c);
            ctx.begin("Capture");
            try {
                for (j = 0; j < frames.length && !out.incomplete; j++) {
                    row = { frame: frames[j], display_frame: frames[j] + Math.round(c.displayStartTime * c.frameRate), time: frames[j] / c.frameRate, views: {}, wait_ms: 0 };
                    views = "f" + SCN.capture.pad(frames[j], 5) + "_";
                    if (!shot(c, frames[j], views + "composite.png", "composite") ||
                            !alone(pl, frames[j], views + "plate.png", "plate") ||
                            !alone(el, frames[j], views + "element.png", "element") ||
                            (sh.length && !alone(sh, frames[j], views + "shadow.png", "shadow")) ||
                            (neutral && !shot(neutral, frames[j], views + "neutral.png", "neutral"))) {
                        out.incomplete = true;                     // a frame with a view missing is not judged
                        break;
                    }
                    out.frames.push(row);
                }
            } finally {
                if (left > 0) { ctx.stay("the visibility of " + left + " layer(s) could not be written back"); }
                SCN.session.restore(state);
            }
            return out;
        };
    })();
