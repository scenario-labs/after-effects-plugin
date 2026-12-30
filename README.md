# Scenario for After Effects

Version 0.2.2. Brings Scenario's generated images, video, audio and 3D models into the After Effects project you have open: for you through a docked panel, for an AI agent through a local MCP server that lands what the agent generated with hosted Scenario MCP [C3]. Every change is one Edit > Undo step, and the plugin never saves, closes or opens a project [C8]. After Effects 27.0, macOS first [C20]. <!-- x-release-please-version -->

## State

- **Verified live** (After Effects 27.0x78, one Apple silicon Mac, 2026-11-26; records in `evidence/live/`, which the maintainers keep outside this repository) [C1]: the packaged install on the real account [C387]; the signed panel listed and opened with CEP debug mode off [C362]; the bridge loaded from the Startup scripts folder and reached by the panel [C379]; every changing tool through the installed server, each taken back by one Edit > Undo, comments and a renderer switch included [C370]; the panel's place call [C378]; by hand, a sign-in and one paid image from the panel (13 CU quoted, 13 CU charged) [C390] [C391]; a real Claude Code session refused a change with the switch off [C393]; jobs forged in the mailbox refused [C376].
- **Tested offline:** the bridge, the local server with its ten tools, the panel and the installer, against a fake After Effects and a fake Scenario API. The installer suite runs full installs and uninstalls in a scratch home folder with stand-ins, with no download [C306]. One trial in a scratch home folder ran this build with the real downloads: install, the installed server started with its ten tools listed, a second install, and the uninstaller, with stand-ins for the keychain, the process list, `claude` and `codex` [C57].
- **Run, with no record kept:** the published 0.2.0 download on 2026-12-28, in After Effects 27.0.1x10: the install [C441], Sign in with Scenario, another project, sign-out [C442], one paid image [C443] and a Claude Code session that read the project [C444]. These claims do not carry the label verified live.
- **Not tested:** the switch clicked in the panel, a paid video, signing out of a key, the job list's actions, a change made by a real client with the switch on, Codex, Cursor and Claude Desktop, failures forced in the middle of a tool, 16 and 32 bpc and OCIO projects, the uninstaller on a real account [C386]; a declined or an expired browser sign-in [C442]; an Intel Mac, After Effects builds other than 27.0x78 and 27.0.1x10, Windows [C385]. The panel is signed with a self-signed certificate, which does not say who signed it [C54] [C363].

## Install

Download the zip from [after-effects.scenario.com/download/latest](https://after-effects.scenario.com/download/latest) [C401] or from the [releases page](https://github.com/scenario-labs/after-effects-plugin/releases), where GitHub names it `Scenario.for.After.Effects.X.Y.Z.zip`, X.Y.Z being the version (GitHub stores no spaces in file names: rename it to `Scenario for After Effects X.Y.Z.zip`) [C400]. Compare `shasum -a 256 "Scenario for After Effects X.Y.Z.zip"` with the value published beside the download, the line of its `.zip.sha256`, unzip it, then run `bash "Scenario for After Effects X.Y.Z/Install Scenario for After Effects.command"` with After Effects quit [C246] [C2]. The full steps, and what to do when Window > Extensions has no Scenario entry, are in the [user guide](docs/USER_GUIDE.md). The installer copy in `installer/` refuses to run: build the release first (below) [C31]. `dist/` holds the packaged release built by `tools/package.py`; a `dist/` built before a change of the sources or the documents is stale until it is built again.

## Agent skill

`skills/scenario-after-effects/` is the skill for an agent that works in After Effects through this plugin's local server: the connection, the switches, the ten tools, how a call ends, and what to do with no person to ask [C438]. Install it with the skills CLI:

    npx skills add scenario-labs/after-effects-plugin --skill scenario-after-effects

That command was not run; the skills CLI lists the skill from a checkout [C440]. Generating stays with hosted Scenario MCP and Scenario's own skills (`npx skills add scenario-labs/skills`). The plugin's download holds no skill [C158].

## Layout

| Folder | What it holds |
|---|---|
| `host/` | The bridge: ExtendScript sources in `host/src/`, built into `host/dist/` by `host/build.py` |
| `server/` | The local MCP server `scenario-after-effects` (Python), its tests and lock file |
| `panel/` | The CEP panel: `core/` (logic, `texts.js`), `page/view.js`, `adapter.js`, `shared/` (copies) |
| `shared/` | `catalog.json`, `errors.json`, `models.json`, `scenario-api.json`: data read by every part |
| `installer/` | macOS `.command` and Windows `.ps1` installers and uninstallers, `lib/`, tests |
| `tools/` | `sign_panel.py` (panel signature), `package.py` (release folder), `claims.py` (claims check), `release/README.md` (the first page of a download) |
| `docs/` | User guide, MCP reference, claims, known limitations |
| `skills/` | The published skill, `scenario-after-effects/SKILL.md`, checked by `tools/validate_skills.py` |
| `site/` | The page for after-effects.scenario.com, with its media; the handbook is built from the docs when the site is published (`tools/handbook/`), and `tools/site_check.py` and `tests/site/` check it |
| `dist/` | The packaged release, built by `tools/package.py` |

## Tests

    python3 host/build.py --check && python3 host/build.py && python3 host/build.py --test && node --test host/test/*.test.js
    cd server && uv run --locked pytest -q
    cd panel && python3 build.py --check && node --test test/*.test.js
    cd server && uv run --locked pytest ../installer/tests -q -p no:cacheprovider

On 2026-12-27: bridge 254, server 456 (15 skipped), panel 740, installer 177 (1 skipped).

## Release and claims

A release is built, signed and attached to its draft by the release workflow once a maintainer approves it: [RELEASING.md](RELEASING.md). The same steps by hand, in order:

    python3 host/build.py               build the bridge
    python3 panel/build.py              copy the shared data into panel/shared/
    python3 tools/sign_panel.py         sign the panel (a release only: the signature is never committed)
    python3 tools/package.py            build dist/Scenario for After Effects <version>/, its .zip and .zip.sha256

Signing needs the certificate, its password and Adobe's ZXPSignCmd, never kept in the repository [C364]. Without the signing step the build is unsigned and its panel loads only with CEP debug mode on [C305]. Other commands:

    python3 tools/package.py --check    build in a temporary folder and compare with dist/
    python3 tools/claims.py --check     the claims table and the documents agree
    python3 tools/claims.py --count     claims per label
    uv run --no-project --python 3.12 tools/validate_skills.py
                                        the published skill: the specification, the house rules and the checks of scenario-labs/skills

## Documents

- [User guide](docs/USER_GUIDE.md), with the agent setup guide in its "Agents" section
- [MCP reference](docs/MCP.md): the ten tools, generated from `catalog.py`
- [Known limitations](docs/KNOWN_LIMITATIONS.md) and [claims](docs/CLAIMS.md)
- [Privacy](PRIVACY.md), [Security](SECURITY.md), [Changelog](CHANGELOG.md)
- [The scenario-after-effects skill](skills/scenario-after-effects/SKILL.md) for an agent that uses the plugin's tools
- [Agent instructions](AGENTS.md) for anyone working on this code

## License

MIT: see [LICENSE](LICENSE). Third-party components are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
