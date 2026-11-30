"""tools/site_check.py: the check run before the site in site/ is published."""

import importlib.util
import shutil
from pathlib import Path

import pytest

PLUGIN = Path(__file__).resolve().parents[2]
SITE = PLUGIN / "site"

pytestmark = pytest.mark.skipif(not (SITE / "index.html").is_file(), reason="this checkout holds no site/")


def load(site):
    spec = importlib.util.spec_from_file_location("site_check", PLUGIN / "tools" / "site_check.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    mod.SITE = str(site)
    return mod


def pages_only(tmp_path):
    """The page without its media."""
    site = tmp_path / "site"
    site.mkdir(parents=True)
    shutil.copy(SITE / "index.html", site / "index.html")
    return site


def test_the_site_of_this_checkout_passes():
    assert load(SITE).problems(False) == []


def test_the_release_switch_is_off_in_this_checkout():
    found = load(SITE).problems(True)
    assert any('data-released="false"' in line for line in found), found


def test_a_file_a_page_names_must_exist(tmp_path):
    found = load(pages_only(tmp_path)).problems(False)
    assert any(line.endswith("names no file") and "media/films/film-a.mp4" in line for line in found), found[:5]


def test_a_domain_file_and_build_leftovers_are_refused(tmp_path):
    site = pages_only(tmp_path)
    (site / "CNAME").write_text("example.invalid\n")
    (site / "media" / "guide" / "pages" / "_render").mkdir(parents=True)
    found = load(site).problems(False)
    assert "CNAME: not part of a published site" in found
    assert "media/guide/pages/_render: not part of a published site" in found


def test_a_home_folder_path_and_a_long_dash_are_refused(tmp_path):
    site = pages_only(tmp_path)
    page = site / "index.html"
    page.write_text(page.read_text(encoding="utf-8") + "\n<!-- /Users/someone/Desktop " + chr(0x2014) + " -->\n", encoding="utf-8")
    found = load(site).problems(False)
    assert any("home folder path /Users/someone" in line for line in found)
    assert any(line.endswith("long dash") for line in found)


def with_line(site, html):
    page = site / "index.html"
    page.write_text(page.read_text(encoding="utf-8").replace("</body>", html + "\n</body>"), encoding="utf-8")
    return load(site).problems(False)


def test_the_built_handbook_and_the_proxy_paths_are_not_looked_for(tmp_path):
    found = with_line(pages_only(tmp_path), '<a href="handbook/#jobs">J</a><a href="/download/latest">D</a><script src="/handbook/page.js"></script>')
    assert not any("handbook/" in line or "/download/latest" in line for line in found), found[:5]


def test_another_root_relative_path_is_refused(tmp_path):
    found = with_line(pages_only(tmp_path), '<a href="/download/other">D</a>')
    assert any("/download/other points outside the site" in line for line in found), found[:5]


def test_an_empty_link_is_refused(tmp_path):
    found = with_line(pages_only(tmp_path), '<a href="#">Download</a>')
    assert "index.html: a link to # leads nowhere" in found


def test_a_percent_encoded_name_is_decoded(tmp_path):
    site = pages_only(tmp_path)
    (site / "a b+c.txt").write_text("x")
    found = with_line(site, '<a href="a%20b%2Bc.txt">x</a>')
    assert not any("a%20b%2Bc.txt" in line for line in found), found[:5]


def test_a_home_word_inside_an_address_is_not_a_home_folder(tmp_path):
    found = with_line(pages_only(tmp_path), '<a href="https://example.com/home/page">x</a>')
    assert not any("home folder path" in line for line in found), found[:5]
