// Writes the state of the open project to LIVE_OUT. Reads only.
(function () {
    try { LIVE.write(LIVE_OUT, { ok: true, dump: LIVE.dump() }); }
    catch (e) { try { LIVE.write(LIVE_OUT, { ok: false, error: String(e), line: e.line }); } catch (e2) {} }
})();
