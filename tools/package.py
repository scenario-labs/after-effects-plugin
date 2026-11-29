#!/usr/bin/env python3
"""Assemble the release folder of Scenario for After Effects (SPEC 9).

    python3 tools/package.py            build dist/Scenario for After Effects <version>/ and its .zip
    python3 tools/package.py --check    build in a temporary folder, compare with dist/ (folder and .zip), check the
                                        release's SHA256SUMS.txt against its files, write nothing in dist/

What goes in: the two installers and the two uninstallers; the built bridge; the panel without its tests and build
script; the server's sources, project file and lock file; the installer's Python helper; the documents that exist;
SHA256SUMS.txt, the SHA-256 of every file of payload/ and of the two uninstallers; RELEASE.json. The installers get
the panel's expected hash and the SHA-256 of SHA256SUMS.txt written into them, and check the whole payload against
the list before they write anything.

A list shipped in the same folder as what it lists detects damage (a mixed, incomplete or corrupted download). It
does not detect a deliberate change by someone who can rewrite the list and the installer too. For that, the SHA-256
of the .zip this tool prints (also written beside it as <name>.zip.sha256) is meant to be published apart from the
download, beside its link, where a person checks it with `shasum -a 256`.

The zip is reproducible: sorted entries, fixed dates and modes, so --check can compare it byte for byte.

The panel's signature. tools/sign_panel.py signs the panel as it is packaged, with Adobe's ZXPSignCmd and a
self-signed certificate, and writes two files into panel/: META-INF/signatures.xml and mimetype. This tool does not
sign: it copies those two files with the panel and checks, by itself, that the signature's list of files and SHA-256
values is exactly the packaged panel. A signature that no longer matches stops the build (sign again, or move the two
files away to build an unsigned panel). Without a signature the build says the panel is unsigned and records
"signed": false in RELEASE.json. A self-signed signature shows that the files are the ones that were signed, not who
signed them. After Effects 27.0 on macOS loaded the signed panel with CEP debug mode off in the live test of 2026-11-26
(record evidence/live/02-panel/, kept by the maintainers outside this repository).

What a person downloads: the release folder opens on a short README of its own (tools/release/README.md); the
developer README, AGENTS.md and docs/spec/ stay in the repository.

Nothing is downloaded and nothing outside this plugin's folder is read or written.
"""

import base64
import filecmp
import hashlib
import importlib.util
import json
import os
import re
import shutil
import sys
import tempfile
import time
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.dirname(HERE)
NAME = "Scenario for After Effects"
SKIP_NAMES = {".DS_Store", "__pycache__", "node_modules", ".pytest_cache", ".venv"}
PANEL_SKIP = {"test", "build.py"}
SCRIPTS = [
    "Install Scenario for After Effects.command",
    "Uninstall Scenario for After Effects.command",
    "install.ps1",
    "uninstall.ps1",
]
DOCS = ["LICENSE", "PRIVACY.md", "SECURITY.md", "CHANGELOG.md", "THIRD_PARTY_NOTICES.md"]
RELEASE_README = os.path.join("tools", "release", "README.md")   # the first page of a download, written for the person
DOC_FOLDERS = ["docs"]
DOC_SKIP = {"archive", "spec"}                                   # earlier versions never ship; the spec is a working document of the build
SIGNATURE = ("META-INF", "signatures.xml")
SIGNATURE_FILES = ["META-INF/signatures.xml", "mimetype"]        # what tools/sign_panel.py writes into panel/
LIST = "SHA256SUMS.txt"
UNINSTALLERS = ["Uninstall Scenario for After Effects.command", "uninstall.ps1"]
UNSIGNED = "panel is not signed: it loads only when CEP debug mode is on"
SIGNED = "panel is signed (self-signed certificate); After Effects 27.0 on macOS loaded it with debug mode off (2026-11-26)"
ZIP_DATE = (1980, 1, 1, 0, 0, 0)


def helper():
    spec = importlib.util.spec_from_file_location("scenario_install", os.path.join(PLUGIN, "installer", "lib", "scenario_install.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def version():
    with open(os.path.join(PLUGIN, "server", "pyproject.toml"), encoding="utf-8") as f:
        m = re.search(r'^version = "([0-9]+\.[0-9]+\.[0-9]+)"$', f.read(), re.M)
    if not m:
        raise SystemExit("package: no version in server/pyproject.toml")
    return m.group(1)


def copy_tree(src, dst, skip=()):
    """Plain files and folders only: a link anywhere stops the build."""
    os.makedirs(dst)
    for name in sorted(os.listdir(src)):
        if name in SKIP_NAMES or name in skip or name.endswith(".pyc"):
            continue
        s, d = os.path.join(src, name), os.path.join(dst, name)
        if os.path.islink(s):
            raise SystemExit("package: a link is in the sources: %s" % s)
        if os.path.isdir(s):
            copy_tree(s, d)
        else:
            copy_file(s, d)


def copy_file(src, dst):
    """One plain file; a link stops the build."""
    if os.path.islink(src):
        raise SystemExit("package: a link is in the sources: %s" % src)
    if not os.path.isfile(src):
        raise SystemExit("package: not a plain file: %s" % src)
    shutil.copyfile(src, dst)
    os.chmod(dst, 0o644)


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def listed_files(out):
    """The files SHA256SUMS.txt covers, relative to the release folder with / separators, sorted byte-wise."""
    rows = []
    for folder, dirs, files in os.walk(os.path.join(out, "payload")):
        dirs.sort()
        for name in files:
            if name == ".DS_Store":
                continue
            rows.append(os.path.relpath(os.path.join(folder, name), out).replace(os.sep, "/"))
    rows += [n for n in UNINSTALLERS if os.path.isfile(os.path.join(out, n))]
    return sorted(rows, key=lambda r: r.encode("utf-8"))


def verify_list(out):
    """Problems of a release folder against its SHA256SUMS.txt, in words; [] when every file matches."""
    p = os.path.join(out, LIST)
    if not os.path.isfile(p) or os.path.islink(p):
        return ["%s is missing" % LIST]
    bad, named = [], []
    with open(p, encoding="utf-8") as f:
        for n, line in enumerate(f.read().splitlines(), 1):
            m = re.match(r"^([0-9a-f]{64})  (.+)$", line)
            if not m:
                bad.append("%s line %d is not '<sha256>  <path>'" % (LIST, n))
                continue
            rel = m.group(2)
            named.append(rel)
            f2 = os.path.join(out, *rel.split("/"))
            if os.path.islink(f2) or not os.path.isfile(f2):
                bad.append("%s is listed and missing" % rel)
            elif sha256_file(f2) != m.group(1):
                bad.append("%s differs from its list" % rel)
    for folder, _dirs, files in os.walk(os.path.join(out, "payload")):
        for name in list(files) + list(_dirs):
            q = os.path.join(folder, name)
            if os.path.islink(q):
                bad.append("%s is a link" % os.path.relpath(q, out))
    extra = sorted(set(r for r in listed_files(out) if r.startswith("payload/")) - set(named))
    bad += ["%s is not in the list" % r for r in extra]
    return bad


def signature_problems(panel):
    """Problems of a panel folder against its own META-INF/signatures.xml, in words; [] when the signature lists exactly
    the folder's files with their SHA-256. This reads the list of the signature; it does not check the signature's own
    value or its certificate (tools/sign_panel.py --verify does, with Adobe's tool)."""
    path = os.path.join(panel, *SIGNATURE)
    try:
        with open(path, encoding="utf-8") as f:
            text = f.read()
    except (OSError, UnicodeDecodeError):
        return ["META-INF/signatures.xml cannot be read"]
    refs = re.findall(r'<Reference URI="([^"#][^"]*)">\s*<DigestMethod Algorithm="([^"]+)"/>\s*<DigestValue>([^<]+)</DigestValue>', text)
    if not refs or "<SignatureValue" not in text or "<X509Certificate>" not in text:
        return ["META-INF/signatures.xml is not a package signature"]
    listed, out = {}, []
    for uri, method, value in refs:
        if not method.endswith("#sha256"):
            out.append("%s is listed with a digest other than SHA-256" % uri)
        listed[uri] = value.strip()
    found = []
    for folder, dirs, files in os.walk(panel):
        dirs.sort()
        for name in sorted(files):
            rel = os.path.relpath(os.path.join(folder, name), panel).replace(os.sep, "/")
            if rel != "/".join(SIGNATURE):
                found.append(rel)
    for rel in found:
        if rel not in listed:
            out.append("%s is not in the signature" % rel)
            continue
        with open(os.path.join(panel, *rel.split("/")), "rb") as f:
            digest = base64.b64encode(hashlib.sha256(f.read()).digest()).decode("ascii")
        if digest != listed[rel]:
            out.append("%s changed since the panel was signed" % rel)
    for rel in sorted(set(listed) - set(found)):
        out.append("%s is in the signature and not in the panel" % rel)
    return out


def write_zip(folder, dest):
    """A reproducible zip of the release folder: sorted entries, fixed dates, 0755 for the .command files."""
    entries = []
    for root, dirs, files in os.walk(folder):
        dirs.sort()
        rel = os.path.relpath(root, os.path.dirname(folder)).replace(os.sep, "/")
        entries.append((rel + "/", None))
        for name in sorted(files):
            entries.append((rel + "/" + name, os.path.join(root, name)))
    entries.sort(key=lambda e: e[0].encode("utf-8"))
    with zipfile.ZipFile(dest, "w") as z:
        for name, src in entries:
            info = zipfile.ZipInfo(name, date_time=ZIP_DATE)
            info.create_system = 3
            if src is None:
                info.external_attr = (0o40755 << 16) | 0x10
                z.writestr(info, b"")
                continue
            info.external_attr = (0o100755 if name.endswith(".command") else 0o100644) << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            with open(src, "rb") as f:
                z.writestr(info, f.read(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    return sha256_file(dest)


def build(out):
    v = version()
    payload = os.path.join(out, "payload")
    os.makedirs(payload)
    with open(os.path.join(payload, "VERSION"), "w", encoding="utf-8") as f:
        f.write(v + "\n")

    bridge = os.path.join(PLUGIN, "host", "dist", "scenario_after_effects.jsx")
    if not os.path.isfile(bridge):
        raise SystemExit("package: the bridge is not built (python3 host/build.py)")
    os.makedirs(os.path.join(payload, "host"))
    copy_file(bridge, os.path.join(payload, "host", "scenario_after_effects.jsx"))

    copy_tree(os.path.join(PLUGIN, "panel"), os.path.join(payload, "panel"), skip=PANEL_SKIP)

    os.makedirs(os.path.join(payload, "server"))
    for name in ("pyproject.toml", "uv.lock"):
        copy_file(os.path.join(PLUGIN, "server", name), os.path.join(payload, "server", name))
    copy_tree(os.path.join(PLUGIN, "server", "src"), os.path.join(payload, "server", "src"))

    os.makedirs(os.path.join(payload, "lib"))
    copy_file(os.path.join(PLUGIN, "installer", "lib", "scenario_install.py"), os.path.join(payload, "lib", "scenario_install.py"))

    # a CEP .debug file opens an unauthenticated debugging port: a release never holds one (SPEC 8)
    for folder, _dirs, files in os.walk(payload):
        if ".debug" in files:
            raise SystemExit("package: a .debug file is in the sources (%s): it never ships" % os.path.relpath(os.path.join(folder, ".debug"), payload))
    panel_hash = helper().tree_hash(os.path.join(payload, "panel"))["sha256"]
    signed = os.path.isfile(os.path.join(payload, "panel", *SIGNATURE))
    if signed:
        bad = signature_problems(os.path.join(payload, "panel"))
        if bad:
            raise SystemExit("package: the panel's signature does not match the panel (%s%s). Sign it again with python3 tools/sign_panel.py, "
                             "or move panel/META-INF and panel/mimetype away to build an unsigned panel."
                             % ("; ".join(bad[:3]), "; and %d more" % (len(bad) - 3) if len(bad) > 3 else ""))
    elif os.path.exists(os.path.join(payload, "panel", "META-INF")) or os.path.exists(os.path.join(payload, "panel", "mimetype")):
        raise SystemExit("package: panel/ holds a part of a signature without META-INF/signatures.xml: sign again or move it away")
    missing, texts = [], {}
    for name in SCRIPTS:
        src = os.path.join(PLUGIN, "installer", name)
        if os.path.islink(src):
            raise SystemExit("package: a link is in the sources: %s" % src)
        if not os.path.isfile(src):
            missing.append(name)
            continue
        with open(src, encoding="utf-8") as f:
            text = f.read()
        if "\r" in text and not name.endswith(".ps1"):
            raise SystemExit("package: %s has Windows line ends" % name)
        if name.startswith("Install") or name == "install.ps1":
            for mark in ("@PANEL_SHA256@", "@PAYLOAD_LIST_SHA256@"):
                if text.count(mark) != 1:
                    raise SystemExit("package: %s must hold the placeholder %s once" % (name, mark))
            if ('VERSION="%s"' % v) not in text and ("$Version = '%s'" % v) not in text:
                raise SystemExit("package: %s is not version %s" % (name, v))
        texts[name] = text

    def write_script(name, text):
        with open(os.path.join(out, name), "w", encoding="utf-8", newline="") as f:
            f.write(text)
        os.chmod(os.path.join(out, name), 0o755 if name.endswith(".command") else 0o644)

    # the uninstallers first: the list covers them, and the installers carry the list's hash
    for name in UNINSTALLERS:
        if name in texts:
            write_script(name, texts[name])
    with open(os.path.join(out, LIST), "w", encoding="utf-8", newline="\n") as f:
        for rel in listed_files(out):
            f.write("%s  %s\n" % (sha256_file(os.path.join(out, *rel.split("/"))), rel))
    list_hash = sha256_file(os.path.join(out, LIST))
    for name, text in texts.items():
        if name not in UNINSTALLERS:
            write_script(name, text.replace("@PANEL_SHA256@", panel_hash).replace("@PAYLOAD_LIST_SHA256@", list_hash))

    for name in DOCS:
        src = os.path.join(PLUGIN, name)
        if os.path.isfile(src) or os.path.islink(src):
            copy_file(src, os.path.join(out, name))
    readme = os.path.join(PLUGIN, RELEASE_README)
    if os.path.isfile(readme) or os.path.islink(readme):
        copy_file(readme, os.path.join(out, "README.md"))
    for name in DOC_FOLDERS:
        src = os.path.join(PLUGIN, name)
        if os.path.isdir(src):
            copy_tree(src, os.path.join(out, name), skip=DOC_SKIP)

    with open(os.path.join(out, "PANEL_SHA256.txt"), "w", encoding="utf-8") as f:
        f.write("%s  payload/panel (names and bytes, see payload/lib/scenario_install.py tree-hash)\n" % panel_hash)
    manifest = {"name": NAME, "version": v, "panel_sha256": panel_hash, "payload_list_sha256": list_hash, "signed": signed}
    with open(os.path.join(out, "RELEASE.json"), "w", encoding="utf-8") as f:
        f.write(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
    return {"version": v, "panel_sha256": panel_hash, "payload_list_sha256": list_hash, "signed": signed, "missing": missing}


def same(a, b):
    c = filecmp.dircmp(a, b)
    if c.left_only or c.right_only or c.funny_files:
        return False
    _, mismatch, errors = filecmp.cmpfiles(a, b, c.common_files, shallow=False)
    if mismatch or errors:
        return False
    return all(same(os.path.join(a, d), os.path.join(b, d)) for d in c.common_dirs)


def claims_problems():
    """The claims table and the documents that cite it (SPEC 10.1); nothing to check before the table is written."""
    if not os.path.isfile(os.path.join(PLUGIN, "docs", "CLAIMS.md")):
        return []
    spec = importlib.util.spec_from_file_location("claims", os.path.join(HERE, "claims.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.problems()


def main(argv):
    check = "--check" in argv
    v = version()
    bad = claims_problems()
    if bad:
        for b in bad:
            print("package: claims: " + b)
        return 1
    dist = os.path.join(PLUGIN, "dist")
    target = os.path.join(dist, "%s %s" % (NAME, v))
    zipped = target + ".zip"
    with tempfile.TemporaryDirectory(prefix="scenario-ae-package-") as tmp:
        out = os.path.join(tmp, "%s %s" % (NAME, v))
        os.makedirs(out)
        info = build(out)
        zip_hash = write_zip(out, out + ".zip")
        if check:
            if not os.path.isdir(target) or not same(out, target):
                print("package: dist/ is not what the sources give (run python3 tools/package.py)")
                return 1
            if not os.path.isfile(zipped) or sha256_file(zipped) != zip_hash:
                print("package: the .zip in dist/ is not what the sources give (run python3 tools/package.py)")
                return 1
            bad = verify_list(target)
            if bad:
                for b in bad:
                    print("package: %s: %s" % (LIST, b))
                return 1
            print("package: check passed (%s, panel %s, zip sha256 %s)" % (v, info["panel_sha256"][:16], zip_hash))
            return 0
        os.makedirs(dist, exist_ok=True)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        for old in (target, zipped, zipped + ".sha256"):
            if os.path.exists(old):
                # the previous build is kept, never deleted
                base = os.path.basename(old)
                kept = os.path.join(dist, "archive", base.replace("%s %s" % (NAME, v), "%s %s %s" % (NAME, v, stamp), 1))
                os.makedirs(os.path.dirname(kept), exist_ok=True)
                os.rename(old, kept)
        shutil.copytree(out, target, copy_function=shutil.copy2)
        shutil.copyfile(out + ".zip", zipped)
    with open(zipped + ".sha256", "w", encoding="utf-8") as f:
        f.write("%s  %s\n" % (zip_hash, os.path.basename(zipped)))
    for name in info["missing"]:
        print("package: not in this build: installer/%s" % name)
    print("package: built %s" % target)
    print("package: panel sha256 %s" % info["panel_sha256"])
    print("package: release archive sha256 %s  %s" % (zip_hash, os.path.basename(zipped)))
    print("package: publish that line beside the download link; a person checks it with: shasum -a 256 \"%s\"" % os.path.basename(zipped))
    print("package: " + (SIGNED if info["signed"] else UNSIGNED))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
