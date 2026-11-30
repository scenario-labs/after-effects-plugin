#!/usr/bin/env python3
"""Signs the panel as it is packaged, with Adobe's ZXPSignCmd and a self-signed certificate.

    python3 tools/sign_panel.py                    sign: writes panel/META-INF/signatures.xml and panel/mimetype
    python3 tools/sign_panel.py --verify           check the signature in panel/ with Adobe's tool; writes nothing
    python3 tools/sign_panel.py --fetch            download ZXPSignCmd into tools/vendor/ (its SHA-256 is pinned below)
    python3 tools/sign_panel.py --new-certificate  make a self-signed certificate in ../signing/, outside this repository

Why. CEP loads a panel without its debug mode only when the panel carries a valid signature. A self-signed signature
shows that the files are the ones that were signed. It does not say who signed them: anyone can make such a
certificate. After Effects 27.0 on macOS accepted this signature with debug mode off in the live test of 2026-11-26
(record evidence/live/02-panel/, kept by the maintainers outside this repository).

How. The files a release ships for the panel (tools/package.py: the panel folder without its tests and its build
script) are copied to a temporary folder and signed there. ZXPSignCmd writes a .zxp, which is a zip of the same files
plus two: META-INF/signatures.xml (the SHA-256 of every file, signed) and mimetype. Those two are copied into panel/,
where tools/package.py picks them up and checks them against the panel on every build. Any change to a file of the
panel after signing makes the build stop until the panel is signed again. The two files are ignored by git: a release
is signed when it is built, and the sources never carry a signature.

What stays out of the repository: the tool (tools/vendor/, Adobe's binary, not redistributed) and the certificate with
its password (a signing/ folder beside this repository's folder, never inside it). ZXPSignCmd takes the password as an argument, so it
shows in this Mac's process list while the tool runs (under a second).

Run on macOS for a panel used on macOS (Adobe's note of November 2024 says to sign on the platform the panel runs on).
"""

import hashlib
import importlib.util
import os
import secrets
import shutil
import stat
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.dirname(HERE)
PANEL = os.path.join(PLUGIN, "panel")
VENDOR = os.path.join(HERE, "vendor")
TOOL = os.path.join(VENDOR, "ZXPSignCmd")
TOOL_VERSION = "4.1.3"
TOOL_URL = "https://raw.githubusercontent.com/Adobe-CEP/CEP-Resources/master/ZXPSignCMD/4.1.3/macOS/ZXPSignCmd"
# SHA-256 of that file as downloaded on 2026-11-26. Adobe publishes no checksum for it: this value fixes the file this
# project signed with, it does not prove where the file came from.
TOOL_SHA256 = "bc773fae0b97416fc7a462e7dadcc00270428a9913480c9b78b5606ff1cfb095"
SIGNING = os.environ.get("SCENARIO_AE_SIGNING_DIR") or os.path.join(os.path.dirname(PLUGIN), "signing")
P12 = os.path.join(SIGNING, "panel-selfsigned.p12")
PASSWORD = os.path.join(SIGNING, "password.txt")
# the fields of the self-signed certificate; they are text the signer chose, nothing checks them
CERT = {"country": "FR", "state": "Auvergne-Rhone-Alpes", "organization": "Scenario",
        "common_name": "Scenario for After Effects (self-signed build certificate)", "days": "3650"}
ADDED = ["META-INF/signatures.xml", "mimetype"]


def package():
    spec = importlib.util.spec_from_file_location("package", os.path.join(HERE, "package.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def need_tool():
    if not os.path.isfile(TOOL):
        raise SystemExit("sign: ZXPSignCmd is not in tools/vendor/ (python3 tools/sign_panel.py --fetch)")
    if sha256_file(TOOL) != TOOL_SHA256:
        raise SystemExit("sign: tools/vendor/ZXPSignCmd is not the file this project pinned (version %s)" % TOOL_VERSION)


def fetch():
    os.makedirs(VENDOR, exist_ok=True)
    tmp = TOOL + ".download"
    with urllib.request.urlopen(TOOL_URL, timeout=120) as r, open(tmp, "wb") as f:
        shutil.copyfileobj(r, f)
    got = sha256_file(tmp)
    if got != TOOL_SHA256:
        os.replace(tmp, TOOL + ".rejected")
        raise SystemExit("sign: the download does not have the pinned SHA-256 (got %s). It was kept as ZXPSignCmd.rejected and is not used." % got)
    os.replace(tmp, TOOL)
    os.chmod(TOOL, 0o755)
    print("sign: ZXPSignCmd %s is in tools/vendor/" % TOOL_VERSION)
    return 0


def run_tool(args, hide=None):
    """Runs ZXPSignCmd; returns its output. `hide` is a text never printed back (the password)."""
    try:
        r = subprocess.run([TOOL, *args], capture_output=True, text=True, timeout=300)
    except subprocess.TimeoutExpired:
        # the exception's text holds the whole command, the password included: it is dropped, not chained
        raise SystemExit("sign: ZXPSignCmd %s did not finish within 300 s" % args[0]) from None
    out = (r.stdout + r.stderr).strip()
    if hide:
        out = out.replace(hide, "<password>")
    if r.returncode != 0:
        raise SystemExit("sign: ZXPSignCmd %s failed: %s" % (args[0], out[-400:]))
    return out


def new_certificate():
    need_tool()
    if os.path.exists(P12) or os.path.exists(PASSWORD):
        raise SystemExit("sign: a certificate is already in %s. Move it away first: it is never replaced." % SIGNING)
    os.makedirs(SIGNING, exist_ok=True)
    os.chmod(SIGNING, 0o700)
    password = secrets.token_hex(24)
    fd = os.open(PASSWORD, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(password + "\n")
    run_tool(["-selfSignedCert", CERT["country"], CERT["state"], CERT["organization"], CERT["common_name"], password, P12,
              "-validityDays", CERT["days"]], hide=password)
    os.chmod(P12, 0o600)
    print("sign: a self-signed certificate is in %s (valid %s days). Keep the folder private; it is not in the repository." % (SIGNING, CERT["days"]))
    return 0


def packaged_panel(dest):
    """The panel as a release ships it, without an earlier signature."""
    mod = package()
    mod.copy_tree(PANEL, dest, skip=set(mod.PANEL_SKIP) | {"META-INF", "mimetype"})
    return mod


def verify():
    need_tool()
    with tempfile.TemporaryDirectory(prefix="scenario-ae-sign-") as tmp:
        tree = os.path.join(tmp, "panel")
        mod = package()
        mod.copy_tree(PANEL, tree, skip=mod.PANEL_SKIP)
        if not os.path.isfile(os.path.join(tree, "META-INF", "signatures.xml")):
            print("sign: the panel is not signed")
            return 1
        bad = mod.signature_problems(tree)
        if bad:
            print("sign: the signature does not match the panel: " + "; ".join(bad[:5]))
            return 1
        out = run_tool(["-verify", tree, "-certInfo", "-skipOnlineRevocationChecks"])
    print(out)
    return 0 if "Signature verified successfully" in out else 1


def sign():
    need_tool()
    if not (os.path.isfile(P12) and os.path.isfile(PASSWORD)):
        raise SystemExit("sign: no certificate in %s (python3 tools/sign_panel.py --new-certificate)" % SIGNING)
    for p in (P12, PASSWORD):
        if stat.S_IMODE(os.stat(p).st_mode) & 0o077:
            raise SystemExit("sign: %s can be read by other accounts (chmod 600)" % p)
    with open(PASSWORD, encoding="utf-8") as f:
        password = f.read().strip()
    with tempfile.TemporaryDirectory(prefix="scenario-ae-sign-") as tmp:
        tree, zxp, unz = os.path.join(tmp, "panel"), os.path.join(tmp, "panel.zxp"), os.path.join(tmp, "signed")
        mod = packaged_panel(tree)
        run_tool(["-sign", tree, zxp, P12, password], hide=password)
        with zipfile.ZipFile(zxp) as z:
            for info in z.infolist():
                name = info.filename
                if name.startswith("/") or ".." in name.split("/"):
                    raise SystemExit("sign: the .zxp holds a path this tool does not unpack: %r" % name)
            z.extractall(unz)
        before, after = {}, {}
        for root, store in ((tree, before), (unz, after)):
            for folder, _dirs, files in os.walk(root):
                for name in files:
                    full = os.path.join(folder, name)
                    store[os.path.relpath(full, root).replace(os.sep, "/")] = sha256_file(full)
        if sorted(set(after) - set(before)) != sorted(ADDED) or any(after[k] != v for k, v in before.items()) or set(before) - set(after):
            raise SystemExit("sign: the signed package is not the panel plus %s; nothing was written" % " and ".join(ADDED))
        bad = mod.signature_problems(unz)
        if bad:
            raise SystemExit("sign: the new signature does not list the panel's files: " + "; ".join(bad[:5]))
        out = run_tool(["-verify", unz, "-certInfo", "-skipOnlineRevocationChecks"])
        if "Signature verified successfully" not in out:
            raise SystemExit("sign: ZXPSignCmd does not verify what it signed: " + out[-300:])
        os.makedirs(os.path.join(PANEL, "META-INF"), exist_ok=True)
        for rel in ADDED:
            shutil.copyfile(os.path.join(unz, *rel.split("/")), os.path.join(PANEL, *rel.split("/")))
    print(out)
    print("sign: wrote panel/META-INF/signatures.xml and panel/mimetype (%d files signed)" % len(before))
    return 0


def main(argv):
    if sys.platform != "darwin":
        raise SystemExit("sign: this tool signs on macOS for macOS")
    if argv == ["--fetch"]:
        return fetch()
    if argv == ["--new-certificate"]:
        return new_certificate()
    if argv == ["--verify"]:
        return verify()
    if argv:
        raise SystemExit(__doc__.split("\n\n")[1])
    return sign()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
