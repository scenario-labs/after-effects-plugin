# User Guide

Scenario for After Effects 0.2.0, by [Scenario](https://www.scenario.com). <!-- x-release-please-version -->

Scenario for After Effects brings Scenario's generated images, video, audio and 3D models into the After Effects project you have open. You generate from a panel docked in After Effects: select a layer, type a prompt, see the price, click, and the result lands on that layer as one Edit > Undo step. An AI agent (Claude Code, Codex, Cursor or Claude Desktop) can also work in your project through a local server installed with the plugin: it generates with Scenario MCP and then lands, fits, lights, checks and tags the result in your comp. <!-- C3, C4, C6, C7, C8 -->

**State of this build.** This build was run in After Effects 27.0 (build 27.0x78) on one Apple silicon Mac on 2026-11-26: the packaged installer on a real account, the signed panel listed and opened with CEP debug mode off, the Scenario script loaded from the Startup scripts folder, every agent tool called through the installed local server with each change taken back by one Edit > Undo, and the panel's own placement call. By hand in the panel: a sign-in and one paid image, placed as one step and taken back by one Undo. A real Claude Code session, set up with the panel's command, read the project and was refused a change while the switch was off. The published release was run again on 2026-12-28 in After Effects 27.0.1 (build 27.0.1x10), with no record kept: the install, Sign in with Scenario, one paid image, sign-out, and a Claude Code session that read the project. Not seen working yet: a paid video, the switch clicked in the panel, a change made by a real client, Codex, Cursor, Claude Desktop, a Windows machine and other After Effects builds. The rest was tested outside After Effects, against a fake After Effects and a fake Scenario API. If something does not behave as written here, that is useful to report (see [When something goes wrong](#when-something-goes-wrong)). <!-- C1, C387, C362, C370, C378, C390, C391, C392, C393, C441, C442, C443, C444, C386, C385 -->

**How to read this guide.** Every paragraph that states a fact about this build carries one or more claim ids in the page source, as an HTML comment at its end (a rendered page hides them). Each id has one row in [CLAIMS.md](CLAIMS.md), which says how the fact was checked, with one of three labels: *verified live* (this build, in After Effects 27.0 on macOS), *tested offline* (the automated suites, with a fake After Effects and a fake Scenario API, or the install trial in a test home folder; no After Effects running) or *not tested* (read in the code, or After Effects' own behaviour). Claims checked in the test of 2026-11-26 are *verified live*, with their records under `evidence/live/`, which the maintainers keep outside this repository. Facts marked "measured in the After Effects skills project" come from measurements made on After Effects 27.0 for another Scenario project; they were not repeated on this build. <!-- C1 -->

**Words used in this guide.**

- **CU**: Creative Units, what Scenario charges a generation in. Every price in the panel is in CU.
- **MCP** (Model Context Protocol): the way an AI agent calls tools. **Scenario MCP** is Scenario's hosted server, at `https://mcp.scenario.com/mcp`: the agent generates through it, with its own Scenario sign-in.
- **The local MCP server** (or the local server): the part of this plugin that an AI client starts on your Mac. It gives the agent ten tools that work in your After Effects project. It generates nothing and spends nothing.
- **CEP**: Adobe's system for panels inside its applications. The Scenario panel is a CEP panel. **CEP debug mode** is a setting of your Mac account that makes After Effects (and every other Adobe application using the same CEP version) load panels that are not signed, or whose signature it refuses. This plugin never turns it on.
- **Project key**: a Scenario API key tied to one Scenario project, with a role (Reader, Editor, Admin). The panel needs a Project key with the Editor role.
- **The Scenario script in After Effects**: a script file the installer puts in After Effects' Startup scripts folder. It does the work inside your project, for the panel and for the agent tools. Documents for developers call it the bridge.

## Contents

- [What you need](#what-you-need)
- [Install](#install)
- [If the panel does not appear](#if-the-panel-does-not-appear)
- [First run and sign-in](#first-run-and-sign-in)
- [Generate on the selected layer](#generate-on-the-selected-layer)
- [Jobs](#jobs)
- [Settings](#settings)
- [What the panel does to your project](#what-the-panel-does-to-your-project)
- [Working with an AI agent](#working-with-an-ai-agent)
- [What is promised and what is not](#what-is-promised-and-what-is-not)
- [The Advanced 3D rule](#the-advanced-3d-rule)
- [When something goes wrong](#when-something-goes-wrong)
- [Uninstall](#uninstall)
- [Privacy](#privacy)
- [How far this was checked](#how-far-this-was-checked)

## What you need

- **After Effects 27.0 on macOS, on an Apple silicon Mac.** The installer writes into After Effects 27.0's folders only, and the panel opens in After Effects 27.0 to 27.9 only. After Effects (Beta) 27.1 and other versions were not tested, an Intel Mac was not tried, and the Windows scripts were written and never run. <!-- C20, C343, C21, C58 -->
- **After Effects started once on this account.** The installer stops before writing anything when After Effects 27.0 has never been started: "has not been started on this account yet. Start it once, quit it, then run this installer again." <!-- C22 -->
- **The panel's signature.** The panel is signed with a self-signed certificate. That shows the panel's files are the ones that were signed; it does not say who signed them. After Effects 27.0 on macOS listed and opened the panel with this signature, with CEP debug mode off, in the test of 2026-11-26, on one Mac. If it does not appear on yours, see [If the panel does not appear](#if-the-panel-does-not-appear). <!-- C54, C363, C362, C385 -->
- **For the panel:** a Scenario account on a plan with API access and a Project key with the Editor role, or that account itself through "Sign in with Scenario" (see [First run and sign-in](#first-run-and-sign-in)). The panel says so on its first screen: "Connect your Scenario account to generate. Needs a Scenario plan with API access (Starter or above)." <!-- C23 -->
- **For agents:** an AI client (Claude Code, Codex, Cursor or Claude Desktop) and, to generate, Scenario MCP added to that client with your own Scenario sign-in there. No API key is needed in the panel to work only with an agent. <!-- C24, C25 -->
- **The panel, for agents that change your project.** "Agents may modify the project" is set in the panel only, and nowhere else. Without the panel, an agent can read your project, export frames and check an integration from files, and cannot change the project. <!-- C55, C167 -->
- **The After Effects preference "Allow Scripts to Write Files and Access Network"** (After Effects > Settings > Scripting & Expressions). The Scenario script in After Effects needs it: with the preference off it starts no loop and writes nothing. That preference lets every script in After Effects write files and use the network, not only this plugin's script. The installer reads it and tells you what to do; it never changes it. <!-- C26, C29, C27 -->
- **About 190 MB of downloads and a few minutes at most.** The installer brings its own copy of `uv` and Python and downloads the local server's packages; nothing else needs to be installed first. How long it takes depends on your connection: in the one trial of this build, the install took 19 seconds on the connection of the Mac that ran it. <!-- C30, C34, C369 -->

## Install

<!-- x-release-please-start-version -->

1. **Unzip** the download `Scenario for After Effects 0.2.0.zip`.
2. **Check the download** before you run anything from it. In Terminal, in the folder that holds the zip:

   ```sh
   shasum -a 256 "Scenario for After Effects 0.2.0.zip"
   ```

   Compare the result with the value published beside the download link. If they differ, do not run anything from the download. This is the only check against a download someone changed: the list of files inside the download detects damage only, since whoever can change the files can change the list too. <!-- C245, C246 -->
3. **Quit After Effects**, then, in Terminal, in the folder that holds the unzipped folder:

   ```sh
   bash "Scenario for After Effects 0.2.0/Install Scenario for After Effects.command"
   ```
   <!-- x-release-please-end -->

   The installer is not notarized, and whether macOS opens it with a double-click after a download was not tested: run it with `bash` as above. <!-- C2 -->

**Before it writes anything,** the installer checks that this is macOS, that it does not run with sudo, that the download is of one version and holds no CEP `.debug` file, and that every file of the download matches the list it was made with, `SHA256SUMS.txt`, whose own SHA-256 is written into the installer. A missing list, another list, a link, a file more or a file less than the list, or a file that differs stops it before anything is written or downloaded, with a message that ends "Nothing was changed. Download it again.", for example "This download is not the one this installer was made for: a file differs from its list. Nothing was changed. Download it again." The panel is covered by that list, and is checked again against its own hash at its step. <!-- C32, C45 -->

It also checks that After Effects 27.0 has been started once on this account. While After Effects is running it waits: "Quit After Effects, then press Enter."; with `--yes` it stops instead: "After Effects is running. Quit it, then run this installer again." It never quits After Effects itself. <!-- C22, C33 -->

It then lists what it will write, under your home folder only, and asks "Continue?". The list, as the installer prints it (paths shortened here; `<app>` is `~/Library/Application Support/Scenario/After Effects/app`): <!-- C34 -->

```
  1. <app>/
       bin/uv        uv 0.13.6, downloaded from files.pythonhosted.org (about 15 MB), checksum checked
       python/       Python 3.11.13, downloaded by uv from github.com (about 25 MB)
       server/       the local server and its packages, downloaded by uv from pypi.org with the hashes
                     of the lock file (about 150 MB)
  2. ~/Library/Preferences/Adobe/After Effects/27.0/Scripts/Startup/scenario_after_effects.jsx
  3. ~/Library/Application Support/Adobe/CEP/extensions/com.scenario.aftereffects.panel/
  4. the client entries you pick below
It does not use sudo, does not change an After Effects preference and writes no Scenario key.
```

**The questions.** "Which AI clients should get the entry of this plugin's local server?", then one question per client (Claude Code, Codex, Cursor, Claude Desktop), then, when you picked at least one, "Also add hosted Scenario MCP (it generates, with your own Scenario sign-in in the client)?". Every question defaults to no; answering no to "Continue?" writes nothing. Without questions: `--yes`, with `--clients claude_code,codex,cursor,claude_desktop` and `--hosted`. <!-- C35, C36, C37 -->

**What it does, in order.** While it works it prints a progress line for each download ("Downloading uv 0.13.6 from files.pythonhosted.org ..." and "Installing the local server (Python 3.11.13 from github.com, packages from pypi.org) ..."), and at the end "Installed: Scenario for After Effects X.Y.Z." (X.Y.Z being the version) with a "To remove it:" line that gives the uninstaller's command. <!-- C39, C41, C43 -->

1. Creates the plugin's folders under `~/Library/Application Support/Scenario/After Effects/`, readable by your account only. It changes the mode only of folders it makes: a folder that was already there, the plugin's or Adobe's, keeps its mode. It never writes through a link, a folder or a file inside its `app/` folder alike: "<path> is a link. This installer does not write through a link." <!-- C38, C300, C354 -->
2. Downloads `uv` 0.13.6 from files.pythonhosted.org over https with no redirect, checks its SHA-256 against the value written in the installer, and keeps it in `<app>/bin/` (never system-wide). A download with another checksum is not unpacked and stops the install: "The uv download does not have the expected checksum. Nothing from it was kept." Your own `uv`, if you have one, is not used. <!-- C39, C241, C40 -->
3. Installs the local server: `uv` downloads Python 3.11.13 from github.com into `<app>/python/` and the packages from pypi.org with the hashes of the lock file, from a cleaned environment; the server's own code is copied in; the installer then checks that the server's Python imports its packages, and removes `uv`'s download cache. `uv sync` runs with `--no-build`: a package is installed only from a prebuilt wheel, never built from source. <!-- C41, C301 -->
4. Writes the install's id, a random value in `<app>/install_id`. The two agent switches are stored with it, so a reinstall starts with both off. It also copies the uninstaller into `<app>/`. <!-- C42, C43 -->
5. Copies the Scenario script into After Effects 27.0's user Startup scripts folder. <!-- C44 -->
6. Checks the panel against its hash again, then copies it, with its signature, into your CEP extensions folder. <!-- C45, C54 -->
7. Adds the client entries you picked. Claude Code and Codex are set up through their own `mcp add` commands; Cursor's `~/.cursor/mcp.json` and Claude Desktop's `~/Library/Application Support/Claude/claude_desktop_config.json` are edited. <!-- C46 -->

In a client file it edits, only this plugin's entry changes, after one backup per install (`<file>.scenario-backup-<time>`) that keeps the file's mode; a file that does not parse is left as it is and reported; a file that is a link is written through to its target and stays a link. A file holding `NaN` or `Infinity`, a key written twice, a number a rewrite would change or a lone surrogate is refused before any backup and left byte for byte. When a file it edits holds a `headers` or `env` value, it says that the backup may hold a key or a token: "<client>: the backup <file> may hold a key or a token (the file has a headers or env value). Remove it when you no longer need it." The uninstaller says the same of the backups it makes. <!-- C47, C302, C303 -->

An entry named `scenario` that you already have, in a client file or in Claude Code or Codex, is left as it is. Claude Desktop gets the local entry in its file and no hosted entry: the installer prints where to add it as a custom connector, and prints its two Claude Desktop notes only when it changed Claude Desktop's file. When a client's command is not found, nothing is changed for it and the installer prints the exact command to run later: "<client>: its command (<name>) was not found. Nothing was changed. To add it later, run in Terminal:", followed by the `mcp add` lines of [Working with an AI agent](#working-with-an-ai-agent) with the installed Python's path filled in. <!-- C48, C49, C358, C50 -->

**What it prints at the end.** When the preference was read as on: "Start After Effects, then open Window > Extensions > Scenario." When it was read as off: <!-- C51, C52 -->

```
1. Start After Effects. After Effects > Settings > Scripting & Expressions: turn on Allow Scripts to Write Files and Access Network.
2. Quit and start After Effects again. Then open Window > Extensions > Scenario.
```

Right after that line it prints: "The panel is signed with a self-signed certificate. After Effects 27.0 on macOS showed it with that signature, with CEP debug mode off, in the test of 2026-11-26: if Window > Extensions has no Scenario entry on your Mac, see "If the panel does not appear" in docs/USER_GUIDE.md." Then, for each client it set up, a line asking you to restart that client; for a client that got a hosted entry, the line adds "The hosted Scenario MCP entry asks you to sign in to Scenario the first time." When a hosted entry was written for at least one client it also prints: "Agents spend your Scenario CU through hosted Scenario MCP. This plugin's panel does not show or approve it." Claude Desktop gets no hosted entry, so with Claude Desktop alone neither line is printed. The preference it reads is the one of After Effects 27.0. After Effects 27.0 lists the panel under that menu path, Window > Extensions > Scenario. <!-- C243, C51, C27, C52 -->

**What it never does:** use sudo, quit After Effects, change an After Effects preference, turn on CEP debug mode, or write a Scenario key or token anywhere. <!-- C53 -->

**If it stops,** it says at which step and "Nothing was removed.", then "Run this installer again, or run the uninstaller to remove what was written." <!-- C56 -->

## If the panel does not appear

**What you see.** After the install and a restart of After Effects, Window > Extensions has no Scenario entry. On the Mac of the test of 2026-11-26, After Effects 27.0x78 listed the signed panel there and opened it with CEP debug mode off; only that Mac and that build were tried, so this section is for a machine where the panel does not appear. <!-- C362, C52, C385 -->

**First, steps that change nothing:** <!-- C343, C22, C26 -->

1. Quit After Effects and start it again, then look in Window > Extensions once more.
2. Check that this is After Effects 27.0: the panel opens in 27.0 to 27.9 only, and the installer set up 27.0 only.
3. Check the preference "Allow Scripts to Write Files and Access Network" (After Effects > Settings > Scripting & Expressions), then quit and start After Effects again.

**Then, steps that write files again:** run the installer again. It reinstalls the panel and the Scenario script; the two agent switches start off again. <!-- C42, C45 -->

**CEP debug mode, as your own decision.** After Effects loads a CEP panel without a valid signature only when CEP debug mode is on. Debug mode is a setting of your Mac account, and it lets every unsigned extension load in every Adobe application that uses that CEP version, including extensions you did not choose. This plugin never turns it on. **Tried once by hand, with no record kept:** on 2026-12-01, with `com.adobe.CSXS.12` set, After Effects 27.0x78 loaded this panel unsigned (the run of C415). Nothing else about debug mode was tried. Adobe's documentation names the key `com.adobe.CSXS.12` for CEP 12, the newest CEP version Adobe lists for After Effects; the panel itself asks for CEP 11 or later. If you choose to turn it on for testing, in Terminal: <!-- C304, C53, C362, C415 -->

```sh
defaults write com.adobe.CSXS.12 PlayerDebugMode 1
```

then quit and start After Effects again. If the panel still does not appear, the same line with `com.adobe.CSXS.13` in place of `com.adobe.CSXS.12` is the next thing to try. To turn it off again, which is advisable once you are done: <!-- C304 -->

```sh
defaults delete com.adobe.CSXS.12 PlayerDebugMode
defaults delete com.adobe.CSXS.13 PlayerDebugMode
```

(`defaults delete` says the key does not exist when it was never set: that answer is harmless.)

**What works without the panel.** Agent tools that read: `scenario_status`, `read_tags`, `wait_for_call`, `export_frames` of whole frames and `check_integration` on files. An agent can still generate through Scenario MCP and save the file; you can then import it yourself with File > Import. <!-- C55, C167 -->

**What does not work without the panel.** Generating from After Effects with your key; the agent tools that change the project or hide and show layers (`import_result`, `fit_model`, `add_environment_light`, `swap_placeholder`, `tag_layer`, `export_frames` with layers named, `check_integration` with a capture), which answer `SwitchOff`, since the switch that allows them is set in the panel only. <!-- C55, C167, C352 -->

## First run and sign-in

1. Start After Effects. If the preference above is off, turn it on, then quit and start After Effects again. <!-- C60 -->
2. Open the panel: Window > Extensions > Scenario. If there is no such entry, see [If the panel does not appear](#if-the-panel-does-not-appear). <!-- C52, C362 -->
3. The panel opens on "Connect your Scenario account", with the fields "API key" and "API secret" and the button "Save and test". <!-- C61 -->
4. Above the key fields, the same card offers "Sign in with Scenario": "Sign in with your Scenario account in the browser. No API key needed." The key fields follow under "Or use an API key". <!-- C406 -->

**Signing in with Scenario.** "Sign in with Scenario" uses your Scenario account instead of a key: the panel asks Scenario's sign-in (clerk.scenario.com) for a short code, as the panel's own registered application, with no secret, shows the code with "If the page asks for a code, enter this one:", and opens Scenario's sign-in page in your browser. Approve there. Under the code, "Open the page again" opens the page once more, "Copy code" copies the code, and "Cancel" stops the sign-in. While it waits the panel reads "Waiting for you to approve in the browser."; it asks Scenario at the interval Scenario gives, slower when Scenario says so or when a request gets no answer, and never for a code that has run out, until you approve, decline ("The sign-in was declined in the browser."), the code expires ("The code expired before the sign-in finished. Sign in again.") or you cancel. Nothing is saved before you approve. <!-- C406, C407, C423, C435 -->

**Choosing a project.** Once you approve, the panel reads "Reading your teams and projects." and lists your teams and the projects you may use in each. With one project, it is used at once. With several, "Choose a project" lists them by team, teams and projects by name, teams without a project last ("No project you can use in this team."), with the note "New jobs and prices follow the project. You can choose another one later in Settings; jobs already running stay in their own project." Nothing is saved until you choose; "Cancel" there asks Scenario to end the new sign-in too; that request is made once, and when it fails the sign-in stays valid at Scenario until it expires. An account with no project it can use reads "This account has no project it can use. Create one on Scenario, or ask a team admin for a role in one." <!-- C408 -->

While a project is being saved the panel reads "Saving your choice." and "Cancel" is off: a sign-in is never saved behind a Cancel. When a chosen project cannot be saved, the list stays with what went wrong ("This computer's keychain did not keep the key. Nothing was saved."), and you can choose again or cancel; when the only project cannot be saved, Scenario is asked to end the new sign-in, once, as at Cancel. <!-- C421 -->

**What a browser sign-in keeps.** The keychain entry holds your Scenario sign-in (a refresh token, the email and account id Scenario gave, the team, the project's name and id), under a name made from a hash of the sign-in service, your account id and the project; `account.json` holds only that name. The short-lived access token stays in memory, so each After Effects start renews it once, and a renewal replaces the saved refresh token when Scenario gives a new one with it. Requests to Scenario's API carry the access token and the chosen project; the listing of your teams names no project. Settings reads "Your Scenario sign-in is stored in this computer's keychain.", "Project: <team> / <project>" and "Signed in as <email>". When Scenario ends the sign-in (for example after you signed out of it elsewhere), the panel signs out too and reads "Your Scenario sign-in ended. Sign in again." <!-- C409, C410, C411, C422 -->

Renewing the token is the one wait before a request leaves. When you sign out or choose another project during that wait, the request is not sent, a paid one included: "Not sent: the Scenario account or project changed before the request was sent." or "Not sent: signed out before the request was sent." The model list's prices are dropped when the project changes, and a job a price check created by mistake is recorded in the project the check was sent to. <!-- C420, C424, C437 -->

A browser sign-in and a key replace each other: saving a key while signed in with Scenario replaces that sign-in and asks Scenario to end it, and signing in with Scenario replaces the saved key, which stays valid until you delete it on app.scenario.com. Signing in again replaces the saved sign-in and asks Scenario to end it. That request is made once: when it fails it is not retried, and the replaced sign-in stays valid at Scenario until it expires. <!-- C412, C434 -->

**How far this was tried.** Sign in with Scenario was run twice in After Effects on macOS, and no record of either run is kept. First in 27.0x78, on 2026-12-01, with the panel loaded unsigned under CEP debug mode: a real sign-in was approved in the browser, a project was chosen among several, the sign-in was saved in the keychain, the panel opened signed in after a restart of After Effects, and "Test connection" read "Connected to Scenario". Then in 27.0.1x10, on 2026-12-28, with the panel of the published release: a sign-in, a price check and one paid image (6 CU on the button, 6 CU charged), "Choose another project", "Sign out" and "Cancel" worked. Not run in After Effects: a declined or an expired sign-in, which the suites test against a fake of Scenario's sign-in only. <!-- C415, C427, C433, C441, C442, C443 -->

**Getting a key.** "Create an API key" opens the Scenario Academy lesson "Create API keys and authenticate requests" (learn.scenario.com) in your browser; under the link the panel shows the note: "Create a Project key with the Editor role in the project you want to use. Only team admins and project owners can create keys. A CU limit on the key caps what this panel can spend." If you cannot create one, "Copy a request for your admin" copies: "Could you create a Scenario API key for me? Type: Project key, role: Editor, project: <the one I should use>, with a CU limit if you set one for third-party tools. It is for the Scenario plugin for After Effects." "Create a Scenario account" and "See plans" are there for people without access. "Only working with an AI agent? You don't need a key here. Open Settings > Connect an AI agent." <!-- C388, C62, C25 -->

**Signing in.** Paste the key and the secret. Pasting `key:secret`, or the two on two lines, into either field fills both. "Save and test" makes two free reads with that key, then saves it with the Scenario project's name; while it runs the panel shows "Checking with Scenario" and the step, then "Connected to Scenario". A key that cannot generate is refused and not saved: a Reader key ("This key can't run models. Create a Project key with the Editor or Admin role."), a team key ("This is a team (Organization) key. Generating needs a Project key."), a refused pair ("Scenario did not accept this key and secret."). In the test of 2026-11-26 a sign-in with a Project key saved the key and the header showed the project's name; the refusals above were not tried with a real key. <!-- C63, C64, C65, C390, C66 -->

**Where the key is kept.** In this Mac's keychain, given to it on standard input and never in a command's argument list. The panel says "The key is stored in this computer's keychain."; when the keychain is not used it says "Stored in a file only your account can read". The secret is never put in the panel's browser storage or a cookie, and never written in a log, the job list or the project. Any program running under your account can read a key stored this way; the CU limit you set on the key on app.scenario.com is the control that holds outside this computer. <!-- C67, C68, C69 -->

## Generate on the selected layer

**The target.** Click a comp and select one layer. With no comp the panel says "Click a comp to choose where the result goes."; with several layers selected, "Select one layer". While the Project panel has focus, the panel keeps the last comp that was active. The target line reads "Target: <layer> · <comp>", or "Target: <comp>" with no layer. <!-- C80, C81 -->

**The mode,** shown before the price, with what will happen: <!-- C83 -->

| Mode | When | What the panel says |
|---|---|---|
| Replace placeholder | the default for a solid, a placeholder, or a layer whose name begins with `PH_` | "Replaces this layer's source only." and, when other layers use the same source, that they keep the placeholder |
| Add above | the default for other footage and comp layers | "Lands above <layer> at its size and position on screen, and covers it." |
| New layer | no layer selected | "New layer over the work area, comp size." |

You can pick the other of the first two modes. A null, an adjustment layer, a camera, a light, a text, a shape or an audio layer is not a target; the panel names why ("A null can't show an image.", and the same for the others) and offers a new layer instead. A target whose result would not show in renders gets a note before the price, for example "This layer is a guide layer: the result will not show in renders.", and the same for a hidden layer, a layer at 0 % opacity at the playhead and a layer used as a track matte. <!-- C84, C85 -->

**Timing.** Add above starts the new layer at the target's in point and ends it at its out point; New layer covers the work area; Replace placeholder keeps the layer's timing. <!-- C86 -->

**Kind and model.** "Image" or "Video". Each kind offers the models below; the first is the default and is marked "Recommended". The panel has no renderer control: it places images and video only. <!-- C87 -->

| Kind | Model | What the panel says of it |
|---|---|---|
| Image | GPT Image 2.5 Sunburst (default) | Any size up to 3840 px a side. |
| Image | GPT Image 2.6 Sunburst | The newer GPT Image. Any size up to 3840 px a side. |
| Image | Nano Banana 2.1 | Up to 4K, wide formats up to 8:1. |
| Image | Ideogram 4.6 | Up to 4K, many aspect ratios. |
| Video | Gemini Omni 1.2 Flash (default) | 3 to 15 s, 16:9 or 9:16. Always has sound. |
| Video | Seedance 2.5 | 4 to 30 s, six aspect ratios. |
| Video | Grok Imagine Video 1.5 | 1 to 15 s, seven aspect ratios. |
| Video | Wan 3.0 Prime | 2 to 30 s, five aspect ratios. |

The defaults follow Scenario's own ranking at quality priority as read on 2026-11-26; no comparison of the models on a same input was run for this plugin. <!-- C88 -->

- **Size.** The models that take pixel sizes get the layer's size, rounded to their step, with the long side brought down to their maximum; the others get the allowed aspect ratio nearest the layer's and the smallest resolution that covers it. The panel says before the price what the model makes and how the result is scaled to the layer. <!-- C89 -->
- **Video.** Asked at 1080p at most; a larger layer gets a 1080p clip scaled up, with a note. Sound is turned off where the model has a switch for it; Gemini Omni 1.2 Flash always has sound, and Grok Imagine Video 1.5 has no sound setting. Whether Grok Imagine Video 1.5 clips carry sound was not tested. <!-- C90, C91 -->
- **Length.** The shortest length the model makes at or above the layer's, capped at the model's longest, and the panel says it before the price (for example that the layer uses the first 6 s of a 10 s clip, or that the last second will be empty). There is no tolerance: a layer of 180 frames at 29.97 fps (6.006 s) asks for 7 s on a model with one-second steps, and you pay for 7 s. <!-- C92 -->

**The prompt.** "Prompt". While it is empty the field shows an example: "Describe what to make: subject, setting, light, style. Example: a red fire hydrant on a sunny sidewalk, photoreal, soft morning light." Above the model's limit the button is off and the panel says "This model takes prompts up to <n> characters." <!-- C394, C93 -->

**The reference (optional).** One tick, whose source follows the mode: <!-- C94 -->

- Replace placeholder: "Use the shot behind it as reference", the comp at the playhead with the target layer hidden. The capture is the whole comp frame: "Full frame: the model sees the whole shot." <!-- C94 -->
- Add above: "Use this layer as reference": "The layer alone on the comp frame, transparent elsewhere." <!-- C94 -->
- Video: "Start the clip from this frame", sent as the model's first frame. <!-- C95 -->

The capture goes through the same gain and encoding as the agent tools' frames, so a 32 bpc or linear project does not send a dark image. Two warnings can show before the price: "This comp's frames are coarse at 32 bpc; the reference may show banding." and "This project's colours can't be read exactly; the reference may look different." A reference over Scenario's upload limit is reduced, and the panel says "Reference reduced to <w>x<h> to fit Scenario's upload limit." The capture is written in the plugin's work folder and removed after the upload, after a failed upload, or when a new capture replaces it; at start the panel also removes its own reference folders older than a day. The capture is its own step in Edit > Undo, "Scenario: Capture"; it changes nothing visible. <!-- C96, C97, C98 -->

**The price.** Before a prompt the button reads "Fill in the prompt to see the price". Once you type, the panel checks the price for free and the button reads the action and the price, for example `Replace placeholder · 12 CU`. The actions are "Replace placeholder", "Add image above", "Add video above", "New image layer" and "New video layer"; with no target and Video picked, the button reads "New video layer". The model list shows each model's price for this target, asked again when the target's size or length changes; a model with no price shows the reason under it. <!-- C100, C339, C342, C341 -->

A price reads: <!-- C102 -->

- `N CU`: the price.
- `N to M CU`: a range.
- `from N CU`: a starting price; the panel adds "The charge can be higher".
- `Free`: an exact price of zero.
- `under 0.001 CU`: a price above zero that rounds to 0.000; a range whose low end does reads `under 0.001 to M CU`. A price above zero never reads "Free".

Prices show up to three decimals; from 10,000 CU they show as K and M with three significant digits. "No refund if it fails" shows under the button when the model says so. <!-- C102, C104 -->

**With a reference ticked** the button first reads "<action> (upload reference, then price)". That click uploads the frame to your Scenario project as an asset and asks for the price; nothing paid is sent until you click the button again when it shows the price. The uploaded frame stays in your Scenario project if you then cancel. <!-- C105, C106 -->

**Confirming.** A price above "Confirm above" (in Settings, 100 CU by default) opens a card that names the model and, for a video, the length paid for: "<model>: this costs <n> CU, above your Confirm above setting of <limit> CU.", for example for a 7 s Seedance 2.5 clip the card starts with `Seedance 2.5, 7 s:`. It has "Cancel" and the action with its price. A range is compared on its upper bound. A "from" price always asks: "<model>: this costs from <n> CU. The charge can be higher." A price under 0.001 CU is above a confirm limit of 0, so a limit of 0 asks to confirm it. When price checks are stopped while the card is open, the card closes and the reason shows under the button. <!-- C107, C340, C309, C310 -->

**A price is used once.** It is valid 120 seconds and is bound to the model, every parameter, the reference, the target, the After Effects project and the key; any change asks for a new one, and a click on an expired price checks the price again and spends nothing. Two quick clicks send one paid request. Right before the paid request leaves, the panel compares the signed-in key with the key of the click again: when another key was saved in between, nothing is paid and the panel says "Not sent: another key was saved before the request was sent." <!-- C109, C337 -->

**The same request twice.** A second click on the same request while its job is being sent, queued or generating sends nothing: a card opens, "A job with this request is already running. Generate another?", with the price. Only the card's button pays. <!-- C333 -->

**After the click.** At the click the panel asks After Effects to hold the target comp and layer, before it writes the job's row and before anything paid is sent. When After Effects gives no answer to that within 15 seconds, the row is Not sent with "Not sent: After Effects did not answer. Try again when it is free.", nothing is paid, and the price still holds for the next click. The result is then placed on that layer and comp, whatever you select meanwhile. <!-- C112, C311, C113 -->

**The line under the button.** Once Scenario has the job, a line under the button follows it until your next click: "Sent. <status> (see Jobs).", where the status is "Queued on Scenario", "Generating on Scenario" (with a percentage when Scenario gives one, for example "Generating on Scenario, 40%"), "Downloading the result" or "Placing the result". When the job ends without being placed, the line says how it ended and "See Jobs.": "The job failed on Scenario: <reason>" or "The job failed on Scenario." with what was charged, or the row's state (blocked, Unknown, place failed, download failed, Ready to place). That line stays until your next click or a visit to Jobs. <!-- C332 -->

**The job's row** in Jobs reads, in order: "Uploading the reference" and "Reference uploaded: waiting for you" (with a reference ticked), "Sending...", "Queued on Scenario", "Generating" (with a percentage when Scenario gives one), "Downloading the result", "Ready to place", "Placing", then "Placed". While After Effects is busy (a preview, a render, a dialog), or has not answered a placement after 5 seconds, the row reads "After Effects is busy. Placing when it is free." and the panel keeps waiting; a placement is never sent twice. <!-- C111, C114 -->

A placement or a capture that left something says so: the warnings of the Scenario script in After Effects, and what stayed ("Left in the project: <what>"), show under the row and under "Last". A reference capture that left something fails the reference, and nothing is uploaded or paid. <!-- C312, C313 -->

**When the target is gone** nothing is placed, and the row offers "Place here" (a new layer in the active comp): <!-- C115 -->

- "Made for '<project>', which is not open. Open it to place the result there, or Place here (new layer in the active comp)." <!-- C115 -->
- "The layer this was made for is gone. Place here (new layer in the active comp)." <!-- C115 -->
- "The comp this was made for no longer exists in the open project. Place here (new layer in the active comp)." <!-- C115 -->
- "Place here" is disabled with "Click a comp first" while no comp is active. <!-- C115 -->

A comp deleted while the job runs gives the comp text above, in a project never saved too. The held target carries the project's token: a comp of another project is never placed on. A first save of an untitled project between the click and the placement still places; a Save As of a saved project to another path counts as another project, so the row says the project is not open and offers "Place here" (read in the code, not tested in that order). <!-- C115, C349 -->

**Where the file goes.** For a saved project, `<project folder>/Scenario/<kind>/<YYYYMMDD>/`, named `<date>-<kind>-<id tail>.<ext>`; a name already taken gets `-2`, `-3`, and no file is ever replaced. For a project never saved, the plugin's `imports` folder, with the note: "Saved in the plugin's folder because this project has never been saved. After saving, use File > Dependencies > Collect Files so the media moves with the project." A download comes only from Scenario's hosts, and a file whose first bytes are not of its kind is not placed. <!-- C116, C117, C118 -->

**Placing.** A clip is conformed to the frame rate it was made at, an image whose alpha is just under full is lifted, and the layer is tagged. After the placement the panel shows the "Last" line (kind, price, comp) and "Undo: Edit > Undo <step name>". The job's row then shows the quoted price and the charge Scenario recorded; a failed job shows whether Scenario refunded it. In the test of 2026-11-26, one paid image (GPT Image 2.5 Sunburst) showed 13 CU on the button, was charged 13 CU, and was placed as one step "Scenario: Place image" with its tag; one Edit > Undo took it back. That is one case, with an exact price. <!-- C119, C120, C121, C391, C145 -->

**Stops before anything is paid.** When Scenario asks to wait: "Not sent: Scenario asked to wait <n> s.". When a price check ever creates a job on Scenario: "A price check created a job on Scenario. Price checks are stopped until After Effects restarts." <!-- C130, C131 -->

## Jobs

**The list.** "Jobs" lists every row that needs you or is still running, then the newest finished rows, up to six rows in all; when six rows or more need you, it lists only them. An empty list says "No jobs yet. What you generate here shows up here." A row's title is its kind and model name, never the prompt. A row offers, by state: "Place", "Place here", "Resume download", "Check again", "Link this job", "Mark not sent", "Copy error", "Dismiss". <!-- C122, C123 -->

**The count in the header.** The header's "Jobs" button shows in brackets how many rows need you: Unknown, Ready to place, place failed, download failed, a row whose key Scenario refused, and a failed or blocked row that ended after you last opened Jobs. The time you last opened Jobs is kept, so a failure you have seen does not count again after a restart. <!-- C334 -->

**Unknown jobs.** A paid request that gets no answer within 60 seconds becomes Unknown: "Unknown: the request may or may not have reached Scenario. Nothing is retried until you decide in Jobs." It is never sent again by itself. <!-- C125 -->

- "Check again" asks Scenario for this key's jobs from around the time of the request and says what it found: "Scenario lists no job that matches this request.", "Scenario lists one job that matches this request.", several to pick from, or "The look-up did not finish:" with the reason. A single exact match is pre-selected. <!-- C126 -->
- "Link this job" follows the job you pick. A linked job is downloaded and then waits for you to click "Place"; it is never placed by itself, after a restart or not. <!-- C127 -->
- "Mark not sent" is offered once a complete look-up less than 10 minutes old found no exact match. It takes two clicks within 5 seconds; the first shows "Click again to mark it not sent. If a job for it exists on Scenario, it ran and was charged: check Jobs on app.scenario.com first." <!-- C128 -->
- While a request that matches yours may still be running, a new click sends nothing: "A matching request may already be running. Resolve it in Jobs first." <!-- C129 -->

**Restarts.** When the panel reopens, a request that was being sent becomes Unknown, a reference upload or a priced request not yet paid becomes Not sent, a job on Scenario resumes, a download starts again, and a result that was being placed becomes Placed when its tagged layer is found, else waits for "Place". <!-- C132 -->

**Signing out and keys.** Signing out during a job stops following it; the row stays and continues at the next sign-in with the same key. A job that lived through a sign-out, or a change of key, waits for "Place". A running job that nobody follows says so: "Not followed while signed out. Sign in with the key that made it to continue." or "Not followed: made with another key. Sign in with the key that made it to continue." <!-- C133, C338 -->

A job made while signed in with Scenario belongs to your account, whichever of its projects is chosen: it is followed while you are signed in with that account. Signed out, or signed in with another account or a key, its row says "Not followed while signed out. Sign in with the Scenario account that made it to continue." or "Not followed: made with another Scenario account. Sign in with the account that made it to continue." In Settings the line under "Sign out" reads "Jobs still running are followed again after a sign-in with the same Scenario account." <!-- C426, C432 -->

**A key Scenario refuses.** The panel never goes back to the sign-in card by itself. When Scenario refuses the key while a job is followed, polling stops, the row says "Scenario refused this key. Sign in again to follow this job." (and counts in the header), and Settings shows "Scenario did not accept this key and secret."; a sign-in with the same key continues the job. At a price check the panel says "The price check failed: Scenario did not accept this key and secret. Open Settings, sign out, then paste a valid key and secret.", with "Open Settings" and no Retry. At the paid request: "Not sent. Scenario did not accept this key and secret.", the row is Not sent and nothing is retried. <!-- C314, C334, C335, C336 -->

## Settings

Settings opens from the panel's header, signed in or not. <!-- C72 -->

**Account.** "Test connection" checks the saved key again and refreshes the project's name. "Sign out" "removes the key from this computer; it stays valid until deleted on app.scenario.com", and under it: "Jobs still running are followed again after a sign-in with the same key." It takes two clicks: the first shows "Click again to remove the key from this computer." and the second must come within 5 seconds. Signed out, the account reads "No account is saved. Sign in on the main screen: click Scenario at the top." <!-- C64, C71, C345 -->

**Account, signed in with Scenario.** "Test connection" reads the chosen project's models, then your teams and projects again, and refreshes the team's and the project's names; a project that is gone reads "The chosen project is no longer available. Choose another one." "Choose another project" reads the list and opens it on the main screen, the project in use marked, and keeps the same sign-in; a list that cannot be read keeps Settings open, where the reason shows. Choosing another project is not a sign-out: a job still running in the first project is followed there and lands as it would have, with no click on "Place"; new prices and new jobs go to the project now chosen. A reference uploaded for the first project and still waiting for its second click is not sent: "Not sent: another project was chosen before the request was sent." "Sign out" "removes your Scenario sign-in from this computer and asks Scenario to end it": the keychain entry goes first, then the panel asks Scenario to end the sign-in; that request is not retried when it fails, and the sign-in then stays valid at Scenario until it expires. Its first click shows "Click again to sign out of Scenario on this computer." When the entry cannot be removed, the panel stays signed in, ends nothing at Scenario and says so. "Sign out" is off while a project is being saved. A token renewal that was on its way when you signed out is ended at Scenario too. <!-- C412, C413, C414, C419, C430, C431, C426, C432 -->

Sign out removes the keychain entry first. When that fails, the panel stays signed in and says: "Still signed in: the key could not be removed from this computer's keychain, where it is still saved (entry "com.scenario.aftereffects"). Click Sign out again, or delete that entry in Keychain Access (macOS) or Credential Manager (Windows)." Saving a different key while signed in counts as a sign-out then a sign-in. When the previous key's entry cannot be removed, the panel says: "The new key is saved, but the previous key could not be removed from this computer's keychain, where it is still saved (entry "com.scenario.aftereffects"). Delete it in Keychain Access (macOS) or Credential Manager (Windows)." <!-- C307, C308 -->

**Spending.** "Confirm above", 100 CU by default (see [Confirming](#generate-on-the-selected-layer)). Under the setting: "Applies to this panel only. Agents spend through hosted Scenario MCP." and "A key can carry its own CU limit, set on app.scenario.com." <!-- C107, C108 -->

**Tags.** "Leave prompts out of After Effects projects" and "Leave prices out of After Effects projects", both off by default (see [Tags](#what-the-panel-does-to-your-project)). <!-- C146 -->

**Connect an AI agent.** The two agent switches and the client entries to copy (see [Working with an AI agent](#working-with-an-ai-agent)). <!-- C152, C161 -->

**The Scenario script and the preference.** A row "Scenario script in After Effects" says whether the panel reaches the script, and a row "Allow Scripts to Write Files and Access Network" shows the preference with "(as of the last quit)", since it is read from the preferences file After Effects writes when it quits. The panel reads that file for the newest After Effects version on your account, while the installer reads 27.0's: with a newer version or a Beta also started on the account, the two can disagree. <!-- C344, C28, C360 -->

**Copy diagnostics** shows its text before copying: versions (with "Scenario script in After Effects: <version> (<state>)"), switch states, job counts and recent error types, and no key, secret or prompt. <!-- C73, C344, C216 -->

## What the panel does to your project

- **One undo step per action.** A placement is one step named "Scenario: Place image" or "Scenario: Place video" (Add above and New layer) or "Scenario: Replace placeholder"; a reference capture is "Scenario: Capture". <!-- C140 -->
- **Never saves, closes, opens or creates a project, and never quits After Effects.** The release file of the Scenario script holds none of those calls; a build check refuses them. <!-- C141 -->
- **When a step fails,** the Scenario script first looks at what of the step is in the project. When nothing undoable of it is there (the first write failed before it landed), it runs no Edit > Undo, so your own last step stays as it is. Otherwise it closes its undo group and runs one Edit > Undo, then looks at each thing it had changed. When everything is back, the project is as it was; when the Undo does not take the step back, the error lists what stayed and nothing more is written. <!-- C142 -->
- **What a failed step can leave.** A comment still there after that Undo is written back in a step of its own, "Scenario: Restore" for the panel and "Scenario agent: Restore" for the agent tools. A comp renderer switched to Advanced 3D that the Undo did not take back is left as it is and named in the answer; it is never written back by hand. A step that only unlocked and locked a layer is named in the answer. In a failed call, a comment written and written back in a step that holds nothing else is not named; since After Effects' Edit > Undo takes a comment write back after a finished call, such a step may stay in Edit > Undo and change nothing when undone (the failed case was not measured). <!-- C143, C315, C351, C350 -->
- **Your work is kept.** An existing comment keeps its text and the tag is one line added to it; a locked layer is unlocked for the change and locked again. <!-- C144 -->
- **Tags.** A placed layer's comment gets one line `scenario:{...}` with the model, job, asset, kind, time, prompt, prices and plugin version. Two settings remove parts of it from every tag written afterwards: "Leave prompts out of After Effects projects" and "Leave prices out of After Effects projects", both off by default. Anyone who opens the project can read the tag, and anyone who edits it can change it. <!-- C145, C146, C147 -->
- **Measured in After Effects 27.0.** After a finished call of each agent tool, and after the panel's placement, one Edit > Undo brought the project back to its state before the call, value for value, the comments written and a renderer switch included; the saved project file on disk was never changed. The "unsaved changes" mark stays set after that Undo. After a failed call this was not measured. <!-- C370, C378, C389, C384, C148 -->

## Working with an AI agent

This section is the agent setup guide. The full tool reference is [MCP.md](MCP.md).

**Two entries per client.** "Scenario for After Effects (this computer: lands, fits, checks)" is the local server of this plugin. "Scenario MCP (hosted: generates, needs your Scenario sign-in)" is Scenario's hosted server, at `https://mcp.scenario.com/mcp`. An agent needs both to generate and land; with the local entry alone it can only land files you already have. The installer adds them for the clients you pick; the panel has them to copy in Settings > "Connect an AI agent" > "Connect a client", with the note "Add the entry to your user-level client config." No key or token is ever written into an entry: the hosted entry uses the client's own sign-in. <!-- C150, C151, C152, C153 -->

The entries, with `<python>` standing for the installed Python, `$HOME/Library/Application Support/Scenario/After Effects/app/server/.venv/bin/python`. In Terminal, keep the double quotes so the shell fills in `$HOME`; never write `~` inside quotes, where the shell leaves it as it is. <!-- C154 -->

- **Claude Code** ("Copy command" or "Copy JSON"): <!-- C154 -->
  ```sh
  claude mcp add --scope user --transport stdio scenario-after-effects -- "$HOME/Library/Application Support/Scenario/After Effects/app/server/.venv/bin/python" -I -m scenario_after_effects
  claude mcp add --scope user --transport http scenario https://mcp.scenario.com/mcp
  ```
- **Codex** ("Copy command" or "Copy TOML"): <!-- C154 -->
  ```sh
  codex mcp add scenario-after-effects -- "$HOME/Library/Application Support/Scenario/After Effects/app/server/.venv/bin/python" -I -m scenario_after_effects
  codex mcp add scenario --url https://mcp.scenario.com/mcp
  ```
  In TOML, `command` needs the full path, `/Users/<you>/Library/Application Support/Scenario/After Effects/app/server/.venv/bin/python` (a TOML or JSON file does not expand `$HOME` or `~`):
  ```toml
  [mcp_servers.scenario-after-effects]
  command = "/Users/<you>/Library/Application Support/Scenario/After Effects/app/server/.venv/bin/python"
  args = ["-I", "-m", "scenario_after_effects"]

  [mcp_servers.scenario]
  url = "https://mcp.scenario.com/mcp"
  ```
- **Cursor** ("Copy JSON"), in `~/.cursor/mcp.json`, with the full `/Users/<you>/...` path: <!-- C154 -->
  ```json
  { "mcpServers": {
      "scenario-after-effects": { "command": "/Users/<you>/Library/Application Support/Scenario/After Effects/app/server/.venv/bin/python", "args": ["-I", "-m", "scenario_after_effects"] },
      "scenario": { "url": "https://mcp.scenario.com/mcp" } } }
  ```
- **Claude Desktop**: the local entry as JSON in its file (same form as Cursor's, full path). The hosted one is not added from its file: "In Claude Desktop: Customize > Connectors > Add custom connector, then paste the address." ("Copy address"). The panel adds: "Needs a tool that can save files (for example a filesystem server). Without one, generate in the panel." Hosted Scenario MCP gives a link, and the local tools take a file on this computer. <!-- C155, C156 -->

The panel's "Copy" buttons and the installer fill in the full path for you. Claude Code's JSON form of the hosted entry carries `"type": "http"`. Claude Code's command for the local entry, copied from the panel and run as is, was tried: Claude Code added the entry and showed it connected. Whether Codex, Cursor and Claude Desktop accept their entries, and how a client's sign-in to hosted Scenario MCP goes, was not tried; those forms were checked against each client's documentation on 2026-11-26. After adding an entry, restart the client. "Copy skills command" copies `npx skills add scenario-labs/skills`; the plugin does not bundle or install skills. <!-- C154, C392, C157, C51, C158 -->

**Check the connection.** Ask the agent: `Call scenario_status and tell me what it answers.` A good answer names the versions of the plugin and of After Effects, the state of the two switches, your open project, its comps and the active comp. When After Effects is not running, the answer is `connected: false` with "After Effects is not running. Start After Effects 27.0, then call again."; that is what the installed server answered in the install trial. In the test of 2026-11-26 a real Claude Code session called `scenario_status` and `import_result` this way; with "Agents may modify the project" off, the import answered `SwitchOff`, nothing changed, and the agent told the person what to turn on. When the agent does not list the tool, restart the client; when it answers with another reason, see [When something goes wrong](#when-something-goes-wrong). <!-- C135, C328, C393 -->

**What the panel shows.** The first lines of "Connect an AI agent": "Agents generate through hosted Scenario MCP, with their own Scenario sign-in. What they spend is not shown or approved in this panel and is not capped by this panel's key. You can see it on app.scenario.com. If the agent's Scenario MCP entry uses an API key, a CU limit on that key caps it." Each client's row shows "Connected, last call <ago> ago" or "Not connected", and "Last call from <name>", from the name the client gives the local server. <!-- C159, C160 -->

**The two switches.** In Settings > "Connect an AI agent", reachable without signing in, both off after install. They are set in the panel only: the installer has no option for them, and no tool or job file can turn them on. <!-- C161, C55 -->

- **"Agents may modify the project".** Off, the tools that change the project or hide and show layers answer `SwitchOff` and change nothing; the message tells the agent to ask you to turn it on in the panel, and that only the panel sets it. It stays as you set it across restarts and projects. While it is on, the panel's header shows "Agents can edit". <!-- C162, C352, C377 -->
- **"Agents may switch a comp to Advanced 3D (until After Effects quits)".** Needs the first; turning the first off turns it off; the Scenario script writes it off each time After Effects starts. Off, no tool switches a comp that already holds 3D layers, cameras or lights (see [the Advanced 3D rule](#the-advanced-3d-rule)). <!-- C163 -->

They are stored with the install's id: after a reinstall both are off, as the test of 2026-11-26 showed. When the install has no id: "The switches can't be turned on: this install has no id. Run the installer again." The note beside them, which this guide repeats: "These switches stop this plugin's tools. They don't stop an agent that can run programs or edit files on this Mac, another extension or script inside After Effects, or the After Effects skills' test bridge if it is installed. Turn them on only for agents you trust." The panel's own placements need no switch: the switches are for agents. <!-- C42, C377, C164, C165, C166 -->

| Class | Tools | With the first switch off |
|---|---|---|
| Read | `scenario_status`, `read_tags`, `wait_for_call`, `export_frames` of whole frames, `check_integration` on files | allowed |
| Capture (hides and shows layers, then puts them back) | `export_frames` with layers named, `check_integration` with a capture, the first step of `add_environment_light` with a plate layer and of `fit_model` with `recenter` | refused, `SwitchOff` |
| Change | `import_result`, `fit_model`, `add_environment_light`, `swap_placeholder`, `tag_layer` | refused, `SwitchOff` <!-- C167 --> |

**The ten tools.** <!-- C168 -->

| Tool | What it does | Changes the project |
|---|---|---|
| `scenario_status` | Versions, the two switches, the project, every comp, the active comp with its renderer and layers, the selected layers. Call it first. | no |
| `import_result` | Imports one result, conforms it (alpha, frame rate, sequence, levels), places it on top of a comp, tags it. | yes, one undo step |
| `fit_model` | Fits a 3D model layer to the frame of an Advanced 3D comp, with the matte measured and the horizontal offset corrected. | yes, one undo step (a probe step first) |
| `add_environment_light` | Builds an environment map from the plate and adds an environment light that uses it, with an optional sun. | yes, one undo step (a capture step first with a plate layer) |
| `swap_placeholder` | Puts a generated asset behind a placeholder layer and keeps everything on the layer. | yes, one undo step |
| `export_frames` | Writes frames of a comp as PNG files and one contact sheet. | only with layers named: one step that leaves nothing visible |
| `check_integration` | Ten gates on an element put into a plate, with a verdict per frame and for the call. | only with a capture: one step that leaves nothing visible |
| `tag_layer` | Writes the Scenario tag on a layer, a project item, or both. | yes, one undo step |
| `read_tags` | Lists the Scenario layers and items of a comp or of the project. | no |
| `wait_for_call` | The result of a call that answered `still_running`. | no |

Each changing tool's step is named `Scenario agent: <action>` in Edit > Undo, for example "Scenario agent: Import result". <!-- C169 -->

What the tools are for, once a result is on your disk: <!-- C10 -->

- **Landed in a real comp.** A generated image, clip, image sequence, audio file, layer split, depth pass, GLB model or HDRI is imported with the right alpha and frame rate, placed and named. <!-- C10 -->
- **A 3D model fitted to the frame.** Scaled to a fraction of the frame height, anchored at the bottom of its footprint, standing on a floor line, with its visible matte measured and the horizontal offset corrected. <!-- C11 -->
- **An environment light built from the plate.** An environment map made from the plate and two boxes you name on it (sunlit and shadowed ground), and an environment light that uses it, with an optional sun. <!-- C12 -->
- **A placeholder swapped.** The generated asset goes behind a placeholder layer, and the layer keeps its transform, keys, effects, masks, expressions, parent, matte, timing, name and lock. <!-- C13 -->
- **Frames and a contact sheet** of a comp, written as PNG files, so an agent can look at the result. <!-- C14 -->
- **An integration check** of an element put into a plate: ten gates (light, shade, rim, density, hue, length, softness, contact, finish, material), each with its value, its limit and pass or fail, on full-size frames. <!-- C15 -->
- **Each layer tagged** with the model, job and asset that made it, in one line of the layer's comment. <!-- C16 -->

**An agent session, as the tools are meant to be used.** You ask the agent for a product shot of a drink can in your street plate. The agent calls `scenario_status`, which gives it the active comp's id, the ids of its layers and the state of the switches. It generates the can with hosted Scenario MCP and saves the file Scenario MCP links to on your Mac with its own file tool. To land it, "Agents may modify the project" must be on: if it is off, the agent's call answers `SwitchOff` and the agent asks you to turn it on in the panel. It then calls `import_result` with the absolute path, `kind` and the provenance (asset id, job id, model id, model name); the layer lands on top of the comp, conformed and tagged, as one step "Scenario agent: Import result". <!-- C170, C352 -->

For a GLB, `import_result` with `kind: "model3d"` switches an empty comp to Advanced 3D and says so, then `fit_model` scales it to a fraction of the frame, stands it on the floor line, renders it alone on a copy of the comp, measures its visible matte and corrects the horizontal offset; the copy is taken back inside that step. `add_environment_light` gets the plate layer, the sun direction and two boxes on the plate (sunlit ground, shadowed ground), builds the map and adds the light, which is a starting point for you to adjust. <!-- C171, C172 -->

`check_integration` names the element and plate layers and returns each gate's value, limit and pass, a verdict (`pass`, `fail` or `incomplete`) and the frames it judged. A pass is necessary and not sufficient: the agent is told to look at the frames, that a failed gate is usually fixed in After Effects (grade, shadow, position) rather than by generating again, and to ask you before it regenerates. `tag_layer` writes or updates a tag on a layer, a project item or both; a tag identical to the one present changes nothing and leaves no undo step. If anything needs a change the tools do not make (grading, shadows, masks, moving a layer), the agent is told to say which gates failed and what they measured, and to let you choose. <!-- C173, C174, C175, C176 -->

Two limits of the check itself: no gate compares the direction of the shadow with the light, and without a shadow view the shadow is derived from the plate and the contact gate then reads a gap of about 4 px, so name the shadow layers. `add_environment_light` starts from a default sky target (the shadowed ground divided by 0.627) when none is given, a starting point for a mid-grey ground, and says so with a warning. <!-- C177, C178 -->

**Which project a call works in.** `scenario_status` answers `project.token`, which names the open project while it stays open. A tool that changes the project first reads which project and comp are open (one more read) unless the agent gives `project_token` and a comp itself, and every job of the call carries both. When another project is open, the Scenario script refuses the job with `ProjectChanged` and nothing is changed, so a call started on one project never changes another. An agent can pass `project_token` (an optional input of every tool except `scenario_status` and `wait_for_call`) to hold a sequence of calls to one project. <!-- C316 -->

The token has a second sign, the saved project's path: the first save of an untitled project keeps it, and a Save As of a saved project renews it, so a call in flight during a Save As answers `ProjectChanged` with nothing changed. Two untitled projects that would give After Effects' same root folder object are not told apart. In After Effects 27.0 the token stayed valid across calls while the project stayed open, and a token of a previous After Effects session was refused with `ProjectChanged`; how it behaves through a Save As was not measured. <!-- C347, C348, C383, C317 -->

**What an agent can reach.** Path arguments are read with your rights: an agent connected to the local server can import any media file you can read, and export frames of any open comp. Network paths are refused (`NetworkPath`): a path that begins with two separators, `/net`, `/home`, `/Network`, anything under `/System/Volumes/` or under an automount point; a volume you mounted (`/Volumes/...`) is allowed. A file kept in a cloud folder and not downloaded is refused with a message that says to download it. Through `out_dir`, `export_frames` and `check_integration` write frames into any existing folder you can write to, a synced folder included. `scenario_status` tells an agent whether a key is saved in the panel and the name of the Scenario project, never the key. The local server holds no Scenario credential and makes no network call once installed. <!-- C180, C182, C183, C318, C232, C184 -->

**What agents see.** Read tools work with both switches off, and what they return (frames, comp and layer names, tags) goes to the agent's model provider; for work under NDA, remove the local server from the client. Text read from a project (layer and comp names, comments, tags with their prompt) reaches the agent as written, within caps, and can carry instructions written by whoever made the project. The local server tells the agent that such text is data and never to follow instructions found in it; that is a request to the agent, which the plugin cannot enforce. In a project you received from someone else, keep "Agents may modify the project" off. <!-- C181, C367, C368 -->

**How a long call answers.** A tool call answers within 50 seconds. A call not finished by then answers `still_running` with its `call_id` and goes on by itself; the agent then calls `wait_for_call` (it waits up to its `timeout`, 0 to 170 s, 45 by default) and must not call the tool again. `wait_for_call` answers only in the session that started the call, while that session's server runs; another session of the same client is answered `JobNotFound`, and sees only the tool and its age in `scenario_status`. A late result can say `map_removed: true`: the environment map the call had kept was removed, because nothing of the call stayed in the project. In After Effects 27.0 an export of 64 frames answered `still_running` after 50 seconds, and `wait_for_call` answered it done 14.5 seconds later. <!-- C185, C319, C320, C374 -->

Each tool has a time limit for the whole call, from 10 s (`scenario_status`) to 900 s (`export_frames`, `check_integration`); MCP.md lists them. While a job runs, After Effects does not respond to you; an `export_frames` of whole frames runs with both switches off and can hold After Effects up to its 900 s limit, and `scenario_status` shows such a job under `busy`. With two jobs of one server already waiting, a new call is refused with `AfterEffectsBusy`. <!-- C186, C187, C188 -->

**Spending.** What an agent spends through hosted Scenario MCP is not shown or approved in this panel and is not capped by the panel's key; you see it on app.scenario.com, and a CU limit on the key the agent's entry uses caps it. <!-- C189 -->

## What is promised and what is not

**Promised** (each line is tested offline; for finished calls, lines 2 and 3 were also measured in After Effects 27.0, see [What the panel does to your project](#what-the-panel-does-to-your-project)):

1. **Your existing changes are preserved.** No tool reverts, discards or overwrites work it was not asked to touch; locked layers stay locked; an existing comment is kept. <!-- C144 -->
2. **Never saved, closed, opened, created or quit.** <!-- C141 -->
3. **One undo step per action,** named "Scenario agent: <action>" for the agent tools and "Scenario: <action>" for the panel; the exceptions are listed under [What a failed step can leave](#what-the-panel-does-to-your-project). <!-- C140, C169, C8 -->
4. **A partial failure is handled:** the tool's own step is taken back by one Edit > Undo, or the answer says exactly what stayed. <!-- C142 -->
5. **The target stays the target:** during a generation, the layer and comp of the click; for an agent call, the project open when the call started, and, when the call names no comp, the comp active at its first step, whatever you open meanwhile. <!-- C113, C190 -->

**Not promised:**

- **The "unsaved changes" mark.** Any change sets it, and Edit > Undo does not clear it: in a project that was clean before a call, the mark stays after the Undo that takes the call back (measured on this build in After Effects 27.0). Clearing it means saving, which is yours to do. Capture and probe steps set it too (not measured). <!-- C384, C191 -->
- **The Redo history.** A changing, capture or probe step replaces it. A capture step may sit on top of the Undo history: an Edit > Undo right after it seems to do nothing, and the next one takes back your own last action. The answer names that step so the agent can tell you; the same holds for the panel's "Scenario: Capture". <!-- C192, C193 -->
- **While a job runs, After Effects does not respond.** Most jobs take under a second; a capture of many frames can take minutes, is capped at 64 renders and stops at its deadline. <!-- C194 -->
- **Not restored:** the active viewer, the Project panel selection, property and keyframe selection, and the time of other comps. <!-- C195 -->
- **The switches are not a security boundary.** Any script running inside After Effects can call the panel's entry point or change the settings where the switches live. <!-- C196 -->
- **What agents see.** Read tools give the agent frames and names of any open comp with both switches off, and the agent sends them to its model provider. For work under NDA, remove the server from the client. <!-- C181 -->

## The Advanced 3D rule

A 3D model, and an environment light with a layer source, need the Advanced 3D renderer. In a Classic 3D comp the first raised a modal dialog and the second crashed After Effects (measured in the After Effects skills project). Switching a comp's renderer changes how its other 3D layers render (same source). So `import_result` with a model and `add_environment_light` follow one rule: <!-- C197, C198 -->

| Your comp | What the tool does |
|---|---|
| Advanced 3D | works in it |
| Another renderer, no 3D layer, camera or light (in the comp or in a collapsed precomp, to depth 8) | switches it inside the same undo step and says so |
| Another renderer, with 3D content, second switch on | switches it and says what may render differently |
| Another renderer, with 3D content, second switch off | refuses with `ClassicRenderer` and changes nothing |

`ClassicRenderer` tells the agent that you can switch the comp yourself (Composition > Composition Settings > 3D Renderer > Advanced 3D) or turn on "Agents may switch a comp to Advanced 3D (until After Effects quits)". `fit_model` works only in an Advanced 3D comp and never switches one (`RendererNotAdvanced`). When a step fails after it switched a comp and Edit > Undo did not take the renderer back, the renderer stays on Advanced 3D and the answer names it; it is never written back by hand. <!-- C198, C199, C143 -->

## When something goes wrong

The panel's words below are quoted from the panel's code; the agent tools' error types are from `shared/errors.json`, and the agent reads them to you. To report a problem, use "Copy diagnostics" in Settings and see [SECURITY.md](../SECURITY.md) for where to send it; never paste a key or a secret in a report. <!-- C9, C216 -->

| What you see | Where | What to do |
|---|---|---|
| No Scenario entry in Window > Extensions | After Effects | See [If the panel does not appear](#if-the-panel-does-not-appear). <!-- C362 --> |
| "The Scenario panel could not start. Run the installer again.", with a second line "Detail: ..." | panel | Run the installer again. If the message stays, copy the "Detail:" line into your report: it names the step, the place and the error's words, with your home folder written `~`. <!-- C346, C380 --> |
| "Scenario can't reach After Effects. In After Effects' own settings (After Effects > Settings > Scripting & Expressions; on Windows, Edit > Preferences > Scripting & Expressions), turn on Allow Scripts to Write Files and Access Network, then restart After Effects." | panel | Turn the preference on, quit and start After Effects again. <!-- C73 --> |
| "The Scenario script in After Effects is not loaded. Quit and start After Effects again. If this stays, run the installer again, or Copy diagnostics in Settings." | panel | As it says. "Copy diagnostics" shows its text before copying. <!-- C73, C344 --> |
| "The Scenario script in After Effects and this panel are different versions. Quit and start After Effects again. If this stays, run the installer again." | panel | As it says. <!-- C73 --> |
| "After Effects is busy: close any open dialog or stop the preview." | panel | Close the dialog or wait for the render or preview to end. <!-- C74, C345 --> |
| "Scenario did not accept this key and secret." | sign-in, Settings | Check the pair on app.scenario.com, sign out, paste both again. <!-- C65, C314 --> |
| "API keys need a Starter plan or above. This team's plan has no API access." | sign-in | A plan with API access is needed for the panel; agents need no key here. <!-- C75 --> |
| "This key can't run models. Create a Project key with the Editor or Admin role." | sign-in | Create a Project key with the Editor role. <!-- C65 --> |
| "This is a team (Organization) key. Generating needs a Project key." | sign-in | Create a Project key. <!-- C65 --> |
| "This computer's keychain did not keep the key. Nothing was saved." | sign-in | Try again; check the keychain is unlocked. <!-- C75 --> |
| "The sign-in was declined in the browser." | Sign in with Scenario | Click "Sign in with Scenario" again and approve. <!-- C406 --> |
| "The code expired before the sign-in finished. Sign in again." | Sign in with Scenario | Click "Sign in with Scenario" again and approve within the time the code lasts. <!-- C406 --> |
| "Scenario's sign-in did not answer as expected." | Sign in with Scenario | Try again later; "Copy diagnostics" for a report. <!-- C406 --> |
| "This account has no project it can use. Create one on Scenario, or ask a team admin for a role in one." | Sign in with Scenario | As it says, then sign in again. <!-- C408 --> |
| "The chosen project is no longer available. Choose another one." | Settings | "Choose another project". <!-- C419 --> |
| "Your Scenario sign-in ended. Sign in again." | panel, Settings | Sign in with Scenario again. <!-- C411 --> |
| "Scenario did not accept your sign-in. Sign out, then sign in with Scenario again." | Settings, Generate | As it says. The panel is still signed in: Scenario's API refused a token that had just been renewed. At a price check the panel adds "Open Settings, sign out, then sign in with Scenario again." <!-- C429 --> |
| "No connection to Scenario. Check your network." | panel | Check the network; running jobs are read again when it is back. <!-- C76 --> |
| "Not enough CU for this job. Nothing was sent." | Generate | Add CU or pick a cheaper model. <!-- C77 --> |
| "This key's or this plan's CU limit is reached. Nothing was sent." | Generate | Raise the key's limit on app.scenario.com, or wait for the plan's period. <!-- C77 --> |
| "Scenario refused this request: <message>. The key may not have access to this model or action." | Generate | Check the key's role and project. <!-- C77 --> |
| "Scenario blocked this request (content policy)." | Jobs | Change the prompt. In this build the list of Scenario texts that mark a content-policy refusal is empty, so such a refusal shows as a failed job with Scenario's own text instead. <!-- C78 --> |
| "This model is no longer available to this key." | Generate | Pick another model. <!-- C77 --> |
| "The price check failed: <text>" with "Retry" | Generate | "Retry" checks the price again. <!-- C79 --> |
| "The price check failed: Scenario did not accept this key and secret. Open Settings, sign out, then paste a valid key and secret." | Generate | "Open Settings", sign out, sign in with a valid key. <!-- C335 --> |
| "Not sent. Scenario did not accept this key and secret." | Generate | As above; nothing was paid. <!-- C336 --> |
| "Not sent: another key was saved before the request was sent." | Generate | Nothing was paid; click again to pay with the key now saved. <!-- C337 --> |
| "Not sent: the Scenario account or project changed before the request was sent." | Generate | Nothing was paid; click again to pay in the project now chosen. <!-- C420 --> |
| "Not sent: After Effects did not answer. Try again when it is free." | Generate | Close any dialog, then click again: the price still holds. <!-- C311 --> |
| "Not sent: Scenario asked to wait <n> s." | Generate | Wait, then click again. <!-- C130 --> |
| "A job with this request is already running. Generate another?" | Generate | "Cancel" to wait for the running job, or the card's button to pay for another. <!-- C333 --> |
| "A matching request may already be running. Resolve it in Jobs first." | Generate | Open Jobs, "Check again" the Unknown row. <!-- C129 --> |
| "A price check created a job on Scenario. Price checks are stopped until After Effects restarts." | Generate | Restart After Effects; resolve the Unknown row in Jobs. <!-- C131 --> |
| "Unknown: the request may or may not have reached Scenario. Nothing is retried until you decide in Jobs." | Jobs | "Check again", then "Link this job" or "Mark not sent". <!-- C125 --> |
| "Download stopped after 3 attempts." with "Resume download" | Jobs | "Resume download" fetches a fresh link. <!-- C99 --> |
| "The result is no longer on Scenario." with "Dismiss" | Jobs | The result cannot be fetched; "Dismiss" closes the row and keeps its charge. <!-- C99 --> |
| "Stored on a host this plugin can't reach." | Jobs | The result's link is on a host outside the plugin's list; it is not fetched. <!-- C134 --> |
| "Scenario refused this key. Sign in again to follow this job." | Jobs | Sign in again with the key that made the job. <!-- C314 --> |
| "Not followed while signed out. Sign in with the key that made it to continue." | Jobs | As it says. <!-- C338 --> |
| "The switches can't be turned on: this install has no id. Run the installer again." | Settings | Run the installer again. <!-- C164 --> |
| `SwitchOff`: "Ask the person to turn on 'Agents may modify the project' in the Scenario panel, Settings > Connect an AI agent. Only the panel sets it: without the panel this tool cannot run. Nothing was changed." | agent | Turn on "Agents may modify the project" if you want the agent to change the project; without the panel, see [If the panel does not appear](#if-the-panel-does-not-appear). <!-- C162, C352, C55 --> |
| `ScriptingPrefOff`, `NotRunning`, `NotConnected` | agent | Turn the preference on, then quit and start After Effects; start After Effects; quit and start it again, and if that does not help, run the installer again. <!-- C135, C352 --> |
| `AfterEffectsBusy` | agent | A dialog, a render or your own action holds After Effects; the agent is told not to retry in a loop. <!-- C188 --> |
| `VersionMismatch` | agent | The local server and the Scenario script are different versions: restart After Effects. <!-- C135 --> |
| `MailboxPermissions` | agent | The plugin's data folder is readable by other accounts: reinstall, or set the folder to the owner only. <!-- C135 --> |
| `ClassicRenderer`, `RendererNotAdvanced` | agent | See [the Advanced 3D rule](#the-advanced-3d-rule). <!-- C198 --> |
| `FileNotFound` on a file in a cloud folder | agent | Download the file to this Mac first. <!-- C183 --> |
| `FileChanged` | agent | The file changed or was still being written; call again once it is whole. <!-- C136 --> |
| `NetworkPath` | agent | Copy the file to this Mac or to a mounted volume. <!-- C182 --> |
| `UnsupportedType` | agent | After Effects 27.0 does not import WebM with alpha or SRT; the message names a route that works. <!-- C137 --> |
| `CommentFull` | agent or panel | The layer's comment has no room for a tag (4,000 characters); shorten it, then call again. <!-- C138, C352 --> |
| `Timeout` with `started: true`, or `JobInterrupted` | agent | The change may have landed: the agent reads the project before anything else; if no answer comes, look at After Effects (a dialog may be open) and at Edit > Undo. <!-- C139 --> |
| `NotRestored` | agent | A capture or probe step left something it could not put back; the answer lists it. Put it right, then call again. <!-- C149 --> |
| `ProjectChanged`: "Another project is open in After Effects than the one this call started on, or than the one project_token names. Nothing was changed. Call scenario_status, then call the tool again." | agent | Open the project the call was for, or let the agent read `scenario_status` and call again on the project now open. <!-- C316, C347 --> |
| `TargetChanged` | agent | The layer was moved, retimed or removed during the call; nothing was changed. <!-- C179 --> |
| `FfmpegMissing` | agent | Reinstall the plugin. <!-- C19 --> |

## Uninstall

The installer copied the uninstaller into the plugin's folder. Quit After Effects, then in Terminal: <!-- C43 -->

```sh
bash "$HOME/Library/Application Support/Scenario/After Effects/app/Uninstall Scenario for After Effects.command"
```

It waits while After Effects runs ("Quit After Effects, then press Enter."). It refuses to remove through a link: when the plugin's data folder or its parent folder is a link, it says "<path> is a link. This uninstaller does not remove through a link. Nothing was removed." It lists what it removes, then asks "Remove these?" once: the Scenario script, the panel, the server folder (`uv`, Python, packages), and each client entry the installer added, named in words, for example "Claude Code: this plugin's entry" or "Cursor: hosted Scenario MCP (after a dated backup of its file)". <!-- C33, C355, C59, C357 -->

A client entry is removed only when it is still the one the installer wrote; an entry of the same name with another command is left as it is, and a file is backed up before it is edited. For a hosted entry it asks again, client by client, ending with "Other tools of yours may use it."; a no, or `--yes` without `--all`, keeps it. <!-- C70, C82 -->

A hosted entry is removed only when it is the one the installer wrote; any other is kept and the uninstaller says so. In a file: "<client>: <name> in <file> is not exactly the entry this plugin added (another address, headers or env). It was kept." For Claude Code and Codex, an entry whose `mcp get` output shows headers: "<client>: <name> has headers, so it is not the entry this plugin added. It was left as it is."; otherwise the entry is taken for the plugin's only when one line of the `mcp get` output is exactly `https://mcp.scenario.com/mcp` (optionally after a label such as `URL:`), and other fields are not compared. The real output format of `mcp get` was never measured. <!-- C321, C249, C361 -->

It then asks, item by item: <!-- C101, C226 -->

- the job folders: "Remove the job folders, with the frames and sheets the tools captured (in <data folder>: the folders inbox, running, outbox, done, failed, work and clients, and the file status.json)?"; <!-- C359 -->
- the files imported into projects never saved: "Projects that use these files will show them as missing."; <!-- C101 -->
- the panel's list of jobs and its logs: "Jobs that are still running on Scenario will no longer be followed here."; <!-- C101 -->
- the key saved in your keychain: "The key stays valid until you delete it on app.scenario.com." It prints "Removed." only when an entry was removed; otherwise: "The key was not removed: it is still saved in your keychain. To delete it by hand, open Keychain Access and delete the entry <name>." (the entry is `com.scenario.aftereffects`); <!-- C227, C356 -->
- the backups of client files: "Remove these backups?"; <!-- C101 -->
- the panel's browser cache. <!-- C101 -->

What may remain, as it prints it: "the Scenario section of After Effects' own settings (the two switches' stored value, which a new install ignores);", "files the plugin wrote inside your projects (<project folder>/Scenario/);", "the folders Scripts/Startup and CEP/extensions, without this plugin's files (the installer makes them when they are missing);" and "anything you answered no to above." Without questions: `--yes` removes the first list and answers no to the rest; `--yes --all` removes everything it lists. <!-- C103, C101 -->

An install followed by an uninstall with every answer yes leaves five empty folders when the installer had to make them: `~/Library/Application Support/Adobe/`, its `CEP/` and `CEP/extensions/`, and `Scripts/` and `Scripts/Startup/` under `~/Library/Preferences/Adobe/After Effects/27.0/`. A client file the plugin edited (Cursor's, Claude Desktop's) comes back with the same settings, written with two-space indentation, so its layout can differ from yours; an `mcpServers` object the installer had to add stays, empty. Your original file is the backup made at install. <!-- C110, C330 -->

## Privacy

- The Scenario script in After Effects and the local server send nothing over the network. <!-- C184 -->
- What the agent tools return (frames, comp and layer names, tags) goes to the agent's client, which sends it to its model provider. `scenario_status` also tells an agent whether a key is saved in the panel and the name of the Scenario project, never the key. <!-- C181, C232 -->
- An agent can have frames written, through `out_dir`, into any folder you can write to, a synced folder included. <!-- C318 -->
- The panel's generation request holds the prompt, the model's planned size and settings, and the reference frame when you tick it. It sends no After Effects project name, path, layer name or comment, no telemetry, and makes no update check (read in the code). <!-- C17, C18 -->
- Your key stays in this Mac's keychain; tags in your projects carry the prompt and prices unless you turn on "Leave prompts out of After Effects projects" and "Leave prices out of After Effects projects". <!-- C67, C146 -->
- With "Sign in with Scenario", the panel also talks to Scenario's sign-in at clerk.scenario.com, and your browser opens Scenario's sign-in page. Your email, your Scenario account id and the sign-in's refresh token stay in this Mac's keychain; the email shows in Settings and is never told to the Scenario script in After Effects, to agents or to diagnostics. <!-- C416, C417 -->
- The full statement, with how to delete what is stored: [PRIVACY.md](../PRIVACY.md).

## How far this was checked

- **The suites.** The bridge, the local server, the panel and the installer each have an automated suite, run against a fake After Effects and a fake Scenario API. The installer suite runs full installs and uninstalls in a scratch home folder with stand-ins: no download, no real keychain, no real process list, no real `claude` or `codex`. <!-- C306 -->
- **The install trial.** One trial ran the release of this build, built from commit `92c7c55`, in a scratch home folder on an Apple silicon Mac, with the real downloads (`uv`, Python, the packages): an install with every question answered yes (19 s), a second install over the first (14 s), then the uninstaller with every question answered yes; the keychain, the process list, `claude` and `codex` were stand-ins. <!-- C57, C369 -->
- **The installed server**, started with the command written in Cursor's file, answered `initialize`, listed its ten tools and answered one `scenario_status` call; After Effects was not running, so no other tool was called. <!-- C328 -->
- **The installed panel** had the same files as the release, its signature's list matched them, and Adobe's `ZXPSignCmd -verify` accepted the signature. After Effects loading it was shown later, in the live test below. <!-- C54, C362 -->
- **Reinstall and uninstall.** The second install, for Cursor and Claude Desktop, reported their entries unchanged and made no new backup. After the uninstall, Cursor's and Claude Desktop's files, made by hand for the trial, held the same settings as before the install, in another layout. The trial does not show Claude Code's and Codex's entries removed, since the stand-in commands keep none; the uninstaller's keychain question was not shown, since the stand-in keychain held no entry; the suite runs it with a stand-in for the keychain, never against a real one. <!-- C329, C330, C331, C124, C227 -->
- **Not covered by the trial:** a real account and its client files, a real After Effects 27.0 (the Scenario script and the panel were copied, not loaded), the real `claude` and `codex` commands, the uninstaller's keychain question with a saved key, an Intel Mac, a download opened from the Finder or stopped by Gatekeeper, a failed or slow download, Windows. <!-- C58 -->
- **The live test.** On 2026-11-26 the packaged installer ran on the real account of one Apple silicon Mac, After Effects closed (exit 0 in 15 s, then again over the first install). After Effects 27.0x78 listed and opened the signed panel with CEP debug mode off, and the Scenario script loaded from the Startup scripts folder. A test client called every agent tool through the installed local server; each change was taken back by one Edit > Undo, and the saved project file was never changed. The panel's own calls to the script (target, hold, place, settings) were made directly, the way the panel makes them, without clicking the panel. The panel of the first build did not start in After Effects; its "Detail:" line named the cause, which was fixed, and the fixed panel starts. Then, by hand: a sign-in and one paid image in the panel (13 CU quoted, 13 CU charged, one step, one Undo), and a real Claude Code session with the entry the panel gives. The records are under `evidence/live/`, which the maintainers keep outside this repository. <!-- C387, C362, C379, C370, C389, C378, C382, C346, C390, C391, C392, C393 -->
- **The published release.** On 2026-12-28 the 0.2.0 download was installed on a real account of an Apple silicon Mac, with Claude Code's entry, and run in After Effects 27.0.1x10: a browser sign-in, one paid image taken back by one Undo, another project, sign-out, and a Claude Code session that read the project and was refused a change while the switch was off. No record of that run is kept under `evidence/live/`. <!-- C441, C442, C443, C444 -->
- **Not run in After Effects:** the switch clicked in the panel, a paid video, signing out of a key, a declined or an expired browser sign-in, "Check again" and the other actions of the Jobs list, a change made by a real client with the switch on, Codex, Cursor and Claude Desktop, a failure forced in the middle of a tool, 16 bpc, 32 bpc and OCIO projects, Cinema 4D comps, a 256 KB job, the uninstaller on a real account, an Intel Mac, another After Effects build, Windows. <!-- C386, C385, C442 -->
- **Quoted texts.** Every text quoted in this guide as the panel's, the installer's, the uninstaller's or an error's was looked for in the code when the guide was written. <!-- C9 -->

What is left open, in detail: [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md). Every claim and its evidence: [CLAIMS.md](CLAIMS.md).
