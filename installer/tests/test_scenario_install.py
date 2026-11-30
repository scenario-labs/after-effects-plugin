"""The installer's Python helper (SPEC 9, item 5): client files, the panel's hash, the scripting preference.

Run from the server's environment: cd server && uv run pytest ../installer/tests -q
Everything happens in pytest's temporary folders; no client file of this account is read or written.
"""

import importlib.util
import json
import os
import stat
import subprocess
import sys
from pathlib import Path

import pytest

LIB = Path(__file__).resolve().parents[1] / "lib" / "scenario_install.py"
spec = importlib.util.spec_from_file_location("scenario_install", LIB)
si = importlib.util.module_from_spec(spec)
spec.loader.exec_module(si)

PY = "/Users/someone/Library/Application Support/Scenario/After Effects/app/server/.venv/bin/python"
ARGS = ["-I", "-m", "scenario_after_effects"]
STAMP = "20261126-101500"
LOCAL = ["--name", "scenario-after-effects", "--stamp", STAMP, "--command", PY, "--arg=-I", "--arg=-m", "--arg=scenario_after_effects"]
HOSTED = ["--name", "scenario", "--stamp", STAMP, "--url", "https://mcp.scenario.com/mcp"]


def run(capsys, *argv):
    code = si.main([str(a) for a in argv])
    out = capsys.readouterr().out.strip().splitlines()
    return code, (json.loads(out[-1]) if out else None)


def mode(p):
    return stat.S_IMODE(os.stat(p).st_mode)


def backups(folder):
    return sorted(p.name for p in Path(folder).iterdir() if ".scenario-backup-" in p.name)


def test_a_new_file_holds_only_the_entry_and_is_readable_by_its_owner_only(tmp_path, capsys):
    f = tmp_path / "mcp.json"
    code, out = run(capsys, "client-add", "--file", f, *LOCAL)
    assert code == 0 and out["result"] == "added" and out["new_file"] is True and out["backup"] is None
    assert json.loads(f.read_text()) == {"mcpServers": {"scenario-after-effects": {"command": PY, "args": ARGS}}}
    assert mode(f) == 0o600
    assert backups(tmp_path) == []


def test_a_client_that_was_never_started_gets_no_folder_made_for_it(tmp_path, capsys):
    f = tmp_path / "Claude" / "claude_desktop_config.json"
    code, out = run(capsys, "client-add", "--file", f, *LOCAL)
    assert code == 1 and out["result"] == "refused" and "never started" in out["reason"]
    assert not (tmp_path / "Claude").exists()


def test_only_the_plugins_entry_changes_and_the_backup_and_the_rewrite_keep_the_mode(tmp_path, capsys):
    f = tmp_path / "mcp.json"
    before = '{\n  "theme": "dark",\n  "mcpServers": {"other": {"command": "/usr/local/bin/other", "env": {"TOKEN": "kept-as-it-is"}}},\n  "zoom": 1.5\n}\n'
    f.write_text(before)
    os.chmod(f, 0o644)
    code, out = run(capsys, "client-add", "--file", f, *LOCAL)
    assert code == 0 and out["result"] == "added" and out["new_file"] is False
    data = json.loads(f.read_text())
    assert list(data) == ["theme", "mcpServers", "zoom"], "the order of the person's keys is kept"
    assert data["mcpServers"]["other"] == {"command": "/usr/local/bin/other", "env": {"TOKEN": "kept-as-it-is"}}
    assert data["mcpServers"]["scenario-after-effects"] == {"command": PY, "args": ARGS}
    assert data["theme"] == "dark" and data["zoom"] == 1.5
    assert mode(f) == 0o644
    b = tmp_path / ("mcp.json.scenario-backup-" + STAMP)
    assert out["backup"] == str(b) and b.read_text() == before and mode(b) == 0o644
    assert sorted(p.name for p in tmp_path.iterdir()) == ["mcp.json", b.name], "no temporary file is left"


def test_one_backup_per_install_the_original_is_never_overwritten_by_a_later_step(tmp_path, capsys):
    f = tmp_path / "mcp.json"
    f.write_text('{"mcpServers": {}}')
    run(capsys, "client-add", "--file", f, *LOCAL)
    run(capsys, "client-add", "--file", f, *HOSTED)
    assert backups(tmp_path) == ["mcp.json.scenario-backup-" + STAMP]
    assert (tmp_path / backups(tmp_path)[0]).read_text() == '{"mcpServers": {}}'
    assert set(json.loads(f.read_text())["mcpServers"]) == {"scenario-after-effects", "scenario"}


def test_the_same_entry_again_changes_nothing_and_makes_no_backup(tmp_path, capsys):
    f = tmp_path / "mcp.json"
    run(capsys, "client-add", "--file", f, *LOCAL)
    raw = f.read_bytes()
    code, out = run(capsys, "client-add", "--file", f, "--name", "scenario-after-effects", "--stamp", "20261127-000000", "--command", PY, "--arg=-I", "--arg=-m", "--arg=scenario_after_effects")
    assert code == 0 and out["result"] == "unchanged"
    assert f.read_bytes() == raw and backups(tmp_path) == []


def test_an_older_entry_of_this_plugin_is_replaced(tmp_path, capsys):
    f = tmp_path / "mcp.json"
    f.write_text(json.dumps({"mcpServers": {"scenario-after-effects": {"command": PY, "args": ["-m", "old"], "env": {"X": "1"}}}}))
    code, out = run(capsys, "client-add", "--file", f, *LOCAL)
    assert code == 0 and out["result"] == "replaced"
    assert json.loads(f.read_text())["mcpServers"]["scenario-after-effects"] == {"command": PY, "args": ARGS}


@pytest.mark.parametrize(
    "text",
    ['{\n  // a comment\n  "mcpServers": {}\n}\n', '{"mcpServers": {', "[1, 2]", '"text"', '{"mcpServers": []}', '{"mcpServers": "x"}', b"\xff\xfe{}".decode("latin-1")],
)
def test_a_file_that_does_not_parse_or_is_not_the_expected_shape_is_left_as_it_is_and_reported(tmp_path, capsys, text):
    f = tmp_path / "mcp.json"
    f.write_bytes(text.encode("latin-1"))
    before = f.read_bytes()
    code, out = run(capsys, "client-add", "--file", f, *LOCAL)
    assert code == 1 and out["result"] == "refused" and "left as it is" in out["reason"]
    assert f.read_bytes() == before
    assert sorted(p.name for p in tmp_path.iterdir()) == ["mcp.json"], "no backup and no temporary file for a file left alone"
    code, out = run(capsys, "client-remove", "--file", f, *LOCAL)
    assert code == 1 and f.read_bytes() == before


def test_an_empty_file_is_an_empty_object(tmp_path, capsys):
    f = tmp_path / "mcp.json"
    f.write_text("\n")
    code, out = run(capsys, "client-add", "--file", f, *LOCAL)
    assert code == 0 and json.loads(f.read_text()) == {"mcpServers": {"scenario-after-effects": {"command": PY, "args": ARGS}}}


def test_a_file_that_is_a_link_is_written_through_to_its_target_and_the_link_stays_a_link(tmp_path, capsys):
    real = tmp_path / "dotfiles" / "cursor-mcp.json"
    real.parent.mkdir()
    real.write_text('{"mcpServers": {"other": {"url": "https://example.com/mcp"}}}')
    os.chmod(real, 0o640)
    (tmp_path / "home").mkdir()
    link = tmp_path / "home" / "mcp.json"
    link.symlink_to(real)
    code, out = run(capsys, "client-add", "--file", link, *LOCAL)
    assert code == 0 and out["result"] == "added"
    assert link.is_symlink() and os.readlink(link) == str(real)
    assert set(json.loads(real.read_text())["mcpServers"]) == {"other", "scenario-after-effects"}
    assert mode(real) == 0o640
    assert backups(tmp_path / "home") == ["mcp.json.scenario-backup-" + STAMP], "the backup is beside the path the client names"
    assert backups(real.parent) == []


def test_the_backup_of_a_link_to_a_file_in_another_folder_is_readable_by_its_owner_only(tmp_path, capsys):
    private = tmp_path / "private"
    private.mkdir()
    real = private / "cursor-mcp.json"
    real.write_text('{"mcpServers": {"other": {"url": "https://example.com/mcp", "headers": {"Authorization": "Bearer x"}}}}')
    os.chmod(real, 0o644)
    os.chmod(private, 0o700)
    (tmp_path / "home").mkdir()
    link = tmp_path / "home" / "mcp.json"
    link.symlink_to(real)
    code, out = run(capsys, "client-add", "--file", link, *LOCAL)
    assert code == 0 and out["result"] == "added" and out["credentials"] is True
    assert mode(real) == 0o644, "the target keeps its mode"
    assert mode(out["backup"]) == 0o600, "the copy beside the link does not widen who can read it"
    # a link to a file in the same folder: the backup sits beside the target and keeps its mode
    (tmp_path / "home" / "real.json").write_text('{"mcpServers": {}}')
    os.chmod(tmp_path / "home" / "real.json", 0o644)
    near = tmp_path / "home" / "near.json"
    near.symlink_to(tmp_path / "home" / "real.json")
    code, out = run(capsys, "client-add", "--file", near, *LOCAL)
    assert code == 0 and mode(out["backup"]) == 0o644


def test_an_edit_that_would_make_the_file_larger_than_the_limit_is_refused_and_changes_nothing(tmp_path, capsys):
    f = tmp_path / "mcp.json"
    # compact, about 2 MB; written back with one value per indented line, about 7 MB
    f.write_text('{"mcpServers": {}, "history": [' + ",".join(["0"] * (1024 * 1024)) + "]}")
    raw = f.read_bytes()
    assert len(raw) < si.MAX_CLIENT_FILE
    code, out = run(capsys, "client-add", "--file", f, *LOCAL)
    assert code == 1 and out["result"] == "refused" and "larger than 5 MB after the edit" in out["reason"]
    assert f.read_bytes() == raw and sorted(p.name for p in tmp_path.iterdir()) == ["mcp.json"], "no backup, no temporary file"


def test_a_link_to_nothing_a_folder_and_an_oversized_file_are_refused(tmp_path, capsys):
    dangling = tmp_path / "dangling.json"
    dangling.symlink_to(tmp_path / "missing.json")
    code, out = run(capsys, "client-add", "--file", dangling, *LOCAL)
    assert code == 1 and "does not exist" in out["reason"] and dangling.is_symlink() and not (tmp_path / "missing.json").exists()
    d = tmp_path / "folder.json"
    d.mkdir()
    code, out = run(capsys, "client-add", "--file", d, *LOCAL)
    assert code == 1 and "not a plain file" in out["reason"]
    big = tmp_path / "big.json"
    big.write_bytes(b'{"a":"' + b"x" * (5 * 1024 * 1024) + b'"}')
    code, out = run(capsys, "client-add", "--file", big, *LOCAL)
    assert code == 1 and "5 MB" in out["reason"]
    code, out = run(capsys, "client-add", "--file", "relative/mcp.json", *LOCAL)
    assert code == 1 and "not absolute" in out["reason"]


def test_a_hosted_entry_the_person_already_has_under_that_name_is_kept(tmp_path, capsys):
    f = tmp_path / "mcp.json"
    theirs = {"mcpServers": {"scenario": {"url": "https://mcp.scenario.com/mcp?team=their-own", "headers": {"Authorization": "Bearer theirs"}}}}
    f.write_text(json.dumps(theirs))
    raw = f.read_bytes()
    code, out = run(capsys, "client-add", "--file", f, "--keep-existing", *HOSTED)
    assert code == 0 and out["result"] == "kept"
    assert f.read_bytes() == raw and backups(tmp_path) == []
    # and the uninstaller does not take it away either
    code, out = run(capsys, "client-remove", "--file", f, *HOSTED)
    assert code == 0 and out["result"] == "kept" and f.read_bytes() == raw


def test_remove_takes_only_the_entry_this_plugin_wrote_after_a_backup(tmp_path, capsys):
    f = tmp_path / "mcp.json"
    f.write_text(json.dumps({"mcpServers": {"other": {"command": "/x"}}, "keep": True}))
    os.chmod(f, 0o644)
    run(capsys, "client-add", "--file", f, *LOCAL)
    run(capsys, "client-add", "--file", f, *HOSTED)
    later = "20261201-090000"
    code, out = run(capsys, "client-remove", "--file", f, "--name", "scenario-after-effects", "--stamp", later, "--command", PY)
    assert code == 0 and out["result"] == "removed" and out["backup"].endswith(later)
    code, out = run(capsys, "client-remove", "--file", f, "--name", "scenario", "--stamp", later, "--url", "https://mcp.scenario.com/mcp")
    assert code == 0 and out["result"] == "removed"
    assert json.loads(f.read_text()) == {"mcpServers": {"other": {"command": "/x"}}, "keep": True}
    assert mode(f) == 0o644
    code, out = run(capsys, "client-remove", "--file", f, "--name", "scenario", "--stamp", later, "--url", "https://mcp.scenario.com/mcp")
    assert out["result"] == "absent"
    code, out = run(capsys, "client-remove", "--file", tmp_path / "none.json", *LOCAL)
    assert code == 0 and out["result"] == "absent" and not (tmp_path / "none.json").exists()


def test_an_entry_of_that_name_with_another_command_is_not_this_plugins_and_is_not_removed(tmp_path, capsys):
    f = tmp_path / "mcp.json"
    f.write_text(json.dumps({"mcpServers": {"scenario-after-effects": {"command": "/somewhere/else/python", "args": ARGS}}}))
    raw = f.read_bytes()
    code, out = run(capsys, "client-remove", "--file", f, *LOCAL)
    assert out["result"] == "kept" and f.read_bytes() == raw


@pytest.mark.parametrize(
    "extra",
    [
        ["--name", "scenario", "--stamp", STAMP, "--url", "http://mcp.scenario.com/mcp"],
        ["--name", "scenario", "--stamp", STAMP, "--url", "https://mcp.scenario.com/mcp?token=abc"],
        ["--name", "scenario", "--stamp", STAMP, "--url", "https://user:pass@mcp.scenario.com/mcp"],
        ["--name", "scenario", "--stamp", STAMP, "--url", "https://mcp.scenario.com/mcp", "--command", PY],
        ["--name", "scenario", "--stamp", STAMP],
        ["--name", "scenario-after-effects", "--stamp", STAMP, "--command", "python"],
        ["--name", "Bad Name", "--stamp", STAMP, "--command", PY],
        ["--name", "scenario", "--stamp", "../../x", "--url", "https://mcp.scenario.com/mcp"],
    ],
)
def test_an_address_that_is_not_plain_https_a_relative_command_a_bad_name_or_stamp_writes_nothing(tmp_path, capsys, extra):
    f = tmp_path / "mcp.json"
    code, out = run(capsys, "client-add", "--file", f, *extra)
    assert code == 1 and out["result"] == "refused"
    assert list(tmp_path.iterdir()) == []


def test_what_is_written_never_holds_anything_but_a_command_its_arguments_or_an_address(tmp_path, capsys):
    f = tmp_path / "mcp.json"
    run(capsys, "client-add", "--file", f, *LOCAL)
    run(capsys, "client-add", "--file", f, *HOSTED)
    servers = json.loads(f.read_text())["mcpServers"]
    assert set(servers["scenario-after-effects"]) == {"command", "args"}
    assert set(servers["scenario"]) == {"url"}
    assert '"env"' not in f.read_text() and "Authorization" not in f.read_text() and "token" not in f.read_text().lower()


# ---- files a rewrite would change: refused before any backup, left byte for byte (Security round 3, finding 2)


def refused_untouched(tmp_path, capsys, body, said, remove=True):
    """client-add (and client-remove, when it would write) refuse, say why, leave the bytes and make no backup and no
    temporary file."""
    f = tmp_path / "mcp.json"
    f.write_bytes(body)
    calls = [("client-add", "--file", f, *LOCAL), ("client-add", "--file", f, *HOSTED)]
    if remove:
        calls.append(("client-remove", "--file", f, *LOCAL))
    for argv in calls:
        code, out = run(capsys, *argv)
        assert code == 1 and out["result"] == "refused", (argv[0], out)
        assert said in out["reason"] and "left as it is" in out["reason"], out["reason"]
        assert f.read_bytes() == body, "the file is left byte for byte"
        assert sorted(p.name for p in tmp_path.iterdir()) == ["mcp.json"], "no backup and no temporary file"


@pytest.mark.parametrize("text", ['{"a": NaN, "mcpServers": {}}', '{"a": Infinity, "mcpServers": {}}', '{"mcpServers": {"x": {"n": -Infinity}}}'])
def test_a_file_holding_nan_or_infinity_is_refused_before_any_backup_and_left_byte_for_byte(tmp_path, capsys, text):
    refused_untouched(tmp_path, capsys, text.encode(), "NaN or Infinity")


@pytest.mark.parametrize("text", ['{"mcpServers": {"a": {"command": "/x"}}, "mcpServers": {}}', '{"mcpServers": {"a": {"command": "/x", "command": "/y"}}}'])
def test_a_file_with_a_key_written_twice_is_refused_before_any_backup_and_left_byte_for_byte(tmp_path, capsys, text):
    refused_untouched(tmp_path, capsys, text.encode(), "a key written twice")


@pytest.mark.parametrize("text", ['{"a": 1e400, "mcpServers": {}}', '{"a": 12345678901234567890.5, "mcpServers": {}}', '{"a": 1e-400, "mcpServers": {}}'])
def test_a_file_with_a_number_a_rewrite_would_change_is_refused_before_any_backup_and_left_byte_for_byte(tmp_path, capsys, text):
    refused_untouched(tmp_path, capsys, text.encode(), "a number a rewrite would change")


@pytest.mark.parametrize("text", ['{"a": "\\ud800", "mcpServers": {}}', '{"\\udfff": 1, "mcpServers": {"scenario-after-effects": {"command": "/old"}}}'])
def test_a_file_with_a_lone_surrogate_is_refused_before_any_backup_and_left_byte_for_byte(tmp_path, capsys, text):
    # client-remove reads such a file and writes nothing when the entry is not this plugin's: only the writes are refused
    refused_untouched(tmp_path, capsys, text.encode(), "cannot write back unchanged", remove=False)
    f = tmp_path / "mcp.json"
    code, out = run(capsys, "client-remove", "--file", f, "--name", "scenario-after-effects", "--stamp", STAMP, "--command", "/old")
    assert f.read_bytes() == text.encode() and sorted(p.name for p in tmp_path.iterdir()) == ["mcp.json"]
    assert out["result"] in ("refused", "absent"), out


def test_the_rewrite_never_writes_nan_or_infinity():
    with pytest.raises(si.Refused, match="cannot write back unchanged"):
        si._render({"mcpServers": {}, "a": float("inf")})
    with pytest.raises(si.Refused):
        si._render({"mcpServers": {}, "a": float("nan")})


def test_ordinary_numbers_and_text_come_back_as_they_were(tmp_path, capsys):
    f = tmp_path / "mcp.json"
    f.write_text('{"zoom": 1.5, "x": 0.1, "y": 1.50, "z": -0.0, "big": 123456789012345678901234567890, "e": 2e10, "t": "\\u00e9 caf\u00e9", "mcpServers": {}}', encoding="utf-8")
    code, out = run(capsys, "client-add", "--file", f, *LOCAL)
    assert code == 0 and out["result"] == "added"
    data = json.loads(f.read_text(encoding="utf-8"))
    assert data["zoom"] == 1.5 and data["x"] == 0.1 and data["y"] == 1.5 and data["big"] == 123456789012345678901234567890 and data["e"] == 2e10
    assert data["t"] == "\u00e9 caf\u00e9"


# ---- a hosted entry is ours only when it is exactly what the installer wrote (Security round 3, finding 3)


def test_a_hosted_entry_with_the_same_address_and_headers_is_not_this_plugins_and_is_kept(tmp_path, capsys):
    f = tmp_path / "mcp.json"
    f.write_text(json.dumps({"mcpServers": {"scenario": {"url": "https://mcp.scenario.com/mcp", "headers": {"Authorization": "Bearer X"}}}}))
    raw = f.read_bytes()
    code, out = run(capsys, "client-remove", "--file", f, *HOSTED)
    assert code == 0 and out["result"] == "kept" and out["backup"] is None
    assert f.read_bytes() == raw and backups(tmp_path) == []
    code, out = run(capsys, "client-add", "--file", f, "--keep-existing", *HOSTED)
    assert out["result"] == "kept" and f.read_bytes() == raw


def test_the_answer_says_when_the_file_holds_headers_or_env_so_its_backup_may_hold_a_key(tmp_path, capsys):
    f = tmp_path / "mcp.json"
    f.write_text(json.dumps({"mcpServers": {"other": {"command": "/x", "env": {"TOKEN": "t"}}}}))
    code, out = run(capsys, "client-add", "--file", f, *LOCAL)
    assert code == 0 and out["credentials"] is True and out["backup"]
    code, out = run(capsys, "client-remove", "--file", f, "--name", "scenario-after-effects", "--stamp", "20261201-090000", "--command", PY)
    assert out["result"] == "removed" and out["credentials"] is True
    g = tmp_path / "plain.json"
    g.write_text(json.dumps({"mcpServers": {"other": {"command": "/x", "env": {}, "headers": {}}}}))
    code, out = run(capsys, "client-add", "--file", g, *LOCAL)
    assert code == 0 and out["credentials"] is False
    h = tmp_path / "hdr.json"
    h.write_text(json.dumps({"mcpServers": {"other": {"url": "https://example.com/mcp", "headers": {"Authorization": "Bearer Y"}}}}))
    code, out = run(capsys, "client-add", "--file", h, *LOCAL)
    assert out["credentials"] is True


def test_usage_errors_exit_2(capsys):
    assert si.main(["client-add", "--file", "/x"]) == 2
    assert si.main(["nothing"]) == 2
    capsys.readouterr()


# ---- the panel's hash


def make_tree(root, files):
    for rel, body in files.items():
        p = root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(body)


def test_the_hash_of_a_folder_depends_on_names_and_bytes_only(tmp_path, capsys):
    files = {"index.html": b"<html>", "core/a.js": b"a", "core/b.js": b"b", "CSXS/manifest.xml": b"<x/>"}
    make_tree(tmp_path / "one", files)
    make_tree(tmp_path / "two", dict(reversed(list(files.items()))))
    (tmp_path / "two" / ".DS_Store").write_bytes(b"finder")
    os.chmod(tmp_path / "two" / "index.html", 0o600)
    code, a = run(capsys, "tree-hash", tmp_path / "one")
    code, b = run(capsys, "tree-hash", tmp_path / "two")
    assert a == b and a["files"] == 4 and len(a["sha256"]) == 64
    (tmp_path / "two" / "core" / "a.js").write_bytes(b"A")
    assert run(capsys, "tree-hash", tmp_path / "two")[1]["sha256"] != a["sha256"], "one byte changed"
    (tmp_path / "two" / "core" / "a.js").write_bytes(b"a")
    os.rename(tmp_path / "two" / "core" / "b.js", tmp_path / "two" / "core" / "c.js")
    assert run(capsys, "tree-hash", tmp_path / "two")[1]["sha256"] != a["sha256"], "one file renamed"
    os.rename(tmp_path / "two" / "core" / "c.js", tmp_path / "two" / "core" / "b.js")
    (tmp_path / "two" / "extra.js").write_bytes(b"")
    assert run(capsys, "tree-hash", tmp_path / "two")[1]["sha256"] != a["sha256"], "one empty file added"


def test_moving_bytes_between_two_files_changes_the_hash(tmp_path, capsys):
    make_tree(tmp_path / "one", {"a": b"xy", "b": b"z"})
    make_tree(tmp_path / "two", {"a": b"x", "b": b"yz"})
    assert run(capsys, "tree-hash", tmp_path / "one")[1]["sha256"] != run(capsys, "tree-hash", tmp_path / "two")[1]["sha256"]


def test_a_link_in_the_folder_or_a_link_as_the_folder_is_refused(tmp_path, capsys):
    make_tree(tmp_path / "one", {"a.js": b"a"})
    (tmp_path / "one" / "link.js").symlink_to(tmp_path / "one" / "a.js")
    code, out = run(capsys, "tree-hash", tmp_path / "one")
    assert code == 1 and "link.js" in out["reason"]
    make_tree(tmp_path / "two", {"a.js": b"a"})
    (tmp_path / "two" / "sub").symlink_to(tmp_path / "one")
    assert run(capsys, "tree-hash", tmp_path / "two")[0] == 1
    (tmp_path / "three").symlink_to(tmp_path / "two")
    assert run(capsys, "tree-hash", tmp_path / "three")[0] == 1


# ---- the scripting preference


def prefs(base, version, body):
    d = base / version
    d.mkdir(parents=True)
    (d / ("Adobe After Effects %s Prefs.txt" % version)).write_text(body)


def test_the_preference_is_read_from_the_newest_version_and_a_missing_key_is_off(tmp_path, capsys):
    base = tmp_path / "After Effects"
    assert run(capsys, "pref", "--base", base)[1] == {"on": None, "version": None}
    prefs(base, "25.6", '\t"Pref_SCRIPTING_FILE_NETWORK_SECURITY" = "1"\n')
    assert run(capsys, "pref", "--base", base)[1] == {"on": True, "version": "25.6"}
    prefs(base, "27.0", '["Main Pref Section v2"]\n\t"Pref_SCRIPTING_FILE_NETWORK_SECURITY" = "0"\n')
    assert run(capsys, "pref", "--base", base)[1] == {"on": False, "version": "27.0"}
    prefs(base, "100.2", '["Main Pref Section v2"]\n\t"Other" = "1"\n')
    assert run(capsys, "pref", "--base", base)[1] == {"on": False, "version": "100.2"}
    (base / "not-a-version").mkdir()
    assert run(capsys, "pref", "--base", base)[1]["version"] == "100.2"


def test_with_a_version_the_preference_is_read_from_that_version_only(tmp_path, capsys):
    """First-run Reader round 4, 7: the installer asks for 27.0, the version its bridge is installed for."""
    base = tmp_path / "After Effects"
    prefs(base, "27.1", '\t"Pref_SCRIPTING_FILE_NETWORK_SECURITY" = "1"\n')
    assert run(capsys, "pref", "--base", base, "--version", "27.0")[1] == {"on": None, "version": None}
    prefs(base, "27.0", '\t"Pref_SCRIPTING_FILE_NETWORK_SECURITY" = "0"\n')
    assert run(capsys, "pref", "--base", base, "--version", "27.0")[1] == {"on": False, "version": "27.0"}
    assert run(capsys, "pref", "--base", base, "--version", "27.1")[1] == {"on": True, "version": "27.1"}
    assert run(capsys, "pref", "--base", base)[1] == {"on": True, "version": "27.1"}, "without --version: the newest, as before"
    assert run(capsys, "pref", "--base", base, "--version", "../27.1")[0] == 2, "a version is a version number"


# ---- as the installer runs it


def test_the_file_runs_in_isolated_mode_with_the_standard_library_only(tmp_path):
    (tmp_path / "json.py").write_text("raise SystemExit('a planted module was imported')\n")
    f = tmp_path / "mcp.json"
    r = subprocess.run([sys.executable, "-I", str(LIB), "client-add", "--file", str(f), *LOCAL], cwd=tmp_path, env={"PYTHONPATH": str(tmp_path)}, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    assert json.loads(r.stdout)["result"] == "added"
    imports = [l.split()[1].split(".")[0] for l in LIB.read_text().splitlines() if l.startswith("import ")]
    assert set(imports) <= {"argparse", "decimal", "hashlib", "json", "math", "os", "re", "stat", "sys", "tempfile"}
