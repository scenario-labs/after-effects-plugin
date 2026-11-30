// Builds the live test project in the open (empty, untitled) project, saves it under LIVE_ARGS.aep, then makes one
// unsaved change. Test code: the plugin itself never saves a project. Refuses to run when the open project has items.
(function () {
    var res = { ok: false, made: {} }, p = app.project, A = LIVE_ARGS, main, s, t, n, adj, lk, shy, gd, par, child, lng, fxl, m, shape,
        ph, phl, second, twin1, twin2, ntsc, st, one, k4, c3, cam, l3, adv, flags, so, mt, mtd, au, aul, i, txt = "", pos, f;
    try {
        if (p.numItems !== 0) { res.error = "The open project is not empty: " + p.numItems + " items."; LIVE.write(LIVE_OUT, res); return; }
        app.beginUndoGroup("Live fixture");
        main = p.items.addComp("Main", 1920, 1080, 1, 5, 24);
        s = main.layers.addSolid([0.2, 0.3, 0.5], "BG solid", 1920, 1080, 1, 5);
        t = main.layers.addText("Scenario live test");
        n = main.layers.addNull(5); n.name = "Null parent";
        adj = main.layers.addSolid([1, 1, 1], "Adjustment", 1920, 1080, 1, 5); adj.adjustmentLayer = true;
        shy = main.layers.addSolid([0.5, 0.1, 0.1], "Shy layer", 400, 300, 1, 5); shy.shy = true;
        gd = main.layers.addSolid([0.1, 0.5, 0.1], "Guide layer", 400, 300, 1, 5); gd.guideLayer = true;
        child = main.layers.addSolid([0.8, 0.6, 0.1], "Child of null", 300, 300, 1, 5); child.parent = n;
        lng = main.layers.addSolid([0.3, 0.3, 0.3], "Long comment", 200, 200, 1, 5);
        for (i = 0; i < 399; i++) { txt += "0123456789"; }
        lng.comment = txt;
        fxl = main.layers.addSolid([0.9, 0.2, 0.6], "Effects masks keys", 600, 400, 1, 5);
        fxl.property("ADBE Effect Parade").addProperty("ADBE Gaussian Blur 2");
        m = fxl.property("ADBE Mask Parade").addProperty("ADBE Mask Atom");
        shape = new Shape(); shape.vertices = [[50, 50], [550, 50], [550, 350], [50, 350]]; shape.closed = true;
        m.property("ADBE Mask Shape").setValue(shape);
        pos = fxl.property("ADBE Transform Group").property("ADBE Position");
        pos.setValueAtTime(0, [400, 300]); pos.setValueAtTime(3, [1500, 800]);
        fxl.property("ADBE Transform Group").property("ADBE Opacity").expression = "60 + 20 * Math.sin(time)";
        ph = p.importPlaceholder("Placeholder shot", 1920, 1080, 24, 5);
        phl = main.layers.add(ph); phl.name = "Placeholder layer";
        phl.property("ADBE Effect Parade").addProperty("ADBE Gaussian Blur 2");
        phl.property("ADBE Transform Group").property("ADBE Scale").setValueAtTime(0, [50, 50]);
        phl.property("ADBE Transform Group").property("ADBE Scale").setValueAtTime(4, [60, 60]);
        phl.inPoint = 1; phl.outPoint = 4;
        mt = main.layers.addSolid([1, 1, 1], "Matte", 800, 600, 1, 5);
        mtd = main.layers.addSolid([0.2, 0.8, 0.8], "Matted", 1920, 1080, 1, 5);
        try { mtd.setTrackMatte(mt, TrackMatteType.ALPHA); res.made.matte = true; } catch (e1) { res.made.matte = "ERR " + String(e1); }
        lk = main.layers.addSolid([0.4, 0.4, 0.9], "Locked layer", 300, 200, 1, 5); lk.locked = true;
        second = p.items.addComp("Second use", 1920, 1080, 1, 5, 24);
        second.layers.add(ph);
        twin1 = p.items.addComp("Twin", 1280, 720, 1, 3, 25); twin1.layers.addSolid([0.1, 0.1, 0.1], "Twin A", 1280, 720, 1, 3);
        twin2 = p.items.addComp("Twin", 1280, 720, 1, 3, 25); twin2.layers.addSolid([0.2, 0.2, 0.2], "Twin B", 1280, 720, 1, 3);
        ntsc = p.items.addComp("NTSC 29.97", 1920, 1080, 1, 4, 30000 / 1001);
        ntsc.layers.addSolid([0.6, 0.4, 0.2], "NTSC solid", 1920, 1080, 1, 4);
        ntsc.layers.addText("29.97");
        st = p.items.addComp("Start 1001", 1920, 1080, 1, 4, 24);
        try { st.displayStartFrame = 1001; } catch (e2) { res.made.start = "ERR " + String(e2); }
        st.layers.addSolid([0.3, 0.6, 0.3], "Start solid", 1920, 1080, 1, 4);
        one = p.items.addComp("One frame", 1920, 1080, 1, 1 / 24, 24);
        one.layers.addSolid([0.7, 0.7, 0.2], "One solid", 1920, 1080, 1, 1 / 24);
        k4 = p.items.addComp("UHD 4K", 3840, 2160, 1, 2, 24);
        k4.layers.addSolid([0.2, 0.2, 0.7], "4K solid", 3840, 2160, 1, 2);
        c3 = p.items.addComp("Classic 3D", 1920, 1080, 1, 5, 24);
        l3 = c3.layers.addSolid([0.8, 0.3, 0.3], "3D solid", 800, 600, 1, 5); l3.threeDLayer = true;
        cam = c3.layers.addCamera("Camera 1", [960, 540]);
        adv = p.items.addComp("Advanced 3D", 1920, 1080, 1, 5, 24);
        // on 27.0 "ADBE Advanced 3d" is Classic 3D; Advanced 3D is "ADBE Calder" (host/src/20_core.jsx, RENDERER)
        try { adv.renderer = "ADBE Calder"; } catch (e3) { res.made.adv = "ERR " + String(e3); }
        res.made.renderers = [].concat(adv.renderers);
        res.made.advRenderer = adv.renderer;
        flags = p.items.addComp("Flags", 1920, 1080, 1, 3, 24);
        flags.layers.addSolid([0.1, 0.1, 0.4], "Under", 1920, 1080, 1, 3);
        so = flags.layers.addSolid([0.9, 0.9, 0.1], "Solo one", 600, 600, 1, 3); so.solo = true;
        flags.layers.addSolid([0.9, 0.1, 0.1], "Hidden one", 500, 500, 1, 3).enabled = false;
        if (A.audio) {
            try { au = p.importFile(new ImportOptions(new File(A.audio))); aul = main.layers.add(au); aul.name = "Audio only"; res.made.audio = true; }
            catch (e4) { res.made.audio = "ERR " + String(e4); }
        }
        p.renderQueue.items.add(second);
        main.openInViewer();
        app.endUndoGroup();
        f = new File(A.aep);
        p.save(f);
        res.saved = p.file ? p.file.fsName : null;
        main.comment = "one unsaved change";
        res.dirty = LIVE.tryGet(function () { return p.dirty; });
        res.ids = { main: main.id, second: second.id, twin1: twin1.id, twin2: twin2.id, ntsc: ntsc.id, start: st.id, one: one.id, k4: k4.id,
            classic: c3.id, adv: adv.id, flags: flags.id, placeholder_item: ph.id, placeholder_layer: phl.id, long_comment: lng.id,
            locked: lk.id, bg: s.id, text: t.id, fx: fxl.id, matted: mtd.id };
        res.ok = true;
    } catch (e) { res.error = String(e); res.line = e.line; try { app.endUndoGroup(); } catch (e9) {} }
    LIVE.write(LIVE_OUT, res);
})();
