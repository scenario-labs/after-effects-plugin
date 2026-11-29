    // ---- Argument check ----------------------------------------------------------------------------------------------
    // The server validates a call against the catalog; the bridge checks the job again against the host schema, since a
    // job file can come from anything that can write in the mailbox. A subset of JSON Schema: type, properties, required,
    // additionalProperties false, enum, minimum, maximum, maxLength, pattern, items, minItems, maxItems. null means omitted.
    SCN.schema = (function () {
        function bad(path, what) { SCN.fail("InvalidParameter", path + " " + what + "."); }
        function typeName(v) {
            if (v === null || v === undefined) { return "null"; }
            if (v instanceof Array) { return "array"; }
            return typeof v;
        }
        function check(s, v, path) {
            var t = typeName(v), k, i, props, req;
            if (!s) { return v; }
            if (s.type === "object") {
                if (!SCN.plain(v)) { bad(path, "must be an object"); }
                props = s.properties || {};
                for (k in v) {
                    if (!SCN.own(v, k)) { continue; }
                    if (v[k] === null) { delete v[k]; continue; }
                    if (!SCN.own(props, k)) {
                        if (s.additionalProperties === false) { bad(path + "." + SCN.cap(k, 64), "is not an argument of this tool"); }
                        continue;
                    }
                    check(props[k], v[k], path + "." + k);
                }
                req = s.required || [];
                for (i = 0; i < req.length; i++) { if (!SCN.has(v, req[i])) { bad(path + "." + req[i], "is required"); } }
                return v;
            }
            if (s.type === "array") {
                if (t !== "array") { bad(path, "must be a list"); }
                if (s.minItems !== undefined && v.length < s.minItems) { bad(path, "needs at least " + s.minItems + " entries"); }
                if (s.maxItems !== undefined && v.length > s.maxItems) { bad(path, "takes at most " + s.maxItems + " entries"); }
                for (i = 0; i < v.length; i++) { check(s.items, v[i], path + "[" + i + "]"); }
                return v;
            }
            if (s.type === "string") {
                if (t !== "string") { bad(path, "must be text"); }
                if (s.maxLength !== undefined && v.length > s.maxLength) { bad(path, "is longer than " + s.maxLength + " characters"); }
                if (s.pattern !== undefined && !(new RegExp(s.pattern)).test(v)) { bad(path, "has the wrong form"); }
            } else if (s.type === "integer" || s.type === "number") {
                if (t !== "number" || !isFinite(v)) { bad(path, "must be a number"); }
                if (s.type === "integer" && v !== Math.floor(v)) { bad(path, "must be a whole number"); }
                if (s.minimum !== undefined && v < s.minimum) { bad(path, "must be at least " + s.minimum); }
                if (s.maximum !== undefined && v > s.maximum) { bad(path, "must be at most " + s.maximum); }
            } else if (s.type === "boolean") {
                if (t !== "boolean") { bad(path, "must be true or false"); }
            }
            if (s["enum"] !== undefined && !SCN.inList(s["enum"], v)) { bad(path, "must be one of " + s["enum"].join(", ")); }
            return v;
        }
        return { check: check };
    })();
