    // ---- Tools that read ----------------------------------------------------------------------------------------------
    // A tool is fn(args, ctx). args passed the host schema; ctx comes from the bridge (90_bridge.jsx): begin(action) opens the
    // undo group, touch(kind) records a change, overdue() says the call's deadline has passed, fault(step) is the test build's
    // fault point.
    (function () {
        var NAME = 256, MAX_COMPS = 500, MAX_LAYERS = 200, MAX_TAGS = 500;
        function hasTag(x) {
            var f = null;
            try { f = SCN.tags.find(x.comment); } catch (e) { f = null; }
            return !!f && SCN.tags.isScenario(f.tag);
        }
        function num(x, k) { var v = null; try { v = x[k]; } catch (e) { v = null; } return typeof v === "number" && isFinite(v) ? v : null; }
        function flagOf(x, k) { var v = false; try { v = !!x[k]; } catch (e) { v = false; } return v; }
        function layerRow(l, flag) {
            return { id: l.id, name: SCN.cap(l.name, NAME, flag), index: l.index, type: SCN.core.layerType(l), enabled: flagOf(l, "enabled"),
                locked: flagOf(l, "locked"), three_d: flagOf(l, "threeDLayer"), width: num(l, "width"), height: num(l, "height"),
                in_s: num(l, "inPoint"), out_s: num(l, "outPoint"), has_scenario_tag: hasTag(l) };
        }

        // compRow(c, flag): a comp with its layers, top first, 200 at most
        function compRow(c, flag) {
            var n = c.numLayers, rows = [], i;
            for (i = 1; i <= n && i <= MAX_LAYERS; i++) { rows.push(layerRow(c.layer(i), flag)); }
            return { id: c.id, name: SCN.cap(c.name, NAME, flag), width: c.width, height: c.height, pixel_aspect: c.pixelAspect,
                fps: c.frameRate, duration: c.duration, frames: SCN.core.frameCount(c),
                display_start_frame: Math.round(c.displayStartTime * c.frameRate), renderer: SCN.core.rendererName(c), time: c.time,
                work_area: [c.workAreaStart, c.workAreaDuration], has_3d_content: SCN.core.deep3d(c), layer_count: n, layers: rows,
                layers_truncated: n > MAX_LAYERS };
        }

        SCN.tools.scenario_status = function (args, ctx) {
            var p = app.project, out = {}, flag = { truncated: false }, cs, i, a, sel, col = SCN.capture.project(), named, focused = true;
            out.plugin_version = SCN.version;
            out.protocol = SCN.protocol;
            out.after_effects_version = String(app.version);
            out.os = String($.os);
            out.signed_in = SCN.panel.signed_in;
            out.project_name = SCN.panel.project_name;
            out.uncertain_jobs = SCN.panel.uncertain_jobs;
            out.switches = SCN.settings.switches();
            out.project = { name: p.file ? SCN.cap(p.file.displayName, NAME, flag) : null, path: p.file ? String(p.file.fsName) : null,
                token: SCN.core.projectToken(), unsaved_changes: flagOf(p, "dirty"), items: p.numItems, bpc: col.bpc, color_engine: col.color_engine,
                working_space: col.working_space, linearized: col.linearized };
            cs = SCN.core.comps(); out.comps = [];
            for (i = 0; i < cs.length; i++) {
                if (i >= MAX_COMPS) { flag.truncated = true; break; }
                out.comps.push({ id: cs[i].id, name: SCN.cap(cs[i].name, NAME, flag), folder: SCN.cap(SCN.core.folderPath(cs[i]), NAME, flag) });
            }
            // the active comp, or the last one that was: After Effects reports none while the Project panel has focus
            a = p.activeItem;
            if (a instanceof CompItem) { SCN.core.seen(a); }
            else { focused = false; a = SCN.core.remembered(); }
            out.active_comp = null; out.selected_layers = [];
            if (a) {
                out.active_comp = compRow(a, flag);
                out.active_comp.focused = focused;
                sel = a.selectedLayers;
                // the selection is cut at 200 like the layer list, and the cut is said (layers_truncated is about the comp)
                if (sel.length > MAX_LAYERS) { flag.truncated = true; }
                for (i = 0; i < sel.length && i < MAX_LAYERS; i++) {
                    out.selected_layers.push({ id: sel[i].id, name: SCN.cap(sel[i].name, NAME, flag), index: sel[i].index,
                        type: SCN.core.layerType(sel[i]), locked: flagOf(sel[i], "locked"), has_scenario_tag: hasTag(sel[i]) });
                }
            }
            // comp_id: the layers of any comp, for work outside the active one
            if (SCN.has(args, "comp_id")) {
                named = SCN.core.itemById(args.comp_id);
                if (!(named instanceof CompItem)) { SCN.fail("CompNotFound", "No comp has id " + args.comp_id + "."); }
                out.comp = compRow(named, flag);
            }
            out.truncated = flag.truncated;
            return out;
        };

        SCN.tools.read_tags = function (args, ctx) {
            var scope = SCN.has(args, "scope") ? args.scope : "comp", out = { layers: [], items: [] }, flag = { truncated: false }, n = 0, full = false, cs, i, its, f;
            // full: the 500 tags are reached. flag.truncated also says a returned field was cut, which does not stop the scan.
            function room() { if (n >= MAX_TAGS) { flag.truncated = true; full = true; return false; } return true; }
            function layersOf(c) {
                var j, l, t;
                for (j = 1; j <= c.numLayers; j++) {
                    l = c.layer(j); t = null;
                    try { t = SCN.tags.find(l.comment); } catch (e) { t = null; }
                    if (!t || !SCN.tags.isScenario(t.tag)) { continue; }
                    if (!room()) { return; }
                    out.layers.push({ comp_id: c.id, comp_name: SCN.cap(c.name, NAME, flag), layer_id: l.id, layer_name: SCN.cap(l.name, NAME, flag),
                        tag: SCN.tags.capped(t.tag, flag), form: t.form });
                    n++;
                }
            }
            if (scope === "comp") {
                layersOf(SCN.core.findComp(args));
            } else {
                if (SCN.has(args, "comp_id") || SCN.has(args, "comp_name")) { SCN.fail("InvalidParameter", "comp_id and comp_name go with scope comp."); }
                cs = SCN.core.comps();
                for (i = 0; i < cs.length && !full; i++) { layersOf(cs[i]); }
                its = SCN.core.items(function (it) { return !(it instanceof FolderItem); });
                for (i = 0; i < its.length; i++) {
                    f = null;
                    try { f = SCN.tags.find(its[i].comment); } catch (e1) { f = null; }
                    if (!f || !SCN.tags.isScenario(f.tag)) { continue; }
                    if (!room()) { break; }
                    out.items.push({ item_id: its[i].id, name: SCN.cap(its[i].name, NAME, flag), tag: SCN.tags.capped(f.tag, flag), form: f.form });
                    n++;
                }
            }
            out.truncated = flag.truncated;
            return out;
        };

        // export_frames: frames of a comp as PNG files in a folder the server made. With layers: one frame per layer alone, the
        // layer flags changed and written back by this tool inside one undo group. It starts no render after the job's stop
        // time and answers with what it has (incomplete: true).
        SCN.tools.export_frames = function (args, ctx) {
            var c = SCN.core.findComp(args), given = SCN.core.resolveFrames(c, args, 6), dir = SCN.core.captureFolder(args.dir);
            var limit = SCN.has(args, "frame_limit_ms") ? args.frame_limit_ms : 180000, frames = [], seen = {}, layers = null, i, j, keep, back, state;
            var out = SCN.capture.info(c), base = dir.fsName + "/", left = 0, renders, rec;
            // one(file, f, layerId): one render; false when the call's time ran out before or during it
            function one(name, f, layerId) {
                var r;
                if (ctx.overdue()) { return false; }
                ctx.fault("frame");
                try { r = SCN.capture.frame(c, f, new File(base + name), limit, ctx.left); }
                catch (e) { if (e.scnType === "FrameTimeout" && e.scnDetails && e.scnDetails.cut) { return false; } throw e; }
                if (layerId !== null) { r.layer_id = layerId; }
                out.frames.push(r);
                return true;
            }
            if (SCN.has(args, "layer_ids") && SCN.has(args, "layer_names")) { SCN.fail("InvalidParameter", "Give layer_ids or layer_names, not both."); }
            if (SCN.has(args, "layer_ids") || SCN.has(args, "layer_names")) { layers = SCN.core.findLayers(c, args.layer_ids, args.layer_names); }
            for (i = 0; i < given.length; i++) { if (!seen[given[i]]) { seen[given[i]] = true; frames.push(given[i]); } }
            renders = frames.length * (layers ? layers.length : 1);
            if (renders > SCN.maxRenders) {
                SCN.fail("InvalidParameter", "This call asks for " + renders + " renders (frames x layers); at most " + SCN.maxRenders + " per call.");
            }
            out.comp_id = c.id; out.dir = dir.fsName; out.frames = []; out.incomplete = false;
            if (!layers) {
                for (i = 0; i < frames.length && !out.incomplete; i++) {
                    if (!one("frame_" + SCN.capture.pad(frames[i], 5) + ".png", frames[i], null)) { out.incomplete = true; }
                }
                return out;
            }
            state = SCN.session.state(c);
            ctx.begin("Capture");
            try {
                for (j = 0; j < layers.length && !out.incomplete; j++) {
                    keep = {}; keep[layers[j].id] = true;
                    rec = ctx.touch("flag", "layer visibility");
                    back = SCN.session.alone(c, keep);
                    rec.none = back.count === 0;
                    SCN.session.sure(back, ctx);
                    try {
                        for (i = 0; i < frames.length && !out.incomplete; i++) {
                            if (!one("layer_" + layers[j].id + "_frame_" + SCN.capture.pad(frames[i], 5) + ".png", frames[i], layers[j].id)) { out.incomplete = true; }
                        }
                    } finally {
                        left += back();
                    }
                }
            } finally {
                if (left > 0) { ctx.stay("the visibility of " + left + " layer(s) could not be written back"); }
                SCN.session.restore(state);
            }
            return out;
        };
    })();
