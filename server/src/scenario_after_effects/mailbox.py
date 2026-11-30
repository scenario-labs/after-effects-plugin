"""The mailbox transport (SPEC 2.1): job files in, result files out, the bridge's heartbeat.

The server writes a job as `inbox/<id>.json.tmp` then renames it; it withdraws one by renaming it to
`failed/<id>.withdrawn.json`; it reads a result from `outbox/<id>.json`. Paths are built only from ids that match the
protocol pattern, and stay inside the mailbox.
"""
import errno
import json
import os
import re
import secrets
import shutil
import stat
import sys
import time

from . import catalog
from .errors import ToolError, refused, scrub

ID = re.compile(catalog.CALL_ID)      # used with fullmatch: "$" alone would accept a trailing newline
FOLDERS = ("inbox", "running", "outbox", "done", "failed", "work", "imports", "panel", "clients")
MAX_JOB_BYTES = 256 * 1024
MAX_RESULT_BYTES = 8 * 1024 * 1024
MAX_STATUS_BYTES = 64 * 1024
TMP_MAX_AGE_S = 60
KEEP_RESULTS = 200
WORK_MAX_AGE_S = 7 * 86400
WORK_MAX_BYTES = 2 * 1024 ** 3
RECORD_MAX_AGE_S = 86400
SECRET_KEYS = ("prompt", "negativePrompt", "negative_prompt")


def default_root():
    if sys.platform == "win32":
        return os.path.join(os.environ.get("APPDATA") or os.path.expanduser("~\\AppData\\Roaming"), "Scenario", "After Effects")
    return os.path.join(os.path.expanduser("~"), "Library", "Application Support", "Scenario", "After Effects")


def without_prompts(value, depth=0):
    """A copy with `prompt` and `negativePrompt` removed at any depth: what a record or a withdrawn file may keep."""
    if depth > 32:
        return None
    if isinstance(value, dict):
        return {k: without_prompts(v, depth + 1) for k, v in value.items() if k not in SECRET_KEYS}
    if isinstance(value, list):
        return [without_prompts(v, depth + 1) for v in value]
    return value


def write_json(path, data, mode=0o600):
    """Write beside, then rename: a reader never sees half a file."""
    text = json.dumps(data, ensure_ascii=True, allow_nan=False, separators=(",", ":"))
    tmp = "%s.%d.%s.tmp" % (path, os.getpid(), secrets.token_hex(4))
    try:
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
        with os.fdopen(fd, "w", encoding="ascii") as f:
            f.write(text)
        os.replace(tmp, path)
    except OSError as e:
        try:
            os.unlink(tmp)
        except OSError:
            pass        # the temporary file is already gone; the first error is the one reported
        if e.errno == errno.ENOSPC:
            raise refused("DiskFull") from None
        raise


def read_json(path, cap):
    """A JSON object from a regular file under a size cap, or None. A link is never followed."""
    try:
        st = os.lstat(path)
        if not stat.S_ISREG(st.st_mode) or st.st_size == 0 or st.st_size > cap:
            return None
        with open(path, "rb") as f:
            data = json.loads(f.read(cap + 1).decode("utf-8"))
    except (OSError, ValueError, RecursionError):
        return None
    return scrub(data) if isinstance(data, dict) else None


class Mailbox:
    def __init__(self, root=None):
        self.root = os.path.abspath(root or default_root())

    # ---- paths
    def dir(self, name):
        if name not in FOLDERS:
            raise ValueError("not a mailbox folder")
        return os.path.join(self.root, name)

    def file(self, folder, id, suffix=".json"):
        if not isinstance(id, str) or not ID.fullmatch(id):
            raise refused("InvalidParameter", "An id does not have the form of a call id.")
        return os.path.join(self.dir(folder), id + suffix)

    def work(self, call_id):
        return self.file("work", call_id, "")

    # ---- the folders
    def ensure(self):
        """Create the mailbox, private to this account. Raises MailboxPermissions when the root is open to others, is a link
        or belongs to another account. Sub-folders the bridge made take the account's default mode: they are tightened."""
        try:
            os.makedirs(self.root, mode=0o700, exist_ok=True)
            st = os.lstat(self.root)
            if sys.platform != "win32":
                if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode) or st.st_uid != os.getuid() or st.st_mode & 0o077:
                    raise ToolError("MailboxPermissions", outcome="not_started", changed=False, started=False)
            for name in FOLDERS:
                path = os.path.join(self.root, name)
                os.makedirs(path, mode=0o700, exist_ok=True)
                st = os.lstat(path)
                if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
                    raise ToolError("MailboxPermissions", outcome="not_started", changed=False, started=False)
                if sys.platform != "win32" and st.st_mode & 0o077:
                    os.chmod(path, 0o700)
        except ToolError:
            raise
        except OSError as e:
            if e.errno == errno.ENOSPC:
                raise refused("DiskFull") from None
            raise ToolError("MailboxPermissions", outcome="not_started", changed=False, started=False) from None

    # ---- ids and jobs
    @staticmethod
    def new_id(now_ms=None):
        return "%013d-%s" % (int(time.time() * 1000) if now_ms is None else int(now_ms), secrets.token_hex(4))

    def submit(self, job):
        try:
            text = json.dumps(job, ensure_ascii=True, allow_nan=False, separators=(",", ":"))
        except ValueError:
            raise refused("InvalidParameter", "An argument holds a number that is not finite.") from None
        if len(text) > MAX_JOB_BYTES:
            raise refused("InvalidParameter", "The arguments are larger than a job may be (256 KB).")
        path = self.file("inbox", job["id"])
        tmp = path + ".tmp"
        try:
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "w", encoding="ascii") as f:
                f.write(text)
            os.rename(tmp, path)
        except OSError as e:
            try:
                os.unlink(tmp)
            except OSError:
                pass        # the temporary file is already gone; the first error is the one reported
            if e.errno == errno.ENOSPC:
                raise refused("DiskFull") from None
            raise refused("Internal", "The job could not be written in the plugin's folder.") from None

    def in_inbox(self, id):
        return os.path.lexists(self.file("inbox", id))

    def in_running(self, id):
        return os.path.lexists(self.file("running", id))

    def duplicate(self, id):
        return os.path.lexists(self.file("failed", id, ".duplicate.json"))

    def withdraw(self, id):
        """'withdrawn': the rename succeeded and the job never runs. 'gone': the bridge took it. 'held': the file is still in
        the inbox and could not be renamed (try again)."""
        src, dst = self.file("inbox", id), self.file("failed", id, ".withdrawn.json")
        try:
            os.rename(src, dst)
        except FileNotFoundError:
            return "gone"
        except OSError:
            return "held" if os.path.lexists(src) else "gone"
        job = read_json(dst, MAX_JOB_BYTES) or {}
        try:
            write_json(dst, {"id": id, "tool": job.get("tool"), "call": job.get("call"), "client": job.get("client"),
                             "created": job.get("created"), "withdrawn": int(time.time() * 1000)})
        except (OSError, ToolError):
            pass        # best effort: without this note the job file stays as it was
        return "withdrawn"

    # ---- results
    def result(self, id):
        path = self.file("outbox", id)
        env = read_json(path, MAX_RESULT_BYTES)
        if env is None and os.path.lexists(path):
            # the bridge publishes by rename: a file that was missing at the first read and is there now is whole. Read it
            # again; only a file that fails this second read too is unreadable
            env = read_json(path, MAX_RESULT_BYTES)
        if env is None and os.path.lexists(path):
            # a result that cannot be read is an answer all the same: the job did not report what it did
            return {"id": id, "ok": False, "error": {"type": "Internal", "message": "The result of the job could not be read."},
                    "outcome": "unknown", "changed": None, "unreadable": True}
        return env

    def remove_result(self, id):
        try:
            os.unlink(self.file("outbox", id))
        except OSError:
            pass        # no result file: nothing to remove

    def take_late(self, job_id, call_id):
        """Take a late result over: one rename wins. Returns the job's own answer, or None when it has not arrived."""
        late = os.path.join(self.work(call_id), "late.json")
        try:
            os.makedirs(self.work(call_id), mode=0o700, exist_ok=True)
            os.rename(self.file("outbox", job_id), late)
        except OSError:
            pass        # nothing to keep: the result is not there, or the folder cannot be written
        return read_json(late, MAX_RESULT_BYTES)

    # ---- the bridge's heartbeat
    def status(self):
        return read_json(os.path.join(self.root, "status.json"), MAX_STATUS_BYTES)

    def note_client(self, name, now_ms):
        try:
            write_json(os.path.join(self.dir("clients"), name + ".json"), {"name": name, "last_call": int(now_ms)})
        except (OSError, ToolError):
            pass        # best effort: a client note that cannot be written does not fail a call

    # ---- housekeeping (at start, and now and then)
    def housekeeping(self, now=None):
        now = time.time() if now is None else now
        inbox = self.dir("inbox")
        for name in self._names(inbox):
            path = os.path.join(inbox, name)
            try:
                if name.endswith(".tmp") and now - os.lstat(path).st_mtime > TMP_MAX_AGE_S:
                    os.unlink(path)
                elif name.endswith(".rejected"):
                    os.rename(path, os.path.join(self.dir("failed"), name))
            except OSError:
                pass        # best effort: the next sweep tries again
        for folder in ("outbox", "done", "failed"):
            names = sorted(n for n in self._names(self.dir(folder)) if n.endswith(".json") or n.endswith(".rejected"))
            for name in names[:-KEEP_RESULTS] if len(names) > KEEP_RESULTS else []:
                try:
                    os.unlink(os.path.join(self.dir(folder), name))
                except OSError:
                    pass        # best effort: the next sweep tries again
        self._trim_work(now)

    @staticmethod
    def _names(folder):
        try:
            return os.listdir(folder)
        except OSError:
            return []

    def _trim_work(self, now):
        work, rows, total = self.dir("work"), [], 0
        for name in self._names(work):
            path = os.path.join(work, name)
            try:
                st = os.lstat(path)
            except OSError:
                continue
            if not ID.fullmatch(name) or not stat.S_ISDIR(st.st_mode):
                continue
            size, newest = 0, st.st_mtime
            for base, _dirs, files in os.walk(path):
                for f in files:
                    try:
                        s = os.lstat(os.path.join(base, f))
                        size += s.st_size
                        newest = max(newest, s.st_mtime)
                    except OSError:
                        pass        # the file went away meanwhile: not counted
            rows.append((newest, name, path, size))
            total += size
        for newest, name, path, size in sorted(rows):
            record = os.path.join(path, "call.json")
            if now - newest > RECORD_MAX_AGE_S and os.path.lexists(record) and len(self._names(path)) > 1:
                try:
                    os.unlink(record)
                except OSError:
                    pass        # best effort: the next sweep tries again
            if now - newest > WORK_MAX_AGE_S or total > WORK_MAX_BYTES or (now - newest > RECORD_MAX_AGE_S and
                                                                         set(self._names(path)) <= {"call.json", "late.json"}):
                shutil.rmtree(path, ignore_errors=True)       # never follows a link; `path` is a folder, checked above
                total -= size
