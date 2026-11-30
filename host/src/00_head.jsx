// Scenario for After Effects: bridge and host kit. ExtendScript (ES3), one file, one function scope.
// Built from after-effects-plugin/host/src by host/build.py: edit the sources, not this file.
// It runs named tool functions for job files that are strict JSON. It evaluates no text, and no tool saves, closes,
// opens or creates a project.
    var VERSION = "@VERSION@", PROTOCOL = /*@PROTOCOL@*/0;
    var SCN = { version: VERSION, protocol: PROTOCOL, tools: {}, ptools: {},
        panel: { signed_in: null, project_name: null, uncertain_jobs: null, panel_version: null, price_checks_stopped: false } };
    // fail(type, message, details): every error a tool raises carries a type from shared/errors.json
    SCN.fail = function (type, message, details) {
        var e = new Error(String(message));
        e.scnType = type; e.scnDetails = details || null;
        throw e;
    };
    SCN.has = function (o, k) { return o !== null && o !== undefined && Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined && o[k] !== null; };
    SCN.inList = function (list, v) { var i; for (i = 0; i < list.length; i++) { if (list[i] === v) { return true; } } return false; };
    SCN.own = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };
    SCN.plain = function (v) { return v !== null && typeof v === "object" && !(v instanceof Array) && v.constructor === Object; };
    SCN.now = function () { return (new Date()).getTime(); };
    // the plugin's data folder: mailbox, work files, imports. Separate from the skills' test bridge (AEAgentBridge).
    SCN.root = function () { return Folder.userData.fsName + "/Scenario/After Effects"; };
    // cap(s, n, flag): strings read from a project are capped before they go to an agent; flag.truncated says so
    SCN.cap = function (s, n, flag) {
        s = String(s === null || s === undefined ? "" : s);
        if (s.length > n) { if (flag) { flag.truncated = true; } return s.substring(0, n); }
        return s;
    };
    // name(s): a name read from a project, quoted in an error message: 64 characters, no control character, no lone surrogate.
    // Names are data from someone else's file and an error message is read by an agent.
    SCN.name = function (s) {
        var out = "", i, c, n;
        s = String(s === null || s === undefined ? "" : s);
        n = Math.min(s.length, 64);
        for (i = 0; i < n; i++) {
            c = s.charCodeAt(i);
            if (c < 32 || c === 127) { out += "?"; }
            else if (c >= 0xD800 && c <= 0xDBFF) {
                if (i + 1 < n && s.charCodeAt(i + 1) >= 0xDC00 && s.charCodeAt(i + 1) <= 0xDFFF) { out += s.charAt(i) + s.charAt(i + 1); i++; } else { out += "?"; }
            }
            else if (c >= 0xDC00 && c <= 0xDFFF) { out += "?"; }
            else { out += s.charAt(i); }
        }
        return "'" + out + (s.length > 64 ? "..." : "") + "'";
    };
    // host calls and their argument schemas, generated from the catalog (server/src/scenario_after_effects/catalog.py)
    SCN.host = /*@HOST@*/null;
    // the panel's own calls and the messages of the errors only they answer (catalog.py, PANEL)
    SCN.phost = /*@PANEL@*/null;
    SCN.pmsg = /*@PANEL_MESSAGES@*/null;
    // messages of the errors the bridge loop raises itself (shared/errors.json), and limits from the catalog
    SCN.msg = /*@MESSAGES@*/null;
    SCN.maxRenders = /*@MAX_RENDERS@*/0;
    SCN.hardReserveMs = /*@HARD_RESERVE_MS@*/0;
    // noPaths(s): After Effects' own error text can name a file of the project; a path in it is replaced before the text
    // reaches an agent (from a slash, a ~ or a drive letter to the next quote or the end of the line)
    SCN.noPaths = function (s) {
        return String(s).replace(/(^|[\s"'(=:])(~?\/|[A-Za-z]:\\)[^"'\r\n]*/g, "$1(a path)");
    };
    SCN.lastCompRef = null;                               // the comp object itself: it stops being valid when its project closes
    SCN.lastComp = null;                                  // id of the last comp that was active (the Project panel takes focus away)
    SCN.projectRef = null;                                // the root folder of the project the token below was made for
    SCN.projectPath = null;                               // and that project's file path, once it has one
    SCN.projectToken = null;                              // names the open project for the jobs of one call (SCN.core.projectToken)
    SCN.projectSeq = 0;
    SCN.locks = 0;                                        // locks written off and on by the tool that is running (the undo wrapper reads it)
