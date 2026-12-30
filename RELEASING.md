# Releasing Scenario for After Effects

Only the maintainers release: no published release, and no submission to Adobe or to any store, without their word (`AGENTS.md`). Merging the release pull request is that word for one version. The automation follows `scenario-labs/photoshop-plugin`. One difference: an After Effects (CEP) panel loads without debug mode only when it is signed, so the release job signs it, with a self-signed certificate kept as a secret of the `release` environment. The sources never hold a signature.

## What runs by itself

- **The release pull request.** On each push to `main`, `.github/workflows/release-please.yml` keeps one pull request open, titled `chore(release): release after-effects-plugin X.Y.Z`. It adds the release's entry at the top of `CHANGELOG.md`, from the Conventional Commit titles on `main`, sets `.release-please-manifest.json` to `X.Y.Z`, and sets `X.Y.Z` in every file listed under `extra-files` in `release-please-config.json`: the sources (`server/pyproject.toml`, `server/src/scenario_after_effects/__init__.py` and `catalog.py`, `panel/build.py`, `panel/CSXS/manifest.xml`, the two installers), the files generated from them (`server/uv.lock`, `shared/catalog.json`, `panel/shared/version.json`, `docs/MCP.md`) and the documents that name the version of this build. Nobody sets the version by hand.
- **Its version check.** The release pull request runs the four suites and the checks like any other, on the new version. CI also fails it when a source holds another version than `X.Y.Z` (the step "The sources hold the release PR's version" of `.github/workflows/ci.yml`), so `ci-ok` keeps it from being merged: the fix is in `release-please-config.json`, in a pull request to `main`, never on the release branch.
- **A new file that holds the version.** List it under `extra-files`. A JSON or TOML file takes a path to the value (`"type": "json"` or `"toml"`, with `jsonpath`); any other file takes `"type": "generic"` and a `x-release-please-version` comment at the end of the line, which release-please bumps (only the first version on that line), or `x-release-please-start-version` and `x-release-please-end` comments around lines that cannot carry one, such as a code block. A line that names the version beside another version, or names it twice, writes it `X.Y.Z` instead. A test reads the version from its source (`server/pyproject.toml`, `shared/catalog.json` or the panel's `VERSION`), never writes it out.
- **The draft.** Merging the release pull request makes release-please create a draft release and its tag `after-effects-plugin-vX.Y.Z` on the merge commit. The job "check the draft release" checks that the tagged sources hold `X.Y.Z` and that the release is a draft of that commit. If it fails, do not publish the draft.
- **The signed build.** The job "sign and build the release" then waits for a maintainer to approve it (the `release` environment). It fetches ZXPSignCmd 4.1.3 (SHA-256 pinned in `tools/sign_panel.py`), signs and verifies the panel, builds the release with `tools/package.py`, which refuses a panel whose signature does not match, runs the installer suite, builds the handbook as one HTML file, attests the zip and the handbook (GitHub build attestations), and attaches the zip, its `.zip.sha256` and the handbook to the draft. Its summary shows the SHA-256 line to publish.
- **The site.** Publishing the release runs `.github/workflows/pages.yml`, which publishes after-effects.scenario.com from the newest published release: its page with the version filled in and the release switch on, the handbook built from its documents, and its zip under `/download/`, served only once its SHA-256 and its attestation check. Its last job, "check", fails when the site does not serve the new version within five minutes: run the workflow again with `gh workflow run pages.yml --ref main`. Until the first release the site offers no download.
- **The public changelog.** Publishing the release runs `.github/workflows/publish-changelog.yml`, which posts the release notes to www.scenario.com/changelog. If the post failed, run that workflow by hand with the tag. A version the changelog already holds is skipped, not posted again: if its entry is wrong or stuck, check it on the website.

## Steps

1. **Choose the version.** The release pull request proposes the next version from the commit types: before 1.0.0, a `feat` raises the minor version and a `fix` the patch version. For another version, merge a pull request whose squash message ends with the footer `Release-As: X.Y.Z`.
2. **Merge the release pull request** once its checks pass. Read its changelog entry first. release-please rewrites its branch on every push to `main`, so do not edit the entry there: correct the draft release's notes before publishing it (the public changelog is posted from them), and `CHANGELOG.md` in a pull request after the release.
3. **Approve the signed build.** In the release-please run of the merge commit, approve the job "sign and build the release". When it is done, the draft holds the zip and its `.zip.sha256`; publish the SHA-256 line from the job's summary apart from the download, beside its link.
4. **Publish the draft** on GitHub, or with `gh release edit after-effects-plugin-vX.Y.Z --draft=false`. Check that the "Publish site" run passes, its job "check" included, and that the notes appear on www.scenario.com/changelog.

## The first release

The first release pull request proposed 0.1.0, from `initial-version` in `release-please-config.json`, the version the sources already held. Its changelog entry went above the hand-written 0.1.0 sections of `CHANGELOG.md`.

## What it needs

- The organization's release GitHub App, installed on this repository, with its client id and private key as the secrets `GH_ACTIONS_TOKEN_RETRIEVER_PUBLIC_REPO_CLIENT_ID` and `GH_ACTIONS_TOKEN_RETRIEVER_PUBLIC_REPO_PRIVATE_KEY`, allowed to create tags under `after-effects-plugin-v` by the tag ruleset. It also adds pull requests to the Plugins project (`.github/workflows/project.yml`).
- The secret `CHANGELOG_INGEST_SECRET` for the public changelog.
- For the site: GitHub Pages with the source "GitHub Actions" and no custom domain, the Vercel project on `tools/site_proxy/` holding after-effects.scenario.com, and its DNS record; the header of `.github/workflows/pages.yml` lists the settings.
- The environment `release` (Settings > Environments), with the maintainers as required reviewers and only `main` allowed to deploy, holding two secrets:
  - `PANEL_CERT_P12_BASE64`: the certificate, `panel-selfsigned.p12`, in base64;
  - `PANEL_CERT_PASSWORD`: its password.

  With the certificate in `../signing/` (made by `python3 tools/sign_panel.py --new-certificate`, after `--fetch`; ZXPSignCmd 4.1.3 is an Intel binary, so on Apple silicon it needs Rosetta: `softwareupdate --install-rosetta`):

      base64 -i ../signing/panel-selfsigned.p12 | gh secret set PANEL_CERT_P12_BASE64 --env release
      gh secret set PANEL_CERT_PASSWORD --env release < ../signing/password.txt

  Then move `../signing/` off the machine, or keep it where only you can read it. A new certificate is as good as the old one (a self-signed signature says nothing about who signed), but once the first signed release is out, check in After Effects that it opens with CEP debug mode off.
