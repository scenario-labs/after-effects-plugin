# Contributing to Scenario for After Effects

Thanks for helping. This guide covers what a pull request needs; the commands, rules and layout live in [AGENTS.md](AGENTS.md), which people and coding agents both follow.

## Before you start

- For anything larger than a small fix, open a change request first ([issue chooser](https://github.com/scenario-labs/after-effects-plugin/issues/new/choose)) so the approach can be agreed before you write it.
- Read the rules in `AGENTS.md`. Every change keeps them, above all: one Edit > Undo step per action; no tool saves, closes or opens a project; an agent's change needs the person's switch in the panel; a Scenario key or secret is never printed, logged or committed; no code from the Scenario Blender plugin (GPL-3.0) or from third-party projects.

## Set up

- macOS, git, Python 3.11 or later, Node.js 22 and [uv](https://docs.astral.sh/uv/). The bridge and the panel have no dependency to install; `uv` installs the server's packages from `server/uv.lock` on the first run.
- After Effects is not needed for the suites: they run against a fake After Effects and a fake Scenario API, and reach no network, keychain or agent client.
- For the commit checks: Node.js 22.12 or later, then `npm ci --prefix tools/commitlint --ignore-scripts`.

## Run the checks

The four suites (bridge, server, panel, installer) and the three checks, from the repository root. The bridge is built first: the built files are not in the repository, and the installer suite needs them.

    python3 host/build.py --check && python3 host/build.py && python3 host/build.py --test && node --test host/test/*.test.js
    (cd panel && python3 build.py --check && node --test test/*.test.js)
    (cd server && uv run --locked pytest -q)
    (cd server && uv run --locked pytest ../installer/tests -q -p no:cacheprovider)
    (cd server && uv run --locked python -m scenario_after_effects.gen --check)
    python3 tools/claims.py --check
    python3 tools/public_check.py

CI runs the same commands on macOS. They have not been run on Linux or Windows.

Two things CI cannot do for you:

- **Live checks.** `tests/live/` drives a running After Effects and is not part of the suites. A claim labeled *verified live* names a record the maintainers keep outside this repository; a contributor's change is *tested offline* or *not tested* until a maintainer runs it live.
- **Paid runs.** No suite spends Creative Units. Any paid run needs authorization for its project and budget first.

## Commits and pull requests

- Branch from `main`. Pull requests are squash-merged: the PR title becomes the commit header, so it follows Conventional Commits with a scope from `tools/commitlint/commitlint.config.mjs`, for example `fix(panel): keep the button in view on short panels`. CI checks every commit message with that config, and the title with the same rules and no exception for "Merge ..." or "Revert ..." headers (`tools/commitlint/pr-title.config.mjs`): to revert, title it `revert: <the reverted title>`.
- Write the pull request title as a Conventional Commit people can read: release-please turns the titles into the changelog. Do not edit version fields or the generated part of `CHANGELOG.md` ([RELEASING.md](RELEASING.md)).
- Keep one concern per pull request and fill the template briefly: the checks you ran with their counts, any action needed after merge and any known gap. Tick only what you ran.
- Say how each claim was checked, as the docs do (*verified live*, *tested offline* or *not tested*), and add or update its row in `docs/CLAIMS.md`.
- Never edit `docs/MCP.md` or `shared/catalog.json` by hand: they are generated from `server/src/scenario_after_effects/catalog.py`. After a change to the catalog, also refresh `tests/mcp/tools.json`, the snapshot of the server's tools that CI checks against Scenario's MCP standard: `cd server && UPDATE_MCP_SNAPSHOT=1 uv run --locked pytest -q tests/test_mcp_snapshot.py`.
- Show panel changes with before/after screenshots, attached to the pull request rather than committed.
- The repository is public: no machine paths, personal or customer names, email addresses, secrets or em dashes. `python3 tools/public_check.py` checks what it can.

## Coding agents

Agents follow AGENTS.md. Name the harness in the pull request and keep accurate co-author trailers on commits and in the squash message. A person reviews the complete diff before merge.

## Licensing

The repository is under the [MIT License](LICENSE). By contributing, you agree that your contributions are licensed under the same terms. What the local server depends on is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and pinned in `server/uv.lock`; the commit checks under `tools/commitlint/` run in CI and on contributors' machines only and ship in no release. Code or assets adopted from elsewhere keep their compatible license and attribution.
