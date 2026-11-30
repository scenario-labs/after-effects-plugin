"""Entry of the local server. Started by a client as `<app>/server/.venv/bin/python -I -m scenario_after_effects`."""
import sys


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if argv and argv[0] in ("--version", "-V"):
        from . import catalog
        print("%s %s (protocol %d)" % (catalog.SERVER_NAME, catalog.VERSION, catalog.PROTOCOL))
        return 0
    if argv and argv[0] == "--check":
        # start-up self-check: the packages load, and nothing is contacted or written
        from . import catalog, media, server      # noqa: F401
        import cv2, numpy, PIL                    # noqa: F401, E401
        print("ok %s ffmpeg=%s" % (catalog.VERSION, "yes" if media.ffmpeg_path() else "no"))
        return 0
    if argv:
        sys.stderr.write("scenario-after-effects takes no argument (or --version, --check).\n")
        return 2
    import anyio
    from .server import AfterEffectsServer
    anyio.run(AfterEffectsServer().run_stdio)
    return 0
