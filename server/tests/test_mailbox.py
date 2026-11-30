"""The mailbox transport (SPEC 2.1): folders, job files, withdrawal, results, housekeeping."""
import json
import os
import stat
import time

import pytest

from scenario_after_effects import mailbox
from scenario_after_effects.errors import ToolError
from scenario_after_effects.mailbox import Mailbox


def job(mb, **args):
    id = mb.new_id()
    return {"v": 1, "id": id, "call": id, "tool": "import_result", "args": args, "client": "pytest", "created": 1, "expires": 2}


def test_the_folders_are_private_to_the_account(tmp_path):
    mb = Mailbox(str(tmp_path / "m"))
    mb.ensure()
    assert stat.S_IMODE(os.lstat(mb.root).st_mode) == 0o700
    for name in mailbox.FOLDERS:
        assert stat.S_IMODE(os.lstat(mb.dir(name)).st_mode) == 0o700
    os.chmod(mb.dir("outbox"), 0o755)           # a folder the bridge made takes the default mode: tightened, not refused
    mb.ensure()
    assert stat.S_IMODE(os.lstat(mb.dir("outbox")).st_mode) == 0o700


def test_a_root_open_to_others_or_a_link_is_MailboxPermissions(tmp_path):
    mb = Mailbox(str(tmp_path / "m"))
    mb.ensure()
    os.chmod(mb.root, 0o755)
    with pytest.raises(ToolError) as e:
        mb.ensure()
    assert e.value.type == "MailboxPermissions"
    os.chmod(mb.root, 0o700)
    os.symlink(mb.root, str(tmp_path / "link"))
    with pytest.raises(ToolError) as e:
        Mailbox(str(tmp_path / "link")).ensure()
    assert e.value.type == "MailboxPermissions"
    os.rmdir(mb.dir("inbox"))
    os.symlink(str(tmp_path), mb.dir("inbox"))
    with pytest.raises(ToolError) as e:
        mb.ensure()
    assert e.value.type == "MailboxPermissions"


def test_an_id_is_the_protocol_pattern_and_nothing_else(tmp_path):
    mb = Mailbox(str(tmp_path / "m"))
    assert mailbox.ID.fullmatch(mb.new_id()) and mailbox.ID.fullmatch(mb.new_id(5))
    for bad in ["../x", "1700000000000-0000000a/..", "%2F", "/etc/passwd", "1700000000000-0000000a" * 2, "1700000000000-0000000A", "", None, 3,
                "1700000000000-0000000a\n"]:
        with pytest.raises(ToolError) as e:
            mb.file("outbox", bad)
        assert e.value.type == "InvalidParameter"
    with pytest.raises(ValueError):
        mb.dir("../etc")


def test_a_job_is_written_beside_then_renamed(tmp_path):
    mb = Mailbox(str(tmp_path / "m"))
    mb.ensure()
    j = job(mb, path="/a.png")
    mb.submit(j)
    assert os.listdir(mb.dir("inbox")) == [j["id"] + ".json"]
    path = mb.file("inbox", j["id"])
    assert stat.S_IMODE(os.lstat(path).st_mode) == 0o600
    assert json.load(open(path)) == j
    with pytest.raises(ToolError) as e:
        mb.submit(job(mb, big="x" * (256 * 1024)))
    assert e.value.type == "InvalidParameter"
    with pytest.raises(ToolError) as e:
        mb.submit(job(mb, n=float("inf")))
    assert e.value.type == "InvalidParameter"
    assert os.listdir(mb.dir("inbox")) == [j["id"] + ".json"]


def test_a_withdrawn_job_never_runs_and_keeps_no_argument(tmp_path):
    mb = Mailbox(str(tmp_path / "m"))
    mb.ensure()
    j = job(mb, provenance={"prompt": "secret words", "negativePrompt": "more"}, path="/Users/me/private.png")
    mb.submit(j)
    assert mb.in_inbox(j["id"]) and mb.withdraw(j["id"]) == "withdrawn" and not mb.in_inbox(j["id"])
    text = open(mb.file("failed", j["id"], ".withdrawn.json")).read()
    assert "secret" not in text and "private" not in text and json.loads(text)["tool"] == "import_result"
    assert mb.withdraw(j["id"]) == "gone"


def test_a_withdrawal_that_cannot_rename_says_held_while_the_file_is_there(tmp_path, monkeypatch):
    mb = Mailbox(str(tmp_path / "m"))
    mb.ensure()
    j = job(mb)
    mb.submit(j)

    def locked(src, dst):
        raise PermissionError("held")
    monkeypatch.setattr(mailbox.os, "rename", locked)
    assert mb.withdraw(j["id"]) == "held"
    os.unlink(mb.file("inbox", j["id"]))
    assert mb.withdraw(j["id"]) == "gone"


def test_a_result_is_read_under_a_cap_and_never_through_a_link(tmp_path):
    mb = Mailbox(str(tmp_path / "m"))
    mb.ensure()
    id = mb.new_id()
    assert mb.result(id) is None
    open(mb.file("outbox", id), "w").write(json.dumps({"id": id, "ok": True, "result": {"name": "a\ud800b"}}))
    env = mb.result(id)
    assert env["ok"] is True and env["result"]["name"] == "a�b"       # a lone surrogate is replaced
    mb.remove_result(id)
    assert mb.result(id) is None
    secret = tmp_path / "secret.json"
    secret.write_text(json.dumps({"ok": True, "result": {"k": "v"}}))
    os.symlink(str(secret), mb.file("outbox", id))
    assert mb.result(id)["unreadable"] is True and mb.result(id)["ok"] is False
    mb.remove_result(id)
    open(mb.file("outbox", id), "w").write("{not json")
    assert mb.result(id)["error"]["type"] == "Internal"


def test_a_result_published_between_the_read_and_the_look_is_read_not_called_unreadable(tmp_path, monkeypatch):
    mb = Mailbox(str(tmp_path / "m"))
    mb.ensure()
    id = mb.new_id()
    real, reads = mailbox.read_json, []

    def late(path, cap):
        reads.append(path)
        if len(reads) == 1:
            # the first read finds no file; the bridge renames its result in before the server looks again
            open(path, "w").write(json.dumps({"id": id, "ok": True, "result": {"k": "v"}}))
            return None
        return real(path, cap)
    monkeypatch.setattr(mailbox, "read_json", late)
    env = mb.result(id)
    assert env["ok"] is True and env["result"] == {"k": "v"} and "unreadable" not in env and len(reads) == 2


def test_a_late_result_is_taken_by_one_rename(tmp_path):
    mb = Mailbox(str(tmp_path / "m"))
    mb.ensure()
    call, pending = mb.new_id(), mb.new_id()
    assert mb.take_late(pending, call) is None
    open(mb.file("outbox", pending), "w").write(json.dumps({"id": pending, "ok": True, "result": {}}))
    assert mb.take_late(pending, call)["ok"] is True
    assert not os.path.exists(mb.file("outbox", pending))
    assert mb.take_late(pending, call)["ok"] is True        # a second reader finds the file already taken


def test_housekeeping(tmp_path):
    mb = Mailbox(str(tmp_path / "m"))
    mb.ensure()
    inbox = mb.dir("inbox")
    old, fresh, rejected = [os.path.join(inbox, n) for n in ("a.json.tmp", "b.json.tmp", "rejected-1-1.rejected")]
    for p in (old, fresh, rejected):
        open(p, "w").close()
    os.utime(old, (time.time() - 120, time.time() - 120))
    for i in range(205):
        open(os.path.join(mb.dir("done"), "%013d-0000000a.json" % i), "w").close()
    keep, gone = mb.work(mb.new_id()), mb.work("0000000000001-0000000a")
    for d in (keep, gone):
        os.makedirs(d)
        open(os.path.join(d, "frame_00000.png"), "w").close()
    os.utime(os.path.join(gone, "frame_00000.png"), (1, 1))
    os.utime(gone, (1, 1))
    os.makedirs(os.path.join(mb.dir("work"), "not-an-id"))
    mb.housekeeping()
    assert sorted(os.listdir(inbox)) == ["b.json.tmp"]
    assert "rejected-1-1.rejected" in os.listdir(mb.dir("failed"))
    assert len(os.listdir(mb.dir("done"))) == 200 and "0000000000000-0000000a.json" not in os.listdir(mb.dir("done"))
    assert os.path.isdir(keep) and not os.path.exists(gone) and os.path.isdir(os.path.join(mb.dir("work"), "not-an-id"))


def test_prompts_are_removed_at_any_depth():
    data = {"prompt": "a", "x": [{"negativePrompt": "b", "keep": 1}], "y": {"z": {"negative_prompt": "c", "prompt": "d"}}}
    assert mailbox.without_prompts(data) == {"x": [{"keep": 1}], "y": {"z": {}}}
