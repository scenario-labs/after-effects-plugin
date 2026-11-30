// Runs a named small probe of After Effects itself (measurements of SPEC 10.3). Each probe returns plain data.
(function () {
    var res = { ok: false }, P = {}, name = LIVE_ARGS.probe, a = LIVE_ARGS;
    P.select = function () {
        var c = app.project.itemByID(a.comp), i, l;
        for (i = 1; i <= c.numLayers; i++) { l = c.layer(i); if (!l.locked) { l.selected = false; } }
        for (i = 0; i < a.layers.length; i++) { c.layer(a.layers[i]).selected = true; }
        c.openInViewer();
        return { active: app.project.activeItem ? app.project.activeItem.id : null };
    };
    P.open = function () { app.project.itemByID(a.comp).openInViewer(); return { active: app.project.activeItem ? app.project.activeItem.id : null }; };
    P.touch = function () { var c = app.project.itemByID(a.comp); c.comment = a.text; return { comment: c.comment }; };
    P.settime = function () { var c = app.project.itemByID(a.comp); c.time = a.time; return { time: c.time }; };
    P.info = function () {
        return { version: app.version, build: app.buildName, file: app.project.file ? app.project.file.fsName : null,
            dirty: LIVE.tryGet(function () { return app.project.dirty; }), items: app.project.numItems,
            bridge: (typeof $.global.__scenarioAE), engine: $.engineName };
    };
    try { res.result = P[name](); res.ok = true; } catch (e) { res.error = String(e); res.line = e.line; }
    LIVE.write(LIVE_OUT, res);
})();
