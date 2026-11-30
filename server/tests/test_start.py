"""How the server starts (SPEC 2.3): isolated mode, the environment allow-list, and one real session over stdio.

The process is started with HOME set to a temporary folder, so its mailbox is made there and nothing is written in the
account's own folders. After Effects is not asked anything.
"""
import asyncio
import json
import os
import stat
import subprocess
import sys

import pytest

from scenario_after_effects import catalog

PY = sys.executable
PLANT = 'open(%r, "w").write("ran")\n'


@pytest.fixture
def home(tmp_path):
    h = tmp_path / "home"
    h.mkdir()
    return str(h)


@pytest.fixture
def hostile(tmp_path):
    """A working folder as an agent may be in: someone else's repository, with files and variables that try to run."""
    folder = tmp_path / "repo"
    folder.mkdir()
    marker = str(tmp_path / "marker.txt")
    for name in ("numpy.py", "mcp.py", "json.py", "scenario_after_effects.py", "sitecustomize.py", "usercustomize.py"):
        (folder / name).write_text(PLANT % marker)
    program = folder / "ffmpeg"
    program.write_text("#!/bin/sh\necho ran > %s\n" % marker)
    program.chmod(0o755)
    return str(folder), marker, str(program)


def env_for(home, folder=None, program=None):
    env = {"HOME": home, "LANG": "en_US.UTF-8", "PATH": (folder + ":" if folder else "") + "/usr/bin:/bin", "SECRET_TOKEN": "do-not-keep"}
    if folder:
        env.update(PYTHONPATH=folder, PYTHONSTARTUP=os.path.join(folder, "numpy.py"), PYTHONHOME="", IMAGEIO_FFMPEG_EXE=program)
        del env["PYTHONHOME"]
    return env


def test_it_refuses_to_start_outside_isolated_mode(home, tmp_path):
    out = subprocess.run([PY, "-m", "scenario_after_effects", "--version"], env={"HOME": home}, cwd=str(tmp_path), capture_output=True, text=True, timeout=60)
    assert out.returncode == 3 and "isolated" in out.stderr and out.stdout == ""
    assert os.listdir(home) == [], "nothing is made before the check"


def test_a_hostile_working_folder_decides_nothing(home, hostile):
    folder, marker, program = hostile
    out = subprocess.run([PY, "-I", "-m", "scenario_after_effects", "--check"], env=env_for(home, folder, program), cwd=folder,
                         capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr
    assert out.stdout.strip() == "ok %s ffmpeg=yes" % catalog.VERSION
    assert not os.path.exists(marker), "a planted module or program ran"


def test_the_check_and_the_version_write_nothing(home, tmp_path):
    for flag in ("--check", "--version"):
        out = subprocess.run([PY, "-I", "-m", "scenario_after_effects", flag], env=env_for(home), cwd=str(tmp_path),
                             capture_output=True, text=True, timeout=120)
        assert out.returncode == 0, out.stderr
        assert os.listdir(home) == [], "%s made %s" % (flag, os.listdir(home))


def test_the_environment_is_replaced_by_an_allow_list(home, hostile):
    folder, marker, program = hostile
    code = ("import scenario_after_effects.__main__ as m, os, json, sys\nm._prepare()\n"
            "from scenario_after_effects import media\n"
            "print(json.dumps({'env': dict(os.environ), 'ffmpeg': media.ffmpeg_path()}))")
    out = subprocess.run([PY, "-I", "-c", code], env=env_for(home, folder, program), cwd=folder, capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr
    data = json.loads(out.stdout)
    tmp = os.path.join(home, "Library", "Application Support", "Scenario", "After Effects", "app", "tmp")
    assert data["env"] == {"HOME": home, "LANG": "en_US.UTF-8", "OPENCV_IO_ENABLE_OPENEXR": "0", "OPENCV_IO_MAX_IMAGE_PIXELS": "67108864",
                           "TMPDIR": tmp}
    assert data["ffmpeg"] != program and "imageio_ffmpeg" in data["ffmpeg"] and os.path.isabs(data["ffmpeg"])
    assert stat.S_IMODE(os.lstat(tmp).st_mode) == 0o700 and not os.path.exists(marker)


def test_one_session_over_stdio(home, hostile):
    """The handshake of the protocol versions up to 2025-11-25: initialize first, then the calls."""
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client
    from mcp.types import Implementation
    folder, marker, program = hostile

    async def session():
        params = StdioServerParameters(command=PY, args=["-I", "-m", "scenario_after_effects"], env=env_for(home, folder, program), cwd=folder)
        async with stdio_client(params) as (read, write):
            async with ClientSession(read, write, client_info=Implementation(name="handshake agent", version="1")) as s:
                init = await s.initialize()
                listed = await s.list_tools()
                status = await s.call_tool("scenario_status", {})
                bad = await s.call_tool("export_frames", {"frames": [1], "times": [0.5]})
                net = await s.call_tool("export_frames", {"out_dir": "/System/Volumes/Data/home/x"})
                gone = await s.call_tool("wait_for_call", {"call_id": "1700000000000-0000000a", "timeout": 0})
                return init, listed, status, bad, net, gone
    init, listed, status, bad, net, gone = asyncio.run(asyncio.wait_for(session(), 90))
    assert init.protocol_version == "2025-11-25"
    assert init.server_info.name == catalog.SERVER_NAME and init.server_info.version == catalog.VERSION
    assert init.instructions == catalog.INSTRUCTIONS
    answers_of_one_session(home, listed, status, bad, net, gone, "handshake agent")
    assert not os.path.exists(marker)


def test_one_session_without_a_handshake_over_stdio(home, hostile):
    """Protocol 2026-07-28: no initialize, the client names itself with each request, and the answers are the same."""
    from mcp import Client, StdioServerParameters
    from mcp.types import Implementation
    folder, marker, program = hostile

    async def session():
        params = StdioServerParameters(command=PY, args=["-I", "-m", "scenario_after_effects"], env=env_for(home, folder, program), cwd=folder)
        async with Client(params, client_info=Implementation(name="envelope agent", version="1")) as c:
            listed = await c.list_tools()
            status = await c.call_tool("scenario_status", {})
            bad = await c.call_tool("export_frames", {"frames": [1], "times": [0.5]})
            net = await c.call_tool("export_frames", {"out_dir": "/System/Volumes/Data/home/x"})
            gone = await c.call_tool("wait_for_call", {"call_id": "1700000000000-0000000a", "timeout": 0})
            return c.protocol_version, c.server_info, c.instructions, listed, status, bad, net, gone
    version, info, instructions, listed, status, bad, net, gone = asyncio.run(asyncio.wait_for(session(), 90))
    assert version == "2026-07-28"
    assert info.name == catalog.SERVER_NAME and info.version == catalog.VERSION and instructions == catalog.INSTRUCTIONS
    answers_of_one_session(home, listed, status, bad, net, gone, "envelope agent")
    assert not os.path.exists(marker)


def answers_of_one_session(home, listed, status, bad, net, gone, client):
    """What a session reads is the same with and without a handshake: the catalog's tools, and each answer in both forms."""
    assert [t.name for t in listed.tools] == [t["name"] for t in catalog.TOOLS]
    by = {t.name: t for t in listed.tools}
    assert by["scenario_status"].annotations.read_only_hint is True and by["import_result"].annotations.destructive_hint is True
    assert by["export_frames"].input_schema == catalog.BY_NAME["export_frames"]["inputSchema"]
    assert by["export_frames"].output_schema == catalog.BY_NAME["export_frames"]["outputSchema"]
    assert by["export_frames"].title == "Export frames"
    assert status.is_error is False and status.structured_content["connected"] is False
    assert status.structured_content["reason"].split(":")[0] in ("NotRunning", "NotConnected", "ScriptingPrefOff")
    assert json.loads(status.content[0].text) == status.structured_content
    assert bad.is_error is True and bad.content[0].text.startswith("InvalidParameter: ") and "\n" not in bad.content[0].text
    assert bad.structured_content == {"error": {"type": "InvalidParameter", "message": bad.content[0].text.split(": ", 1)[1]},
                                      "outcome": "not_started", "changed": False, "started": False}
    assert net.is_error is True and net.structured_content["error"]["type"] == "NetworkPath"
    assert gone.is_error is True and gone.structured_content["error"]["type"] == "JobNotFound"
    root = os.path.join(home, "Library", "Application Support", "Scenario", "After Effects")
    assert stat.S_IMODE(os.lstat(root).st_mode) == 0o700 and os.listdir(os.path.join(root, "inbox")) == []
    assert os.listdir(os.path.join(root, "clients")) == [client + ".json"], "the name the client gave is the one the server notes"
