#!/usr/bin/env python3
"""Check that nothing in this repository is out of place in a public one.

    python3 tools/public_check.py            exit 0 when clean, 1 with each finding as path:line: rule: text
    LINT_DENYLIST=<file> python3 tools/public_check.py
                                             also refuses every word of that file (one per line, any letter case);
                                             maintainers keep such a list outside the repository

What it refuses, in every text file git tracks (or every file under this folder when git is not there):

  - a path under a real home folder (/Users/<name>/..., /home/<name>/..., C:\\Users\\<name>\\...). Made-up names pass
    (me, test, someone, you, name, user, a name of one or two characters, dots). In the test folders, whose fixtures are
    full of made-up paths, only the home folder of the person running the check is refused;
  - a path that starts at a home folder's Developer directory;
  - an email address other than support@scenario.com, outside the test folders (their fixtures carry made-up addresses
    and credentials inside test links);
  - a reference to a numbered decision of the maintainers' private notes (D12, DECISIONS D17) or to one of their private
    files (DECISIONS.md, STATE.md, FINAL_REPORT.md, REVIEW_LOG.md, BRIEF.md);
  - a long dash (U+2014);
  - a word of the private list, when one is given.

Nothing is changed and nothing outside this folder is read, except the private list.
"""

import getpass
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
MADE_UP = {"me", "test", "a", "someone", "you", "name", "user", "username", "shared"}
LONG_DASH = "\u2014"
HOME = re.compile(r"(?:/Users/|/home/|[A-Za-z]:\\+Users\\+)([A-Za-z0-9._-]+)")
DEVELOPER = re.compile(r"~/Developer\b|\bDeveloper/(?:pro|perso|scenario-labs|Active-[A-Za-z]+)/")
EMAIL = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b")
ALLOWED_EMAILS = {"support@scenario.com", "noreply@anthropic.com"}
DECISION = re.compile(r"\bD[0-9]{1,2}\b")
PRIVATE_FILES = re.compile(r"\b(?:DECISIONS(?:\.md)?|STATE\.md|FINAL_REPORT(?:\.md)?|REVIEW_LOG(?:\.md)?|BRIEF\.md)\b")
TEST_FOLDERS = ("/test/", "/tests/")
# the lock file is generated; this file names what it refuses
SKIP_FILES = {"server/uv.lock", "tools/public_check.py"}
SKIP_FOLDERS = ("site/", "node_modules/", ".git/", "dist/", "tools/vendor/")
# a line that only tests for a long dash names it in the source
DASH_CHECKS = {"host/build.py"}


def tracked():
    try:
        out = subprocess.run(["git", "-C", REPO, "ls-files", "-z"], capture_output=True, check=True).stdout
        names = [n for n in out.decode("utf-8").split("\0") if n]
        if names:
            return names
    except (OSError, subprocess.CalledProcessError):
        pass        # no git here: walk the folder instead
    names = []
    for base, folders, files in os.walk(REPO):
        folders[:] = [f for f in folders if f not in (".git", "node_modules", ".venv", "__pycache__", "dist", "vendor")]
        for f in files:
            names.append(os.path.relpath(os.path.join(base, f), REPO).replace(os.sep, "/"))
    return names


def denylist():
    path = os.environ.get("LINT_DENYLIST")
    if not path:
        return []
    with open(path, encoding="utf-8") as f:
        return [w.strip().lower() for w in f if w.strip() and not w.startswith("#")]


def _me():
    try:
        return getpass.getuser().lower()
    except Exception:
        return ""


def findings(rel, text, words=()):
    """The problems of one file, as (line number, rule, excerpt)."""
    out = []
    in_tests = any(t in "/" + rel for t in TEST_FOLDERS)
    me = _me()
    for n, line in enumerate(text.splitlines(), 1):
        for m in HOME.finditer(line):
            name = m.group(1).lower()
            if name == me or not (in_tests or name in MADE_UP or len(name) <= 2 or not name.strip(".")):
                out.append((n, "home folder path", m.group(0)))
        if DEVELOPER.search(line):
            out.append((n, "home folder path", DEVELOPER.search(line).group(0)))
        if not in_tests:
            for m in EMAIL.finditer(line):
                if m.group(0).lower() not in ALLOWED_EMAILS:
                    out.append((n, "email address", m.group(0)))
        for m in DECISION.finditer(line):
            out.append((n, "private decision number", m.group(0)))
        for m in PRIVATE_FILES.finditer(line):
            out.append((n, "private file", m.group(0)))
        if LONG_DASH in line and rel not in DASH_CHECKS:
            out.append((n, "long dash", line.strip()[:60]))
        low = line.lower()
        for w in words:
            if w in low:
                out.append((n, "private word", w))
    return out


def main():
    words = denylist()
    problems = []
    for rel in tracked():
        if rel in SKIP_FILES or rel.startswith(SKIP_FOLDERS):
            continue
        path = os.path.join(REPO, rel)
        if not os.path.isfile(path):
            continue
        try:
            with open(path, encoding="utf-8") as f:
                text = f.read()
        except (UnicodeDecodeError, OSError):
            continue
        for n, rule, excerpt in findings(rel, text, words):
            problems.append("%s:%d: %s: %s" % (rel, n, rule, excerpt))
    for p in problems:
        print(p)
    print("public check: %s" % ("%d finding(s)" % len(problems) if problems else "clean"))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
