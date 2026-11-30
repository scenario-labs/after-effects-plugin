# Releasing Scenario for After Effects

Only the maintainers release: no published release, and no submission to Adobe or to any store, without their word (`AGENTS.md`). Merging the release pull request is that word for one version. The automation follows `scenario-labs/photoshop-plugin`, except that nothing is built in CI: the panel is signed with a certificate kept on the build machine, outside this repository.

## What runs by itself

- **The release pull request.** On each push to `main`, `.github/workflows/release-please.yml` keeps one pull request open, titled `chore(release): release after-effects-plugin X.Y.Z`. It adds the release's entry at the top of `CHANGELOG.md`, from the Conventional Commit titles on `main`, and sets `.release-please-manifest.json` to `X.Y.Z`. It changes no other file.
- **Its version check.** CI fails that pull request while the sources hold another version than `X.Y.Z` (the step "The sources hold the release PR's version" of `.github/workflows/ci.yml`), so `ci-ok` keeps it from being merged.
- **The draft.** Merging the release pull request makes release-please create a draft release and its tag `after-effects-plugin-vX.Y.Z` on the merge commit. The job "check the draft release" checks that the tagged sources hold `X.Y.Z` and that the release is a draft of that commit. If it fails, do not publish the draft.
- **The public changelog.** Publishing the release runs `.github/workflows/publish-changelog.yml`, which posts the release notes to www.scenario.com/changelog. If the post failed, run that workflow by hand with the tag. A version the changelog already holds is skipped, not posted again: if its entry is wrong or stuck, check it on the website.

## Steps

1. **Choose the version.** The release pull request proposes the next version from the commit types: before 1.0.0, a `feat` raises the minor version and a `fix` the patch version. For another version, merge a pull request whose squash message ends with the footer `Release-As: X.Y.Z`.
2. **Set the version in the sources**, in a pull request of its own titled `chore(release): set the version to X.Y.Z`:
   - `server/pyproject.toml`, `server/src/scenario_after_effects/__init__.py`, `server/src/scenario_after_effects/catalog.py`, `panel/build.py`, `panel/CSXS/manifest.xml` (both versions), `installer/Install Scenario for After Effects.command` and `installer/install.ps1`;
   - then, from the repository root, `(cd server && uv lock && uv run python -m scenario_after_effects.gen)`, `python3 panel/build.py` and `python3 host/build.py`;
   - the documents and tests that name the old version (`git grep -n -F 'OLD.VERSION'` lists them);
   - sign the panel again (`python3 tools/sign_panel.py`), since `panel/CSXS/manifest.xml` changed;
   - run the four suites and the three checks of `AGENTS.md`.

   Once it is merged, release-please updates its pull request and the version check passes.
3. **Merge the release pull request.** Read its changelog entry first. release-please rewrites its branch on every push to `main`, so do not edit the entry there: correct the draft release's notes before publishing it (the public changelog is posted from them), and `CHANGELOG.md` in a pull request after the release.
4. **Build the release on the build machine**, from the tag:

       git fetch --tags && git checkout after-effects-plugin-vX.Y.Z
       python3 host/build.py && python3 panel/build.py && python3 tools/package.py
       (cd server && uv run pytest ../installer/tests -q -p no:cacheprovider)

   `tools/package.py` refuses a panel whose signature does not match, and prints the SHA-256 of the zip.
5. **Attach it to the draft**, then publish the zip's SHA-256 apart from the download, beside its link:

       gh release upload after-effects-plugin-vX.Y.Z "dist/Scenario for After Effects X.Y.Z.zip" "dist/Scenario for After Effects X.Y.Z.zip.sha256"

6. **Publish the draft** on GitHub, or with `gh release edit after-effects-plugin-vX.Y.Z --draft=false`. Check that the notes appear on www.scenario.com/changelog.

## The first release

Nothing is released yet, so `.release-please-manifest.json` holds `0.0.0` and `release-please-config.json` sets `initial-version` to `0.1.0`: the first release pull request proposes 0.1.0, the version the sources already hold, and step 2 has nothing to change. Its changelog entry lists the commits on `main` and goes above the hand-written 0.1.0 sections of `CHANGELOG.md`.

## What it needs

- The organization's release GitHub App, installed on this repository, with its client id and private key as the secrets `GH_ACTIONS_TOKEN_RETRIEVER_PUBLIC_REPO_CLIENT_ID` and `GH_ACTIONS_TOKEN_RETRIEVER_PUBLIC_REPO_PRIVATE_KEY`, allowed to create tags under `after-effects-plugin-v` by the tag ruleset. It also adds pull requests to the Plugins project (`.github/workflows/project.yml`).
- The secret `CHANGELOG_INGEST_SECRET` for the public changelog.
- On the build machine: the certificate, its password and ZXPSignCmd (`AGENTS.md`, "Packaging a release").
