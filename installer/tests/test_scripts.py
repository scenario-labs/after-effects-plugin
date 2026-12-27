"""The macOS installer and uninstaller as files: syntax, what they never do, their refusals, and full installs in a
scratch home folder with stand-ins. The run with real downloads is the trial recorded in evidence/m4/, not a suite test.

Stand-ins, one method for every test: the scripts call their tools by absolute path, so each test runs a copy of the
script in which /usr/bin/security, /usr/bin/pgrep and /usr/bin/curl are rewritten to small scripts in pytest's
temporary folder, and the folders where the scripts look for `claude` and `codex` are cut to the scratch home's
~/.local/bin. `run` refuses any script that still names one of the real tools, so no test can reach the real keychain,
the real process list, the network or a real agent client. The uv wheel a stand-in `curl` hands over holds a stand-in
`uv` that makes the server's environment with a stand-in Python (which runs this test's own Python); its checksum is
written into the copy, except in the test of a wrong checksum.

Run from the server's environment: cd server && uv run pytest ../installer/tests -q
"""

import hashlib
import importlib.util
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest

PLUGIN = Path(__file__).resolve().parents[2]
INSTALL = PLUGIN / "installer" / "Install Scenario for After Effects.command"
UNINSTALL = PLUGIN / "installer" / "Uninstall Scenario for After Effects.command"
REAL_TOOLS = ("/usr/bin/security", "/usr/bin/pgrep", "/usr/bin/curl")
CLI_DIRS = '"$HOME/.local/bin" "$HOME/.claude/local" "/opt/homebrew/bin" "/usr/local/bin" "$HOME/.npm-global/bin"'
NEVER_REACHED = REAL_TOOLS + ("/opt/homebrew/bin", "/usr/local/bin", "$HOME/.claude/local", "$HOME/.npm-global/bin")
DATA = "Library/Application Support/Scenario/After Effects"
PANEL = "Library/Application Support/Adobe/CEP/extensions/com.scenario.aftereffects.panel"
PY_REL = DATA + "/app/server/.venv/bin/python"
# The version of this build, set by release-please in the release PR (release-please-config.json).
VERSION = re.search(r'^version = "([^"]+)"$', (PLUGIN / "server" / "pyproject.toml").read_text(encoding="utf-8"), re.M).group(1)
RELEASE = "Scenario for After Effects " + VERSION

pytestmark = pytest.mark.skipif(sys.platform != "darwin", reason="the macOS scripts")


def package():
    spec = importlib.util.spec_from_file_location("package", PLUGIN / "tools" / "package.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def code_lines(path):
    """The script without its comment lines."""
    return [l for l in path.read_text(encoding="utf-8").splitlines() if not l.lstrip().startswith("#")]


def tree(root):
    return sorted(str(p.relative_to(root)) for p in Path(root).rglob("*"))


def run(script, home, *args, stdin=""):
    text = Path(script).read_text(encoding="utf-8")
    reached = [t for t in NEVER_REACHED if t in text]
    assert not reached, "this script would reach %s: run the copy made by sandbox()" % reached
    for name in ("claude", "codex"):
        assert shutil.which(name, path="/usr/bin:/bin") is None, "a real %s in /usr/bin or /bin" % name
    env = {"HOME": str(home), "PATH": "/usr/bin:/bin"}
    return subprocess.run(["/bin/bash", str(script), *args], cwd="/", env=env, input=stdin, capture_output=True, text=True, timeout=120)


# ---- the stand-ins


def stand_ins(tmp_path, entries=0, delete_fails=False):
    """A folder of stand-in tools, each logging its arguments to <name>.log:
    security  holds `entries` keychain entries; a find or a delete fails when none is left, as /usr/bin/security does;
              with delete_fails, every delete fails and the entries stay (a locked keychain, a denied prompt)
    pgrep     says After Effects runs when the file `ae-running` is in the folder
    curl      copies the file `download` of the folder to the path after -o, or fails as a failed download"""
    box = tmp_path / "stand-ins"
    box.mkdir(exist_ok=True)
    left = box / "entries"
    left.write_text(str(entries))
    for name in ("security", "pgrep", "curl"):
        (box / ("%s.log" % name)).write_text("")
    refuse = 'if [ "$1" = "delete-generic-password" ]; then exit 45; fi\n' if delete_fails else ""
    tools = {
        "security": 'n=$(/bin/cat "%s")\n[ "$n" -gt 0 ] || exit 44\n%s'
                    'if [ "$1" = "delete-generic-password" ]; then printf \'%%s\' $((n - 1)) > "%s"; fi\nexit 0\n' % (left, refuse, left),
        "pgrep": '[ -f "%s" ] && exit 0\nexit 1\n' % (box / "ae-running"),
        "curl": 'out=""\nwhile [ $# -gt 0 ]; do if [ "$1" = "-o" ]; then out="$2"; shift; fi; shift; done\n'
                '[ -f "%s" ] || exit 22\n/bin/cp "%s" "$out"\n' % (box / "download", box / "download"),
    }
    for name, body in tools.items():
        p = box / name
        p.write_text('#!/bin/bash\nprintf \'%%s\\n\' "$*" >> "%s"\n%s' % (box / ("%s.log" % name), body))
        p.chmod(0o755)
    return box


def sandbox(text, box):
    """The script's text with every real tool replaced by its stand-in in `box`, and the client search cut to the
    scratch home."""
    for tool in REAL_TOOLS:
        text = text.replace(tool + " ", '"%s" ' % (box / os.path.basename(tool)))
    assert text.count(CLI_DIRS) == 1, "the folders where the script looks for claude and codex"
    text = text.replace(CLI_DIRS, '"$HOME/.local/bin"')
    assert not [t for t in NEVER_REACHED if t in text]
    return text


def no_keychain(tmp_path, entries=0, delete_fails=False):
    """A copy of the uninstaller whose keychain, process list and client search are stand-ins, and the keychain
    stand-in's log. No test asks the real keychain anything: the script reads its own service there, and removes it on
    a yes. `entries` is how many entries the stand-in holds; with delete_fails its deletes fail."""
    box = stand_ins(tmp_path, entries, delete_fails)
    text = UNINSTALL.read_text(encoding="utf-8")
    assert text.count("/usr/bin/security ") == 2, "the two keychain commands of the uninstaller"
    copy = box / UNINSTALL.name
    copy.write_text(sandbox(text, box), encoding="utf-8")
    return copy, box / "security.log"


def fake_uv_wheel(box):
    """A wheel with a stand-in uv, at box/download; returns its SHA-256."""
    uv = (
        "#!/bin/bash\n"
        "# stand-in uv: nothing is downloaded. It makes the server's environment with a stand-in Python.\n"
        "printf '%%s\\n' \"$*\" >> \"%s\"\n"
        "[ \"$*\" = \"--no-config sync --locked --no-dev --no-install-project --no-build --python 3.11.13\" ] || exit 3\n"
        "/bin/mkdir -p .venv/bin .venv/lib/python3.11/site-packages\n"
        "/bin/cat > .venv/bin/python <<'PYEOF'\n"
        "#!/bin/bash\n"
        "if [ \"$1\" = \"-I\" ] && [ \"$2\" = \"-c\" ]; then exit 0; fi\n"
        "exec \"%s\" \"$@\"\n"
        "PYEOF\n"
        "/bin/chmod 755 .venv/bin/python\n"
    ) % (box / "uv.log", sys.executable)
    whl = box / "download"
    with zipfile.ZipFile(whl, "w") as z:
        info = zipfile.ZipInfo("uv-0.13.6.data/scripts/uv")
        info.external_attr = 0o100755 << 16
        z.writestr(info, uv)
    return hashlib.sha256(whl.read_bytes()).hexdigest()


def staged(release, tmp_path, checksum_ok=True):
    """A copy of the release whose installer reaches only stand-ins. Returns the copy and the stand-ins' folder."""
    rel = tmp_path / "release"
    shutil.copytree(release, rel)
    box = stand_ins(tmp_path)
    sha = fake_uv_wheel(box)
    inst = rel / INSTALL.name
    text = sandbox(inst.read_text(encoding="utf-8"), box)
    if checksum_ok:
        text = re.sub(r'^(UV_SHA_(?:ARM64|X64))="[0-9a-f]{64}"$', lambda m: '%s="%s"' % (m.group(1), sha), text, flags=re.M)
    inst.write_text(text, encoding="utf-8")
    return rel, box


def ready_home(tmp_path):
    """A scratch home where After Effects 27.0 was started once."""
    home = tmp_path / "home"
    (home / "Library/Preferences/Adobe/After Effects/27.0").mkdir(parents=True)
    (home / "Library/Application Support").mkdir()
    return home


def fake_cli(home, name, shows):
    """A stand-in agent client in the scratch home's ~/.local/bin: `mcp get <name>` prints shows[name] (exit 1 when
    absent); every call is logged to ~/<client>.log."""
    d = home / ".local" / "bin"
    d.mkdir(parents=True, exist_ok=True)
    cases = "".join("    %s) printf '%%s\\n' %s; exit 0 ;;\n" % (k, "'" + v.replace("'", "'\\''") + "'") for k, v in shows.items())
    p = d / name
    p.write_text('#!/bin/bash\nprintf \'%%s\\n\' "$*" >> "%s"\nif [ "$1 $2" = "mcp get" ]; then\n  case "$3" in\n%s    *) exit 1 ;;\n  esac\nfi\nexit 0\n'
                 % (home / ("%s.log" % name), cases))
    p.chmod(0o755)
    return home / ("%s.log" % name)


@pytest.fixture(scope="module")
def release(tmp_path_factory):
    out = tmp_path_factory.mktemp("release") / "Scenario for After Effects"
    out.mkdir()
    package().build(str(out))
    return out


# ---- the scripts as text


def test_both_scripts_parse():
    for s in (INSTALL, UNINSTALL):
        r = subprocess.run(["/bin/bash", "-n", str(s)], capture_output=True, text=True)
        assert r.returncode == 0, r.stderr


def test_what_the_scripts_never_do():
    for s in (INSTALL, UNINSTALL):
        body = "\n".join(code_lines(s))
        assert not re.search(r"(^|[^a-z])sudo ", body.replace("without sudo", "")), s.name
        assert "PlayerDebugMode" not in body, "the debug-mode key is never written"
        assert "defaults write" not in body and "defaults delete" not in body, "no preference is changed"
        assert "killall" not in body and "pkill" not in body and "kill " not in body and "osascript" not in body, "After Effects is never quit"
        assert "eval " not in body
        for word in ("curl", "shasum", "unzip", "security", "pgrep"):
            for m in re.finditer(r"(\S*)\b%s\b " % word, body):
                assert m.group(1).endswith("/usr/bin/"), "%s is called by its full path in %s" % (word, s.name)
    body = "\n".join(code_lines(INSTALL))
    curls = [l for l in body.splitlines() if "/usr/bin/curl " in l]
    assert len(curls) == 1, "one download by the installer itself"
    assert "--proto '=https'" in curls[0] and "--max-redirs 0" in curls[0] and "--fail" in curls[0]
    assert "files.pythonhosted.org" in body and body.count("https://") == body.count("https://files.pythonhosted.org") + body.count("https://mcp.scenario.com/mcp")
    assert "/usr/bin/env -i" in body, "uv and the server's Python start from a cleaned environment"
    assert "security " not in body, "the installer never touches the keychain"
    # every recursive removal names a folder of the plugin through a guarded variable
    for s in (INSTALL, UNINSTALL):
        for l in code_lines(s):
            if "rm -rf" in l:
                assert re.search(r'rm -rf "\$\{(APP|SITE|CEP|DATA):\?\}/[A-Za-z_$]', l) or re.search(r'rm -rf "\$c"', l), l


def test_uv_never_builds_a_package_from_source_in_either_installer():
    sh = "\n".join(code_lines(INSTALL))
    assert "--no-config sync --locked --no-dev --no-install-project --no-build" in sh
    ps = "\n".join(code_lines(PS_INSTALL))
    assert "'--no-config', 'sync', '--locked', '--no-dev', '--no-install-project', '--no-build'" in ps


def test_no_installer_test_can_reach_the_real_keychain_process_list_download_or_agent_clients(tmp_path):
    box = stand_ins(tmp_path)
    for s in (INSTALL, UNINSTALL):
        copy = sandbox(s.read_text(encoding="utf-8"), box)
        for tool in NEVER_REACHED:
            assert tool not in copy, "%s in the copy of %s" % (tool, s.name)
        for tool in ("security", "pgrep", "curl"):
            if "/usr/bin/%s " % tool in s.read_text(encoding="utf-8"):
                assert '"%s" ' % (box / tool) in copy
        # and the runner refuses the scripts as written, before running anything
        with pytest.raises(AssertionError, match="would reach"):
            run(s, tmp_path)
    assert "/usr/bin/security" not in no_keychain(tmp_path)[0].read_text()


# ---- refusals before anything is written


def test_the_installer_as_written_in_the_sources_refuses_to_run_without_a_release(tmp_path):
    home = tmp_path / "home"
    home.mkdir()
    box = stand_ins(tmp_path)
    copy = box / INSTALL.name
    copy.write_text(sandbox(INSTALL.read_text(encoding="utf-8"), box), encoding="utf-8")
    r = run(copy, home, "--yes")
    # the line the guide quotes (C31), before the checks of the payload's files (First-run Reader round 4, 3)
    assert r.returncode == 1 and r.stderr.strip().splitlines() == ["This installer was not packaged (no panel hash). Build the release with tools/package.py."], r.stderr
    assert tree(home) == []


def test_a_packaged_installer_stops_before_writing_when_after_effects_was_never_started(release, tmp_path):
    rel, _box = staged(release, tmp_path)
    home = tmp_path / "home"
    home.mkdir()
    r = run(rel / INSTALL.name, home, "--yes")
    assert r.returncode == 1
    assert "After Effects 27.0 has not been started on this account yet" in r.stderr
    assert tree(home) == []


def test_an_unknown_option_or_client_stops_before_writing(release, tmp_path):
    rel, _box = staged(release, tmp_path)
    home = ready_home(tmp_path)
    before = tree(home)
    for args in (["--yes", "--clients", "vim"], ["--everything"]):
        r = run(rel / INSTALL.name, home, *args)
        assert r.returncode == 1 and "Unknown" in r.stderr
        assert tree(home) == before


def test_a_client_list_with_spaces_after_its_commas_picks_every_client_it_names(release, tmp_path):
    rel, _box = staged(release, tmp_path)
    home = ready_home(tmp_path)
    (home / ".cursor").mkdir()
    codex = fake_cli(home, "codex", {})
    r = run(rel / INSTALL.name, home, "--yes", "--clients", "cursor, codex")
    assert r.returncode == 0, r.stderr
    assert "scenario-after-effects" in json.loads((home / ".cursor/mcp.json").read_text())["mcpServers"]
    assert "mcp add scenario-after-effects -- %s -I -m scenario_after_effects" % (home / PY_REL) in codex.read_text().splitlines()
    assert "  Codex: added scenario-after-effects." in r.stdout.splitlines()


@pytest.mark.parametrize("linked", ["Library/Preferences/Adobe/After Effects/27.0", "Library/Application Support/Adobe/CEP"])
def test_a_link_on_the_way_to_the_bridge_or_the_panel_stops_the_installer_before_it_writes(release, tmp_path, linked):
    rel, box = staged(release, tmp_path)
    home = ready_home(tmp_path)
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    place = home / linked
    if place.is_dir():
        place.rename(elsewhere / "moved")
        place.symlink_to(elsewhere / "moved")
    else:
        place.parent.mkdir(parents=True, exist_ok=True)
        place.symlink_to(elsewhere)
    before, outside = tree(home), tree(elsewhere)
    r = run(rel / INSTALL.name, home, "--yes")
    assert r.returncode == 1, r.stdout
    assert "%s is a link. This installer does not write through a link. Nothing was written." % place in r.stderr, r.stderr
    assert tree(home) == before and tree(elsewhere) == outside
    assert (box / "curl.log").read_text() == ""


def test_the_uninstaller_does_not_remove_the_panel_or_the_bridge_through_a_linked_folder(tmp_path):
    home = tmp_path / "home"
    elsewhere = tmp_path / "elsewhere"
    (elsewhere / "extensions" / "com.scenario.aftereffects.panel").mkdir(parents=True)
    (elsewhere / "extensions" / "com.scenario.aftereffects.panel" / "index.html").write_text("theirs")
    (elsewhere / "27.0" / "Scripts" / "Startup").mkdir(parents=True)
    (elsewhere / "27.0" / "Scripts" / "Startup" / "scenario_after_effects.jsx").write_text("theirs")
    cep = home / "Library/Application Support/Adobe/CEP"
    cep.mkdir(parents=True)
    (cep / "extensions").symlink_to(elsewhere / "extensions")
    prefs = home / "Library/Preferences/Adobe/After Effects"
    prefs.mkdir(parents=True)
    (prefs / "27.0").symlink_to(elsewhere / "27.0")
    before = tree(elsewhere)
    r = run(no_keychain(tmp_path)[0], home, "--yes", "--all")
    assert r.returncode == 0, r.stderr
    assert tree(elsewhere) == before
    lines = r.stdout.splitlines()
    assert "  The panel was left as it is: %s is a link. This uninstaller does not remove through a link." % (cep / "extensions") in lines
    assert "  The bridge was left as it is: %s is a link. This uninstaller does not remove through a link." % (prefs / "27.0") in lines


def test_no_is_the_default_answer_and_writes_nothing(release, tmp_path):
    rel, box = staged(release, tmp_path)
    home = ready_home(tmp_path)
    before = tree(home)
    r = run(rel / INSTALL.name, home, stdin="\n")
    assert r.returncode == 1 and "Nothing was written." in r.stderr
    assert "This installer writes, under your home folder only:" in r.stdout
    assert tree(home) == before
    assert (box / "curl.log").read_text() == ""


def test_a_mixed_version_a_debug_file_or_a_linked_file_in_the_download_is_refused(release, tmp_path):
    rel, _box = staged(release, tmp_path)
    home = ready_home(tmp_path)
    mixed = tmp_path / "mixed"
    shutil.copytree(rel, mixed)
    (mixed / "payload" / "VERSION").write_text("9.9.9\n")
    r = run(mixed / INSTALL.name, home, "--yes")
    assert r.returncode == 1 and "different versions" in r.stderr
    debug = tmp_path / "debug"
    shutil.copytree(rel, debug)
    (debug / "payload" / "panel" / "CSXS" / ".debug").write_text("<ExtensionList/>\n")
    r = run(debug / INSTALL.name, home, "--yes")
    assert r.returncode == 1 and "debugging file" in r.stderr
    link = tmp_path / "linked"
    shutil.copytree(rel, link)
    target = link / "payload" / "panel" / "index.html"
    target.unlink()
    target.symlink_to("/etc/hosts")
    r = run(link / INSTALL.name, home, "--yes")
    assert r.returncode == 1 and "incomplete" in r.stderr
    assert tree(home) == ["Library", "Library/Application Support", "Library/Preferences", "Library/Preferences/Adobe", "Library/Preferences/Adobe/After Effects",
                          "Library/Preferences/Adobe/After Effects/27.0"]


def test_a_changed_panel_is_refused_before_anything_is_written(release, tmp_path):
    rel, box = staged(release, tmp_path)
    home = ready_home(tmp_path)
    before = tree(home)
    p = rel / "payload" / "panel" / "index.html"
    p.write_bytes(p.read_bytes() + b" ")
    r = run(rel / INSTALL.name, home, "--yes")
    assert r.returncode == 1 and "a file differs from its list. Nothing was changed." in r.stderr, r.stderr
    assert tree(home) == before and (box / "curl.log").read_text() == "", "nothing written, nothing downloaded"


@pytest.mark.parametrize("change", ["server source", "bridge", "helper", "extra file", "list rewritten", "list gone", "link in payload"])
def test_a_changed_file_anywhere_in_the_payload_or_an_extra_file_is_refused_before_anything_is_written(release, tmp_path, change):
    rel, box = staged(release, tmp_path)
    home = ready_home(tmp_path)
    before = tree(home)
    src = rel / "payload" / "server" / "src" / "scenario_after_effects"
    said = "a file differs from its list"
    if change == "server source":
        (src / "__main__.py").write_bytes((src / "__main__.py").read_bytes().replace(b"\n", b"\n#\n", 1))
    elif change == "bridge":
        p = rel / "payload" / "host" / "scenario_after_effects.jsx"
        p.write_bytes(p.read_bytes()[:-1] + b"x")
    elif change == "helper":
        p = rel / "payload" / "lib" / "scenario_install.py"
        p.write_bytes(p.read_bytes() + b"\n")
    elif change == "extra file":
        (src / "sitecustomize.py").write_text("print('x')\n")
        said = "payload/ holds other files than its list"
    elif change == "list rewritten":
        (src / "sitecustomize.py").write_text("print('x')\n")
        lst = rel / "SHA256SUMS.txt"
        lst.write_text(lst.read_text() + "%s  payload/server/src/scenario_after_effects/sitecustomize.py\n" % hashlib.sha256(b"print('x')\n").hexdigest())
        said = "SHA256SUMS.txt is not the list this installer was made with"
    elif change == "list gone":
        (rel / "SHA256SUMS.txt").rename(tmp_path / "list-moved-away.txt")
        said = "SHA256SUMS.txt is missing"
    elif change == "link in payload":
        (src / "linked.py").symlink_to("/etc/hosts")
        said = "a link or a special file"
    r = run(rel / INSTALL.name, home, "--yes")
    assert r.returncode == 1 and said in r.stderr and "Nothing was changed." in r.stderr, r.stderr
    assert tree(home) == before and (box / "curl.log").read_text() == "", "nothing written, nothing downloaded"


def test_with_yes_the_installer_and_the_uninstaller_stop_while_after_effects_runs_and_change_nothing(release, tmp_path):
    rel, box = staged(release, tmp_path)
    home = ready_home(tmp_path)
    (box / "ae-running").write_text("")
    before = tree(home)
    r = run(rel / INSTALL.name, home, "--yes")
    assert r.returncode == 1 and "After Effects is running. Quit it, then run this installer again." in r.stderr, r.stderr
    assert tree(home) == before and (box / "curl.log").read_text() == ""
    assert (box / "pgrep.log").read_text() == "-f MacOS/After Effects\n"
    # the uninstaller, with something installed
    (home / DATA / "app").mkdir(parents=True)
    (tmp_path / "u").mkdir()
    script, _asked = no_keychain(tmp_path / "u")
    (script.parent / "ae-running").write_text("")
    before = tree(home)
    r = run(script, home, "--yes", "--all")
    assert r.returncode == 1 and "After Effects is running. Quit it, then run this uninstaller again." in r.stderr
    assert tree(home) == before


def test_a_uv_download_with_a_wrong_checksum_is_refused_before_it_is_unpacked(release, tmp_path):
    rel, box = staged(release, tmp_path, checksum_ok=False)
    home = ready_home(tmp_path)
    r = run(rel / INSTALL.name, home, "--yes")
    assert r.returncode == 1 and "The uv download does not have the expected checksum. Nothing from it was kept." in r.stderr, r.stderr
    assert len((box / "curl.log").read_text().splitlines()) == 1
    assert not (home / DATA / "app" / "bin" / "uv").exists() and not (home / DATA / "app" / "bin" / "uv.whl").exists()
    assert (box / "uv.log").exists() is False, "the stand-in uv never ran"


# ---- full installs with stand-ins


def test_a_full_install_with_stand_ins_writes_the_three_parts_and_says_sign_in_only_where_a_hosted_entry_was_written(release, tmp_path):
    rel, box = staged(release, tmp_path)
    home = ready_home(tmp_path)
    (home / ".cursor").mkdir()
    (home / "Library/Application Support/Claude").mkdir()
    r = run(rel / INSTALL.name, home, "--yes", "--clients", "cursor,claude_desktop", "--hosted")
    assert r.returncode == 0, r.stderr + r.stdout
    assert (box / "uv.log").read_text() == "--no-config sync --locked --no-dev --no-install-project --no-build --python 3.11.13\n"
    assert (home / "Library/Preferences/Adobe/After Effects/27.0/Scripts/Startup/scenario_after_effects.jsx").is_file()
    assert stat.S_IMODE((home / "Library/Preferences/Adobe/After Effects/27.0/Scripts/Startup/scenario_after_effects.jsx").stat().st_mode) == 0o600
    assert (home / PANEL / "index.html").is_file()
    cursor =json.loads((home / ".cursor/mcp.json").read_text())["mcpServers"]
    assert cursor["scenario"] == {"url": "https://mcp.scenario.com/mcp"} and cursor["scenario-after-effects"]["command"] == str(home / PY_REL)
    desktop = json.loads((home / "Library/Application Support/Claude/claude_desktop_config.json").read_text())["mcpServers"]
    assert list(desktop) == ["scenario-after-effects"], "no hosted entry in Claude Desktop's file"
    lines = r.stdout.splitlines()
    assert "Restart Cursor so it loads Scenario for After Effects. The hosted Scenario MCP entry asks you to sign in to Scenario the first time." in lines
    assert "Restart Claude Desktop so it loads Scenario for After Effects." in lines
    assert "Agents spend your Scenario CU through hosted Scenario MCP. This plugin's panel does not show or approve it." in lines
    # Claude Desktop alone with --hosted: no hosted entry is written anywhere, so no sign-in line and no spend line
    home2 = ready_home(tmp_path / "two")
    (home2 / "Library/Application Support/Claude").mkdir()
    r = run(rel / INSTALL.name, home2, "--yes", "--clients", "claude_desktop", "--hosted")
    assert r.returncode == 0, r.stderr
    assert "sign in" not in r.stdout and "Agents spend your Scenario CU" not in r.stdout
    assert "Restart Claude Desktop so it loads Scenario for After Effects." in r.stdout.splitlines()


def test_the_installer_changes_the_mode_only_of_folders_it_made(release, tmp_path):
    rel, _box = staged(release, tmp_path)
    home = ready_home(tmp_path)
    support = home / "Library/Application Support"
    kept = [support / "Adobe", support / "Adobe/CEP", support / "Adobe/CEP/extensions", home / DATA / "work"]
    for d in kept:
        d.mkdir(parents=True, exist_ok=True)
    for d in kept:
        d.chmod(0o700 if "Adobe" in str(d) else 0o750)
    r = run(rel / INSTALL.name, home, "--yes")
    assert r.returncode == 0, r.stderr
    assert (home / PANEL / "index.html").is_file()
    for d in kept:
        assert stat.S_IMODE(d.stat().st_mode) == (0o700 if "Adobe" in str(d) else 0o750), "%s keeps its mode" % d
    # folders this run makes: Adobe's are 0755, the plugin's own 0700
    home2 = ready_home(tmp_path / "two")
    r = run(rel / INSTALL.name, home2, "--yes")
    assert r.returncode == 0, r.stderr
    s2 = home2 / "Library/Application Support"
    for d in (s2 / "Adobe", s2 / "Adobe/CEP", s2 / "Adobe/CEP/extensions"):
        assert stat.S_IMODE(d.stat().st_mode) == 0o755
    assert stat.S_IMODE((home2 / DATA / "work").stat().st_mode) == 0o700


def test_the_installer_refuses_to_write_through_a_link_in_its_own_folders(release, tmp_path):
    rel, box = staged(release, tmp_path)
    home = ready_home(tmp_path)
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    (home / "Library/Application Support/Scenario").mkdir()
    (home / DATA).symlink_to(elsewhere)
    r = run(rel / INSTALL.name, home, "--yes")
    assert r.returncode == 1 and "is a link. This installer does not write through a link." in r.stderr, r.stderr
    assert list(elsewhere.iterdir()) == [] and (home / DATA).is_symlink()
    assert (box / "curl.log").read_text() == ""


def test_an_existing_link_at_the_panels_place_is_refused_and_never_replaced(release, tmp_path):
    rel, _box = staged(release, tmp_path)
    home = ready_home(tmp_path)
    dev = tmp_path / "dev-panel"
    dev.mkdir()
    (dev / "index.html").write_text("a development panel")
    (home / PANEL).parent.mkdir(parents=True)
    (home / PANEL).symlink_to(dev)
    r = run(rel / INSTALL.name, home, "--yes")
    assert r.returncode == 1 and "is a link (a development install). Remove it, then run this installer again." in r.stderr, r.stderr
    assert (home / PANEL).is_symlink() and os.readlink(home / PANEL) == str(dev)
    assert tree(dev) == ["index.html"] and (dev / "index.html").read_text() == "a development panel"


def test_a_backup_of_a_client_file_with_headers_or_env_is_named_as_possibly_holding_a_key(release, tmp_path):
    rel, _box = staged(release, tmp_path)
    home = ready_home(tmp_path)
    (home / ".cursor").mkdir()
    (home / ".cursor/mcp.json").write_text(json.dumps({"mcpServers": {"other": {"command": "/x", "env": {"TOKEN": "t"}}}}))
    r = run(rel / INSTALL.name, home, "--yes", "--clients", "cursor", "--hosted")
    assert r.returncode == 0, r.stderr
    backup = [p for p in (home / ".cursor").iterdir() if ".scenario-backup-" in p.name]
    assert len(backup) == 1
    note = "  Cursor: the backup %s may hold a key or a token (the file has a headers or env value). Remove it when you no longer need it." % backup[0]
    assert r.stdout.splitlines().count(note) == 1, r.stdout
    script, _asked = no_keychain(tmp_path)
    r = run(script, home, "--yes", "--all")
    assert r.returncode == 0, r.stderr
    assert re.search(r"Cursor: the backup .*mcp\.json\.scenario-backup-\S+ may hold a key or a token", r.stdout), r.stdout
    assert json.loads((home / ".cursor/mcp.json").read_text()) == {"mcpServers": {"other": {"command": "/x", "env": {"TOKEN": "t"}}}}


def test_install_then_uninstall_of_everything_leaves_the_home_as_it_was_plus_the_folders_the_uninstaller_names(release, tmp_path):
    """The M4 exit test in its offline form: a listing of the home before the install and after the uninstall."""
    rel, _box = staged(release, tmp_path)
    home = ready_home(tmp_path)
    (home / ".cursor").mkdir()
    (home / ".cursor/mcp.json").write_text('{"mcpServers": {"other": {"command": "/x"}}, "theirs": 1}\n')
    (home / "Library/Application Support/Claude").mkdir()
    (home / "Library/Application Support/Claude/claude_desktop_config.json").write_text('{"globalShortcut": "Alt+Space"}\n')
    files = [home / ".cursor/mcp.json", home / "Library/Application Support/Claude/claude_desktop_config.json"]
    raw = [f.read_bytes() for f in files]
    before = tree(home)
    r = run(rel / INSTALL.name, home, "--yes", "--clients", "cursor,claude_desktop", "--hosted")
    assert r.returncode == 0, r.stderr
    assert len(tree(home)) > len(before) + 20
    script, _asked = no_keychain(tmp_path)
    r = run(script, home, "--yes", "--all")
    assert r.returncode == 0, r.stderr
    left = sorted(set(tree(home)) - set(before))
    assert left == ["Library/Application Support/Adobe", "Library/Application Support/Adobe/CEP", "Library/Application Support/Adobe/CEP/extensions",
                    "Library/Preferences/Adobe/After Effects/27.0/Scripts", "Library/Preferences/Adobe/After Effects/27.0/Scripts/Startup"]
    assert not set(before) - set(tree(home)), "nothing of the person's is gone"
    # a client file the plugin edited comes back with the same settings in the helper's layout, not the same bytes;
    # the mcpServers object the installer had to add stays, empty
    assert json.loads(files[0].read_text()) == {"mcpServers": {"other": {"command": "/x"}}, "theirs": 1}
    assert json.loads(files[1].read_text()) == {"globalShortcut": "Alt+Space", "mcpServers": {}}
    assert files[0].read_bytes() != raw[0] and files[0].read_text().startswith('{\n  "mcpServers"')
    assert "  the folders Scripts/Startup and CEP/extensions, without this plugin's files (the installer makes them when they are missing);" in r.stdout.splitlines()


def test_the_uninstaller_removes_a_cli_entry_only_when_mcp_get_shows_the_installers_command(tmp_path):
    home = tmp_path / "home"
    app = home / DATA / "app"
    app.mkdir(parents=True)
    (app / "clients-installed.txt").write_text("claude_code local\ncodex local\n")
    claude = fake_cli(home, "claude", {"scenario-after-effects": "scenario-after-effects:\n  Command: /somewhere/else/python\n  Args: -m other"})
    codex = fake_cli(home, "codex", {"scenario-after-effects": "scenario-after-effects\n  command: %s\n  args: -I -m scenario_after_effects" % (home / PY_REL)})
    script, _asked = no_keychain(tmp_path)
    r = run(script, home, "--yes")
    assert r.returncode == 0, r.stderr
    assert "  Claude Code: the server named scenario-after-effects is not the one this plugin added. It was left as it is." in r.stdout.splitlines()
    assert claude.read_text().splitlines() == ["mcp get scenario-after-effects"], "kept: never removed"
    assert "  Codex: removed scenario-after-effects." in r.stdout.splitlines()
    assert codex.read_text().splitlines() == ["mcp get scenario-after-effects", "mcp remove scenario-after-effects"]


def test_the_uninstaller_keeps_a_hosted_cli_entry_that_has_headers(tmp_path):
    home = tmp_path / "home"
    app = home / DATA / "app"
    app.mkdir(parents=True)
    (app / "clients-installed.txt").write_text("claude_code hosted\n")
    claude = fake_cli(home, "claude", {"scenario": "scenario:\n  Type: http\n  URL: https://mcp.scenario.com/mcp\n  Headers:\n    Authorization: Bearer X"})
    script, _asked = no_keychain(tmp_path)
    r = run(script, home, "--yes", "--all")
    assert r.returncode == 0, r.stderr
    assert "  Claude Code: scenario has headers, so it is not the entry this plugin added. It was left as it is." in r.stdout.splitlines()
    assert claude.read_text().splitlines() == ["mcp get scenario"]


def test_a_cli_entry_the_client_fails_to_remove_is_not_said_removed_and_the_command_to_retry_is_given(tmp_path):
    home = tmp_path / "home"
    app = home / DATA / "app"
    app.mkdir(parents=True)
    (app / "clients-installed.txt").write_text("claude_code local\ncodex local\ncodex hosted\n")
    py = str(home / PY_REL)
    logs = {}
    for name in ("claude", "codex"):
        logs[name] = fake_cli(home, name, {"scenario-after-effects": "scenario-after-effects\n  command: %s" % py, "scenario": "scenario\n  url: https://mcp.scenario.com/mcp"})
        cli = home / ".local" / "bin" / name
        head, _sep, _tail = cli.read_text().rpartition("exit 0\n")
        cli.write_text(head + '[ "$1 $2" = "mcp remove" ] && exit 1\nexit 0\n')
    script, _asked = no_keychain(tmp_path)
    r = run(script, home, "--yes", "--all")
    assert r.returncode == 0, r.stderr
    lines = r.stdout.splitlines()
    bindir = home / ".local" / "bin"
    assert "  Claude Code: scenario-after-effects could not be removed. To remove it later, run in Terminal: '%s' mcp remove --scope user scenario-after-effects" % (bindir / "claude") in lines
    assert "  Codex: scenario-after-effects could not be removed. To remove it later, run in Terminal: '%s' mcp remove scenario-after-effects" % (bindir / "codex") in lines
    assert "  Codex: scenario could not be removed. To remove it later, run in Terminal: '%s' mcp remove scenario" % (bindir / "codex") in lines
    assert not [l for l in lines if ": removed scenario" in l], r.stdout
    assert "mcp remove --scope user scenario-after-effects" in logs["claude"].read_text().splitlines()


# ---- the packaged release


def test_the_packaged_installer_carries_the_hash_of_the_panel_it_ships(release):
    text = (release / INSTALL.name).read_text()
    m = re.search(r'^PANEL_SHA256="([0-9a-f]{64})"$', text, re.M)
    assert m
    assert m.group(1) in (release / "PANEL_SHA256.txt").read_text()
    spec = importlib.util.spec_from_file_location("scenario_install", release / "payload" / "lib" / "scenario_install.py")
    si = importlib.util.module_from_spec(spec)
    was, sys.dont_write_bytecode = sys.dont_write_bytecode, True   # no __pycache__ in the shared release's payload
    try:
        spec.loader.exec_module(si)
    finally:
        sys.dont_write_bytecode = was
    assert si.tree_hash(str(release / "payload" / "panel"))["sha256"] == m.group(1)
    names = tree(release / "payload" / "panel")
    assert "index.html" in names and "CSXS/manifest.xml" in names and "adapter.js" in names
    assert not [n for n in names if n.startswith("test") or n == "build.py" or "__pycache__" in n or n.endswith(".pyc")]
    assert not [n for n in tree(release / "payload" / "server") if "__pycache__" in n or n.endswith(".pyc") or "tests" in n.split("/")]
    assert (release / "payload" / "host" / "scenario_after_effects.jsx").stat().st_size > 100000
    assert not (release / "payload" / "host" / "scenario_after_effects.test.jsx").exists(), "the test build is not shipped"


def test_the_release_lists_every_payload_file_with_its_sha256_and_the_installers_carry_the_lists_hash(release):
    lst = (release / "SHA256SUMS.txt").read_text(encoding="utf-8").splitlines()
    rows = dict(tuple(reversed(l.split("  ", 1))) for l in lst)
    payload = sorted("payload/" + n for n in tree(release / "payload") if (release / "payload" / n).is_file())
    assert sorted(r for r in rows if r.startswith("payload/")) == payload
    assert set(rows) - set(payload) == {"Uninstall Scenario for After Effects.command", "uninstall.ps1"}
    for rel, sha in rows.items():
        assert hashlib.sha256((release / rel).read_bytes()).hexdigest() == sha, rel
    list_sha = hashlib.sha256((release / "SHA256SUMS.txt").read_bytes()).hexdigest()
    assert re.search(r'^PAYLOAD_LIST_SHA256="%s"$' % list_sha, (release / INSTALL.name).read_text(), re.M)
    assert ps_const((release / "install.ps1").read_text(encoding="ascii"), "PayloadListSha256") == list_sha
    # the same check as the installer's, by hand: shasum reads the list
    r = subprocess.run(["/usr/bin/shasum", "-a", "256", "--check", "--status", "--strict", "SHA256SUMS.txt"], cwd=release)
    assert r.returncode == 0
    assert package().verify_list(str(release)) == []
    manifest = json.loads((release / "RELEASE.json").read_text())
    assert manifest["payload_list_sha256"] == list_sha and manifest["version"] == VERSION


def plugin_copy(tmp_path):
    copy = tmp_path / "plugin"
    for name in ("host", "panel", "server", "installer", "tools"):
        shutil.copytree(PLUGIN / name, copy / name, ignore=shutil.ignore_patterns(".venv", "node_modules", "__pycache__", ".pytest_cache", "dist", "vendor") if name != "host" else
                        shutil.ignore_patterns("node_modules", "__pycache__"))
    spec = importlib.util.spec_from_file_location("package_copy", copy / "tools" / "package.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return copy, mod


def test_a_release_is_not_built_from_sources_that_hold_a_debug_file(tmp_path):
    copy, mod = plugin_copy(tmp_path)
    out = tmp_path / "out"
    out.mkdir()
    mod.build(str(out))                                   # the copy builds as it is
    (copy / "panel" / ".debug").write_text("<ExtensionList/>\n")
    out2 = tmp_path / "out2"
    out2.mkdir()
    with pytest.raises(SystemExit, match="never ships"):
        mod.build(str(out2))


def test_a_link_in_the_sources_stops_the_release_build(tmp_path):
    copy, mod = plugin_copy(tmp_path)
    (copy / "panel" / "core" / "linked.js").symlink_to(copy / "panel" / "adapter.js")
    out = tmp_path / "out"
    out.mkdir()
    with pytest.raises(SystemExit, match="a link is in the sources"):
        mod.build(str(out))
    (copy / "panel" / "core" / "linked.js").rename(tmp_path / "moved-link.js")
    (copy / "server" / "src" / "scenario_after_effects" / "linked_folder").symlink_to(copy / "panel" / "page")
    out1 = tmp_path / "out1"
    out1.mkdir()
    with pytest.raises(SystemExit, match="a link is in the sources"):
        mod.build(str(out1))
    (copy / "server" / "src" / "scenario_after_effects" / "linked_folder").rename(tmp_path / "moved-folder-link")
    lock = copy / "server" / "uv.lock"
    lock.rename(tmp_path / "uv.lock")
    lock.symlink_to(tmp_path / "uv.lock")
    out2 = tmp_path / "out2"
    out2.mkdir()
    with pytest.raises(SystemExit, match="a link is in the sources"):
        mod.build(str(out2))


def test_check_passes_on_a_fresh_build_and_fails_on_a_file_only_in_dist_or_a_changed_file(tmp_path, capsys):
    copy, mod = plugin_copy(tmp_path)
    assert mod.main([]) == 0
    said = capsys.readouterr().out
    dist = copy / "dist" / RELEASE
    zipped = copy / "dist" / (RELEASE + ".zip")
    zip_sha = hashlib.sha256(zipped.read_bytes()).hexdigest()
    assert "package: release archive sha256 %s  %s.zip" % (zip_sha, RELEASE) in said
    assert (copy / "dist" / (RELEASE + ".zip.sha256")).read_text() == "%s  %s.zip\n" % (zip_sha, RELEASE)
    with zipfile.ZipFile(zipped) as z:
        names = z.namelist()
        assert RELEASE + "/payload/VERSION" in names and RELEASE + "/SHA256SUMS.txt" in names
        assert (z.getinfo(RELEASE + "/" + INSTALL.name).external_attr >> 16) & 0o777 == 0o755
    assert mod.main(["--check"]) == 0
    assert "check passed" in capsys.readouterr().out
    extra = dist / "payload" / "panel" / "extra.js"
    extra.write_text("x")
    assert mod.main(["--check"]) == 1
    assert "dist/ is not what the sources give" in capsys.readouterr().out
    extra.rename(tmp_path / "extra-moved.js")
    assert mod.main(["--check"]) == 0
    capsys.readouterr()
    # a changed byte in the release folder fails too, and the list names it
    p = dist / "payload" / "lib" / "scenario_install.py"
    p.write_bytes(p.read_bytes() + b"\n")
    assert mod.main(["--check"]) == 1
    assert mod.verify_list(str(dist)) == ["payload/lib/scenario_install.py differs from its list"]


def unsigned_copy(tmp_path):
    """plugin_copy, with the panel's signature files (META-INF/ and mimetype) left out when the sources have them."""
    copy, mod = plugin_copy(tmp_path)
    for name in ("META-INF", "mimetype"):
        p = copy / "panel" / name
        if p.is_dir() and not p.is_symlink():
            shutil.rmtree(p)
        elif p.exists() or p.is_symlink():
            p.unlink()
    return copy, mod


def test_an_unsigned_panel_is_said_and_recorded_in_the_release_manifest(tmp_path, capsys):
    copy, mod = unsigned_copy(tmp_path)
    assert mod.main([]) == 0
    out = capsys.readouterr().out
    assert "package: panel is not signed: it loads only when CEP debug mode is on" in out.splitlines()
    manifest = json.loads((copy / "dist" / RELEASE / "RELEASE.json").read_text())
    assert manifest["signed"] is False
    assert not (copy / "panel" / "META-INF").exists()


# ---- the uninstaller


def test_the_uninstaller_in_a_home_with_nothing_installed_removes_and_creates_nothing(tmp_path):
    home = tmp_path / "home"
    (home / "Library" / "Application Support" / "Claude").mkdir(parents=True)
    (home / ".cursor").mkdir()
    (home / ".cursor" / "mcp.json").write_text('{"mcpServers": {"scenario-after-effects": {"command": "/their/own/python"}}}')
    before = tree(home)
    raw = (home / ".cursor" / "mcp.json").read_bytes()
    script, asked = no_keychain(tmp_path)
    r = run(script, home, "--yes")
    assert r.returncode == 0, r.stderr
    assert asked.read_text() == "find-generic-password -s com.scenario.aftereffects\n", "one look for the plugin's own entry, nothing removed"
    assert tree(home) == before and (home / ".cursor" / "mcp.json").read_bytes() == raw, "no record of an install: no client file is edited"
    assert "What may remain" in r.stdout


def test_the_uninstaller_asks_before_each_folder_that_holds_work_and_keeps_it_on_no(tmp_path):
    home = tmp_path / "home"
    data = home / "Library" / "Application Support" / "Scenario" / "After Effects"
    for d in ("app", "work/1764134400000-aabbccdd", "imports", "panel", "inbox"):
        (data / d).mkdir(parents=True)
    (data / "imports" / "map.hdr").write_text("x")
    (data / "panel" / "settings.json").write_text("{}")
    (data / "work" / "1764134400000-aabbccdd" / "frame.png").write_text("x")
    (data / "app" / "VERSION").write_text("0.1.0\n")
    # yes to the first list, then no (the default) to every later question
    script, _asked = no_keychain(tmp_path)
    r = run(script, home, stdin="y\n\n\n\n\n\n")
    assert r.returncode == 0, r.stderr
    assert not (data / "app").exists()
    assert (data / "imports" / "map.hdr").exists() and (data / "panel" / "settings.json").exists() and (data / "work" / "1764134400000-aabbccdd" / "frame.png").exists()
    assert "Projects that use these files will show them as missing." in r.stdout
    # --yes alone is the same; --yes --all takes the rest and the empty folders
    r = run(script, home, "--yes")
    assert (data / "imports" / "map.hdr").exists()
    r = run(script, home, "--yes", "--all")
    assert r.returncode == 0 and not (home / "Library" / "Application Support" / "Scenario").exists()


def test_the_saved_key_is_removed_only_on_a_yes_and_only_the_plugins_own_entry(tmp_path):
    """Run against a stand-in: the real keychain is never asked. The text of the two commands is checked beside it."""
    body = "\n".join(code_lines(UNINSTALL))
    assert re.findall(r"/usr/bin/security (\S+) (.*?)(?: >| ;|;)", body) == [
        ("find-generic-password", '-s "$KEYCHAIN_SERVICE"'), ("delete-generic-password", '-s "$KEYCHAIN_SERVICE"')]
    assert 'KEYCHAIN_SERVICE="com.scenario.aftereffects"' in body
    for l in body.splitlines():
        if "/usr/bin/security" in l:
            assert " -w" not in l and " -g" not in l, "the secret is never asked for"
    home = tmp_path / "home"
    (home / "Library" / "Application Support").mkdir(parents=True)
    # an entry is there: no (the default) keeps it
    script, asked = no_keychain(tmp_path, entries=2)
    r = run(script, home, stdin="y\n\n\n\n\n\n")
    assert r.returncode == 0, r.stderr
    assert "Remove the Scenario key this plugin saved in your keychain?" in r.stdout
    assert asked.read_text().splitlines() == ["find-generic-password -s com.scenario.aftereffects"]
    # --yes alone keeps it too; --yes --all removes every entry of the service, and nothing else is named
    script, asked = no_keychain(tmp_path, entries=2)
    assert run(script, home, "--yes").returncode == 0
    assert asked.read_text().splitlines() == ["find-generic-password -s com.scenario.aftereffects"]
    script, asked = no_keychain(tmp_path, entries=2)
    r = run(script, home, "--yes", "--all")
    assert r.returncode == 0, r.stderr
    assert asked.read_text().splitlines() == ["find-generic-password -s com.scenario.aftereffects"] + ["delete-generic-password -s com.scenario.aftereffects"] * 3


def test_a_link_where_the_plugin_folder_should_be_is_left_alone(tmp_path):
    home = tmp_path / "home"
    data = home / "Library" / "Application Support" / "Scenario" / "After Effects"
    data.mkdir(parents=True)
    elsewhere = tmp_path / "elsewhere"
    (elsewhere / "keep").mkdir(parents=True)
    (elsewhere / "keep" / "file.txt").write_text("x")
    for name in ("app", "imports", "panel", "work"):
        (data / name).symlink_to(elsewhere / "keep")
    ext = home / "Library" / "Application Support" / "Adobe" / "CEP" / "extensions"
    ext.mkdir(parents=True)
    (ext / "com.scenario.aftereffects.panel").symlink_to(elsewhere / "keep")
    r = run(no_keychain(tmp_path)[0], home, "--yes", "--all")
    assert r.returncode == 0, r.stderr
    assert (elsewhere / "keep" / "file.txt").exists(), "nothing is removed through a link"
    assert (ext / "com.scenario.aftereffects.panel").is_symlink() and (data / "app").is_symlink()
    assert "development install" in r.stdout


def test_an_account_without_an_application_support_folder_is_refused_in_words_before_writing(release, tmp_path):
    rel, _box = staged(release, tmp_path)
    home = tmp_path / "home"
    (home / "Library/Preferences/Adobe/After Effects/27.0").mkdir(parents=True)
    before = tree(home)
    r = run(rel / INSTALL.name, home, "--yes")
    assert r.returncode == 1 and "no Library/Application Support folder" in r.stderr and "mkdir" not in r.stderr
    assert tree(home) == before


# ---- round 4 of the build review


APP_FILES = ["lib/scenario_install.py", "install_id", "Uninstall Scenario for After Effects.command", "VERSION", "clients-installed.txt", "bin/uv"]


@pytest.mark.parametrize("linked", [[n] for n in APP_FILES] + [APP_FILES[:4]], ids=APP_FILES + ["the reviewer's four"])
def test_the_installer_refuses_to_write_through_a_file_link_inside_its_app_folder(release, tmp_path, linked):
    """Security round 4, 1: a file of app/ that is a link stops the install, and the link's target is unchanged."""
    rel, _box = staged(release, tmp_path)
    home = ready_home(tmp_path)
    app = home / DATA / "app"
    (app / "lib").mkdir(parents=True)
    (app / "bin").mkdir()
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    for i, name in enumerate(linked):
        target = elsewhere / ("target-%d" % i)
        target.write_text("theirs %d\n" % i)
        (app / name).symlink_to(target)
    r = run(rel / INSTALL.name, home, "--yes")
    assert r.returncode == 1, r.stdout + r.stderr
    assert "%s is a link. This installer does not write through a link." % (app / linked[0]) in r.stderr, r.stderr
    for i, name in enumerate(linked):
        assert (app / name).is_symlink()
        assert (elsewhere / ("target-%d" % i)).read_text() == "theirs %d\n" % i
    assert sorted(p.name for p in elsewhere.iterdir()) == ["target-%d" % i for i in range(len(linked))]


@pytest.mark.parametrize("where", ["Scenario", "Scenario/After Effects"])
def test_the_uninstaller_refuses_when_the_plugins_data_folder_or_its_parent_is_a_link(tmp_path, where):
    """Security round 4, 2: the reviewer's probe. The linked folder keeps its files."""
    home = tmp_path / "home"
    support = home / "Library" / "Application Support"
    support.mkdir(parents=True)
    elsewhere = tmp_path / "elsewhere"
    inside = elsewhere / "After Effects" if where == "Scenario" else elsewhere
    for d in ("app", "work", "panel", "imports"):
        (inside / d).mkdir(parents=True)
        (inside / d / "precious.txt").write_text("x")
    if where == "Scenario":
        (support / "Scenario").symlink_to(elsewhere)
    else:
        (support / "Scenario").mkdir()
        (support / "Scenario" / "After Effects").symlink_to(elsewhere)
    before = tree(elsewhere)
    script, asked = no_keychain(tmp_path, entries=1)
    r = run(script, home, "--yes", "--all")
    assert r.returncode == 1, r.stdout
    assert "%s is a link. This uninstaller does not remove through a link. Nothing was removed." % (support / where) in r.stderr, r.stderr
    assert tree(elsewhere) == before and (support / where).is_symlink()
    assert asked.read_text() == "", "nothing else was looked at or removed"


def test_a_client_whose_command_is_not_found_gets_the_exact_command_to_run_later(release, tmp_path):
    """First-run Reader round 4, 4: the printed line is the full mcp add command, quoted for a shell, and it runs."""
    rel, _box = staged(release, tmp_path)
    home = ready_home(tmp_path)
    r = run(rel / INSTALL.name, home, "--yes", "--clients", "claude_code,codex", "--hosted")
    assert r.returncode == 0, r.stderr
    py = str(home / PY_REL)
    lines = r.stdout.splitlines()
    want = [
        "  Claude Code: its command (claude) was not found. Nothing was changed. To add it later, run in Terminal:",
        "    claude mcp add --scope user --transport stdio scenario-after-effects -- '%s' -I -m scenario_after_effects" % py,
        "    claude mcp add --scope user --transport http scenario https://mcp.scenario.com/mcp",
        "  Codex: its command (codex) was not found. Nothing was changed. To add it later, run in Terminal:",
        "    codex mcp add scenario-after-effects -- '%s' -I -m scenario_after_effects" % py,
        "    codex mcp add scenario --url https://mcp.scenario.com/mcp",
    ]
    i = lines.index(want[0])
    assert lines[i:i + 6] == want, r.stdout
    assert "The panel has the entry to copy" not in r.stdout
    # each printed command, run by a shell, gives the client the arguments the installer itself passes
    bin_dir = tmp_path / "logbin"
    bin_dir.mkdir()
    for name in ("claude", "codex"):
        (bin_dir / name).write_text('#!/bin/bash\nprintf \'%%s\\n\' "$@" > "%s"\n' % (tmp_path / ("%s.args" % name)))
        (bin_dir / name).chmod(0o755)
    for line, args in ((want[1], ["mcp", "add", "--scope", "user", "--transport", "stdio", "scenario-after-effects", "--", py, "-I", "-m", "scenario_after_effects"]),
                       (want[4], ["mcp", "add", "scenario-after-effects", "--", py, "-I", "-m", "scenario_after_effects"])):
        subprocess.run(["/bin/bash", "-c", line.strip()], env={"PATH": "%s:/usr/bin:/bin" % bin_dir}, check=True)
        assert (tmp_path / ("%s.args" % line.split()[0])).read_text().splitlines() == args


def test_the_keychain_line_says_removed_only_when_an_entry_was_removed(tmp_path):
    """First-run Reader round 4, 6: a stand-in whose find succeeds and whose delete fails."""
    home = tmp_path / "home"
    (home / "Library" / "Application Support").mkdir(parents=True)
    (tmp_path / "fails").mkdir()
    (tmp_path / "works").mkdir()
    script, asked = no_keychain(tmp_path / "fails", entries=1, delete_fails=True)
    r = run(script, home, "--yes", "--all")
    assert r.returncode == 0, r.stderr
    lines = r.stdout.splitlines()
    assert "  Removed." not in lines, r.stdout
    assert ("  The key was not removed: it is still saved in your keychain. To delete it by hand, open Keychain Access and delete the entry "
            "com.scenario.aftereffects.") in lines, r.stdout
    assert asked.read_text().splitlines() == ["find-generic-password -s com.scenario.aftereffects", "delete-generic-password -s com.scenario.aftereffects"]
    script, _asked = no_keychain(tmp_path / "works", entries=1)
    r = run(script, home, "--yes", "--all")
    assert r.returncode == 0 and "  Removed." in r.stdout.splitlines() and "Keychain Access" not in r.stdout


def test_the_installers_advice_follows_the_preference_of_after_effects_27_0_only(release, tmp_path):
    """First-run Reader round 4, 7: a newer version's preference does not decide the advice."""
    rel, _box = staged(release, tmp_path)
    base = "Library/Preferences/Adobe/After Effects"
    for name, on27, on271 in (("off", "0", "1"), ("on", "1", "0")):
        home = ready_home(tmp_path / name)
        (home / base / "27.1").mkdir()
        (home / base / "27.0" / "Adobe After Effects 27.0 Prefs.txt").write_text('\t"Pref_SCRIPTING_FILE_NETWORK_SECURITY" = "%s"\n' % on27)
        (home / base / "27.1" / "Adobe After Effects 27.1 Prefs.txt").write_text('\t"Pref_SCRIPTING_FILE_NETWORK_SECURITY" = "%s"\n' % on271)
        r = run(rel / INSTALL.name, home, "--yes")
        assert r.returncode == 0, r.stderr
        lines = r.stdout.splitlines()
        assert ("Start After Effects, then open Window > Extensions > Scenario." in lines) == (name == "on"), r.stdout
        assert any(l.startswith("1. Start After Effects.") for l in lines) == (name == "off"), r.stdout


def test_the_uninstallers_first_list_names_each_client_entry_in_words_and_the_backup_only_for_edited_files(tmp_path):
    """First-run Reader round 4, 9."""
    home = tmp_path / "home"
    app = home / DATA / "app"
    app.mkdir(parents=True)
    (app / "clients-installed.txt").write_text("claude_code local\nclaude_code hosted\ncodex local\ncodex hosted\ncursor local\ncursor hosted\nclaude_desktop local\n")
    script, _asked = no_keychain(tmp_path)
    r = run(script, home, stdin="\n")
    assert r.returncode == 1 and "Nothing was removed." in r.stderr
    listed = [l for l in r.stdout.splitlines() if l.startswith("  a client entry")]
    assert listed == [
        "  a client entry   Claude Code: this plugin's entry",
        "  a client entry   Claude Code: hosted Scenario MCP",
        "  a client entry   Codex: this plugin's entry",
        "  a client entry   Codex: hosted Scenario MCP",
        "  a client entry   Cursor: this plugin's entry (after a dated backup of its file)",
        "  a client entry   Cursor: hosted Scenario MCP (after a dated backup of its file)",
        "  a client entry   Claude Desktop: this plugin's entry (after a dated backup of its file)",
    ], r.stdout
    assert "claude_code" not in r.stdout and "claude_desktop" not in r.stdout
    assert (app / "clients-installed.txt").exists()


def test_the_claude_desktop_notes_are_printed_only_when_its_file_was_changed(release, tmp_path):
    """First-run Reader round 4, 11."""
    rel, _box = staged(release, tmp_path)
    notes = ("  Claude Desktop: Needs a tool that can save files", "  Claude Desktop takes a hosted server as a custom connector")
    home = ready_home(tmp_path / "absent")
    r = run(rel / INSTALL.name, home, "--yes", "--clients", "claude_desktop", "--hosted")
    assert r.returncode == 0, r.stderr
    assert "  Claude Desktop: nothing was changed." in r.stdout
    assert not [l for l in r.stdout.splitlines() if l.startswith(notes)], r.stdout
    home = ready_home(tmp_path / "present")
    (home / "Library/Application Support/Claude").mkdir()
    r = run(rel / INSTALL.name, home, "--yes", "--clients", "claude_desktop", "--hosted")
    assert r.returncode == 0, r.stderr
    assert len([l for l in r.stdout.splitlines() if l.startswith(notes)]) == 2, r.stdout


def test_the_uninstallers_job_folder_question_names_what_it_removes(tmp_path):
    """Product and UX round 4, 6 (uninstaller part): no "and its neighbours"."""
    home = tmp_path / "home"
    data = home / DATA
    (data / "work").mkdir(parents=True)
    script, _asked = no_keychain(tmp_path)
    r = run(script, home, stdin="y\n\n\n\n\n")
    assert r.returncode == 0, r.stderr
    assert "neighbours" not in r.stdout
    assert ("Remove the job folders, with the frames and sheets the tools captured (in %s: the folders inbox, running, outbox, done, failed, "
            "work and clients, and the file status.json)? [y/N] " % data) in r.stdout, r.stdout
    assert (data / "work").is_dir()


UNSIGNED_BEFORE = "The panel of this build is not signed: After Effects shows it only when CEP debug mode is on."
UNSIGNED_AFTER = ("This build's panel is not signed: it does not appear in Window > Extensions unless CEP debug mode is on, which lets every unsigned "
                  "extension load in every Adobe application that uses that CEP version. Without the panel, agents can read the project but cannot "
                  "change it: the switch that allows it is in the panel.")


def test_an_unsigned_panel_is_said_before_continue_and_after_the_menu_path(tmp_path):
    """First-run Reader round 4, 1; Product and UX round 4, 2; Security round 4, 4. A release built from a copy of the
    plugin whose panel has no signature."""
    _copy, mod = unsigned_copy(tmp_path / "src")
    out = tmp_path / "unsigned"
    out.mkdir()
    mod.build(str(out))
    assert not (out / "payload" / "panel" / "META-INF").exists()
    rel, _box = staged(out, tmp_path)
    # interactive: the line is in the list printed before "Continue?"
    home = ready_home(tmp_path / "asked")
    r = run(rel / INSTALL.name, home, stdin="\n")
    assert r.returncode == 1 and "Nothing was written." in r.stderr
    lines = r.stdout.splitlines()
    assert UNSIGNED_BEFORE in lines and lines.index(UNSIGNED_BEFORE) < r.stdout.splitlines().index(next(l for l in lines if l.startswith("Continue?"))), r.stdout
    # a full install: in the list, and in the closing lines right after the menu path, preference off and on
    for name, on in (("off", "0"), ("on", "1")):
        home = ready_home(tmp_path / name)
        (home / "Library/Preferences/Adobe/After Effects/27.0/Adobe After Effects 27.0 Prefs.txt").write_text('\t"Pref_SCRIPTING_FILE_NETWORK_SECURITY" = "%s"\n' % on)
        r = run(rel / INSTALL.name, home, "--yes")
        assert r.returncode == 0, r.stderr
        lines = r.stdout.splitlines()
        assert lines.count(UNSIGNED_BEFORE) == 1 and lines.index(UNSIGNED_BEFORE) < lines.index("Installed: %s." % RELEASE)
        menu = [i for i, l in enumerate(lines) if "Window > Extensions > Scenario." in l]
        assert len(menu) == 1 and lines[menu[0] + 1] == UNSIGNED_AFTER, r.stdout


def test_the_installers_unsigned_lines_depend_on_the_panels_signature_file_only():
    """Read as text (a signed release is another session's test): the one condition is payload/panel/META-INF/signatures.xml."""
    body = "\n".join(code_lines(INSTALL))
    assert 'PANEL_SIGNED="0"' in body
    assert 'if [ -f "$PAYLOAD/panel/META-INF/signatures.xml" ] && [ ! -L "$PAYLOAD/panel/META-INF/signatures.xml" ]; then PANEL_SIGNED="1"; fi' in body
    assert body.count("PANEL_SIGNED=") == 2
    for text in (UNSIGNED_BEFORE, UNSIGNED_AFTER):
        assert body.count(text) == 1
        assert re.search(r'if \[ "\$PANEL_SIGNED" != "1" \]; then\n\s+say "%s"' % re.escape(text), body), text


SIGNED_AFTER = ("The panel is signed with a self-signed certificate. After Effects 27.0 on macOS showed it with that signature, with CEP debug "
                'mode off, in the test of 2026-11-26: if Window > Extensions has no Scenario entry on your Mac, see "If the panel does not appear" '
                "in docs/USER_GUIDE.md.")
# the Windows script says the panel was verified on macOS only
SIGNED_AFTER_PS = ("The panel is signed with a self-signed certificate. After Effects 27.0 showed it with that signature, with CEP debug mode off, "
                   "on macOS only, in the test of 2026-11-26; it was never tried on Windows: if Window > Extensions has no Scenario entry, see "
                   '"If the panel does not appear" in docs/USER_GUIDE.md.')


def test_the_installers_signed_line_follows_the_menu_path_and_nothing_is_said_before_continue():
    """Read as text: with PANEL_SIGNED at 1, one line right after the menu path, chosen by the same flag as the unsigned
    line; the list before "Continue?" prints only the unsigned line, under its own condition."""
    sh = "\n".join(code_lines(INSTALL))
    assert re.search(r'say "%s"\n\s*else\n\s+say "%s"\n\s*fi' % (re.escape(UNSIGNED_AFTER), re.escape(SIGNED_AFTER.replace('"', '\\"'))), sh), "the closing branch"
    head = sh[:sh.index('ask "Continue?"')]
    assert "signed with a self-signed certificate" not in head and head.count("PANEL_SIGNED") == 3, "the flag is set, then tested once before Continue?"
    ps = "\n".join(code_lines(PS_INSTALL))
    assert "Test-Path -LiteralPath (Join-Path $Payload 'panel\\META-INF\\signatures.xml') -PathType Leaf" in ps
    for text in (UNSIGNED_BEFORE, UNSIGNED_AFTER, SIGNED_AFTER_PS):
        assert ps.count(text.replace("'", "''")) == 1, text
    assert ps.index(UNSIGNED_BEFORE) < ps.index("Ask 'Continue?'") < ps.index(UNSIGNED_AFTER.replace("'", "''")) and "self-signed" not in ps[:ps.index("Ask 'Continue?'")]


def test_a_hosted_entry_already_in_claude_code_or_codex_is_left_as_it_is(release, tmp_path):
    """QA round 4, 2: `mcp get scenario` succeeds, so no `mcp add` for it."""
    rel, _box = staged(release, tmp_path)
    home = ready_home(tmp_path)
    logs = {n: fake_cli(home, n, {"scenario": "scenario:\n  URL: https://their.own/mcp\n  Headers:\n    Authorization: Bearer theirs"}) for n in ("claude", "codex")}
    r = run(rel / INSTALL.name, home, "--yes", "--clients", "claude_code,codex", "--hosted")
    assert r.returncode == 0, r.stderr
    py = str(home / PY_REL)
    for label in ("Claude Code", "Codex"):
        assert "  %s: a server named scenario is already there. It was left as it is." % label in r.stdout.splitlines()
    assert logs["claude"].read_text().splitlines() == ["mcp get scenario-after-effects",
                                                       "mcp add --scope user --transport stdio scenario-after-effects -- %s -I -m scenario_after_effects" % py,
                                                       "mcp get scenario"]
    assert logs["codex"].read_text().splitlines() == ["mcp get scenario-after-effects", "mcp add scenario-after-effects -- %s -I -m scenario_after_effects" % py,
                                                      "mcp get scenario"]
    assert "sign in" not in r.stdout


def test_the_hosted_entry_in_cursors_file_is_kept_when_the_second_question_is_answered_no(release, tmp_path):
    """QA round 4, 3: interactive no, then --yes without --all."""
    rel, _box = staged(release, tmp_path)
    for name, args, stdin in (("asked", (), "y\n" + "\n" * 10), ("yes", ("--yes",), "")):
        home = ready_home(tmp_path / name)
        (home / ".cursor").mkdir()
        r = run(rel / INSTALL.name, home, "--yes", "--clients", "cursor", "--hosted")
        assert r.returncode == 0, r.stderr
        script, _asked = no_keychain(tmp_path / name)
        r = run(script, home, *args, stdin=stdin)
        assert r.returncode == 0, r.stderr
        assert [l for l in r.stdout.splitlines() if l.endswith("  Cursor: scenario was kept.")], r.stdout   # after the question's prompt when asked
        if name == "asked":
            assert "Cursor: also remove hosted Scenario MCP (scenario) from %s? Other tools of yours may use it. [y/N]" % (home / ".cursor/mcp.json") in r.stdout
        assert json.loads((home / ".cursor/mcp.json").read_text())["mcpServers"] == {"scenario": {"url": "https://mcp.scenario.com/mcp"}}


@pytest.mark.parametrize("shown", ["  URL: https://mcp.scenario.com/mcp?team=x", "  URL: https://mcp.scenario.com/mcp/v2", "  URL: https://mcp.scenario.com",
                                   "  URL: https://evil.example/?https://mcp.scenario.com/mcp", "  Note: was https://mcp.scenario.com/mcp before"])
def test_the_uninstaller_removes_a_hosted_cli_entry_only_when_its_address_line_is_exactly_the_hosted_address(tmp_path, shown):
    """QA round 4, 4: the address line of `mcp get` as a whole line, not a part of it."""
    home = tmp_path / "home"
    app = home / DATA / "app"
    app.mkdir(parents=True)
    (app / "clients-installed.txt").write_text("claude_code hosted\ncodex hosted\n")
    claude = fake_cli(home, "claude", {"scenario": "scenario:\n  Type: http\n" + shown})
    codex = fake_cli(home, "codex", {"scenario": "scenario\n  transport: streamable_http\n  url: https://mcp.scenario.com/mcp"})
    script, _asked = no_keychain(tmp_path)
    r = run(script, home, "--yes", "--all")
    assert r.returncode == 0, r.stderr
    assert "  Claude Code: scenario is not the entry this plugin added, or is gone. Nothing was changed." in r.stdout.splitlines(), r.stdout
    assert claude.read_text().splitlines() == ["mcp get scenario"]
    assert "  Codex: removed scenario." in r.stdout.splitlines()
    assert codex.read_text().splitlines() == ["mcp get scenario", "mcp remove scenario"]


# ---- the Windows scripts: written, never run. These tests read them as text; no line of them is executed here.

PS_INSTALL = PLUGIN / "installer" / "install.ps1"
PS_UNINSTALL = PLUGIN / "installer" / "uninstall.ps1"


def ps_const(text, name):
    m = re.search(r"^\$%s = '([^']*)'(?:  # x-release-please-version)?$" % name, text, re.M)
    assert m, "no constant %s" % name
    return m.group(1)


def sh_const(text, name):
    m = re.search(r'^%s="([^"]*)"(?:  # x-release-please-version)?$' % name, text, re.M)
    assert m, "no constant %s" % name
    return m.group(1)


def test_the_windows_scripts_are_plain_text_with_the_same_constants_as_the_macos_ones():
    sh = INSTALL.read_text(encoding="utf-8")
    for s in (PS_INSTALL, PS_UNINSTALL):
        raw = s.read_bytes()
        assert all(b < 128 for b in raw), "%s is ASCII only (Windows PowerShell 5.1 reads a file without a mark as ANSI)" % s.name
        assert b"\r" not in raw and not raw.startswith(b"\xef\xbb\xbf")
    ps = PS_INSTALL.read_text(encoding="ascii")
    assert ps.count("@PANEL_SHA256@") == 1 and "@PANEL_SHA256@" not in PS_UNINSTALL.read_text(encoding="ascii")
    assert ps.count("@PAYLOAD_LIST_SHA256@") == 1 and sh.count("@PAYLOAD_LIST_SHA256@") == 1
    for mac, win in (("VERSION", "Version"), ("AE_VERSION", "AeVersion"), ("PYTHON_VERSION", "PythonVersion"), ("PANEL_ID", "PanelId"), ("BRIDGE_FILE", "BridgeFile")):
        assert sh_const(sh, mac) == ps_const(ps, win), win
    # uv: the pinned Windows wheel, from the one host, with its checksum (the file was downloaded once on 2026-11-26 and
    # its SHA-256 and the program's name inside were read: evidence/m4/)
    assert ps_const(ps, "UvUrl") == ("https://files.pythonhosted.org/packages/7c/9d/714523188aea3054644d8e69ae8089aac70325a3cee2d3d05509d4f23398/"
                                     "uv-0.13.6-py3-none-win_amd64.whl")
    assert ps_const(ps, "UvSha") == "7c9bc35ccb65932d8dc10a0669f9c805eaa3c9827ce18ecbecb1bd67944b2cdf"
    assert ps_const(ps, "UvEntry") == "uv-0.13.6.data/scripts/uv.exe"
    assert ps_const(ps, "UvVersion") in sh_const(sh, "UV_URL_ARM64")
    assert ps_const(ps, "HostedUrl") == "https://mcp.scenario.com/mcp"


def test_what_the_windows_scripts_never_do():
    for s in (PS_INSTALL, PS_UNINSTALL):
        body = "\n".join(code_lines(s))
        low = body.lower()
        for word in ("runas", "set-executionpolicy", "invoke-expression", "iex ", "playerdebugmode", "new-itemproperty", "set-itemproperty", "reg add", "reg.exe",
                     "stop-process", "taskkill", "schtasks", "new-service", "downloadstring", "-encodedcommand", "start-bitstransfer"):
            assert word not in low, "%s in %s" % (word, s.name)
        assert not re.search(r"remove-item[^\n]*-recurse", low), "a folder is removed by the script's own function, which never follows a link (%s)" % s.name
    ps = "\n".join(code_lines(PS_INSTALL))
    downloads = [l for l in ps.splitlines() if "Invoke-WebRequest" in l or "WebClient" in l or "HttpClient" in l]
    assert len(downloads) == 1 and "-MaximumRedirection 0" in downloads[0] and "$UvUrl" in downloads[0], "one download by the installer itself, with no redirect"
    assert ps.index("Get-FileHash -LiteralPath $whl") < ps.index("ExtractToFile"), "the checksum is read before anything is taken out of the download"
    assert "'-I', '-m', 'scenario_after_effects'" in ps
    assert "UV_SYSTEM_CERTS" in ps and "only-managed" in ps
    un = "\n".join(code_lines(PS_UNINSTALL))
    assert "Invoke-WebRequest" not in un


def test_the_windows_installer_checks_the_whole_payload_against_its_list_before_writing():
    ps = "\n".join(code_lines(PS_INSTALL))
    first_write = ps.index("Own-Dir $ScenarioDir")
    for step in ("Get-FileHash -LiteralPath $List -Algorithm SHA256", "-ne $PayloadListSha256", "Get-ChildItem -LiteralPath $Payload -Recurse -Force)",
                 "holds other files than its list", "-ne $listed[$rel]) { Die $Differs }"):
        assert step in ps and ps.index(step) < first_write, step
    assert ps.index("-ne $PayloadListSha256") < ps.index("Get-FileHash -LiteralPath $p -Algorithm SHA256"), "the list's own hash first"


def test_the_windows_scripts_say_where_a_backup_may_hold_a_key_keep_a_hosted_entry_with_headers_and_say_sign_in_only_where_written():
    ps = "\n".join(code_lines(PS_INSTALL))
    un = "\n".join(code_lines(PS_UNINSTALL))
    for body in (ps, un):
        assert "may hold a key or a token (the file has a headers or env value). Remove it when you no longer need it." in body
        assert "Get-Field $Json 'credentials'" in body
    assert ps.count("Write-BackupNote $Label $r.Json") == 2 and un.count("Write-BackupNote $Label $r.Json") == 2
    assert re.search(r"if \(\$SignIn\.Count -gt 0\) \{\n\s+Say ''\n\s+Say 'Agents spend your Scenario CU", ps)
    assert "(Contains-Text $shown 'header') -or (Contains-Text $shown 'Authorization')" in un
    # the hosted address as a whole line of `mcp get` (QA round 4, 4), after the header rule
    assert un.index("Contains-Text $shown 'header'") < un.index("'^\\s*([A-Za-z_]+:\\s+)?' + [regex]::Escape($HostedUrl) + '\\s*$'")
    assert "Contains-Text $shown $HostedUrl" not in un


def test_the_release_holds_the_windows_installer_with_the_panel_hash(release):
    text = (release / "install.ps1").read_text(encoding="ascii")
    assert "@PANEL_SHA256@" not in text and "@PAYLOAD_LIST_SHA256@" not in text
    assert ps_const(text, "PanelSha256") == (release / "PANEL_SHA256.txt").read_text(encoding="utf-8").split()[0]
    assert (release / "uninstall.ps1").is_file()


def test_the_windows_installer_refuses_a_debug_file_before_writing():
    ps = PS_INSTALL.read_text(encoding="ascii")
    assert ps.index("-Filter '.debug'") < ps.index("Own-Dir $ScenarioDir"), "read as text: the check comes before the first folder is made"


def test_the_windows_scripts_carry_the_round_4_changes_of_the_macos_ones():
    """Read as text, never run: the same rules as the macOS scripts after round 4 of the build review."""
    ps = "\n".join(code_lines(PS_INSTALL))
    un = "\n".join(code_lines(PS_UNINSTALL))
    # the unpackaged copy says so before it looks for the payload's files (First-run 3)
    assert ps.index("This installer was not packaged (no panel hash).") < ps.index("This download is incomplete: payload")
    # a link at a file of app\ stops the install before each write (Security 1)
    for before, write in (("Assert-NoLink $Helper", "-Destination $Helper"), ("Assert-NoLink $idFile", "WriteAllText($idFile"),
                          ("Assert-NoLink (Join-Path $App 'uninstall.ps1')", "-Destination (Join-Path $App 'uninstall.ps1')"),
                          ("Assert-NoLink (Join-Path $App 'VERSION')", "WriteAllText((Join-Path $App 'VERSION')"),
                          ("Assert-NoLink $uvExe", "ExtractToFile($entry, $uvExe"), ("Assert-NoLink $Record", "WriteAllText($Record")):
        assert before in ps and ps.index(before) < ps.index(write), before
    assert "This installer does not write through a link." in ps[ps.index("function Assert-NoLink"):ps.index("function Add-Record")]
    # the exact command for a client whose command is not found (First-run 4)
    assert "To add it later, run in a Command Prompt:" in ps and "The panel has the entry to copy" not in ps
    assert "mcp add --scope user --transport stdio $LocalName -- `\"$Py`\" -I -m scenario_after_effects" in ps
    # the preference of 27.0 only (First-run 7), Claude Desktop's notes only after a change (First-run 11)
    assert "@('pref', '--base', $AeBase, '--version', $AeVersion)" in ps
    assert re.search(r"if \(\$script:FileChanged\) \{\n\s+Say '  Claude Desktop: Needs a tool", ps)
    # the uninstaller: labels, the job folders named, the vault line only after a removal (First-run 6, 9; Product 6)
    assert "a client entry   Claude Code: hosted Scenario MCP" in un and "(after a dated backup of a file it edits)" not in un
    assert "neighbours" not in un and "the folders inbox, running, outbox, done, failed, work and clients, and the file status.json" in un
    assert re.search(r"if \(\$n -gt 0\) \{\n\s+Say '  Removed.'\n\s+\} else \{\n\s+Say \"  The key was not removed: it is still saved", un)
    assert "(Test-ReparsePoint $ScenarioDir) -or (Test-ReparsePoint $Data)" in un


def test_the_windows_scripts_say_a_failed_cli_removal_and_never_go_through_a_linked_adobe_folder():
    """Read as text, never run: the same rules as the macOS scripts for a failed `mcp remove` and a link on the way."""
    ps = "\n".join(code_lines(PS_INSTALL))
    un = "\n".join(code_lines(PS_UNINSTALL))
    # a failed `mcp remove` is said, with the command to run later; "removed" only on exit code 0
    fn = un[un.index("function Remove-CliEntry"):un.index("function Remove-WithCli")]
    assert "(Invoke-Native $Bin $cliArgs).Code -eq 0" in fn and "could not be removed. To remove it later" in fn
    assert "[void](Invoke-Native $bin @('mcp', 'remove'" not in un
    assert un.count("Remove-CliEntry $Client $Label $bin") == 2
    # every folder from the roaming profile down to the bridge and the panel, checked before anything is written
    checked = "foreach ($d in @((Join-Path $AppData 'Adobe'), $AeBase, $AeUser, (Join-Path $AeUser 'Scripts'), $Startup, (Join-Path $AppData 'Adobe\\CEP'), $Cep))"
    assert checked in ps and ps.index(checked) < ps.index("Own-Dir $Data")
    assert "The bridge was left as it is: $bridgeLinked is a link." in un and "The panel was left as it is: $panelLinked is a link." in un
