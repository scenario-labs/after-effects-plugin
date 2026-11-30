# Privacy

This page describes what Scenario for After Effects sends and stores: the Scenario panel, the Scenario script that runs inside After Effects (called the bridge below), and the local MCP server `scenario-after-effects`. It applies to version 0.1.0, a private development build. The panel is a client of your own Scenario account: what Scenario does with what it receives is governed by Scenario's [Terms](https://www.scenario.com) and [Privacy Policy](https://www.scenario.com/privacy-policy), which this page does not replace. <!-- x-release-please-version -->

Status: written against the code of this build (`panel/`, `host/`, `server/`, `installer/`). A statement that can be checked ends with an id; `docs/CLAIMS.md` gives each one its label (*verified live*: checked in After Effects 27.0x78 on 2026-11-26, with a sign-in and one paid image made by hand; *tested offline*: automated suites against fakes of After Effects and of Scenario's API; *not tested*: read in the code, no test) and its evidence. The Windows files were written and never run.

## What leaves your machine, and when

Only the panel talks to Scenario. The bridge and the local server send nothing over the network.

| What | When | Sent to |
|---|---|---|
| Your API key and secret | With every request to Scenario's API, as HTTP Basic authentication over HTTPS. Never with downloads [C200] | Scenario's API |
| Two sign-in reads (one model, the project listing) | **Save and test** and **Test connection**. The panel keeps the project's name and id from the answer [C202] | Scenario's API |
| With **Sign in with Scenario**: the panel's client id (no secret), then the device code while you approve, then the refresh token when the access token is renewed or when you sign out | When you click **Sign in with Scenario**, at each renewal of the short-lived access token, and at Sign out, which asks Scenario to end the sign-in [C402] [C407] [C408] | Scenario's sign-in, `https://clerk.scenario.com` |
| With **Sign in with Scenario**: the access token and the chosen project's id | With every request to Scenario's API, as a Bearer token over HTTPS, the project id as `projectId`; the listing of your teams and projects carries no project [C406]. A read about a job (its status, its result) carries the id of the project the job was made in, which can be another of your projects than the one chosen now [C422] | Scenario's API |
| Prompt, model, output size (and length for a video), the model's fixed settings | Price checks: once you have typed a prompt, and for each model of the list when you open it. Then the paid request when you click the priced button. A price check is the same request with `dryRun=true` [C203] | Scenario's API |
| The reference image, when you tick it | At the first click on the button, which uploads it and asks for the price; nothing paid is sent until your second click [C204]. It is a PNG of the comp frame at the playhead with the target layer hidden (Replace placeholder), or of the target layer alone (Add above) [C205] | Scenario's API, as an asset of your project, marked hidden |
| Job and asset reads | While a job runs; when a result is downloaded; when you use **Check again** on an Unknown job (the project's jobs from 10 minutes before the click to 60 minutes after it, and the prompts of those jobs, to find the one that matches) | Scenario's API |
| Download requests | When a job finishes and you place its result, without your key [C201] | `https://cdn.cloud.scenario.com` |
| Links you click | Only when you click; https links to scenario.com hosts open in your browser [C208]. "Create an API key" opens a Scenario Academy lesson on learn.scenario.com [C388] | The linked site |
| Scenario's sign-in page | When you click **Sign in with Scenario** or **Open the page again**: the page Scenario's sign-in names opens in your browser, with the code in its address; the panel opens an https address only [C413] | Scenario's sign-in page in your browser (`accounts.scenario.com` when checked on 2026-11-30 [C429]) |

The request body is the planned size and length, the model's fixed settings, the prompt and, when ticked, the reference's asset id [C203]. Uploaded images are stored by Scenario as assets of your project, like uploads made in the Scenario web app, and the members of that project can see them. The reference PNG is removed from the plugin's `work/` folder after the upload, and after a failed upload [C204].

**Never sent to Scenario by the plugin:**
- The After Effects project, its name or path, comp names, layer names or comments. The quote id, which the panel uses to avoid paying twice, stays on this computer [C206].
- Usage analytics or telemetry. This build sends none and makes no update check [C207].

**Never sent to anyone but Scenario's API:** your key and secret.

**At install time**, the installer downloads `uv` 0.13.6 from files.pythonhosted.org, `uv` downloads Python 3.11.13 from github.com, and the server's packages come from pypi.org [C210]. Nothing is downloaded before every file of the download has been checked against its list [C245]. These are ordinary HTTPS requests, which include your IP address. Once installed, the server makes no network request [C209].

**When you connect an agent**, what the local server's tools return goes to the agent's client, and the client sends it to its own model provider: frames, comp and layer names, the project's name and path, and tags with their prompts. See "What agents see" below. An agent that generates through hosted Scenario MCP (`https://mcp.scenario.com/mcp`) sends its requests to Scenario under its own sign-in; that path does not go through this plugin.

## Where it goes

| Destination | Purpose |
|---|---|
| `https://api.cloud.scenario.com` | Scenario's API: sign-in reads, price checks, reference uploads, generations, job and asset reads. The panel follows no redirect from it [C200] |
| `https://clerk.scenario.com` | Scenario's sign-in, with **Sign in with Scenario** only: the code, the tokens, and ending the sign-in. Form requests, no redirect followed [C413] |
| `https://cdn.cloud.scenario.com` | Downloads of results, through signed links that are fetched when needed and never stored; at most one redirect, to the same host [C201] |
| Your browser | Pages you open from the panel, on scenario.com hosts only: scenario.com, www.scenario.com, app.scenario.com, help.scenario.com and learn.scenario.com [C208] [C388]. With **Sign in with Scenario**, also the sign-in page Scenario's sign-in names, over https (`accounts.scenario.com` when checked on 2026-11-30) [C413] [C429] |
| Agent clients you connect | Whatever their tools read through the local server (below) |
| files.pythonhosted.org, github.com, pypi.org | Install only: `uv`, Python and the server's packages [C210] |

After Effects' own handling of your data is covered by Adobe's terms; this page does not cover it.

**What Scenario does with it.** Scenario runs your request with the provider of the model you chose. Scenario lists its sub-processors and model providers at [trust.scenario.com](https://trust.scenario.com). Scenario's Privacy Policy (last updated July 16, 2026) says Scenario may use your content to operate, secure and improve its services and AI models. Enterprise customers with a signed agreement get the commitments set out in that agreement instead. Read the policy for the details that apply to your plan.

## What is stored on your machine

The plugin's data folder is `~/Library/Application Support/Scenario/After Effects/` on macOS and `%APPDATA%\Scenario\After Effects\` on Windows. Below, paths without a folder in front are inside it.

| Item | Where | How long, and how to remove |
|---|---|---|
| API key and secret, with the Scenario project's name and id | macOS: one keychain entry, service `com.scenario.aftereffects`, named by the SHA-256 of the key id; `panel/account.json` holds only that name [C211]. Windows: the credential vault, same service [C212] | Until you sign out (Settings > Account > **Sign out**, two clicks), which removes the keychain entry first, then `account.json` [C229]. When the entry cannot be removed, the panel stays signed in and says the key is still saved and how to delete it [C307]; when you save a different key and the previous entry cannot be removed, it says so too [C308]. Signing out does not revoke a key: delete it on app.scenario.com |
| Your Scenario sign-in (with **Sign in with Scenario**): the refresh token, your email and account id as Scenario's sign-in gives them, the team's and the project's names and the project's id | The same keychain entry service, one entry named by a hash of the sign-in service, your account id and the project id; `panel/account.json` holds only that name. The access token is kept in memory only [C405] | Until you sign out, which removes the entry first and then asks Scenario to end the sign-in; that request is not retried, and a sign-in it did not end stays valid at Scenario until it expires [C408]. Saving a key or signing in again replaces it and asks Scenario to end it; that request is not retried either [C408]. When Scenario ends the sign-in, the panel removes it too [C407]. The uninstaller's keychain question removes it without ending it at Scenario [C414] |
| Job ledger | `panel/jobs/<row id>.json`, one file per job: model, kind, the parameters without the prompt, a SHA-256 of the prompt, the quote id, prices quoted and charged, Scenario's job and asset ids, the hash of the key, and where the result goes. A job made with **Sign in with Scenario** carries, in place of a key's hash, a hash of the sign-in service, your account id and the project, a second hash of the sign-in service and your account id alone, and the id of the Scenario project it was made in, so the job is read in its own project whichever project you choose later [C422]. It holds no prompt, key, secret or signed link [C213]. It also holds the After Effects project's path and name, the target comp's id and name and the layer's id [C214] | Every row is kept; this build prunes nothing [C215]. Delete `panel/`, or let the uninstaller do it |
| Panel settings and log | `panel/settings.json` (confirm limit, last model per kind, the last 20 error types) and `panel/logs/panel.log`. Neither holds a key, secret, Authorization header or prompt [C216]. The log is one file of plain lines, each capped [C217]; it is moved aside at 5 MB, and log files older than 7 days are removed when the panel starts [C218] | Delete `panel/` |
| Results the panel downloaded | Beside a saved project, in `<project folder>/Scenario/<kind>/<YYYYMMDD>/`; for a project never saved, in `imports/` [C219] | Delete the files. Projects that use them will show them as missing |
| Reference captures | `work/<id>/`, until the upload ends or fails [C204] | Removed by the panel; at start the panel also removes its own reference folders older than a day [C97] |
| Layer tags | One line in the comment of each result layer and its item: model, job and asset ids, kind, date, parameters, origin (`person` or `agent:<client>`), plugin version, and the prompt and prices unless you turned on **Leave prompts out of After Effects projects** or **Leave prices out of After Effects projects**. Links and file paths in the parameters are left out, and the prompt is cut so the comment stays within 4,000 characters [C220] | Both settings are off by default. Remove the line from the comment, or delete the layer. Tags travel with the `.aep` when you share it |
| Agent jobs (the mailbox) | `inbox/` and `running/` hold a job until the bridge takes it; it can hold the prompt an agent gave and the paths it named. `done/` and `failed/` keep records with no arguments, the last 200. A withdrawn or interrupted job is rewritten without its arguments. Call records (`work/<call id>/call.json`) store results with prompts removed [C221]. While the server that made a call runs, only that server reads its record; another session of the same client is answered `JobNotFound` [C319]. Once that session has ended, another session of the same client that knows the call id can read the record [C248] | Results in `outbox/` are deleted once read; the server keeps the last 200 files of `outbox/`, `done/` and `failed/` and removes old work folders [C222] |
| Frames, contact sheets and call records of agent tools | `work/<call id>/`, or `<folder>/scenario-<call id>/` when the agent names an existing folder | `work/` is trimmed at 7 days or 2 GB, oldest first; call records after 24 hours [C223]. A folder the agent named is not trimmed |
| Environment maps | `<project folder>/Scenario/environment_map/<YYYYMMDD>/`, or `imports/` for a project never saved | Delete the files |
| Heartbeat and client names | `status.json` (bridge version, After Effects version, process id, the running job, the two switches); `clients/<name>.json` (a client's name and the time of its last call) | Rewritten while running; removed by the uninstaller when you say yes |
| Switches and leave-out settings | After Effects' own settings, section `Scenario`. A switch that is on is stored as the install's id (`app/install_id`, a random value), so a value from another install reads as off; the second switch is turned off each time After Effects starts [C225] | A reinstall starts with both switches off. The section itself stays after an uninstall |
| Server, Python and packages | `app/` (with `app/tmp/` for the server's temporary files) | Removed by the uninstaller |
| Client configuration | The `scenario-after-effects` entry (a command and its arguments, no key) and, if you ticked it, the hosted Scenario MCP entry (an address); a backup `<file>.scenario-backup-<time>` of each file the installer edits [C228] | The uninstaller removes an entry only while it is still the one the installer wrote, after a dated backup [C228] |
| Clipboard | What you copy from the panel (a client command, diagnostics, a request for your admin, an error). None of these holds your key | Your clipboard manager may keep a copy |

The mailbox folders are made readable by your account only, and the server refuses to work in a mailbox that other accounts can open [C224].

## Deleting your data

- **Uninstaller** (`Uninstall Scenario for After Effects.command`, also copied into `app/` at install): after one confirmation it removes the bridge, the panel, `app/` and the client entries the installer added. It then asks, one by one, before removing the job folders with their frames, `imports/`, `panel/` (ledger, settings, logs), the keychain entry, the backups of client files and the panel's browser cache [C226]. The keychain question has not been run with a saved key [C227]. What can remain: the `Scenario` section of After Effects' settings, files inside your projects (`<project folder>/Scenario/` and layer tags), and anything you answered no to.
- **On this computer, by hand:** sign out in the panel, then delete the data folder above.
- **On Scenario:** delete uploaded images and results from your project in the Scenario web app. For anything else Scenario holds about you, including deletion of your account data, write to support@scenario.com as Scenario's Privacy Policy describes.
- **API keys:** delete them on app.scenario.com. Signing out does not revoke a key.
- **Agent providers:** what an agent read is held under your agreement with that provider.

## What agents see

The local server `scenario-after-effects` is started by your agent client (Claude Code, Codex, Cursor, Claude Desktop) and exchanges job files with the bridge through the mailbox folders. It holds no Scenario key and cannot spend.

- **What the ten tools return** (`docs/MCP.md`): `scenario_status` gives versions, the two switches, the After Effects project's name, path, bit depth and colour settings, every comp's name, the active comp with its layers (names, types, sizes, times), the selected layers, and what the panel told the bridge: whether a key is saved, the Scenario project's name and the number of Unknown jobs [C232]. `read_tags` gives the tags, prompts included when they are in the tag. `export_frames` and `check_integration` write frames and a contact sheet as PNG files and return their paths and measurements. The changing tools return names, ids and what they changed. Names are capped at 256 characters and tags are capped in what an agent receives [C232].
- **With both switches off**, an agent can read the project, read tags, export whole frames of a comp and run `check_integration` on files [C230]. A read with `export_frames` can hold After Effects for up to its 900 s limit.
- **Agents may modify the project** (off after install): with it on, agents can import and place results, swap placeholders, fit models, add environment lights, write tags, and isolate layers for a capture (which hides and shows layers, then puts them back). With it off, those calls answer `SwitchOff` and change nothing [C230].
- **Agents may switch a comp to Advanced 3D (until After Effects quits)**: needs the first switch. With it on, a tool may switch a comp that holds 3D layers, cameras or lights to the Advanced 3D renderer; with it off, such a call changes nothing [C230]. It turns off when After Effects starts again [C225].
- **Reach of path arguments.** An agent connected to this server can import any media file you can read, and export frames of any open comp into any existing folder you can write to through `out_dir`, a synced folder included [C318]. Paths that name another computer are refused, by the server and again by the bridge [C233].
- **What the panel tells agents.** `scenario_status` tells an agent whether a key is saved in the panel and the name of the Scenario project, never the key [C232].
- A job written into the mailbox cannot call the panel's functions (sign-in, switches, settings) [C231].
- Everything an agent reads goes to that agent's model provider, under your agreement with that provider.
- Text read from a project (layer and comp names, comments, tags with their prompt) reaches the agent as written and can carry instructions from whoever made the project; the local server asks the agent to treat it as data, which the plugin cannot enforce [C368].
- The switches stop this plugin's tools. They don't stop an agent that can run programs or edit files on this computer, or another extension or script inside After Effects. Turn them on only for agents you trust. The bridge needs After Effects' preference "Allow Scripts to Write Files and Access Network", which applies to every script in After Effects, this plugin's script among them.

## The website

after-effects.scenario.com counts downloads of the plugin. For each download of the plugin's zip from the site, it sends Scenario's analytics service (PostHog, US) one anonymous event: the version downloaded, the kind of client (browser, script, crawler or other) and the country the site's host reads from the connection. It keeps no IP address, sets no cookie and gives each event a new random identifier. The site's host, Vercel, also counts page views with its Web Analytics, which sets no cookie. The plugin itself sends no analytics [C398].

## Terms and contact

- Scenario's [Privacy Policy](https://www.scenario.com/privacy-policy) and Terms: linked from [scenario.com](https://www.scenario.com).
- Scenario Trust Portal: [trust.scenario.com](https://trust.scenario.com).
- Scenario documentation: [docs.scenario.com](https://docs.scenario.com).
- Privacy requests to Scenario: support@scenario.com.
- After Effects is covered by Adobe's terms.
- This plugin is open source under the MIT licence ([LICENSE](LICENSE)). Report security issues privately as described in [SECURITY.md](SECURITY.md), and never paste keys or secrets in a report.
