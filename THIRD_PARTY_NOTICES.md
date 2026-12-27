# Third-party notices

This build is version 0.1.0 and has not been released. <!-- x-release-please-version -->

The panel (`panel/`) and the bridge (`host/`) carry no third-party package. SHA-256, UTF-8, base64url and canonical JSON are implemented in `panel/core/util/`; the bridge's JSON parser is in `host/src/`. The panel ships no Adobe file: it calls the CEP interface that After Effects provides to the page (`window.__adobe_cep__`) and does not include `CSInterface.js`. Adobe's bundled extensions were read for their interface only; none of their code is copied.

Project rule: no code is taken from the Scenario plugin for Blender (GPL-3.0) or from other third-party projects. A search for "GPL" and "General Public" in `host/`, `panel/`, `server/src/`, `server/tests/`, `installer/`, `tools/`, `shared/` and `docs/` finds no licence header. That search cannot find copied code that has no header. A reviewer of build round 4 also compared every code line of 35 characters or more with the Scenario plugin for Blender and with Scenario Blender Studio: one generic test line was the same (`with pytest.raises(FileExistsError):`), nothing else. A line comparison finds a copy and misses a rewrite with renamed names.

## Code taken from the Scenario plugin for Photoshop

That plugin is published under the MIT licence, Copyright (c) 2026 Scenario; the licence text is at the end of this file. Each file below says in its header where it comes from.

Taken as they are (the header and the `require` paths aside):

- `panel/core/auth/split.js`
- `panel/core/money/charges.js`
- `panel/core/scenario/errors.js`
- `panel/core/util/base64url.js`
- `panel/core/util/canonical-json.js`
- `panel/core/util/redact.js`
- `panel/core/util/sha256.js`
- `panel/core/util/utf8.js`
- `shared/scenario-api.json` (copied to `panel/shared/scenario-api.json` at build)

Taken, then changed here:

- `panel/core/scenario/client.js`: the refusal of a `/generate` path outside a paid call now decodes percent escapes and ignores case, and refuses a broken escape; two messages changed.
- `panel/core/scenario/dry-run.js`: a discount below zero in a price answer is read as none; one message changed; the prompt check was removed.
- `panel/core/scenario/jobs-api.js`: a job Scenario reports as canceled is read as failed, with its own text.
- `panel/core/scenario/paid.js`: the prompt helper was removed.

Adapted from the same plugin, under the same licence (written for this panel around lines of the original):

- `panel/core/auth/account.js` (the hash of the key id, the name cleaner, the listener loop)
- `panel/core/auth/auth.js`
- `panel/core/jobs/ledger.js`
- `panel/core/money/price.js` (two price rules differ from the original; its header says which)
- `panel/core/jobs/resolve.js`
- `panel/core/money/quotes.js` (the quote id and the purge of old quotes)
- `panel/core/scenario/assets.js` (the upload route and its limits)
- `panel/core/texts.js` (rows of the sign-in and Jobs texts)

Some panel tests also started from that plugin's tests; tests are not in a release.

## The tool that signs the panel

The panel is signed with Adobe's `ZXPSignCmd` 4.1.3, downloaded from Adobe's CEP-Resources repository on github.com (`tools/sign_panel.py` holds the address and the SHA-256 of the file used). The tool is used only where a release is built: the release job, or a maintainer's machine. It is not in the repository and not in a release. A release holds its output: `payload/panel/META-INF/signatures.xml` and `payload/panel/mimetype`.

## What the installer downloads

The release folder holds no Python package and no interpreter. The installer downloads them on the user's computer:

- `uv` 0.13.6, as a wheel from files.pythonhosted.org, checked against a SHA-256 written in the installer. Licence: MIT OR Apache-2.0, as the wheel's `METADATA` states (read in the Windows wheel on 2026-11-26; both licence texts are in the wheel's `licenses/` folder).
- CPython 3.11.13, downloaded by `uv` from github.com (a standalone build). Its `LICENSE.txt`, installed with it under `app/python/`, is the Python Software Foundation licence with the licences of the software it incorporates (read in the copy a trial install left in a scratch folder on 2026-11-26). The build also bundles other libraries (among them OpenSSL, SQLite, Tcl/Tk); their licences have not been listed here.
- The server's runtime packages below, from pypi.org, with the hashes of `server/uv.lock` (`uv sync --locked --no-dev --no-install-project`).

Each package's licence files are installed with it, under `app/server/.venv/lib/python3.11/site-packages/<name>-<version>.dist-info/`. `pillow`, `cryptography`, `pydantic-core` and `rpds-py` also carry a software bill of materials in a `sboms/` folder there.

## Server runtime packages (Python 3.11)

The list is the closure of the server's runtime dependencies in `server/uv.lock` for Python 3.11 on macOS. Licences are read from each package's `METADATA` in the server's environment on the build machine. Test tools (`pytest`, `iniconfig`, `packaging`, `pluggy`, `pygments`, and `colorama` on Windows) are development dependencies and are not installed.

| Package | Version | Licence |
|---|---|---|
| annotated-types | 0.8.0 | MIT |
| anyio | 4.16.0 | MIT |
| attrs | 26.1.0 | MIT |
| cffi | 2.1.1 | MIT-0 |
| click | 8.5.1 | BSD-3-Clause |
| cryptography | 50.0.2 | Apache-2.0 OR BSD-3-Clause |
| h11 | 0.16.0 | MIT |
| httpcore2 | 2.17.0 | BSD-3-Clause |
| httpx2 | 2.17.0 | BSD-3-Clause |
| idna | 3.20 | BSD-3-Clause |
| imageio-ffmpeg | 0.8.1 | BSD-2-Clause (see the open check below) |
| jsonschema | 4.26.0 | MIT |
| jsonschema-specifications | 2025.9.1 | MIT |
| mcp | 2.3.0 | MIT |
| mcp-types | 2.3.0 | MIT |
| numpy | 2.4.6 | BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0 |
| opencv-python-headless | 5.1.0.95 | Apache 2.0 for OpenCV; MIT for the packaging (see below) |
| opentelemetry-api | 1.45.2 | Apache-2.0 |
| pillow | 13.0.0 | MIT-CMU |
| pycparser | 3.12 | BSD-3-Clause |
| pydantic | 2.14.4 | MIT |
| pydantic-core | 2.50.5 | MIT |
| pyjwt | 2.15.1 | MIT |
| python-multipart | 0.0.34 | Apache-2.0 |
| referencing | 0.37.0 | MIT |
| rpds-py | 2026.9.1 | MIT |
| sse-starlette | 3.7.1 | BSD-3-Clause |
| starlette | 1.10.0 | BSD-3-Clause |
| truststore | 0.10.5 | MIT |
| typing-extensions | 4.16.0 | PSF-2.0 |
| typing-inspection | 0.4.5 | MIT |
| uvicorn | 0.54.0 | BSD-3-Clause |

`cryptography` and `cffi` come in through `pyjwt[crypto]`, a dependency of `mcp`.

The lock file also lists `numpy` 2.5.5 for Python 3.12 and later; the installer uses Python 3.11 and never installs it. On Windows the lock file adds `pywin32` 312, a dependency of `mcp`. Its licence is to confirm: it is not installed on the build machine. The Windows installer was written and never run. The lock file also lists `httpx2-jsfetch` 1.0, a dependency of `httpx2` for a Python that runs in a browser (Emscripten): no installer installs it.

### opencv-python-headless

The wheel's `METADATA` gives "Apache 2.0". Its `LICENSE.txt` is the MIT licence, Copyright (c) Olli-Pekka Heinisuo, for the packaging. Its `LICENSE-3RD-PARTY.txt` lists the libraries built into the wheel and their licences, among them OpenCV (Apache 2.0), libvpx, FFmpeg with libbluray, gnutls, nettle, hogweed, intl, mp3lame, p11, rtmp, soxr and tasn1 (LGPL-2.1), Qt, libgmp, libidn2 and libunistring (LGPL-3), OpenSSL, libbz2, opencore-amr, fontconfig, freetype, libpng, dav1d, libffi, ogg, openjp2, opus, rav1e, snappy, speex, srt, theora, webp, vorbis, the Vulkan headers, libjpeg-turbo, libspng, quirc, flatbuffers, protobuf, OpenJPEG, TIFF, libavif, aom, KAZE and AKAZE, and MLAS. The full texts are in that file once the package is installed.

## Open: ffmpeg binary licence check (SPEC 12)

This check is open. Nothing below is a conclusion.

`imageio-ffmpeg` 0.8.1 ships a prebuilt ffmpeg program, `imageio_ffmpeg/binaries/ffmpeg-macos-aarch64-v9.0` (52,070,376 bytes; it reports "FFmpeg version 9.0"). The server calls it to read and encode video files on the user's computer.

- The wheel's licence, BSD-2-Clause, covers the `imageio-ffmpeg` Python code.
- No licence file for the binary itself is in the wheel. The `README.md` beside the binary says only that the executables are placed there by the build tools.
- The binary's configuration string, printed by the program, includes `--enable-gpl`, `--enable-libx264` and `--enable-libx265`. It includes no `--enable-nonfree`.

The binary is downloaded at install time with the package and is not in the release folder. Which licence applies to it, and what the plugin then has to ship or state, has not been settled.

## MIT licence of the Scenario plugin for Photoshop

```
MIT License

Copyright (c) 2026 Scenario

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
