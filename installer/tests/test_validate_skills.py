"""tools/validate_skills.py: the house rules of the published skills, and the skill of this checkout against the catalog.

The Agent Skills reference validator and the checks of scenario-labs/skills are not run in this suite: CI runs them (the
skills job).
"""

import importlib.util
import json
import re
from pathlib import Path

import pytest

PLUGIN = Path(__file__).resolve().parents[2]
SKILL = PLUGIN / "skills" / "scenario-after-effects" / "SKILL.md"

GOOD = """---
name: a-skill
description: "Use when something happens."
license: MIT
---

# A skill

Text.
"""


@pytest.fixture(scope="module")
def check():
    spec = importlib.util.spec_from_file_location("validate_skills", PLUGIN / "tools" / "validate_skills.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_the_skills_of_this_checkout_pass_the_house_rules(check):
    assert [Path(f).name for f in check.folders()] == ["scenario-after-effects"]
    assert check.problems(reference=False) == []


def test_a_skill_that_follows_the_house_rules_passes(check):
    assert check.house_problems("a-skill", GOOD) == []


def test_what_the_house_rules_refuse(check):
    sentence = check.SIBLING_SENTENCE
    cases = {
        "no frontmatter": ("# A skill\n", "does not open with a frontmatter block"),
        "a fourth field": (GOOD.replace("license: MIT\n", "license: MIT\nmetadata: {}\n"), "and nothing else"),
        "a field left out": (GOOD.replace("license: MIT\n", ""), "and nothing else"),
        "a description over several lines": (GOOD.replace('"Use when something happens."', ">\n  Use when something happens."), "on one line"),
        "a description that summarizes": (GOOD.replace("Use when something happens.", "Lands media in a comp."), 'must start "Use when"'),
        "a description of 500 characters": (GOOD.replace("something happens.", "x" * 491), "must stay under 500"),
        "a body over the budget": (GOOD + "word " * 2500, "must not pass 2500"),
        "a sibling named without the sentence": (GOOD + "See the `scenario-image` skill.\n", "does not carry the sibling sentence"),
        "the sentence with a word changed": (GOOD + "See the `scenario` skill.\n" + sentence.replace("ask the user", "ask the person") + "\n", "does not carry the sibling sentence"),
        "an install command": (GOOD + "Run npx skills add some/repo.\n", "installs skills"),
        "an install command with a tab": (GOOD + "Run npx skills\tadd some/repo.\n", "installs skills"),
    }
    for name, (text, said) in cases.items():
        got = check.house_problems("a-skill", text)
        assert len(got) == 1 and said in got[0], "%s: %r" % (name, got)


def test_what_the_house_rules_let_through(check):
    sentence = check.SIBLING_SENTENCE
    wrapped = sentence.replace(" load it", "\nload it").replace(" unattended", "\n  unattended")
    assert check.house_problems("a-skill", GOOD + "See the `scenario` skill.\n" + wrapped + "\n") == []
    assert check.house_problems("a-skill", GOOD + "Its server is `a-skill`, its tool `scenario_status`.\n") == []
    assert check.house_problems("a-skill", GOOD.replace("something happens.", "x" * 490)) == []
    assert check.house_problems("a-skill", GOOD + "word " * 2490) == []


def test_a_folder_without_a_skill_file_is_refused(check, tmp_path):
    (tmp_path / "skills" / "empty").mkdir(parents=True)
    assert check.problems(str(tmp_path / "skills"), reference=False) == ["skills/empty: no SKILL.md, or a link in its place"]
    assert check.problems(str(tmp_path / "none"), reference=False) == ["no skill folder under skills/"]


def test_the_reference_validator_is_taken_at_a_commit(check):
    head = Path(check.__file__).read_text(encoding="utf-8").split('"""')[0]
    pins = re.findall(r"agentskills\.git@(\S+?)#subdirectory=skills-ref", head)
    assert len(pins) == 1 and re.fullmatch(r"[0-9a-f]{40}", pins[0]), pins


def test_the_checks_of_the_skills_repository_are_taken_at_a_commit(check):
    assert check.SKILLS_REPO == "https://github.com/scenario-labs/skills.git"
    assert re.fullmatch(r"[0-9a-f]{40}", check.SKILLS_COMMIT)


def _catalog():
    with open(PLUGIN / "shared" / "catalog.json", encoding="utf-8") as f:
        return {t["name"]: t for t in json.load(f)["tools"]}


def _inputs(schema, found=None):
    """Every input name of a tool, at any depth. Read from checked_schema, what the server checks: inputSchema, what
    tools/list sends, gives provenance as one described object without its fields."""
    found = set() if found is None else found
    for name, sub in (schema.get("properties") or {}).items():
        found.add(name)
        _inputs(sub, found)
    if isinstance(schema.get("items"), dict):
        _inputs(schema["items"], found)
    return found


def test_the_skill_names_every_tool_and_only_inputs_the_catalog_has():
    tools = _catalog()
    text = SKILL.read_text(encoding="utf-8")
    missing = [name for name in tools if "`%s" % name not in text]
    assert missing == [], missing
    # a call written `tool(input, input)` in the quick reference
    calls = re.findall(r"`([a-z_]+)\(([a-z_, ]*)\)`", text)
    assert len(calls) >= len(tools), calls
    for tool, args in calls:
        assert tool in tools, tool
        unknown = [a for a in re.findall(r"[a-z_]+", args) if a not in _inputs(tools[tool]["checked_schema"])]
        assert unknown == [], "%s: %s" % (tool, unknown)
    # a call written `tool` with `{"input": ...}` in the worked example
    examples = re.findall(r"`([a-z_]+)` with\s+`(\{[^`]*\})`", text)
    assert {t for t, _ in examples} >= {"import_result", "fit_model", "export_frames", "add_environment_light", "check_integration"}
    for tool, payload in examples:
        unknown = [k for k in re.findall(r'"([a-z_0-9]+)":', payload) if k not in _inputs(tools[tool]["checked_schema"])]
        assert unknown == [], "%s: %s" % (tool, unknown)


def test_every_error_type_and_call_state_the_skill_names_exists():
    with open(PLUGIN / "shared" / "errors.json", encoding="utf-8") as f:
        types = set(json.load(f)["types"])
    with open(PLUGIN / "shared" / "catalog.json", encoding="utf-8") as f:
        states = json.load(f)["call_states"]
    text = SKILL.read_text(encoding="utf-8")
    # a word in backticks written like an error type: SwitchOff, ClassicRenderer
    named = set(re.findall(r"`([A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+)`", text))
    assert {"SwitchOff", "ClassicRenderer", "ProjectChanged", "JobInterrupted"} <= named
    assert named - types == set(), named - types
    for state in states:
        assert "`%s`" % state in text, state
