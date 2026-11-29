"""The one path rule, server side (SPEC 2.3, "Local paths only").

Opening a path that names a host makes the machine contact it. Every path argument goes through `form` (rules 1 to 3, on
the text alone) and then `resolve` (rule 4: one component at a time with lstat, links read with readlink and checked before
they are followed). Nothing is opened here, and no stat that follows a link runs. The bridge applies the same rule again
(host/src/20_core.jsx, localPath and noLinks).

macOS is the system this was run on. The Windows branch is written, not run.
"""
import ctypes
import os
import re
import stat
import sys
import unicodedata

from .errors import refused

MAX_LINKS = 16
MAX_LENGTH = 1024
NET_MAC = ("net", "home", "network")
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
_PERCENT = re.compile(r"%[0-9A-Fa-f]{2}")
_DRIVE = re.compile(r"^[A-Za-z]:[\\/]")
_MNT_NOWAIT = 2
_MNT_AUTOMOUNTED = 0x00400000

NETWORK = "A path names a network location. Paths must be on this computer or on a volume the person already mounted."
SYSTEM_VOLUMES = ("A path is under /System/Volumes, where macOS keeps its automounted network folders. "
                  "Give the path as the Finder shows it.")
AUTOMOUNT = "A path is under a folder that macOS mounts from the network on demand. Paths must be on this computer."
DOT_ROOT = ("A path starts in a folder of the system whose name begins with a dot (/.nofollow, /.resolve, /.vol and the like), "
            "where macOS reaches other folders under another name. Give the path as the Finder shows it.")


def system():
    return "win" if sys.platform == "win32" else "mac" if sys.platform == "darwin" else "posix"


class _Statfs(ctypes.Structure):
    _fields_ = [("f_bsize", ctypes.c_uint32), ("f_iosize", ctypes.c_int32), ("f_blocks", ctypes.c_uint64),
                ("f_bfree", ctypes.c_uint64), ("f_bavail", ctypes.c_uint64), ("f_files", ctypes.c_uint64),
                ("f_ffree", ctypes.c_uint64), ("f_fsid", ctypes.c_int32 * 2), ("f_owner", ctypes.c_uint32),
                ("f_type", ctypes.c_uint32), ("f_flags", ctypes.c_uint32), ("f_fssubtype", ctypes.c_uint32),
                ("f_fstypename", ctypes.c_char * 16), ("f_mntonname", ctypes.c_char * 1024),
                ("f_mntfromname", ctypes.c_char * 1024), ("f_flagext", ctypes.c_uint32), ("f_reserved", ctypes.c_uint32 * 7)]


def _mount_table():
    """[(mount point, device)] of what macOS mounts on demand, from the live mount table: file systems of type autofs, and
    volumes the automounter mounted. Read at each call, so maps that come from a directory service or a direct map are
    seen. On another system the list is empty. A table that cannot be read refuses the path (Internal): the rule fails
    closed."""
    if sys.platform != "darwin":
        return []
    try:
        libc = ctypes.CDLL(None, use_errno=True)
        fn = getattr(libc, "getfsstat$INODE64", None) or libc.getfsstat
        fn.restype = ctypes.c_int
        n = fn(None, 0, _MNT_NOWAIT)
        if n <= 0:
            raise OSError(ctypes.get_errno(), "getfsstat")
        buf = (_Statfs * (n + 16))()
        n = fn(ctypes.byref(buf), ctypes.sizeof(buf), _MNT_NOWAIT)
        if n <= 0:
            raise OSError(ctypes.get_errno(), "getfsstat")
        out = []
        for i in range(n):
            if buf[i].f_fstypename == b"autofs" or buf[i].f_flags & _MNT_AUTOMOUNTED:
                out.append((os.fsdecode(buf[i].f_mntonname), buf[i].f_fsid[0] & 0xFFFFFFFF))
        return out
    except Exception:
        raise refused("Internal", "The list of mounted volumes could not be read, so no path argument is accepted.") from None


def automounts():
    """The mount points of _mount_table()."""
    return [point for point, _dev in _mount_table()]


def automount_devices():
    """The devices of _mount_table(): what lstat reports for an automount point, whatever name led to it."""
    return {dev for _point, dev in _mount_table()}


def _key(text):
    return unicodedata.normalize("NFC", text).casefold()


def _refuse_text(text):
    """Rule 1, and the two leading separators of rule 3: what is refused whatever the system."""
    if not isinstance(text, str) or len(text) > MAX_LENGTH:
        raise refused("InvalidParameter", "A path is not text, or is longer than %d characters." % MAX_LENGTH)
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        raise refused("InvalidParameter", "A path holds a character that cannot be written.") from None
    if _CONTROL.search(text):
        raise refused("InvalidParameter", "A path holds a control character.")
    if _PERCENT.search(text):
        raise refused("InvalidParameter", "A path holds '%' followed by two hex digits, which After Effects may read as another "
                                          "name. Rename the file or folder.")
    if len(text) >= 2 and text[0] in "/\\" and text[1] in "/\\":
        raise refused("NetworkPath", NETWORK)


def _refuse_network(segments, mounts):
    """Rule 3 on macOS, on the segments reached so far. All three are prefix rules, so a path that passes holds no refused
    folder above it."""
    low = [_key(s) for s in segments]
    if not low:
        return
    # /.nofollow, /.resolve and /.vol reach any folder under another name (/.nofollow/System/Volumes/Data/home is the
    # automount of /home); no file a person works with sits in a dot folder of the root
    if low[0].startswith("."):
        raise refused("NetworkPath", DOT_ROOT)
    if low[0] in NET_MAC:
        raise refused("NetworkPath", NETWORK)
    if low[:2] == ["system", "volumes"]:
        raise refused("NetworkPath", SYSTEM_VOLUMES)
    for point in mounts:
        parts = [_key(s) for s in point.split("/") if s]
        if parts and low[:len(parts)] == parts:
            raise refused("NetworkPath", AUTOMOUNT)


def form(path, kind=None, mounts=None):
    """Rules 1 to 3 on the text. Returns the normal form: one separator, no '.' segment, no trailing separator.
    kind is 'mac', 'win' or 'posix' (default: this system); mounts is the list of automount points (default: read live)."""
    kind = kind or system()
    _refuse_text(path)
    if kind == "win":
        if not _DRIVE.match(path):
            raise refused("PathNotAbsolute")
        head, sep, segments = path[0] + ":\\", "\\", re.split(r"[\\/]", path[3:])
    else:
        if not path.startswith("/"):
            raise refused("PathNotAbsolute")
        if "\\" in path:
            raise refused("InvalidParameter", "A path holds a backslash. Rename the file or folder.")
        head, sep, segments = "/", "/", path[1:].split("/")
    if ".." in segments:
        raise refused("InvalidParameter", "A path holds a '..' segment. Give the path without it.")
    segments = [s for s in segments if s not in ("", ".")]
    if kind == "mac":
        _refuse_network(segments, automounts() if mounts is None else mounts)
    return head + sep.join(segments)


def _lstat(path):
    try:
        return os.lstat(path)
    except (FileNotFoundError, NotADirectoryError):
        return None
    except OSError:
        raise refused("FileNotFound", "A folder on the way to a file given to the tool cannot be read.") from None


def resolve(path, kind=None, mounts=None, devices=None):
    """Rules 1 to 4. Returns the path with every link followed, after each link's target passed the same rule. A part that
    does not exist is kept as written: what does not exist holds no link. Existence is the caller's check.
    The names of rule 3 are a list of spellings; the device check below does not depend on spelling: a component that
    lstat reports on an automount's device is refused before anything is looked up under it."""
    kind = kind or system()
    if kind == "mac" and mounts is None:
        table = _mount_table()
        mounts = [point for point, _dev in table]
        if devices is None:
            devices = {dev for _point, dev in table}
    if devices is None:
        devices = automount_devices() if kind == "mac" else set()
    normal = form(path, kind, mounts)
    if kind == "win":
        return _resolve_win(normal)
    todo = [s for s in normal.split("/") if s]
    done = []                                   # segments already reached: none of them is a link
    links = 0
    while todo:
        name = todo.pop(0)
        if name in ("", "."):
            continue
        if name == "..":                        # only from a link's target; exact, since nothing in `done` is a link
            if done:
                done.pop()
            continue
        if kind == "mac":
            _refuse_network(done + [name], mounts)       # before anything is looked up under it
        here = "/" + "/".join(done + [name])
        st = _lstat(here)
        if st is None:
            rest = [s for s in todo if s not in ("", ".")]
            if ".." in rest:
                raise refused("InvalidParameter", "A path goes through a link whose target does not exist.")
            done += [name] + rest
            todo = []
            break
        if (st.st_dev & 0xFFFFFFFF) in devices:
            raise refused("NetworkPath", AUTOMOUNT)
        if not stat.S_ISLNK(st.st_mode):
            done.append(name)
            continue
        links += 1
        if links > MAX_LINKS:
            raise refused("InvalidParameter", "A path goes through more than %d links." % MAX_LINKS)
        try:
            target = os.readlink(here)
        except OSError:
            raise refused("FileNotFound", "A link on the way to a file given to the tool cannot be read.") from None
        _refuse_text(target)                    # the target is checked before it is followed
        if "\\" in target:
            raise refused("InvalidParameter", "A path goes through a link whose target holds a backslash.")
        if target.startswith("/"):
            done = []
        todo = target.split("/") + todo
    out = "/" + "/".join(done)
    if kind == "mac":
        _refuse_network(done, mounts)
    return out


def _resolve_win(normal):
    """Windows, written, not run: a link or a junction on the way is refused, where macOS follows it after the check."""
    parts = normal[3:].split("\\") if len(normal) > 3 else []
    here = normal[:3]
    for name in parts:
        here = here + name if here.endswith("\\") else here + "\\" + name
        st = _lstat(here)
        if st is None:
            break
        if stat.S_ISLNK(st.st_mode) or getattr(st, "st_reparse_tag", 0):
            raise refused("InvalidParameter", "A path goes through a link or a junction. Give the real path.")
    return normal


def is_link(path):
    st = _lstat(path)
    return st is not None and stat.S_ISLNK(st.st_mode)


def inside(path, folder):
    """True when path is folder or under it (both already resolved)."""
    path, folder = os.path.normpath(path), os.path.normpath(folder)
    return path == folder or path.startswith(folder.rstrip(os.sep) + os.sep)
