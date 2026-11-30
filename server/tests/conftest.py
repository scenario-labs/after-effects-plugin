"""Fakes for the server suite: a bridge that follows the mailbox protocol of SPEC 2.1 (it is not After Effects: what it
supports is "tested offline"), and a stand-in for the operating system's answers."""
import asyncio
import functools
import json
import os
import shutil
import time

import pytest


from scenario_after_effects import catalog
from scenario_after_effects.calls import Engine, Timing
from scenario_after_effects.mailbox import Mailbox
from scenario_after_effects.server import AfterEffectsServer
from scenario_after_effects.validate import Validator

FAST = dict(answer_s=0.4, poll_s=0.01, owner_check_s=0.05, refusal_wait_s=0.2, retry_s=0.02, held_limit_s=0.5, late_poll_s=0.02,
            record_poll_s=0.02, settle_s=0)


def aio(fn):
    """Run an async test in its own loop; tasks still alive at the end are cancelled by asyncio.run."""
    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        return asyncio.run(fn(*args, **kwargs))
    return wrapper


class FakeSystem:
    def __init__(self):
        self.alive = {os.getpid()}
        self.after_effects = True       # True, False or None (cannot be told)
        self.pref = None                # the scripting preference as the preferences file says
        self.lives = {}                 # pid -> text naming one life of that process id

    def now_ms(self):
        return int(time.time() * 1000)

    def pid_alive(self, pid):
        return pid in self.alive

    def proc_started(self, pid):
        return self.lives.get(pid, "life-of-%s" % pid) if pid in self.alive else None

    def ae_running(self):
        return self.after_effects

    def scripting_pref(self):
        return self.pref


PROBE_TOOLS = ("fit_probe",)         # the only probe job of the bridge (host/src/70_tools_change.jsx)
# the bridge counts string lengths in UTF-16 units (host/src/25_schema.jsx, `v.length`): validate.Validator counts the same way
HOST_SCHEMAS = {name: Validator(h["inputSchema"]) for name, h in catalog.HOST.items()}
TOKEN = "1795000000000-1"     # the project token the fake bridge answers: every job of a changing call carries it


class BridgeError(Exception):
    def __init__(self, type, message="bridge message", **env):
        self.type, self.message, self.env = type, message, env


class FakeBridge:
    """Takes jobs as the bridge does: copy to running/, status.json naming the job, remove from inbox/, run only when the
    removal succeeded and no withdrawal marker exists."""
    schema_by_default = False

    def __init__(self, mb, system, pid=4242, version=1):
        self.mb, self.sys, self.pid, self.v = mb, system, pid, version
        self.switches = {"agents_may_modify": False, "agents_may_switch_renderer": False, "available": True}
        # the read job a changing call starts with: comp 3 is active, the project was never saved, its token is TOKEN. A job this
        # default answers is listed in `pins`, not in `ran`: `ran` stays what a test asked the bridge to do beyond that read.
        self.first_read = lambda args, job: {"active_comp": {"id": 3, "name": "Main", "focused": True},
                                             "project": {"path": None, "token": TOKEN}}
        self.handlers = {"scenario_status": self.first_read}
        self.delay, self.env_extra, self.pins, self.refused_by_schema = {}, {}, [], []
        self.check_schema = self.schema_by_default      # on in the tool tests (jobs a tool wrote); the engine tests send jobs of their own making
        self.ran, self.paused, self.dead, self.job = [], False, False, None
        self.before_remove = None
        self.no_status = False              # True: the heartbeat file stays missing, as between its remove and its rename
        self.started = system.now_ms()
        system.alive.add(pid)
        for name in ("inbox", "running", "outbox", "done", "failed"):
            os.makedirs(mb.dir(name), exist_ok=True)
        self.beat()
        self.task = asyncio.get_running_loop().create_task(self._loop())

    def _write(self, path, data):
        with open(path + ".tmp", "w", encoding="utf-8") as f:
            json.dump(data, f)
        os.replace(path + ".tmp", path)

    def beat(self, heartbeat=None):
        """As the bridge writes it: ExtendScript cannot rename over a file, so the old one is removed first and the file is
        missing for a moment at every beat."""
        path = os.path.join(self.mb.root, "status.json")
        if self.no_status:
            return
        with open(path + ".tmp", "w", encoding="utf-8") as f:
            json.dump({
                "v": self.v, "version": "0.1.0", "instance": "fake", "pid": self.pid, "started": self.started,
                "heartbeat": self.sys.now_ms() if heartbeat is None else heartbeat, "state": "running" if self.job else "idle",
                "job": self.job, "switches": self.switches, "after_effects_version": "27.0x60", "counts": {}}, f)
        try:
            os.unlink(path)
        except FileNotFoundError:
            pass
        os.rename(path + ".tmp", path)

    def lose_status(self):
        self.no_status = True
        try:
            os.unlink(os.path.join(self.mb.root, "status.json"))
        except FileNotFoundError:
            pass

    def die(self):
        """After Effects stops: no more heartbeat, the process id is gone, files stay where they are."""
        self.dead = True
        self.sys.alive.discard(self.pid)

    def hold(self, age_ms=10000):
        """A dialog, a render or a modal action holds After Effects: the process lives, the heartbeat stops."""
        self.dead = True
        self.beat(self.sys.now_ms() - age_ms)

    def revive(self, pid=4343):
        # the old poller may not have seen `dead` yet: it is stopped first, so one poller alone takes jobs. It is suspended
        # at an await (this runs on the same loop), so the cancel lands there before it can take another job
        if self.task is not None and not self.task.done():
            self.task.cancel()
        self.dead, self.pid, self.job = False, pid, None
        self.sys.alive.add(pid)
        self.task = asyncio.get_running_loop().create_task(self._loop())

    async def _loop(self):
        while not self.dead:
            await self._step()
            await asyncio.sleep(0.01)

    async def _step(self):
        if self.job is None:
            self.beat()
        if self.paused:
            return
        inbox = self.mb.dir("inbox")
        names = sorted(n for n in os.listdir(inbox) if n.endswith(".json"))
        if not names:
            return
        name = names[0]
        id = name[:-5]
        src, run = os.path.join(inbox, name), os.path.join(self.mb.dir("running"), name)
        try:
            shutil.copyfile(src, run)
        except FileNotFoundError:
            return
        self.job = {"id": id, "call": None, "tool": None, "started": self.sys.now_ms(), "expires": None}
        self.beat()
        if self.before_remove:
            self.before_remove(id)
        removed = True
        try:
            os.unlink(src)
        except FileNotFoundError:
            removed = False
        if not removed or os.path.exists(os.path.join(self.mb.dir("failed"), id + ".withdrawn.json")):
            os.unlink(run)
            self.job = None
            self.beat()
            return
        with open(run, encoding="utf-8") as f:
            job = json.load(f)
        now = self.sys.now_ms()
        env = {"v": 1, "id": id, "tool": job["tool"], "ok": False, "outcome": "not_started", "changed": False, "undo_name": None,
               "stayed": [], "started": now, "finished": None}
        if now > job["expires"]:
            env["error"] = {"type": "Expired", "message": "expired"}
        else:
            self.job = {"id": id, "call": job["call"], "tool": job["tool"], "started": now, "expires": job["expires"]}
            self.beat()
            waited, delay = 0.0, self.delay.get(job["tool"], 0)
            while waited < delay:
                await asyncio.sleep(0.01)
                waited += 0.01
                if self.dead:
                    return                      # stopped during the job: it stays in running/, no result
            handler = self.handlers.get(job["tool"], lambda a, j: {})
            (self.pins if handler is self.first_read else self.ran).append(job)
            try:
                # the real bridge checks a job's arguments against the host schema before it runs it (host/src/25_schema.jsx):
                # here too, so a field the server sends and the bridge would refuse fails the test that sends it
                bad = sorted(HOST_SCHEMAS[job["tool"]].iter_errors(job["args"]), key=str) if self.check_schema else []
                if bad:
                    self.refused_by_schema.append((job["tool"], bad[0].message))
                    raise BridgeError("InvalidParameter", "host schema: %s" % bad[0].message[:200])
                result = handler(job["args"], job)
                env.update(ok=True, result=result, outcome=None)
                env.update(self.env_extra.get(job["tool"], {}))
            except BridgeError as e:
                env["error"] = {"type": e.type, "message": e.message}
                env.update(e.env)
            if job["tool"] in PROBE_TOOLS:
                # as the real bridge answers a probe, partial or not: its group is taken back by Undo, so no step of it is
                # left to name (host/src/90_bridge.jsx, takeBack empties what was touched)
                env["undo_name"] = None
        env["finished"] = self.sys.now_ms()
        self._write(os.path.join(self.mb.dir("outbox"), name), env)
        os.unlink(run)
        self.job = None
        self.beat()


class World:
    def __init__(self, tmp_path):
        self.tmp = str(tmp_path)
        self.root = os.path.join(self.tmp, "mailbox")
        self.mb = Mailbox(self.root)
        self.mb.ensure()
        self.sys = FakeSystem()

    def bridge(self, **kw):
        return FakeBridge(self.mb, self.sys, **kw)

    def engine(self, limits=None, owner=None, **timing):
        eng = Engine(self.mb, self.sys, Timing(**dict(FAST, **timing)), limits)
        if owner is not None:
            self.sys.alive.add(owner)
            eng.owner = {"pid": owner, "started": self.sys.proc_started(owner)}
        return eng

    def server(self, engine=None, **kw):
        return AfterEffectsServer(engine=engine or self.engine(**kw))

    def ls(self, folder):
        return sorted(os.listdir(self.mb.dir(folder)))

    def record(self, call_id):
        with open(os.path.join(self.mb.work(call_id), "call.json"), encoding="utf-8") as f:
            return json.load(f)


@pytest.fixture
def world(tmp_path):
    return World(tmp_path)


# A time limit per test (QA round 3, finding 11: a mutant that loops forever hung the suite). The slowest test takes about
# 16 s; 120 s leaves it far under and still ends a hang. SIGALRM interrupts the main thread, even in a loop of plain Python,
# and fails that test alone. faulthandler is the backstop for a hang the signal cannot interrupt (a C call that does not
# return to Python): it prints every thread's stack and ends the run. No plugin: nothing beyond the standard library.
TEST_LIMIT_S = 120


class TimeLimitPassed(Exception):
    pass


@pytest.fixture(autouse=True)
def time_limit(request):
    import faulthandler
    import signal
    import sys
    alarm = hasattr(signal, "SIGALRM")
    if alarm:
        def stop(signum, frame):
            raise TimeLimitPassed("%s ran over %d s" % (request.node.nodeid, TEST_LIMIT_S))
        before = signal.signal(signal.SIGALRM, stop)
        signal.setitimer(signal.ITIMER_REAL, TEST_LIMIT_S)
    faulthandler.dump_traceback_later(TEST_LIMIT_S + 30, exit=True, file=sys.__stderr__)
    try:
        yield
    finally:
        faulthandler.cancel_dump_traceback_later()
        if alarm:
            signal.setitimer(signal.ITIMER_REAL, 0)
            signal.signal(signal.SIGALRM, before)


async def until(cond, timeout=3.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if cond():
            return True
        await asyncio.sleep(0.01)
    raise AssertionError("condition not reached in %.1f s" % timeout)
