#!/usr/bin/env python3
"""Builds the panel folder so it is complete by itself (SPEC 2.4, 5.6, 8).

    python3 panel/build.py           copy the shared data into panel/shared/
    python3 panel/build.py --check   fail when the copies are stale or a content rule is broken

The panel is loaded as one folder (linked in debug mode during the build, signed and copied by the installer), so the data it
reads sits inside it: panel/shared/ holds copies of shared/models.json and shared/scenario-api.json, and version.json. The
sources of truth stay in shared/; --check fails when a copy differs.

Content rules checked on every run (SPEC 5.6 and 8):
  - no innerHTML, outerHTML, insertAdjacentHTML or document.write in the panel's sources;
  - no eval, new Function, or a string given to setTimeout or setInterval;
  - index.html carries the content security policy, word for word, and loads only local files;
  - no .debug file anywhere in the panel (it opens an unauthenticated debugging port);
  - no environment variable is read for credentials (process.env is named in the adapter only, for its allow-list);
  - Node and CEP names appear in adapter.js only;
  - every https.request or https.get call is given an options object with rejectUnauthorized: true, and no file under
    panel/ (tests included) turns the certificate check off (rejectUnauthorized set to false, or the Node environment
    variable that does it).
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SHARED = os.path.join(ROOT, "shared")
OUT = os.path.join(HERE, "shared")
COPIES = ("models.json", "scenario-api.json")
VERSION = "0.1.0"  # x-release-please-version

CSP = ("default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'none'; "
       "base-uri 'none'; form-action 'none'")

HTML_SINKS = re.compile(r"\b(innerHTML|outerHTML|insertAdjacentHTML)\b|document\.write\s*\(")
CODE_FROM_TEXT = re.compile(r"\beval\s*\(|\bnew\s+Function\b|\bFunction\s*\(\s*[\"']|set(?:Timeout|Interval)\s*\(\s*[\"'`]")
# an environment value read by name in the adapter: only where Windows keeps a user's data, never a credential
ENV_READ = re.compile(r"\benv(?:ironment)?\s*(?:\.|\[\s*[\"'])(?!(?:APPDATA|LOCALAPPDATA|USERPROFILE|SYSTEMROOT|SYSTEMDRIVE|WINDIR)\b)[A-Z][A-Z0-9_]{2,}")
# Written in two parts so this file does not itself hold the text it looks for.
TLS_OFF = re.compile(r"rejectUnauthorized\s*[:=]\s*(?:false|0|null|undefined|!)" + "|" + "NODE_TLS_" + "REJECT_UNAUTHORIZED")
HTTPS_CALL = re.compile(r"\bhttps\s*\.\s*(?:request|get)\s*\(")
TLS_ON = re.compile(r"(?:^|[{,\s])rejectUnauthorized\s*:\s*true\b")
NODE_NAMES = re.compile(r"\bcep_node\b|\b__adobe_cep__\b|\bchild_process\b|\bprocess\.env\b|\brequire\(\s*[\"'](?:fs|https?|net|tls|os|child_process|crypto|path)[\"']\s*\)")


def sources():
    """Every .js and .html file of the panel that ships: the page, the adapter and the core. Tests are not shipped."""
    out = []
    for base, dirs, files in os.walk(HERE):
        dirs[:] = [d for d in dirs if d not in ("test", "node_modules", "__pycache__")]
        for name in files:
            if name.endswith((".js", ".html")):
                out.append(os.path.join(base, name))
    return sorted(out)


def options_object(code, start):
    """The object literal that opens the call's arguments at code[start:], or None when the first argument is not one."""
    i = start
    while i < len(code) and code[i].isspace():
        i += 1
    if i >= len(code) or code[i] != "{":
        return None
    depth = 0
    quote = None
    escaped = False
    for j in range(i, len(code)):
        c = code[j]
        if quote:
            if escaped:
                escaped = False
            elif c == "\\":
                escaped = True
            elif c == quote:
                quote = None
            continue
        if c in "\"'`":
            quote = c
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return code[i:j + 1]
    return None


def top_level(literal):
    """An object literal with its nested objects taken out: only the request's own keys are left."""
    inner = literal[1:-1]
    while True:
        out = re.sub(r"\{[^{}]*\}", "", inner)
        if out == inner:
            return out
        inner = out


def tls_problems(rel, code):
    """Every https.request or https.get call in a shipped file gives rejectUnauthorized: true in its own options object."""
    out = []
    for m in HTTPS_CALL.finditer(code):
        n = code.count("\n", 0, m.start()) + 1
        opts = options_object(code, m.end())
        if opts is None:
            out.append("%s:%d: an https call takes its options as an object written in the call, with rejectUnauthorized: true" % (rel, n))
        elif not TLS_ON.search(top_level(opts)):
            out.append("%s:%d: an https call sets rejectUnauthorized: true (the certificate check is never left to the environment)" % (rel, n))
    return out


def tls_off_problems():
    """No text file anywhere under panel/, tests included, turns the certificate check off."""
    out = []
    for base, dirs, files in os.walk(HERE):
        dirs[:] = [d for d in dirs if d not in ("node_modules", "__pycache__")]
        for name in files:
            if not name.endswith((".js", ".html", ".json", ".py", ".xml", ".sh", ".cmd", ".ps1", ".txt", ".md")):
                continue
            path = os.path.join(base, name)
            try:
                with open(path, encoding="utf-8") as f:
                    lines = f.read().split("\n")
            except (OSError, UnicodeDecodeError):
                continue
            for n, line in enumerate(lines, 1):
                if TLS_OFF.search(line):
                    out.append("%s:%d: nothing turns the certificate check off" % (os.path.relpath(path, HERE), n))
    return out


def expected():
    files = {}
    for name in COPIES:
        with open(os.path.join(SHARED, name), "rb") as f:
            files[name] = f.read()
    files["version.json"] = (json.dumps({"version": VERSION}, indent=2) + "\n").encode()
    return files


def stale():
    out = []
    for name, data in expected().items():
        try:
            with open(os.path.join(OUT, name), "rb") as f:
                if f.read() != data:
                    out.append(name)
        except OSError:
            out.append(name)
    return out


def problems():
    out = []
    for base, dirs, files in os.walk(HERE):
        for name in files + dirs:
            if name == ".debug":
                out.append("%s: a .debug file opens a debugging port and never ships" % os.path.relpath(os.path.join(base, name), HERE))
    for path in sources():
        rel = os.path.relpath(path, HERE)
        with open(path, encoding="utf-8") as f:
            text = f.read()
        code = re.sub(r"//[^\n]*", "", re.sub(r"/\*.*?\*/", "", text, flags=re.S)) if rel.endswith(".js") else text
        for n, line in enumerate(code.split("\n"), 1):
            if HTML_SINKS.search(line):
                out.append("%s:%d: text reaches the page as text only (no innerHTML, outerHTML, insertAdjacentHTML, document.write)" % (rel, n))
            if CODE_FROM_TEXT.search(line):
                out.append("%s:%d: no code is made from text (eval, Function, a string timer)" % (rel, n))
            if rel == "adapter.js" and ENV_READ.search(line):
                out.append("%s:%d: the adapter reads no environment value outside its allow-list (no credential comes from the environment)" % (rel, n))
            if rel != "adapter.js" and rel.endswith(".js") and NODE_NAMES.search(line):
                out.append("%s:%d: Node and CEP names belong in adapter.js only" % (rel, n))
        if rel.endswith(".js"):
            out.extend(tls_problems(rel, code))
    out.extend(tls_off_problems())
    index = os.path.join(HERE, "index.html")
    if os.path.exists(index):
        with open(index, encoding="utf-8") as f:
            html = f.read()
        if ('<meta http-equiv="Content-Security-Policy" content="%s">' % CSP) not in html:
            out.append("index.html: the content security policy is missing or differs from SPEC 5.6")
        for m in re.finditer(r"""(?:src|href)\s*=\s*["']([^"']+)["']""", html):
            if re.match(r"(?i)^(?:[a-z][a-z0-9+.-]*:|//)", m.group(1)):
                out.append("index.html: only local files are loaded (%s)" % m.group(1)[:60])
        if re.search(r"<script(?![^>]*\bsrc=)[^>]*>\s*\S", html):
            out.append("index.html: no inline script")
        if re.search(r"\son[a-z]+\s*=", html):
            out.append("index.html: no inline event handler")
    out.extend(manifest_problems())
    return out


def manifest_problems():
    """CSXS/manifest.xml: one panel of this version, the page as its main path, Node on and no other browser flag."""
    import xml.etree.ElementTree as ET
    path = os.path.join(HERE, "CSXS", "manifest.xml")
    if not os.path.exists(path):
        return []
    out = []
    try:
        root = ET.parse(path).getroot()
    except ET.ParseError as e:
        return ["CSXS/manifest.xml: does not parse (%s)" % e]
    if root.get("ExtensionBundleVersion") != VERSION:
        out.append("CSXS/manifest.xml: the bundle version is not %s" % VERSION)
    listed = root.findall("./ExtensionList/Extension")
    if len(listed) != 1 or listed[0].get("Version") != VERSION:
        out.append("CSXS/manifest.xml: one extension, version %s" % VERSION)
    hosts = [(h.get("Name"), h.get("Version")) for h in root.findall("./ExecutionEnvironment/HostList/Host")]
    if hosts != [("AEFT", "[27.0,27.9]")]:
        out.append("CSXS/manifest.xml: the one host is After Effects 27.0 to 27.9")
    if [m.text for m in root.iter("MainPath")] != ["./index.html"]:
        out.append("CSXS/manifest.xml: the main path is ./index.html")
    if [p.text for p in root.iter("Parameter")] != ["--enable-nodejs"]:
        out.append("CSXS/manifest.xml: the one CEF parameter is --enable-nodejs (no mixed context, no file-access or web-security flag)")
    if list(root.iter("ScriptPath")):
        out.append("CSXS/manifest.xml: no ScriptPath (the bridge is loaded from the Startup scripts folder; the fallback of SPEC 2.4 is a decision)")
    return out


def main(argv):
    check = "--check" in argv
    found = problems()
    old = stale()
    if check:
        for name in old:
            found.append("shared/%s is stale: run python3 panel/build.py" % name)
    else:
        os.makedirs(OUT, exist_ok=True)
        for name, data in expected().items():
            with open(os.path.join(OUT, name), "wb") as f:
                f.write(data)
    for line in found:
        sys.stderr.write(line + "\n")
    if not found:
        sys.stdout.write("panel: %s\n" % ("check passed" if check else "built (%d file(s) refreshed)" % len(old)))
    return 1 if found else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
