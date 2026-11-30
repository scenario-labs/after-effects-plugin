    // ---- Lookups and small helpers --------------------------------------------------------------------------------
    SCN.core = (function () {
        // Internal renderer names on 27.0: "ADBE Advanced 3d" is CLASSIC 3D; the Advanced 3D renderer is "ADBE Calder".
        var RENDERER = { classic: "ADBE Advanced 3d", advanced: "ADBE Calder", cinema4d: "ADBE Ernst" };
        function rendererName(c) {
            var k;
            for (k in RENDERER) { if (SCN.own(RENDERER, k) && RENDERER[k] === c.renderer) { return k; } }
            return String(c.renderer);
        }
        function items(test) {
            var out = [], i, it, p = app.project;
            for (i = 1; i <= p.numItems; i++) { it = p.item(i); if (!test || test(it)) { out.push(it); } }
            return out;
        }
        function comps() { return items(function (it) { return it instanceof CompItem; }); }
        // seen(c), remembered(): the last comp that was active. After Effects reports none while the Project panel has
        // focus, so the panel and scenario_status show the one that was. It is kept as the object and its id: an object of a
        // project that was closed is no longer valid [to measure], and an id alone could name a comp of another project.
        function seen(c) { SCN.lastCompRef = c; SCN.lastComp = c.id; }
        function remembered() {
            var c = SCN.lastCompRef, ok = false;
            try { ok = c !== null && (typeof isValid !== "function" || isValid(c) === true) && c instanceof CompItem && c.id === SCN.lastComp && itemById(c.id) === c; }
            catch (e) { ok = false; }
            if (!ok) { SCN.lastCompRef = null; SCN.lastComp = null; return null; }
            return c;
        }
        // projectToken(): a name for the project that is open now. A new one is made when the root folder held from the
        // last look is no longer valid, or is no longer the project's root folder: another project is open [to measure,
        // like remembered(): that an object of a closed project turns invalid, and that two reads of rootFolder give the
        // same object]. Neither is measured, and they fail in opposite directions: if two reads of rootFolder gave two
        // objects, every job carrying a token would be refused (ProjectChanged) and none would run in the wrong project;
        // if the root folders of two projects compared equal and stayed valid, the root folder alone would not see the
        // other project. So the file path is a second sign: a project that had a path and now has another, or none, is
        // counted as another project. A first save of an unsaved project keeps the token; a Save As of a saved one
        // renews it, which refuses a job in flight with nothing changed. Two unsaved projects are told apart by the
        // root folder only.
        function projectPath() {
            var f = null;
            try { f = app.project.file; } catch (e) { return null; }
            try { return f ? String(f.fsName) : null; } catch (e1) { return null; }
        }
        function projectToken() {
            var r = null, held = SCN.projectRef, ok = false, path = projectPath();
            try { r = app.project.rootFolder; } catch (e) { r = null; }
            try { ok = SCN.projectToken !== null && held !== null && r !== null && (typeof isValid !== "function" || isValid(held) === true) && held === r; }
            catch (e0) { ok = false; }
            if (ok && SCN.projectPath !== null && SCN.projectPath !== path) { ok = false; }
            if (!ok) { SCN.projectRef = r; SCN.projectSeq++; SCN.projectToken = SCN.now() + "-" + SCN.projectSeq; }
            SCN.projectPath = path;
            return SCN.projectToken;
        }
        function itemById(id) {
            var it = null;
            try { it = app.project.itemByID(id); } catch (e) { it = null; }
            return it || null;
        }
        // findComp(args): comp_id, or comp_name (exact), or the active comp
        function findComp(args) {
            var it, all, found = [], ids = [], i;
            if (SCN.has(args, "comp_id") && SCN.has(args, "comp_name")) { SCN.fail("InvalidParameter", "Give comp_id or comp_name, not both."); }
            if (SCN.has(args, "comp_id")) {
                it = itemById(args.comp_id);
                if (!(it instanceof CompItem)) { SCN.fail("CompNotFound", "No comp has id " + args.comp_id + "."); }
                return it;
            }
            if (SCN.has(args, "comp_name")) {
                all = comps();
                for (i = 0; i < all.length; i++) { if (all[i].name === args.comp_name) { found.push(all[i]); ids.push(all[i].id); } }
                if (found.length === 1) { return found[0]; }
                if (found.length > 1) { SCN.fail("AmbiguousName", found.length + " comps are named " + SCN.name(args.comp_name) + ". Use comp_id: " + ids.slice(0, 20).join(", ") + ".", { ids: ids.slice(0, 20) }); }
                SCN.fail("CompNotFound", "No comp is named " + SCN.name(args.comp_name) + ".");
            }
            it = app.project.activeItem;
            if (it instanceof CompItem) { return it; }
            SCN.fail("NoActiveComp", "No comp was named and none is active.");
        }
        // layerIn(c, id): the layer of that id in the comp, or null. project.layerByID is documented and not measured here,
        // so a lookup that gives nothing (or raises) is followed by a walk of the comp's layers.
        function layerIn(c, id) {
            var l = null, i;
            try { l = app.project.layerByID(id); } catch (e) { l = null; }
            try { if (l && l.containingComp && l.containingComp.id === c.id) { return l; } } catch (e0) {}
            try { for (i = 1; i <= c.numLayers; i++) { if (c.layer(i).id === id) { return c.layer(i); } } } catch (e1) {}
            return null;
        }
        function layerById(c, id) {
            var l = layerIn(c, id);
            if (!l) { SCN.fail("LayerNotFound", "No layer has id " + id + " in comp " + SCN.name(c.name) + "."); }
            return l;
        }
        function layerByName(c, name) {
            var found = [], ids = [], i, l;
            for (i = 1; i <= c.numLayers; i++) { l = c.layer(i); if (l.name === name) { found.push(l); ids.push(l.id); } }
            if (found.length === 1) { return found[0]; }
            if (found.length > 1) { SCN.fail("AmbiguousName", found.length + " layers are named " + SCN.name(name) + " in comp " + SCN.name(c.name) + ". Use layer_id: " + ids.slice(0, 20).join(", ") + ".", { ids: ids.slice(0, 20) }); }
            SCN.fail("LayerNotFound", "No layer is named " + SCN.name(name) + " in comp " + SCN.name(c.name) + ".");
        }
        // findLayer(c, args): layer_id or layer_name; required unless optional is true (then null)
        function findLayer(c, args, optional) {
            if (SCN.has(args, "layer_id") && SCN.has(args, "layer_name")) { SCN.fail("InvalidParameter", "Give layer_id or layer_name, not both."); }
            if (SCN.has(args, "layer_id")) { return layerById(c, args.layer_id); }
            if (SCN.has(args, "layer_name")) { return layerByName(c, args.layer_name); }
            if (optional) { return null; }
            SCN.fail("InvalidParameter", "Give layer_id or layer_name.");
        }
        // findLayers(c, ids, names): a list from either list (ids first), no duplicates
        function findLayers(c, ids, names) {
            var out = [], seen = {}, i, l;
            ids = ids || []; names = names || [];
            for (i = 0; i < ids.length; i++) { l = layerById(c, ids[i]); if (!seen[l.id]) { seen[l.id] = true; out.push(l); } }
            for (i = 0; i < names.length; i++) { l = layerByName(c, names[i]); if (!seen[l.id]) { seen[l.id] = true; out.push(l); } }
            return out;
        }
        // isModel(l): by the layer's match name [measured], then by the class the scripting guide names (not measured)
        function isModel(l) {
            try { if (l.matchName === "ADBE 3D Model Layer") { return true; } } catch (e0) {}
            try { if (typeof ThreeDModelLayer !== "undefined" && l instanceof ThreeDModelLayer) { return true; } } catch (e) {}
            return false;
        }
        function layerType(l) {
            if (l instanceof CameraLayer) { return "camera"; }
            if (l instanceof LightLayer) { return "light"; }
            if (isModel(l)) { return "model3d"; }
            if (l instanceof TextLayer) { return "text"; }
            if (l instanceof ShapeLayer) { return "shape"; }
            try {
                if (l.nullLayer) { return "null"; }
                if (l.adjustmentLayer) { return "adjustment"; }
                if (l.source instanceof CompItem) { return "comp"; }
                if (l.source && l.source.mainSource instanceof SolidSource) { return "solid"; }
                if (l.source && l.source.mainSource instanceof PlaceholderSource) { return "placeholder"; }
                if (l.source && !l.source.hasVideo && l.source.hasAudio) { return "audio"; }
            } catch (e1) {}
            return "footage";
        }
        // has3d(c): a 3D layer, a camera or a light: switching such a comp's renderer changes how the person's work renders
        function has3d(c) {
            var i, l;
            for (i = 1; i <= c.numLayers; i++) {
                l = c.layer(i);
                if (l instanceof CameraLayer || l instanceof LightLayer) { return true; }
                try { if (l.threeDLayer) { return true; } } catch (e) {}
            }
            return false;
        }
        // deep3d(c): the same, also looking in collapsed precomps, to depth 8 (SPEC 4.3): what a renderer switch would touch.
        // seen keeps the shallowest depth each comp was looked in from: a shared precomp met first deep down is looked in
        // again when a shorter path leaves more levels below it.
        function deep(c, depth, seen) {
            var i, l, src;
            if (has3d(c)) { return true; }
            if (depth >= 8 || (SCN.own(seen, c.id) && seen[c.id] <= depth)) { return false; }
            seen[c.id] = depth;
            for (i = 1; i <= c.numLayers; i++) {
                l = c.layer(i); src = null;
                try { if (l.collapseTransformation) { src = l.source; } } catch (e) { src = null; }
                if (src instanceof CompItem && deep(src, depth + 1, seen)) { return true; }
            }
            return false;
        }
        function deep3d(c) { return deep(c, 0, {}); }
        function frameCount(c) { return Math.max(1, Math.round(c.duration * c.frameRate)); }
        function frameTime(c, f) { return f / c.frameRate; }
        // resolveFrames(c, args, fallbackSpread): frames, or times snapped to frames, or spread over the work area. Valid frames are 0 to N-1.
        function resolveFrames(c, args, fallbackSpread) {
            var n = frameCount(c), out = [], i, f, given = 0, first, last, count;
            if (SCN.has(args, "frames")) { given++; }
            if (SCN.has(args, "times")) { given++; }
            if (SCN.has(args, "spread")) { given++; }
            if (given > 1) { SCN.fail("InvalidParameter", "Give one of frames, times or spread."); }
            if (SCN.has(args, "frames")) {
                for (i = 0; i < args.frames.length; i++) { out.push(args.frames[i]); }
            } else if (SCN.has(args, "times")) {
                for (i = 0; i < args.times.length; i++) { out.push(Math.floor(args.times[i] * c.frameRate + 0.5)); }
            } else {
                count = SCN.has(args, "spread") ? args.spread : fallbackSpread;
                first = Math.round(c.workAreaStart * c.frameRate);
                last = Math.max(first, Math.min(n - 1, Math.round((c.workAreaStart + c.workAreaDuration) * c.frameRate) - 1));
                count = Math.min(count, last - first + 1);
                for (i = 0; i < count; i++) { out.push(count === 1 ? first : Math.round(first + (last - first) * i / (count - 1))); }
            }
            for (i = 0; i < out.length; i++) {
                f = out[i];
                if (typeof f !== "number" || f !== Math.floor(f) || f < 0 || f > n - 1) {
                    SCN.fail("TimeOutOfRange", "Frame " + f + " is outside comp " + SCN.name(c.name) + " (valid frames are 0 to " + (n - 1) + ").", { frames: n });
                }
            }
            return out;
        }
        // localPath(path): the one path rule (SPEC 2.3), applied again here because a job file can be written by anything
        // that reaches the mailbox. The server sends paths already normalised and resolved. Refused: a control character, a
        // "%XX" sequence (ExtendScript may decode it and open another file than the server probed), a ".." segment, a path
        // that is not in normal form, a path that names a network location (the machine would contact that host). On macOS
        // a backslash is refused (ExtendScript may read it as a separator where the server read a character of the name),
        // and so is anything under /System/Volumes/, where the automounts of /home and /net are reachable under another name,
        // and anything whose first folder starts with a dot (/.nofollow/..., /.resolve/..., /.vol/...), for the same reason.
        // On Windows the normal form has backslashes only.
        var IS_WIN = String($.os).toLowerCase().indexOf("win") === 0;
        var NET_MAC = ["net", "home", "network"];
        function isSep(c) { return c === "/" || (IS_WIN && c === "\\"); }
        // fold(s): lower case as the server compares names (Python's casefold): the long s, the Kelvin sign and the two
        // "st" ligatures fold to ASCII letters, which toLowerCase leaves alone. Whether the file system reads such a name as
        // the plain one is not measured; the bridge refuses what the server refuses.
        function fold(s) {
            var out = "", i, c;
            for (i = 0; i < s.length; i++) {
                c = s.charCodeAt(i);
                if (c === 0x17F) { out += "s"; } else if (c === 0x212A) { out += "k"; } else if (c === 0xFB05 || c === 0xFB06) { out += "st"; }
                else { out += s.charAt(i).toLowerCase(); }
            }
            return out;
        }
        function segments(s, from) {
            var out = [], start = from, i;
            for (i = from; i <= s.length; i++) {
                if (i === s.length || isSep(s.charAt(i))) { out.push(s.substring(start, i)); start = i + 1; }
            }
            return out;
        }
        function localPath(path) {
            var s = String(path === null || path === undefined ? "" : path), c0 = s.charAt(0), c1 = s.charAt(1), drive, segs, i;
            if (/[\x00-\x1f\x7f]/.test(s)) { SCN.fail("InvalidParameter", "A path holds a control character."); }
            if (/%[0-9A-Fa-f][0-9A-Fa-f]/.test(s)) { SCN.fail("InvalidParameter", "A path holds '%' followed by two hex digits, which After Effects may read as another name. Rename the file or folder."); }
            if ((c0 === "/" || c0 === "\\") && (c1 === "/" || c1 === "\\")) {
                SCN.fail("NetworkPath", "A path names a network location. Paths must be on this computer or on a volume the person already mounted.");
            }
            drive = /^[A-Za-z]:[\\\/]/.test(s);
            if (!(IS_WIN ? drive : c0 === "/")) { SCN.fail("PathNotAbsolute", "File arguments must be absolute paths."); }
            if (!IS_WIN && s.indexOf("\\") >= 0) { SCN.fail("InvalidParameter", "A path holds a backslash. Rename the file or folder."); }
            if (IS_WIN && s.indexOf("/") >= 0) { SCN.fail("InvalidParameter", "A path is not in its normal form (a forward slash)."); }
            segs = segments(s, IS_WIN ? 3 : 1);
            for (i = 0; i < segs.length; i++) {
                if (segs[i] === "..") { SCN.fail("InvalidParameter", "A path holds a '..' segment. Give the path without it."); }
                if (segs[i] === "." || (segs[i] === "" && !(i === 0 && segs.length === 1))) { SCN.fail("InvalidParameter", "A path is not in its normal form (an empty or '.' segment)."); }
            }
            // /.nofollow, /.resolve and /.vol reach any folder under another name; nothing a person works with is in a dot folder of the root
            if (!IS_WIN && segs[0].charAt(0) === ".") {
                SCN.fail("NetworkPath", "A path starts in a folder of the system whose name begins with a dot, where macOS reaches other folders under another name. Give the path as the Finder shows it.");
            }
            if (!IS_WIN && SCN.inList(NET_MAC, fold(segs[0]))) {
                SCN.fail("NetworkPath", "A path names a network location. Paths must be on this computer or on a volume the person already mounted.");
            }
            if (!IS_WIN && segs.length > 1 && fold(segs[0]) === "system" && fold(segs[1]) === "volumes") {
                SCN.fail("NetworkPath", "A path is under /System/Volumes, where macOS keeps its automounted network folders. Give the path as the Finder shows it.");
            }
            return s;
        }
        // noLinks(s): no alias or link on the way. The server resolved the path, so a link here was not put there by it.
        function noLinks(s) {
            var from = IS_WIN ? 3 : 1, segs = segments(s, from), at = s.substring(0, from), i, linked;
            for (i = 0; i < segs.length; i++) {
                at += (i ? "/" : "") + segs[i];
                linked = false;
                try { linked = i === segs.length - 1 ? ((new File(at)).alias || (new Folder(at)).alias) : (new Folder(at)).alias; } catch (e) { linked = false; }
                if (linked) { SCN.fail("InvalidParameter", "A path goes through a link or an alias. Give the real path."); }
            }
            return s;
        }
        function file(path) { return new File(noLinks(localPath(path))); }
        function existingFile(path) {
            var f = file(path);
            if (!f.exists) { SCN.fail("FileNotFound", "A file given to the tool does not exist."); }
            return f;
        }
        // ---- what may be imported (SPEC 2.1). The bridge is the last check on a job, whoever wrote it: the extension and the
        // first bytes must be those of the kind, and a project, template, preset or script file is never imported. The
        // server's probe reads much more (headers, references to other files); this is the part that needs no decoder.
        var NEVER = ["aep", "aepx", "aet", "mogrt", "ffx", "jsx", "jsxbin", "jsxinc"];
        var QT_TOP = ["ftyp", "moov", "mdat", "free", "skip", "wide", "pnot", "uuid"];
        var IMG = { ext: ["png", "jpg", "jpeg", "webp", "tif", "tiff", "psd"], sig: ["png", "jpeg", "webp", "tiff", "psd"] };
        var KIND_FILES = { image: IMG, depth: IMG, layer_split: IMG,
            video: { ext: ["mov", "mp4", "m4v", "mkv", "webm"], sig: ["qt", "ebml"] },
            sequence: { ext: ["png", "jpg", "jpeg", "tif", "tiff", "exr"], sig: ["png", "jpeg", "tiff", "exr"] },
            audio: { ext: ["wav", "mp3", "aac", "flac", "m4a", "mp4", "mov"], sig: ["wav", "mpeg_audio", "flac", "qt"] },
            model3d: { ext: ["glb"], sig: ["glb"] },
            hdri: { ext: ["exr", "hdr", "png", "jpg", "jpeg", "tif", "tiff"], sig: ["exr", "hdr", "png", "jpeg", "tiff"] },
            environment_map: { ext: ["hdr"], sig: ["hdr"] },
            // swap_placeholder takes a picture or a clip
            swap: { ext: IMG.ext.concat(["mov", "mp4", "m4v", "mkv", "webm"]), sig: IMG.sig.concat(["qt", "ebml"]) } };
        function extOf(s) {
            var slash = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\")), dot = s.lastIndexOf(".");
            return dot > slash + 1 ? s.substring(dot + 1).toLowerCase() : "";
        }
        // headOf(f): the first 16 bytes, one character per byte
        function headOf(f) {
            var s = "";
            f.encoding = "BINARY";
            if (!f.open("r")) { SCN.fail("FileNotFound", "A file given to the tool cannot be read."); }
            try { s = String(f.read(16)); } finally { f.close(); }
            return s;
        }
        function sigOf(h) {
            var four = h.substring(0, 4), at4 = h.substring(4, 8), at8 = h.substring(8, 12);
            function b(i) { return i < h.length ? h.charCodeAt(i) & 0xFF : -1; }
            if (b(0) === 0x89 && h.substring(1, 4) === "PNG") { return "png"; }
            if (b(0) === 0xFF && b(1) === 0xD8 && b(2) === 0xFF) { return "jpeg"; }
            if (four === "RIFF" && at8 === "WEBP") { return "webp"; }
            if (four === "RIFF" && at8 === "WAVE") { return "wav"; }
            if ((four.substring(0, 2) === "II" && b(2) === 0x2A && b(3) === 0) || (four.substring(0, 2) === "MM" && b(2) === 0 && b(3) === 0x2A)) { return "tiff"; }
            if (four === "8BPS") { return "psd"; }
            if (b(0) === 0x76 && b(1) === 0x2F && b(2) === 0x31 && b(3) === 0x01) { return "exr"; }
            if (h.substring(0, 10) === "#?RADIANCE" || h.substring(0, 6) === "#?RGBE") { return "hdr"; }
            if (four === "glTF") { return "glb"; }
            if (four === "fLaC") { return "flac"; }
            if (b(0) === 0x1A && b(1) === 0x45 && b(2) === 0xDF && b(3) === 0xA3) { return "ebml"; }
            if (h.length >= 12 && SCN.inList(QT_TOP, at4)) { return "qt"; }
            if (four.substring(0, 3) === "ID3" || (b(0) === 0xFF && (b(1) & 0xE0) === 0xE0)) { return "mpeg_audio"; }
            return "";
        }
        // importable(path, kind, facts): the file of an import job. facts is what the server read when it probed the file
        // ({bytes, modified_ms}, optional): a file that differs was replaced since, and is not imported.
        function importable(path, kind, facts) {
            var f = existingFile(path), e = extOf(String(path)), rule = SCN.own(KIND_FILES, kind) ? KIND_FILES[kind] : null, m = null;
            if (SCN.inList(NEVER, e)) { SCN.fail("KindMismatch", "A project, template, preset or script file is never imported."); }
            if (!rule) { SCN.fail("Internal", "The bridge has no file rule for this kind."); }
            if (!SCN.inList(rule.ext, e)) { SCN.fail("KindMismatch", "The file's name does not end as a file of this kind does (." + rule.ext.join(", .") + ")."); }
            if (!(f.length > 0)) { SCN.fail("KindMismatch", "The file is empty."); }
            if (!SCN.inList(rule.sig, sigOf(headOf(f)))) { SCN.fail("KindMismatch", "The file's first bytes are not those of a file of this kind."); }
            if (SCN.plain(facts)) {
                if (typeof facts.bytes === "number" && f.length !== facts.bytes) { SCN.fail("FileChanged", SCN.msg.FileChanged); }
                if (typeof facts.modified_ms === "number") {
                    try { m = f.modified.getTime(); } catch (e0) { m = null; }
                    // a time that cannot be read is not a time that matches: the file is refused, never taken on its size alone
                    if (typeof m !== "number" || !isFinite(m)) { SCN.fail("FileChanged", "After Effects could not read when the file was last written, so it cannot tell it is the file that was checked. Nothing was imported."); }
                    if (Math.abs(m - facts.modified_ms) > 2000) { SCN.fail("FileChanged", SCN.msg.FileChanged); }
                }
            }
            return f;
        }
        // sequenceFrames(f): how many files sit in the folder of a sequence's first frame (the Finder's own file aside): the
        // server counted the frames of a folder that held nothing else; a count that differs means the folder changed since
        function sequenceFrames(f) {
            var all = null, n = 0, i, leaf;
            try { all = f.parent.getFiles(); } catch (e) { all = null; }
            if (!all) { SCN.fail("FileNotFound", "The sequence's folder cannot be listed."); }
            for (i = 0; i < all.length; i++) {
                leaf = ""; try { leaf = decodeURI(all[i].name); } catch (e0) { leaf = String(all[i].name); }
                if (leaf === ".DS_Store") { continue; }
                if (!(all[i] instanceof File) || all[i].alias || !(all[i].length > 0)) { SCN.fail("SequenceNotAlone", "The sequence's folder holds something that is not a frame of this sequence."); }
                n++;
            }
            return n;
        }
        // mapFile(path, facts, call): the environment map of add_environment_light: a Radiance file with the name the server
        // gives the map of this very call (environment_<call id>.hdr), in the plugin's imports folder or in a
        // Scenario/environment_map/<day> folder. The map of another call is refused.
        function mapFile(path, facts, call) {
            var f = importable(path, "environment_map", facts), s = String(path), cut = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\")),
                leaf = s.substring(cut + 1), parent = s.substring(0, cut), imports = (new Folder(SCN.root() + "/imports")).fsName;
            if (typeof call !== "string" || !/^[0-9]{13}-[0-9a-f]{8}$/.test(call) || leaf !== "environment_" + call + ".hdr" ||
                    !((new Folder(parent)).fsName === imports || /[\/\\]Scenario[\/\\]environment_map[\/\\][0-9]{8}$/.test(parent))) {
                SCN.fail("InvalidParameter", "map_path must be an environment map the server wrote for this call.");
            }
            return f;
        }
        // captureFolder(path): where a capture job may write. Only a folder inside the plugin's work folder, or one named
        // scenario-<call id> (what the server creates under an out_dir); it must exist and is never created here.
        function captureFolder(path) {
            var s = noLinks(localPath(path)), cut = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\")), leaf = s.substring(cut + 1), parent = s.substring(0, cut), d;
            var work = (new Folder(SCN.root() + "/work")).fsName;
            if (!(/^scenario-[0-9]{13}-[0-9a-f]{8}$/.test(leaf) || (/^[0-9]{13}-[0-9a-f]{8}$/.test(leaf) && (new Folder(parent)).fsName === work))) {
                SCN.fail("InvalidParameter", "dir must be a folder the server made for this call.");
            }
            d = new Folder(s);
            if (!d.exists) { SCN.fail("FileNotFound", "The folder for the frames does not exist."); }
            return d;
        }
        function bin(name) {
            var found = items(function (it) { return it instanceof FolderItem && it.name === name && it.parentFolder === app.project.rootFolder; });
            if (found.length) { return found[0]; }
            return app.project.items.addFolder(name);
        }
        function folderPath(it) {
            var parts = [], f = it.parentFolder, guard = 0;
            while (f && f !== app.project.rootFolder && guard < 32) { parts.unshift(f.name); f = f.parentFolder; guard++; }
            return parts.join("/");
        }
        return { RENDERER: RENDERER, rendererName: rendererName, items: items, comps: comps, seen: seen, remembered: remembered, projectToken: projectToken, itemById: itemById, findComp: findComp,
            layerIn: layerIn, layerById: layerById, layerByName: layerByName, findLayer: findLayer, findLayers: findLayers, isModel: isModel, layerType: layerType,
            has3d: has3d, deep3d: deep3d, frameCount: frameCount, frameTime: frameTime, resolveFrames: resolveFrames, localPath: localPath, noLinks: noLinks, file: file,
            existingFile: existingFile, importable: importable, sequenceFrames: sequenceFrames, mapFile: mapFile, sigOf: sigOf, captureFolder: captureFolder,
            bin: bin, folderPath: folderPath };
    })();

    // ---- Settings kept in After Effects' own settings store (written through the panel's entry point only) --------
    // The two switches are stored as the install's id, so a later reinstall starts with both off (SPEC 2.5).
    SCN.settings = (function () {
        var SECTION = "Scenario";
        var SWITCHES = ["agents_may_modify", "agents_may_switch_renderer"];
        var NAMES = ["agents_may_modify", "agents_may_switch_renderer", "leave_prompts", "leave_prices"];
        // installId(): what an "on" switch is stored as. Without it (a bridge left behind, a partial install) both switches
        // read as off and cannot be turned on. The constant exists in the test build only.
        function installId() {
            var f, t = "";
            try {
                f = new File(SCN.root() + "/app/install_id");
                if (f.exists && !f.alias && f.length > 0 && f.length < 200 && f.open("r")) { t = String(f.read()).replace(/\s+/g, ""); f.close(); }
                if (/^[0-9a-f]{16,64}$/.test(t)) { return t; }
            } catch (e) {}
            return SCN.test ? "dev" : null;
        }
        function raw(name) {
            try { if (app.settings.haveSetting(SECTION, name)) { return String(app.settings.getSetting(SECTION, name)); } } catch (e) {}
            return "";
        }
        function get(name) {
            var id;
            if (SCN.inList(SWITCHES, name)) { id = installId(); return id !== null && raw(name) === id; }
            return raw(name) === "1";
        }
        function put(name, value) {
            var v = value ? "1" : "0";
            if (value && SCN.inList(SWITCHES, name)) {
                v = installId();
                if (v === null) { SCN.fail("Internal", "The install is incomplete (no install id), so this switch stays off. Run the installer again."); }
            }
            app.settings.saveSetting(SECTION, name, v);
        }
        function set(name, value) {
            if (!SCN.inList(NAMES, name)) { SCN.fail("InvalidParameter", "Unknown setting '" + SCN.cap(name, 64) + "'."); }
            if (typeof value !== "boolean") { SCN.fail("InvalidParameter", "A setting is true or false."); }
            // the second switch needs the first; turning the first off turns the second off, the second first: a write that
            // fails then leaves both as they were, never the second stored on behind a first that is off
            if (name === "agents_may_switch_renderer" && value && !get("agents_may_modify")) { SCN.fail("InvalidParameter", "Turn on 'Agents may modify the project' first."); }
            if (name === "agents_may_modify" && !value) { put("agents_may_switch_renderer", false); }
            put(name, value);
            return all();
        }
        function all() {
            var o = {}, i;
            for (i = 0; i < NAMES.length; i++) { o[NAMES[i]] = get(NAMES[i]); }
            return o;
        }
        // called once when the bridge starts with the application: the second switch does not survive a quit
        function resetAtStart() { try { if (raw("agents_may_switch_renderer") !== "0" && raw("agents_may_switch_renderer") !== "") { put("agents_may_switch_renderer", false); } } catch (e) {} }
        // switches(): what scenario_status and the heartbeat report
        function switches() {
            return { agents_may_modify: get("agents_may_modify"), agents_may_switch_renderer: get("agents_may_switch_renderer"), available: installId() !== null };
        }
        return { get: get, set: set, all: all, switches: switches, resetAtStart: resetAtStart, NAMES: NAMES };
    })();
