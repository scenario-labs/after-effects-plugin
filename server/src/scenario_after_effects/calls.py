"""The call model (SPEC 2.3): a tool call is a short list of steps the server runs in the background.

A call has one id, the id of its first job. It answers within 50 s, with `still_running` when it is not finished, and goes
on meanwhile; `wait_for_call` reads it. Each way a call can end is one row of catalog.CALL_ENDS, and the values set here
(`started`, `outcome`, `changed`, `pending_job`) are the values of that row.

A job the server could not withdraw counts as started, unless the bridge refused it (SPEC 2.1, Withdrawal).
"""
import asyncio
import os
import time

from . import catalog
from .errors import MESSAGES, ToolError, one_line, refused, scrub, scrub_paths
from .mailbox import MAX_RESULT_BYTES, Mailbox, read_json, without_prompts, write_json
from .system import System

FINAL = ("done", "failed", "interrupted")
BRIDGE_ONLY = {"BadJson": "Internal", "TooLarge": "Internal"}     # what only the bridge sees on a job file
KEEP_CALLS = 200
QUEUED_MAX = 2                          # jobs of this server waiting in the inbox at once; a new call is refused past it
STATUS_READS = 4                        # reads of a heartbeat file that is missing, before it counts as absent


class Timing:
    """Waits, in seconds. The suite makes them short; the values here are the ones of the spec."""

    def __init__(self, **changes):
        self.answer_s = float(catalog.CALL_ANSWER_S)
        self.poll_s = 0.1               # how often a waiting call looks for its result
        self.owner_check_s = 2.0        # how often it checks that After Effects still lives
        self.refusal_wait_s = 5.0       # after a withdrawal that failed: time given to a refusal by the bridge
        self.retry_s = 0.2              # between two tries of a withdrawal while the inbox file is still there
        self.held_limit_s = 30.0
        self.stale_s = 6.0              # a heartbeat older than this, while idle: After Effects is held by something
        self.late_poll_s = 1.0
        self.record_poll_s = 0.5
        self.status_retry_s = 0.05              # between two reads of a missing heartbeat file
        self.settle_s = 3.0                     # a file to import younger than this is waited for (the bridge compares times to 2 s)
        self.status_missing_checks = 5          # owner checks in a row with no heartbeat file before After Effects counts as gone
        for k, v in changes.items():
            if not hasattr(self, k):
                raise TypeError(k)
            setattr(self, k, v)


def flat(error):
    """An error as a record keeps it: {type, message} and the fields beside them."""
    out = error.error()
    out.update(error.fields)
    return out


def stays_of(env):
    """What a job's answer says it could not put back, one line each."""
    return [one_line(s, 200) for s in env.get("stayed") or [] if isinstance(s, str)][:32]


def sent_paths(value, out=None, depth=0):
    """Every string of a job's arguments that may be a path: what the call itself sent to After Effects."""
    out = set() if out is None else out
    if depth > 8:
        return out
    if isinstance(value, str):
        out.add(value)
    elif isinstance(value, dict):
        for v in value.values():
            sent_paths(v, out, depth + 1)
    elif isinstance(value, list):
        for v in value[:256]:
            sent_paths(v, out, depth + 1)
    return out


def late_view(env, given=()):
    """A host job's own answer, as late_result gives it. Not a tool's output shape."""
    out = {"ok": env.get("ok") is True}
    if out["ok"]:
        out["result"] = env.get("result")
    else:
        e = env.get("error") if isinstance(env.get("error"), dict) else {}
        out["error"] = {"type": one_line(e.get("type", "Internal"), 40),
                        "message": one_line(scrub_paths(e.get("message", "") if isinstance(e.get("message"), str) else "", given))}
    for k in ("outcome", "changed", "undo_name"):
        out[k] = env.get(k)
    if stays_of(env):
        out["stayed"] = stays_of(env)           # what the job says it could not put back (build review round 3)
    return without_prompts(scrub(out))


def view(rec):
    """What wait_for_call answers from a record."""
    out = {"state": rec.get("state"), "tool": rec.get("tool"), "stage": rec.get("stage"),
           "still_running": rec.get("state") not in FINAL}
    for k in ("result", "error", "late_result"):
        if rec.get(k) is not None:
            out[k] = rec[k]
    return out


class Call:
    def __init__(self, engine, tool, client, limit_s, keeps_record):
        now = engine.now()
        self.engine, self.tool, self.client = engine, tool, client
        self.id = Mailbox.new_id(now)
        self.created, self.deadline = now, now + int(limit_s * 1000)
        self.state, self.stage = "running", None
        self.jobs, self.changing_written, self.pending_job = [], False, None
        self.result = self.error = self.late_result = self.task = self.last = self.changing_answer = None
        self.on_late = None             # called once with the late answer of the pending job (None when none came in a day)
        self.late_done = False          # the watcher of the pending job ended (its answer kept, or a day without one)
        self.cancelled = False
        self.undo_left = None           # the name of a capture step this call left on top of Edit > Undo
        self.stayed = []                # what the jobs before the changing one could not put back, in the order they said it
        self.given = set()              # the strings the call sent in its jobs: the only paths a host message may show
        self.keeps_record = keeps_record

    # ---- the record
    def record(self):
        r = {"v": 1, "call_id": self.id, "tool": self.tool, "client": self.client, "state": self.state, "stage": self.stage,
             "created": self.created, "deadline": self.deadline, "jobs": list(self.jobs),
             "changing_written": self.changing_written, "pending_job": self.pending_job, "owner": self.engine.owner,
             "server": catalog.VERSION, "updated": self.engine.now()}
        if self.result is not None:
            r["result"] = without_prompts(self.result)
        if self.error is not None:
            r["error"] = flat(self.error)
        if self.late_result is not None:
            r["late_result"] = self.late_result
        return r

    def folder(self):
        return self.engine.mb.work(self.id)

    def save(self, strict=False):
        if not self.keeps_record:
            return
        try:
            os.makedirs(self.folder(), mode=0o700, exist_ok=True)
            write_json(os.path.join(self.folder(), "call.json"), self.record())
        except (OSError, ToolError):
            if strict:
                raise refused("Internal", "The call record could not be written in the plugin's folder.") from None

    def left_s(self):
        return (self.deadline - self.engine.now()) / 1000.0

    def _set(self, state, stage):
        if (state, stage) != (self.state, self.stage):
            self.state, self.stage = state, stage
            self.save()

    def _stopped(self, type, changing_runs=None, pending=None):
        """The values of a Timeout, a Cancelled or a JobInterrupted. changing_runs: None when no job runs (not started),
        False when a probe, a read or a capture job runs, True when the changing job runs."""
        if changing_runs:
            return ToolError(type, started=True, outcome="unknown", changed=None, pending_job=pending, undo_name=self.undo_left)
        return ToolError(type, started=False, outcome="not_started", changed=False, pending_job=pending, undo_name=self.undo_left)

    # ---- a server step
    def step(self, stage, after_last_job=False):
        """Enter a step the server does itself. Between two jobs a passed deadline, or a cancel, ends the call there; after
        the last job the step decides what it still gives (SPEC 2.3, Time limits)."""
        if self.cancelled:
            raise self._stopped("Cancelled")
        if not after_last_job and self.left_s() <= 0:
            raise self._stopped("Timeout")
        self._set("running", stage)

    # ---- a host job
    async def host(self, tool, args, stage, kind="read", capture_stop=False):
        """Write one job and wait for its answer. kind is read, probe, capture or change; the changing job is the last one.
        Returns the job's result; the whole answer is kept in self.last."""
        eng, mb, t = self.engine, self.engine.mb, self.engine.t
        if self.cancelled:
            raise self._stopped("Cancelled")
        if kind == "change" and self.stayed:
            # an earlier step left something in the project it could not put back: the change is not made on top of it
            raise ToolError("NotRestored", started=False, outcome="partial", changed=True, stayed=list(self.stayed),
                            undo_name=self.undo_left)
        now = eng.now()
        if now >= self.deadline:
            raise self._stopped("Timeout")
        job_id = self.id if not self.jobs else mb.new_id(now)
        job = {"v": catalog.PROTOCOL, "id": job_id, "call": self.id, "tool": tool, "args": args, "client": self.client,
               "created": now, "expires": self.deadline}
        if capture_stop:
            job["stop_at"] = self.deadline - catalog.CAPTURE_STOP_RESERVE_S * 1000
        sent_paths(args, self.given)
        changing = kind == "change"
        self.jobs.append(job_id)
        if changing:
            # the record says the changing job may be written before it is: a server that stops between the two leaves a
            # record that another server reads as outcome unknown with this job pending, never as not_started
            self.changing_written = True
        try:
            if changing:
                self.save(strict=True)
            mb.submit(job)
        except Exception:
            # the job is not in the inbox (submit renames it there last, and raised before): the bridge cannot take it
            self.jobs.pop()
            if changing:
                self.changing_written = False
                self.save()
            raise
        self._set("queued", stage)
        taken = False
        missing = 0
        next_owner = time.monotonic() + t.owner_check_s
        while True:
            env = mb.result(job_id)
            if env is not None:
                mb.remove_result(job_id)
                return self._settle(env, kind)
            if mb.duplicate(job_id):
                raise refused("Internal", "A job with this id already ran; this one was not run.")
            if not taken and not mb.in_inbox(job_id):
                taken = True
                self._set("running", stage)
            if self.cancelled or eng.now() >= self.deadline:
                return await self._stop(job_id, kind, "Cancelled" if self.cancelled else "Timeout")
            if time.monotonic() >= next_owner:
                next_owner = time.monotonic() + t.owner_check_s
                state = eng.owner_state()
                if state is None:
                    # no heartbeat file at this read: gone only when the system says After Effects does not run, or
                    # when the file stays missing (a bridge writes it every 2 s)
                    missing += 1
                    state = False if missing >= t.status_missing_checks or await eng.ae_running() is False else True
                else:
                    missing = 0
                if state is False:
                    return await self._owner_gone(job_id, kind)
            await asyncio.sleep(t.poll_s)

    async def _withdraw(self, job_id):
        end = time.monotonic() + self.engine.t.held_limit_s
        while True:
            w = self.engine.mb.withdraw(job_id)
            if w != "held":
                return w
            if time.monotonic() >= end:
                return "gone"           # still held after the limit: it may run, so it is not counted as withdrawn
            await asyncio.sleep(self.engine.t.retry_s)

    async def _stop(self, job_id, kind, type):
        """The time limit passed, or the client cancelled, while a job was queued or running."""
        mb, t = self.engine.mb, self.engine.t
        if await self._withdraw(job_id) == "withdrawn":
            raise self._stopped(type)
        # The inbox file is gone: the bridge took the job. It counts as running unless the bridge says it refused it.
        end = time.monotonic() + t.refusal_wait_s
        while time.monotonic() < end:
            env = mb.result(job_id)
            if env is not None:
                if type == "Cancelled" and env.get("ok") is True:
                    # the job ran to its end after the cancel: its answer is the late result. What a capture or a probe
                    # says it left (a step of its own, a flag it could not write back) goes into the Cancelled answer too
                    if kind != "change":
                        if isinstance(env.get("undo_name"), str):
                            self.undo_left = one_line(env["undo_name"], 128)
                        self.stayed = (self.stayed + stays_of(env))[:32]
                    break
                mb.remove_result(job_id)
                return self._settle(env, kind)
            if mb.duplicate(job_id):
                raise refused("Internal", "A job with this id already ran; this one was not run.")
            await asyncio.sleep(t.poll_s)
        self.pending_job = job_id
        raise self._stopped(type, changing_runs=kind == "change", pending=job_id)

    async def _owner_gone(self, job_id, kind):
        """After Effects is gone (the owner process named in status.json)."""
        mb = self.engine.mb
        if mb.in_inbox(job_id) and await self._withdraw(job_id) == "withdrawn":
            raise self._stopped("JobInterrupted")       # never taken: it does not run when After Effects comes back
        env = mb.result(job_id)
        if env is not None:
            mb.remove_result(job_id)
            return self._settle(env, kind)
        # The job was taken and has not answered. Its id is kept: should it answer after all, the answer is a late result.
        self.pending_job = job_id
        raise self._stopped("JobInterrupted", changing_runs=kind == "change", pending=job_id)

    def _settle(self, env, kind):
        """A job's answer becomes the step's result, or the call's error."""
        self.last = env
        if kind == "change":
            self.changing_answer = env
        if env.get("ok") is True:
            if isinstance(env.get("undo_name"), str) and kind != "change":
                self.undo_left = one_line(env["undo_name"], 128)
            if kind != "change":
                self.stayed = (self.stayed + stays_of(env))[:32]
            result = env.get("result")
            return result if isinstance(result, dict) else {}
        e = env.get("error") if isinstance(env.get("error"), dict) else {}
        type = e.get("type") if isinstance(e.get("type"), str) else "Internal"
        if type == "Expired":
            raise self._stopped("Timeout")              # the bridge found the deadline passed and ran nothing
        if type in BRIDGE_ONLY or type not in MESSAGES:
            raise refused("Internal", "The bridge inside After Effects refused the job (%s)." % one_line(type, 40))
        outcome = env.get("outcome") if env.get("outcome") in ("rolled_back", "partial", "not_started", "unknown") else "not_started"
        changed = env.get("changed") if env.get("changed") in (True, False, None) else None
        if outcome != "unknown" and changed is None:
            changed = outcome == "partial"
        stayed = (self.stayed + stays_of(env))[:32]
        if kind != "change":
            self.stayed = stayed
        if stayed and outcome in ("not_started", "rolled_back"):
            outcome, changed = "partial", True      # this job left nothing, an earlier step of the call did
        undo = env.get("undo_name") if isinstance(env.get("undo_name"), str) else self.undo_left
        # After Effects' own text can name a file of the project: paths the call did not send are not passed on
        message = scrub_paths(e.get("message"), self.given) if isinstance(e.get("message"), str) else None
        raise ToolError(type, message, outcome=outcome, changed=changed, started=kind == "change" and outcome != "not_started",
                        stayed=stayed or None, undo_name=one_line(undo, 128) if undo else None)


class Engine:
    def __init__(self, mailbox, system=None, timing=None, limits=None):
        self.mb, self.sys, self.t = mailbox, system or System(), timing or Timing()
        self.limits = dict(limits or {})
        self.calls = {}
        self.watchers = set()
        self.owner = {"pid": os.getpid(), "started": self.sys.proc_started(os.getpid())}

    def now(self):
        return self.sys.now_ms()

    def limit_s(self, tool):
        return self.limits.get(tool, catalog.BY_NAME[tool]["time_limit_s"])

    # ---- the checks before a job is written (SPEC 3.1, order of checks)
    def owner_state(self, status=None):
        """True: the bridge's process lives. False: the heartbeat names a process that is gone. None: not known (no
        heartbeat file to read: the bridge rewrites it by remove then rename, so it is missing for a moment at each beat)."""
        status = self.mb.status() if status is None else status
        if not status:
            return None
        pid = status.get("pid")
        if isinstance(pid, int) and not isinstance(pid, bool):
            return self.sys.pid_alive(pid)
        # no process id in the heartbeat (the Windows bridge, written, not run): the heartbeat's age decides
        beat, job = status.get("heartbeat"), status.get("job")
        if isinstance(job, dict) and isinstance(job.get("expires"), (int, float)):
            return self.now() <= job["expires"] + 60000
        return isinstance(beat, (int, float)) and self.now() - beat < 30000

    def owner_alive(self, status=None):
        return self.owner_state(status) is True

    async def ae_running(self):
        """The system's answer, asked on a worker thread: the process list can take seconds (5 s at most), and other calls go
        on meanwhile. A cancel leaves the probe to end by its own time limit, which reaps the child."""
        return await asyncio.to_thread(self.sys.ae_running)

    async def status_settled(self):
        """The heartbeat, read again a few times when the file is missing (it is between its remove and its rename). The
        waits are the event loop's: other calls go on meanwhile."""
        for i in range(STATUS_READS):
            status = self.mb.status()
            if status:
                return status
            if i < STATUS_READS - 1:
                await asyncio.sleep(self.t.status_retry_s)
        return None

    async def reach(self):
        """After Effects reachable: the bridge's heartbeat, or the first refusal that applies of NotRunning,
        ScriptingPrefOff, NotConnected, VersionMismatch, MailboxPermissions."""
        if await self.ae_running() is False:
            raise refused("NotRunning")
        status = await self.status_settled()
        if not status or not self.owner_alive(status):
            if self.sys.scripting_pref() is False:
                raise refused("ScriptingPrefOff")
            raise refused("NotConnected")
        if status.get("v") != catalog.PROTOCOL:
            raise refused("VersionMismatch", "The server speaks protocol %d and the bridge inside After Effects protocol %s "
                          "(bridge version %s). Restart After Effects; if it stays, install the plugin again."
                          % (catalog.PROTOCOL, one_line(status.get("v"), 16), one_line(status.get("version"), 32)))
        self.mb.ensure()
        return status

    def switch_on(self, status, name="agents_may_modify"):
        switches = status.get("switches") if isinstance(status.get("switches"), dict) else {}
        if switches.get(name) is not True:
            raise refused("SwitchOff")

    def running_job(self, status):
        job = status.get("job") if status.get("state") == "running" else None
        return job if isinstance(job, dict) else None

    def busy(self, status):
        """Decided once, before the first job of a call: After Effects is held by a dialog, a render or a modal action
        (idle, with an old heartbeat), or a job is past its deadline. A job within its deadline is waited behind."""
        now, job = self.now(), self.running_job(status)
        queued = sum(1 for c in self.calls.values() if c.state not in FINAL and c.jobs and self.mb.in_inbox(c.jobs[-1]))
        if queued >= QUEUED_MAX:
            raise refused("AfterEffectsBusy", "This server already has %d jobs waiting for After Effects. Wait for them "
                          "(wait_for_call) before starting another call." % queued)
        if job is not None:
            if isinstance(job.get("expires"), (int, float)) and now > job["expires"]:
                raise refused("AfterEffectsBusy")
            return
        beat = status.get("heartbeat")
        if not isinstance(beat, (int, float)) or now - beat > self.t.stale_s * 1000:
            raise refused("AfterEffectsBusy")

    # ---- calls
    def start(self, tool, client, fn, limit_s=None, keeps_record=None):
        """Start the steps of a call in the background. fn(call) is a coroutine that returns the tool's result."""
        limit_s = self.limit_s(tool) if limit_s is None else limit_s
        if keeps_record is None:
            # a tool whose contract lets it answer still_running keeps a record; scenario_status (10 s) keeps none
            keeps_record = catalog.BY_NAME[tool]["time_limit_s"] > catalog.CALL_ANSWER_S
        call = Call(self, tool, client, limit_s, keeps_record)
        self.calls[call.id] = call
        if len(self.calls) > KEEP_CALLS:
            # a call whose pending job is still watched stays; once its watcher ended, its record answers wait_for_call
            for old in [c for c in self.calls.values() if c.state in FINAL and (c.pending_job is None or c.late_done)][:len(self.calls) - KEEP_CALLS]:
                del self.calls[old.id]
        call.task = asyncio.get_running_loop().create_task(self._run(call, fn))
        return call

    async def _run(self, call, fn):
        try:
            call.save(strict=True)
            result = await fn(call)
            call.state, call.result = "done", result
        except ToolError as e:
            self._fail(call, e)
        except asyncio.CancelledError:
            raise                       # the server is stopping: another server marks the record interrupted
        except Exception as e:          # a fault of the server itself: no content of the exception is sent on
            self._fail(call, self._fault(call, type(e).__name__))
        call.save()
        if call.pending_job:
            self._watch(call)

    def _fault(self, call, name):
        """A fault of the server itself. Before the changing job was written nothing changed. After it: what that job
        answered decides, and without its answer the outcome is not known."""
        text = "The server raised an error it did not expect (%s)." % name
        if not call.changing_written:
            return ToolError("Internal", text, outcome="not_started", changed=False, started=False)
        env = call.changing_answer
        if env is None or env.get("ok") is not True:
            return ToolError("Internal", text, outcome="unknown", changed=None, started=True)
        partial = env.get("outcome") == "partial"
        undo = env.get("undo_name") if isinstance(env.get("undo_name"), str) else None
        return ToolError("Internal", text + " The change in After Effects was made; read the project with scenario_status.",
                         outcome="partial" if partial else "committed", changed=True if partial else env.get("changed") is True,
                         started=True, undo_name=one_line(undo, 128) if undo else None)

    def _fail(self, call, error):
        env = call.changing_answer if call.changing_written else None
        if env is not None and env.get("ok") is True and error.fields.get("outcome") in (None, "not_started"):
            # an error a tool's own step raises after the changing job answered (a refusal says not_started by default): the
            # change was made, and the answer says what that job did, as for a fault of the server (_fault)
            partial = env.get("outcome") == "partial"
            undo = env.get("undo_name") if isinstance(env.get("undo_name"), str) else None
            error.fields.update(outcome="partial" if partial else "committed", started=True,
                                changed=True if partial else env.get("changed") is True)
            if undo and not error.fields.get("undo_name"):
                error.fields["undo_name"] = one_line(undo, 128)
            error.message = one_line("%s The change in After Effects was made; read the project with scenario_status." % error.message, 600)
        elif "outcome" not in error.fields:
            error.fields.update(outcome="not_started", changed=False)
        error.with_fields(call_id=call.id, stage=call.stage)
        if call.undo_left and "undo_name" not in error.fields:
            error.fields["undo_name"] = call.undo_left
        if call.stayed and not error.fields.get("stayed"):
            # the call ends without a change, and an earlier step (a capture, a probe) left something it could not put back
            error.fields["stayed"] = list(call.stayed)
            if error.fields.get("outcome") in ("not_started", "rolled_back"):
                error.fields.update(outcome="partial", changed=True)
        call.state, call.error = "failed", error

    async def answer(self, call):
        """The answer of the tool call: the result, the error, or still_running after 50 s. A cancel by the client stops
        the call's next step and leaves a job already taken to its end."""
        try:
            await asyncio.wait({call.task}, timeout=self.t.answer_s)
        except asyncio.CancelledError:
            call.cancelled = True
            raise
        if call.state == "done":
            return call.result
        if call.state == "failed":
            raise call.error
        return {"still_running": True, "call_id": call.id, "stage": call.stage}

    # ---- late results
    def _watch(self, call):
        task = asyncio.get_running_loop().create_task(self._late(call))
        self.watchers.add(task)
        task.add_done_callback(self.watchers.discard)

    async def _late(self, call):
        end = time.monotonic() + 86400
        while time.monotonic() < end:
            env = self.mb.take_late(call.pending_job, call.id)
            if env is not None:
                call.late_result = late_view(env, call.given)
                self._tell_late(call, env)
                call.save()
                call.late_done = True
                return
            await asyncio.sleep(self.t.late_poll_s)
        self._tell_late(call, None)
        call.late_done = True

    @staticmethod
    def _tell_late(call, env):
        """What a tool asked to do once the pending job answered (a file kept for an end that was not known)."""
        hook, call.on_late = call.on_late, None
        if hook is None:
            return
        try:
            extra = hook(env)
        except Exception:
            extra = None
        if isinstance(extra, dict) and isinstance(call.late_result, dict):
            call.late_result.update(extra)

    # ---- wait_for_call
    def read_record(self, call_id):
        return read_json(os.path.join(self.mb.work(call_id), "call.json"), MAX_RESULT_BYTES)

    def _owner_live(self, owner):
        if not isinstance(owner, dict):
            return False
        started = self.sys.proc_started(owner.get("pid"))
        # "pid": the process id lives and its start time could not be read. Not known to be another process: it counts as
        # the owner, so a call of a live server is never taken over on a probe that failed, now or when the owner started
        return started is not None and (owner.get("started") in (None, "pid") or started == "pid" or started == owner.get("started"))

    def adopt(self, call_id, rec):
        """A record read from the folder. When the server that owned it is gone: a call not finished becomes interrupted,
        and a late result still to come is taken over, whatever the record's state (one rename wins)."""
        mine = rec.get("owner") == self.owner
        gone = not mine and not self._owner_live(rec.get("owner"))
        changed = False
        if rec.get("state") not in FINAL and gone:
            written = rec.get("changing_written") is True
            jobs = [j for j in rec.get("jobs") or [] if isinstance(j, str)]
            pending = jobs[-1] if written and jobs else None
            error = ToolError("CallInterrupted", started=written, outcome="unknown" if written else "not_started",
                              changed=None if written else False, pending_job=pending, stage=rec.get("stage"), call_id=call_id)
            rec.update(state="interrupted", error=flat(error), pending_job=pending, updated=self.now())
            changed = True
        if rec.get("state") in FINAL and isinstance(rec.get("pending_job"), str) and rec.get("late_result") is None and (gone or mine):
            env = self.mb.take_late(rec["pending_job"], call_id)
            if env is not None:
                rec["late_result"] = late_view(env)
                changed = True
        if changed:
            try:
                write_json(os.path.join(self.mb.work(call_id), "call.json"), rec)
            except (OSError, ToolError):
                pass        # best effort: the record on disk stays as it was
        return rec

    def _readable(self, rec, client):
        """A record on disk may be read by a server of the same client, and only when the server that wrote it is gone
        (the agent restarted its client). While that server runs it alone answers for the call: two sessions of one
        client say the same name, and each has its own server (client None: any client, for the server's own use)."""
        if client is not None and rec.get("client") != client:
            return False
        return rec.get("owner") == self.owner or not self._owner_live(rec.get("owner"))

    async def wait(self, call_id, timeout_s, client=None):
        """A call's record, for the client that started it. Another client, and another server while the call's own server
        runs, are answered JobNotFound, as for an id that does not exist: the result of a call holds the paths its own
        agent gave."""
        self.mb.work(call_id)                       # refuses an id that is not one
        call = self.calls.get(call_id)
        if call is not None and client is not None and call.client != client:
            raise ToolError("JobNotFound")
        if call is not None:
            if call.state not in FINAL:
                await asyncio.wait({call.task}, timeout=timeout_s)
            return view(call.record())
        end = time.monotonic() + timeout_s
        while True:
            rec = self.read_record(call_id)
            if rec is None or not self._readable(rec, client):
                raise ToolError("JobNotFound")
            rec = self.adopt(call_id, rec)
            left = end - time.monotonic()
            if rec.get("state") in FINAL or left <= 0:
                return view(rec)
            await asyncio.sleep(min(self.t.record_poll_s, left))

    async def close(self):
        for task in list(self.watchers) + [c.task for c in self.calls.values() if c.task and not c.task.done()]:
            task.cancel()
