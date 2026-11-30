#!/usr/bin/env python3
"""Live tests of Scenario for After Effects against a running After Effects 27.0 (macOS).

Test code, not shipped. It drives the *installed* plugin: the server installed under
~/Library/Application Support/Scenario/After Effects/app/ is started the way an AI client starts it and
spoken to over stdio (MCP), and After Effects is read through Apple events (DoScript), which do not bring
it to the front. Nothing here uses the keyboard, the mouse or the screen.

Every command writes one JSON record under evidence/live/.

  live.py info                              what After Effects answers
  live.py fixture                           build and save the test project (the open project must be empty)
  live.py dump <label>                      state of the open project
  live.py panel <name> '<json args>'        one call through the bridge's panel entry point
  live.py probe <name> '<json args>'        one small probe of After Effects (tests/live/eval.jsx)
  live.py call <label> <tool> '<json args>' [--undo] [--expect-unchanged]
                                            one tool call through the installed server, with the state before
                                            and after, the Edit > Undo label, and (with --undo) one Edit > Undo
                                            and the comparison with the state before
  live.py undo <label>                      one Edit > Undo and the Undo label before and after
"""
import hashlib
import json
import os
import queue
import subprocess
import sys
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
EVID = ROOT / "evidence" / "live"
WORK = HERE / "work"
DATA = Path.home() / "Library/Application Support/Scenario/After Effects"
PY = DATA / "app/server/.venv/bin/python"
AE = "Adobe After Effects 2027"
TMP = WORK / "tmp"


def osa(script, timeout=900):
    r = subprocess.run(["/usr/bin/osascript", "-e", script], capture_output=True, text=True, timeout=timeout)
    return r.returncode, r.stdout.strip(), r.stderr.strip()


def jsx(name, args=None, timeout=900):
    """Run tests/live/<name>.jsx inside After Effects; return what it wrote."""
    TMP.mkdir(parents=True, exist_ok=True)
    stamp = "%d-%d" % (time.time() * 1000, os.getpid())
    out = TMP / ("out-%s.json" % stamp)
    wrap = TMP / ("wrap-%s.jsx" % stamp)
    wrap.write_text(
        "var LIVE_OUT = %s;\nvar LIVE_ARGS = %s;\n"
        "try { $.evalFile(new File(%s)); $.evalFile(new File(%s)); }\n"
        "catch (e) { var f = new File(LIVE_OUT); f.open('w'); f.write('{\"ok\":false,\"error\":\"wrapper: ' + String(e).replace(/[^A-Za-z0-9 .,:()_-]/g, ' ') + ' line ' + e.line + ' file ' + String(e.fileName).replace(/[^A-Za-z0-9 .,:()_-]/g, ' ') + '\"}'); f.close(); }\n"
        % (json.dumps(str(out)), json.dumps(args if args is not None else {}), json.dumps(str(HERE / "lib.jsx")), json.dumps(str(HERE / (name + ".jsx")))),
        encoding="utf-8",
    )
    script = 'with timeout of %d seconds\ntell application "%s" to DoScript "$.evalFile(new File(\\"%s\\"))"\nend timeout' % (timeout, AE, str(wrap))
    code, so, se = osa(script, timeout + 30)
    if not out.exists():
        return {"ok": False, "error": "no answer file", "osascript": [code, so, se]}
    try:
        return json.loads(out.read_text(encoding="utf-8"))
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": "answer not JSON: %s" % e, "raw": out.read_text(encoding="utf-8", errors="replace")[:500]}


def undo_label():
    code, so, se = osa('tell application "System Events" to tell process "After Effects" to get name of menu item 1 of menu 1 of menu bar item "Edit" of menu bar 1')
    return so if code == 0 else "ERR " + se


def redo_label():
    code, so, se = osa('tell application "System Events" to tell process "After Effects" to get name of menu item 2 of menu 1 of menu bar item "Edit" of menu bar 1')
    return so if code == 0 else "ERR " + se


def front_app():
    code, so, se = osa('tell application "System Events" to get name of first process whose frontmost is true')
    return so


def heartbeat():
    try:
        s = json.loads((DATA / "status.json").read_text())
        return {"age_s": round(time.time() - s["heartbeat"] / 1000, 2), "state": s.get("state"), "switches": s.get("switches"), "counts": s.get("counts")}
    except Exception as e:  # noqa: BLE001
        return {"error": str(e)}


def sha(path):
    if not path or not Path(path).exists():
        return None
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def dump():
    d = jsx("dump")
    if not d.get("ok"):
        raise SystemExit("dump failed: %s" % json.dumps(d)[:400])
    return d["dump"]


def diff(a, b, path="", out=None, tol=1e-4):
    """Paths where two dumps differ; floats compared to 1e-4."""
    if out is None:
        out = []
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(set(a) | set(b)):
            if k not in a:
                out.append("%s/%s: added %s" % (path, k, json.dumps(b[k])[:80]))
            elif k not in b:
                out.append("%s/%s: removed" % (path, k))
            else:
                diff(a[k], b[k], path + "/" + k, out, tol)
    elif isinstance(a, list) and isinstance(b, list):
        keyed = all(isinstance(x, dict) and "id" in x for x in a + b) and (a or b)
        if keyed:
            ma, mb = {x["id"]: x for x in a}, {x["id"]: x for x in b}
            for k in sorted(set(ma) | set(mb)):
                if k not in ma:
                    out.append("%s[id %s]: added (%s)" % (path, k, mb[k].get("name")))
                elif k not in mb:
                    out.append("%s[id %s]: removed (%s)" % (path, k, ma[k].get("name")))
                else:
                    diff(ma[k], mb[k], "%s[id %s]" % (path, k), out, tol)
        elif len(a) != len(b):
            out.append("%s: length %d -> %d" % (path, len(a), len(b)))
        else:
            for i, (x, y) in enumerate(zip(a, b)):
                diff(x, y, "%s[%d]" % (path, i), out, tol)
    elif isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool) and not isinstance(b, bool):
        if abs(a - b) > tol:
            out.append("%s: %s -> %s" % (path, a, b))
    elif a != b:
        out.append("%s: %s -> %s" % (path, json.dumps(a)[:60], json.dumps(b)[:60]))
    return out


class Server:
    """The installed local server, started as a client starts it, spoken to over stdio."""

    def __init__(self, client="live-test"):
        self.p = subprocess.Popen([str(PY), "-I", "-m", "scenario_after_effects"], cwd="/", env={"HOME": str(Path.home()), "PATH": "/usr/bin:/bin"},
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.q = queue.Queue()
        self.err = []
        threading.Thread(target=self._read, daemon=True).start()
        threading.Thread(target=lambda: [self.err.append(l) for l in self.p.stderr], daemon=True).start()
        self.n = 0
        self.init = self.request("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": client, "version": "1"}}, 30)
        self.send({"jsonrpc": "2.0", "method": "notifications/initialized"})

    def _read(self):
        for line in self.p.stdout:
            line = line.strip()
            if line:
                try:
                    self.q.put(json.loads(line))
                except Exception:  # noqa: BLE001
                    pass

    def send(self, msg):
        self.p.stdin.write(json.dumps(msg) + "\n")
        self.p.stdin.flush()

    def request(self, method, params, timeout):
        self.n += 1
        rid = self.n
        self.send({"jsonrpc": "2.0", "id": rid, "method": method, "params": params})
        end = time.time() + timeout
        while time.time() < end:
            try:
                m = self.q.get(timeout=1)
            except queue.Empty:
                if self.p.poll() is not None:
                    raise SystemExit("server exited: %s" % "".join(self.err)[-800:])
                continue
            if m.get("id") == rid:
                return m
        raise SystemExit("no answer to %s within %d s" % (method, timeout))

    def call(self, tool, args, timeout=200):
        t = time.time()
        m = self.request("tools/call", {"name": tool, "arguments": args}, timeout)
        res = m.get("result", m.get("error"))
        body = res.get("structuredContent") if isinstance(res, dict) else None
        if body is None and isinstance(res, dict):
            try:
                body = json.loads(res["content"][0]["text"])
            except Exception:  # noqa: BLE001
                body = res
        # a JSON-RPC error (no result at all) is a failure as much as an MCP result with isError
        failed = "error" in m or bool(isinstance(res, dict) and res.get("isError"))
        return {"isError": failed, "seconds": round(time.time() - t, 2), "body": body}

    def call_to_end(self, tool, args):
        """Call a tool and follow still_running with wait_for_call, as an agent is told to."""
        first = self.call(tool, args)
        waits = []
        cur = first
        while isinstance(cur["body"], dict) and cur["body"].get("still_running") and (cur["body"].get("call_id") or first["body"].get("call_id")):
            cid = cur["body"].get("call_id") or first["body"].get("call_id")
            cur = self.call("wait_for_call", {"call_id": cid, "timeout": 45})
            waits.append({"seconds": cur["seconds"], "state": cur["body"].get("state"), "stage": cur["body"].get("stage")})
            if len(waits) > 40:
                break
        final = cur["body"]
        if waits and isinstance(final, dict) and "result" in final and final.get("state") == "done":
            final = final["result"]
        return {"first": first, "waits": waits, "final": final, "final_is_error": cur["isError"] or (isinstance(cur["body"], dict) and cur["body"].get("state") in ("failed", "interrupted"))}

    def close(self):
        try:
            self.p.stdin.close()
            self.p.wait(timeout=10)
        except Exception:  # noqa: BLE001
            self.p.terminate()


def record(label, data):
    EVID.mkdir(parents=True, exist_ok=True)
    data = dict(data)
    data["label"] = label
    data["when"] = time.strftime("%Y-%m-%d %H:%M:%S %z")
    path = EVID / (label + ".json")
    path.write_text(json.dumps(data, indent=1, ensure_ascii=False), encoding="utf-8")
    return path


def short(v, n=1500):
    s = json.dumps(v, ensure_ascii=False)
    return s if len(s) <= n else s[:n] + " ...(%d chars)" % len(s)


def main():
    a = sys.argv[1:]
    cmd = a[0]
    if cmd == "info":
        r = {"info": jsx("eval", {"probe": "info"}), "heartbeat": heartbeat(), "undo_label": undo_label(), "front_app": front_app()}
        print(short(r))
    elif cmd == "fixture":
        (WORK / "Projet été").mkdir(parents=True, exist_ok=True)
        aep = WORK / "Projet été" / "fixture 8bpc.aep"
        r = jsx("fixture", {"aep": str(aep), "audio": str(WORK / "media" / "tone.wav")})
        r["aep_sha256_after_save"] = sha(aep)
        print(record("03-fixture", r), short(r))
    elif cmd == "dump":
        d = dump()
        print(record(a[1], {"dump": d, "aep_sha256": sha(d.get("file"))}), "items", d["numItems"], "dirty", d["dirty"], "file", d["file"])
    elif cmd == "panel":
        r = jsx("panelcall", {"name": a[1], "args_json": a[2] if len(a) > 2 else "{}"})
        if r.get("raw"):
            try:
                r["answer"] = json.loads(r.pop("raw"))
            except Exception:  # noqa: BLE001
                pass
        print(short(r, 3000))
        if len(a) > 3:
            record(a[3], r)
    elif cmd == "probe":
        args = json.loads(a[2]) if len(a) > 2 else {}
        args["probe"] = a[1]
        print(short(jsx("eval", args)))
    elif cmd == "undo":
        before = undo_label()
        d0 = dump()
        r = jsx("undo", {"redo": "--redo" in a})
        d1 = dump()
        rec = {"undo_label_before": before, "undo_label_after": undo_label(), "redo_label_after": redo_label(), "result": r, "changes": diff(d0, d1)}
        print(record(a[1], rec), short(rec))
    elif cmd == "call":
        label, tool, args = a[1], a[2], json.loads(a[3])
        do_undo = "--undo" in a
        d0 = dump()
        h0 = sha(d0.get("file"))
        u0 = undo_label()
        fa0 = front_app()
        s = Server()
        try:
            res = s.call_to_end(tool, args)
        finally:
            s.close()
        hb = heartbeat()
        d1 = dump()
        u1, r1 = undo_label(), redo_label()
        rec = {"tool": tool, "arguments": args, "answer": res, "server_stderr_tail": "".join(s.err)[-600:],
               "undo_label_before": u0, "undo_label_after": u1, "redo_label_after": r1,
               "changes_by_the_call": diff(d0, d1), "project_file": d0.get("file"), "dirty_before": d0.get("dirty"), "dirty_after": d1.get("dirty"),
               "aep_sha256_before": h0, "aep_sha256_after": sha(d1.get("file")), "aep_on_disk_unchanged": h0 == sha(d1.get("file")),
               "heartbeat_after": hb, "front_app_before": fa0, "front_app_after": front_app()}
        if do_undo:
            ur = jsx("undo")
            d2 = dump()
            rec["undo"] = {"result": ur, "undo_label_after_undo": undo_label(), "redo_label_after_undo": redo_label(),
                           "differences_from_before_the_call": diff(d0, d2), "back_to_before": diff(d0, d2) == []}
        if "--expect-unchanged" in a:
            rec["unchanged_as_expected"] = rec["changes_by_the_call"] == []
        p = record(label, rec)
        final = res["final"]
        print(p)
        print("answer:", short(final, 2600))
        print("first answer after %.1f s; waits: %s" % (res["first"]["seconds"], res["waits"]))
        print("undo label: %r -> %r" % (u0, u1))
        print("changes (%d): %s" % (len(rec["changes_by_the_call"]), short(rec["changes_by_the_call"][:14], 1800)))
        print("aep on disk unchanged:", rec["aep_on_disk_unchanged"], "| dirty", d0.get("dirty"), "->", d1.get("dirty"), "| heartbeat", hb, "| front app", fa0, "->", rec["front_app_after"])
        if do_undo:
            print("after one Edit > Undo: back to before =", rec["undo"]["back_to_before"], short(rec["undo"]["differences_from_before_the_call"][:10], 1200), "| undo label now", rec["undo"]["undo_label_after_undo"], "| redo", rec["undo"]["redo_label_after_undo"])
    else:
        raise SystemExit(__doc__)


if __name__ == "__main__":
    main()
