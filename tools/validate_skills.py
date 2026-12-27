#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = [
#   "skills-ref @ git+https://github.com/agentskills/agentskills.git@69ef37e9424c0a7ea9dd2293b559e43ec8176379#subdirectory=skills-ref",
# ]
# ///
"""Check the published skills of this repository, skills/<name>/SKILL.md.

    uv run --no-project --python 3.12 tools/validate_skills.py     exit 0 when every skill passes, 1 with the problems listed

Three checks per skill:

  - the Agent Skills specification (https://agentskills.io), through its reference validator, skills-ref, taken at the
    commit named in the header above. uv reads that header and installs it for the run; nothing is added to the
    server's lock file;
  - the house rules below, which the specification does not hold: the frontmatter is name, description and license
    and nothing else; the description starts "Use when" and stays under 500 characters; the body is at most 2500
    words; a skill that names a sibling skill carries the sentence that says how to load a missing one, word for
    word; no skill tells an agent to install skills;
  - the checks of Scenario's public skills repository, scenario-labs/skills, themselves: its style, supporting files,
    formatting and spelling checks, taken at SKILLS_COMMIT and run on a temporary copy of that repository with the
    skills of this one beside its own. Needs git, Node.js, pnpm and the network. The skills live here, with the plugin
    they teach: nothing is sent to that repository.

The house rules need nothing installed, so the installer suite runs them (installer/tests/test_validate_skills.py).
`--house` runs them alone.

Nothing is changed in this repository.
"""

import os
import re
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
SKILLS = os.path.join(REPO, "skills")

# The release of scenario-labs/skills whose checks are run: skills-v0.65.0. Move both together.
SKILLS_REPO = "https://github.com/scenario-labs/skills.git"
SKILLS_COMMIT = "b203e84d4452d3c387e6f35cb5e1c785e304ec54"

FIELDS = ["name", "description", "license"]
DESCRIPTION_STARTS = "Use when"
DESCRIPTION_UNDER = 500
BODY_AT_MOST = 2500
# The same sentence in every Scenario skill that names another one: neither the specification nor the skills CLI
# resolves a skill another skill needs, so this sentence is how an agent gets it.
SIBLING_SENTENCE = (
    "If a sibling skill named here is missing from your available skills, load it with `skill_get` (Scenario MCP) "
    "or ask the user to install it (https://github.com/scenario-labs/skills#install); unattended, proceed from "
    "tool schemas and flag the gap."
)
SIBLING = re.compile(r"`(scenario(?:-[a-z0-9]+)*)`")
INSTALL_COMMAND = re.compile(r"\bskills(?:@\S*)?\s+add\b")
FIELD = re.compile(r"^([A-Za-z][A-Za-z0-9_-]*):(?: (.*))?$")


def folders(skills=None):
    """The skill folders, in name order: every folder under skills/."""
    skills = SKILLS if skills is None else skills
    if not os.path.isdir(skills):
        return []
    return [os.path.join(skills, n) for n in sorted(os.listdir(skills)) if os.path.isdir(os.path.join(skills, n))]


def split(text):
    """(fields, body) of a SKILL.md: the top-level frontmatter fields in order, as (name, value), then the rest.

    A value is read as one line, with its double quotes taken off: enough for the three fields a skill here may have.
    None when the file does not open with a frontmatter block.
    """
    lines = text.split("\n")
    if not lines or lines[0] != "---" or "---" not in lines[1:]:
        return None
    end = lines.index("---", 1)
    fields = []
    for line in lines[1:end]:
        m = FIELD.match(line)
        if m:
            value = (m.group(2) or "").strip()
            if len(value) >= 2 and value[0] == value[-1] == '"':
                value = value[1:-1].replace('\\"', '"')
            fields.append((m.group(1), value))
        elif line.strip():
            fields.append((None, line))
    return fields, "\n".join(lines[end + 1:])


def house_problems(name, text):
    """The house rules one SKILL.md breaks, one sentence each; name is its folder's name."""
    parts = split(text)
    if parts is None:
        return ["SKILL.md does not open with a frontmatter block between two --- lines"]
    fields, body = parts
    out = []
    names = [k for k, _ in fields]
    if None in names:
        # nothing below can be judged on a value read in part
        return ["a frontmatter value runs over several lines: write each field on one line"]
    if sorted(k for k in names if k) != sorted(FIELDS):
        out.append("the frontmatter is %s; it must be %s and nothing else"
                   % (", ".join(k for k in names if k) or "empty", ", ".join(FIELDS)))
    description = dict((k, v) for k, v in fields if k).get("description", "")
    if not description.startswith(DESCRIPTION_STARTS + " "):
        out.append('the description must start "%s"' % DESCRIPTION_STARTS)
    if len(description) >= DESCRIPTION_UNDER:
        out.append("the description is %d characters; it must stay under %d" % (len(description), DESCRIPTION_UNDER))
    words = len(body.split())
    if words > BODY_AT_MOST:
        out.append("the body is %d words; it must not pass %d" % (words, BODY_AT_MOST))
    siblings = sorted(set(SIBLING.findall(body)) - {name})
    if siblings and SIBLING_SENTENCE not in " ".join(body.split()):
        out.append("the skill names %s and does not carry the sibling sentence, word for word: %s"
                   % (", ".join(siblings), SIBLING_SENTENCE))
    if INSTALL_COMMAND.search(body):
        out.append("the skill carries a command that installs skills; point to skill_get or ask the user instead")
    return out


def problems(skills=None, reference=True):
    """Every problem, as 'skills/<name>: sentence'. With reference, the reference validator runs first."""
    found = folders(skills)
    if not found:
        return ["no skill folder under skills/"]
    validate = None
    if reference:
        from pathlib import Path

        from skills_ref import validate
    out = []
    for folder in found:
        name = os.path.basename(folder)
        entry = os.path.join(folder, "SKILL.md")
        if not os.path.isfile(entry) or os.path.islink(entry):
            out.append("skills/%s: no SKILL.md, or a link in its place" % name)
            continue
        if validate is not None:
            out.extend("skills/%s: %s" % (name, p) for p in validate(Path(folder)))
        with open(entry, encoding="utf-8") as f:
            text = f.read()
        out.extend("skills/%s: %s" % (name, p) for p in house_problems(name, text))
    return out


def skills_repo_problems(skills=None):
    """What the checks of scenario-labs/skills say of the skills of this repository, one entry per check that fails."""
    found = folders(skills)
    # in a git hook these name this repository's index, and git would write there
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    out = []
    with tempfile.TemporaryDirectory(prefix="scenario-skills-") as tmp:
        def run(*command):
            return subprocess.run(command, cwd=tmp, env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)

        for command in (["git", "init", "-q"], ["git", "fetch", "-q", "--depth", "1", SKILLS_REPO, SKILLS_COMMIT],
                        ["git", "checkout", "-q", "FETCH_HEAD"],
                        ["pnpm", "install", "--frozen-lockfile", "--ignore-scripts"]):
            done = run(*command)
            if done.returncode:
                return ["scenario-labs/skills could not be set up, %s failed: %s" % (" ".join(command[:2]), done.stdout.strip())]
        ours = []
        for folder in found:
            path = "skills/" + os.path.basename(folder)
            if os.path.exists(os.path.join(tmp, path)):
                return ["%s: scenario-labs/skills holds a skill of that name too" % path]
            shutil.copytree(folder, os.path.join(tmp, path))
            ours.append(path)
        # its file check reads what git tracks
        run("git", "add", "--", *ours)
        for name, command in (("style", ["./scripts/check-style.sh"]), ("supporting files", ["./scripts/check-skill-files.sh"]),
                              ("formatting", ["pnpm", "exec", "prettier", "--check", *ours]),
                              ("spelling", ["pnpm", "exec", "cspell", "--no-progress", "--relative", *[p + "/**/*.md" for p in ours]])):
            done = run(*command)
            if done.returncode:
                out.append("scenario-labs/skills, %s:\n%s" % (name, done.stdout.strip()))
    return out


def main(argv):
    args = argv[1:]
    if [a for a in args if a != "--house"]:
        print(__doc__)
        return 2
    try:
        found = problems(reference="--house" not in args)
        if "--house" not in args:
            found += skills_repo_problems()
    except FileNotFoundError as e:
        print("The checks of scenario-labs/skills need git, Node.js and pnpm: %s" % e)
        return 2
    except ImportError:
        print("The reference validator is not installed. Run this file through uv, which reads its header:")
        print("    uv run --no-project --python 3.12 tools/validate_skills.py")
        return 2
    for p in found:
        print(p)
    print("skills check: %s" % ("%d problem(s)" % len(found) if found else "%d skill(s) valid" % len(folders())))
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
