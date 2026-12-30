# Working on Scenario for After Effects

Instructions for anyone, person or AI agent, who changes this code. Read [README.md](README.md) first, then [docs/MCP.md](docs/MCP.md) for the tool contract and [docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md) for what is not done.

## Rules

- **No release without the maintainers.** No published release, no submission to Adobe or to any store, without the maintainers' word.
- **Signing is the maintainers' step.** Never run `python3 tools/sign_panel.py` to sign the panel or to make a certificate, and never read the signing folder (`../signing/`, or the folder `SCENARIO_AE_SIGNING_DIR` names), its certificate or its password, without the maintainers' word. A panel signed with the project's certificate loads in After Effects with CEP debug mode off.
- **No install outside this folder.** Copying the bridge into After Effects' Startup scripts folder, a panel into a CEP extensions folder, or an entry into an AI client's configuration all count as installs and need the owner's word. Turning on CEP debug mode counts too.
- **Never launch, quit or close After Effects** without the owner's word, and never stop it with a signal. Another session may be using it.
- **Never `rm`.** Move what goes to an `archive/` folder; keep earlier versions of a document in `versions/`.
- **Never run the real server against the real home folder.** Tests use temporary folders; the installer trial ran with `HOME` set to a scratch folder.
- **Installer tests never reach the real machine.** They run only copies of the scripts in which `/usr/bin/security`, `/usr/bin/pgrep` and `/usr/bin/curl` are stand-ins and the search for `claude` and `codex` is cut to the scratch home; `run()` refuses a script that still names a real tool. `security` does not follow `HOME`, so a scratch home alone does not keep a test off the real keychain. No test may reach the real keychain, process list, downloads or agent clients. The server's mailbox is `~/Library/Application Support/Scenario/After Effects/`, and a server started there talks to a real After Effects if one is running.
- **No code from the Scenario Blender plugin** (GPL-3.0) or from third-party projects. Adobe's bundled plugins may be read for their interface only.
- **Never print, log or commit a Scenario key or secret.** The panel's redactor and the tests check this; keep it so.
- **Every claim is labeled** "verified live", "tested offline" or "not tested", with its row in [docs/CLAIMS.md](docs/CLAIMS.md). A "verified live" row names its record under `evidence/live/`, which the maintainers keep outside this repository: what ran in After Effects 27.0x78 on 2026-11-26 is listed in `evidence/live/README.md`, and nothing else may carry that label. Write what the build does, nothing more.
- **One Edit > Undo step per action**, and never leave the person's project dirty by surprise, saved, closed or replaced.
- **No em dashes** in documents or strings: use commas, colons or periods.
- **Every https request of the panel passes `rejectUnauthorized: true`.** `python3 panel/build.py --check` refuses an https request without it, and a certificate check turned off anywhere under `panel/`.

## Layout

    host/src/*.jsx        the bridge, in name order: head, JSON, core, schema, session, capture, tags,
                          read tools, changing tools, panel calls, bridge loop, test hooks (95_test.jsx), tail
    host/build.py         builds host/dist/scenario_after_effects.jsx (release) and .test.jsx (fault build)
    host/test/            the bridge suite (node --test), with fakehost.js, a fake After Effects
    server/src/scenario_after_effects/
                          catalog.py (the tool contract), gen.py, server.py, tools.py (read tools),
                          tools_change.py (changing tools), calls.py, mailbox.py, probe.py, media.py,
                          gates.py, envmap.py, paths.py, validate.py, cli.py
    server/tests/         the server suite (pytest), with a fake bridge in conftest.py
    panel/                index.html, adapter.js (the only file that touches CEP and Node), page/view.js,
                          core/ (controller, auth, money, jobs, scenario, models, texts.js), shared/ (copies)
    panel/test/           the panel suite (node --test), with a fake Scenario API and a fake bridge
    shared/               catalog.json, errors.json, models.json, scenario-api.json
    installer/            the macOS .command scripts, the Windows .ps1 scripts (never run), lib/scenario_install.py
    installer/tests/      the installer suite, the claims check's own tests and the skills check's (pytest)
    tools/                package.py, claims.py, sign_panel.py, public_check.py (nothing out of place in a public
                          repository), commitlint/ (the commit message check, for CI and contributors), site_check.py,
                          handbook/ (builds the site's handbook from the docs), release/stamp-site.js (fills the page
                          with the release), release/check-live.js (the site serves that release), site_proxy/ (the Vercel project in front of the site), validate_skills.py
                          (the published skills: the Agent Skills specification and the house rules)
    .github/              issue forms, the pull request template, dependency updates and the workflows
                          (CI, commit and title checks, links, Scorecard, release-please, public changelog,
                          the Plugins project board)
    .agents/skills/       the pull request skills shared by Scenario's repositories (pr-summary, pr-squash-message,
                          pr-handle-comments), linked from .claude/skills/; copies, kept identical across repositories
    skills/               the published skill, scenario-after-effects/SKILL.md: what an agent needs to use the local
                          server's tools; installed with the skills CLI, in no release (see "The published skill")
    tests/live/           the live test driver (live.py and its scripts: dump.jsx, fixture.jsx, undo.jsx, panelcall.jsx); it runs against the real After Effects,
                          so only on the owner's word; its records go to evidence/live/, outside this repository
    docs/                 USER_GUIDE.md, MCP.md (generated), CLAIMS.md, KNOWN_LIMITATIONS.md
    site/                 the page for after-effects.scenario.com (index.html) and its media; checked by tools/site_check.py
    tests/site/           the site's tests (node --test): the page, the stamp, the handbook builder and the proxy
    tests/mcp/            tools.json: the server's instructions and tools/list as it sends them, for CI's mcp-check
    dist/                 the packaged release; dist/archive/ keeps earlier builds

## Single sources of truth

- **`server/src/scenario_after_effects/catalog.py`** holds the tool contract: names, classes, inputs, outputs, errors, time limits, the panel's own calls. `cd server && uv run python -m scenario_after_effects.gen` writes `shared/catalog.json`, `docs/MCP.md` and the generated lists of `shared/errors.json`; add `--check` to fail when one is out of date. Never edit `docs/MCP.md` or `shared/catalog.json` by hand.
- **`shared/errors.json`** holds every error type and its message. Edit only `format`, `shape` and each `message`; `tools` and `used` are generated.
- **`shared/models.json`** holds the models the panel offers, per kind, the first being the default. No price lives there: every price comes from a price check.
- **`panel/shared/`** holds copies of `shared/models.json` and `shared/scenario-api.json` and `version.json`, so the panel folder is complete by itself. `python3 panel/build.py` refreshes them; `python3 panel/build.py --check` fails when a copy is stale or a content rule is broken (no `innerHTML`, no `eval`, the content security policy word for word, no `.debug` file).
- **`panel/core/texts.js`** holds the panel's sentences. Some status words are built in `models.js`, `money/charges.js` and `controller.js`; prefer adding to `texts.js`, so the guide and the tests quote the same words.
- **`host/build.py`** reads `shared/catalog.json` and `shared/errors.json`, so the bridge and the server cannot drift.

## The four suites

Run all four before calling a change done, and say the counts. Each line starts from the repository root; the first one builds the bridge, which the installer suite needs.

    python3 host/build.py --check && python3 host/build.py && python3 host/build.py --test && node --test host/test/*.test.js
    (cd server && uv run --locked pytest -q)
    (cd panel && python3 build.py --check && node --test test/*.test.js)
    (cd server && uv run --locked pytest ../installer/tests -q -p no:cacheprovider)

Counts on 2026-12-27: bridge 254, server 456 (15 skipped), panel 740, installer 177 (1 skipped). The installer suite's `test_the_table_of_this_build_passes` runs the claims check. The server suite takes about a minute; each server test has a limit of 120 s (`server/tests/conftest.py`), past which that test fails and the run goes on.

## Checks, commits and pull requests

Three checks run beside the suites, each from the repository root: `cd server && uv run --locked python -m scenario_after_effects.gen --check` (generated files up to date), `python3 tools/claims.py --check` (the claims table) and `python3 tools/public_check.py` (no machine path, email address, private pointer or em dash in a tracked file). CI (`.github/workflows/ci.yml`) runs the four suites and the three checks on macOS for every push and pull request; it builds the bridge first, since `host/dist/` is not in the repository and the installer suite needs it. Its `skills` job runs a fourth check, `uv run --no-project --python 3.12 tools/validate_skills.py` (see "The published skill").

The server meets the shared MCP standard of Scenario plug-ins (`policy/mcp.md` in scenario-labs/components, MCP-1 to MCP-7): a title and the four hints on every tool, a description of at most 2,048 characters with a `Returns:` line and no `Args:` block, every argument described in its `inputSchema` (snake_case, at most 4,500 B per schema), instructions of at most 2,048 characters [C402]. `server/tests/test_mcp_snapshot.py` runs the server over stdio and fails when `tests/mcp/tools.json` differs from its instructions and `tools/list` [C403]; after a change to the catalog, refresh it with `cd server && UPDATE_MCP_SNAPSHOT=1 uv run --locked pytest -q tests/test_mcp_snapshot.py` and commit it. CI's `mcp-check` job runs the standard's check on that file, at the components release pinned by commit [C404]. `tools/list` sends `provenance` as one described object, which keeps `import_result` within 4,500 B; the server checks every field of it, and a refusal names the field [C405].

The repository is public: no machine paths, personal or customer names, email addresses, internal decision numbers or secrets, in code, documents, commit messages or pull requests. Pull requests are squash-merged, so a pull request title is a Conventional Commit with a scope from `tools/commitlint/commitlint.config.mjs` (for example `fix(panel): keep the button in view on short panels`), and CI checks the title and every commit message. [CONTRIBUTING.md](CONTRIBUTING.md) has the rest. The shared skills under `.agents/skills/` write a pull request's description, its squash message and the answers to its review comments; their commitlint here is `tools/commitlint/node_modules/.bin/commitlint --config tools/commitlint/commitlint.config.mjs`.

## The bridge and the fault build

`host/build.py` joins `host/src/*.jsx` in name order into one ExtendScript file and wraps them in its one function scope, `(function (g) { ... })($.global)`. Each source file stays valid JavaScript by itself, so that code scanning can parse it [C399]: the wrapper lives in the build, not in `00_head.jsx` and `99_tail.jsx`, and a value the build fills in outside a string is written `/*@NAME@*/null` or `/*@NAME@*/0`. The release file (`host/dist/scenario_after_effects.jsx`) leaves out `95_test.jsx` and is refused when it holds anything a user plugin must not do: saving, closing, opening or creating a project, quitting After Effects, and the other calls the release check lists. `python3 host/build.py --test` writes `host/dist/scenario_after_effects.test.jsx`, the fault build: the same code with `95_test.jsx`, which exposes the kit to the tests and adds fault points where a failure can be forced in the middle of a tool. The host suite runs against both files. A claim about a forced failure is made on the fault build and says so.

The bridge runs only as the copy in After Effects' Startup scripts folder, polls the mailbox, takes one job per tick, and answers through `outbox/`. Agent calls need the switches; panel calls never do.

## Adding a tool

1. Add it to `catalog.py`: name, class (read, capture or change), input schema, output, errors, time limit, and the host job or jobs it sends.
2. Run `gen` to regenerate `shared/catalog.json`, `docs/MCP.md` and `shared/errors.json`. Write any new error message in `shared/errors.json`.
3. Write the server side in `tools.py` (read) or `tools_change.py` (change): check paths and files before any job, send jobs through `calls.py`, answer within the call limit with `still_running` when needed.
4. Write the bridge side in `host/src/60_tools_read.jsx` or `70_tools_change.jsx`. A changing tool opens one undo group named `Scenario agent: <action>`, needs the first switch when an agent calls, and is taken back by one Edit > Undo on failure.
5. Add tests on both sides, including a forced failure on the fault build and the refusal with the switch off. `server/tests/test_round2.py::test_every_tool_lists_every_error_its_jobs_can_answer` and the bridge's catalog tests catch a missing error type.
6. Run the four suites, refresh `tests/mcp/tools.json` (above), update the guide's "Agents" section and the published skill, add the claim rows in `docs/CLAIMS.md`, and add a line to `CHANGELOG.md`.

## The published skill

`skills/scenario-after-effects/SKILL.md` is read by agents that use the plugin, not by people who change it. `npx skills add scenario-labs/after-effects-plugin --skill scenario-after-effects` installs it [C440]; no release holds it [C158].

- **Sources.** Every tool, input, state, error and limit the skill states is in `docs/MCP.md`, `docs/USER_GUIDE.md` or `docs/KNOWN_LIMITATIONS.md`. Generation belongs to hosted Scenario MCP and to the skills of scenario-labs/skills: the skill names them and teaches none of their steps beyond the price check and the download. It teaches no other way into After Effects than the local server's tools.
- **Home.** The skill depends on the plugin, so it lives here and not in scenario-labs/skills: one pull request changes a tool and the text that teaches it. The writing rules are those of that repository's `AGENTS.md`, and a new or reworked skill passes its application test (`docs/application-test.md` there) before it merges.
- **Format.** Agent Skills (agentskills.io), wrapped by the prettier settings of scenario-labs/skills. The frontmatter is `name`, `description` and `license`, nothing else; the description starts "Use when", names when to load the skill and stays under 500 characters; the body opens on an Overview and holds a Quick reference, one worked example run end to end and Common mistakes, with 1000 words as the aim and never past 2500. It names no generative model, and every approval and paid step says what happens with no person to ask.
- **The check.** `uv run --no-project --python 3.12 tools/validate_skills.py` runs the Agent Skills reference validator, skills-ref, at the commit its header names, then the house rules above, then the style, supporting files, formatting and spelling checks of scenario-labs/skills, at the commit `SKILLS_COMMIT` names and on a temporary copy of that repository [C439]; it needs git, Node.js, pnpm and the network. `python3 tools/validate_skills.py --house` runs the house rules alone. The installer suite holds them too, and checks the skill against `shared/catalog.json` and `shared/errors.json`: the ten tools are named, each input written in a call is an input of that tool, each error type and call state exists [C438]. A tool renamed in the catalog makes that test fail until the skill follows.
- **No claim ids.** The skill is loaded into an agent's context, where an id is noise. It states nothing that the documents above do not carry with their ids, and the test above holds it to the catalog.

## The site

after-effects.scenario.com is published as photoshop.scenario.com is. `site/index.html` is the page, a single file with its styles and script inside, and `site/media/` holds what it shows (the three films, the step clips, screenshots, the illustrated guide as a PDF with its page pictures, one 3D model and its viewer). The handbook under `/handbook/` is not in `site/`: `node tools/handbook/build.js` builds it from `README.md`, `docs/USER_GUIDE.md`, `docs/MCP.md`, `PRIVACY.md`, `SECURITY.md`, `docs/KNOWN_LIMITATIONS.md` and `CHANGELOG.md`, as a web page, one HTML file that works offline, and a PDF printed by Chrome (`--no-pdf` skips it). It leaves the claim ids out; a change to those documents reaches the handbook at the next publish. The page's and the handbook's only requests to another host are the fonts [C395].

- **Publishing.** `.github/workflows/pages.yml` runs when a release is published, after each release-please run, on a push to `main` that changes the page, the handbook's documents or its builders, and by hand. It takes the page and the documents from the newest published release, fills the page's `{{version}}` with `tools/release/stamp-site.js`, builds the handbook, adds the release's zip and its `.zip.sha256` under `download/` once its SHA-256 and its build attestation check, and publishes to GitHub Pages [C397]. Its last job, `tools/release/check-live.js`, fails the run when Pages does not serve that version within five minutes [C445].
- **The proxy.** The Vercel project in `tools/site_proxy/` holds the domain and forwards every path to the Pages address, so the repository has no CNAME file and Pages has no custom domain. It answers `/download/latest` with the latest zip and counts downloads ([PRIVACY.md](PRIVACY.md), "The website") [C398]. Vercel serves any other file in that folder instead of forwarding its path: keep it to `vercel.json` and `middleware.ts`.
- **The release switch.** Everything about getting the plugin (the download buttons, the version, the link to the release) carries `data-release` and stays hidden while `<html data-released="false">`, and the page search leaves it out. The page in the repository keeps it off and names the version only as `{{version}}`; the stamp turns it on when it fills the page with a release, and leaves it off before the first one [C396].
- **Checks.** `python3 tools/site_check.py` (every file the page names exists, the switch is off, no `href="#"`, no leftovers, no file over 50 MB, no long dash, no home folder path) and `node --test tests/site/*.test.js` (the proxy, the stamp, the check of the live version, and the handbook built from the docs with every link resolved). CI runs both.
- The films are drafts: a setup action is sometimes shown as a finished state with a caption, and they will be replaced when new takes are recorded. The hand-made handbook page this site first had is kept, as text, in `docs/archive/site-handbook.html.txt`.

## Packaging a release

`python3 tools/package.py` builds `dist/Scenario for After Effects <version>/`: the installers and uninstallers, the built bridge, the panel without its tests, the server's sources with its project and lock files, the installer's Python helper, and the documents. It writes `SHA256SUMS.txt` (the SHA-256 of every payload file and of both uninstallers), writes the panel's hash and the list's own SHA-256 into the installers, and writes `RELEASE.json` (name, version, the panel's hash, the list's hash, `signed`). It also makes a reproducible `.zip` of the folder and writes its SHA-256 beside it as `<name>.zip.sha256`; it prints that line, to publish apart from the download. A previous build, folder, zip and `.sha256`, goes to `dist/archive/`. `python3 tools/package.py --check` builds in a temporary folder, compares the folder and the zip with `dist/`, checks the release's `SHA256SUMS.txt` against its files, and writes nothing there. The panel's signature is not kept in the sources: `panel/META-INF/` and `panel/mimetype` are ignored by git, so a change to the panel never waits for a signature, and a build from the sources is unsigned (the package step says so and records `"signed": false`) [C54, C305]. A release is signed when it is built: the release workflow runs `python3 tools/sign_panel.py` once a maintainer approves it ([RELEASING.md](RELEASING.md)), and only a maintainer runs it by hand (see Rules). It uses Adobe's ZXPSignCmd 4.1.3 and a self-signed certificate; the certificate and its password are secrets of the `release` environment, and they and the tool are never in the repository [C364]. Once signed, any change to a shipped file under `panel/` (other than `panel/test/` and `panel/build.py`) breaks the signature, and `tools/package.py` refuses to build until the panel is signed again. Order for a signed build: `python3 host/build.py`, `python3 panel/build.py`, `python3 tools/sign_panel.py` (the maintainers' step), `python3 tools/package.py`. A download opens on `tools/release/README.md` and holds no developer README, no AGENTS.md and no `docs/archive/` [C365]. Rebuild after any change to the sources or the documents, then run the installer suite again.

A release starts from the release pull request that release-please keeps open; [RELEASING.md](RELEASING.md) has the steps, from merging it to publishing the draft. release-please sets the version in every file that holds it, listed under `extra-files` in `release-please-config.json`: a new file that names the version goes in that list, with a `x-release-please-version` marker on its line, or the version written `X.Y.Z` when the line is not one to bump.

## Claims

Every checkable fact in README.md, AGENTS.md, PRIVACY.md, SECURITY.md, docs/USER_GUIDE.md and docs/KNOWN_LIMITATIONS.md carries an id, and `docs/CLAIMS.md` has one row per id: claim, label, evidence. The guide puts its ids in an HTML comment at the end of each paragraph or list item, on the same line (`<!-- C12, C13 -->`); the other documents write `[C12]` in the sentence. The check reads both forms per line, refuses a test title found only in a document outside `evidence/`, and refuses a word written like an error type that is not a type of `shared/errors.json` (other names go in backticks) [C366].

    python3 tools/claims.py --check     exit 0 when the table and the documents agree
    python3 tools/claims.py --count     claims per label

A "tested offline" row names the test file in backticks and the test title in double quotes, found word for word in that file (a Python test by its function name). A "verified live" row must name a file under `evidence/` or `tests/live/`. The records under `evidence/` are kept by the maintainers outside this repository: in a clone without that folder the check takes such a path as named and reads nothing from it. A "not tested" row says in words what was read or not done. Ids C1 to C199 belong to the guide and are all used; C200 to C299 belong to PRIVACY.md and SECURITY.md; new ids of any document continue after the highest (C440 on 2026-12-27). The published skill carries no id: it states only what `docs/MCP.md` and the documents above already hold. Reuse an id only for the same claim; never renumber. When a test is renamed, run the check: it names every row that lost its evidence.

## What agents and people read since round 4

- An agent session starts with `scenario_status`: call it first, and read `project.token` from it. The token has a second sign, the saved project's path: a Save As of a saved project during a call answers `ProjectChanged` with nothing changed; the first save of an untitled project keeps the token [C347].
- `SwitchOff`, `NotConnected`, `ScriptingPrefOff` and `CommentFull` tell the agent what to ask the person; their texts are in `shared/errors.json`. `SwitchOff` says that only the panel sets the switch [C352].
- In what a person reads, the bridge is "the Scenario script in After Effects" [C344]. The panel's texts are in `panel/core/texts.js`: quote them from there, character for character, for example "After Effects is busy: close any open dialog or stop the preview." [C345].
