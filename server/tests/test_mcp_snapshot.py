"""The shared MCP standard of Scenario plug-ins (scenario-labs/components, policy/mcp.md, MCP-7): the server's instructions and
tools as it sends them over stdio, committed in tests/mcp/tools.json, which CI checks with mcp-check.

The test writes the snapshot when UPDATE_MCP_SNAPSHOT=1 and fails when the committed one differs, so it cannot go stale. The
server runs with HOME set to a temporary folder, as in test_start.py: its mailbox is made there and After Effects is not asked
anything.
"""
import json
import os
import subprocess
import sys
from pathlib import Path

SNAPSHOT = Path(__file__).resolve().parents[2] / "tests" / "mcp" / "tools.json"
REFRESH = "cd server && UPDATE_MCP_SNAPSHOT=1 uv run --locked pytest -q tests/test_mcp_snapshot.py"


def _session(home):
    """initialize and tools/list over stdio, as JSON-RPC lines: the results exactly as the server sends them."""
    p = subprocess.Popen([sys.executable, "-I", "-m", "scenario_after_effects"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                         stderr=subprocess.DEVNULL, env={"HOME": home, "LANG": "en_US.UTF-8", "PATH": "/usr/bin:/bin"}, cwd=home)

    def send(message):
        p.stdin.write((json.dumps(message) + "\n").encode("utf-8"))
        p.stdin.flush()

    def result(request_id):
        for line in p.stdout:
            message = json.loads(line)
            if message.get("id") == request_id:
                assert "error" not in message, message
                return message["result"]
        raise AssertionError("the server closed its output before answering request %d" % request_id)

    try:
        send({"jsonrpc": "2.0", "id": 1, "method": "initialize",
              "params": {"protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": {"name": "mcp-snapshot", "version": "1"}}})
        init = result(1)
        send({"jsonrpc": "2.0", "method": "notifications/initialized"})
        send({"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}})
        listed = result(2)
    finally:
        p.stdin.close()
        try:
            p.wait(30)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait()
    return init, listed


def test_the_committed_snapshot_is_what_the_server_sends(tmp_path):
    home = tmp_path / "home"
    home.mkdir()
    init, listed = _session(str(home))
    assert "nextCursor" not in listed, "one page holds every tool"
    text = json.dumps({"instructions": init["instructions"], "tools": listed["tools"]}, indent=2, ensure_ascii=False) + "\n"
    if os.environ.get("UPDATE_MCP_SNAPSHOT") == "1":
        assert not os.environ.get("CI"), "CI checks the snapshot; it never writes it"
        SNAPSHOT.parent.mkdir(parents=True, exist_ok=True)
        SNAPSHOT.write_text(text, encoding="utf-8")
        return
    assert SNAPSHOT.exists(), "tests/mcp/tools.json is missing: run %s" % REFRESH
    assert SNAPSHOT.read_text(encoding="utf-8") == text, \
        "tests/mcp/tools.json differs from what the server sends: run %s and commit it" % REFRESH
