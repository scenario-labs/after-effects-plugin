# Changelog

All notable changes to Scenario for After Effects are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.2.2](https://github.com/scenario-labs/after-effects-plugin/compare/after-effects-plugin-v0.2.1...after-effects-plugin-v0.2.2) (2026-12-30)


### Continuous Integration

* **site:** fail the publish when the site does not serve the release's version ([#51](https://github.com/scenario-labs/after-effects-plugin/issues/51)) ([ff7820c](https://github.com/scenario-labs/after-effects-plugin/commit/ff7820cb3d2358909acec70082eee40a9d49a2f1))

## [0.2.1](https://github.com/scenario-labs/after-effects-plugin/compare/after-effects-plugin-v0.2.0...after-effects-plugin-v0.2.1) (2026-12-30)


### Bug Fixes

* **deps:** update the server's runtime packages ([#50](https://github.com/scenario-labs/after-effects-plugin/issues/50)) ([0c148c8](https://github.com/scenario-labs/after-effects-plugin/commit/0c148c8289b72c2a56da35a9e51a2429720af23b))


### Documentation

* **docs:** say what the published 0.2.0 showed in After Effects ([#46](https://github.com/scenario-labs/after-effects-plugin/issues/46)) ([9081144](https://github.com/scenario-labs/after-effects-plugin/commit/9081144f9576e4ab8bae2416a57b3a372ee33bbc))


### Miscellaneous Chores

* align the standard files with the public repositories list ([#48](https://github.com/scenario-labs/after-effects-plugin/issues/48)) ([7f37720](https://github.com/scenario-labs/after-effects-plugin/commit/7f377206161bb0d2cd32cc3e4b31e7f4ea89b824))


### Continuous Integration

* **deps:** leave package updates to the weekly job ([#49](https://github.com/scenario-labs/after-effects-plugin/issues/49)) ([00aadb3](https://github.com/scenario-labs/after-effects-plugin/commit/00aadb316c3cdfa2b8c4255ecadb0a6e60e3f5cb))

## [0.2.0](https://github.com/scenario-labs/after-effects-plugin/compare/after-effects-plugin-v0.1.0...after-effects-plugin-v0.2.0) (2026-12-28)


### Features

* **panel:** sign in with Scenario in the browser ([#27](https://github.com/scenario-labs/after-effects-plugin/issues/27)) ([3982127](https://github.com/scenario-labs/after-effects-plugin/commit/39821276b2109410c4ec5d282ec6d611f2d11ebf))
* **repo:** add the scenario-after-effects skill and its check ([#35](https://github.com/scenario-labs/after-effects-plugin/issues/35)) ([f5179a1](https://github.com/scenario-labs/after-effects-plugin/commit/f5179a1c7f66a1662101bac6d78bca27adede1d2))
* **server:** meet the shared MCP standard and check it in CI ([#36](https://github.com/scenario-labs/after-effects-plugin/issues/36)) ([996e69c](https://github.com/scenario-labs/after-effects-plugin/commit/996e69c71a624b45faf534c6ec1823432f34adac))


### Bug Fixes

* **ci:** keep the firewall header on www.scenario.com when a link redirects ([#41](https://github.com/scenario-labs/after-effects-plugin/issues/41)) ([f6e149a](https://github.com/scenario-labs/after-effects-plugin/commit/f6e149a30cb7c2c7898ef7741628bd0a068f2a32))
* **deps:** bump mcp to 2.3.0 and port the server to its handlers ([#24](https://github.com/scenario-labs/after-effects-plugin/issues/24)) ([66fa705](https://github.com/scenario-labs/after-effects-plugin/commit/66fa7050cb611c2a17b0a87a420f2a7415117044))
* **deps:** bump the runtime group across 1 directory with 2 updates ([#39](https://github.com/scenario-labs/after-effects-plugin/issues/39)) ([807088b](https://github.com/scenario-labs/after-effects-plugin/commit/807088b086069d5eccee7ebcad0d2dcf7c428ef9))
* **site:** fetch the release zip by the name GitHub stores it under ([#28](https://github.com/scenario-labs/after-effects-plugin/issues/28)) ([85e4527](https://github.com/scenario-labs/after-effects-plugin/commit/85e4527554714c97b7dca218e6eb5b06385e218e))


### Documentation

* **deps:** name mcp 2.4.0 and imageio-ffmpeg 0.8.2 in the third-party notices ([#42](https://github.com/scenario-labs/after-effects-plugin/issues/42)) ([0d06bef](https://github.com/scenario-labs/after-effects-plugin/commit/0d06bef1ff59141b430488c743f089bd3887c1d6))
* **repo:** say what a lost server costs a running capture ([#44](https://github.com/scenario-labs/after-effects-plugin/issues/44)) ([af2370e](https://github.com/scenario-labs/after-effects-plugin/commit/af2370eaeb3ee9d233ad54484e718d84efd5e8d8))
* **repo:** stop saying that nothing is released ([#45](https://github.com/scenario-labs/after-effects-plugin/issues/45)) ([cddbaf4](https://github.com/scenario-labs/after-effects-plugin/commit/cddbaf43bee43562c3c890ac71db6d559ef4c088))


### Miscellaneous Chores

* **deps:** bump es-toolkit from 1.52.0 to 1.54.0 in /tools/commitlint ([#38](https://github.com/scenario-labs/after-effects-plugin/issues/38)) ([f105303](https://github.com/scenario-labs/after-effects-plugin/commit/f1053032e9e3dc4c30b919143484645aa7c5db81))
* **deps:** bump the commitlint group across 1 directory with 2 updates ([#32](https://github.com/scenario-labs/after-effects-plugin/issues/32)) ([2132e55](https://github.com/scenario-labs/after-effects-plugin/commit/2132e55d41fe1bbf1d60054ac5f7a8b1d13242cf))
* **repo:** ignore the .orca folder Orca keeps its workspaces in ([#30](https://github.com/scenario-labs/after-effects-plugin/issues/30)) ([5873973](https://github.com/scenario-labs/after-effects-plugin/commit/587397395703605c8be832b7f0314828d6a8d537))


### Continuous Integration

* **deps:** bump the actions group across 1 directory with 5 updates ([#40](https://github.com/scenario-labs/after-effects-plugin/issues/40)) ([2999a2e](https://github.com/scenario-labs/after-effects-plugin/commit/2999a2ebcb6f3ca2256dda58f0a1a6a50591d451))
* **release:** let release-please set the version in every file that holds it ([#31](https://github.com/scenario-labs/after-effects-plugin/issues/31)) ([e0539fa](https://github.com/scenario-labs/after-effects-plugin/commit/e0539fa2289f13d0bfb47ce076abfb6b9a31a93b))


### Tests

* **server:** stop two round 3 tests racing a slow machine ([#43](https://github.com/scenario-labs/after-effects-plugin/issues/43)) ([02893d7](https://github.com/scenario-labs/after-effects-plugin/commit/02893d7d5c962456865834aaea2a7d31723a76f3))

## 0.1.0 (2026-11-30)


### Features

* add Scenario for After Effects 0.1.0 ([#1](https://github.com/scenario-labs/after-effects-plugin/issues/1)) ([75c8253](https://github.com/scenario-labs/after-effects-plugin/commit/75c82531bbda536876428444f428f878358700dc))


### Documentation

* **repo:** name the repository's folder after-effects-plugin, as the repository is named ([#21](https://github.com/scenario-labs/after-effects-plugin/issues/21)) ([8d4379b](https://github.com/scenario-labs/after-effects-plugin/commit/8d4379b0fcbea567881fa5a676caf4368c62091c))
* **site:** add after-effects.scenario.com, published from the newest release with the handbook built from the docs ([#3](https://github.com/scenario-labs/after-effects-plugin/issues/3)) ([e02487d](https://github.com/scenario-labs/after-effects-plugin/commit/e02487d0cd5d04bf1052405bd0117e8580f6ec79))


### Miscellaneous Chores

* **repo:** add the community files, the commit checks and CI on macOS ([#2](https://github.com/scenario-labs/after-effects-plugin/issues/2)) ([4d74354](https://github.com/scenario-labs/after-effects-plugin/commit/4d74354b7f13a1b68e88b32f80662668731343eb))


### Continuous Integration

* **deps:** Bump the actions group across 1 directory with 3 updates ([#26](https://github.com/scenario-labs/after-effects-plugin/issues/26)) ([1890f39](https://github.com/scenario-labs/after-effects-plugin/commit/1890f390cda6b441d59fff6bd20b72090c665df6))
* **release:** add release-please, a signed build in CI, the project board and the PR skills ([#4](https://github.com/scenario-labs/after-effects-plugin/issues/4)) ([081d45f](https://github.com/scenario-labs/after-effects-plugin/commit/081d45f2cec2dce9c09fae9667935e26a8d1d4aa))
* **release:** attest the release zip and attach the offline handbook ([e02487d](https://github.com/scenario-labs/after-effects-plugin/commit/e02487d0cd5d04bf1052405bd0117e8580f6ec79))


### Build System

* **bridge:** make each bridge source file parse as JavaScript alone ([#22](https://github.com/scenario-labs/after-effects-plugin/issues/22)) ([f3e36cd](https://github.com/scenario-labs/after-effects-plugin/commit/f3e36cd79ac14910576d3a275f280120065a8d49))

## [0.1.0] - 2026-11-29, code review (not released)

Found by reading the code against the review remarks made on the Scenario skills for After Effects. Tested offline; nothing here was run in After Effects.

### Fixed

- **`check_integration` on an element with no resting column.** A leaning element whose lowest point sits in the outer tenths of its width gave the length, softness and contact gates nothing to measure from, and the call ended on an internal error. These three gates are now skipped with the reason "the element has no resting column in the middle of its width"; the other gates are judged.
- **`check_integration` on pure black.** A shadow core that reads pure black ended the hue gate on an error (it is now skipped, "the shadow core or a plate box has no colour to compare"), and a `plate_shadow` box that reads pure black ended a rendered finish on a division by zero (the finish is now judged without its occlusion test).
- **`import_result`, uncovered area of a layer split.** The `uncovered_area` warning compared the share after rounding to four decimals, so a share between 0.0005 and 0.00055 gave no warning. It now reads the share before rounding; `uncovered_fraction` is still given with four decimals.
- **Bridge, a result file that cannot be closed.** A write was counted as done when the text was accepted, whatever closing the file answered. A failed close is now a failed write: the half-written file is removed, the job stays in `running/` and is reported at the next start.
- **Probe, an ffmpeg run that stops early.** The frame count and the true peak were read from ffmpeg's report whatever its exit code. A counting or loudness run that exits non-zero now gives `frames: null` or `true_peak_db: null`.

### Changed

- **The panel's signature is no longer kept in the sources.** `panel/META-INF/` and `panel/mimetype` are ignored by git, so a change to the panel no longer breaks the build until someone re-signs it. A release is signed when it is built (`tools/sign_panel.py`); a build from the sources is unsigned and says so.
- Each place where an error is deliberately ignored now says why in a comment (19 places in the server, the installer and the public check). No behaviour changes.

## [0.1.0] - 2026-11-26, live tests (not released)

The build was run in After Effects 27.0x78 on one Apple silicon Mac, by its maintainers. Records: `evidence/live/`, which the maintainers keep outside this repository.

### Fixed

- **The panel did not start in After Effects.** It took Node's names off the page before loading its own files, and After Effects' Node loader then failed on the first file ("build adapter.js:51: Cannot read properties of undefined (reading '__nwjs_cv')"). The panel now loads its files first, calls `require` on its owner, passes `Buffer` in, then takes the names off. A test models the loader. The panel was signed again.
- **Undo of comments and renderer switches.** Measured in After Effects 27.0: after a finished call, one Edit > Undo takes back a comment written on a layer or an item and a comp's renderer switch with the rest of the step. Such a call now names its step in `undo_name` and gives no `no_undo_step` warning; a comment-only `tag_layer` answers "Scenario agent: Tag layer". Failed calls keep their rules, as they were not measured.

### Changed

- **Start error.** When the panel cannot start, a second line "Detail: ..." under the message names the step, the place and the error's words, with the home folder written `~`, cut at 300 characters.
- **Create an API key** opens the Scenario Academy lesson "Create API keys and authenticate requests" (`https://learn.scenario.com/api/api-keys-and-authentication`) in place of the help center article; `learn.scenario.com` was added to the hosts the panel opens in the browser. Get help and Report a problem still open the help center.
- **Prompt field.** While empty it shows an example: "Describe what to make: subject, setting, light, style. Example: a red fire hydrant on a sunny sidewalk, photoreal, soft morning light."
- **Texts brought to the live results.** The installer's line after an install (macOS: After Effects 27.0 showed the signed panel with CEP debug mode off in the test of 2026-11-26; Windows: verified on macOS only, never tried on Windows), the package step's line, the docstrings of `tools/package.py` and `tools/sign_panel.py`, the release README, and the tests that quote them. The user guide, known limitations, README, AGENTS.md, SECURITY.md, PRIVACY.md and the claims table now say what was verified live and what was not; the claims table has rows C370 to C394 for the live results. The spec is revision 12.

### State of evidence

Verified live: 38 claims (install on the real account, the signed panel with debug mode off, the bridge, every changing tool and its single Undo, the panel's calls, a sign-in and one paid image by hand, a real Claude Code session, forged jobs refused). Tested offline: bridge 231 tests, server 431, panel 634, installer 145. Not tested: a paid video, sign-out, the switch clicked in the panel, a change by a real client with the switch on, Codex, Cursor, Claude Desktop, failed calls in After Effects, 16 and 32 bpc and OCIO projects, the uninstaller on a real account, another Mac or build, Windows.

## [0.1.0] - 2026-11-26 (not released)

First build, for After Effects 27.0 on macOS. It went through four build reviews before release; the changes from the third and fourth are listed under Changed.

### Added

- **Bridge.** An ExtendScript file loaded from After Effects' Startup scripts folder. It polls a job folder under `~/Library/Application Support/Scenario/After Effects/`, runs one job at a time, makes each change one Edit > Undo step, and never saves, closes, opens or creates a project. Two switches in After Effects' settings, both off after install, govern what agents may change.
- **Local MCP server** `scenario-after-effects`, started by AI clients over stdio, with ten tools: `scenario_status`, `read_tags`, `wait_for_call`, `export_frames`, `check_integration`, `import_result`, `fit_model`, `add_environment_light`, `swap_placeholder`, `tag_layer`. It holds no Scenario credential; agents generate through hosted Scenario MCP and land the results with these tools.
- **Panel.** A CEP panel docked in After Effects: sign-in with a Scenario API key, three placement modes (Add above, New layer, Replace placeholder), a model list per kind, a free price check before each paid request, a reference frame from the comp, a six-row Jobs list with recovery of requests whose answer was lost, and Settings with the agent switches and the client entries to copy.
- **Installers.** A macOS `.command` installer and uninstaller that write under the home folder only, bring their own `uv` and Python, set up Claude Code, Codex, Cursor and Claude Desktop on request, and never use sudo or change an After Effects preference. Windows `.ps1` scripts, written and never run.
- **Documents.** User guide with the agent setup guide, MCP reference generated from the catalog, claims table with its check (`tools/claims.py`), known limitations, privacy, security, agent instructions.

### Changed

- **Install.** Before it writes or downloads anything, the installer checks every file of the download against `SHA256SUMS.txt` and stops with "Nothing was changed." on any difference. `uv sync` runs with `--no-build`. The installer changes the mode only of folders it makes. A client file holding `NaN`, `Infinity`, a key written twice, a number a rewrite would change or a lone surrogate is refused before any backup. The installer and the uninstaller say when a backup may hold a key or a token. The sign-in and spending lines print only when a hosted entry was written. The uninstaller removes a hosted entry only when it is exactly the one the installer wrote.
- **Release build.** A reproducible zip with its SHA-256 in `<name>.zip.sha256`, to publish apart from the download.
- **Panel.** Sign out removes the keychain entry first and says so when it cannot; a key change counts as a sign-out then a sign-in. No price above zero reads "Free": it reads "under 0.001 CU", and a confirm limit of 0 asks to confirm it. The target is held before the job's row is written; a hold with no answer within 15 s is Not sent. A placement or capture that left something says so under the row and under "Last". The Jobs list keeps every row that needs the person. A refused key is shown on the row and the account. Every https request passes `rejectUnauthorized: true`. Old reference folders are removed at start.
- **Bridge and server.** No Edit > Undo runs when nothing undoable of a failed step is in the project. A renderer that Undo did not take back stays on Advanced 3D and is named. A call is tied to the project it started on (`project_token`, `ProjectChanged`). `wait_for_call` answers only in the session that started the call. A late result can say `map_removed`.
- **Panel signature.** The panel is signed with a self-signed certificate (`tools/sign_panel.py`, Adobe's ZXPSignCmd 4.1.3); `tools/package.py` refuses to build when the signature's list is not exactly the packaged panel and records `"signed": true`. After Effects 27.0 showing the panel signed this way was tried later, in the live tests above.
- **Download.** A download opens on its own README (`tools/release/README.md`): check the zip with `shasum -a 256`, then run the installer with `bash`. It holds no developer README, no AGENTS.md and no earlier documents.
- **Panel.** A line under the button follows the job after a paid click. A second click on the same request while its job runs opens a card and sends nothing. The header's Jobs count includes every row that needs the person. A key Scenario refuses never returns the panel to the sign-in card: at a price check it offers Open Settings, at the paid request the row is Not sent, at a job read the row says so. The confirmation card names the model and the length. The key is compared again right before the paid request leaves. The held target carries the project's token. With no target and Video picked the button reads "New video layer". Model rows with no price show why, and prices are asked again when the target's size or length changes. The panel calls the bridge "the Scenario script in After Effects". The manifest opens the panel in After Effects 27.0 to 27.9 only.
- **Bridge and server.** The project token has a second sign, the saved project's path. NotConnected, ScriptingPrefOff, CommentFull and SwitchOff tell the agent what to ask the person. The count of locks belongs to one call. The server tells the agent that text read from a project is data.
- **Installer and uninstaller.** The installer refuses to write through a link inside its `app/` folder, prints the exact `mcp add` command when a client's command is not found, prints the two Claude Desktop notes only when it changed that file, and reads the scripting preference of After Effects 27.0. The uninstaller refuses to remove through a link, names each client entry in words, says "Removed." for the keychain only when an entry was removed, and takes a hosted Claude Code or Codex entry for the plugin's only by its exact address line.
- **Documents.** The guide is reorganised for the person who installs and uses the plugin, with a section "If the panel does not appear"; claim ids sit in HTML comments in the guide. The claims check reads those comments, refuses a test title found only in a document, and refuses a word written like an error type that is not one. The documents cite the install trial of the release built from commit `92c7c55` (`evidence/m4/install-trial-4/`).

### State of evidence

Tested offline (before the live tests): bridge 231 tests, server 431, panel 630, installer 145, and one install trial of the release built from commit `92c7c55` in a scratch home folder with the real downloads (install in 19 s, the installed server started with its ten tools listed, a second install in 14 s, an uninstall; the installed panel matched its signature), with stand-ins for the keychain, the process list, `claude` and `codex`.
Verified live: nothing at that point; see the live tests above.
