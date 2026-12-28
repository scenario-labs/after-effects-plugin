<!-- x-release-please-start-version -->
# Scenario for After Effects 0.2.0

Scenario inside Adobe After Effects 27.0: a docked panel that generates on the selected layer with the price shown before you pay, and tools that let an AI agent land, fit, light, check and tag generated media in the project you have open.

The plugin has been run inside After Effects 27.0 on macOS, on Apple silicon: the install, the panel, the sign-in, paid images and the agent tools. A paid video, a change made by a real AI client and Windows have not been run. `docs/KNOWN_LIMITATIONS.md` lists what is open.

## Before you install

- macOS on Apple silicon, After Effects 27.0 started at least once on this account. The Windows installer is in this folder; it was written and never run.
- Check the download. In Terminal, in the folder that holds the zip:

  ```sh
  shasum -a 256 "Scenario for After Effects 0.2.0.zip"
  ```

  Compare the result with the value published beside the download link. If they differ, do not run anything from the download.
- Quit After Effects.

## Install

Unzip, then in Terminal, in the folder that holds the unzipped folder:

```sh
bash "Scenario for After Effects 0.2.0/Install Scenario for After Effects.command"
```
<!-- x-release-please-end -->

The installer lists what it will write, under your home folder only, and asks before it writes. It downloads about 190 MB (its own copy of `uv`, Python and the local server's packages). It does not use sudo, does not change an After Effects preference and does not ask for a Scenario key.

Then start After Effects and open Window > Extensions > Scenario.

## The panel

The panel is signed with a self-signed certificate: the signature shows that the panel's files are the ones that were signed, and does not say who signed them. After Effects 27.0 on macOS showed the panel with this signature, with CEP debug mode off, in the test of 2026-11-26. If Window > Extensions has no Scenario entry on your Mac, see "If the panel does not appear" in `docs/USER_GUIDE.md`.

## Next

- `docs/USER_GUIDE.md`: first run, sign-in, generating on a layer, connecting an AI agent, what to do when something goes wrong, uninstall.
- `docs/KNOWN_LIMITATIONS.md`: what was not tested and what the plugin does not do.
- `PRIVACY.md` and `SECURITY.md`: what is stored, what is sent, what the installer checks.

## Remove

```sh
bash "$HOME/Library/Application Support/Scenario/After Effects/app/Uninstall Scenario for After Effects.command"
```

It lists what it removes and asks before each kind of data.
