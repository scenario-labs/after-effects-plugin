"""Arguments of a tool call, checked before anything else (SPEC 3.1): the schema, null as omitted, the argument groups.

Every refusal here is InvalidParameter and names the argument. A value is never echoed.
"""
import math

from jsonschema import Draft202012Validator, validators
from jsonschema.exceptions import ValidationError

from . import catalog
from .errors import refused


def utf16_units(text):
    """The length of a string as the bridge counts it (ExtendScript's `length`: UTF-16 code units). A character outside the
    Basic Multilingual Plane, an emoji for instance, counts two."""
    return len(text.encode("utf-16-le", "surrogatepass")) // 2


def _max_length(validator, limit, instance, schema):
    if validator.is_type(instance, "string") and utf16_units(instance) > limit:
        yield ValidationError("is longer than %d characters" % limit)


def _min_length(validator, limit, instance, schema):
    if validator.is_type(instance, "string") and utf16_units(instance) < limit:
        yield ValidationError("is shorter than %d characters" % limit)


# the schemas of the catalog, with string lengths counted as the bridge counts them (host/src/25_schema.jsx), so that a
# value the bridge would refuse is refused here first, with this module's sentence
Validator = validators.extend(Draft202012Validator, {"maxLength": _max_length, "minLength": _min_length})

# the full schema of each tool: tools/list sends provenance as one described object (catalog.PROVENANCE_LISTED), checked here
_NULLABLE = {t["name"]: Validator(t["checked_schema"]) for t in catalog.TOOLS}
_STRICT = {name: Validator(schema) for name, schema in catalog.STRICT_INPUT.items()}


def _where(error):
    path = ""
    for p in error.absolute_path:
        path += "[%d]" % p if isinstance(p, int) else ("." if path else "") + str(p)[:64]
    return path


def _reason(error):
    v, rule = error.validator, error.validator_value
    if v == "additionalProperties":
        return "is not an argument of this tool"          # a nested field is named by _schema_check
    if v == "required":
        missing = [n for n in rule if n not in error.instance]
        return "is missing: %s" % ", ".join(missing)
    if v == "type":
        return "must be %s" % (" or ".join(rule) if isinstance(rule, list) else rule)
    if v == "enum":
        return "must be one of %s" % ", ".join(str(x) for x in rule if x is not None)
    if v in ("minimum", "maximum", "minItems", "maxItems", "maxLength", "minLength"):
        return "is out of range (%s %s)" % (v, rule)
    if v == "pattern":
        return "does not have the expected form"
    return "is not accepted (%s)" % v


def _schema_check(validator, args):
    errors = sorted(validator.iter_errors(args), key=lambda e: list(map(str, e.absolute_path)))
    if not errors:
        return
    e = errors[0]
    where = _where(e)
    if e.validator == "additionalProperties" and not e.absolute_path:
        extra = sorted(set(e.instance) - set(e.schema.get("properties", {})))
        where = ", ".join(str(x)[:64] for x in extra[:5])
    elif e.validator == "additionalProperties":
        # a field of a nested object (provenance, model_fit, ...): named with the fields it takes, since tools/list may not list them
        known = list(e.schema.get("properties", {}))
        extra = sorted(set(e.instance) - set(known))
        raise refused("InvalidParameter", "%s.%s is not a field of %s, which takes %s." % (
            where, str(extra[0])[:64], where, ", ".join(known)))
    elif e.validator == "required":
        where = where or "An argument"
    raise refused("InvalidParameter", "%s %s." % (where or "The arguments", _reason(e)))


def _drop_nulls(value):
    """null means omitted: dropped from objects at any depth before a job is written."""
    if isinstance(value, dict):
        return {k: _drop_nulls(v) for k, v in value.items() if v is not None}
    if isinstance(value, list):
        return [_drop_nulls(v) for v in value]
    return value


def _finite(value, where="An argument"):
    if isinstance(value, float) and not math.isfinite(value):
        raise refused("InvalidParameter", "%s holds a number that is not finite." % where)
    if isinstance(value, dict):
        for k, v in value.items():
            _finite(v, str(k)[:64])
    elif isinstance(value, list):
        for v in value:
            _finite(v, where)


# keys the bridge's JSON reader refuses at any depth (host/src/10_json.jsx): a job holding one would fail there as BadJson
BRIDGE_REFUSED_KEYS = ("__proto__", "constructor", "prototype")


def _keys(value, where, depth=0):
    if depth > 64:
        return
    if isinstance(value, dict):
        for k, v in value.items():
            if k in BRIDGE_REFUSED_KEYS:
                raise refused("InvalidParameter", "%s holds a field named %s, which the Scenario script in After Effects does "
                              "not accept." % (where, k))
            _keys(v, where, depth + 1)
    elif isinstance(value, list):
        for v in value:
            _keys(v, where, depth + 1)


def _default(tool, name):
    return catalog.STRICT_INPUT[tool]["properties"].get(name, {}).get("default")


def _number(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def _is_default(value, default):
    """A number equals a numeric default by value (0.0 is 0); a Boolean or anything else by value and type."""
    if _number(value) and _number(default):
        return value == default
    return type(value) is type(default) and value == default


def _applies_not(tool, args, names, why):
    """An argument that does not apply is refused by name; a value equal to its default changes nothing and is dropped."""
    for n in names:
        if n in args:
            d = _default(tool, n)
            if d is not None and _is_default(args[n], d):
                del args[n]
            else:
                raise refused("InvalidParameter", "%s does not apply %s." % (n, why))


def _groups(tool, args):
    for g in catalog.BY_NAME[tool]["groups"]:
        kind, names = g["kind"], g["names"]
        given = [n for n in names if n in args]
        listed = ", ".join(names)
        if kind == "at_most_one" and len(given) > 1:
            raise refused("InvalidParameter", "Give at most one of %s." % listed)
        elif kind == "exactly_one" and len(given) != 1:
            raise refused("InvalidParameter", "Give exactly one of %s." % listed)
        elif kind == "at_least_one" and not given:
            raise refused("InvalidParameter", "Give at least one of %s." % listed)
        elif kind == "forbids" and given:
            both = [n for n in g["forbids"] if n in args]
            if both:
                raise refused("InvalidParameter", "%s cannot be given with %s." % (both[0], given[0]))
        elif kind == "requires" and given:
            # with "value": only that value of the argument needs the others (sequence true needs fps; false is as omitted)
            on = [n for n in given if "value" not in g or _is_default(args[n], g["value"])]
            missing = [n for n in g["needs"] if n not in args]
            if on and missing:
                raise refused("InvalidParameter", "%s needs %s." % (on[0], ", ".join(missing)))
        elif kind == "requires_any" and given:
            if not any(n in args for n in g["needs"]):
                raise refused("InvalidParameter", "%s needs one of %s." % (given[0], ", ".join(g["needs"])))
        elif kind == "requires_value":
            value = args.get(g["arg"], _default(tool, g["arg"]))
            if value != g["value"]:
                _applies_not(tool, args, names, "unless %s is %s" % (g["arg"], g["value"]))
        elif kind == "not_with_value":
            value = args.get(g["arg"], _default(tool, g["arg"]))
            if value == g["value"] and type(value) is type(g["value"]):
                _applies_not(tool, args, names, "with %s: %s" % (g["arg"], str(g["value"]).lower()))
        elif kind == "only_with_kind":
            if "kind" in args and args["kind"] not in g["kinds"]:
                _applies_not(tool, args, names, "to kind %s" % args["kind"])


def clean(tool, args):
    """The arguments as a job may carry them: checked against the tool's schema (null accepted), nulls dropped, checked
    again against the strict schema, then against the argument groups. Returns a new dict."""
    if args is None:
        args = {}
    if not isinstance(args, dict):
        raise refused("InvalidParameter", "The arguments must be an object.")
    _finite(args)
    for name, value in args.items():
        _keys(value, str(name)[:64])
    _schema_check(_NULLABLE[tool], args)
    args = _drop_nulls(args)
    _schema_check(_STRICT[tool], args)
    _groups(tool, args)
    return args
