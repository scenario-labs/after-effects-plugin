    // ---- Entry points: three functions and nothing else. poll() is the scheduled task; panelCall(name, argsJson) is what
    // the panel calls; stop() ends the loop. A second load of the same version (the panel's copy) changes nothing; a load of
    // another version replaces the first and takes over its loop.
    (function () {
        var old = g.__scenarioAE, was = false;
        if (old && old.version === SCN.version && typeof old.panelCall === "function") { return; }
        if (old && typeof old.stop === "function") { try { was = old.stop() === true; } catch (e) { was = false; } }
        g.__scenarioAE = { version: SCN.version, protocol: SCN.protocol, poll: SCN.bridge.poll, panelCall: SCN.bridge.panelCall, stop: SCN.bridge.stop };
        SCN.bridge.start(was);
    })();
})($.global);
