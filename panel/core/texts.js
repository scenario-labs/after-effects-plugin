"use strict";
// Every sentence the panel shows (SPEC 5.1 to 5.7). One file, so the guide
// and the tests quote the same words. Rows taken from the Scenario plugin for
// Photoshop keep its wording with "After Effects" in place of "Photoshop"
// (its SPEC 3.13, files ui/account-view.js and ui/jobs-text.js).

var charges = require("./money/charges.js");

var T = {
  product: "Scenario",
  generative: "Generative AI by Scenario",
  // First run and sign-in (SPEC 5.2)
  connect_title: "Connect your Scenario account",
  connect_lead: "Connect your Scenario account to generate. Needs a Scenario plan with API access (Starter or above).",
  api_key: "API key",
  api_secret: "API secret",
  save_and_test: "Save and test",
  create_key: "Create an API key",
  create_key_note: "Create a Project key with the Editor role in the project you want to use. Only team admins and project owners can create keys. A CU limit on the key caps what this panel can spend.",
  admin_request: "Copy a request for your admin",
  admin_request_text: "Could you create a Scenario API key for me? Type: Project key, role: Editor, project: <the one I should use>, with a CU limit if you set one for third-party tools. It is for the Scenario plugin for After Effects.",
  create_account: "Create a Scenario account",
  see_plans: "See plans",
  agent_only: "Only working with an AI agent? You don't need a key here. Open Settings > Connect an AI agent.",
  open_settings: "Open Settings",
  testing: "Checking with Scenario (step {n} of {of})",
  connected: "Connected to Scenario",
  stored_keychain: "The key is stored in this computer's keychain.",
  stored_file: "Stored in a file only your account can read",
  test_connection: "Test connection",
  sign_out: "Sign out",
  sign_out_note: "removes the key from this computer; it stays valid until deleted on app.scenario.com",
  sign_out_jobs: "Jobs still running are followed again after a sign-in with the same key.",
  sign_out_jobs_browser: "Jobs still running are followed again after a sign-in with the same Scenario account.",
  sign_out_confirm: "Click again to remove the key from this computer.",
  copied: "Copied.",
  // Copy diagnostics: how the panel is signed in and where that is stored
  diag_signed_in: "Signed in: {how} (stored in: {store})",
  diag_signed_in_how: { none: "no", key: "yes, with a key", browser: "yes, with Scenario in the browser" },
  // A request refused before it leaves, with nothing saved to send it with
  no_account: "No Scenario account is saved in the panel.",
  // Sign in with Scenario in the browser (taken from the Scenario plugin for Photoshop, its SPEC 4.6)
  sign_in_browser: "Sign in with Scenario",
  browser_lead: "Sign in with your Scenario account in the browser. No API key needed.",
  or_key: "Or use an API key",
  browser_starting: "Starting the sign-in.",
  browser_code_wait: "Waiting for you to approve in the browser.",
  browser_code_label: "If the page asks for a code, enter this one:",
  open_page_again: "Open the page again",
  copy_code: "Copy code",
  browser_reading: "Reading your teams and projects.",
  browser_choose_title: "Choose a project",
  browser_choose_note: "New jobs and prices follow the project. You can choose another one later in Settings; jobs already running stay in their own project.",
  browser_choose_none: "No project you can use in this team.",
  browser_saving: "Saving your choice.",
  choose_another: "Choose another project",
  scenario_project: "Scenario project",
  project_line: "Project: {project}",
  signed_in_as: "Signed in as {email}",
  signed_in_browser: "Signed in with Scenario",
  stored_keychain_browser: "Your Scenario sign-in is stored in this computer's keychain.",
  sign_out_browser_note: "removes your Scenario sign-in from this computer and asks Scenario to end it",
  sign_out_browser_confirm: "Click again to sign out of Scenario on this computer.",
  // The Scenario script in After Effects (the bridge, SPEC 5.2). The person never chose a "bridge": one name for it.
  link_pref_off: "Scenario can't reach After Effects. In After Effects' own settings (After Effects > Settings > Scripting & Expressions; on Windows, Edit > Preferences > Scripting & Expressions), turn on Allow Scripts to Write Files and Access Network, then restart After Effects.",
  link_missing: "The Scenario script in After Effects is not loaded. Quit and start After Effects again. If this stays, run the installer again, or Copy diagnostics in Settings.",
  host_busy: "After Effects is busy: close any open dialog or stop the preview.",
  link_version: "The Scenario script in After Effects and this panel are different versions. Quit and start After Effects again. If this stays, run the installer again.",
  // Target and mode (SPEC 5.3)
  no_comp: "Click a comp to choose where the result goes.",
  several: "Select one layer",
  target: "Target: {layer} · {comp}",
  target_new: "Target: {comp}",
  mode_replace: "Replace placeholder",
  mode_above: "Add above",
  mode_new: "New layer",
  line_replace: "Replaces this layer's source only. Other layers using {source} keep the placeholder.",
  line_replace_single: "Replaces this layer's source only.",
  line_above: "Lands above {layer} at its size and position on screen, and covers it.",
  line_new: "New layer over the work area, comp size.",
  not_a_target: {
    null: "A null can't show an image.",
    adjustment: "An adjustment layer can't show an image.",
    camera: "A camera can't show an image.",
    light: "A light can't show an image.",
    text: "A text layer can't show an image.",
    shape: "A shape layer can't show an image.",
    audio: "An audio layer can't show an image.",
    model3d: "A 3D model layer can't be replaced or covered here.",
    other: "This layer can't show an image."
  },
  wont_show: {
    guide: "This layer is a guide layer: the result will not show in renders.",
    hidden: "This layer is hidden: the result will not show in renders.",
    zero_opacity: "This layer is at 0 % opacity at the playhead: the result will not show in renders.",
    track_matte: "This layer is used as a track matte: the result will not show in renders."
  },
  prompt: "Prompt",
  // shown inside the empty prompt field (a first user, 2026-11-26: "I didn't know what to enter for the prompt")
  prompt_example: "Describe what to make: subject, setting, light, style. Example: a red fire hydrant on a sunny sidewalk, photoreal, soft morning light.",
  prompt_too_long: "This model takes prompts up to {n} characters.",
  kind_image: "Image",
  kind_video: "Video",
  recommended: "Recommended",
  price_after_prompt: "Price after prompt",
  reference_behind: "Use the shot behind it as reference",
  reference_layer: "Use this layer as reference",
  reference_frame: "Start the clip from this frame",
  reference_full: "Full frame: the model sees the whole shot.",
  reference_full_video: "Full frame: the clip starts as the whole shot, shrunk into this layer.",
  reference_alone: "The layer alone on the comp frame, transparent elsewhere.",
  reference_quantized: "This comp's frames are coarse at 32 bpc; the reference may show banding.",
  reference_non_srgb: "This project's colours can't be read exactly; the reference may look different.",
  reference_reduced: "Reference reduced to {w}x{h} to fit Scenario's upload limit.",
  capture_partial: "The frame was captured, but After Effects could not put everything back: {what}. The reference is not used.",
  something_stayed: "a change the capture made",
  // Button and price (SPEC 5.3, 5.4)
  action: {
    replace: "Replace placeholder",
    above_image: "Add image above",
    above_video: "Add video above",
    new_image: "New image layer",
    new_video: "New video layer"
  },
  fill_prompt: "Fill in the prompt to see the price",
  upload_then_price: "{action} (upload reference, then price)",
  price_failed: "The price check failed: {text}",
  retry: "Retry",
  no_refund: "No refund if it fails",
  charge_can_be_higher: "The charge can be higher",
  // {what}: the model, and for a video the length paid for. The setting is named as Settings labels it (differs
  // from the Photoshop plugin's "your confirm limit").
  confirm: "{what}: this costs {n} CU, above your Confirm above setting of {limit} CU.",
  confirm_from: "{what}: this costs from {n} CU. The charge can be higher.",
  confirm_plain: "{what}: this costs {n} CU.",
  confirm_running: "A job with this request is already running. Generate another?",
  cancel: "Cancel",
  matching_running: "A matching request may already be running. Resolve it in Jobs first.",
  checks_stopped: "A price check created a job on Scenario. Price checks are stopped until After Effects restarts.",
  paused: "Not sent: Scenario asked to wait {n} s.",
  hold_timeout: "Not sent: After Effects did not answer. Try again when it is free.",
  not_sent_signed_out: "Not sent: signed out before the request was sent.",
  not_sent_key_changed: "Not sent: another key was saved before the request was sent.",
  not_sent_project_changed: "Not sent: another project was chosen before the request was sent.",
  not_sent_account_changed: "Not sent: the Scenario account or project changed before the request was sent.",
  key_refused_next: "Open Settings, sign out, then paste a valid key and secret.",
  browser_refused_next: "Open Settings, sign out, then sign in with Scenario again.",
  no_price: "no price",
  // The line under the button after a paid click, until the next click (SPEC 5.3)
  follow_running: "Sent. {status} (see Jobs).",
  follow_failed: "The job failed on Scenario: {reason}",
  follow_failed_plain: "The job failed on Scenario.",
  see_jobs: "See Jobs.",
  // Errors (SPEC 5.6; PS SPEC 3.13)
  state: {
    key_refused: "Scenario did not accept this key and secret.",
    no_api_access: "API keys need a Starter plan or above. This team's plan has no API access.",
    cannot_generate: "This key can't run models. Create a Project key with the Editor or Admin role.",
    team_key: "This is a team (Organization) key. Generating needs a Project key.",
    offline: "No connection to Scenario. Check your network.",
    plan_limit: "This key's or this plan's CU limit is reached. Nothing was sent.",
    busy: "Scenario is busy. Try again in a moment.",
    failed: "Scenario could not check this key.",
    storage_failed: "This computer's keychain did not keep the key. Nothing was saved.",
    key_kept: "Still signed in: the key could not be removed from this computer's keychain, where it is still saved (entry \"com.scenario.aftereffects\"). Click Sign out again, or delete that entry in Keychain Access (macOS) or Credential Manager (Windows).",
    old_key_kept: "The new key is saved, but the previous key could not be removed from this computer's keychain, where it is still saved (entry \"com.scenario.aftereffects\"). Delete it in Keychain Access (macOS) or Credential Manager (Windows).",
    missing: "Paste the API key and its secret.",
    not_signed_in: "No account is saved. Sign in on the main screen: click Scenario at the top.",
    in_progress: "A test is already running.",
    browser_denied: "The sign-in was declined in the browser.",
    browser_expired: "The code expired before the sign-in finished. Sign in again.",
    browser_failed: "Scenario's sign-in did not answer as expected.",
    browser_check_failed: "Scenario could not check your sign-in.",
    session_ended: "Your Scenario sign-in ended. Sign in again.",
    browser_refused: "Scenario did not accept your sign-in. Sign out, then sign in with Scenario again.",
    no_project: "This account has no project it can use. Create one on Scenario, or ask a team admin for a role in one.",
    project_gone: "The chosen project is no longer available. Choose another one.",
    kept_file: "Still signed in: the saved account could not be removed from this computer. Click Sign out again.",
    sign_in_kept: "Still signed in: your Scenario sign-in could not be removed from this computer's keychain, where it is still saved (entry \"com.scenario.aftereffects\"). Click Sign out again, or delete that entry in Keychain Access (macOS) or Credential Manager (Windows)."
  },
  forbidden: "Scenario refused this request: {message}. The key may not have access to this model or action.",
  not_enough: "Not enough CU for this job. Nothing was sent.",
  blocked: "Scenario blocked this request (content policy).",
  model_gone: "This model is no longer available to this key.",
  refused: "Scenario refused this request: {message}",
  // Jobs (SPEC 5.4, 5.5)
  jobs: "Jobs",
  jobs_empty: "No jobs yet. What you generate here shows up here.",
  unknown_help: "Unknown: the request may or may not have reached Scenario. Nothing is retried until you decide in Jobs.",
  mark_confirm: "Click again to mark it not sent. If a job for it exists on Scenario, it ran and was charged: check Jobs on app.scenario.com first.",
  check_none: "Scenario lists no job that matches this request.",
  check_one: "Scenario lists one job that matches this request.",
  check_many: "Scenario lists {n} jobs that match this request. Pick the one to link.",
  check_others: "Scenario lists {n} job(s) from that time; none matches this request exactly.",
  check_incomplete: "The look-up did not finish: {text}",
  busy_placing: "After Effects is busy. Placing when it is free.",
  result_gone: "The result is no longer on Scenario.",
  download_stopped: "Download stopped after 3 attempts.",
  unreachable: "Stored on a host this plugin can't reach.",
  other_project: "Made for '{project}', which is not open. Open it to place the result there, or Place here (new layer in the active comp).",
  layer_gone: "The layer this was made for is gone. Place here (new layer in the active comp).",
  comp_gone: "The comp this was made for no longer exists in the open project. Place here (new layer in the active comp).",
  job_key_refused: "Scenario refused this key. Sign in again to follow this job.",
  job_sign_in_refused: "Scenario refused this sign-in. Sign in again to follow this job.",
  job_not_followed_signed_out: "Not followed while signed out. Sign in with the key that made it to continue.",
  job_not_followed_other_key: "Not followed: made with another key. Sign in with the key that made it to continue.",
  job_not_followed_signed_out_browser: "Not followed while signed out. Sign in with the Scenario account that made it to continue.",
  job_not_followed_other_account: "Not followed: made with another Scenario account. Sign in with the account that made it to continue.",
  stayed: "Left in the project: {what}",
  click_comp_first: "Click a comp first",
  unsaved_note: "Saved in the plugin's folder because this project has never been saved. After saving, use File > Dependencies > Collect Files so the media moves with the project.",
  last: "Last: {kind} · {price} · in \"{comp}\"",
  undo: "Undo: Edit > Undo {name}",
  act: {
    place: "Place",
    place_here: "Place here",
    resume: "Resume download",
    check_again: "Check again",
    link: "Link this job",
    mark_not_sent: "Mark not sent",
    copy_error: "Copy error",
    dismiss: "Dismiss"
  },
  // Settings (SPEC 5.1, 2.5, 5.7, 7)
  settings: "Settings",
  account: "Account",
  connect_agent: "Connect an AI agent",
  agent_lead: "Agents generate through hosted Scenario MCP, with their own Scenario sign-in. What they spend is not shown or approved in this panel and is not capped by this panel's key. You can see it on app.scenario.com. If the agent's Scenario MCP entry uses an API key, a CU limit on that key caps it.",
  connect_client: "Connect a client",
  entry_local: "Scenario for After Effects (this computer: lands, fits, checks)",
  entry_hosted: "Scenario MCP (hosted: generates, needs your Scenario sign-in)",
  entry_note: "Add the entry to your user-level client config.",
  desktop_note: "Needs a tool that can save files (for example a filesystem server). Without one, generate in the panel.",
  // Claude Desktop takes a hosted server as a custom connector, not from its file (its help article, read 2026-11-26).
  desktop_hosted_note: "In Claude Desktop: Customize > Connectors > Add custom connector, then paste the address.",
  copy_command: "Copy command",
  copy_json: "Copy JSON",
  copy_toml: "Copy TOML",
  copy_address: "Copy address",
  copy_skills: "Copy skills command",
  skills_command: "npx skills add scenario-labs/skills",
  client_connected: "Connected, last call {ago} ago",
  client_never: "Not connected",
  client_last: "Last call from {name}",
  switch_modify: "Agents may modify the project",
  switch_renderer: "Agents may switch a comp to Advanced 3D (until After Effects quits)",
  switch_note: "These switches stop this plugin's tools. They don't stop an agent that can run programs or edit files on this Mac, another extension or script inside After Effects, or the After Effects skills' test bridge if it is installed. Turn them on only for agents you trust.",
  switch_unavailable: "The switches can't be turned on: this install has no id. Run the installer again.",
  agents_can_edit: "Agents can edit",
  spending: "Spending",
  confirm_above: "Confirm above",
  cu: "CU",
  confirm_note_1: "Applies to this panel only. Agents spend through hosted Scenario MCP.",
  confirm_note_2: "A key can carry its own CU limit, set on app.scenario.com.",
  leave_prompts: "Leave prompts out of After Effects projects",
  leave_prices: "Leave prices out of After Effects projects",
  link_row: "Scenario script in After Effects",
  pref_row: "Allow Scripts to Write Files and Access Network",
  pref_as_of: "(as of the last quit)",
  // the preference's state in words, beside its dot
  pref_state: { on: "On", off: "Off", unknown: "Not known" },
  copy_diagnostics: "Copy diagnostics",
  about: "About",
  licence: "Open source, MIT licence.",
  // The notice of this plugin is a file (SPEC 5.2, 8); Scenario's own policy is a link.
  privacy: "Privacy notice",
  privacy_file: "Privacy notice: PRIVACY.md, in this plugin's folder.",
  privacy_policy: "Scenario's privacy policy",
  terms: "Scenario's terms",
  get_help: "Get help",
  report: "Report a problem"
};

var STATUS_LABEL = {
  uploading_inputs: "uploading inputs",
  awaiting_approval: "awaiting approval",
  submitting: "sending",
  queued: "queued",
  generating: "generating",
  succeeded: "finished on Scenario",
  downloading: "downloading results",
  download_failed: "download stopped",
  ready: "results saved",
  applying: "placing",
  apply_failed: "place failed",
  applied: "placed",
  failed: "Failed",
  blocked: "Blocked",
  not_sent: "Not sent",
  uncertain: "Unknown"
};

function fill(text, values) {
  return String(text).replace(/\{([a-z_]+)\}/g, function (all, name) {
    return values && Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : all;
  });
}

// A string from outside (a name, an API message) as one short line of text.
function plain(text, max) {
  var out = String(text === null || text === undefined ? "" : text)
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ")
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(^|[^\ud800-\udbff])[\udc00-\udfff]/g, "$1\ufffd")
    .replace(/\s+/g, " ")
    .trim();
  max = max || 300;
  return out.length > max ? out.slice(0, max - 3) + "..." : out;
}

function kindWord(kind) {
  return kind === "video" ? "video" : "image";
}

// The row title: the kind and the model's name, never the prompt.
function title(rec) {
  return (rec.kind === "video" ? T.kind_video : T.kind_image) + " · " + plain(rec.model_name || "", 60);
}

function status(rec) {
  switch (rec.state) {
    case "uploading_inputs":
      return "Uploading the reference";
    case "awaiting_approval":
      return "Reference uploaded: waiting for you";
    case "submitting":
      return "Sending...";
    case "queued":
      return "Queued on Scenario";
    case "generating":
      return typeof rec.progress === "number" && rec.progress > 0 && rec.progress < 1 ? "Generating, " + Math.round(rec.progress * 100) + "%" : "Generating";
    case "succeeded":
    case "downloading":
      return "Downloading the result";
    case "ready":
      return "Ready to place";
    case "applying":
      return rec.waiting_for_host ? T.busy_placing : "Placing";
    case "applied":
      return "Placed";
    default:
      return rec.error ? plain(rec.error) : STATUS_LABEL[rec.state] || String(rec.state);
  }
}

function detail(rec) {
  if (rec.state === "uncertain") return T.unknown_help;
  if ((rec.state === "apply_failed" || rec.state === "download_failed") && rec.error) return plain(rec.error);
  return charges.words(rec);
}

// The actions a row offers (SPEC 5.4, Jobs list). ctx: { check (the last
// look-up of an Unknown row), fresh (it is recent enough to mark from) }.
function actions(rec, ctx) {
  ctx = ctx || {};
  switch (rec.state) {
    case "ready":
      return ["place"];
    case "apply_failed":
      return rec.place_here ? ["place_here", "copy_error"] : ["place", "copy_error"];
    case "download_failed":
      return rec.download_final ? ["dismiss", "copy_error"] : ["resume", "copy_error"];
    case "uncertain":
      var out = ["check_again"];
      var c = ctx.check;
      if (c && c.candidates && c.candidates.length) out.push("link");
      if (c && c.complete && ctx.fresh && !c.candidates.some(function (x) { return x.exact; })) out.push("mark_not_sent");
      out.push("copy_error");
      return out;
    case "failed":
    case "blocked":
    case "not_sent":
      return ["copy_error"];
    default:
      return [];
  }
}

module.exports = { T: T, STATUS_LABEL: STATUS_LABEL, fill: fill, plain: plain, title: title, status: status, detail: detail, actions: actions, kindWord: kindWord };
