#!/usr/bin/env python3
"""Check the claims table of Scenario for After Effects (SPEC 10.1).

    python3 tools/claims.py --check     exit 0 when the table and the documents agree, 1 with the problems listed
    python3 tools/claims.py --count     the number of claims per label

`docs/CLAIMS.md` holds one row per claim: id, claim, label, evidence. A claim sentence in a document ends with its id
in brackets, for example [C12]. A document written for a person who is not checking it can carry its ids out of sight
instead, in an HTML comment at the end of the paragraph: <!-- C12, C13 -->. The check fails when:

  - a row has no label, or a label that is not one of the three;
  - a row has no evidence;
  - an id is used twice in the table;
  - a document cites an id that is not in the table;
  - a row labeled "tested offline" or "verified live" names no file that exists, or quotes a test title that is in none
    of the files it names. A document (.md) outside evidence/ does not count for a title: a sentence in a document is
    not a test. A Python file holds a title only as the name of a function it defines;
  - a claim names, outside backticks, a word written like an error type (LayerChanged) that is not a type of
    shared/errors.json;
  - a row labeled "verified live" names no file under tests/live/ or evidence/.

The records under evidence/ (live runs, install trials) are kept by the maintainers in the folder above this one, outside
the public repository. In a clone, where that folder is absent, a path under evidence/ is taken as named: it counts as a
file of the row, nothing is read from it, and a test title the row quotes is looked for only in the files that are here.
Where the folder is present, every path under it must exist, as before.

Evidence is written as file paths in backticks (relative to this plugin's folder, or to the folder above it) and test
titles in double quotes. An absolute path, or a path or link that leads out of those two folders, names no file. A
row labeled "not tested" says in words what was not done; it needs no file.

Nothing is run and nothing is written.
"""

import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.dirname(HERE)
ROOT = os.path.dirname(PLUGIN)
TABLE = os.path.join(PLUGIN, "docs", "CLAIMS.md")
DOCUMENTS = ["README.md", "AGENTS.md", "PRIVACY.md", "SECURITY.md", "docs/USER_GUIDE.md", "docs/KNOWN_LIMITATIONS.md"]
LABELS = ("verified live", "tested offline", "not tested")
ROW = re.compile(r"^\|\s*(C[0-9]+)\s*\|(.*)\|\s*$")
CITED = re.compile(r"\[(C[0-9]+)\]")
HIDDEN = re.compile(r"<!--\s*(C[0-9]+(?:\s*,\s*C[0-9]+)*)\s*-->")
ERRORS = os.path.join(PLUGIN, "shared", "errors.json")
TYPE_LIKE = re.compile(r"\b([A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+)\b")
# words written with inner capitals that are names of things, not error types
NAMES = {"ExtendScript", "JavaScript", "TypeScript", "PowerShell", "GitHub", "QuickTime", "ProRes", "OpenEXR", "PyPI", "MacBook", "HogQL"}


def cells(line):
    """The cells of one table row; a pipe inside backticks or written as \\| does not split."""
    out, cur, tick, i = [], "", False, 0
    body = line.strip()[1:-1]
    while i < len(body):
        ch = body[i]
        if ch == "\\" and i + 1 < len(body) and body[i + 1] == "|":
            cur += "|"
            i += 2
            continue
        if ch == "`":
            tick = not tick
        if ch == "|" and not tick:
            out.append(cur.strip())
            cur = ""
        else:
            cur += ch
        i += 1
    out.append(cur.strip())
    return out


def rows(path=TABLE):
    found = []
    with open(path, encoding="utf-8") as f:
        for n, line in enumerate(f, 1):
            if ROW.match(line):
                c = cells(line)
                found.append({"line": n, "id": c[0], "claim": c[1] if len(c) > 1 else "", "label": c[2] if len(c) > 2 else "",
                              "evidence": c[3] if len(c) > 3 else "", "cells": len(c)})
    return found


def resolve(rel):
    """The evidence file, only when it is inside this plugin's folder or the project folder above it. An absolute path,
    a path that climbs out with .., and a link that leads out are all refused (None)."""
    if os.path.isabs(rel):
        return None
    for base in (PLUGIN, ROOT):
        real_base = os.path.realpath(base)
        p = os.path.realpath(os.path.join(base, rel))
        if (p == real_base or p.startswith(real_base + os.sep)) and os.path.exists(p):
            return p
    return None


def record(rel):
    """True for a path written as a record under evidence/. An absolute path and a path that climbs with .. are not."""
    parts = rel.replace("\\", "/").split("/")
    return not (os.path.isabs(rel) or ".." in parts or parts[0] != "evidence" or len(parts) < 2 or not parts[-1])


def outside(rel):
    """True for a record under evidence/ when that folder is not beside this plugin's folder (a clone of the public
    repository). An absolute path and a path that climbs with .. are never taken."""
    return record(rel) and not os.path.isdir(os.path.join(ROOT, "evidence"))


def has_title(path, body, title):
    """A Python file holds a test title only as the name of a function it defines; any other file, word for word."""
    if path.endswith(".py"):
        return re.search(r"^[ \t]*(?:async[ \t]+)?def[ \t]+" + re.escape(title) + r"[ \t]*\(", body, re.M) is not None
    return title in body


def cited(line):
    """The claim ids one line of a document cites, in brackets or in an HTML comment."""
    ids = CITED.findall(line)
    for group in HIDDEN.findall(line):
        ids += re.findall(r"C[0-9]+", group)
    return ids


def error_types():
    try:
        with open(ERRORS, encoding="utf-8") as f:
            return set(json.load(f)["types"])
    except (OSError, ValueError, KeyError):
        return None


def text_of(path):
    if os.path.isdir(path):
        return ""
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return f.read()
    except OSError:
        return ""


def problems(table=TABLE, documents=None):
    out = []
    if not os.path.isfile(table):
        return ["docs/CLAIMS.md is missing"]
    found = rows(table)
    if not found:
        out.append("docs/CLAIMS.md holds no claim row")
    seen = {}
    types = error_types()
    for r in found:
        where = "%s (line %d)" % (r["id"], r["line"])
        if r["id"] in seen:
            out.append("%s: the id is already used on line %d" % (where, seen[r["id"]]))
        seen[r["id"]] = r["line"]
        if r["cells"] != 4:
            out.append("%s: a row has four cells (id, claim, label, evidence), this one has %d" % (where, r["cells"]))
            continue
        if not r["claim"]:
            out.append("%s: no claim" % where)
        if types is not None:
            for word in TYPE_LIKE.findall(re.sub(r"`[^`]*`", "", r["claim"])):
                if word not in types and word not in NAMES:
                    out.append("%s: the claim names %s, which is not an error type of shared/errors.json (a name of something else goes in backticks)" % (where, word))
        if r["label"] not in LABELS:
            out.append("%s: the label is %r, not one of: %s" % (where, r["label"], ", ".join(LABELS)))
            continue
        if not r["evidence"]:
            out.append("%s: no evidence" % where)
            continue
        if r["label"] == "not tested":
            continue
        paths = re.findall(r"`([^`]+)`", r["evidence"])
        files = [resolve(p) for p in paths]
        named = [p for p in files if p]
        kept_outside = [p for p in paths if outside(p)]
        if not named and not kept_outside:
            out.append("%s: labeled %s, and its evidence names no file that exists" % (where, r["label"]))
            continue
        if os.path.isdir(os.path.join(ROOT, "evidence")):
            for p in paths:
                if record(p) and not resolve(p):
                    out.append("%s: the record %s does not exist" % (where, p))
        if r["label"] == "verified live":
            root, plugin = os.path.realpath(ROOT), os.path.realpath(PLUGIN)
            live = [p for p in named if p.startswith(os.path.join(plugin, "tests", "live") + os.sep) or p.startswith(os.path.join(root, "evidence") + os.sep)]
            if not live and not kept_outside:
                out.append("%s: labeled verified live, and its evidence names no file under tests/live/ or evidence/" % where)
        evidence = os.path.join(os.path.realpath(ROOT), "evidence") + os.sep
        bodies = [(p, text_of(p)) for p in named if not p.endswith(".md") or p.startswith(evidence)]
        for title in re.findall(r'"([^"]+)"', r["evidence"]):
            if not any(has_title(p, b, title) for p, b in bodies) and not kept_outside:
                out.append("%s: the test title %r is in none of the files the row names" % (where, title[:80]))
    for rel in (DOCUMENTS if documents is None else documents):
        p = os.path.join(PLUGIN, rel)
        if not os.path.isfile(p):
            continue
        for n, line in enumerate(text_of(p).splitlines(), 1):
            for cid in cited(line):
                if cid not in seen:
                    out.append("%s line %d cites %s, which is not in docs/CLAIMS.md" % (rel, n, cid))
    return out


def main(argv):
    if "--count" in argv:
        found = rows() if os.path.isfile(TABLE) else []
        for label in LABELS:
            print("%-15s %d" % (label, sum(1 for r in found if r["label"] == label)))
        return 0
    bad = problems()
    for b in bad:
        print("claims: " + b)
    if bad:
        return 1
    print("claims: check passed (%d claims)" % len(rows()))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
