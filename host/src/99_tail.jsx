    // ---- Entry points: three functions and nothing else. poll() is the scheduled task; panelCall(name, argsJson) is what
    // the panel calls; stop() ends the loop. A second load of the same version (the panel's copy) changes nothing; a load of
    // another version replaces the first and takes over its loop.
    (function () {
        var old = g.__scenarioAE, was = false, o = null;
        if (old && old.version === SCN.version && typeof old.panelCall === "function") { return; }
        // price checks stopped by the bridge it replaces stay stopped: the latch lasts until After Effects quits (panel_state, 90_bridge.jsx)
        if (old && typeof old.panelCall === "function") {
            try { o = SCN.json.parseObject(String(old.panelCall("ping")), 65536); } catch (e0) { o = null; }
            if (o && SCN.plain(o.result) && SCN.plain(o.result.panel) && o.result.panel.price_checks_stopped === true) { SCN.panel.price_checks_stopped = true; }
        }
        if (old && typeof old.stop === "function") { try { was = old.stop() === true; } catch (e) { was = false; } }
        g.__scenarioAE = { version: SCN.version, protocol: SCN.protocol, poll: SCN.bridge.poll, panelCall: SCN.bridge.panelCall, stop: SCN.bridge.stop };
        // the test build publishes its kit here, with the bridge it belongs to (95_test.jsx)
        if (typeof SCN.installed === "function") { SCN.installed(); }
        SCN.bridge.start(was);
    })();
})($.global);
