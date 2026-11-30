    // ---- Layer tags (SPEC 7): one line "scenario:{...}" in a comment, the rest of the comment untouched -----------------------
    SCN.tags = (function () {
        var PREFIX = "scenario:", MAX = 4000, FIELD = 512;
        // older names: the Photoshop plugin's snake_case keys, and the skills' "scenario job=..." lines
        var OLDER = { asset_id: "assetId", job_id: "jobId", model_id: "modelId", model_name: "modelName", trained_model_ids: "trainedModelIds",
            input_asset_ids: "inputAssetIds", negative_prompt: "negativePrompt", cu_quoted: "cuQuoted", cu_charged: "cuCharged",
            created_at: "createdAt", plugin_version: "pluginVersion" };
        var SKILLS = { asset: "assetId", model: "modelId", seed: "seed", prompt: "prompt" };
        var LISTS = ["trainedModelIds", "inputAssetIds"];
        var PROMPT_KEYS = ["prompt", "negativePrompt", "negative_prompt"];
        function trim(s) { return String(s).replace(/^\s+|\s+$/g, ""); }
        // pieces(comment): the lines with the line ending each one had, so a comment is rebuilt byte for byte around a tag
        function pieces(comment) {
            var s = String(comment === null || comment === undefined ? "" : comment), out = [], start = 0, i, c;
            for (i = 0; i < s.length; i++) {
                c = s.charAt(i);
                if (c === "\r" && s.charAt(i + 1) === "\n") { out.push({ text: s.substring(start, i), end: "\r\n" }); i++; start = i + 1; }
                else if (c === "\r" || c === "\n") { out.push({ text: s.substring(start, i), end: c }); start = i + 1; }
            }
            out.push({ text: s.substring(start), end: "" });
            return out;
        }
        function current(o) {
            var out = {}, k, name, i, j, parts, list;
            for (k in o) {
                if (!SCN.own(o, k)) { continue; }
                name = SCN.own(OLDER, k) ? OLDER[k] : k;
                if (name === k || !SCN.own(out, name)) { out[name] = o[k]; }
            }
            if (typeof out.schema === "number") { out.schema = String(out.schema); }
            for (i = 0; i < LISTS.length; i++) {
                name = LISTS[i];
                if (SCN.own(out, name) && typeof out[name] === "string") {
                    parts = out[name].split(","); list = [];
                    for (j = 0; j < parts.length; j++) { if (trim(parts[j]) !== "") { list.push(trim(parts[j])); } }
                    out[name] = list;
                }
            }
            return out;
        }
        // find(comment): { tag, form, lines } or null. lines are the indexes (in pieces) the tag occupies. The last current-form
        // line wins; the skills' block is read only when no current-form line exists. A line that does not parse is not a tag,
        // nor is one without an asset or a job id: such a line is the person's text, and a new tag leaves it as it is.
        function find(comment) {
            var ps = pieces(comment), i, t, o, k, hit = null, older, m, block = null, tag;
            for (i = 0; i < ps.length; i++) {
                t = trim(ps[i].text);
                if (t.indexOf(PREFIX) !== 0) { continue; }
                o = null;
                try { o = SCN.json.parseObject(t.substring(PREFIX.length), MAX); } catch (e) { o = null; }
                if (!o) { continue; }
                tag = current(o);
                if (!isScenario(tag)) { continue; }
                older = false;
                for (k in o) { if (SCN.own(o, k) && SCN.own(OLDER, k)) { older = true; } }
                hit = { tag: tag, form: older ? "older" : "current", lines: (hit ? hit.lines : []).concat([i]) };
            }
            if (hit) { return hit; }
            for (i = 0; i < ps.length; i++) {
                m = /^scenario job=(.*)$/.exec(trim(ps[i].text));
                if (!m) { continue; }
                block = { tag: { schema: "1", jobId: trim(m[1]) }, form: "skills", lines: [i] };
                for (i = i + 1; i < ps.length; i++) {
                    m = /^(asset|model|seed|prompt)=(.*)$/.exec(trim(ps[i].text));
                    if (!m) { break; }
                    if (m[1] === "seed") { block.tag.parameters = { seed: trim(m[2]) }; } else { block.tag[SKILLS[m[1]]] = trim(m[2]); }
                    block.lines.push(i);
                }
                break;
            }
            return block;
        }
        function isScenario(tag) { return !!tag && (SCN.has(tag, "assetId") || SCN.has(tag, "jobId")); }
        // capped(v, flag): the form a tag takes in a result: strings at 512 characters, 64 entries per list or object, 6 levels
        function capped(v, flag, depth) {
            var out, k, i, n = 0;
            depth = depth || 0;
            if (typeof v === "string") { return SCN.cap(v, FIELD, flag); }
            if (v === null || typeof v !== "object") { return v; }
            if (depth >= 6) { flag.truncated = true; return null; }
            if (v instanceof Array) {
                out = [];
                for (i = 0; i < v.length; i++) { if (i >= 64) { flag.truncated = true; break; } out.push(capped(v[i], flag, depth + 1)); }
                return out;
            }
            out = {};
            for (k in v) {
                if (!SCN.own(v, k)) { continue; }
                if (n >= 64) { flag.truncated = true; break; }
                out[SCN.cap(k, 64, flag)] = capped(v[k], flag, depth + 1); n++;
            }
            return out;
        }
        function copy(v, depth) {
            var out, k, i;
            depth = depth || 0;
            if (v === null || typeof v !== "object" || depth > 24) { return v; }
            if (v instanceof Array) { out = []; for (i = 0; i < v.length; i++) { out.push(copy(v[i], depth + 1)); } return out; }
            out = {};
            for (k in v) { if (SCN.own(v, k)) { out[k] = copy(v[k], depth + 1); } }
            return out;
        }
        // scrub(v): "Leave prompts out": no prompt key at any depth, no string longer than 64 characters
        function scrub(v, depth) {
            var out, k, i, x;
            depth = depth || 0;
            if (typeof v === "string") { return v.length > 64 ? undefined : v; }
            if (v === null || typeof v !== "object") { return v; }
            if (depth > 24) { return undefined; }
            if (v instanceof Array) {
                out = [];
                for (i = 0; i < v.length; i++) { x = scrub(v[i], depth + 1); if (x !== undefined) { out.push(x); } }
                return out;
            }
            out = {};
            for (k in v) {
                if (!SCN.own(v, k) || SCN.inList(PROMPT_KEYS, k)) { continue; }
                x = scrub(v[k], depth + 1);
                if (x !== undefined) { out[k] = x; }
            }
            return out;
        }
        function leaveOut(t, opts) {
            if (opts.leave_prices) { delete t.cuQuoted; delete t.cuCharged; }
            if (opts.leave_prompts) {
                delete t.prompt; delete t.negativePrompt;
                if (SCN.own(t, "parameters")) { t.parameters = scrub(t.parameters, 0); if (t.parameters === undefined) { delete t.parameters; } }
            }
            return t;
        }
        function without(ps, lines) {
            var keep = [], i, s = "";
            for (i = 0; i < ps.length; i++) { if (!SCN.inList(lines, i)) { keep.push({ text: ps[i].text, end: ps[i].end }); } }
            // the last line kept ends the comment: it takes no line ending
            if (keep.length) { keep[keep.length - 1].end = ""; }
            for (i = 0; i < keep.length; i++) { s += keep[i].text + keep[i].end; }
            return s;
        }
        // gap(ps, lines): the line ending an earlier tag sat behind (or, when it came first, the one that followed it), so the
        // new tag is set off from the text as the old one was: a CRLF comment stays CRLF
        function gap(ps, lines) {
            var i, last = -1;
            for (i = 0; i < ps.length; i++) { if (!SCN.inList(lines, i)) { last = i; } }
            if (last >= 0 && ps[last].end !== "") { return ps[last].end; }
            return ps[lines[lines.length - 1]].end || "\n";
        }
        // compose(comment, tag, opts): the new comment. The existing text stays; an earlier tag is replaced; the prompt is cut to
        // fit 4,000 characters, the negative prompt first; CommentFull when the tag does not fit even without them.
        function compose(comment, tag, opts) {
            var had = find(comment), ps = pieces(comment), base = had ? without(ps, had.lines) : String(comment === null || comment === undefined ? "" : comment);
            var t = leaveOut(copy(tag), opts || {}), sep = base === "" ? "" : (had ? gap(ps, had.lines) : "\n"), line, over, cut = false, p;
            function size() { line = PREFIX + SCN.json.stringify(t); return base.length + sep.length + line.length - MAX; }
            over = size();
            if (over > 0 && SCN.own(t, "negativePrompt")) { delete t.negativePrompt; cut = true; over = size(); }
            if (over > 0 && typeof t.prompt === "string") {
                // each character of the prompt is at least one character of the line, so one cut is enough
                p = t.prompt.substring(0, Math.max(0, t.prompt.length - over));
                if (p.length && p.charCodeAt(p.length - 1) >= 0xD800 && p.charCodeAt(p.length - 1) <= 0xDBFF) { p = p.substring(0, p.length - 1); }
                if (p === "") { delete t.prompt; } else { t.prompt = p; }
                cut = true; over = size();
            }
            if (over > 0) { SCN.fail("CommentFull", "A comment has no room left for a tag (4,000 characters). Nothing was written. Ask the person to shorten that comment, then call again."); }
            return { comment: base + sep + line, tag: t, prompt_cut: cut, replaced: !!had };
        }
        return { find: find, isScenario: isScenario, capped: capped, compose: compose, leaveOut: leaveOut, MAX: MAX };
    })();
