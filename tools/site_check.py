#!/usr/bin/env python3
"""Check the site in site/ before it is published.

    python3 tools/site_check.py              exit 0 when it holds, 1 with each problem on its own line
    python3 tools/site_check.py --released   the same, for a site whose release switch is on

What it checks, in site/index.html, with no browser and no network:

  - every local file the page names (src, poster, href, data-src, srcset) exists, and the guide's reader has as many
    page pictures as it says (data-pages). The handbook under handbook/ is built at publish time
    (tools/handbook/build.js), and /handbook/page.js and /download/latest are answered by the Vercel proxy
    (tools/site_proxy/), so those are not looked for; no link is an empty "#";
  - the release switch: <html data-released="false"> in the repository, so that the download, the version and the
    link to the releases stay hidden; tools/release/stamp-site.js turns it on when it fills the page with a release.
    With --released it must read "true";
  - no CNAME file (the Vercel proxy holds the domain; a domain on Pages would send the proxy's requests back to it),
    no build leftovers (_render, .DS_Store) and no file over 50 MB;
  - no long dash (U+2014), and no path under a real home folder (the placeholder /Users/<you>/ passes).

Nothing is changed.
"""

import os
import re
import sys
from html.parser import HTMLParser
from urllib.parse import unquote

HERE = os.path.dirname(os.path.abspath(__file__))
SITE = os.path.join(os.path.dirname(HERE), "site")
PAGES = ["index.html"]
# Built into the site at publish time, and answered by the proxy, not by files in site/.
BUILT = ("handbook/",)
PROXY_PATHS = {"/handbook/page.js", "/download/latest"}
ATTRS = {"src", "poster", "href", "data-src", "srcset"}
LIMIT = 50 * 1024 * 1024
LONG_DASH = chr(0x2014)
HOME = re.compile(r"(?<![\w.-])(?:/Users/|/home/)([A-Za-z0-9._-]+)")
LEFTOVERS = {"CNAME", ".DS_Store", "_render"}


class Refs(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.refs, self.released, self.pages = [], None, None

    def handle_starttag(self, tag, attrs):
        d = dict(attrs)
        if tag == "html":
            self.released = d.get("data-released")
        if d.get("data-pages"):
            self.pages = d["data-pages"]
        for name, value in attrs:
            if name in ATTRS and value:
                parts = [p.split()[0] for p in value.split(",") if p.split()] if name == "srcset" else [value]
                self.refs.extend(parts)


def local(ref):
    return not re.match(r"^(?:[a-z][a-z0-9+.-]*:|//|#)", ref, re.I)


def problems(released):
    out = []
    if not os.path.isdir(SITE):
        return ["site/ is not here"]
    for base, folders, files in os.walk(SITE):
        for name in folders + files:
            rel = os.path.relpath(os.path.join(base, name), SITE).replace(os.sep, "/")
            if name in LEFTOVERS:
                out.append("%s: not part of a published site" % rel)
        for name in files:
            path = os.path.join(base, name)
            if os.path.getsize(path) > LIMIT:
                out.append("%s: over 50 MB" % os.path.relpath(path, SITE).replace(os.sep, "/"))
    for page in PAGES:
        path = os.path.join(SITE, page)
        if not os.path.isfile(path):
            out.append("%s: missing" % page)
            continue
        with open(path, encoding="utf-8") as f:
            text = f.read()
        p = Refs()
        p.feed(text)
        want = "true" if released else "false"
        if p.released != want:
            out.append('%s: <html data-released="%s">, expected "%s"' % (page, p.released, want))
        folder = os.path.dirname(path)
        for ref in p.refs:
            if ref == "#":
                out.append("%s: a link to # leads nowhere" % page)
                continue
            if not local(ref) or ref in PROXY_PATHS:
                continue
            target = unquote(ref.split("#")[0].split("?")[0])
            if not target or target.startswith(BUILT):
                continue
            full = os.path.normpath(os.path.join(folder, target))
            if not full.startswith(SITE + os.sep) and full != SITE:
                out.append("%s: %s points outside the site" % (page, ref))
            elif not os.path.exists(full):
                out.append("%s: %s names no file" % (page, ref))
        if p.pages:
            pages_dir = os.path.join(SITE, "media", "guide", "pages")
            have = len([n for n in os.listdir(pages_dir) if re.match(r"^p\d+\.webp$", n)]) if os.path.isdir(pages_dir) else 0
            if str(have) != p.pages:
                out.append("%s: the guide's reader says %s pages, media/guide/pages/ holds %d" % (page, p.pages, have))
        for n, line in enumerate(text.splitlines(), 1):
            if LONG_DASH in line:
                out.append("%s:%d: long dash" % (page, n))
            for m in HOME.finditer(line):
                out.append("%s:%d: home folder path %s" % (page, n, m.group(0)))
    return out


def main():
    found = problems("--released" in sys.argv[1:])
    for line in found:
        print(line)
    print("site check: %s" % ("%d problem(s)" % len(found) if found else "passed"))
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
