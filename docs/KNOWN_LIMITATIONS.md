# Known limitations

Scenario for After Effects 0.2.0. This page lists what the build does not do, what it does imperfectly, and what was not tested. The evidence is the four offline suites (bridge, local server, panel, installer), run with a fake After Effects and a fake Scenario API (*tested offline*); one install trial of the release built from commit `92c7c55`, in a scratch home folder, with the real downloads and stand-ins for the keychain, the process list, `claude` and `codex` [C57]; and the live test of 2026-11-26 in After Effects 27.0x78 on one Apple silicon Mac, whose records are under `evidence/live/`, which the maintainers keep outside this repository (*verified live*) [C1]. The published release was also run on 2026-12-28, with no record kept there: what that run showed is said where it matters, and is not labeled *verified live* [C441]. An id in brackets points to a row of [CLAIMS.md](CLAIMS.md). "The bridge" below is the Scenario script in After Effects. <!-- x-release-please-version -->

## Verified on one machine only

- **Apple silicon and two After Effects builds only.** The signed panel and the bridge were run on Apple silicon, in After Effects 27.0x78 and 27.0.1x10; an Intel Mac, another build of 27.x, After Effects (Beta) and Windows were not tried [C385].
- **The panel's signature.** The panel is signed with a self-signed certificate, made with Adobe's ZXPSignCmd 4.1.3; its list of files matches the panel as shipped and as installed, and ZXPSignCmd accepts it [C54]. The signature shows that the files are the ones that were signed; it does not say who signed them (OS Trusted: false, no timestamp) [C363]. After Effects 27.0x78 listed the panel in Window > Extensions and opened it with CEP debug mode off on that one Mac [C362] [C52]; `tools/package.py` records the signature in `RELEASE.json` and prints that line [C305].
- **If After Effects does not show the panel** on another machine: After Effects loads a CEP panel without a valid signature only with CEP debug mode on, and debug mode lets every unsigned extension load in every Adobe application that uses that CEP version [C304]. The plugin never turns it on [C53]; the guide gives the commands as the person's own decision, labelled not tested, and which key After Effects 27.0 reads (`com.adobe.CSXS.12` or `.13`) was not measured [C304].

## Not in this build

- **Without the panel, agents read and do not change.** "Agents may modify the project" is set in the panel only; the installer has no option for it, and a job written in the mailbox cannot reach the panel's calls [C55] [C231]. Without the panel, the read tools work (`scenario_status`, `read_tags`, `wait_for_call`, `export_frames` of whole frames, `check_integration` on files) and every tool that captures or changes answers `SwitchOff` [C167]. Generating from the panel needs the panel.
- **No notarized installer.** Whether macOS opens the downloaded `.command` with a double-click was not tested [C2].
- **Windows.** `install.ps1` and `uninstall.ps1` are written and were never run; the Windows path forms in the code were checked as text only [C21].
- **Other After Effects versions.** The installer writes into After Effects 27.0's folders only [C20]. The panel's manifest opens it in After Effects 27.0 to 27.9 [C343]; After Effects (Beta) 27.1 and versions after 27.0 were not tried [C21].
- **No update check and no telemetry** [C18].
- **No proposal card for agents.** With the first switch off, an agent's change is refused (`SwitchOff`); there is no card with Apply and Dismiss [C167].
- **No spending view for agents.** What an agent spends through hosted Scenario MCP is not shown, approved or capped by the panel [C189]. There is no log of agent calls in the panel.
- **No no-spend mode.** Agents spend through hosted Scenario MCP, so a switch in the panel would stop only the person's own button.
- **One Scenario project at a time.** The panel holds one key or one browser sign-in with one project; a browser sign-in can switch project in Settings ("Choose another project") [C413], a key cannot, and there is no "add a key for another project".
- **No renderer control in the panel**, and no side comp built for a model: the panel places images and video only [C87].
- **No skills bundled.** "Copy skills command" copies the command; the plugin does not install skills [C158].

## Installation

- **Scripting preference.** The bridge needs "Allow Scripts to Write Files and Access Network" [C26]. That preference lets every script in After Effects write files and use the network, this plugin's bridge among them [C29]. The installer reads it and never changes it [C27].
- **Two readings of the preference.** The panel's Settings reads the preference of the newest After Effects version on the account; the installer reads 27.0's. With a newer version or a Beta also started on the account, the two can disagree [C360].
- **Claude Desktop** gets the local entry in its file and no hosted entry [C49]; the hosted sign-in line and the spending line print only for a client that got a hosted entry [C51].
- **The installer copy in `installer/`** refuses to run; only the packaged release runs [C31].
- **The uninstall** leaves the Scenario section of After Effects' own settings and the files written inside projects [C103]. It also leaves five empty folders when the installer had to make them under Adobe's folders [C110]. A client file it edited comes back with the same settings, written with two-space indentation, so its layout can differ from the original [C330]. **The uninstaller was not run on a real account**: only in the scratch-home trial [C386] [C57]. Its keychain question was not shown in the trial [C124]; the suite runs it with a stand-in for the keychain only [C227].
- **The uninstaller's first list** names each client entry in words, hosted entries included, then asks about each hosted entry again [C357] [C82].
- **The install on a real account** ran once with `--yes` and again over the first install, with no client entry and no hosted entry [C387], and once from the published download, with Claude Code's entry written by the installer [C441]. The questions, the entries of the other clients and a download opened from the Finder were not run on a real account [C58]. The trial in a scratch home folder took 19 s and 14 s, the real install 15 s, on the connection of the Mac that ran them [C369] [C387].
- **Hosted entries of Claude Code and Codex.** The uninstaller takes one for the plugin's only when one line of `mcp get` is exactly `https://mcp.scenario.com/mcp`, optionally after a label such as `URL:`, and no header, Authorization or Bearer word shows; other fields are not compared [C361]. An entry whose output shows headers is kept [C249]. The real output format of `mcp get` was never measured [C361].
- **The payload list** (`SHA256SUMS.txt`) ships in the same folder as what it lists. It detects a damaged or mixed download; someone who can rewrite the list and the installer can change both. The zip's SHA-256, published apart from the download and checked with `shasum -a 256`, is the check for that [C245] [C246].
- **Client entries.** Claude Code's local entry, as the panel gives it, was added and connected [C392]; the one the installer writes was used by a real session [C444]. Codex, Cursor and Claude Desktop were not tried, nor a client's sign-in to hosted Scenario MCP [C157].

## Sign-in and keys

- **Three pastes the key parser does not catch:** a URL pasted by mistake, a pair in quotes, a single labeled line. Each reaches "Save and test" as typed and Scenario refuses it. Tested offline in `panel/test/auth-split.test.js`.
- **A key stored in the keychain or in a file** can be read by any program running under the person's account; the CU limit set on the key on app.scenario.com is the control that holds outside this computer [C69].
- **One key tried.** A sign-in by hand with one Project key saved it in the keychain [C390]. A Reader key, a team key, a refused pair and Scenario's refusals were not tried with a real key; signing out of a key was not run in After Effects [C66] [C386].
- **Sign in with Scenario was run twice in After Effects,** with no record kept. In the first run a real sign-in was approved, a project chosen, the sign-in kept across a restart, and Test connection answered [C415]. In the second, of the published release, a price check and one paid image, Choose another project, Sign out and Cancel worked too [C442] [C443]. A declined and an expired sign-in are tested against a fake of Scenario's sign-in only [C442]. Scenario's answers for a job read in another project than the chosen one were not checked [C427].
- **The keychain record of a browser sign-in was not measured.** On macOS it is one line of hexadecimal given to `security -i`, longer than a key's. One real sign-in's record was kept and read back; its length and the longest line the tool takes are not known. A record the keychain does not keep is noticed (it is read back) and the sign-in is not saved [C436].
- **A browser sign-in checks no role.** The panel lists every project the team listing gives and reads no role; what Scenario answers for a project where the account cannot generate was not measured [C425].
- **Ending a browser sign-in is one request.** Sign out, a key saved over it and a new sign-in ask Scenario once to end it; when that request fails it is not retried, and the sign-in stays valid at Scenario until it expires [C412]. The uninstaller removes it from the keychain without asking Scenario [C418].
- **No rule for a key or plan CU-limit message.** Scenario's wording for that refusal was never measured, so the panel has no rule that recognises it.

## Generation and prices

- **Two paid generations measured,** both images from the panel: 13 CU on the button and 13 CU charged, one step, one Undo [C391]; then, with a browser sign-in, 6 CU on the button and 6 CU charged, one Undo [C443]. A paid video, a range price, a "from" price and a reference upload were not run against Scenario [C386].
- **Prices are rounded to the thousandth of a CU.** A price above zero that rounds to 0.000 reads "under 0.001 CU"; only an exact zero reads "Free" [C102].
- **The charge is not compared with the quote** when the paid answer comes; a difference shows on the row after the job, as quoted and charged [C323].
- **Length rounding has no tolerance.** A layer of 180 frames at 29.97 fps (6.006 s) asks for 7 s on a model with one-second steps, and the person pays for 7 s [C92].
- **A reference takes two clicks.** The first click uploads a frame of the comp to the person's Scenario project before any price is shown [C105], and the frame stays there if they cancel [C106].
- **Content-policy refusals.** The list of Scenario texts that mark such a refusal is empty in this build, so a refusal shows as a failed job with Scenario's own text [C78].
- **Model choice.** The defaults follow Scenario's ranking at quality priority as read on 2026-11-26; no comparison of models on a same input was run [C88]. Two image models ranked above Nano Banana 2.1 and Ideogram 4.6 for that query and are not in the panel. The panel lists Wan 3.0 Prime where the ranking returned Wan 3.0; the two were not compared.
- **Sound.** Whether Grok Imagine Video 1.5 clips carry sound was not tested [C91].
- **Model descriptions.** Each model row says what sizes and lengths it makes; it says nothing of what the model is good for.

## Jobs

- **The job list keeps every row.** The panel shows every row that needs the person or is still running, then the newest finished rows up to six in all, and only the rows that need the person when they are six or more [C122]; the ledger on disk prunes nothing [C215].
- **The job list's actions** ("Check again", "Link this job", "Mark not sent", "Resume download") were not run in After Effects [C386].
- **The selection during a generation.** The panel holds the target before paying and places on it whatever is selected meanwhile [C113]; this was not run in After Effects [C386].
- **Save As during a generation.** The held target carries the project's token: a Save As of a saved project between the click and the placement makes the row say the project is not open and offer "Place here"; a first save of an untitled project still places [C349].
- **The active comp after a placement.** The comp that was active is not made active again; the selection and the comp's time are put back [C325].
- **A failed sign-out during a paid request.** A paid request in flight when the keychain removal fails can leave its row saying "signed out" while the account is still signed in [C324].
- **Get help and Report a problem** both open Scenario's help center; "Create an API key" opens a Scenario Academy lesson [C388].

## Agents and tools

- **Real clients.** Two real Claude Code sessions read the project and were refused a change with the switch off [C393] [C444]. A change made by a real client with the switch on, and Codex, Cursor and Claude Desktop, were not run [C386].
- **The switches are not a security boundary.** Any script running inside After Effects can call the panel's entry point or change the settings where the switches live [C196].
- **What agents see.** Read tools work with both switches off, and what they return (frames, comp and layer names, tags) goes to the agent's model provider [C181].
- **Text from a project can carry instructions.** Layer and comp names, comments and tags with their prompt reach the agent as written, within caps, and whoever made the project wrote them. The local server tells the agent that such text is data and never to follow instructions found in it [C367]; that is a request to the agent, which the plugin cannot enforce [C368]. Left open by choice; the guide advises keeping "Agents may modify the project" off for a project received from someone else.
- **Path arguments** are read with the person's rights [C180].
- **A job written by hand in the mailbox** can carry the values the server normally computes. Whoever can write there has the person's rights on this Mac; the bridge's own file check limits what such a job can import. Left open by choice. Jobs written straight into the inbox with the first switch off did not run in After Effects 27.0 [C376].
- **The bridge does not check the mailbox folder's owner and mode** before it takes a job; the server checks them before it writes one, and the installer makes the folder readable by the account only. Left open by choice [C353].
- **A comp or layer named by name** is looked up again by each job of a call; it is not pinned to its id at the first read, which would cost one more job per call. Left open by choice.
- **A file still being written** is refused (`FileChanged`); the server does not wait for it, and the agent calls again once it is whole [C136].
- **Busy server.** With two jobs of one server already waiting, a new call is refused `AfterEffectsBusy` [C188].
- **The project token** ties a call to its project. Its second sign is the saved project's path: a Save As of a saved project during a call answers `ProjectChanged` with nothing changed, and the first save of an untitled project keeps the token [C347]. Two untitled projects that would give After Effects' same root folder object are not told apart [C348]. In After Effects the token stayed valid while the project stayed open and a token of a previous session was refused [C383]; its behaviour through a Save As was not measured [C317].
- **A map kept after a restart.** When the server that made a call is restarted before the call's late answer, an environment map kept for that call stays in the project's folder; nothing deletes it later [C322].
- **A call's record after its session ended.** Another session of the same client that knows the call id can read that call's record once the first session has ended [C248].
- **No suite step runs the bridge's schema** on the jobs the server's tests write [C327].
- **Integration check.** No gate compares the direction of the shadow with the light; without a shadow view the contact gate reads a gap of about 4 px [C177]. Its thresholds rest on few real shots. A pass is necessary and not sufficient on its own [C174].
- **`sky_target` default.** Without a sky target, `add_environment_light` uses the shadowed ground divided by 0.627, a starting point for a mid-grey ground, and warns [C178].
- **`fit_model`** corrects the horizontal offset only; with a camera layer or a depth other than 0 the offset is reported and left unapplied.
- **The alpha lift** was set for a top alpha of 252 and 253 only; 253 was run in After Effects 27.0 [C372], 254 was not measured.
- **Project formats not run in After Effects:** 16 bpc, 32 bpc and OCIO projects, Cinema 4D comps, and a job of 256 KB; the live test used an 8 bpc project [C386].

## Undo and the project

Measured in After Effects 27.0 for finished calls: after a call of each changing tool, and after the panel's placements, one Edit > Undo brought the project back to its state before the call, value for value, comments and a renderer switch included [C370] [C378] [C391]. No tool saved the project file [C389]. What follows was not measured, or is measured and not done for the person.

- **Edit > Undo does not clear the "unsaved changes" mark.** In a project that was clean before a call, the mark stays after the Undo that takes the call back; clearing it means saving [C384]. Capture and probe steps set it too (not measured) [C191].
- **Failed calls.** A failure in the middle of a tool needs the fault build and was not forced in After Effects [C148] [C386]. The rules for them hold in the fakes only: a comment still there after the bridge's Undo is written back in a step of its own; a renderer switched to Advanced 3D that Undo did not take back is left on Advanced 3D and named in the answer, never written back by hand [C143].
- **A comment-only failure may leave a step that changes nothing.** In a failed call, a comment written and written back by hand in a group that holds nothing else is not named as an undo step. Since After Effects records a comment write in the group of a finished call, such a step may stay in Edit > Undo and change nothing when undone. The promise that no unnamed step stays covers lock pairs only [C350].
- **Lock writes.** Whether After Effects records a lock write in the open undo group is not measured; a step that only unlocked and locked a layer is named on that assumption [C326] [C315]. The count of locks belongs to one call [C351].
- **The Redo history.** Any changing, capture or probe step replaces it (not measured) [C192].
- **A capture step** changes nothing visible, so an Edit > Undo right after it seems to do nothing; the answer names it [C193].
- **While a job runs, After Effects does not respond**; a capture of many frames can take minutes and stops at its deadline. A 64-frame export took about 65 s in After Effects 27.0 [C194] [C374].
- **Not restored:** the active viewer, the Project panel selection, property and keyframe selection, and the time of other comps [C195].
- **Switching a comp's renderer** changes how its other 3D layers render [C197].

## Still to measure

SPEC 10.3 lists what to measure in After Effects 27.0; the live test of 2026-11-26 measured part of it [C1]. Still open:

- **The panel by hand:** the switch clicked in the panel, a paid video with the charge compared with the price, signing out of a key, a declined or an expired browser sign-in, the job list's actions, a generation during which the selection changes, the target is deleted or the project is saved under another name, a restart in the middle of a job [C386] [C442].
- **Agents:** a changing call from a real client with the switch on; Codex, Cursor and Claude Desktop; a client's sign-in to hosted Scenario MCP [C386] [C157].
- **The bridge:** failed calls and their Undo (fault build), lock writes in the undo group, the Redo history, 16 and 32 bpc and OCIO projects, Cinema 4D comps, the time a 256 KB job takes, the project token through Save As [C148] [C326] [C192] [C317] [C386].
- **The installer:** the downloaded `.command` opened from the Finder, the uninstaller on a real account, the real `mcp get` output, an Intel Mac and Windows [C2] [C386] [C361] [C385].

**Test gaps.** The last review of the bridge and the local server changed their rules one at a time, 78 changes in all: 53 made a test fail, 11 change nothing a test could see, and 14 show a rule that no test holds. Among them: the comp a call is pinned to when a caller gives a project token and no comp, the name of the step a failed call leaves when it only wrote a lock pair, two rules for using a fit comp again, one warning of `export_frames`, a frame path that is a link inside its folder, three rules of the tag line.
