    // ---- Working inside a project someone else has open -------------------------------------------------------------
    SCN.session = (function () {
        // state(c): time, work area and selection of the comp the tool works in (the active comp when none is given). Taken
        // before a tool's change, given to restore() inside its undo group. A layer added to a comp selects it there, and that
        // comp need not be the active one.
        function state(c) {
            var a = c instanceof CompItem ? c : app.project.activeItem, s = { compId: null, time: null, workArea: null, selected: [] }, i, sel;
            if (a instanceof CompItem) {
                s.compId = a.id; s.time = a.time; s.workArea = [a.workAreaStart, a.workAreaDuration];
                sel = a.selectedLayers;
                for (i = 0; i < sel.length; i++) { s.selected.push(sel[i].id); }
            }
            return s;
        }
        // restore(s): time, work area and layer selection of that comp, each written only when it differs. Layers are found
        // by id; one that no longer exists is skipped.
        function restore(s) {
            var c, i, l, want = {}, sel, same = true, done = [];
            if (!s || s.compId === null) { return done; }
            c = SCN.core.itemById(s.compId);
            if (!(c instanceof CompItem)) { return done; }
            if (c.time !== s.time) { c.time = s.time; done.push("time"); }
            if (c.workAreaStart !== s.workArea[0] || c.workAreaDuration !== s.workArea[1]) {
                c.workAreaStart = s.workArea[0]; c.workAreaDuration = s.workArea[1]; done.push("work_area");
            }
            for (i = 0; i < s.selected.length; i++) { want[s.selected[i]] = true; }
            sel = c.selectedLayers;
            if (sel.length !== s.selected.length) { same = false; }
            for (i = 0; same && i < sel.length; i++) { if (!want[sel[i].id]) { same = false; } }
            if (!same) {
                for (i = 1; i <= c.numLayers; i++) {
                    l = c.layer(i);
                    if (l.selected !== !!want[l.id]) { try { l.selected = !!want[l.id]; } catch (e) {} }
                }
                done.push("selection");
            }
            return done;
        }
        // alone(c, keep): show the layers of keep (a map of layer ids) alone. Cameras and lights stay as they are; every
        // other layer is hidden; solo flags are cleared so they cannot hide what is asked for. Locked layers are unlocked
        // for the write. Returns back(), which writes every flag back: the tool calls it itself, Undo is not relied on.
        // back.failed names the first layer that is not as asked after the writes (a write After Effects refused, or one
        // that did not take): the caller passes back to sure() before it renders, so no view is taken with it.
        function alone(c, keep) {
            var saved = [], i, l, isKept, wantEnabled, rec, failed = null;
            for (i = 1; i <= c.numLayers; i++) {
                l = c.layer(i);
                if (l instanceof CameraLayer || l instanceof LightLayer) { continue; }
                isKept = !!keep[l.id];
                wantEnabled = isKept;
                rec = null;
                try {
                    if (l.enabled !== wantEnabled || l.solo) {
                        // recorded before the first write: a write that raises leaves the record, so back() locks the layer again
                        rec = { id: l.id, enabled: l.enabled, solo: l.solo, locked: l.locked };
                        saved.push(rec);
                        if (l.locked) { l.locked = false; }
                        if (l.solo) { l.solo = false; }
                        if (l.enabled !== wantEnabled) { l.enabled = wantEnabled; }
                    }
                    if (failed === null && (l.enabled !== wantEnabled || l.solo)) { failed = label(l); }
                } catch (e) { if (failed === null) { failed = label(l); } }
            }
            // each flag is written back by itself: one that raises does not keep the others, the lock last, from their turn
            function back() {
                var j, r, x, left = 0, bad;
                for (j = saved.length - 1; j >= 0; j--) {
                    r = saved[j]; x = null; bad = false;
                    try { x = SCN.core.layerIn(c, r.id); } catch (e) { x = null; }
                    if (!x) { left++; continue; }
                    try { if (x.locked) { x.locked = false; } } catch (e0) { bad = true; }
                    try { if (x.enabled !== r.enabled) { x.enabled = r.enabled; } } catch (e1) { bad = true; }
                    try { if (x.solo !== r.solo) { x.solo = r.solo; } } catch (e2) { bad = true; }
                    try { if (x.locked !== r.locked) { x.locked = r.locked; } } catch (e3) { bad = true; }
                    if (bad) { left++; }
                }
                saved = [];
                return left;
            }
            back.count = saved.length;             // how many layers were written: none means the call changed nothing
            back.failed = failed;
            return back;
        }
        function label(l) { var n = "?"; try { n = String(l.name); } catch (e) {} return n; }
        // sure(back, ctx): called before a view is rendered. When a layer is not as asked, every flag is written back and
        // the call fails: a frame taken then would not show what its name says, and a gate would judge the wrong picture.
        function sure(back, ctx) {
            var left;
            if (back.failed === null || back.failed === undefined) { return; }
            left = back();
            if (left > 0 && ctx) { ctx.stay("the visibility of " + left + " layer(s) could not be written back"); }
            SCN.fail("Internal", "After Effects did not let the visibility of layer " + SCN.name(back.failed) + " be set, so no frame was taken.");
        }
        return { state: state, restore: restore, alone: alone, sure: sure, label: label };
    })();
