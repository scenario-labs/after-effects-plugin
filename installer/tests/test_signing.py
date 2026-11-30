"""The panel's signature in a release (tools/package.py, tools/sign_panel.py) and what a download holds.

No test here signs anything: Adobe's ZXPSignCmd, the certificate and its password are never read. A "signed" panel in
these tests carries a signatures.xml written by `fake_signature` below, which has the shape of a real one (a Reference
with a SHA-256 for every file) and no valid signature value. tools/package.py reads that list and nothing else, so the
tests show what the release tool accepts and refuses, and what the installer prints. Whether After Effects accepts a
real signature is a live check, not run.

The one test that starts Adobe's tool is skipped unless the tool is in tools/vendor/ and the sources are signed.
"""

import base64
import hashlib
import importlib.util
import json
import shutil
import sys
import traceback
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_scripts import INSTALL, PANEL, PLUGIN, plugin_copy, ready_home, run, staged  # noqa: E402

pytestmark = pytest.mark.skipif(sys.platform != "darwin", reason="the macOS scripts")

SIGNED_LINE = ('The panel is signed with a self-signed certificate. After Effects 27.0 on macOS showed it with that signature, with CEP debug mode '
               'off, in the test of 2026-11-26: if Window > Extensions has no Scenario entry on your Mac, see "If the panel does not appear" in '
               'docs/USER_GUIDE.md.')
MIMETYPE = "application/vnd.adobe.air-ucf-package+zip"


def unsign(panel):
    for name in ("META-INF", "mimetype"):
        p = Path(panel) / name
        if p.is_dir():
            shutil.rmtree(p)
        elif p.exists():
            p.unlink()


def fake_signature(panel, skip=("test", "build.py")):
    """Writes mimetype and a signatures.xml that lists every packaged file of `panel` with its SHA-256."""
    panel = Path(panel)
    unsign(panel)
    (panel / "mimetype").write_text(MIMETYPE)
    rows = []
    for p in sorted(panel.rglob("*")):
        rel = p.relative_to(panel).as_posix()
        if not p.is_file() or rel.split("/")[0] in skip or p.name == ".DS_Store":
            continue
        digest = base64.b64encode(hashlib.sha256(p.read_bytes()).digest()).decode("ascii")
        rows.append('<Reference URI="%s"><DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/><DigestValue>%s</DigestValue></Reference>' % (rel, digest))
    (panel / "META-INF").mkdir()
    (panel / "META-INF" / "signatures.xml").write_text(
        '<signatures><Signature xmlns="http://www.w3.org/2000/09/xmldsig#" Id="PackageSignature"><SignedInfo>'
        '<Reference URI="#PackageContents"><DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/><DigestValue>AAAA</DigestValue></Reference>'
        '</SignedInfo><SignatureValue>AAAA</SignatureValue><KeyInfo><X509Data><X509Certificate>AAAA</X509Certificate></X509Data></KeyInfo>'
        '<Object><Manifest Id="PackageContents">%s</Manifest></Object></Signature></signatures>\n' % "".join(rows))
    return len(rows)


def packaged(mod, copy, tmp_path):
    """The panel of a copy as a release ships it."""
    out = tmp_path / "packaged-panel"
    mod.copy_tree(str(copy / "panel"), str(out), skip=mod.PANEL_SKIP)
    return out


# ---- what the release tool reads in a signature


def test_a_signature_that_lists_exactly_the_packaged_panel_has_no_problem(tmp_path):
    copy, mod = plugin_copy(tmp_path)
    n = fake_signature(copy / "panel")
    panel = packaged(mod, copy, tmp_path)
    assert n > 20 and mod.signature_problems(str(panel)) == []


@pytest.mark.parametrize("change, said", [
    ("edit", "core/texts.js changed since the panel was signed"),
    ("add", "page/added.js is not in the signature"),
    ("remove", "core/texts.js is in the signature and not in the panel"),
    ("mimetype", "mimetype changed since the panel was signed"),
])
def test_a_file_changed_added_or_removed_after_signing_is_named(tmp_path, change, said):
    copy, mod = plugin_copy(tmp_path)
    fake_signature(copy / "panel")
    panel = packaged(mod, copy, tmp_path)
    if change == "edit":
        with open(panel / "core" / "texts.js", "a") as f:
            f.write("\n")
    elif change == "add":
        (panel / "page" / "added.js").write_text("1;\n")
    elif change == "remove":
        (panel / "core" / "texts.js").unlink()
    else:
        (panel / "mimetype").write_text("text/plain")
    assert mod.signature_problems(str(panel)) == [said]


def test_a_list_with_another_digest_or_a_file_that_is_not_a_signature_is_refused(tmp_path):
    copy, mod = plugin_copy(tmp_path)
    fake_signature(copy / "panel")
    panel = packaged(mod, copy, tmp_path)
    sig = panel / "META-INF" / "signatures.xml"
    good = sig.read_text()
    one = '<Reference URI="mimetype"><DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/>'
    assert one in good
    sig.write_text(good.replace(one, '<Reference URI="mimetype"><DigestMethod Algorithm="http://www.w3.org/2000/09/xmldsig#sha1"/>'))
    assert "mimetype is listed with a digest other than SHA-256" in mod.signature_problems(str(panel))
    for text in ("", "<signatures/>", good.replace("<SignatureValue>", "<Value>"), good.replace("<X509Certificate>", "<Cert>")):
        sig.write_text(text)
        assert mod.signature_problems(str(panel)) == ["META-INF/signatures.xml is not a package signature"]
    sig.write_bytes(b"\xff\xfe\x00")
    assert mod.signature_problems(str(panel)) == ["META-INF/signatures.xml cannot be read"]


# ---- a release built from signed sources


def test_a_signed_panel_is_said_recorded_listed_and_installed_with_its_signature(tmp_path, capsys):
    copy, mod = plugin_copy(tmp_path / "src")
    fake_signature(copy / "panel")
    assert mod.main([]) == 0
    out = capsys.readouterr().out.splitlines()
    assert "package: panel is signed (self-signed certificate); After Effects 27.0 on macOS loaded it with debug mode off (2026-11-26)" in out
    assert not [l for l in out if "not signed" in l]
    release = copy / "dist" / "Scenario for After Effects 0.1.0"
    assert json.loads((release / "RELEASE.json").read_text())["signed"] is True
    listed = [l.split("  ", 1)[1] for l in (release / "SHA256SUMS.txt").read_text().splitlines()]
    assert "payload/panel/META-INF/signatures.xml" in listed and "payload/panel/mimetype" in listed
    assert mod.main(["--check"]) == 0
    # the installer copies the two files with the panel and says what the signature is, with none of the unsigned lines
    rel, _box = staged(release, tmp_path)
    home = ready_home(tmp_path)
    r = run(rel / INSTALL.name, home, "--yes")
    assert r.returncode == 0, r.stderr
    lines = r.stdout.splitlines()
    menu = [i for i, l in enumerate(lines) if "Window > Extensions > Scenario." in l]
    assert len(menu) == 1 and lines[menu[0] + 1] == SIGNED_LINE, r.stdout
    assert lines.count(SIGNED_LINE) == 1 and not [l for l in lines if "not signed" in l], r.stdout
    installed = home / PANEL
    assert (installed / "mimetype").read_text() == MIMETYPE
    assert (installed / "META-INF" / "signatures.xml").read_bytes() == (copy / "panel" / "META-INF" / "signatures.xml").read_bytes()
    assert mod.signature_problems(str(installed)) == []


def test_a_panel_changed_after_signing_stops_the_release_build_and_names_the_file(tmp_path):
    copy, mod = plugin_copy(tmp_path)
    fake_signature(copy / "panel")
    with open(copy / "panel" / "core" / "texts.js", "a") as f:
        f.write("// one more line\n")
    out = tmp_path / "out"
    out.mkdir()
    with pytest.raises(SystemExit) as e:
        mod.build(str(out))
    text = str(e.value)
    assert "the panel's signature does not match the panel (core/texts.js changed since the panel was signed)" in text
    assert "python3 tools/sign_panel.py" in text and "panel/META-INF and panel/mimetype" in text


@pytest.mark.parametrize("left", ["mimetype", "META-INF"])
def test_a_part_of_a_signature_without_its_list_stops_the_release_build(tmp_path, left):
    copy, mod = plugin_copy(tmp_path)
    fake_signature(copy / "panel")
    (copy / "panel" / "META-INF" / "signatures.xml").unlink()
    if left == "mimetype":
        (copy / "panel" / "META-INF").rmdir()
    else:
        (copy / "panel" / "mimetype").unlink()
    out = tmp_path / "out"
    out.mkdir()
    with pytest.raises(SystemExit) as e:
        mod.build(str(out))
    assert "a part of a signature without META-INF/signatures.xml" in str(e.value)


def test_the_panels_tests_and_build_script_are_not_signed_and_do_not_ship(tmp_path):
    copy, mod = plugin_copy(tmp_path)
    fake_signature(copy / "panel")
    sig = (copy / "panel" / "META-INF" / "signatures.xml").read_text()
    assert 'URI="test/' not in sig and 'URI="build.py"' not in sig and 'URI="CSXS/manifest.xml"' in sig
    out = tmp_path / "out"
    out.mkdir()
    assert mod.build(str(out))["signed"] is True
    assert not (out / "payload" / "panel" / "test").exists() and not (out / "payload" / "panel" / "build.py").exists()


# ---- the sources of this build


def test_the_panel_in_the_sources_is_unsigned_or_carries_a_signature_that_lists_exactly_what_ships(tmp_path):
    spec = importlib.util.spec_from_file_location("package", PLUGIN / "tools" / "package.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    panel = tmp_path / "panel"
    mod.copy_tree(str(PLUGIN / "panel"), str(panel), skip=mod.PANEL_SKIP)
    has = [(panel / "META-INF" / "signatures.xml").is_file(), (panel / "mimetype").is_file()]
    assert has in ([True, True], [False, False]), "a part of a signature is in panel/"
    if has[0]:
        assert mod.signature_problems(str(panel)) == []
        assert (panel / "mimetype").read_text() == MIMETYPE
        assert sorted(p.name for p in (panel / "META-INF").iterdir()) == ["signatures.xml"]


def test_adobes_tool_verifies_the_signature_in_the_sources():
    spec = importlib.util.spec_from_file_location("sign_panel", PLUGIN / "tools" / "sign_panel.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    if not Path(mod.TOOL).is_file() or not (PLUGIN / "panel" / "META-INF" / "signatures.xml").is_file():
        pytest.skip("ZXPSignCmd is not in tools/vendor/ or the panel is not signed")
    assert mod.verify() == 0


def test_the_signing_tool_refuses_a_tool_that_is_not_the_pinned_file_and_never_replaces_a_certificate(tmp_path, monkeypatch):
    spec = importlib.util.spec_from_file_location("sign_panel", PLUGIN / "tools" / "sign_panel.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    other = tmp_path / "ZXPSignCmd"
    monkeypatch.setattr(mod, "TOOL", str(other))
    with pytest.raises(SystemExit) as e:
        mod.need_tool()
    assert "is not in tools/vendor/" in str(e.value)
    other.write_text("#!/bin/sh\nexit 0\n")
    with pytest.raises(SystemExit) as e:
        mod.need_tool()
    assert "is not the file this project pinned" in str(e.value)
    # with the pin set to this stand-in, an existing certificate is still never replaced
    monkeypatch.setattr(mod, "TOOL_SHA256", hashlib.sha256(other.read_bytes()).hexdigest())
    signing = tmp_path / "signing"
    signing.mkdir()
    (signing / "panel-selfsigned.p12").write_bytes(b"kept")
    monkeypatch.setattr(mod, "SIGNING", str(signing))
    monkeypatch.setattr(mod, "P12", str(signing / "panel-selfsigned.p12"))
    monkeypatch.setattr(mod, "PASSWORD", str(signing / "password.txt"))
    with pytest.raises(SystemExit) as e:
        mod.new_certificate()
    assert "is never replaced" in str(e.value)
    assert (signing / "panel-selfsigned.p12").read_bytes() == b"kept" and not (signing / "password.txt").exists()


def test_a_signing_step_that_runs_out_of_time_never_shows_the_password(monkeypatch):
    spec = importlib.util.spec_from_file_location("sign_panel", PLUGIN / "tools" / "sign_panel.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    secret = "not-a-real-password-0123456789"

    def slow(cmd, **kw):
        raise mod.subprocess.TimeoutExpired(cmd, kw.get("timeout"))

    monkeypatch.setattr(mod.subprocess, "run", slow)
    with pytest.raises(SystemExit) as e:
        mod.run_tool(["-sign", "tree", "panel.zxp", "cert.p12", secret], hide=secret)
    shown = "".join(traceback.format_exception(e.type, e.value, e.tb))
    assert "did not finish within 300 s" in str(e.value) and secret not in shown


def test_the_certificate_and_the_tool_are_kept_out_of_the_repository():
    assert "tools/vendor/" in (PLUGIN / ".gitignore").read_text().splitlines()
    # the certificate lives in a signing/ folder beside this repository's folder, so it cannot be committed here; where
    # that folder sits inside another repository (the maintainers' project), that one must ignore it
    outer = PLUGIN.parent / ".gitignore"
    if (PLUGIN.parent / "signing").is_dir() and outer.is_file():
        root = outer.read_text().splitlines()
        assert "signing/*.p12" in root and "signing/password.txt" in root
    text = (PLUGIN / "tools" / "sign_panel.py").read_text()
    assert "print(password" not in text and "hide=password" in text


# ---- what a person downloads


def test_a_download_opens_on_its_own_readme_and_holds_no_developer_page_and_no_earlier_document(tmp_path):
    copy, mod = plugin_copy(tmp_path)
    for name in ("LICENSE", "PRIVACY.md", "SECURITY.md", "CHANGELOG.md", "THIRD_PARTY_NOTICES.md", "README.md", "AGENTS.md"):
        shutil.copy(PLUGIN / name, copy / name)
    shutil.copytree(PLUGIN / "docs", copy / "docs")
    (copy / "docs" / "archive" / "versions").mkdir(parents=True, exist_ok=True)
    (copy / "docs" / "archive" / "versions" / "old.md").write_text("an earlier guide\n")
    (copy / "docs" / "spec").mkdir(exist_ok=True)
    (copy / "docs" / "spec" / "SPEC.md").write_text("the working specification\n")
    out = tmp_path / "out"
    out.mkdir()
    mod.build(str(out))
    names = sorted(p.relative_to(out).as_posix() for p in out.rglob("*"))
    assert not [n for n in names if "archive" in n.split("/") or n.startswith("docs/spec")], names
    assert "AGENTS.md" not in names
    readme = (out / "README.md").read_text()
    assert readme == (PLUGIN / "tools" / "release" / "README.md").read_text()
    assert readme != (PLUGIN / "README.md").read_text()
    for heading in ("## Tests", "## Layout", "## State"):
        assert heading not in readme
    for must in ('shasum -a 256 "Scenario for After Effects 0.1.0.zip"', 'bash "Scenario for After Effects 0.1.0/Install Scenario for After Effects.command"',
                 "docs/USER_GUIDE.md", "docs/KNOWN_LIMITATIONS.md"):
        assert must in readme
    for doc in ("docs/USER_GUIDE.md", "docs/KNOWN_LIMITATIONS.md", "docs/CLAIMS.md", "docs/MCP.md", "LICENSE", "PRIVACY.md", "SECURITY.md"):
        assert doc in names
