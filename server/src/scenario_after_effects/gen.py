"""Write shared/catalog.json, docs/MCP.md and the generated lists of shared/errors.json from catalog.py.

catalog.py is the one source of the tool contract. Run from anywhere: `uv run python -m scenario_after_effects.gen`
(add --check to fail when a generated file is out of date).
"""
import json
import sys
from pathlib import Path

from . import catalog

PLUGIN = Path(__file__).resolve().parents[3]          # after-effects-plugin/
MISSION = PLUGIN.parent
CATALOG_JSON = PLUGIN / "shared" / "catalog.json"
ERRORS_JSON = PLUGIN / "shared" / "errors.json"
MCP_MD = PLUGIN / "docs" / "MCP.md"
PACKAGE_ERRORS = Path(__file__).resolve().parent / "errors.json"    # the copy the installed server reads

MAX_TOOLS_LIST = 40000        # characters of tools/list (PS SPEC 7.1)
MAX_DESCRIPTION = 2048        # characters of a description: the shared MCP standard (MCP-3), Claude Code's cut
HINTS = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]     # every tool sets all four (MCP-2)

# Errors only the bridge sees on a job file; the agent gets another type (shared/errors.json says which).
BRIDGE_ONLY = ["Expired", "BadJson"]
# Errors that exist only inside a call record read by wait_for_call.
RECORD_ONLY = ["CallInterrupted", "Cancelled"]

CALL_STATES = [
    ("queued", "A job of the call waits in the inbox and no other step of the call is in progress.", "`still_running` after `timeout`."),
    ("running", "A step is in progress. A call that has written no job yet (its server step comes first) is `running`.", "`still_running`, with `stage`."),
    ("done", "Finished.", "`result`: the tool's final result."),
    ("failed", "Ended with an error.", "`error` with `outcome`, `changed`, `started`; after a `Timeout` or a cancel that left a job running, `pending_job`, then `late_result` once that job's answer has arrived."),
    ("interrupted", "The server process that owned the call is gone; another server marked the record.", "`error` of type `CallInterrupted`, the last `stage`, and `late_result` when the changing job had been written and its answer has arrived."),
]

# state, ledger status, what the panel shows, leaves on
PANEL_STATES = [
    ("Signed out", "", "Sign-in card, with \"Only working with an AI agent? You don't need a key here. Open Settings\". Settings opens.", "Save and test"),
    ("Can't reach After Effects", "", "Main card, preference read as off: \"Scenario can't reach After Effects. In After Effects' own settings (After Effects > Settings > Scripting & Expressions; on Windows, Edit > Preferences > Scripting & Expressions), turn on Allow Scripts to Write Files and Access Network, then restart After Effects.\" Preference on, bridge missing: \"The Scenario script in After Effects is not loaded. Quit and start After Effects again. If this stays, run the installer again, or Copy diagnostics in Settings.\" Generate disabled.", "The bridge answers"),
    ("Signed in, no comp", "", "\"Click a comp to choose where the result goes.\" Generate disabled.", "A comp becomes active"),
    ("Idle", "", "Target card with the mode line, prompt, kind, model. Button: \"Fill in the prompt to see the price\".", "Prompt typed"),
    ("Quoting", "", "Button disabled, `<Action> · …`.", "Quote arrives (Quoted), or a failed price check: a row text with **Retry**, and Idle"),
    ("Quoted", "", "Button `<Action> · N CU`, valid 120 s.", "Click; any change of prompt, model, size, reference or target asks for a new quote"),
    ("Quote expired", "", "A click checks the price again and spends nothing; nothing is sent with an old quote.", "The new quote"),
    ("Confirming", "", "Shown above the Confirm above threshold, for a range counted at its upper bound, and always for a \"from\" price: \"<model>[, <length>]: this costs 150 CU, above your Confirm above setting of 100 CU.\", **Cancel**, `<Action> · 150 CU`. Also shown, whatever the price, when a job with the same request is already running: \"A job with this request is already running. Generate another?\"; a second click on Generate sends nothing, only the card's button pays. If the quote expires while it is open, the click checks the price again and spends nothing.", "Confirm (Submitting) or Cancel (Quoted)"),
    ("Uploading the reference", "`uploading_inputs`", "After the click on `<Action> (upload reference, then price)`: progress, then the price. Nothing paid is sent.", "Awaiting approval, or `not_sent` on Cancel or failure"),
    ("Awaiting approval", "`awaiting_approval`", "The reference is uploaded and priced: button `<Action> · N CU`. Nothing paid is sent until that click.", "Click (Submitting); Cancel or a reopened panel gives `not_sent`"),
    ("Submitting", "`submitting`", "Ledger row written first. Button `<Action> · …`, busy: a second click cannot send a second request. The row in Jobs reads \"Sending...\".", "Job id returned, or 60 s without answer (Unknown)"),
    ("Refused at submit", "`not_sent`", "Scenario refused the paid request (not enough CU, a plan limit, 403, 429 with the wait): the row gives the reason. Nothing was charged.", "Idle"),
    ("Generating", "`queued`, `generating`", "A line under the button follows the job: \"Sent. Queued on Scenario (see Jobs).\", then \"Sent. Generating on Scenario, 40% (see Jobs).\" (no percentage when Scenario gives none). The person can keep working and change selection: the target is held by id.", "Job done, failed or blocked"),
    ("Generation failed", "`failed`, `blocked`", "Under the button, until the next click or a visit to Jobs. A failed job: \"The job failed on Scenario: <reason>.\", then \"Refunded by Scenario\" or \"Charged N CU, no refund on failure\", and \"See Jobs.\". A blocked job: the row's status (\"Scenario blocked this request (content policy).\"), the charge words, and \"See Jobs.\". The row has **Copy error**. The header counts the row until Jobs is opened.", "Idle"),
    ("Downloading", "`succeeded`, `downloading`", "Under the button: \"Sent. Downloading the result (see Jobs).\"; file checks of SPEC 5.5.", "Placing, or Download failed"),
    ("Download failed", "`download_failed`", "\"download stopped\" and **Resume download**; when the result is gone from Scenario: \"The result is no longer on Scenario.\" and **Dismiss**.", "Click"),
    ("Placing", "`ready`, `applying`", "While placing, under the button: \"Sent. Placing the result (see Jobs).\". One kit call, one undo step. \"After Effects is busy. Placing when it is free.\" while the call waits. A row left ready (waiting for Place): \"Ready to place. See Jobs.\"", "Placed, Place failed or Target gone"),
    ("Place failed", "`apply_failed`", "The kit's message (ImportFailed, CommentFull, FieldsChanged). When the kit took its change back, the project is as before and **Place** tries again. When the outcome is partial, part of the change stayed: the row lists it, one \"Left in the project: <what>\" line each; look at it in the project before **Place** tries again.", "Click"),
    ("Placed", "`applied`", "The line under the button goes. \"Last\" line: kind, quoted N, charged M, comp (no model name), and \"Undo: Edit > Undo Scenario: <action>\".", "Idle"),
    ("Project not open", "`ready`", "\"Made for '<project name>', which is not open. Open it to place the result there, or Place here (new layer in the active comp).\"", "Click"),
    ("Target gone", "`ready`", "The project is open and the layer or the comp no longer exists: \"The layer this was made for is gone. Place here (new layer in the active comp).\", or \"The comp this was made for no longer exists in the open project. ...\" when the comp was deleted. Place here is disabled with \"Click a comp first\" while no comp is active.", "Click"),
    ("Unknown", "`uncertain`", "A paid request got no answer. Jobs list: **Check again**, **Link this job** (on a found match), **Mark not sent** (two clicks, once a complete look-up less than 10 minutes old found no exact match). Nothing is resubmitted. A new matching request reads \"A matching request may already be running. Resolve it in Jobs first.\"", "Click: the linked job's status, or `not_sent`"),
    ("Price checks stopped", "", "\"A price check created a job on Scenario. Price checks are stopped until After Effects restarts.\" Generate disabled.", "Restart"),
    ("Offline", "", "The offline row; running jobs keep their status and are read again when the network is back.", "Network back"),
    ("Key refused while open", "", "A 401 never returns the panel to the sign-in card; ledger rows stay. At a price check: \"The price check failed: Scenario did not accept this key and secret. Open Settings, sign out, then paste a valid key and secret.\" with **Open Settings** and no Retry. At a paid request: \"Not sent. Scenario did not accept this key and secret.\", the row is Not sent and nothing is retried. At a job read: the row says \"Scenario refused this key. Sign in again to follow this job.\" and the header counts it.", "Sign out, then Save and test"),
    ("Sign-out during a job", "unchanged", "The job continues on Scenario; without the key it is not followed. Its row stays and says \"Not followed while signed out. Sign in with the key that made it to continue.\" (or \"Not followed: made with another key. ...\" after another key was saved), and is read again at the next sign-in with the same key. A click whose key changed before the request left: \"Not sent: another key was saved before the request was sent.\"", "Save and test"),
    ("Panel reopened", "per row", "`uploading_inputs` and `awaiting_approval` become `not_sent`; `submitting` becomes `uncertain`; `queued` and `generating` resume polling; `succeeded` starts downloading and `downloading` resumes; `applying` becomes `applied` when a layer tagged with the job's asset id is in the open project, else `ready`; a finished download is offered for placing. A job Scenario reports `canceled` is shown as `failed` with Scenario's text.", "Click"),
]

def base_type(s):
    """The type of a property without the null that optional inputs accept."""
    t = s.get("type", "")
    if isinstance(t, list):
        t = [x for x in t if x != "null"][0]
    return t


GROUP_WORDS = {"exactly_one": "Exactly one of %s.", "at_most_one": "At most one of %s.", "at_least_one": "At least one of %s."}


def names(xs):
    return ", ".join("`%s`" % x for x in xs)


def group_text(g):
    if g["kind"] in GROUP_WORDS:
        return GROUP_WORDS[g["kind"]] % names(g["names"])
    if g["kind"] == "requires":
        if "value" in g:
            return "%s set to `%s` requires %s." % (names(g["names"]), json.dumps(g["value"]), names(g["needs"]))
        return "%s requires %s." % (names(g["names"]), names(g["needs"]))
    if g["kind"] == "forbids":
        return "With %s, none of %s." % (names(g["names"]), names(g["forbids"]))
    if g["kind"] == "requires_any":
        return "%s only with one of %s." % (names(g["names"]), names(g["needs"]))
    if g["kind"] == "requires_value":
        return "%s requires `%s` to be `%s`." % (names(g["names"]), g["arg"], g["value"])
    if g["kind"] == "only_with_kind":
        return "%s only with kind %s." % (names(g["names"]), names(g["kinds"]))
    if g["kind"] == "not_with_value":
        return "Not with `%s: %s`: %s." % (g["arg"], json.dumps(g["value"]), names(g["names"]))
    raise ValueError(g["kind"])


def type_of(s):
    t = base_type(s)
    if "enum" in s:
        return " \\| ".join("`%s`" % e for e in s["enum"] if e is not None)
    if t == "array":
        inner = s["items"]
        lo, hi = s.get("minItems"), s.get("maxItems")
        size = "" if lo is None and hi is None else " (%s to %s)" % (lo if lo is not None else 0, hi if hi is not None else "any")
        return "list of %s%s" % (type_of(inner) if base_type(inner) != "object" else "objects", size)
    if t == "object":
        return "object"
    rng = ""
    if "minimum" in s or "maximum" in s:
        rng = " (%s to %s)" % (s.get("minimum", ""), s.get("maximum", ""))
    return t + rng


def rows(props, required, prefix=""):
    out = []
    for name, s in props.items():
        req = "yes" if name in required else ""
        default = "`%s`" % json.dumps(s["default"]) if "default" in s else ""
        out.append("| `%s%s` | %s | %s | %s | %s |" % (prefix, name, type_of(s), req, default, s.get("description", "")))
        if base_type(s) == "object" and "properties" in s:
            out += rows(s["properties"], s.get("required", []), prefix + name + ".")
        if base_type(s) == "array" and base_type(s["items"]) == "object" and "properties" in s["items"]:
            out += rows(s["items"]["properties"], s["items"].get("required", []), prefix + name + "[].")
    return out


def class_text(t):
    if t["capture_if"]:
        return "read; capture with %s" % " or ".join("`%s`" % a for a in t["capture_if"])
    if t["name"] == "fit_model":
        return "change (a capture step first with `recenter`)"
    if t["name"] == "add_environment_light":
        return "change (a capture step first with `plate_layer_id`)"
    return t["max_class"]


def changes_text(t):
    if t["max_class"] == "change":
        return "yes, one undo step"
    if t["capture_if"]:
        return "only with layer isolation: one undo step that leaves nothing visible"
    return "no"


def used_by(name):
    by = [t["name"] for t in catalog.TOOLS if name in t["errors"]]
    if name in BRIDGE_ONLY:
        by.append("bridge")
    if name in RECORD_ONLY:
        by.append("record")
    return by


def mcp_md(errors):
    L = []
    L.append("# Scenario for After Effects: tool reference")
    L.append("")
    L.append("Generated from `after-effects-plugin/server/src/scenario_after_effects/catalog.py` (the one source of the tool contract) and "
             "`after-effects-plugin/shared/errors.json` (version %s, mailbox protocol %d). Do not edit: change the catalog and run "
             "`python -m scenario_after_effects.gen`. <!-- x-release-please-version -->" % (catalog.VERSION, catalog.PROTOCOL))
    L.append("")
    L.append("Rules shared by all tools are in `SPEC.md` 3.1 (names, argument groups, targets, times, results, errors), 2.3 (calls, "
             "the %d s answer, time limits, call states) and 2.5 (the switches and the three classes). `null` means omitted: every "
             "optional input accepts it. An argument that does not apply is refused, unless its value equals its default (it then "
             "changes nothing). No output field is required. Each tool sets all four hints; a hint the table below does not name is "
             "false. `tools/list` sends `provenance` as one described object, to keep each input schema within the 4,500 B of "
             "Scenario's MCP standard; the server checks it against the fields listed here, and a refusal names the field."
             % catalog.CALL_ANSWER_S)
    L.append("")
    L.append("## Server instructions (sent at initialize)")
    L.append("")
    L.append("> " + catalog.INSTRUCTIONS)
    L.append("")
    L.append("## Tools")
    L.append("")
    L.append("| Tool | Class (at most) | Time limit of the call | Changes the project | Hints that are true | Stages | Edit > Undo names |")
    L.append("|---|---|---|---|---|---|---|")
    for t in catalog.TOOLS:
        a = t["annotations"]
        hint = ", ".join(h for h in HINTS if a[h]) or "none"
        L.append("| `%s` | %s | %d s | %s | %s | %s | %s |" % (
            t["name"], class_text(t), t["time_limit_s"], changes_text(t), hint, ", ".join("`%s`" % x for x in t["stages"]),
            ", ".join("`Scenario agent: %s`" % x for x in t["undo"])))
    L.append("")
    L.append("A call not finished after %d s answers `still_running: true` with its `call_id` and `stage`; `wait_for_call` reads its "
             "state. The exception is `wait_for_call` itself, which waits its own `timeout`: losing its answer is harmless, since it "
             "only reads. The panel's own steps are named `Scenario: Place <kind>` (Add above and New layer), `Scenario: Replace "
             "placeholder` and `Scenario: Capture`. The probe step of `fit_model` is taken back inside its own job and leaves no name. "
             "A multi-render capture job (`export_frames`, the capture of `check_integration`) carries `stop_at`, the call's deadline minus "
             "%d s: it starts no render after it, and bounds each render's wait to `expires` minus %d s, the time the server keeps for "
             "the contact sheet (at most %d s) and the gates (at most %d s)." % (
                 catalog.CALL_ANSWER_S, catalog.CAPTURE_STOP_RESERVE_S, catalog.CAPTURE_HARD_RESERVE_S, catalog.SHEET_LIMIT_S, catalog.GATES_LIMIT_S))
    L.append("")
    L.append("## Call states (SPEC 2.3)")
    L.append("")
    L.append("| State | Meaning | What `wait_for_call` answers |")
    L.append("|---|---|---|")
    for st in CALL_STATES:
        L.append("| `%s` | %s | %s |" % st)
    L.append("")
    L.append("A record is final in its state once it says `done`, `failed` or `interrupted`; it may then gain `late_result` and nothing "
             "else. `wait_for_call` sets `isError` only for its own errors.")
    L.append("")
    L.append("### How a call ends")
    L.append("")
    L.append("| End | `state` | `error.type` | `started` | `outcome` | `changed` | `pending_job` | `late_result` |")
    L.append("|---|---|---|---|---|---|---|---|")
    for e in catalog.CALL_ENDS:
        L.append("| %s | %s | %s | %s | %s | %s | %s | %s |" % (e["end"], e["state"], e["error"], e["started"], e["outcome"],
                                                             e["changed"], e["pending_job"], e["late_result"]))
    L.append("")
    L.append("`changed` is true, false or null (null only with `unknown`). `late_result` is the host job's own answer `{ok, result | "
             "error, outcome, changed, undo_name}`, not the tool's output shape.")
    L.append("")
    for t in catalog.TOOLS:
        L.append("### `%s`" % t["name"])
        L.append("")
        L.append(t["description"])
        L.append("")
        props = t["checked_schema"]["properties"]
        if props:
            L.append("**Inputs**")
            L.append("")
            L.append("| Name | Type | Required | Default | Meaning |")
            L.append("|---|---|---|---|---|")
            L += rows(props, t["checked_schema"].get("required", []))
            L.append("")
            for group in t["groups"]:
                L.append(group_text(group))
                L.append("")
        else:
            L.append("**Inputs:** none.")
            L.append("")
        L.append("**Output**")
        L.append("")
        L.append("| Field | Meaning |")
        L.append("|---|---|")
        for k, v in t["output"].items():
            L.append("| `%s` | %s |" % (k, v))
        L.append("")
        L.append("**Side effects.** " + t["side_effects"])
        L.append("")
        L.append("**Errors.** " + ", ".join("`%s`" % e for e in t["errors"]) + ".")
        L.append("")
    L.append("## Errors")
    L.append("")
    L.append(errors["shape"])
    L.append("")
    L.append("| Type | Meaning | Raised by |")
    L.append("|---|---|---|")
    reaching = [t for t in catalog.TOOLS if "Timeout" in t["errors"]]
    L.insert(len(L) - 2, "\"Every tool that reaches After Effects\" below means: %s. `scenario_status` reports the same conditions as "
             "`connected: false` with a `reason`.\n" % ", ".join("`%s`" % t["name"] for t in reaching))
    for name, e in errors["types"].items():
        by = used_by(name)
        tools = [b for b in by if b not in ("bridge", "record")]
        if name in BRIDGE_ONLY:
            who = "the bridge only, on a job file"
        elif name in RECORD_ONLY:
            who = "a call record read by `wait_for_call`"
        elif len(tools) == len(reaching) and all(t["name"] in tools for t in reaching):
            who = "every tool that reaches After Effects"
        else:
            who = ", ".join("`%s`" % b for b in tools)
        L.append("| `%s` | %s | %s |" % (name, e["message"], who))
    L.append("")
    L.append("## Panel states (SPEC 5.6)")
    L.append("")
    L.append("| State | Ledger status | What the panel shows | Leaves on |")
    L.append("|---|---|---|---|")
    for s in PANEL_STATES:
        L.append("| %s | %s | %s | %s |" % s)
    L.append("")
    return "\n".join(L)


def tools_list():
    """What tools/list returns: name, title, description, inputSchema, outputSchema, annotations."""
    return [{"name": t["name"], "title": t["title"], "description": t["description"], "inputSchema": t["inputSchema"],
             "outputSchema": t["outputSchema"], "annotations": t["annotations"]} for t in catalog.TOOLS]


def catalog_json():
    return json.dumps({"$comment": "Generated from after-effects-plugin/server/src/scenario_after_effects/catalog.py by "
                                   "`python -m scenario_after_effects.gen`. Do not edit.",
                       "version": catalog.VERSION, "protocol": catalog.PROTOCOL, "call_id": catalog.CALL_ID,
                       "call_answer_s": catalog.CALL_ANSWER_S, "max_renders": catalog.MAX_RENDERS,
                       "capture_stop_reserve_s": catalog.CAPTURE_STOP_RESERVE_S, "capture_hard_reserve_s": catalog.CAPTURE_HARD_RESERVE_S,
                       "kinds": catalog.KINDS,
                       "layer_types": catalog.LAYER_TYPES, "stages": catalog.STAGES, "call_states": [s[0] for s in CALL_STATES],
                       "call_ends": catalog.CALL_ENDS, "gates": catalog.GATES,
                       "server": {"name": catalog.SERVER_NAME, "title": catalog.SERVER_TITLE, "instructions": catalog.INSTRUCTIONS},
                       "instructions": catalog.INSTRUCTIONS, "host": catalog.HOST,
                       "panel": {"calls": catalog.PANEL, "errors": catalog.PANEL_ERRORS}, "tools": catalog.TOOLS}, indent=2, ensure_ascii=False) + "\n"


def problems(errors):
    out = []
    known = set(errors["types"])
    unknown = sorted({e for t in catalog.TOOLS for e in t["errors"]} - known)
    if unknown:
        out.append("Error types used by the catalog but missing from errors.json: " + ", ".join(unknown))
    unused = sorted(n for n in known if not used_by(n))
    if unused:
        out.append("Error types in errors.json that nothing uses: " + ", ".join(unused))
    for t in catalog.TOOLS:
        if len(t["description"]) > MAX_DESCRIPTION:
            out.append("Description of %s is over %d characters." % (t["name"], MAX_DESCRIPTION))
        props = set(t["inputSchema"]["properties"])
        for s in t["stages"]:
            if s not in catalog.STAGES:
                out.append("Stage of %s is not in STAGES: %s" % (t["name"], s))
        for g in t["groups"]:
            for n in g["names"] + g.get("needs", []) + g.get("forbids", []) + ([g["arg"]] if "arg" in g else []):
                if n not in props:
                    out.append("Group of %s names an unknown argument: %s" % (t["name"], n))
    size = len(json.dumps(tools_list(), ensure_ascii=False))
    if size > MAX_TOOLS_LIST:
        out.append("tools/list is %d characters, over %d." % (size, MAX_TOOLS_LIST))
    return out


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    errors = json.loads(ERRORS_JSON.read_text(encoding="utf-8"))
    found = problems(errors)
    if found:
        print("\n".join(found))
        return 1
    for name, e in errors["types"].items():
        e.pop("used", None)
        e["tools"] = used_by(name)
    errors["used"] = sorted({e for t in catalog.TOOLS for e in t["errors"]} | set(RECORD_ONLY))
    wanted = {CATALOG_JSON: catalog_json(), MCP_MD: mcp_md(errors),
              ERRORS_JSON: json.dumps(errors, indent=2, ensure_ascii=False) + "\n"}
    wanted[PACKAGE_ERRORS] = wanted[ERRORS_JSON]
    stale = [p for p, text in wanted.items() if not p.exists() or p.read_text(encoding="utf-8") != text]
    if "--check" in argv:
        for p in stale:
            print("Out of date: %s" % p)
        return 1 if stale else 0
    for p in stale:
        p.write_text(wanted[p], encoding="utf-8")
        print("Wrote %s" % p)
    return 0


if __name__ == "__main__":
    sys.exit(main())
