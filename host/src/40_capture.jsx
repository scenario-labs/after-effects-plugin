    // ---- Frames to look at ---------------------------------------------------------------------------------------------
    SCN.capture = (function () {
        function pad(n, w) { var s = String(n); while (s.length < w) { s = "0" + s; } return s; }
        // frame(c, f, file, limitMs, left): comp.saveFrameToPng is asynchronous: the file appears after the call returns, so wait
        // for it, then for its size to hold. An existing file is never replaced. f is a frame number, 0 to N-1. left() is the
        // time the call still has for renders: a wait cut by it raises FrameTimeout with details.cut, which a capture reports
        // as incomplete, not as a failed frame.
        // The limit is one deadline on the clock, from before the render starts: the time the call itself and the file reads
        // take counts, no sleep goes past it, and a size is taken as held only after a full 150 ms that ends before it.
        function frame(c, f, file, limitMs, left) {
            var size = -1, limit = limitMs || 180000, room, cut = false, held = false, x, t0, end;
            function rest() { return end - SCN.now(); }
            if (file.exists) { SCN.fail("FileExists", "The target already exists: " + file.name); }
            if (left) { room = left(); if (room < limit) { limit = Math.max(0, room); cut = true; } }
            if (cut && limit < 1000) { SCN.fail("FrameTimeout", "The call has no time left for frame " + f + ".", { cut: true }); }
            t0 = SCN.now(); end = t0 + limit;
            // a quarter frame inside the frame: a time computed as f / rate can fall just under the frame on fractional rates
            c.saveFrameToPng((f + 0.25) / c.frameRate, file);
            while (!file.exists && rest() > 0) { $.sleep(Math.min(100, rest())); }
            // a large PNG can exist before it is complete: wait until its size holds for 150 ms
            while (file.exists && rest() >= 150) {
                $.sleep(150);
                x = new File(file.fsName);
                if (x.length > 0 && x.length === size) { held = true; break; }
                size = x.length;
            }
            // the reads that found the size held take time too: a frame held only past the deadline is not taken
            if (!held || rest() < 0) { SCN.fail("FrameTimeout", "Frame " + f + " was not written after " + Math.round(limit / 1000) + " s.", cut ? { cut: true } : null); }
            return { path: file.fsName, frame: f, display_frame: f + Math.round(c.displayStartTime * c.frameRate), time: f / c.frameRate, wait_ms: SCN.now() - t0 };
        }
        // project(): what a reader needs to interpret the PNG files. At 32 bpc the PNG holds one tenth of the values; in a
        // linearized project it holds linear values.
        function project() {
            var p = app.project, o = { bpc: 8, linearized: false, working_space: "", color_engine: "adobe" };
            try { o.bpc = p.bitsPerChannel; } catch (e0) {}
            try { o.linearized = !!p.linearizeWorkingSpace; } catch (e1) {}
            try { o.working_space = SCN.cap(p.workingSpace, 128); } catch (e2) {}
            try { if (p.colorManagementSystem === 1) { o.color_engine = "ocio"; } } catch (e3) {}
            return o;
        }
        // info(c): the same, plus what belongs to the comp: its background is not in the PNG (written transparent), and an
        // Advanced 3D comp saved at 32 bpc comes back on about 25 levels.
        function info(c) {
            var o = project(), bg = [0, 0, 0], k;
            try { for (k = 0; k < 3; k++) { bg[k] = Math.max(0, Math.min(1, c.bgColor[k])); } } catch (e4) {}
            o.png_scale = o.bpc === 32 ? 0.1 : 1;
            o.background = bg;
            o.renderer = SCN.core.rendererName(c);
            o.quantized = o.bpc === 32 && usesAdvanced(c, 0, {}, { n: 0 });
            return o;
        }
        // usesAdvanced(c): the comp, or a comp nested in it (8 levels, 500 comps looked in at most), renders with Advanced 3D.
        // seen keeps the shallowest depth each comp was looked in from, as deep3d does (20_core.jsx).
        function usesAdvanced(c, depth, seen, count) {
            var i, src;
            if (SCN.core.rendererName(c) === "advanced") { return true; }
            if (depth >= 8 || (SCN.own(seen, c.id) && seen[c.id] <= depth) || count.n >= 500) { return false; }
            seen[c.id] = depth; count.n++;
            for (i = 1; i <= c.numLayers; i++) {
                src = null;
                try { src = c.layer(i).source; } catch (e) { src = null; }
                if (src instanceof CompItem && usesAdvanced(src, depth + 1, seen, count)) { return true; }
            }
            return false;
        }
        return { frame: frame, project: project, info: info, pad: pad };
    })();
