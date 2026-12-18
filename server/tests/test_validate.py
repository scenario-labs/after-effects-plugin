"""Arguments (SPEC 3.1): the schema, null as omitted, the groups. Every refusal is InvalidParameter and names the argument."""
import json
import re

import pytest

from scenario_after_effects import catalog, gen, validate
from scenario_after_effects.errors import MESSAGES, ToolError


def refuse(tool, args, word):
    with pytest.raises(ToolError) as e:
        validate.clean(tool, args)
    assert e.value.type == "InvalidParameter" and word in e.value.message, e.value.text()


def sample(schema):
    """A value that passes a property's schema."""
    t = schema.get("type")
    if "enum" in schema:
        return schema["enum"][0]
    if t == "string":
        return "1700000000000-0000000a" if "pattern" in schema else "/Users/me/x.png"
    if t == "integer":
        return max(1, schema.get("minimum", 1))
    if t == "number":
        return max(schema.get("minimum", 0.5), 0.5) if schema.get("maximum", 1) >= 0.5 else schema.get("maximum")
    if t == "boolean":
        return True
    if t == "array":
        return [sample(schema["items"])] * max(1, schema.get("minItems", 1))
    if t == "object":
        return {k: sample(v) for k, v in schema.get("properties", {}).items() if k in schema.get("required", [])}
    return None


@pytest.mark.parametrize("tool", [t["name"] for t in catalog.TOOLS])
def test_null_for_every_optional_field_means_omitted(tool):
    strict = catalog.STRICT_INPUT[tool]
    required = {k: sample(v) for k, v in strict["properties"].items() if k in strict.get("required", [])}
    with_nulls = dict(required, **{k: None for k in strict["properties"] if k not in required})

    def outcome(args):
        try:
            return validate.clean(tool, args)
        except ToolError as e:
            return e.text()
    assert outcome(with_nulls) == outcome(required)
    assert outcome(with_nulls) == required or "one of" in outcome(with_nulls)      # a group may still ask for a choice
    for name, p in strict["properties"].items():                                    # nested objects accept null too
        if p.get("type") == "object" and p.get("properties"):
            inner = dict(sample(p), **{k: None for k in p["properties"] if k not in p.get("required", [])})
            got = outcome(dict(required, **{name: inner}))
            assert not (isinstance(got, str) and "must be" in got), got


def test_the_schema_names_the_argument_and_never_echoes_a_value():
    refuse("export_frames", {"bogus": "SECRET"}, "bogus")
    refuse("export_frames", {"frames": [0, -1]}, "frames[1]")
    refuse("export_frames", {"max_px": "SECRET"}, "max_px")
    refuse("export_frames", {"frames": []}, "frames")
    refuse("wait_for_call", {}, "call_id")
    refuse("export_frames", [1], "object")
    for bad in ["../x", "%2F", "/etc/passwd", "1700000000000-0000000a" + "a" * 19, "1700000000000-0000000a/.."]:
        refuse("wait_for_call", {"call_id": bad}, "call_id")
    for tool, args in [("export_frames", {"bogus": "SECRET"}), ("export_frames", {"max_px": "SECRET"})]:
        with pytest.raises(ToolError) as e:
            validate.clean(tool, args)
        assert "SECRET" not in e.value.text()
    refuse("export_frames", {"times": [float("nan")]}, "finite")


def test_groups():
    refuse("export_frames", {"frames": [1], "times": [0.5]}, "at most one of frames, times, spread")
    refuse("export_frames", {"comp_id": 1, "comp_name": "A"}, "comp_id, comp_name")
    refuse("export_frames", {"layer_ids": [1], "layer_names": ["a"]}, "layer_ids, layer_names")
    refuse("read_tags", {"scope": "project", "comp_id": 2}, "comp_id")
    assert validate.clean("read_tags", {"scope": "comp", "comp_id": 2}) == {"scope": "comp", "comp_id": 2}
    refuse("tag_layer", {"provenance": {"asset_id": "a"}}, "one of")
    refuse("import_result", {"kind": "image"}, "exactly one of path, paths")
    refuse("import_result", {"kind": "hdri", "path": "/a.exr", "comp_id": 3}, "comp_id does not apply to kind hdri")
    refuse("import_result", {"kind": "image", "path": "/a.png", "gain_db": -3}, "gain_db")
    refuse("import_result", {"kind": "image", "path": "/a.png", "place": False, "comp_id": 2}, "comp_id does not apply with place: false")


def test_a_value_equal_to_the_default_is_accepted_where_an_argument_does_not_apply():
    assert validate.clean("import_result", {"kind": "hdri", "path": "/a.exr", "place": True}) == {"kind": "hdri", "path": "/a.exr"}
    assert validate.clean("import_result", {"kind": "image", "path": "/a.png", "gain_db": 0}) == {"kind": "image", "path": "/a.png"}
    assert validate.clean("import_result", {"kind": "image", "path": "/a.png", "gain_db": 0.0}) == {"kind": "image", "path": "/a.png"}
    refuse("import_result", {"kind": "image", "path": "/a.png", "gain_db": -3}, "gain_db does not apply")
    assert validate._is_default(0.0, 0) and not validate._is_default(0, False) and not validate._is_default(False, 0)


def test_sequence_false_is_as_omitted_and_sequence_true_needs_fps():
    assert validate.clean("import_result", {"kind": "video", "path": "/a.mp4", "sequence": False}) == \
        {"kind": "video", "path": "/a.mp4", "sequence": False}
    refuse("import_result", {"kind": "video", "path": "/a.png", "sequence": True}, "sequence needs fps")
    assert validate.clean("import_result", {"kind": "video", "path": "/a.png", "sequence": True, "fps": 24})["fps"] == 24


@pytest.mark.parametrize("key", ["__proto__", "constructor", "prototype"])
def test_a_field_the_bridge_cannot_read_is_refused_before_any_job(key):
    refuse("tag_layer", {"layer_id": 1, "provenance": {"asset_id": "a", "parameters": {"x": [{key: "draft"}]}}},
           "provenance holds a field named %s" % key)
    refuse("import_result", {"kind": "image", "path": "/a.png", "provenance": {"asset_id": "a", "parameters": {key: 1}}}, key)


def test_every_group_kind_of_the_catalog_is_handled():
    kinds = {g["kind"] for t in catalog.TOOLS for g in t["groups"]}
    assert kinds <= {"at_most_one", "exactly_one", "at_least_one", "forbids", "requires", "requires_any", "requires_value",
                     "not_with_value", "only_with_kind"}


def test_tools_list_stays_small_and_generated_files_are_current():
    size = len(json.dumps(gen.tools_list(), ensure_ascii=False))
    assert size <= 40000, size
    assert all(len(t["description"]) <= gen.MAX_DESCRIPTION == 2048 for t in catalog.TOOLS)
    assert gen.main(["--check"]) == 0
    assert all(e in MESSAGES for t in catalog.TOOLS for e in t["errors"])


def _descriptions(schema):
    """Every description string in a schema and its subschemas."""
    if isinstance(schema, dict):
        for k, v in schema.items():
            if k == "description" and isinstance(v, str):
                yield v
            elif k not in ("default", "enum"):
                yield from _descriptions(v)
    elif isinstance(schema, list):
        for v in schema:
            yield from _descriptions(v)


def test_tools_list_meets_the_shared_mcp_standard():
    """What mcp-check reads in tests/mcp/tools.json (scenario-labs/components, policy/mcp.md, MCP-1 to MCP-6), held here too so
    a change to the catalog fails this suite before CI."""
    assert len(catalog.INSTRUCTIONS) <= 2048
    assert len(catalog.TOOLS) <= 30, "past 30 tools, the rest go behind a catalog (MCP-6)"
    for t in gen.tools_list():
        a, schema = t["annotations"], t["inputSchema"]
        assert re.fullmatch(r"[a-z0-9_]{1,64}", t["name"]) and t["title"] == a["title"], t["name"]
        assert all(type(a[h]) is bool for h in gen.HINTS) and not (a["readOnlyHint"] and a["destructiveHint"]), t["name"]
        assert re.search(r"^Returns: ", t["description"], re.M) and not re.search(r"^\s*Args:", t["description"], re.M), t["name"]
        assert schema["type"] == "object" and len(json.dumps(schema, separators=(",", ":")).encode("utf-8")) <= 4500, t["name"]
        assert all(re.fullmatch(r"[a-z][a-z0-9_]*", k) and v.get("description") for k, v in schema["properties"].items()), t["name"]
        assert all(len(d) <= 1024 for d in _descriptions(schema)), t["name"]
    hints = {t["name"]: t["annotations"] for t in catalog.TOOLS}
    # with no comp named, a changing tool acts in the comp active when the call starts: a repeat may act in another one
    assert not any(h["idempotentHint"] for h in hints.values() if not h["readOnlyHint"])
    assert not any(h["openWorldHint"] for h in hints.values()), "no tool reaches the network"


@pytest.mark.parametrize("tool", ["import_result", "swap_placeholder", "tag_layer"])
def test_provenance_is_listed_as_one_object_and_checked_in_full(tool):
    """tools/list sends provenance as one described object (MCP-4: import_result's schema would be over 4,500 B); the server
    checks every field of it, as before, and a refusal names the field."""
    t = catalog.BY_NAME[tool]
    listed, checked = t["inputSchema"]["properties"]["provenance"], t["checked_schema"]["properties"]["provenance"]
    assert "properties" not in listed and all(k in listed["description"] for k in catalog.PROVENANCE["properties"])
    assert checked["properties"].keys() == catalog.PROVENANCE["properties"].keys() and checked["additionalProperties"] is False
    base = {"import_result": {"kind": "image", "path": "/a.png"}, "swap_placeholder": {"layer_id": 1, "path": "/a.png"},
            "tag_layer": {"layer_id": 1}}[tool]
    full = {"asset_id": "a", "job_id": "j", "model_id": "m", "model_name": "n", "trained_model_ids": ["t"], "prompt": "p",
            "negative_prompt": "q", "parameters": {"seed": 1}, "input_asset_ids": ["i"], "cu_quoted": "1.5", "cu_charged": "1.5",
            "created_at": "2026-12-18T10:00:00Z"}
    assert validate.clean(tool, dict(base, provenance=full))["provenance"] == full
    refuse(tool, dict(base, provenance={"asset_id": "a", "seed": 1}),
           "provenance.seed is not a field of provenance, which takes asset_id, job_id, model_id")
    refuse(tool, dict(base, provenance={"asset_id": "a" * 129}), "provenance.asset_id is out of range (maxLength 128)")
    refuse(tool, dict(base, provenance={"asset_id": "a", "trained_model_ids": "t"}), "provenance.trained_model_ids must be array")
    refuse(tool, dict(base, provenance={"asset_id": "a", "prompt": "p" * 4001}), "provenance.prompt is out of range (maxLength 4000)")
