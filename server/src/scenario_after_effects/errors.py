"""Errors of the tools (SPEC 3.1). One type, one line of text, and the fields an agent needs to know what happened."""
import json
import re
from pathlib import Path

_DATA = json.loads(Path(__file__).with_name("errors.json").read_text(encoding="utf-8"))
MESSAGES = {name: e["message"] for name, e in _DATA["types"].items()}
OUTCOMES = ("committed", "rolled_back", "partial", "not_started", "unknown")
FIELDS = ("outcome", "changed", "call_id", "started", "stage", "stayed", "pending_job", "undo_name")
_UNSAFE = re.compile(r"[\x00-\x1f\x7f  ]+")


def scrub(value):
    """Strings as they may be sent on: lone surrogates replaced (one hostile name must not stop a whole answer)."""
    if isinstance(value, str):
        try:
            value.encode("utf-8")
            return value
        except UnicodeEncodeError:
            return value.encode("utf-16", "surrogatepass").decode("utf-16", "replace")
    if isinstance(value, list):
        return [scrub(v) for v in value]
    if isinstance(value, dict):
        return {scrub(k): scrub(v) for k, v in value.items()}
    return value


PATH_SHOWN = "<path>"
# an absolute path in a message of After Effects: from a slash (or ~/, or a drive letter) that starts a word, to the next
# quote or the end of the text. A path may hold spaces, so the rest of the sentence goes with it. \x02 ends the mark of a
# path the call sent (scrub_paths): what follows it, a file inside a folder the call sent, is not a path the call sent
_PATH = re.compile(r"""(?:(?<=^)|(?<=[\s"'(\[=:\x02]))(?:~?/|[A-Za-z]:[\\/])[^"'\n]*""")


def scrub_paths(text, given=()):
    """A message from After Effects with every absolute path replaced by <path>, except the paths the call itself sent
    (the caller gave them, or the server made them for this call)."""
    if not isinstance(text, str) or not text:
        return text
    keep = sorted({g for g in given if isinstance(g, str) and len(g) > 1}, key=len, reverse=True)
    marks = {}
    for i, g in enumerate(keep):
        if g in text:
            mark = "\x01%d\x02" % i
            marks[mark] = g
            text = text.replace(g, mark)
    text = _PATH.sub(PATH_SHOWN, text)
    for mark, g in marks.items():
        text = text.replace(mark, g)
    return text


def one_line(text, cap=600):
    text = _UNSAFE.sub(" ", scrub(str(text))).strip()
    return text if len(text) <= cap else text[:cap - 1] + "…"


class ToolError(Exception):
    """A refusal or a failure of a tool call. `type` is one of errors.json; the fields are those of SPEC 3.1."""

    def __init__(self, type, message=None, **fields):
        if type not in MESSAGES:
            message, type = "An error of an unknown type was raised (%s)." % one_line(type, 40), "Internal"
        self.type = type
        self.message = one_line(message if message else MESSAGES[type])
        unknown = set(fields) - set(FIELDS)
        if unknown:
            raise TypeError("unknown error field: %s" % ", ".join(sorted(unknown)))
        self.fields = {k: v for k, v in fields.items() if v is not None or k == "changed" and "outcome" in fields}
        super().__init__(self.text())

    def text(self):
        return "%s: %s" % (self.type, self.message)

    def error(self):
        return {"type": self.type, "message": self.message}

    def content(self):
        """structuredContent of a failed call."""
        out = {"error": self.error()}
        out.update(self.fields)
        return out

    def with_fields(self, **fields):
        for k, v in fields.items():
            if k not in FIELDS:
                raise TypeError("unknown error field: %s" % k)
            if v is not None and k not in self.fields:
                self.fields[k] = v
        return self


def refused(type, message=None):
    """A refusal before any job was written: nothing started, nothing changed."""
    return ToolError(type, message, outcome="not_started", changed=False, started=False)
