#!/usr/bin/env python3
"""Build the bridge and host kit: one ExtendScript file from host/src, in name order.

  python3 host/build.py            release file  -> host/dist/scenario_after_effects.jsx
  python3 host/build.py --test     test file     -> host/dist/scenario_after_effects.test.jsx (fault points, kit exposed)
  python3 host/build.py --check    build both in memory, run the checks, write nothing

Values come from shared/catalog.json and shared/errors.json (generated from the server's catalog), so the bridge and the
server cannot drift. The release file is refused when it holds anything a user plugin must not do.
"""
from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

HOST = Path(__file__).resolve().parent
SRC = HOST / "src"
DIST = HOST / "dist"
SHARED = HOST.parent / "shared"
RELEASE = "scenario_after_effects.jsx"
TEST = "scenario_after_effects.test.jsx"
TEST_ONLY = ("95_test.jsx",)
OPEN, CLOSE = "(function (g) {\n", "})($.global);\n"
BRIDGE_MESSAGES = ("SwitchOff", "Expired", "BadJson", "JobInterrupted", "ClassicRenderer", "RendererNotAdvanced", "TargetChanged", "FileChanged", "ProjectChanged")

# What the release file may not hold (SPEC 2.2). Each entry: a name for the report and a pattern over the code with
# comments and string contents removed.
FORBIDDEN = [
    ("evaluates text", r"\beval\s*\("),
    ("evaluates text", r"\bFunction\s*\("),
    ("evaluates a file", r"\bevalFile\s*\("),
    ("opens a dialog", r"\b(alert|confirm|prompt)\s*\("),
    ("opens a project", r"\bapp\s*\.\s*open\s*\("),
    ("creates a project", r"\bnewProject\s*\("),
    ("closes a project", r"\bproject\s*\.\s*close\s*\("),
    ("closes a project", r"\bCloseOptions\b"),
    ("saves a project", r"\bproject\s*\.\s*save\s*\("),
    ("saves a project", r"\bsaveWithDialog\s*\("),
    ("quits After Effects", r"\bapp\s*\.\s*quit\s*\("),
    ("purges caches", r"\.\s*purge\s*\("),
    ("test-only code", r"__scenarioAETest|\bSCN\s*\.\s*faultAt\s*="),
]
ES3 = [
    ("let/const", r"\b(let|const)\s+[A-Za-z_$]"),
    ("arrow function", r"=>"),
    ("template string", r"`"),
    ("method ES3 lacks", r"\.\s*(forEach|map|filter|reduce|indexOf\s*\(\s*[^\"'\s]|trim|includes|startsWith|endsWith|padStart|repeat)\s*\("),
    ("object ES3 lacks", r"\b(JSON|Object\s*\.\s*(keys|assign|entries|values)|Array\s*\.\s*isArray)\b"),
]


def strip_code(text: str) -> str:
    """Code with comments removed and string and regex contents blanked, so the checks read code only."""
    out, i, n = [], 0, len(text)
    prev = ""  # last significant character, to tell a regex from a division
    while i < n:
        c = text[i]
        if c == "/" and text[i + 1 : i + 2] == "/":
            i = text.find("\n", i)
            i = n if i < 0 else i
            continue
        if c == "/" and text[i + 1 : i + 2] == "*":
            j = text.find("*/", i + 2)
            i = n if j < 0 else j + 2
            continue
        if c in "\"'":
            j = i + 1
            while j < n and text[j] != c:
                j += 2 if text[j] == "\\" else 1
            out.append(c + c)
            i, prev = j + 1, c
            continue
        if c == "/" and prev in "(,=:[!&|?{};\n" + "":
            j, in_class = i + 1, False
            while j < n and (text[j] != "/" or in_class):
                if text[j] == "\\":
                    j += 1
                elif text[j] == "[":
                    in_class = True
                elif text[j] == "]":
                    in_class = False
                elif text[j] == "\n":
                    break
                j += 1
            out.append("/re/")
            i, prev = j + 1, "/"
            continue
        out.append(c)
        if not c.isspace():
            prev = c
        i += 1
    return "".join(out)


def host_table(catalog: dict) -> dict:
    """The catalog's host calls without the words meant for readers."""
    def clean(node):
        if isinstance(node, dict):
            return {k: clean(v) for k, v in node.items() if k not in ("description", "title", "default", "examples")}
        if isinstance(node, list):
            return [clean(v) for v in node]
        return node
    return clean(catalog["host"])


def js(value) -> str:
    return json.dumps(value, ensure_ascii=True, separators=(",", ":"), sort_keys=True)


def build(test: bool) -> str:
    catalog = json.loads((SHARED / "catalog.json").read_text())
    errors = json.loads((SHARED / "errors.json").read_text())
    parts = []
    for path in sorted(SRC.glob("*.jsx")):
        if path.name in TEST_ONLY and not test:
            continue
        parts.append(path.read_text())
    text = "".join(parts)
    # Each source file parses as JavaScript by itself, so code scanning can read it: the one function scope that holds the
    # whole bridge, (function (g) { ... })($.global), is written here, after the first file's leading comments, and not
    # split between 00_head.jsx and 99_tail.jsx; and a value the build fills in outside a string is written in the
    # sources as /*@NAME@*/null or /*@NAME@*/0, which the next line turns back into @NAME@ before the values go in.
    lead = re.match(r"(?://[^\n]*\n)*", text).end()
    text = text[:lead] + OPEN + text[lead:] + CLOSE
    text = re.sub(r"/\*(@[A-Z_]+@)\*/(?:null|0)\b", r"\1", text)
    values = {
        "@VERSION@": catalog["version"],
        "@PROTOCOL@": str(int(catalog["protocol"])),
        "@HOST@": js(host_table(catalog)),
        "@PANEL@": js(host_table({"host": catalog["panel"]["calls"]})),
        "@PANEL_MESSAGES@": js(catalog["panel"]["errors"]),
        "@MESSAGES@": js({k: errors["types"][k]["message"] for k in BRIDGE_MESSAGES}),
        "@MAX_RENDERS@": str(int(catalog["max_renders"])),
        "@HARD_RESERVE_MS@": str(int(catalog.get("capture_hard_reserve_s", 60)) * 1000),
    }
    for key, value in values.items():
        if key not in text:
            raise SystemExit(f"build: {key} is not used in host/src")
        text = text.replace(key, value)
    left = re.findall(r"@[A-Z_]+@", text)
    if left:
        raise SystemExit(f"build: placeholders left: {sorted(set(left))}")
    return text


def problems(text: str, release: bool) -> list[str]:
    code = strip_code(text)
    found = []
    for name, pattern in (FORBIDDEN if release else []) + ES3:
        for m in re.finditer(pattern, code):
            line = code.count("\n", 0, m.start()) + 1
            found.append(f"line {line}: {name}: {m.group(0).strip()}")
    # Edit > Undo is the only menu command this file runs
    for m in re.finditer(r"executeCommand\s*\(\s*([^)]*)\)", code):
        if m.group(1).strip() != "16":
            found.append(f"line {code.count(chr(10), 0, m.start()) + 1}: menu command other than Undo: {m.group(0)}")
    # a shell is started for one constant command and for one command that ends with a checked whole number
    calls = re.findall(r"callSystem\s*\(([^;]*)\)\s*\)\s*;", text)
    allowed = {'"/bin/ps -o pid=,comm= -p $PPID"', '"/bin/ps -o comm= -p " + pid'}
    for c in calls:
        if c.strip() not in allowed:
            found.append(f"shell command not on the list: {c.strip()}")
    if text.count("callSystem") != len(calls) or len(calls) != 2:
        found.append(f"callSystem appears {text.count('callSystem')} times, 2 expected")
    if code.count("{") != code.count("}") or code.count("(") != code.count(")"):
        found.append("brackets do not balance")
    for i, line in enumerate(text.split("\n"), 1):
        if "—" in line or any(ord(ch) > 126 for ch in line):
            found.append(f"line {i}: character outside ASCII")
    return found


def main(argv: list[str]) -> int:
    check_only = "--check" in argv
    want_test = "--test" in argv
    status = 0
    for test in ([False, True] if check_only else [want_test]):
        text = build(test)
        found = problems(text, release=not test)
        name = TEST if test else RELEASE
        if found:
            status = 1
            print(f"{name}: refused")
            for f in found:
                print("  " + f)
            continue
        if check_only:
            print(f"{name}: ok ({len(text)} characters)")
        else:
            DIST.mkdir(exist_ok=True)
            # written under another name, then renamed: the test files run side by side and each one builds, so a reader
            # must never see a file half written
            part = DIST / (name + ".%d.part" % os.getpid())
            part.write_text(text)
            os.replace(part, DIST / name)
            print(f"{name}: written ({len(text)} characters)")
    return status


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
