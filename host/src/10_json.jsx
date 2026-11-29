    // ---- JSON (ExtendScript has no native JSON object) ---------------------------------------------------------
    // parse() is a strict recursive-descent parser. It never evaluates text: a job file is data, whoever wrote it.
    SCN.json = (function () {
        var OWN = Object.prototype.hasOwnProperty, MAX_DEPTH = 24, MAX_CHARS = 262144;
        var ESC = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
        var HEX = "0123456789abcdefABCDEF";                   // index over 15 is an upper-case digit: minus 6
        function q(s) {
            var out = '"', i, c, code;
            s = String(s);
            for (i = 0; i < s.length; i++) {
                c = s.charAt(i); code = s.charCodeAt(i);
                if (c === '"') { out += '\\"'; }
                else if (c === "\\") { out += "\\\\"; }
                else if (c === "\n") { out += "\\n"; }
                else if (c === "\r") { out += "\\r"; }
                else if (c === "\t") { out += "\\t"; }
                else if (code < 32 || code > 126) { out += "\\u" + ("0000" + code.toString(16)).slice(-4); }
                else { out += c; }
            }
            return out + '"';
        }
        function str(v, depth) {
            var t = typeof v, a = [], i, k;
            if (v === null || v === undefined) { return "null"; }
            if (t === "number") { return isFinite(v) ? String(v) : "null"; }
            if (t === "boolean") { return v ? "true" : "false"; }
            if (t === "string") { return q(v); }
            if (depth > MAX_DEPTH) { return q("[depth]"); }
            if (v instanceof Array) {
                for (i = 0; i < v.length; i++) { a.push(str(v[i], depth + 1)); }
                return "[" + a.join(",") + "]";
            }
            if (t === "object") {
                // host objects (layers, items, files) are never walked: a tool returns plain data only
                if (v.constructor !== Object) { return q("<object>"); }
                for (k in v) { if (OWN.call(v, k) && typeof v[k] !== "function") { a.push(q(String(k)) + ":" + str(v[k], depth + 1)); } }
                return "{" + a.join(",") + "}";
            }
            return q(String(v));
        }
        // parse(text, maxChars): maxChars defaults to 256 KB; the cap is here so no caller can forget it
        function parse(text, maxChars) {
            var at = 0, ch = " ", n;
            text = String(text); n = text.length;
            if (n > (maxChars || MAX_CHARS)) { throw new Error("JSON: text too long"); }
            function fail(m) { throw new Error("JSON: " + m + " at character " + at); }
            function next() { ch = at < n ? text.charAt(at) : ""; at++; return ch; }
            function white() { while (ch === " " || ch === "\n" || ch === "\r" || ch === "\t") { next(); } }
            function digits() { var s = ""; while (ch !== "" && ch >= "0" && ch <= "9") { s += ch; next(); } return s; }
            // key: true for an object key (no control character at all). U+0000 and unpaired surrogates are refused everywhere.
            // Plain characters are copied in runs (substring), not one by one: ExtendScript has no string builder and a job is
            // parsed on After Effects' main thread.
            function string(key) {
                var parts = [], start, c, cc, code, i, h, hi = false;
                function check(u) {
                    if (u === 0 || (key && u < 32)) { fail("control character not allowed"); }
                    if (hi) { if (u < 0xDC00 || u > 0xDFFF) { fail("unpaired surrogate"); } hi = false; }
                    else if (u >= 0xD800 && u <= 0xDBFF) { hi = true; }
                    else if (u >= 0xDC00 && u <= 0xDFFF) { fail("unpaired surrogate"); }
                }
                if (ch !== '"') { fail("string expected"); }
                start = at;                                   // `at` is the index after the opening quote
                while (at < n) {
                    cc = text.charCodeAt(at);
                    if (cc === 34) {
                        if (hi) { fail("unpaired surrogate"); }
                        parts.push(text.substring(start, at));
                        at++; next();
                        return parts.join("");
                    }
                    if (cc === 92) {
                        parts.push(text.substring(start, at));
                        at++;
                        c = at < n ? text.charAt(at) : "";
                        if (c === "u") {
                            code = 0;
                            for (i = 1; i <= 4; i++) {
                                h = at + i < n ? HEX.indexOf(text.charAt(at + i)) : -1;
                                if (h < 0) { at += i; fail("bad unicode escape"); }
                                code = code * 16 + (h > 15 ? h - 6 : h);
                            }
                            check(code); parts.push(String.fromCharCode(code)); at += 5;
                        } else if (c !== "" && OWN.call(ESC, c)) { check(ESC[c].charCodeAt(0)); parts.push(ESC[c]); at++; }
                        else { fail("bad escape"); }
                        start = at;
                        continue;
                    }
                    if (cc < 32) { fail("control character in string"); }
                    if (hi || cc >= 0xD800) { check(cc); }
                    at++;
                }
                fail("unterminated string");
            }
            function number() {
                var s = "", d, v;
                if (ch === "-") { s = "-"; next(); }
                d = digits(); if (d === "") { fail("number expected"); }
                if (d.length > 1 && d.charAt(0) === "0") { fail("leading zero"); }
                s += d;
                if (ch === ".") { next(); d = digits(); if (d === "") { fail("bad number"); } s += "." + d; }
                if (ch === "e" || ch === "E") {
                    s += "e"; next();
                    if (ch === "-" || ch === "+") { s += ch; next(); }
                    d = digits(); if (d === "") { fail("bad exponent"); } s += d;
                }
                v = Number(s);
                if (isNaN(v) || !isFinite(v)) { fail("bad number"); }
                return v;
            }
            function word(w, v) {
                var i;
                for (i = 0; i < w.length; i++) { if (ch !== w.charAt(i)) { fail("unexpected token"); } next(); }
                return v;
            }
            function value(depth) {
                var a, o, k;
                if (depth > MAX_DEPTH) { fail("too deep"); }
                white();
                if (ch === "{") {
                    o = {}; next(); white();
                    if (ch === "}") { next(); return o; }
                    while (ch !== "") {
                        k = string(true);
                        if (k === "__proto__" || k === "constructor" || k === "prototype") { fail("key not allowed"); }
                        white(); if (ch !== ":") { fail("':' expected"); } next();
                        o[k] = value(depth + 1);
                        // ExtendScript objects carry members of their own (reflect, __count__): a key the host will not store is refused
                        if (!OWN.call(o, k)) { fail("key not supported"); }
                        white();
                        if (ch === "}") { next(); return o; }
                        if (ch !== ",") { fail("',' expected"); }
                        next(); white();
                    }
                    fail("unterminated object");
                }
                if (ch === "[") {
                    a = []; next(); white();
                    if (ch === "]") { next(); return a; }
                    while (ch !== "") {
                        a.push(value(depth + 1));
                        white();
                        if (ch === "]") { next(); return a; }
                        if (ch !== ",") { fail("',' expected"); }
                        next();
                    }
                    fail("unterminated array");
                }
                if (ch === '"') { return string(false); }
                if (ch === "t") { return word("true", true); }
                if (ch === "f") { return word("false", false); }
                if (ch === "n") { return word("null", null); }
                if (ch === "-" || (ch !== "" && ch >= "0" && ch <= "9")) { return number(); }
                fail("unexpected token");
            }
            var res;
            next();
            res = value(0);
            white();
            if (ch !== "") { fail("text after the value"); }
            return res;
        }
        // parseObject: what every reader of outside text uses (a job, a panel call, a tag): the top value must be an object
        function parseObject(text, maxChars) {
            var v = parse(text, maxChars);
            if (!SCN.plain(v)) { throw new Error("JSON: an object is expected"); }
            return v;
        }
        return { quote: q, stringify: function (v) { return str(v, 0); }, parse: parse, parseObject: parseObject };
    })();
