    // ---- The panel's own calls (SPEC 2.4, 5.3, 5.5) -------------------------------------------------------------------
    // What the docked panel asks: the target under the person's selection, the comp held at the click, the reference
    // capture, the placement of a downloaded result, the look for a tag after a restart. They run through the bridge's
    // undo wrapper as the person's calls and sit in a table of their own (SCN.ptools, schemas in SCN.phost): a job file
    // cannot name them. A placement goes through the same tool functions as the agent's import_result and swap_placeholder,
    // so the conform rules, the tag and the way a failure is taken back are the same.
    (function () {
        var NAME = 256, HELD_MAX = 256, SCAN_MAX = 20000, CAPTURE_MS = 60000, held = {}, order = [], seq = 0;
        var SHOWS = ["solid", "footage", "comp", "placeholder"];
        var TAG = [["assetId", "asset_id"], ["jobId", "job_id"], ["modelId", "model_id"], ["modelName", "model_name"], ["trainedModelIds", "trained_model_ids"],
            ["inputAssetIds", "input_asset_ids"], ["prompt", "prompt"], ["negativePrompt", "negative_prompt"], ["parameters", "parameters"],
            ["cuQuoted", "cu_quoted"], ["cuCharged", "cu_charged"], ["createdAt", "created_at"]];
        var MOVES = ["ADBE Anchor Point", "ADBE Position", "ADBE Position_0", "ADBE Position_1", "ADBE Position_2", "ADBE Scale", "ADBE Orientation",
            "ADBE Rotate X", "ADBE Rotate Y", "ADBE Rotate Z"];

        function tg(l) { return l.property("ADBE Transform Group"); }
        function flagOf(x, k) { var v = false; try { v = !!x[k]; } catch (e) { v = false; } return v; }
        function gone(type) { SCN.fail(type, SCN.pmsg[type]); }
        // alive(o): the object still belongs to the open project [to measure: a held comp turns invalid when another project opens]
        function alive(o) {
            var ok = false;
            try { ok = typeof isValid === "function" ? isValid(o) === true : o.id > 0; } catch (e) { ok = false; }
            return ok;
        }
        // activeComp(): the active comp, or the last one that was: After Effects reports none while the Project panel has focus
        function activeComp() {
            var a = null;
            try { a = app.project.activeItem; } catch (e) { a = null; }
            if (a instanceof CompItem) { SCN.core.seen(a); return a; }
            return SCN.core.remembered();
        }
        // users(src): how many layers show this source. Only the comps After Effects lists for the item are read.
        function users(src) {
            var cs = null, n = 0, i, j, seen = 0;
            try { cs = src.usedIn; } catch (e) { cs = null; }
            if (!cs || typeof cs.length !== "number") { cs = SCN.core.comps(); }
            for (i = 0; i < cs.length; i++) {
                for (j = 1; j <= cs[i].numLayers && seen < SCAN_MAX; j++) { seen++; try { if (cs[i].layer(j).source === src) { n++; } } catch (e1) {} }
            }
            return n;
        }
        // position(l): the position as one value, read from the separated dimensions when the person separated them
        function position(l) {
            var t = tg(l), p = t.property("ADBE Position"), sep = false, v;
            try { sep = !!p.dimensionsSeparated; } catch (e) { sep = false; }
            if (!sep) { return p.value; }
            v = [t.property("ADBE Position_0").value, t.property("ADBE Position_1").value];
            if (flagOf(l, "threeDLayer")) { v.push(t.property("ADBE Position_2").value); }
            return v;
        }
        function moving(l) {
            var t = tg(l), i, p;
            for (i = 0; i < MOVES.length; i++) {
                p = null;
                try { p = t.property(MOVES[i]); } catch (e) { p = null; }
                if (!p) { continue; }
                try { if (p.numKeys > 0 || (p.expressionEnabled === true) || (p.expressionEnabled === undefined && String(p.expression) !== "")) { return true; } } catch (e1) {}
            }
            return false;
        }
        function layerRow(l, c) {
            var type = SCN.core.layerType(l), src = null, pw = 0, ph = 0, s = [100, 100], pos, a, rot = 0, w, h, left, top, covers = false, o = 100, shows = SCN.inList(SHOWS, type);
            try { src = l.source; } catch (e) { src = null; }
            if (src) { try { pw = src.width; ph = src.height; } catch (e0) { pw = 0; ph = 0; } }
            if (!(pw > 0) || !(ph > 0)) { pw = c.width; ph = c.height; }
            try { s = tg(l).property("ADBE Scale").value; } catch (e1) { s = [100, 100]; }
            try { o = tg(l).property("ADBE Opacity").value; } catch (e2) { o = 100; }
            // the size on screen, as the layer's own scale gives it (a parent's scale is not read)
            w = Math.max(1, Math.round(pw * Math.abs(s[0]) / 100));
            h = Math.max(1, Math.round(ph * Math.abs(s[1]) / 100));
            // covers the frame: said only for a flat layer with no parent and no rotation; anything else reads as "not sure"
            try {
                rot = tg(l).property("ADBE Rotate Z").value;
                if (shows && !flagOf(l, "threeDLayer") && !l.parent && rot === 0 && s[0] > 0 && s[1] > 0) {
                    pos = position(l); a = tg(l).property("ADBE Anchor Point").value;
                    left = pos[0] - a[0] * s[0] / 100; top = pos[1] - a[1] * s[1] / 100;
                    covers = left <= 0.5 && top <= 0.5 && left + pw * s[0] / 100 >= c.width - 0.5 && top + ph * s[1] / 100 >= c.height - 0.5;
                }
            } catch (e3) { covers = false; }
            return { id: l.id, name: SCN.cap(l.name, NAME), type: type,
                placeholder: shows && (type === "solid" || type === "placeholder" || /^PH_/.test(String(l.name))),
                source_name: src && shows ? SCN.cap(src.name, NAME) : null, source_users: src && shows ? users(src) : 0,
                width: w, height: h, in_s: Math.min(l.inPoint, l.outPoint), out_s: Math.max(l.inPoint, l.outPoint), covers_frame: covers,
                guide: flagOf(l, "guideLayer"), hidden: !flagOf(l, "enabled"), zero_opacity: o === 0, track_matte: flagOf(l, "isTrackMatte") };
        }

        // ---- target: what the selection is, for the panel's target line. Reads only.
        SCN.ptools.target = function () {
            var p = app.project, c = activeComp(), out = { project: { saved: false, path: null, name: null }, comp: null, selected: 0, layer: null }, sel;
            try { if (p.file) { out.project = { saved: true, path: String(p.file.fsName), name: SCN.cap(p.file.displayName, NAME) }; } } catch (e) {}
            if (!c) { return out; }
            out.comp = { id: c.id, name: SCN.cap(c.name, NAME), width: c.width, height: c.height, fps: c.frameRate,
                work_start: c.workAreaStart, work_end: c.workAreaStart + c.workAreaDuration };
            sel = c.selectedLayers;
            out.selected = sel.length;
            if (sel.length === 1) { out.layer = layerRow(sel[0], c); }
            return out;
        };

        // ---- hold: keep the comp of the click under a token, so a result lands there, also after a first save of an untitled
        // project. A Save As of a saved project renews the project token, so the held comp is then refused (docs/KNOWN_LIMITATIONS.md)
        SCN.ptools.hold = function (args) {
            var c = SCN.core.itemById(args.comp_id), token;
            if (!(c instanceof CompItem)) { gone("CompGone"); }
            if (SCN.has(args, "layer_id") && !SCN.core.layerIn(c, args.layer_id)) { gone("LayerGone"); }
            seq++;
            token = "h" + SCN.now() + "-" + seq + "-" + Math.floor(Math.random() * 1e9);
            // the project token too: a comp of a closed project that isValid still calls valid is not taken for the open one
            held[token] = { comp: c, comp_id: c.id, project: SCN.core.projectToken() };
            order.push(token);
            while (order.length > HELD_MAX) { delete held[order.shift()]; }
            return { token: token };
        };

        // ---- find_tag: after a restart in the middle of a placement, is the result already in the project
        SCN.ptools.find_tag = function (args) {
            var cs = SCN.core.comps(), i, j, l, t, text;
            for (i = 0; i < cs.length; i++) {
                for (j = 1; j <= cs[i].numLayers; j++) {
                    t = null; l = null;
                    try {
                        l = cs[i].layer(j); text = String(l.comment);
                        if (text.indexOf("scenario") >= 0) { t = SCN.tags.find(text); }
                    } catch (e) { t = null; }
                    if (t && t.tag && t.tag.assetId === args.asset_id) { return { found: true, comp_id: cs[i].id, layer_id: l.id }; }
                }
            }
            return { found: false };
        };

        // ---- capture: the reference frame, at the comp's playhead. behind: the comp with the target layer hidden; alone:
        // the target layer alone. The visibility flags are written back here, on every path.
        function hide(c, l) {
            var id = l.id, was = null, failed = null;
            try {
                if (l.enabled) {
                    was = { locked: l.locked };
                    if (l.locked) { l.locked = false; }
                    l.enabled = false;
                    if (was.locked) { l.locked = true; }
                }
                if (l.enabled) { failed = SCN.session.label(l); }
            } catch (e) { failed = SCN.session.label(l); }
            // each flag by itself, as session.alone() does: a visibility write that raises does not leave the layer unlocked
            function back() {
                var x = null, bad = false;
                if (!was) { return 0; }
                try { x = SCN.core.layerIn(c, id); } catch (e1) { x = null; }
                if (!x) { return 1; }
                try { if (x.locked) { x.locked = false; } } catch (e2) { bad = true; }
                try { if (!x.enabled) { x.enabled = true; } } catch (e3) { bad = true; }
                try { if (x.locked !== was.locked) { x.locked = was.locked; } } catch (e4) { bad = true; }
                return bad ? 1 : 0;
            }
            back.count = was ? 1 : 0;
            back.failed = failed;
            return back;
        }
        SCN.ptools.capture = function (args, ctx) {
            var c = SCN.core.itemById(args.comp_id), l = null, dir, out, f, state, back = null, left = 0, r = null, keep = {}, rec;
            if (!(c instanceof CompItem)) { gone("CompGone"); }
            if (SCN.has(args, "layer_id")) { l = SCN.core.layerIn(c, args.layer_id); if (!l) { gone("LayerGone"); } }
            if (args.view === "alone" && !l) { SCN.fail("InvalidParameter", "The layer alone needs a layer."); }
            dir = SCN.core.captureFolder(args.dir);
            out = SCN.capture.info(c);
            f = Math.min(SCN.core.frameCount(c) - 1, Math.max(0, Math.floor(c.time * c.frameRate + 0.0001)));
            state = SCN.session.state(c);
            if (l) { ctx.begin("Capture"); }
            // with no layer nothing is written: no step is opened
            try {
                if (l) {
                    rec = ctx.touch("flag", "layer visibility");
                    if (args.view === "alone") { keep[l.id] = true; back = SCN.session.alone(c, keep); } else { back = hide(c, l); }
                    rec.none = back.count === 0;
                    SCN.session.sure(back, ctx);
                }
                // the fault point is inside the guard that writes the flags back, like a failed render
                try { ctx.fault("frame"); r = SCN.capture.frame(c, f, new File(dir.fsName + "/capture.png"), CAPTURE_MS, null); }
                finally { if (back) { left = back(); } }
            } finally {
                if (left > 0) { ctx.stay("the visibility of " + left + " layer(s) could not be written back"); }
                SCN.session.restore(state);
            }
            out.comp_id = c.id; out.path = r.path; out.width = c.width; out.height = c.height; out.frame = r.frame; out.time = r.time; out.view = args.view;
            return out;
        };

        // ---- place: the downloaded result into the project
        // renamed(ctx, action): the same undo wrapper, with the panel's name for the step
        function renamed(ctx, action) {
            var c2 = {}, k;
            for (k in ctx) { if (SCN.own(ctx, k)) { c2[k] = ctx[k]; } }
            c2.begin = function () { ctx.begin(action); };
            return c2;
        }
        function span(x, a, b) {
            x.startTime = a;
            if (x.inPoint !== a) { x.inPoint = a; }
            if (b > a && x.outPoint !== b) { x.outPoint = b; }
        }
        // over(x, l, c, out): x right above l, on the same part of the screen. The anchor is moved to the point of the new
        // picture that sits where l's anchor sits, the scale is multiplied by the size ratio (the new picture covers l's
        // rectangle), and position, rotation, 3D switch and parent are l's: no matrix is computed. A transform that moves
        // (keys, an expression) is matched at the playhead only, and the result says so.
        function over(x, l, c, out) {
            var tl = tg(l), tx = tg(x), src = l.source, pw = src.width, ph = src.height, nw = x.source.width, nh = x.source.height, k, a, s, v, i, three = flagOf(l, "threeDLayer"),
                ROT = three ? ["ADBE Orientation", "ADBE Rotate X", "ADBE Rotate Y", "ADBE Rotate Z"] : ["ADBE Rotate Z"], na, ns;
            if (!(pw > 0) || !(ph > 0) || !(nw > 0) || !(nh > 0)) { SCN.fail("NoSourceSize", "Layer " + SCN.name(l.name) + " has no source size: the result cannot be laid over it."); }
            k = Math.max(pw / nw, ph / nh);
            x.moveBefore(l);
            if (three) { x.threeDLayer = true; }
            try { if (l.parent) { x.parent = l.parent; } } catch (e) {}
            a = tl.property("ADBE Anchor Point").value; s = tl.property("ADBE Scale").value;
            na = [(a[0] - pw / 2) / k + nw / 2, (a[1] - ph / 2) / k + nh / 2];
            ns = [s[0] * k, s[1] * k];
            if (a.length > 2) { na.push(a[2] / k); }
            if (s.length > 2) { ns.push(s[2]); }
            tx.property("ADBE Anchor Point").setValue(na);
            tx.property("ADBE Scale").setValue(ns);
            tx.property("ADBE Position").setValue(position(l));
            for (i = 0; i < ROT.length; i++) {
                v = tl.property(ROT[i]).value;
                tx.property(ROT[i]).setValue(v);
            }
            span(x, Math.min(l.inPoint, l.outPoint), Math.max(l.inPoint, l.outPoint));
            if (moving(l)) {
                out.warnings.push({ code: "matched_at_playhead", message: "Layer " + SCN.name(l.name) + " moves over time: the result matches it at the playhead only." });
            }
            if (Math.abs(pw / ph - nw / nh) > 0.01) {
                out.warnings.push({ code: "aspect_differs", message: "The result does not have the layer's proportions: it covers the layer and goes past it on one side." });
            }
        }
        SCN.ptools.place = function (args, ctx) {
            var here = args.here === true, mode = here ? "new" : args.mode, p = app.project, c = null, l = null, h, path = null, prov = {}, i, v, sub, res, x, state,
                out = { mode: mode, warnings: [], changes: [] };
            // ---- where. The comp held at the click while it is still the same object of the open project; else the
            // project's path decides. Place here: the active comp, as a new layer.
            if (here) {
                c = activeComp();
                if (!c) { SCN.fail("NoActiveComp", "Click a comp first."); }
            } else {
                h = SCN.has(args, "token") && SCN.own(held, args.token) ? held[args.token] : null;
                try { path = p.file ? String(p.file.fsName) : null; } catch (e) { path = null; }
                if (h && SCN.has(args, "comp_id") && alive(h.comp) && h.project === SCN.core.projectToken() && h.comp.id === args.comp_id) { c = h.comp; }
                else if (h && (!alive(h.comp) || h.project !== SCN.core.projectToken())) {
                    // the comp held at the click is no longer in the open project (no longer valid, or the project token
                    // changed since the hold: another project is open). A saved project at another path is
                    // another project; otherwise (an unsaved project, or the same path) the comp is said to be gone: an
                    // unsaved project cannot be told apart from another one opened since
                    if (SCN.has(args, "project_path") && path !== args.project_path) { gone("ProjectNotOpen"); }
                    gone("CompGone");
                } else {
                    if (!SCN.has(args, "project_path") || path === null || path !== args.project_path) { gone("ProjectNotOpen"); }
                    c = SCN.has(args, "comp_id") ? SCN.core.itemById(args.comp_id) : null;
                    if (!(c instanceof CompItem)) { gone("CompGone"); }
                }
                if (mode !== "new") {
                    l = SCN.has(args, "layer_id") ? SCN.core.layerIn(c, args.layer_id) : null;
                    if (!l) { gone("LayerGone"); }
                }
            }
            // ---- the tag, from the panel's ledger; origin and plugin version are written by the bridge
            for (i = 0; i < TAG.length; i++) {
                if (!SCN.has(args.tag, TAG[i][0])) { continue; }
                v = args.tag[TAG[i][0]];
                if (TAG[i][1] === "cu_quoted" || TAG[i][1] === "cu_charged") {
                    if (typeof v !== "number" && typeof v !== "string") { continue; }
                    v = SCN.cap(String(v), 24);
                }
                prov[TAG[i][1]] = v;
            }
            out.comp_id = c.id; out.comp_name = SCN.cap(c.name, NAME);
            if (mode === "replace") {
                sub = { comp_id: c.id, layer_id: l.id, path: args.path, kind: args.kind, fit: "cover", provenance: prov };
                res = SCN.tools.swap_placeholder(sub, ctx);                     // its group: "Scenario: Replace placeholder"
                out.layer_id = l.id; out.warnings = res.warnings; out.changes = res.changes;
                return out;
            }
            sub = { path: args.path, kind: args.kind, comp_id: c.id, fit: mode === "new" ? "cover" : "none", provenance: prov };
            if (args.alpha_lift === true) { sub.alpha_lift = [true]; }
            if (SCN.has(args, "fps")) { sub.probed_fps = args.fps; }
            state = SCN.session.state(c);
            res = SCN.tools.import_result(sub, renamed(ctx, "Place " + args.kind));
            out.warnings = res.warnings; out.changes = res.changes; out.item_id = res.item_ids[0];
            // the layer is new: what follows leaves with it when the call fails
            try {
                x = SCN.core.layerIn(c, res.layer_ids[0]);
                if (!x) { SCN.fail("Internal", "The new layer was not found."); }
                ctx.fault("arrange");
                if (mode === "above") { over(x, l, c, out); } else { span(x, c.workAreaStart, c.workAreaStart + c.workAreaDuration); }
            } finally { SCN.session.restore(state); }
            out.layer_id = x.id;
            return out;
        };
    })();
