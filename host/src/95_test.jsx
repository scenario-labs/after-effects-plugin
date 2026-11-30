    // ---- TEST BUILD ONLY (host/build.py --test). Never in the file that is installed: the release check refuses it. ------
    // Fault points let a test fail a tool at a named step, to drive the rollback paths with no real failure. The kit is
    // exposed so the suite can test each part alone.
    SCN.test = true;
    SCN.faults = {};
    SCN.faultAt = function (tool, step) {
        var key = tool + ":" + step;
        if (SCN.own(SCN.faults, key) && SCN.faults[key] > 0) {
            SCN.faults[key]--;
            SCN.fail("Internal", "Fault point " + key + ".");
        }
    };
    // published only when this load installs its bridge (99_tail.jsx): a second load of the same version keeps the kit the
    // running bridge uses, so a fault armed after it still fires
    SCN.installed = function () { g.__scenarioAETest = SCN; };
