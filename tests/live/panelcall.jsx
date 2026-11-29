// Calls the bridge's panel entry point exactly as the panel does: $.global.__scenarioAE.panelCall(name, argsJson).
(function () {
    var res = { ok: false }, g = $.global.__scenarioAE;
    try {
        if (!g || typeof g.panelCall !== "function") { res.error = "The bridge global is not visible from this script engine."; }
        else { res.raw = g.panelCall(LIVE_ARGS.name, LIVE_ARGS.args_json); res.version = g.version; res.ok = true; }
    } catch (e) { res.error = String(e); }
    LIVE.write(LIVE_OUT, res);
})();
