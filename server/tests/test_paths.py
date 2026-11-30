"""SPEC 2.3 "Local paths only": one test per form, and the link walk. Nothing here opens a file."""
import builtins
import ctypes
import os

import pytest

from scenario_after_effects import paths
from scenario_after_effects.errors import ToolError


def refused(type, fn, *args, **kw):
    with pytest.raises(ToolError) as e:
        fn(*args, **kw)
    assert e.value.type == type, e.value.text()
    assert e.value.fields["outcome"] == "not_started" and e.value.fields["changed"] is False
    return e.value


MAC = dict(kind="mac", mounts=[])


@pytest.mark.parametrize("path", ["/Users/me/a b/\u00e9.png", "/Volumes/Disk/x.png", "/Users/me/50% grey.png", "/System/x.png",
                                  "/Users/me/System/Volumes/x.png", "/homework/x", "/network-drive/x",
                                  "/Users/me/.cache/x.png", "/Users/me/.nofollow/x.png"])
def test_a_local_absolute_path_passes(path):
    assert paths.form(path, **MAC) == path


@pytest.mark.parametrize("path,normal", [("/Users//me/x.png", "/Users/me/x.png"), ("/Users/./me/x.png", "/Users/me/x.png"),
                                         ("/Users/me/", "/Users/me"), ("/", "/")])
def test_the_server_normalises_separators_and_dot_segments(path, normal):
    assert paths.form(path, **MAC) == normal


@pytest.mark.parametrize("path", ["/a/\u0001b", "/a/b\n", "/a/b\x7f", "/a/\x00"])
def test_a_control_character_is_refused(path):
    refused("InvalidParameter", paths.form, path, **MAC)


@pytest.mark.parametrize("path", ["/a/b%2Fc.png", "/a/..%2F..%2Fnet%2Fhost%2Fx.png", "/a/%41.png", "/a/%2e%2e/x"])
def test_a_percent_sequence_is_refused(path):
    refused("InvalidParameter", paths.form, path, **MAC)


@pytest.mark.parametrize("path", ["/Users/../net/host/x.png", "/a/..", "/../x"])
def test_a_dot_dot_segment_is_refused(path):
    refused("InvalidParameter", paths.form, path, **MAC)


@pytest.mark.parametrize("path", ["/Users/me/back\\slash.png", "/a\\..\\..\\net\\host\\x.png"])
def test_a_backslash_is_refused_on_macos(path):
    refused("InvalidParameter", paths.form, path, **MAC)


@pytest.mark.parametrize("path", ["a/b.png", "~/x.png", "C:\\x.png", "", "file:///x", "./x"])
def test_a_relative_path_is_refused(path):
    refused("PathNotAbsolute", paths.form, path, **MAC)


@pytest.mark.parametrize("path", [3, None, "/" + "a" * 1100, "/a/\ud800"])
def test_what_is_not_a_usable_text_is_refused(path):
    refused("InvalidParameter", paths.form, path, **MAC)


@pytest.mark.parametrize("path", ["//host/share/x.png", "\\\\host\\share\\x.png", "\\/host/share/x", "/\\host/share/x", "\\\\?\\C:\\x",
                                  "/net/host/x.png", "/NET/host/x.png", "/Net", "/Network/Servers/x", "/home/x.png", "/HOME/x",
                                  "/System/Volumes/Data/home/key/x.png", "/system/volumes/data/home/x", "/System/Volumes",
                                  "/System//Volumes/./Data/x",
                                  # build review round 1: the root's dot folders reach the same automounts under another name
                                  "/.nofollow/System/Volumes/Data/home/somekey/x.png", "/.NOFOLLOW/net/somehost/share/x.png",
                                  "/.resolve/1/System/Volumes/Data/home/k/x.png", "/.vol/16777234/2/x.png", "/.hidden/x.png", "/.nofollow"])
def test_every_network_form_is_refused_whatever_the_case(path):
    refused("NetworkPath", paths.form, path, **MAC)


def test_a_path_under_an_automount_point_of_the_mount_table_is_refused():
    mounts = ["/Volumes/Auto Share", "/mnt/auto"]
    for path in ["/Volumes/Auto Share", "/Volumes/auto share/x.png", "/mnt/auto/k/x.png", "/MNT/AUTO/x"]:
        refused("NetworkPath", paths.form, path, kind="mac", mounts=mounts)
    for path in ["/Volumes/Auto Share 2/x.png", "/mnt/automatic/x.png", "/Volumes/Disk/x.png"]:
        assert paths.form(path, kind="mac", mounts=mounts) == path


def test_the_mount_table_is_read_live_on_this_mac():
    table = paths.automounts()
    assert isinstance(table, list) and all(p.startswith("/") for p in table)
    assert ctypes.sizeof(paths._Statfs) == 2168


def test_a_mount_table_that_cannot_be_read_refuses_the_path(monkeypatch):
    def broken(*a, **k):
        raise OSError("no libc")
    monkeypatch.setattr(paths.ctypes, "CDLL", broken)
    monkeypatch.setattr(paths.sys, "platform", "darwin")
    refused("Internal", paths.form, "/Users/me/x.png", kind="mac")
    refused("Internal", paths.resolve, "/Users/me/x.png", kind="mac")


def test_windows_forms_written_not_run():
    for ok, normal in [("C:\\Users\\me\\x.png", "C:\\Users\\me\\x.png"), ("D:/work/x.png", "D:\\work\\x.png"),
                       ("C:\\net\\x.png", "C:\\net\\x.png"), ("C:\\a\\\\b\\.\\c", "C:\\a\\b\\c")]:
        assert paths.form(ok, kind="win") == normal
    for bad in ["\\\\host\\share\\x", "//host/share/x", "\\/host/share/x", "/\\host/share/x", "\\\\?\\C:\\x", "\\\\.\\pipe\\x"]:
        refused("NetworkPath", paths.form, bad, kind="win")
    for bad in ["C:\\a\\..\\b", "C:/a/../b", "C:\\a%20b"]:
        refused("InvalidParameter", paths.form, bad, kind="win")
    for bad in ["/x/y", "C:x", "x\\y"]:
        refused("PathNotAbsolute", paths.form, bad, kind="win")


# ---- the link walk (rule 4)
@pytest.fixture
def tree(tmp_path):
    root = os.path.realpath(str(tmp_path))
    os.makedirs(root + "/real/sub")
    open(root + "/real/sub/x.png", "w").close()
    return root


def test_links_are_followed_one_component_at_a_time(tree):
    os.symlink(tree + "/real", tree + "/abs")
    os.symlink("real/sub", tree + "/rel")
    os.symlink("../x.png", tree + "/real/sub/up")           # relative, with a .. inside the target
    open(tree + "/real/x.png", "w").close()
    assert paths.resolve(tree + "/abs/sub/x.png", **MAC) == tree + "/real/sub/x.png"
    assert paths.resolve(tree + "/rel/x.png", **MAC) == tree + "/real/sub/x.png"
    assert paths.resolve(tree + "/real/sub/up", **MAC) == tree + "/real/x.png"
    assert paths.resolve(tree + "/real/new/file.png", **MAC) == tree + "/real/new/file.png"     # what does not exist stays


@pytest.mark.parametrize("target,type", [("/net/host/share", "NetworkPath"), ("/System/Volumes/Data/home", "NetworkPath"),
                                         ("//host/share", "NetworkPath"), ("/home", "NetworkPath"),
                                         ("/.nofollow/System/Volumes/Data/home", "NetworkPath"), ("/.vol/1/2", "NetworkPath"),
                                         ("bad%2Fname", "InvalidParameter"), ("a\\b", "InvalidParameter")])
def test_a_link_target_is_checked_before_it_is_followed(tree, target, type):
    os.symlink(target, tree + "/evil")
    refused(type, paths.resolve, tree + "/evil/key/x.png", **MAC)


def test_nothing_is_looked_up_under_an_automount_point(tree, monkeypatch):
    os.makedirs(tree + "/auto")
    os.symlink(tree + "/auto", tree + "/door")
    seen = []
    real = os.lstat
    monkeypatch.setattr(paths.os, "lstat", lambda p: (seen.append(p), real(p))[1])
    for path in [tree + "/auto/key/x.png", tree + "/door/key/x.png"]:
        refused("NetworkPath", paths.resolve, path, kind="mac", mounts=[tree + "/auto"])
    assert not [p for p in seen if p.startswith(tree + "/auto")], seen


def test_nothing_is_looked_up_under_a_dot_folder_of_the_root(monkeypatch):
    # build review round 1, blocker: /.nofollow/<automount> passed the names and the walk reached the automount
    seen = []
    real = os.lstat
    monkeypatch.setattr(paths.os, "lstat", lambda p: (seen.append(p), real(p))[1])
    for path in ["/.nofollow/System/Volumes/Data/home/somekey/x.png", "/.NOFOLLOW/net/somehost/share/x.png", "/.resolve/x/y.png"]:
        refused("NetworkPath", paths.resolve, path, **MAC)
    assert seen == [], seen


def test_a_folder_on_an_automount_device_is_refused_whatever_its_name(tree, monkeypatch):
    # the spelling rules are a list; the device of each component is not. Here the folder "auto" stands for an automount
    # point reached by a name no rule knows: its device is in the set, so nothing under it is looked up.
    os.makedirs(tree + "/auto/key")
    seen = []
    real = os.lstat

    class Auto:
        st_mode = 0o040555
        st_dev = 0x7000001

    monkeypatch.setattr(paths.os, "lstat", lambda p: (seen.append(p), Auto() if p == tree + "/auto" else real(p))[1])
    refused("NetworkPath", paths.resolve, tree + "/auto/key/x.png", kind="mac", mounts=[], devices={0x7000001})
    assert not [p for p in seen if p.startswith(tree + "/auto/")], seen
    assert paths.resolve(tree + "/real/x.png", kind="mac", mounts=[], devices={0x7000001}) == tree + "/real/x.png"


@pytest.mark.skipif(os.uname().sysname != "Darwin", reason="reads the mount table of macOS")
def test_the_automount_devices_of_this_mac_are_those_lstat_reports():
    table = paths._mount_table()
    for point, dev in table:
        assert (os.lstat(point).st_dev & 0xFFFFFFFF) == dev, point       # lstat of a mount point looks nothing up under it
    assert paths.automount_devices() == {dev for _p, dev in table}


def test_more_than_sixteen_links_are_refused(tree):
    os.symlink(tree + "/loop", tree + "/loop")
    refused("InvalidParameter", paths.resolve, tree + "/loop/x.png", **MAC)
    os.symlink(tree + "/real", tree + "/l0")
    assert paths.resolve("/".join([tree, "l0", "sub", "x.png"]), **MAC).endswith("/real/sub/x.png")


def test_the_rule_opens_no_file(tree, monkeypatch):
    os.symlink(tree + "/real", tree + "/abs")

    def no_open(*a, **k):
        raise AssertionError("open() during the path rule")
    monkeypatch.setattr(builtins, "open", no_open)
    monkeypatch.setattr(paths.os, "stat", no_open)
    assert paths.resolve(tree + "/abs/sub/x.png", **MAC) == tree + "/real/sub/x.png"
    refused("NetworkPath", paths.resolve, "/net/host/x.png", **MAC)


def test_inside():
    assert paths.inside("/a/b/c.png", "/a/b") and paths.inside("/a/b", "/a/b")
    assert not paths.inside("/a/bc/x.png", "/a/b") and not paths.inside("/a", "/a/b")


def test_names_that_fold_to_a_network_form_are_refused_as_the_bridge_refuses_them():
    # check 4c, N4: the same list is in the host suite (kit.test.js)
    from scenario_after_effects.errors import ToolError
    for bad in ["/\u017Fystem/Volumes/Data/home/x", "/Sy\uFB06em/volume\u017F/x", "/networ\u212A/x", "/Networ\u212A"]:
        with pytest.raises(ToolError) as e:
            paths.form(bad, "mac", [])
        assert e.value.type == "NetworkPath", bad
    assert paths.form("/Users/\u00E9mile/\u017Fystem/x.png", "mac", []) == "/Users/\u00E9mile/\u017Fystem/x.png"
