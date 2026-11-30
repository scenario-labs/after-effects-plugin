"""What the server asks the operating system: the time, which processes live, After Effects' scripting preference.

One object, so the suite can replace it. Commands are constants run by absolute path with an empty environment.
macOS is the system this was run on; the Windows answers are written, not run.
"""
import os
import re
import subprocess
import sys
import time

AE_PROCESS = re.compile(r"/MacOS/After Effects\s*$", re.M)
PREF = re.compile(r'"Pref_SCRIPTING_FILE_NETWORK_SECURITY"\s*=\s*"?([0-9])')
PREFS_MAX_BYTES = 4 * 1024 * 1024


def _run(args):
    """The command's output; None when it could not run, ran out of time or exited with an error (nothing can be told from
    it). An empty text is a command that succeeded and printed nothing."""
    try:
        out = subprocess.run(args, env={}, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                             timeout=5, check=False)
    except (OSError, subprocess.SubprocessError):
        return None
    return out.stdout.decode("utf-8", "replace") if out.returncode == 0 else None


class System:
    def now_ms(self):
        return int(time.time() * 1000)

    def pid_alive(self, pid):
        if not isinstance(pid, int) or isinstance(pid, bool) or pid < 2:
            return False
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False
        except PermissionError:
            return True
        except OSError:
            return False
        return True

    def proc_started(self, pid):
        """A text that names one life of a process id (its start time), or None when it does not live. With the id it tells
        a server that is gone from another process that took its number. "pid" when the id lives and its start time cannot
        be read."""
        if not self.pid_alive(pid):
            return None
        if sys.platform == "win32":
            return "pid"
        out = _run(["/bin/ps", "-o", "lstart=", "-p", str(int(pid))])
        return out.strip() or None if out is not None else "pid"

    def ae_running(self):
        """True, False, or None when it cannot be told (then the bridge's heartbeat decides)."""
        if sys.platform != "darwin":
            return None
        out = _run(["/bin/ps", "-axo", "comm="])
        return None if out is None else bool(AE_PROCESS.search(out))

    def scripting_pref(self):
        """After Effects' 'Allow Scripts to Write Files and Access Network', as its preferences file says: True, False, or
        None when the file is not found. After Effects writes that file when it quits, so the value is as of the last quit."""
        if sys.platform == "darwin":
            base = os.path.join(os.path.expanduser("~"), "Library", "Preferences", "Adobe", "After Effects")
        elif sys.platform == "win32":
            base = os.path.join(os.environ.get("APPDATA", ""), "Adobe", "After Effects")
        else:
            return None
        try:
            versions = sorted((v for v in os.listdir(base) if re.match(r"^[0-9]+\.[0-9]+$", v)),
                              key=lambda v: [int(x) for x in v.split(".")], reverse=True)
        except OSError:
            return None
        for v in versions:
            path = os.path.join(base, v, "Adobe After Effects %s Prefs.txt" % v)
            try:
                if os.path.getsize(path) > PREFS_MAX_BYTES:
                    continue
                with open(path, "rb") as f:
                    m = PREF.search(f.read().decode("utf-8", "replace"))
            except OSError:
                continue
            return m.group(1) == "1" if m else False        # the key is absent until the box was ticked once
        return None
