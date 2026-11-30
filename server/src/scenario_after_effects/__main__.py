"""`python -I -m scenario_after_effects`: the local MCP server.

Before any package is imported: the process must be in Python's isolated mode (no PYTHON* variable, no file of the working
folder and no user site decides what code runs), and its environment is replaced by an allow-list. A client starts the server
from the folder the agent works in, which can be someone else's repository.
"""
import os
import sys


def _prepare(runtime=True):
    """runtime False (--check, --version): the same isolation and environment, and nothing written on disk."""
    if not sys.flags.isolated:
        sys.stderr.write("scenario-after-effects: start it with python -I (isolated mode). Not started.\n")
        raise SystemExit(3)
    try:
        cwd = os.path.realpath(os.getcwd())
    except OSError:
        cwd = None
    for entry in sys.path:
        if entry == "" or (cwd is not None and os.path.realpath(entry) == cwd):
            sys.stderr.write("scenario-after-effects: the working folder is on the module search path. Not started.\n")
            raise SystemExit(3)
    keep = ["HOME", "LANG"] + (["APPDATA", "LOCALAPPDATA", "USERPROFILE", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR"] if sys.platform == "win32" else [])
    env = {k: os.environ[k] for k in keep if k in os.environ}
    env["OPENCV_IO_ENABLE_OPENEXR"] = "0"
    # OpenCV's own pixel limit, read when cv2 is imported (nothing above has imported it): the largest cap the server uses
    # (8192 x 8192, media.OPENCV_MAX_PIXELS), so OpenCV refuses anything larger whatever the code path
    env["OPENCV_IO_MAX_IMAGE_PIXELS"] = "67108864"
    os.environ.clear()
    os.environ.update(env)
    if not runtime:
        return
    # temporary files stay in the plugin's own folder
    if sys.platform == "win32":
        base = os.path.join(env.get("APPDATA") or os.path.expanduser("~"), "Scenario", "After Effects")
    else:
        base = os.path.join(os.path.expanduser("~"), "Library", "Application Support", "Scenario", "After Effects")
    tmp = os.path.join(base, "app", "tmp")
    try:
        # one folder at a time: makedirs gives its mode to the last folder only, and the plugin's folder is private
        for folder in (base, os.path.join(base, "app"), tmp):
            os.makedirs(folder, mode=0o700, exist_ok=True)
        os.environ["TMPDIR"] = tmp
    except OSError:
        pass        # the folders cannot be made: TMPDIR stays as it was


if __name__ == "__main__":
    _prepare(runtime=len(sys.argv) <= 1)        # the folders are made only for the server itself (stdio, no argument)
    from scenario_after_effects.cli import main
    raise SystemExit(main())
