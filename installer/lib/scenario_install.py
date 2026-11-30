"""Scenario for After Effects: what the installer and the uninstaller do in Python (SPEC 9).

One file, standard library only, run by the plugin's own interpreter in isolated mode:

    <app>/server/.venv/bin/python -I scenario_install.py <command> ...

Commands:
    client-add     add or replace this plugin's entry in a client's JSON file (Cursor, Claude Desktop)
    client-remove  remove that entry, only when it is still the one this plugin wrote
    tree-hash      SHA-256 of a folder (names and bytes), for the panel's expected hash
    pref           After Effects' scripting preference as its preferences file says

Rules for a client file (SPEC 9, item 5): only the named entry is touched; a file that does not parse is left as it
is and reported; a file that is a symbolic link is written through to its target, the link is never replaced; the
backup and the rewrite keep the original file's mode, except that the backup of a link to a file in another folder is
readable by its owner only (it sits beside the link, outside the folder that may have kept the target private); a new
file is 0600. No key and no token is ever written. An edit that would make the file larger than 5 MB is refused, so
the file stays one the next edit can read.

A file is refused, left byte for byte as it was and with no backup made, when it would not come back out as the same
JSON: NaN or Infinity, a key written twice in one object, a number that a rewrite would change (1e400,
12345678901234567890.5), or a string that cannot be written as UTF-8 (a lone surrogate, written \\ud800 in the file). Every check
runs before the backup.

The answer of client-add and client-remove says `"credentials": true` when the file holds a non-empty `headers` or
`env` value in one of its servers: the backup beside it may then hold a key or a token, and the scripts say so.

Every command prints one line of JSON and exits 0 when it did what was asked, 1 when it refused, 2 on a usage error.
"""

import argparse
import decimal
import hashlib
import json
import math
import os
import re
import stat
import sys
import tempfile

MAX_CLIENT_FILE = 5 * 1024 * 1024
MAX_PREFS_FILE = 8 * 1024 * 1024
NAME = re.compile(r"^[a-z][a-z0-9-]{0,63}$")
STAMP = re.compile(r"^[0-9]{8}-[0-9]{6}$")


class Refused(Exception):
    """The command changed nothing; the text says why, in words for the person."""


def _say(obj, code=0):
    sys.stdout.write(json.dumps(obj, ensure_ascii=True, sort_keys=True) + "\n")
    return code


# ---- client files


def _entry(args):
    """The entry this plugin writes: a local command, or the address of the hosted server. Nothing else."""
    if args.url is not None:
        if not re.match(r"^https://[a-z0-9.-]+(/[A-Za-z0-9._~/-]*)?$", args.url):
            raise Refused("The address is not an https address.")
        return {"url": args.url}
    if not args.command or not os.path.isabs(args.command):
        raise Refused("The command is not an absolute path.")
    return {"command": args.command, "args": list(args.arg or [])}


def _ours(found, entry):
    """True when the entry in the file is the one this plugin writes.

    A hosted entry is ours only when it is exactly what the installer wrote ({"url": ...} and nothing else): the same
    address with headers, an env or anything added is an entry the person rebuilt, often with their own key in it.
    A local entry is ours when it runs this plugin's own Python (a path under the plugin's own folder)."""
    if not isinstance(found, dict):
        return False
    if "url" in entry:
        return found == entry
    return found.get("command") == entry["command"]


def _target(path):
    """The file to rewrite and its state. A link is followed to its target; anything but a plain file is refused."""
    if not os.path.isabs(path):
        raise Refused("The file path is not absolute.")
    real = os.path.realpath(path)
    try:
        st = os.stat(real)
    except FileNotFoundError:
        if os.path.islink(path):
            raise Refused("The file is a link to a file that does not exist.")
        return real, None
    if not stat.S_ISREG(st.st_mode):
        raise Refused("The file is not a plain file.")
    if st.st_size > MAX_CLIENT_FILE:
        raise Refused("The file is larger than 5 MB.")
    return real, st


class _Unwritable(ValueError):
    """A value the rewrite would not give back as it was read."""


def _no_constant(name):
    raise _Unwritable("NaN or Infinity")


def _exact_float(text):
    """A number with a fraction or an exponent, kept only when writing it back gives the same value."""
    value = float(text)
    if not math.isfinite(value) or decimal.Decimal(repr(value)) != decimal.Decimal(text):
        raise _Unwritable("a number a rewrite would change")
    return value


def _no_duplicates(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise _Unwritable("a key written twice in one object")
    return obj


def _render(data):
    """The bytes the file will hold. Refused here, before any backup, when they cannot be written as they were read."""
    try:
        text = json.dumps(data, indent=2, ensure_ascii=False, allow_nan=False) + "\n"
        body = text.encode("utf-8")
    except (ValueError, UnicodeError):
        raise Refused("The file holds a value this installer cannot write back unchanged. It was left as it is.")
    if len(body) > MAX_CLIENT_FILE:
        raise Refused("The file would be larger than 5 MB after the edit. It was left as it is.")
    return body


def _credentials(data):
    """True when a server in the file has a non-empty headers or env value (a key or a token may be there)."""
    servers = data.get("mcpServers", {})
    return any(isinstance(s, dict) and any(s.get(k) for k in ("headers", "env")) for s in servers.values())


def _read(real):
    """The file as a JSON object, or Refused when it does not parse: the caller leaves it untouched."""
    with open(real, "rb") as f:
        raw = f.read(MAX_CLIENT_FILE + 1)
    try:
        text = raw.decode("utf-8")
        data = json.loads(text, parse_constant=_no_constant, parse_float=_exact_float, object_pairs_hook=_no_duplicates) if text.strip() else {}
    except _Unwritable as e:
        raise Refused("The file holds %s. It was left as it is." % e)
    except (UnicodeError, ValueError, RecursionError):
        raise Refused("The file does not parse as JSON (comments included). It was left as it is.")
    if not isinstance(data, dict):
        raise Refused("The file is not a JSON object. It was left as it is.")
    servers = data.get("mcpServers", {})
    if not isinstance(servers, dict):
        raise Refused("mcpServers in the file is not an object. It was left as it is.")
    return raw, data


def _backup(path, raw, mode, stamp):
    """One backup per install, beside the file the client names, with the original's mode. Never replaces a file.
    When that name is a link to a file in another folder, the backup is beside the link, not beside the target:
    owner-only there, whatever the target's mode, since the target's folder may be what kept it private."""
    dest = "%s.scenario-backup-%s" % (path, stamp)
    if os.path.realpath(os.path.dirname(path)) != os.path.dirname(os.path.realpath(path)):
        mode &= 0o600
    try:
        fd = os.open(dest, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
    except FileExistsError:
        return dest  # this install already kept the original
    with os.fdopen(fd, "wb") as f:
        f.write(raw)
    os.chmod(dest, mode)
    return dest


def _write(real, body, mode):
    """Write the bytes beside the target under a temporary name, give it the mode, then rename over the target."""
    folder = os.path.dirname(real)
    fd, tmp = tempfile.mkstemp(prefix=".scenario-", suffix=".tmp", dir=folder)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(body)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, mode)
        os.replace(tmp, real)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass        # the temporary file is already gone; the first error is the one raised
        raise


def client_add(args):
    entry = _entry(args)
    real, st = _target(args.file)
    if st is None:
        folder = os.path.dirname(real)
        if not os.path.isdir(folder):
            raise Refused("The client's folder does not exist: the client was never started on this account.")
        _write(real, _render({"mcpServers": {args.name: entry}}), 0o600)
        return {"result": "added", "file": args.file, "new_file": True, "backup": None, "credentials": False}
    raw, data = _read(real)
    credentials = _credentials(data)
    servers = data.setdefault("mcpServers", {})
    found = servers.get(args.name)
    if found == entry:
        return {"result": "unchanged", "file": args.file, "new_file": False, "backup": None, "credentials": credentials}
    if found is not None and args.keep_existing and not _ours(found, entry):
        # an entry of that name the person or another tool wrote: left alone
        return {"result": "kept", "file": args.file, "new_file": False, "backup": None, "credentials": credentials}
    servers[args.name] = entry
    body = _render(data)
    mode = stat.S_IMODE(st.st_mode)
    backup = _backup(args.file, raw, mode, args.stamp)
    _write(real, body, mode)
    return {"result": "replaced" if found is not None else "added", "file": args.file, "new_file": False, "backup": backup, "credentials": credentials}


def client_remove(args):
    entry = _entry(args)
    real, st = _target(args.file)
    if st is None:
        return {"result": "absent", "file": args.file, "backup": None}
    raw, data = _read(real)
    credentials = _credentials(data)
    servers = data.get("mcpServers", {})
    found = servers.get(args.name)
    if found is None:
        return {"result": "absent", "file": args.file, "backup": None, "credentials": credentials}
    if not _ours(found, entry):
        return {"result": "kept", "file": args.file, "backup": None, "credentials": credentials}
    del servers[args.name]
    body = _render(data)
    mode = stat.S_IMODE(st.st_mode)
    backup = _backup(args.file, raw, mode, args.stamp)
    _write(real, body, mode)
    return {"result": "removed", "file": args.file, "backup": backup, "credentials": credentials}


# ---- the panel's hash


def tree_hash(root):
    """SHA-256 over the sorted relative paths and the bytes of every file. A link anywhere is refused."""
    root = os.path.abspath(root)
    if os.path.islink(root) or not os.path.isdir(root):
        raise Refused("Not a folder.")
    rows = []
    for folder, dirs, files in os.walk(root, followlinks=False):
        dirs.sort()
        for d in dirs:
            if os.path.islink(os.path.join(folder, d)):
                raise Refused("A link is inside the folder: %s" % os.path.relpath(os.path.join(folder, d), root))
        for name in sorted(files):
            p = os.path.join(folder, name)
            if os.path.islink(p) or not os.path.isfile(p):
                raise Refused("Not a plain file: %s" % os.path.relpath(p, root))
            if name == ".DS_Store":
                continue
            rows.append(os.path.relpath(p, root).replace(os.sep, "/"))
    rows.sort()
    h = hashlib.sha256()
    for rel in rows:
        with open(os.path.join(root, rel), "rb") as f:
            body = f.read()
        h.update(("%s\0%d\0" % (rel, len(body))).encode("utf-8"))
        h.update(body)
    return {"sha256": h.hexdigest(), "files": len(rows)}


# ---- After Effects' scripting preference


VERSION_NUMBER = re.compile(r"^[0-9]+\.[0-9]+$")


def pref(base, version=None):
    """Allow Scripts to Write Files and Access Network, as the newest preferences file says (written at quit).

    on: true, false, or null when no preferences file is found. The same reading as the panel's adapter.
    With a version (the installer passes 27.0, where it puts the bridge), only that version's file is read.
    """
    try:
        versions = [v for v in os.listdir(base) if VERSION_NUMBER.match(v)]
    except OSError:
        return {"on": None, "version": None}
    if version is not None:
        versions = [v for v in versions if v == version]
    versions.sort(key=lambda v: (int(v.split(".")[0]), int(v.split(".")[1])), reverse=True)
    for v in versions:
        p = os.path.join(base, v, "Adobe After Effects %s Prefs.txt" % v)
        if os.path.islink(p) or not os.path.isfile(p) or os.path.getsize(p) > MAX_PREFS_FILE:
            continue
        with open(p, "rb") as f:
            text = f.read().decode("utf-8", "replace")
        m = re.search(r'"Pref_SCRIPTING_FILE_NETWORK_SECURITY"\s*=\s*"?([0-9])', text)
        return {"on": bool(m and m.group(1) == "1"), "version": v}
    return {"on": None, "version": None}


# ---- command line


def _version_number(text):
    if not VERSION_NUMBER.match(text):
        raise argparse.ArgumentTypeError("not a version number")
    return text


def main(argv=None):
    ap = argparse.ArgumentParser(prog="scenario_install")
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("client-add", "client-remove"):
        p = sub.add_parser(name)
        p.add_argument("--file", required=True)
        p.add_argument("--name", required=True)
        p.add_argument("--stamp", required=True)
        p.add_argument("--command")
        p.add_argument("--arg", action="append")
        p.add_argument("--url")
        if name == "client-add":
            p.add_argument("--keep-existing", action="store_true")
    p = sub.add_parser("tree-hash")
    p.add_argument("folder")
    p = sub.add_parser("pref")
    p.add_argument("--base", required=True)
    p.add_argument("--version", type=_version_number)
    try:
        args = ap.parse_args(argv)
    except SystemExit:
        return 2
    try:
        if args.cmd in ("client-add", "client-remove"):
            if not NAME.match(args.name):
                raise Refused("Not a server name.")
            if not STAMP.match(args.stamp):
                raise Refused("Not a time stamp.")
            if (args.url is None) == (args.command is None):
                raise Refused("Give a command or an address, one of the two.")
            return _say(client_add(args) if args.cmd == "client-add" else client_remove(args))
        if args.cmd == "tree-hash":
            return _say(tree_hash(args.folder))
        return _say(pref(args.base, args.version))
    except Refused as e:
        return _say({"result": "refused", "reason": str(e)}, 1)
    except OSError as e:
        return _say({"result": "refused", "reason": "The file could not be read or written (%s)." % e.__class__.__name__}, 1)
    except (ValueError, UnicodeError, RecursionError):
        # a last net: every known case is refused above, before any backup
        return _say({"result": "refused", "reason": "The file holds a value this installer cannot handle. It was left as it is."}, 1)


if __name__ == "__main__":
    sys.exit(main())
