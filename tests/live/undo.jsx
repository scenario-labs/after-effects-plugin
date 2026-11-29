// Runs Edit > Undo once (command 16), as the person would. LIVE_ARGS.redo true runs Edit > Redo (2035) instead.
(function () {
    var res = { ok: false };
    try { app.executeCommand(LIVE_ARGS && LIVE_ARGS.redo ? 2035 : 16); res.ok = true; }
    catch (e) { res.error = String(e); }
    LIVE.write(LIVE_OUT, res);
})();
