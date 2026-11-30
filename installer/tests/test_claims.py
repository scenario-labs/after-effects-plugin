"""The check of the claims table (tools/claims.py, SPEC 10.1): what it refuses and what it lets through."""

import importlib.util
from pathlib import Path

import pytest

PLUGIN = Path(__file__).resolve().parents[2]
HEAD = "| Id | Claim | Label | Evidence |\n|---|---|---|---|\n"
REAL = "`installer/tests/test_claims.py`"


@pytest.fixture()
def claims():
    spec = importlib.util.spec_from_file_location("claims", PLUGIN / "tools" / "claims.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def check(claims, tmp_path, body, documents=()):
    t = tmp_path / "CLAIMS.md"
    t.write_text(HEAD + body, encoding="utf-8")
    return claims.problems(str(t), list(documents))


def test_a_row_with_a_label_and_evidence_that_exists_passes(claims, tmp_path):
    body = ('| C1 | The check reads a table. | tested offline | %s "test_a_row_with_a_label_and_evidence_that_exists_passes" |\n' % REAL
            + "| C2 | Windows. | not tested | No Windows computer was used. |\n")
    assert check(claims, tmp_path, body) == []


def test_what_the_check_refuses(claims, tmp_path):
    cases = {
        "no label": ("| C1 | A claim. |  | %s |\n" % REAL, "the label is"),
        "a label of its own": ("| C1 | A claim. | works | %s |\n" % REAL, "the label is"),
        "no evidence": ("| C1 | A claim. | tested offline |  |\n", "no evidence"),
        "an id used twice": ("| C1 | A. | not tested | Not done. |\n| C1 | B. | not tested | Not done. |\n", "already used"),
        "evidence that names no file": ("| C1 | A claim. | tested offline | the suite |\n", "names no file that exists"),
        "a file that does not exist": ("| C1 | A claim. | tested offline | `installer/tests/no_such_file.py` |\n", "names no file that exists"),
        "a test title that is nowhere": ('| C1 | A claim. | tested offline | %s "no test has this title, it is made up for the check" |\n' % REAL.replace("test_claims", "test_scripts"), "is in none of the files"),
        "verified live without a live file": ("| C1 | A claim. | verified live | %s |\n" % REAL, "no file under tests/live/ or evidence/"),
        "three cells": ("| C1 | A claim. | tested offline |\n", "four cells"),
    }
    for name, (body, said) in cases.items():
        got = check(claims, tmp_path, body)
        assert len(got) == 1 and said in got[0], "%s: %r" % (name, got)
    assert claims.problems(str(tmp_path / "missing.md"), []) == ["docs/CLAIMS.md is missing"]
    assert check(claims, tmp_path, "") == ["docs/CLAIMS.md holds no claim row"]


def test_an_id_cited_in_a_document_must_be_in_the_table(claims, tmp_path, monkeypatch):
    doc = tmp_path / "GUIDE.md"
    doc.write_text("One claim [C1]. Another [C7], and a third [C1].\n", encoding="utf-8")
    monkeypatch.setattr(claims, "PLUGIN", str(tmp_path))
    got = check(claims, tmp_path, "| C1 | A. | not tested | Not done. |\n", ["GUIDE.md", "ABSENT.md"])
    assert got == ["GUIDE.md line 1 cites C7, which is not in docs/CLAIMS.md"]


def test_an_id_in_an_html_comment_is_cited_like_one_in_brackets(claims, tmp_path, monkeypatch):
    doc = tmp_path / "GUIDE.md"
    doc.write_text("A paragraph a person reads. <!-- C1, C7 -->\nAnother. <!--C8-->\nA comment that cites nothing <!-- see C9 later -->\n", encoding="utf-8")
    monkeypatch.setattr(claims, "PLUGIN", str(tmp_path))
    got = check(claims, tmp_path, "| C1 | A. | not tested | Not done. |\n", ["GUIDE.md"])
    assert got == ["GUIDE.md line 1 cites C7, which is not in docs/CLAIMS.md", "GUIDE.md line 2 cites C8, which is not in docs/CLAIMS.md"]


def test_a_title_found_only_in_a_document_is_not_a_test(claims, tmp_path, monkeypatch):
    root = tmp_path / "root"
    (root / "plugin" / "docs").mkdir(parents=True)
    (root / "plugin" / "tests").mkdir()
    (root / "evidence").mkdir()
    (root / "plugin" / "docs" / "MCP.md").write_text("the tool wait_for_call\n")
    (root / "plugin" / "tests" / "test_x.py").write_text("def test_other():\n    pass\n")
    (root / "evidence" / "run.md").write_text("exit 0\n")
    monkeypatch.setattr(claims, "PLUGIN", str(root / "plugin"))
    monkeypatch.setattr(claims, "ROOT", str(root))
    monkeypatch.setattr(claims, "ERRORS", str(root / "none.json"))
    got = check(claims, tmp_path, '| C1 | Ten tools. | tested offline | `tests/test_x.py` "test_other"; `docs/MCP.md` "wait_for_call" |\n')
    assert got == ["C1 (line 3): the test title 'wait_for_call' is in none of the files the row names"]
    assert check(claims, tmp_path, '| C1 | Ten tools. | tested offline | `tests/test_x.py` "test_other"; `docs/MCP.md` |\n') == []
    # a record under evidence/ is not a document of the plugin: its lines count
    assert check(claims, tmp_path, '| C1 | A run. | tested offline | `evidence/run.md` "exit 0" |\n') == []


def test_a_claim_that_names_an_error_type_that_does_not_exist_is_refused(claims, tmp_path):
    body = ("| C1 | LayerChanged: a layer moved during the call is not touched. | not tested | Not done. |\n"
            "| C2 | TargetChanged: a layer moved during the call is not touched. | not tested | Not done. |\n"
            "| C3 | The installer never writes `PlayerDebugMode`, and ExtendScript runs the bridge. | not tested | Not done. |\n")
    got = check(claims, tmp_path, body)
    assert len(got) == 1 and got[0].startswith("C1 (line 3): the claim names LayerChanged, which is not an error type"), got


def test_evidence_outside_the_plugin_and_project_folders_is_refused_even_when_the_file_exists(claims, tmp_path, monkeypatch):
    assert Path("/etc/hosts").is_file(), "the case needs a file that exists outside the project"
    climb = "../" * (len(PLUGIN.parts) - 1) + "etc/hosts"
    assert (PLUGIN / climb).resolve() == Path("/etc/hosts").resolve(), "this relative path does reach /etc/hosts"
    for path in ("/etc/hosts", climb):
        for label in ("tested offline", "verified live"):
            got = check(claims, tmp_path, "| C1 | A claim. | %s | `%s` |\n" % (label, path))
            assert len(got) == 1 and "names no file that exists" in got[0], (path, label, got)
    # a link inside the folders that leads out is refused too
    root = tmp_path / "root"
    (root / "plugin").mkdir(parents=True)
    (root / "plugin" / "out.txt").symlink_to("/etc/hosts")
    monkeypatch.setattr(claims, "PLUGIN", str(root / "plugin"))
    monkeypatch.setattr(claims, "ROOT", str(root))
    got = check(claims, tmp_path, "| C1 | A claim. | tested offline | `out.txt` |\n")
    assert len(got) == 1 and "names no file that exists" in got[0], got
    (root / "plugin" / "in.txt").write_text("x")
    assert check(claims, tmp_path, "| C1 | A claim. | tested offline | `in.txt` |\n") == []


def test_verified_live_passes_with_a_file_under_evidence(claims, tmp_path):
    assert check(claims, tmp_path, "| C1 | A. | verified live | `evidence/m4/windows-uv-wheel-read.md` |\n") == []


def test_a_record_under_evidence_is_taken_as_named_when_the_folder_is_not_here(claims, tmp_path, monkeypatch):
    """A clone of the public repository has no evidence/ folder above it: the maintainers keep those records."""
    monkeypatch.setattr(claims, "ROOT", str(tmp_path / "no-project"))
    assert check(claims, tmp_path, "| C1 | A. | verified live | `evidence/live/01-run.json` |\n") == []
    assert check(claims, tmp_path, '| C1 | A. | tested offline | `evidence/m4/trial.md` "exit 0" |\n') == []
    for bad in ("`evidence/../secret.txt`", "`/evidence/live/01.json`", "`evidence/`", "`evidence`", "`other/live/01.json`"):
        assert check(claims, tmp_path, "| C1 | A. | verified live | %s |\n" % bad) != [], bad


def test_a_record_under_evidence_must_exist_when_the_folder_is_here(claims, tmp_path, monkeypatch):
    root = tmp_path / "project"
    (root / "evidence" / "live").mkdir(parents=True)
    (root / "evidence" / "live" / "01-run.json").write_text("{}")
    monkeypatch.setattr(claims, "ROOT", str(root))
    assert check(claims, tmp_path, "| C1 | A. | verified live | `evidence/live/01-run.json` |\n") == []
    problems = check(claims, tmp_path, "| C1 | A. | verified live | `evidence/live/02-missing.json` |\n")
    assert problems and "names no file that exists" in problems[0]


def test_each_missing_record_is_named_when_the_folder_is_here_even_beside_one_that_exists(claims, tmp_path, monkeypatch):
    root = tmp_path / "project"
    (root / "evidence" / "live").mkdir(parents=True)
    (root / "evidence" / "live" / "01-run.json").write_text("{}")
    monkeypatch.setattr(claims, "ROOT", str(root))
    got = check(claims, tmp_path, "| C1 | A. | verified live | `evidence/live/01-run.json`, `evidence/live/02-missing.json` |\n")
    assert got == ["C1 (line 3): the record evidence/live/02-missing.json does not exist"], got


def test_a_live_script_of_this_plugin_is_live_evidence(claims, tmp_path, monkeypatch):
    root = tmp_path / "project"
    (root / "evidence").mkdir(parents=True)
    monkeypatch.setattr(claims, "ROOT", str(root))
    assert (PLUGIN / "tests" / "live" / "undo.jsx").is_file()
    assert check(claims, tmp_path, "| C1 | A. | verified live | `tests/live/undo.jsx` |\n") == []


def test_a_python_file_holds_a_title_only_as_a_function_it_defines(claims, tmp_path, monkeypatch):
    (tmp_path / "tests").mkdir()
    (tmp_path / "tests" / "test_x.py").write_text("def wait(): pass\n\n\ndef test_other():\n    wait_for_call()\n")
    (tmp_path / "tests" / "x.test.js").write_text("test('the bridge answers', () => {});\n")
    monkeypatch.setattr(claims, "PLUGIN", str(tmp_path))
    monkeypatch.setattr(claims, "ROOT", str(tmp_path / "no-project"))
    monkeypatch.setattr(claims, "ERRORS", str(tmp_path / "none.json"))
    assert check(claims, tmp_path, '| C1 | A. | tested offline | `tests/test_x.py` "test_other" |\n') == []
    assert check(claims, tmp_path, '| C1 | A. | tested offline | `tests/x.test.js` "the bridge answers" |\n') == []
    got = check(claims, tmp_path, '| C1 | A. | tested offline | `tests/test_x.py` "wait_for_call" |\n')
    assert got == ["C1 (line 3): the test title 'wait_for_call' is in none of the files the row names"], got


def test_a_pipe_inside_backticks_does_not_split_a_row(claims):
    assert claims.cells("| C1 | `a | b` and c \\| d | not tested | Why. |") == ["C1", "`a | b` and c | d", "not tested", "Why."]


def test_the_table_of_this_build_passes(claims):
    if not (PLUGIN / "docs" / "CLAIMS.md").is_file():
        pytest.skip("docs/CLAIMS.md is not written yet")
    assert claims.problems() == []
