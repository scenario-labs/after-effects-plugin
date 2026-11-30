"""The call model (SPEC 2.3): the 50 s answer, wait_for_call, and one test per way a call ends (catalog.CALL_ENDS).

The bridge is the fake of conftest.py, so everything here is "tested offline". Times are shortened; the rules are the same.
"""
import asyncio
import json
import os

import pytest

from conftest import BridgeError, aio, until
from scenario_after_effects import catalog, mailbox
from scenario_after_effects.errors import ToolError


def one(tool="read_tags", kind="read", args=None, stage="read"):
    """Steps of a call with one job."""
    async def steps(call):
        return await call.host(tool, args or {}, stage, kind=kind)
    return steps


async def failed(eng, call):
    with pytest.raises(ToolError) as e:
        await eng.answer(call)
    return e.value


def values(e):
    return {k: e.fields.get(k) for k in ("started", "outcome", "changed", "pending_job")}


def taken(call):
    """The bridge took the call's job (a call that has written no job yet is running too)."""
    return bool(call.jobs) and call.state == "running"


NOT_STARTED = {"started": False, "outcome": "not_started", "changed": False, "pending_job": None}


# ---- the answer and wait_for_call
@aio
async def test_a_finished_call_answers_its_result_and_keeps_a_record(world):
    b, eng = world.bridge(), world.engine(limits={"read_tags": 5})
    b.handlers["read_tags"] = lambda a, j: {"layers": [], "prompt": "secret words"}
    call = eng.start("read_tags", "pytest", one(args={"scope": "comp"}))
    assert (await eng.answer(call)) == {"layers": [], "prompt": "secret words"}
    rec = world.record(call.id)
    assert rec["state"] == "done" and rec["jobs"] == [call.id] and rec["owner"] == eng.owner and "secret" not in json.dumps(rec)
    job = b.ran[0]
    assert sorted(job) == ["args", "call", "client", "created", "expires", "id", "tool", "v"]
    assert job["id"] == job["call"] == call.id and job["expires"] == call.deadline and job["client"] == "pytest"
    assert world.ls("outbox") == [] and world.ls("inbox") == []


@aio
async def test_a_call_not_finished_answers_still_running_and_goes_on(world):
    b, eng = world.bridge(), world.engine(limits={"read_tags": 5})
    b.delay["read_tags"] = 0.8
    b.handlers["read_tags"] = lambda a, j: {"layers": [1]}
    call = eng.start("read_tags", "pytest", one())
    assert (await eng.answer(call)) == {"still_running": True, "call_id": call.id, "stage": "read"}
    assert world.record(call.id)["state"] == "running"
    v = await eng.wait(call.id, 0.05)
    assert v["state"] == "running" and v["still_running"] is True and v["stage"] == "read" and "result" not in v
    v = await eng.wait(call.id, 3)
    assert v == {"state": "done", "tool": "read_tags", "stage": "read", "still_running": False, "result": {"layers": [1]}}
    assert len(b.ran) == 1


@aio
async def test_states_queued_then_running(world):
    b, eng = world.bridge(), world.engine(limits={"read_tags": 5})
    b.paused = True
    call = eng.start("read_tags", "pytest", one())
    await until(lambda: call.state == "queued")
    assert (await eng.wait(call.id, 0))["state"] == "queued"
    b.paused, b.delay["read_tags"] = False, 0.3
    await until(lambda: taken(call))
    assert world.record(call.id)["state"] == "running"
    assert (await eng.wait(call.id, 3))["state"] == "done"


@aio
async def test_wait_for_call_reads_a_record_of_another_server_only_when_that_server_is_gone(world):
    b, a, other = world.bridge(), world.engine(limits={"read_tags": 5}, owner=7000), world.engine(owner=7001)
    b.delay["read_tags"] = 0.3
    b.handlers["read_tags"] = lambda args, j: {"layers": []}
    call = a.start("read_tags", "pytest", one())
    await until(lambda: taken(call))
    with pytest.raises(ToolError) as e:
        await other.wait(call.id, 0)                    # the owner lives: it alone answers for its call
    assert e.value.type == "JobNotFound" and world.record(call.id)["state"] == "running"
    assert (await a.wait(call.id, 3))["result"] == {"layers": []}
    world.sys.alive.discard(a.owner["pid"])             # that server is gone: its record is read
    v = await other.wait(call.id, 0)
    assert v["state"] == "done" and v["result"] == {"layers": []}
    with pytest.raises(ToolError) as e:
        await other.wait(mailbox.Mailbox.new_id(), 0)
    assert e.value.type == "JobNotFound" and "outcome" not in e.value.fields
    with pytest.raises(ToolError) as e:
        await other.wait("../../etc/passwd", 0)
    assert e.value.type == "InvalidParameter"


# ---- refusals by the bridge
@aio
async def test_a_refusal_by_the_bridge_keeps_its_type_and_not_started(world):
    b, eng = world.bridge(), world.engine(limits={"import_result": 5})

    def refuse(args, job):
        raise BridgeError("SwitchOff", "Ask the person to turn the switch on.")
    b.handlers["import_result"] = refuse
    e = await failed(eng, eng.start("import_result", "pytest", one("import_result", "change", stage="apply")))
    assert e.type == "SwitchOff" and values(e) == NOT_STARTED
    rec = world.record(e.fields["call_id"])
    assert rec["state"] == "failed" and rec["error"]["type"] == "SwitchOff" and rec["error"]["stage"] == "apply"


@aio
async def test_expired_reaches_the_agent_as_timeout_and_badjson_as_internal(world):
    b, eng = world.bridge(), world.engine(limits={"import_result": 5})
    for bridge_type, type in [("Expired", "Timeout"), ("BadJson", "Internal"), ("TooLarge", "Internal"), ("NotAType", "Internal")]:
        def refuse(args, job, t=bridge_type):
            raise BridgeError(t)
        b.handlers["import_result"] = refuse
        e = await failed(eng, eng.start("import_result", "pytest", one("import_result", "change")))
        assert e.type == type and values(e) == NOT_STARTED, bridge_type


@aio
async def test_a_duplicate_id_is_internal_and_not_started(world):
    b, eng = world.bridge(), world.engine(limits={"import_result": 5})
    b.paused = True
    call = eng.start("import_result", "pytest", one("import_result", "change"))
    await until(lambda: world.ls("inbox"))
    os.rename(world.mb.file("inbox", call.id), world.mb.file("failed", call.id, ".duplicate.json"))
    e = await failed(eng, call)
    assert e.type == "Internal" and values(e) == NOT_STARTED


@aio
async def test_a_tool_error_after_its_undo_group_is_rolled_back_or_partial(world):
    b, eng = world.bridge(), world.engine(limits={"import_result": 5})

    def rolled(args, job):
        raise BridgeError("ImportFailed", "After Effects could not import the file.", outcome="rolled_back", changed=False)
    b.handlers["import_result"] = rolled
    e = await failed(eng, eng.start("import_result", "pytest", one("import_result", "change")))
    assert e.type == "ImportFailed" and values(e) == {"started": True, "outcome": "rolled_back", "changed": False, "pending_job": None}

    def partial(args, job):
        raise BridgeError("ImportFailed", "x", outcome="partial", changed=True, stayed=["the item 'a.png' in the project"],
                          undo_name="Scenario agent: Import result")
    b.handlers["import_result"] = partial
    e = await failed(eng, eng.start("import_result", "pytest", one("import_result", "change")))
    assert values(e) == {"started": True, "outcome": "partial", "changed": True, "pending_job": None}
    assert e.fields["stayed"] == ["the item 'a.png' in the project"] and e.fields["undo_name"] == "Scenario agent: Import result"

    def capture(args, job):       # a capture: the flags were put back, the step stays in the history
        raise BridgeError("FrameTimeout", "x", outcome="rolled_back", changed=False, undo_name="Scenario agent: Capture")
    b.handlers["export_frames"] = capture
    e = await failed(eng, eng.start("export_frames", "pytest", one("export_frames", "capture"), limit_s=5))
    assert e.fields["outcome"] == "rolled_back" and e.fields["started"] is False and e.fields["undo_name"] == "Scenario agent: Capture"


# ---- the time limit
@aio
async def test_timeout_with_the_job_withdrawn_from_the_inbox(world):
    b, eng = world.bridge(), world.engine(limits={"import_result": 0.15})
    b.paused = True
    call = eng.start("import_result", "pytest", one("import_result", "change", {"provenance": {"prompt": "secret words"}}))
    e = await failed(eng, call)
    assert e.type == "Timeout" and values(e) == NOT_STARTED
    assert world.ls("inbox") == [] and world.ls("failed") == [call.id + ".withdrawn.json"]
    assert "secret" not in open(world.mb.file("failed", call.id, ".withdrawn.json")).read()
    b.paused = False
    await asyncio.sleep(0.1)
    assert b.ran == [], "a withdrawn job never runs"
    assert world.record(call.id)["pending_job"] is None


@aio
async def test_timeout_while_the_changing_job_runs_is_unknown_and_the_late_result_arrives(world):
    b, eng = world.bridge(), world.engine(limits={"import_result": 0.15})
    b.delay["import_result"] = 0.7
    b.handlers["import_result"] = lambda a, j: {"layer_ids": [7], "prompt": "secret words"}
    b.env_extra["import_result"] = {"outcome": "committed", "changed": True, "undo_name": "Scenario agent: Import result"}
    call = eng.start("import_result", "pytest", one("import_result", "change"))
    e = await failed(eng, call)
    assert e.type == "Timeout" and values(e) == {"started": True, "outcome": "unknown", "changed": None, "pending_job": call.id}
    v = await eng.wait(call.id, 0)
    assert v["state"] == "failed" and v["error"]["type"] == "Timeout" and v["error"]["outcome"] == "unknown" and "late_result" not in v
    await until(lambda: call.late_result is not None)
    v = await eng.wait(call.id, 0)
    assert v["late_result"] == {"ok": True, "result": {"layer_ids": [7]}, "outcome": "committed", "changed": True,
                                "undo_name": "Scenario agent: Import result"}
    assert v["state"] == "failed" and world.ls("outbox") == [] and "secret" not in json.dumps(world.record(call.id))


@aio
async def test_timeout_while_a_probe_or_capture_job_runs_is_not_started_with_a_pending_job(world):
    b, eng = world.bridge(), world.engine(limits={"fit_model": 0.15})
    b.delay["fit_probe"] = 0.6
    call = eng.start("fit_model", "pytest", one("fit_probe", "probe", stage="probe"))
    e = await failed(eng, call)
    assert e.type == "Timeout" and values(e) == {"started": False, "outcome": "not_started", "changed": False, "pending_job": call.id}
    await until(lambda: call.late_result is not None)
    assert call.late_result["ok"] is True


@aio
async def test_a_job_that_could_not_be_withdrawn_never_counts_as_not_started(world):
    """The inbox file is gone and the bridge says nothing for the time given to a refusal: the job counts as running."""
    b, eng = world.bridge(), world.engine(limits={"import_result": 0.15})
    b.paused = True
    call = eng.start("import_result", "pytest", one("import_result", "change"))
    await until(lambda: world.ls("inbox"))
    os.unlink(world.mb.file("inbox", call.id))         # taken by a bridge that has not written anything yet
    e = await failed(eng, call)
    assert e.type == "Timeout" and values(e) == {"started": True, "outcome": "unknown", "changed": None, "pending_job": call.id}


@aio
async def test_a_withdrawal_held_by_the_system_is_tried_again(world, monkeypatch):
    b, eng = world.bridge(), world.engine(limits={"import_result": 0.15})
    b.paused = True
    real, tries = os.rename, []

    def held(src, dst):
        if dst.endswith(".withdrawn.json") and len(tries) < 3:
            tries.append(1)
            raise PermissionError("held during the copy")
        return real(src, dst)
    monkeypatch.setattr(mailbox.os, "rename", held)
    call = eng.start("import_result", "pytest", one("import_result", "change"))
    e = await failed(eng, call)
    assert len(tries) == 3 and e.type == "Timeout" and values(e) == NOT_STARTED and world.ls("inbox") == []


@aio
async def test_a_refusal_that_arrives_after_a_failed_withdrawal_is_the_answer(world, monkeypatch):
    b, eng = world.bridge(), world.engine(limits={"import_result": 0.15}, refusal_wait_s=1.0, held_limit_s=2.0)
    b.paused = True
    real = os.rename

    def held(src, dst):
        if dst.endswith(".withdrawn.json"):
            raise PermissionError("held")               # the withdrawal never succeeds: 'held' while the file is in the inbox
        return real(src, dst)
    monkeypatch.setattr(mailbox.os, "rename", held)
    call = eng.start("import_result", "pytest", one("import_result", "change"))
    await asyncio.sleep(0.2)                            # past the deadline, still queued: the server tries to withdraw
    assert world.ls("inbox") == [call.id + ".json"] and call.error is None
    b.paused = False                                    # the bridge takes it and finds it expired
    e = await failed(eng, call)
    assert e.type == "Timeout" and values(e) == NOT_STARTED
    assert world.ls("outbox") == [] and b.ran == [] and not any(n.endswith(".withdrawn.json") for n in world.ls("failed"))


@aio
async def test_the_deadline_between_two_jobs_writes_no_further_job(world):
    b, eng = world.bridge(), world.engine(limits={"add_environment_light": 0.2})
    b.env_extra["capture_views"] = {"undo_name": "Scenario agent: Capture"}

    async def steps(call):
        await call.host("capture_views", {}, "capture", kind="capture")
        call.step("build_map")
        await asyncio.sleep(0.3)                        # the server's own step runs past the deadline
        return await call.host("add_environment_light", {}, "apply", kind="change")
    call = eng.start("add_environment_light", "pytest", steps)
    e = await failed(eng, call)
    assert e.type == "Timeout" and values(e) == NOT_STARTED and e.fields["undo_name"] == "Scenario agent: Capture"
    assert [j["tool"] for j in b.ran] == ["capture_views"] and world.record(call.id)["changing_written"] is False


# ---- After Effects gone
@aio
async def test_after_effects_gone_during_the_changing_job_is_unknown(world):
    b, eng = world.bridge(), world.engine(limits={"import_result": 5})
    b.delay["import_result"] = 5
    call = eng.start("import_result", "pytest", one("import_result", "change"))
    await until(lambda: taken(call))
    b.die()
    e = await failed(eng, call)
    assert e.type == "JobInterrupted" and values(e) == {"started": True, "outcome": "unknown", "changed": None, "pending_job": call.id}
    assert eng.now() < call.deadline - 3000, "answered without waiting for the limit"


@aio
async def test_after_effects_gone_during_a_probe_is_not_started(world):
    b, eng = world.bridge(), world.engine(limits={"fit_model": 5})
    b.delay["fit_probe"] = 5
    call = eng.start("fit_model", "pytest", one("fit_probe", "probe"))
    await until(lambda: taken(call))
    b.die()
    e = await failed(eng, call)
    assert e.type == "JobInterrupted" and values(e) == dict(NOT_STARTED, pending_job=call.id)


@aio
async def test_a_heartbeat_file_missing_for_a_moment_is_not_after_effects_gone(world):
    # check 4c, N2: the bridge rewrites status.json by remove then rename, so a read can find no file while a job runs
    b, eng = world.bridge(), world.engine(limits={"import_result": 5}, status_missing_checks=40, answer_s=3)
    b.delay["import_result"] = 0.5
    b.env_extra["import_result"] = {"outcome": "committed", "changed": True}
    call = eng.start("import_result", "pytest", one("import_result", "change"))
    await until(lambda: taken(call))
    b.lose_status()
    await asyncio.sleep(0.25)                           # several owner checks find no heartbeat file
    b.no_status = False
    assert (await eng.answer(call)) == {} and call.state == "done"


@aio
async def test_a_heartbeat_file_that_stays_missing_ends_the_wait_and_keeps_the_job(world):
    b, eng = world.bridge(), world.engine(limits={"import_result": 5}, status_missing_checks=3)
    b.delay["import_result"] = 0.6
    b.env_extra["import_result"] = {"outcome": "committed", "changed": True, "undo_name": "Scenario agent: Import result"}
    call = eng.start("import_result", "pytest", one("import_result", "change"))
    await until(lambda: taken(call))
    b.lose_status()
    e = await failed(eng, call)
    assert e.type == "JobInterrupted" and values(e) == {"started": True, "outcome": "unknown", "changed": None, "pending_job": call.id}
    # the reading was wrong: the job ran to its end, and its answer is collected as the late result
    await until(lambda: call.late_result is not None)
    assert call.late_result["ok"] is True and call.late_result["changed"] is True and world.ls("outbox") == []
    assert world.record(call.id)["late_result"]["undo_name"] == "Scenario agent: Import result"


@aio
async def test_no_heartbeat_file_and_no_after_effects_process_is_gone_at_once(world):
    b, eng = world.bridge(), world.engine(limits={"import_result": 5}, status_missing_checks=1000)
    b.delay["import_result"] = 5
    call = eng.start("import_result", "pytest", one("import_result", "change"))
    await until(lambda: taken(call))
    b.lose_status()
    world.sys.after_effects = False
    e = await failed(eng, call)
    assert e.type == "JobInterrupted" and e.fields["pending_job"] == call.id and eng.now() < call.deadline - 3000


@aio
async def test_reaching_after_effects_reads_a_missing_heartbeat_file_again(world):
    world.bridge()
    eng = world.engine()
    real, reads = eng.mb.status, []

    def status():
        reads.append(1)
        return None if len(reads) < 3 else real()
    eng.mb.status = status
    assert (await eng.reach())["pid"] == 4242 and len(reads) == 3
    eng.mb.status = lambda: None
    with pytest.raises(ToolError) as e:
        await eng.reach()
    assert e.value.type == "NotConnected"


@aio
async def test_a_server_fault_after_the_changing_job_answered_says_what_that_job_did(world):
    # check 4c, N3: the change was made; the answer must not say not_started
    b, eng = world.bridge(), world.engine(limits={"import_result": 5, "fit_model": 5})
    b.env_extra["import_result"] = {"outcome": "committed", "changed": True, "undo_name": "Scenario agent: Import result"}

    async def after(call):
        await call.host("import_result", {}, "apply", kind="change")
        raise KeyError("shape")
    e = await failed(eng, eng.start("import_result", "pytest", after))
    assert e.type == "Internal" and values(e) == {"started": True, "outcome": "committed", "changed": True, "pending_job": None}
    assert e.fields["undo_name"] == "Scenario agent: Import result" and "KeyError" in e.message and "shape" not in e.message

    async def between(call):
        await call.host("fit_probe", {}, "probe", kind="probe")
        raise ValueError("measure")
    e = await failed(eng, eng.start("fit_model", "pytest", between))
    assert e.type == "Internal" and values(e) == NOT_STARTED

    b.env_extra["fit_model"] = {"outcome": "partial", "changed": True, "stayed": ["the renderer"]}

    async def partial(call):
        await call.host("fit_probe", {}, "probe", kind="probe")
        await call.host("fit_model", {}, "apply", kind="change")
        raise ValueError("after")
    e = await failed(eng, eng.start("fit_model", "pytest", partial))
    assert values(e) == {"started": True, "outcome": "partial", "changed": True, "pending_job": None}

    # build review round 1 (Security, residual of N3): an error the tool's own step raises after the change says the same
    from scenario_after_effects.errors import refused

    async def refused_after(call):
        await call.host("import_result", {}, "apply", kind="change")
        raise refused("Internal", "The result could not be read.")
    e = await failed(eng, eng.start("import_result", "pytest", refused_after))
    assert e.type == "Internal" and e.fields["outcome"] == "committed" and e.fields["changed"] is True and e.fields["started"] is True
    assert e.fields["undo_name"] == "Scenario agent: Import result" and "was made" in e.message

    async def refused_before(call):
        await call.host("fit_probe", {}, "probe", kind="probe")
        raise refused("EmptyFootprint", "Nothing shows.")
    e = await failed(eng, eng.start("fit_model", "pytest", refused_before))
    assert e.fields["outcome"] == "not_started" and e.fields["changed"] is False and "was made" not in e.message


@aio
async def test_after_effects_gone_while_the_job_is_queued_withdraws_it(world):
    b, eng = world.bridge(), world.engine(limits={"import_result": 5})
    b.paused = True
    call = eng.start("import_result", "pytest", one("import_result", "change"))
    await until(lambda: world.ls("inbox"))
    b.die()
    e = await failed(eng, call)
    assert e.type == "JobInterrupted" and values(e) == NOT_STARTED
    assert world.ls("inbox") == [] and world.ls("failed") == [call.id + ".withdrawn.json"]
    b.paused = False
    b.revive()                                          # the person starts After Effects again before the deadline
    await asyncio.sleep(0.15)
    assert b.ran == [], "a job that was never taken does not run when After Effects comes back"


# ---- cancel
@aio
async def test_a_cancel_withdraws_a_queued_job(world):
    b, eng = world.bridge(), world.engine(limits={"import_result": 5})
    b.paused = True
    call = eng.start("import_result", "pytest", one("import_result", "change"))
    waiter = asyncio.get_running_loop().create_task(eng.answer(call))
    await until(lambda: world.ls("inbox"))
    waiter.cancel()
    await until(lambda: call.state == "failed")
    assert call.error.type == "Cancelled" and values(call.error) == NOT_STARTED and world.ls("inbox") == []
    assert (await eng.wait(call.id, 0))["error"]["type"] == "Cancelled"


@aio
async def test_a_cancel_leaves_a_job_already_taken_to_its_end(world):
    b, eng = world.bridge(), world.engine(limits={"import_result": 5})
    b.delay["import_result"] = 0.5
    b.handlers["import_result"] = lambda a, j: {"layer_ids": [3]}
    b.env_extra["import_result"] = {"outcome": "committed", "changed": True}
    call = eng.start("import_result", "pytest", one("import_result", "change"))
    waiter = asyncio.get_running_loop().create_task(eng.answer(call))
    await until(lambda: taken(call))
    waiter.cancel()
    await until(lambda: call.state == "failed")
    assert call.error.type == "Cancelled" and values(call.error) == {"started": True, "outcome": "unknown", "changed": None, "pending_job": call.id}
    await until(lambda: call.late_result is not None)
    assert call.late_result["result"] == {"layer_ids": [3]} and len(b.ran) == 1


@aio
async def test_cancelling_a_wait_for_call_affects_nothing(world):
    b, eng = world.bridge(), world.engine(limits={"read_tags": 5})
    b.delay["read_tags"] = 0.3
    call = eng.start("read_tags", "pytest", one())
    waiter = asyncio.get_running_loop().create_task(eng.wait(call.id, 5))
    await asyncio.sleep(0.05)
    waiter.cancel()
    assert (await eng.wait(call.id, 3))["state"] == "done" and call.cancelled is False


# ---- the owner of a record (several servers on one mailbox)
@aio
async def test_two_live_servers_and_one_killed(world):
    b = world.bridge()
    killed, live = world.engine(limits={"import_result": 5}, owner=7001), world.engine(owner=7002)
    b.delay["import_result"] = 0.4
    b.handlers["import_result"] = lambda a, j: {"layer_ids": [9]}
    b.env_extra["import_result"] = {"outcome": "committed", "changed": True}
    call = killed.start("import_result", "pytest", one("import_result", "change"))
    await until(lambda: taken(call))
    with pytest.raises(ToolError) as e:
        await live.wait(call.id, 0)
    assert e.value.type == "JobNotFound"                # while the other server runs, its call is its own
    call.task.cancel()                                  # the process ends: its tasks stop, its record stays
    world.sys.alive.discard(7001)
    v = await live.wait(call.id, 0)
    assert v["state"] == "interrupted" and v["error"]["type"] == "CallInterrupted" and v["error"]["outcome"] == "unknown"
    assert v["error"]["changed"] is None and v["error"]["started"] is True and v["error"]["pending_job"] == call.id
    await until(lambda: world.ls("outbox"))
    v = await live.wait(call.id, 0)
    assert v["state"] == "interrupted" and v["late_result"]["result"] == {"layer_ids": [9]} and world.ls("outbox") == []
    assert (await world.engine(owner=7003).wait(call.id, 0))["late_result"]["ok"] is True      # a third server reads the same


@aio
async def test_a_record_of_a_dead_owner_with_no_changing_job_is_not_started(world):
    b, killed, live = world.bridge(), world.engine(limits={"fit_model": 5}, owner=7001), world.engine(owner=7002)
    b.delay["fit_probe"] = 5
    call = killed.start("fit_model", "pytest", one("fit_probe", "probe"))
    await until(lambda: taken(call))
    call.task.cancel()
    world.sys.alive.discard(7001)
    v = await live.wait(call.id, 0)
    assert v["error"]["outcome"] == "not_started" and v["error"]["changed"] is False and v["error"]["started"] is False
    assert "pending_job" not in v["error"]


@aio
async def test_a_process_id_taken_by_another_process_does_not_keep_a_record_alive(world):
    b, killed, live = world.bridge(), world.engine(limits={"read_tags": 5}, owner=7001), world.engine(owner=7002)
    b.delay["read_tags"] = 5
    call = killed.start("read_tags", "pytest", one())
    await until(lambda: taken(call))
    call.task.cancel()
    world.sys.lives[7001] = "another life"              # the number lives, but it is another process
    assert (await live.wait(call.id, 0))["state"] == "interrupted"


@aio
async def test_a_late_result_survives_the_server_that_timed_out(world):
    """Timeout with a pending job, then the server exits (the agent restarts its client): another server takes the result."""
    b = world.bridge()
    first, second = world.engine(limits={"import_result": 0.15}, owner=7001), world.engine(owner=7002)
    b.delay["import_result"] = 0.8
    b.handlers["import_result"] = lambda a, j: {"layer_ids": [5]}
    b.env_extra["import_result"] = {"outcome": "committed", "changed": True}
    call = first.start("import_result", "pytest", one("import_result", "change"))
    e = await failed(first, call)
    assert e.fields["pending_job"] == call.id
    await first.close()                                 # the server process ends before the job answers
    world.sys.alive.discard(7001)
    v = await second.wait(call.id, 0)
    assert v["state"] == "failed" and v["error"]["type"] == "Timeout" and "late_result" not in v
    await until(lambda: world.ls("outbox"))
    v = await second.wait(call.id, 0)
    assert v["state"] == "failed" and v["late_result"]["result"] == {"layer_ids": [5]} and v["late_result"]["outcome"] == "committed"
    assert world.ls("outbox") == [] and world.record(call.id)["state"] == "failed"


@aio
async def test_a_live_owner_keeps_its_own_outbox_files(world):
    b, a, other = world.bridge(), world.engine(limits={"import_result": 0.15}, owner=7001), world.engine(owner=7002)
    b.delay["import_result"] = 5
    call = a.start("import_result", "pytest", one("import_result", "change"))
    await failed(a, call)
    open(world.mb.file("outbox", call.id), "w").write(json.dumps({"id": call.id, "ok": True, "result": {}}))
    for t in list(a.watchers):
        t.cancel()                                      # only to show who takes the file
    await asyncio.sleep(0.02)
    with pytest.raises(ToolError) as e:
        await other.wait(call.id, 0)
    assert e.value.type == "JobNotFound" and world.ls("outbox") == [call.id + ".json"]
    assert "late_result" not in world.record(call.id)


@aio
async def test_the_record_names_the_changing_job_before_the_job_is_written(world, monkeypatch):
    b, eng = world.bridge(), world.engine(limits={"import_result": 5})
    seen, real = [], world.mb.submit

    def submit(job):
        seen.append(world.record(job["call"]))          # what another server reads should this one stop right here
        return real(job)
    monkeypatch.setattr(world.mb, "submit", submit)
    call = eng.start("import_result", "pytest", one("import_result", "change"))
    await eng.answer(call)
    assert seen[0]["changing_written"] is True and seen[0]["jobs"] == [call.id]


@aio
async def test_a_changing_job_that_could_not_be_written_leaves_a_record_that_says_not_started(world, monkeypatch):
    b, eng = world.bridge(), world.engine(limits={"import_result": 5})

    def full(job):
        raise ToolError("DiskFull", outcome="not_started", changed=False, started=False)
    monkeypatch.setattr(world.mb, "submit", full)
    call = eng.start("import_result", "pytest", one("import_result", "change"))
    e = await failed(eng, call)
    assert e.type == "DiskFull" and values(e) == NOT_STARTED
    rec = world.record(call.id)
    assert rec["changing_written"] is False and rec["jobs"] == [] and b.ran == []


@aio
async def test_a_call_whose_late_result_watcher_ended_can_leave_memory_and_is_read_from_its_record(world, monkeypatch):
    from scenario_after_effects import calls
    b, eng = world.bridge(), world.engine(limits={"import_result": 0.15, "read_tags": 5})
    b.delay["import_result"] = 1.0
    b.handlers["import_result"] = lambda a, j: {"layer_ids": [4]}
    call = eng.start("import_result", "pytest", one("import_result", "change"))
    await failed(eng, call)
    monkeypatch.setattr(calls, "KEEP_CALLS", 0)
    await eng.answer(eng.start("read_tags", "pytest", one()))
    assert call.id in eng.calls, "kept while its watcher waits for the late result"
    await until(lambda: call.late_done)
    await eng.answer(eng.start("read_tags", "pytest", one()))
    assert call.id not in eng.calls
    v = await eng.wait(call.id, 0, "pytest")
    assert v["state"] == "failed" and v["late_result"]["result"] == {"layer_ids": [4]}


@aio
async def test_a_slow_process_probe_does_not_hold_other_calls(world):
    import time as clock
    b, eng = world.bridge(), world.engine()

    def slow():
        clock.sleep(0.3)
        return True
    world.sys.ae_running = slow
    ticks = []

    async def tick():
        while True:
            ticks.append(1)
            await asyncio.sleep(0.01)
    t = asyncio.get_running_loop().create_task(tick())
    await eng.reach()
    t.cancel()
    assert len(ticks) >= 10


def test_a_process_probe_that_fails_tells_nothing(monkeypatch):
    from scenario_after_effects import system

    class Done:
        returncode, stdout = 1, b""
    monkeypatch.setattr(system.subprocess, "run", lambda *a, **k: Done())
    assert system._run(["/bin/ps"]) is None
    monkeypatch.setattr(system.sys, "platform", "darwin")
    assert system.System().ae_running() is None         # not False: the bridge's heartbeat decides
    assert system.System().proc_started(os.getpid()) == "pid"

    class Empty:
        returncode, stdout = 0, b""
    monkeypatch.setattr(system.subprocess, "run", lambda *a, **k: Empty())
    assert system._run(["/bin/ps"]) == "" and system.System().ae_running() is False


@aio
async def test_an_owner_whose_start_time_cannot_be_read_is_not_taken_for_gone(world):
    b, killed, live = world.bridge(), world.engine(limits={"read_tags": 5}, owner=7001), world.engine(owner=7002)
    b.delay["read_tags"] = 5
    call = killed.start("read_tags", "pytest", one())
    await until(lambda: taken(call))
    world.sys.lives[7001] = "pid"                       # the process id lives; ps could not say since when
    with pytest.raises(ToolError) as e:
        await live.wait(call.id, 0)
    assert e.value.type == "JobNotFound" and world.record(call.id)["state"] != "interrupted"
    call.task.cancel()


@aio
async def test_an_owner_whose_start_time_could_not_be_read_at_its_start_is_not_taken_for_gone_once_it_can(world):
    world.sys.alive.add(7001)
    world.sys.lives[7001] = "pid"                       # ps failed when this server started: its record says "pid"
    b, killed, live = world.bridge(), world.engine(limits={"read_tags": 5}, owner=7001), world.engine(owner=7002)
    assert killed.owner["started"] == "pid"
    b.delay["read_tags"] = 5
    call = killed.start("read_tags", "pytest", one())
    await until(lambda: taken(call))
    world.sys.lives[7001] = "Mon Nov 30 12:00:00 2026"  # ps works again and gives the real start time of the same process
    with pytest.raises(ToolError) as e:
        await live.wait(call.id, 0)
    assert e.value.type == "JobNotFound" and world.record(call.id)["state"] != "interrupted"
    call.task.cancel()


# ---- the table itself
def test_every_row_of_the_call_ends_table_has_its_fields():
    for row in catalog.CALL_ENDS:
        assert sorted(row) == ["changed", "end", "error", "late_result", "outcome", "pending_job", "started", "state"], row["end"]
    assert len(catalog.CALL_ENDS) == 19
    assert sum("could not put" in row["end"] for row in catalog.CALL_ENDS) == 1, "the NotRestored row"
    assert catalog.CAPTURE_STOP_RESERVE_S == 240 and catalog.CAPTURE_HARD_RESERVE_S == 180
    assert catalog.SHEET_LIMIT_S < catalog.CAPTURE_HARD_RESERVE_S and catalog.GATES_LIMIT_S < catalog.CAPTURE_HARD_RESERVE_S
