<!--
The PR title becomes the squash commit header: type(scope): summary.
Use an imperative summary, no trailing period, and at most 120 characters.
Scopes: bridge, server, panel, installer, shared, tools, tests, live, site,
docs, spec, ci, deps, release, repo
(see tools/commitlint/commitlint.config.mjs).
Example: fix(panel): keep the button in view on short panels

Keep one concern per PR and the description short. Tick only checks you did;
leave the rest unticked without comment. Never claim review, results or
authorization that has not happened.
-->

## What does this PR change?

<!--
One to three sentences: the problem and what changes. Add a before/after only
for a behavior change. Name any action needed after merge and any known gap.
Closes #n for complete issue scope; Refs #n otherwise, saying what remains.
Show a visible change with screenshots of the panel, before/after for UI.
-->

## Validation

- [ ] The four suites of `AGENTS.md` pass (bridge, server, panel, installer); commands and counts are listed below.
- [ ] `python3 tools/claims.py --check`, `python3 tools/public_check.py` and the generator's `--check` pass.
- [ ] A change to a shipped file under `panel/` was signed again (`python3 tools/sign_panel.py`), or the description says the signature is left to the maintainers.
- [ ] Panel or After Effects changes were tried in After Effects; After Effects and OS versions are listed, with before/after screenshots of the panel for UI.
- [ ] Each claim says how it was checked (*verified live*, *tested offline* or *not tested*) and has its row in `docs/CLAIMS.md`; any paid run had prior authorization for its project and budget.

Commands and results:

<!-- One line per command run and its result. Keep the line above: it stops
GitHub merging this list into the checklist. -->

## Public content

- [ ] No credentials, signed URL query strings, or private account, project, job or asset IDs are included.
- [ ] No machine paths, personal or customer names, email addresses, agent session IDs or spend anecdotes are included.

## Rules

- [ ] The rules of `AGENTS.md` still hold: one Edit > Undo step per action, no tool saves, closes or opens a project, agent changes need the person's switch, a price check before every paid request.
- [ ] Scenario keys go only to Scenario's API and are never printed, logged or committed; the local server still holds no credential.
- [ ] No unrelated version or changelog edits; documentation matches the resulting behavior.

## Authorship and licensing

- [ ] Human review of the complete diff is recorded before merge.
- [ ] Adopted third-party code or assets keep their compatible licenses and attribution; original contributions are licensed under MIT, the repository license.

<!-- If an agent contributed, name the harness and keep accurate co-author
trailers on commits and in the final squash message. -->
