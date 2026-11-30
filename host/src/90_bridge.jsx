    // ---- Bridge: the mailbox loop, the panel's entry point, the undo wrapper (SPEC 2.1, 2.2, 4.1) ---------------------------
    // One job at a time, on After Effects' main thread. A job leaves the inbox before it runs. No text is evaluated: a job
    // names a tool of SCN.tools and its arguments pass that tool's host schema.
    SCN.bridge = (function () {
        var JOB_FILE = /^([0-9]{13}-[0-9a-f]{8})\.json$/, CALL_ID = /^[0-9]{13}-[0-9a-f]{8}$/, AE_PROCESS = /\/MacOS\/After Effects\s*$/;
        var MAX_BYTES = 262144, MAX_RESULT = 8388608, POLL_MS = 300, BEAT_MS = 2000, OWNER_MS = 10000, STALE_MS = 6000, GRACE_MS = 60000, DAY_MS = 86400000;
        var KEEP = 200, BATCH = 50;
        var FOLDERS = ["inbox", "running", "outbox", "done", "failed", "work", "imports", "panel", "clients"];
        var JOB_KEYS = ["v", "id", "call", "tool", "args", "client", "created", "expires", "stop_at"];
        // kinds of change. UNDOABLE: taken back by Edit > Undo (measured). SELF: the tool writes it back itself on every path
        // and reports what it could not (ctx.stay). Any other kind (a comment, a renderer) needs a restore function for
        // a failed call, or it stays: Edit > Undo taking such a kind back was measured after a finished call only
        // (RECORDED, below), so no answer about a failed call promises it.
        // How a failed call is taken back (build review rounds 1 to 3):
        //   no change of an undoable kind is in the project (none was recorded, or the first write raised before it
        //     landed): no Edit > Undo runs. The group may hold no write, and Undo would then take back the person's own
        //     last step. Changes of another kind are written back by hand inside the group;
        //   changes of an undoable kind: the group is closed, Edit > Undo runs once, and each change is then looked at
        //     through objects looked up again by id. One that is still there, or that cannot be looked at, means Undo did
        //     not take the group back: the answer says so (partial) and nothing more is written, so Edit > Redo stays;
        //   a comment still there once Undo took the rest back is written back by its own function in a step of its own
        //     ("... Restore");
        //   a renderer still switched once Undo took the rest back is left as it is and reported (partial). Writing it back
        //     would leave Edit > Redo able to bring a model layer of the call back into a Classic comp, which raises a
        //     dialog when a script does it (measured). After a finished call a renderer switch is part of the step
        //     (measured live, 2026-11-26); after a failed call it was not measured.
        // A lock written off and on inside a group (SCN.locks) is a write the group may record: the step is then named, so
        // the person's next Undo is not met by a lock step nobody told them about. This covers lock pairs only. A comment
        // written and written back by hand in a group that holds nothing else is not named. After Effects records a comment
        // write (measured live after a finished call), so that group may stay in the history as a step that changes
        // nothing, which the person's next Undo takes first (docs/KNOWN_LIMITATIONS.md).
        // item_add is a comp made by a tool (a fit comp, the probe's copy): the skills' swap test counted its fit comps among
        // the items one Undo removed.
        // RECORDED (measured live in After Effects 27.0x78, 2026-11-26, evidence/live/ 31, 36, 44, 45): after a call that
        // finished, one Edit > Undo takes back a comment written on a layer or an item and a renderer switch, with the
        // rest of the group. The step is then named and no warning is given. Only the finished call was measured: a
        // failed call keeps the rules above.
        var UNDOABLE = { "import": 1, layer_add: 1, replace_source: 1, property: 1, item_add: 1 }, SELF = { flag: 1 }, AFTER_UNDO_STAYS = { renderer: 1 };
        var RECORDED = { comment: 1, renderer: 1 };
        var IS_MAC = String($.os).toLowerCase().indexOf("mac") === 0;
        var st = { instance: SCN.now() + "-" + Math.floor(Math.random() * 1e9), started: SCN.now(), pid: undefined, owner: false,
            nextOwnerCheck: 0, lastBeat: 0, job: null, task: null, busy: false, skip: {}, fails: {},
            counts: { done: 0, failed: 0, rejected: 0 }, lastError: null };
        var PANEL;

        // ---- files
        function dir(name) { return SCN.root() + "/" + name; }
        function leaf(f) { var n; try { n = decodeURI(f.name); } catch (e) { n = String(f.name); } return n; }
        function has(folder, id, suffix) { return (new File(dir(folder) + "/" + id + (suffix || ".json"))).exists; }
        function read(f) {
            var s;
            f.encoding = "UTF-8";
            if (!f.open("r")) { throw new Error("cannot open a mailbox file"); }
            try { s = f.read(); } finally { f.close(); }
            return String(s);
        }
        // write(path, text): a reader never sees half a file: write beside, then rename. The text is ASCII (SCN.json.stringify).
        function write(path, text) {
            var cut = path.lastIndexOf("/"), tmp = new File(path + ".tmp"), dst = new File(path), ok = false, closed = false;
            tmp.encoding = "UTF-8"; tmp.lineFeed = "Unix";
            if (!tmp.open("w")) { throw new Error("cannot write in the mailbox"); }
            // a full disk can show only when the file is closed: a failed close is a failed write
            try { ok = tmp.write(text); } finally { closed = tmp.close(); }
            if (!ok || !closed) { try { tmp.remove(); } catch (e) {} throw new Error("a mailbox write failed"); }
            if (dst.exists) { dst.remove(); }
            if (!tmp.rename(path.substring(cut + 1))) { throw new Error("cannot rename a mailbox file"); }
        }
        function list(folder) {
            var found = null, out = [], i;
            try { found = (new Folder(dir(folder))).getFiles("*.json"); } catch (e) { found = null; }
            for (i = 0; found && i < found.length; i++) { if (found[i] instanceof File) { out.push(found[i]); } }
            return out;
        }
        function trim(folder) {
            var files = list(folder), names = [], by = {}, i, n;
            if (files.length <= KEEP) { return; }
            for (i = 0; i < files.length; i++) { n = leaf(files[i]); names.push(n); by[n] = files[i]; }
            names.sort();
            for (i = 0; i < names.length - KEEP; i++) { try { by[names[i]].remove(); } catch (e) {} }
        }

        // ---- who owns the mailbox
        function prefOn() {
            try { return app.preferences.getPrefAsLong("Main Pref Section v2", "Pref_SCRIPTING_FILE_NETWORK_SECURITY") === 1; } catch (e) { return true; }
        }
        // me(): this process, read from the shell After Effects starts (a constant command). macOS only.
        function me() {
            var out, m;
            if (!IS_MAC) { return null; }
            try { out = String(system.callSystem("/bin/ps -o pid=,comm= -p $PPID")); } catch (e) { return null; }
            m = /^\s*([0-9]+)\s+(.*\S)\s*$/.exec(out);
            return m ? { pid: Number(m[1]), comm: m[2] } : null;
        }
        function alive(pid) {
            var out;
            if (!IS_MAC || typeof pid !== "number" || pid !== Math.floor(pid) || pid < 2 || pid > 99999999) { return false; }
            try { out = String(system.callSystem("/bin/ps -o comm= -p " + pid)); } catch (e) { return false; }
            return AE_PROCESS.test(out);
        }
        // ownerCheck(now): one After Effects owns the mailbox. Another instance stands by while the owner's heartbeat is under
        // 6 s old, or its job is not more than 60 s past its deadline, or its process is still an After Effects.
        function ownerCheck(now) {
            var f = new File(dir("status.json")), s = null, age;
            st.nextOwnerCheck = now + OWNER_MS;
            if (f.exists && !f.alias && f.length > 0 && f.length < 65536) { try { s = SCN.json.parseObject(read(f), 65536); } catch (e) { s = null; } }
            if (!s || s.instance === st.instance || (st.pid !== null && s.pid === st.pid)) { st.owner = true; return; }
            age = now - Number(s.heartbeat);
            if (age >= 0 && age < STALE_MS) { st.owner = false; return; }
            // an owner that already holds the mailbox keeps it unless the other one is fresh
            if (st.owner) { return; }
            if (SCN.plain(s.job) && typeof s.job.expires === "number" && now <= s.job.expires + GRACE_MS) { return; }
            if (alive(s.pid)) { return; }
            st.owner = true;
        }
        function beat(now, force) {
            var a;
            if (!force && now - st.lastBeat < BEAT_MS) { return; }
            st.lastBeat = now;
            try { a = app.project.activeItem; if (a instanceof CompItem) { SCN.core.seen(a); } } catch (e) {}
            write(dir("status.json"), SCN.json.stringify({ v: SCN.protocol, version: SCN.version, instance: st.instance, pid: st.pid,
                started: st.started, heartbeat: now, state: st.job ? "running" : "idle", job: st.job, switches: SCN.settings.switches(),
                after_effects_version: String(app.version), counts: st.counts }));
        }

        // ---- results
        function envelope(id, tool, started) {
            return { v: SCN.protocol, id: id, tool: tool, ok: false, outcome: "not_started", changed: false, undo_name: null, stayed: [], started: started, finished: null };
        }
        function refuse(env, type, message) {
            env.ok = false; env.error = { type: type, message: message }; env.finished = SCN.now();
            return env;
        }
        function errorOf(e, tool) {
            var o;
            if (e && e.scnType) {
                o = { type: String(e.scnType), message: SCN.cap(e.message, 600) };
                if (e.scnDetails) { o.details = e.scnDetails; }
                return o;
            }
            return { type: "Internal", message: "After Effects raised an error in " + tool + ": " + SCN.cap(SCN.noPaths(e && e.message !== undefined ? e.message : e), 300) +
                (e && e.line ? " (line " + e.line + ")" : "") };
        }
        // record(job, env): what done/ and failed/ keep: no argument, no result, so no prompt and no path
        function record(job, env) {
            return { id: env.id, tool: env.tool, client: job && typeof job.client === "string" ? SCN.cap(job.client, 128) : null,
                created: job && typeof job.created === "number" ? job.created : null, started: env.started, finished: env.finished, ok: env.ok,
                error_type: env.ok ? null : env.error.type, outcome: env.outcome, changed: env.changed };
        }
        // byHand(list, stays): each change written back by its own function, last first; what cannot be is listed. A restore
        // that returns is followed by the change's look: a write that raised nothing and did not take is listed too.
        function byHand(list, stays) {
            var j, x;
            for (j = list.length - 1; j >= 0; j--) {
                x = list[j];
                if (SELF[x.kind]) { continue; }
                if (x.restore) { try { x.restore(); if (!x.still || !present(x)) { continue; } } catch (e) {} }
                stays.push(SCN.cap(x.what, 200));
            }
        }
        // present(x): true while the change is in the project. A look that raises counts as still there: the look exists
        // for the case where Undo misbehaves, so it never reports "taken back" on something it could not read.
        function present(x) {
            var is = true;
            if (!x.still) { return true; }
            try { is = !!x.still(); } catch (e) { is = true; }
            return is;
        }
        // undoStep(name, list, stays): Edit > Undo for a group just closed, then a look at each change. true when nothing is left.
        function undoStep(name, list, stays) {
            var j, left = [];
            try { app.executeCommand(16); } catch (e) { stays.push("Edit > Undo did not run: '" + name + "' is still in the project"); return false; }
            for (j = 0; j < list.length; j++) {
                if (SELF[list[j].kind] || !list[j].still) { continue; }
                if (present(list[j])) { left.push(list[j]); }
            }
            if (!left.length) { return true; }
            // nothing more is written here: a new change would clear Edit > Redo, the person's way back
            stays.push("Edit > Undo ran and did not take '" + name + "' back; it may have taken back the step before it, which Edit > Redo puts back");
            for (j = 0; j < left.length; j++) { stays.push(SCN.cap(left[j].what, 200)); }
            return false;
        }
        // revert(group, prefix, real, stays, flagged): take back the changes of a group that is still open (see the rules
        // above). Returns the name of the step this leaves on top of the history, or null when it leaves none it can name.
        function revert(group, prefix, real, stays, flagged) {
            var hard = [], soft = [], left = [], j, any = false, before, kept = 0;
            for (j = 0; j < real.length; j++) { if (UNDOABLE[real[j].kind]) { hard.push(real[j]); } else { soft.push(real[j]); } }
            for (j = 0; j < hard.length; j++) { if (present(hard[j])) { any = true; } }
            if (!any) {
                byHand(soft, stays);
                try { app.endUndoGroup(); } catch (e) {}
                return flagged || SCN.locks > 0 ? group : null;
            }
            try { app.endUndoGroup(); } catch (e1) {}
            if (!undoStep(group, hard, stays)) {
                for (j = 0; j < soft.length; j++) { if (present(soft[j])) { stays.push(SCN.cap(soft[j].what, 200)); } }
                return group;
            }
            for (j = 0; j < soft.length; j++) {
                if (!present(soft[j])) { continue; }
                if (AFTER_UNDO_STAYS[soft[j].kind]) { stays.push(SCN.cap(soft[j].what, 200)); kept++; }
                else { left.push(soft[j]); }
            }
            if (left.length) {
                before = SCN.locks;
                try { app.beginUndoGroup(prefix + "Restore"); } catch (e2) {}
                byHand(left, stays);
                try { app.endUndoGroup(); } catch (e3) {}
            }
            // the renderer is said to be all that is left only when nothing else of the call stayed
            if (kept > 0 && stays.length === kept) {
                for (j = 0; j < kept; j++) { stays[j] = SCN.cap(stays[j] + "; nothing else of the call is left in the project", 200); }
            }
            if (left.length && SCN.locks > before) { return prefix + "Restore"; }
            return null;
        }
        function clientName(s) {
            var out = "", i, c;
            s = String(s);
            for (i = 0; i < s.length && out.length < 48; i++) {
                c = s.charAt(i);
                if ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c === " " || c === "." || c === "_" || c === "-") { out += c; }
            }
            return out === "" ? "unknown" : out;
        }

        // ---- one call of one tool: arguments, class, switch, undo group, rollback (the same path for a job and for the panel)
        // execute(..., own): own is true for one of the panel's own calls (SCN.ptools), which only panelCall can reach
        function execute(env, tool, args, origin, expires, stopAt, own) {
            var hosts = own === true ? SCN.phost : SCN.host, fns = own === true ? SCN.ptools : SCN.tools;
            var host = SCN.own(hosts, tool) ? hosts[tool] : null, fn = SCN.own(fns, tool) ? fns[tool] : null;
            var prefix = origin === "person" ? "Scenario: " : "Scenario agent: ";
            var cls, i, group = null, touched = [], real = [], stays = [], result, err = null, quiet = false, anyUndo = false, recorded = false, flagged = false, soft = [], ctx;
            if (!host || typeof fn !== "function") { return refuse(env, "InvalidParameter", "This bridge has no tool of that name."); }
            if (!host.inputSchema) { return refuse(env, "Internal", "This tool has no argument schema in this build."); }
            try { SCN.schema.check(host.inputSchema, args, "args"); } catch (e0) { env.error = errorOf(e0, tool); env.finished = SCN.now(); return env; }
            cls = host["class"];
            if (cls === "read") { for (i = 0; i < host.capture_if.length; i++) { if (SCN.has(args, host.capture_if[i])) { cls = "capture"; } } }
            if (origin !== "person" && cls !== "read" && !SCN.settings.get("agents_may_modify")) { return refuse(env, "SwitchOff", SCN.msg.SwitchOff); }
            // a job that names a project works only in that project: the one open when the call started (build review round 3)
            if (SCN.has(args, "project_token") && args.project_token !== SCN.core.projectToken()) { return refuse(env, "ProjectChanged", SCN.msg.ProjectChanged); }
            ctx = {
                origin: origin, id: env.id, call: st.job ? st.job.call : null, tool: tool, cls: cls,
                begin: function (action) {
                    if (cls === "read") { SCN.fail("Internal", "A reading tool opened an undo group."); }
                    if (group !== null) { SCN.fail("Internal", "A tool opened two undo groups."); }
                    group = prefix + action;
                    app.beginUndoGroup(group);
                },
                // touch(kind, what, restore, still): called BEFORE the write it covers, so a write that fails half way is taken
                // back too. restore() writes the change back by hand; still() is true while the change is in the project.
                // It returns the record: a tool that finds it had nothing to write sets none on it (a capture whose layers
                // were already as asked), so no step is named for a group that holds no write.
                touch: function (kind, what, restore, still) {
                    var rec = { kind: kind, what: what || kind, restore: restore || null, still: still || null, none: false };
                    if (group === null) { SCN.fail("Internal", "A change was made outside the undo group."); }
                    touched.push(rec);
                    return rec;
                },
                stay: function (what) { stays.push(SCN.cap(what, 200)); },
                // takeBack(): close the group now and take it back in the same job (a probe: nothing it made may stay). Undo
                // runs only when the group holds a change and every change is of an undoable kind; otherwise each change is
                // restored by its own function, and what cannot be is reported.
                takeBack: function () {
                    var j, mine = [];
                    if (group === null) { return; }
                    for (j = 0; j < touched.length; j++) { if (!SELF[touched[j].kind]) { mine.push(touched[j]); } }
                    if (mine.length) { revert(group, prefix, mine, stays, false); }
                    else { try { app.endUndoGroup(); } catch (e7) {} }
                    group = null; touched = [];
                },
                overdue: function () { var lim = stopAt || expires; return !!lim && SCN.now() >= lim; },
                left: function () { return expires ? expires - SCN.hardReserveMs - SCN.now() : 1e12; },
                fault: function (step) { if (SCN.faultAt) { SCN.faultAt(tool, step); } }
            };
            try { app.beginSuppressDialogs(); quiet = true; } catch (e1) {}
            SCN.locks = 0;
            try { result = fn(args, ctx); } catch (e2) { err = e2; }
            for (i = 0; i < touched.length; i++) {
                if (SELF[touched[i].kind]) { if (touched[i].none !== true) { flagged = true; } continue; }
                real.push(touched[i]);
                if (UNDOABLE[touched[i].kind]) { anyUndo = true; } else if (RECORDED[touched[i].kind]) { recorded = true; } else { soft.push(SCN.cap(touched[i].what, 120)); }
            }
            if (err === null) {
                if (group !== null) { try { app.endUndoGroup(); } catch (e3) {} }
                env.ok = true; env.result = result;
                env.outcome = stays.length ? "partial" : (cls === "change" ? "committed" : null);
                env.changed = real.length > 0 || stays.length > 0;
                // a step is named only when the group holds a write Edit > Undo is measured to record: a change of an
                // undoable kind, or a visibility flag the tool really wrote. What Undo is not known to take back is said in
                // a warning
                env.undo_name = group !== null && (anyUndo || recorded || flagged || SCN.locks > 0) ? group : null;
                if (soft.length && SCN.plain(result) && result.warnings instanceof Array) {
                    result.warnings.push({ code: "no_undo_step", message: "Edit > Undo is not known to take back: " + SCN.cap(soft.join("; "), 300) +
                        " (not measured in After Effects 27.0)." + (anyUndo ? " The step named in undo_name covers the other changes of the call." : "") });
                }
            } else {
                env.ok = false; env.error = errorOf(err, tool);
                if (group === null) { env.outcome = stays.length ? "partial" : "not_started"; }
                else if (real.length === 0) {
                    try { app.endUndoGroup(); } catch (e4) {}
                    env.undo_name = flagged || SCN.locks > 0 ? group : null;
                } else { env.undo_name = revert(group, prefix, real, stays, flagged); }
                if (group !== null) { env.outcome = stays.length ? "partial" : "rolled_back"; }
                env.changed = stays.length > 0;
            }
            env.stayed = stays;
            if (quiet) { try { app.endSuppressDialogs(false); } catch (e9) {} }
            env.finished = SCN.now();
            return env;
        }

        // ---- the mailbox
        // reject(f, name, why): an entry that is never opened. A move would read it (ExtendScript moves by copy), so it is
        // renamed in place, out of the *.json listing; the server moves rejected entries out of the inbox.
        function reject(f, name, why) {
            var ok = false;
            st.counts.rejected++;
            try { ok = f.rename("rejected-" + SCN.now() + "-" + st.counts.rejected + ".rejected"); } catch (e) { ok = false; }
            if (!ok) { st.skip[name] = true; }
            try { write(dir("failed") + "/" + SCN.now() + "-" + st.counts.rejected + ".rejected.json", SCN.json.stringify({ name: SCN.cap(name, 128), reason: why, at: SCN.now() })); } catch (e1) {}
        }
        function finish(name, run, job, env) {
            st.job = null;
            if (env.finished === null) { env.finished = SCN.now(); }
            // without its result file a job stays in running/ and is reported at the next start
            try { write(dir("outbox") + "/" + name, SCN.json.stringify(env)); }
            catch (e) { st.lastError = "result not written: " + SCN.cap(String(e), 200); try { beat(SCN.now(), true); } catch (e0) {} return; }
            try { write(dir(env.ok ? "done" : "failed") + "/" + name, SCN.json.stringify(record(job, env))); } catch (e1) {}
            try { run.remove(); } catch (e2) {}
            st.counts[env.ok ? "done" : "failed"]++;
            if ((st.counts.done + st.counts.failed) % 20 === 0) { trim("done"); trim("failed"); }
            beat(SCN.now(), true);
        }
        function admit(job, env) {
            var k, now = SCN.now();
            for (k in job) { if (SCN.own(job, k) && !SCN.inList(JOB_KEYS, k)) { return refuse(env, "BadJson", SCN.msg.BadJson); } }
            if (job.v !== SCN.protocol) {
                return refuse(env, "VersionMismatch", "The server speaks protocol " + SCN.cap(job.v, 16) + " and the bridge inside After Effects protocol " + SCN.protocol +
                    " (bridge version " + SCN.version + "). Restart After Effects.");
            }
            if (job.id !== env.id || typeof job.call !== "string" || !CALL_ID.test(job.call) || typeof job.tool !== "string" || !SCN.plain(job.args) || typeof job.client !== "string" ||
                    typeof job.created !== "number" || typeof job.expires !== "number" || (SCN.has(job, "stop_at") && typeof job.stop_at !== "number")) {
                return refuse(env, "BadJson", SCN.msg.BadJson);
            }
            env.tool = SCN.cap(job.tool, 64);
            if (now > job.expires || now - Number(env.id.substring(0, 13)) > DAY_MS) { return refuse(env, "Expired", SCN.msg.Expired); }
            st.job = { id: env.id, call: job.call, tool: env.tool, started: env.started, expires: job.expires };
            // a status file that cannot be written here must not leave the job named as running for good: nothing would be
            // taken from the mailbox after it. The job is answered, not run.
            try { beat(now, true); }
            catch (e) { st.job = null; st.lastError = "status not written: " + SCN.cap(String(e), 200); return refuse(env, "Internal", "The bridge could not write its status file, so the call was not run. Nothing was changed."); }
            return execute(env, job.tool, job.args, "agent:" + clientName(job.client), job.expires, SCN.has(job, "stop_at") ? job.stop_at : null);
        }
        function runJob(id, name, run) {
            var env = envelope(id, null, SCN.now()), job = null;
            try { job = SCN.json.parseObject(read(run), MAX_BYTES); } catch (e) { job = null; refuse(env, "BadJson", SCN.msg.BadJson); }
            if (job) { env = admit(job, env); }
            finish(name, run, job, env);
        }
        // step(): the 50 lowest names; entries that cannot be jobs are set aside; the first job that can run is run, then
        // the tick ends.
        function step() {
            var files = list("inbox"), names = [], by = {}, i, n, f, m, id, run, env;
            for (i = 0; i < files.length; i++) { n = leaf(files[i]); if (!st.skip[n]) { names.push(n); by[n] = files[i]; } }
            names.sort();
            for (i = 0; i < names.length && i < BATCH; i++) {
                n = names[i]; f = by[n]; m = JOB_FILE.exec(n);
                if (!m) { reject(f, n, "name"); continue; }
                id = m[1];
                if (f.alias) { reject(f, n, "link"); continue; }
                if (f.length === 0) { reject(f, n, "empty"); continue; }
                // an id with a record in done/ or failed/ has run: a failed job may have left changes, and is not run again
                if (has("running", id) || has("outbox", id) || has("done", id) || has("failed", id)) {
                    try { write(dir("failed") + "/" + id + ".duplicate.json", SCN.json.stringify({ id: id, reason: "duplicate", at: SCN.now() })); } catch (e0) {}
                    if (!f.remove()) { reject(f, n, "duplicate"); }
                    continue;
                }
                if (f.length > MAX_BYTES) {
                    env = refuse(envelope(id, null, SCN.now()), "TooLarge", "The job file is over " + (MAX_BYTES / 1024) + " KB and was not run.");
                    try { write(dir("outbox") + "/" + n, SCN.json.stringify(env)); } catch (e1) {}
                    reject(f, n, "size");
                    continue;
                }
                // take it: copy, say so in status.json, then remove. The server withdraws a job by renaming it; it may do so
                // between the copy and the removal, and then the job is not run. The status is written before the removal, so
                // a server that finds the inbox file gone also finds the job named as running.
                run = new File(dir("running") + "/" + n);
                if (!f.copy(run.fsName)) {
                    st.fails[n] = (st.fails[n] || 0) + 1;
                    if (st.fails[n] >= 3) { st.skip[n] = true; }
                    return;
                }
                st.job = { id: id, call: null, tool: null, started: SCN.now(), expires: null };
                try { beat(SCN.now(), true); } catch (e4) { st.job = null; try { run.remove(); } catch (e5) {} return; }
                if (!f.remove() || (new File(f.fsName)).exists || has("failed", id, ".withdrawn.json")) {
                    try { run.remove(); } catch (e2) {}
                    st.job = null;
                    try { beat(SCN.now(), true); } catch (e6) {}
                    if ((new File(f.fsName)).exists) { st.fails[n] = (st.fails[n] || 0) + 1; if (st.fails[n] >= 3) { st.skip[n] = true; } }
                    return;
                }
                runJob(id, n, run);
                return;
            }
        }
        // filed(env, id): env takes what the result in outbox/ says (ok, error type, outcome, changed, times)
        function filed(env, id) {
            var f = new File(dir("outbox") + "/" + id + ".json"), r = null;
            try { if (!f.alias && f.length > 0 && f.length <= MAX_RESULT) { r = SCN.json.parseObject(read(f), MAX_RESULT); } } catch (e) { r = null; }
            env.finished = SCN.now();
            if (!r || r.id !== id || typeof r.ok !== "boolean" || (!r.ok && !(SCN.plain(r.error) && typeof r.error.type === "string"))) {
                env.ok = false; env.error = { type: "Internal" }; env.outcome = "unknown"; env.changed = null;
                return;
            }
            env.ok = r.ok; env.outcome = typeof r.outcome === "string" ? SCN.cap(r.outcome, 32) : null;
            env.changed = typeof r.changed === "boolean" ? r.changed : null;
            if (!r.ok) { env.error = { type: SCN.cap(r.error.type, 64) }; }
            if (typeof r.started === "number") { env.started = r.started; }
            if (typeof r.finished === "number") { env.finished = r.finished; }
        }
        // sweep(): once, when this instance takes the mailbox. A job left in running/ did not finish: its result was
        // written (then it only needs filing) or After Effects stopped during it.
        function sweep() {
            var files = list("running"), i, n, m, id, job, tool, cls, env;
            for (i = 0; i < files.length; i++) {
                n = leaf(files[i]); m = JOB_FILE.exec(n);
                if (!m) { continue; }
                id = m[1]; job = null;
                // withdrawn during the take: After Effects stopped between the copy and the deletion of that copy
                if (has("failed", id, ".withdrawn.json")) { try { files[i].remove(); } catch (e4) {} continue; }
                if (!files[i].alias && files[i].length > 0 && files[i].length <= MAX_BYTES) { try { job = SCN.json.parseObject(read(files[i]), MAX_BYTES); } catch (e) { job = null; } }
                tool = job && typeof job.tool === "string" ? SCN.cap(job.tool, 64) : null;
                env = envelope(id, tool, null);
                if (has("outbox", id)) {
                    // the result is filed as finish() files it, from what it says; one that cannot be read is not a success
                    filed(env, id);
                    try { write(dir(env.ok ? "done" : "failed") + "/" + n, SCN.json.stringify(record(job, env))); } catch (e1) {}
                } else {
                    cls = tool && SCN.own(SCN.host, tool) ? SCN.host[tool]["class"] : null;
                    refuse(env, "JobInterrupted", SCN.msg.JobInterrupted);
                    // only a changing job can have changed the project; what it did is not known
                    if (cls === "change") { env.outcome = "unknown"; env.changed = null; }
                    try {
                        write(dir("outbox") + "/" + n, SCN.json.stringify(env));
                        write(dir("failed") + "/" + n, SCN.json.stringify(record(job, env)));
                    } catch (e2) { continue; }
                }
                try { files[i].remove(); } catch (e3) {}
            }
        }
        function tick() {
            var now = SCN.now(), i, who, was;
            if (!prefOn() || !(new Folder(SCN.root())).exists) { return; }
            if (st.pid === undefined) {
                who = me();
                // a render engine or any other host of this script is not the application the person works in
                if (who && !AE_PROCESS.test(who.comm)) { stop(); return; }
                st.pid = who ? who.pid : null;
                for (i = 0; i < FOLDERS.length; i++) { try { (new Folder(dir(FOLDERS[i]))).create(); } catch (e) {} }
            }
            if (!st.owner || now >= st.nextOwnerCheck) {
                was = st.owner;
                ownerCheck(now);
                if (st.owner && !was) { sweep(); }
            }
            if (!st.owner) { return; }
            beat(now, false);
            step();
        }
        function poll() {
            // a panel call is running (a scheduled task can fire while it waits): no agent job starts inside its undo group
            if (st.busy || st.job !== null) { return; }
            st.busy = true;
            try { tick(); } catch (e) { st.lastError = SCN.cap(String(e), 300); }
            st.busy = false;
        }

        // ---- the panel's entry point: its own table, never the mailbox's; a call made here is the person's
        PANEL = {
            ping: function () {
                return { ok: true, result: { version: SCN.version, protocol: SCN.protocol, poller: st.task !== null, owner: st.owner,
                    scripting_pref: prefOn(), last_error: st.lastError, panel: { price_checks_stopped: SCN.panel.price_checks_stopped === true } } };
            },
            settings_get: function () { return { ok: true, result: SCN.settings.all() }; },
            settings_set: function (a) {
                if (typeof a.name !== "string") { SCN.fail("InvalidParameter", "A setting has a name."); }
                return { ok: true, result: SCN.settings.set(a.name, a.value) };
            },
            panel_state: function (a) {
                var p = SCN.panel;
                if (SCN.own(a, "signed_in")) { p.signed_in = typeof a.signed_in === "boolean" ? a.signed_in : null; }
                if (SCN.own(a, "project_name")) { p.project_name = typeof a.project_name === "string" ? SCN.cap(a.project_name, 256) : null; }
                if (SCN.own(a, "uncertain_jobs")) { p.uncertain_jobs = typeof a.uncertain_jobs === "number" && a.uncertain_jobs >= 0 ? Math.floor(a.uncertain_jobs) : null; }
                if (SCN.own(a, "panel_version")) { p.panel_version = typeof a.panel_version === "string" ? SCN.cap(a.panel_version, 32) : null; }
                // a price check that created a job: checks stay stopped until After Effects quits; nothing turns this off
                if (a.price_checks_stopped === true) { p.price_checks_stopped = true; }
                return { ok: true, result: {} };
            },
            run: function (a) {
                if (typeof a.tool !== "string" || !SCN.plain(a.args)) { SCN.fail("InvalidParameter", "A panel call names a tool and its arguments."); }
                return person(a.tool, a.args, false);
            },
            target: function (a) { return person("target", a, true); },
            hold: function (a) { return person("hold", a, true); },
            find_tag: function (a) { return person("find_tag", a, true); },
            capture: function (a) { return person("capture", a, true); },
            place: function (a) {
                var env = person("place", a, true);
                // the panel shows the step's name under its last result
                if (env.ok && SCN.plain(env.result)) { env.result.undo_name = env.undo_name; env.result.outcome = env.outcome; env.result.stayed = env.stayed; }
                return env;
            }
        };
        // person(tool, args, own): one call of the person's, through the undo wrapper. A call that would write while After
        // Effects renders its queue, or while another Scenario call runs, is answered AfterEffectsBusy and changes nothing.
        function person(tool, args, own) {
            var env = envelope("panel", SCN.cap(tool, 64), SCN.now()), table = own === true ? SCN.phost : SCN.host, reads, rendering = false;
            reads = SCN.own(table, tool) && table[tool]["class"] === "read" && own === true;
            if (st.job !== null) { return refuse(env, "AfterEffectsBusy", "After Effects is running another Scenario call. Try again in a moment."); }
            if (!reads) {
                try { rendering = app.project.renderQueue.rendering === true; } catch (e0) { rendering = false; }
                if (rendering) { return refuse(env, "AfterEffectsBusy", "After Effects is rendering. Scenario waits until the render ends."); }
            }
            st.job = { id: "panel", call: null, tool: env.tool, started: env.started, expires: null };
            try { if (st.owner && !reads) { beat(env.started, true); } } catch (e) {}
            try { env = execute(env, tool, args, "person", null, null, own === true); }
            finally { st.job = null; try { if (st.owner && !reads) { beat(SCN.now(), true); } } catch (e1) {} }
            return env;
        }
        function panelCall(name, argsJson) {
            var out;
            try {
                if (typeof name !== "string" || !SCN.own(PANEL, name)) { SCN.fail("InvalidParameter", "Unknown panel call."); }
                out = PANEL[name](argsJson === undefined || argsJson === null || argsJson === "" ? {} : SCN.json.parseObject(String(argsJson), MAX_BYTES));
            } catch (e) { out = { ok: false, error: errorOf(e, "the panel call") }; }
            return SCN.json.stringify(out);
        }

        // ---- start: the loop runs only for the copy After Effects loads from its Startup scripts folder
        function inStartup() {
            var p = "";
            try { p = String($.fileName).replace(/\\/g, "/").toLowerCase(); } catch (e) {}
            return p.indexOf("/scripts/startup/") >= 0;
        }
        // start(takeover): takeover is true when this load replaces an older version whose loop was running
        function start(takeover) {
            if (st.task !== null || !(takeover || inStartup())) { return; }
            try { if (app.isRenderEngine) { return; } } catch (e) {}
            if (!takeover) { SCN.settings.resetAtStart(); }
            st.task = app.scheduleTask("$.global.__scenarioAE.poll()", POLL_MS, true);
        }
        // stop(): true when a loop was running
        function stop() {
            var was = st.task !== null;
            if (was) { try { app.cancelTask(st.task); } catch (e) {} st.task = null; }
            return was;
        }
        return { start: start, stop: stop, poll: poll, panelCall: panelCall, state: st };
    })();
