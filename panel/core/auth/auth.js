"use strict";
// Sign-in (SPEC 5.2): Save and test, Test connection and Sign out, on top of
// account.js (storage) and the Scenario client (requests). Adapted from the
// Scenario plugin for Photoshop (MIT, Copyright (c) 2026 Scenario), file
// plugin/src/auth/auth.js; this panel keeps one key at a time.
//
// Save and test runs two free reads with the pasted pair, and saves it only
// when Scenario accepts it:
//   1. an authenticated read (private models): 401, or 403 "Given APIKey
//      does not exists", means the pair is wrong;
//   2. GET /v1/projects, which returns the key's project with its keys: the
//      panel finds its own key by apiKeyId and reads its scope (team or
//      project) and role. A Reader key is refused at once.
// The listing also names the project's members (with emails) and every key
// id. Only the project name, the project id and this key's role and scope
// leave identify(); the rest is dropped and never logged or stored.
// A key that passes says "Connected" without claiming it can run models: the
// first price check tells.
//
// Outcomes carry a state for the panel, never the key or the secret.
//
// Sign in with Scenario runs the device sign-in of oauth.js (adapted from the
// same plugin, file plugin/src/auth/auth.js): the panel shows the code while
// the browser page is open, then the account's teams and projects are read
// (GET /v1/teams, no project). One usable project is chosen at once; with
// several, the panel asks, and nothing is saved until a project is chosen.
// A browser sign-in replaces the saved key, or the saved sign-in, and the
// other way around: the replaced sign-in's refresh token is revoked. Test
// connection reads the models of the chosen project and the list again, so a
// project that is gone (deleted, or the role removed) says so.

var API = require("../../shared/scenario-api.json");
var split = require("./split.js");
var clientMod = require("../scenario/client.js");
var oauthMod = require("./oauth.js");
var errorsMod = require("../scenario/errors.js");

var STEPS = 2;
// Error types that end a check at once, with the state the panel shows.
var STOP = {
  Unauthorized: "key_refused",
  Offline: "offline",
  NoApiAccess: "no_api_access",
  KeyCannotGenerate: "cannot_generate",
  PlanLimit: "plan_limit",
  InsufficientCredits: "plan_limit",
  RateLimited: "busy",
  NotSignedIn: "not_signed_in"
};
// The error type each state reports in diagnostics and Copy error.
var STATE_TYPES = {
  key_refused: "Unauthorized",
  offline: "Offline",
  no_api_access: "NoApiAccess",
  cannot_generate: "KeyCannotGenerate",
  team_key: "KeyCannotGenerate",
  plan_limit: "PlanLimit",
  busy: "RateLimited",
  failed: "Internal",
  storage_failed: "Internal",
  missing: "InvalidParameter",
  not_signed_in: "NotSignedIn",
  browser_denied: "Unauthorized",
  browser_expired: "NotSignedIn",
  browser_failed: "Internal",
  browser_check_failed: "Internal",
  session_ended: "NotSignedIn",
  browser_refused: "Unauthorized",
  no_project: "Forbidden",
  project_gone: "Forbidden"
};
// What an OAuthError's state reads as.
var OAUTH_STATES = { denied: "browser_denied", expired: "browser_expired", cancelled: "cancelled", offline: "offline", ended: "session_ended", failed: "browser_failed" };

function readString(v) {
  return typeof v === "string" && v ? v : null;
}

// What the project listing says about one key. Pure, for the tests.
// Returns { scope: "team"|"project"|null, role: string|null,
//           project: {id, name}|null }.
function identify(projects, key) {
  var list = Array.isArray(projects) ? projects.filter(function (p) { return p && typeof p === "object"; }) : [];
  var hit = null;
  var hitProject = null;
  for (var i = 0; i < list.length && !hit; i++) {
    var keys = Array.isArray(list[i].keys) ? list[i].keys : [];
    for (var j = 0; j < keys.length; j++) {
      if (keys[j] && keys[j].apiKeyId === key) {
        hit = keys[j];
        hitProject = list[i];
        break;
      }
    }
  }
  function byId(id) {
    for (var n = 0; n < list.length; n++) if (list[n].id === id) return list[n];
    return null;
  }
  function asProject(p) {
    return p ? { id: readString(p.id), name: readString(p.name) } : null;
  }
  if (hit) {
    var scope = hit.scope === "team" || hit.scope === "project" ? hit.scope : null;
    if (scope === "team") return { scope: "team", role: readString(hit.role), project: null };
    var owner = byId(hit.ownerId) || hitProject;
    var role = readString(hit.role);
    if (Array.isArray(hit.projects) && owner) {
      for (var r = 0; r < hit.projects.length; r++) {
        var entry = hit.projects[r];
        if (entry && entry.projectId === owner.id && readString(entry.role)) role = entry.role;
      }
    }
    return { scope: scope, role: role, project: asProject(owner) };
  }
  if (list.length === 1) return { scope: null, role: null, project: asProject(list[0]) };
  return { scope: null, role: null, project: null };
}

// The teams of GET /v1/teams with the projects each one may use, sorted by
// name (Scenario's order changes from one read to the next), teams without a
// project last. Records without an id are skipped; a name falls back to the
// id. Pure, for the tests.
function teamsFrom(body) {
  var out = [];
  var list = body && Array.isArray(body.teams) ? body.teams : [];
  function name(r) {
    return typeof r.name === "string" && r.name.trim() ? r.name.trim() : r.id;
  }
  function byName(a, b) {
    var x = a.name.toLowerCase();
    var y = b.name.toLowerCase();
    if (x !== y) return x < y ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }
  for (var i = 0; i < list.length; i++) {
    var t = list[i];
    if (!t || typeof t.id !== "string" || !t.id) continue;
    var projects = [];
    var ps = Array.isArray(t.projects) ? t.projects : [];
    for (var j = 0; j < ps.length; j++) {
      if (ps[j] && typeof ps[j].id === "string" && ps[j].id) projects.push({ id: ps[j].id, name: name(ps[j]) });
    }
    out.push({ id: t.id, name: name(t), projects: projects.sort(byName) });
  }
  return out.sort(function (a, b) {
    if (!a.projects.length !== !b.projects.length) return a.projects.length ? -1 : 1;
    return byName(a, b);
  });
}

// Every (team, project) pair, as the chooser lists them.
function choicesOf(teams) {
  var out = [];
  for (var i = 0; i < teams.length; i++) {
    for (var j = 0; j < teams[i].projects.length; j++) {
      out.push({ team_id: teams[i].id, team_name: teams[i].name, project_id: teams[i].projects[j].id, project_name: teams[i].projects[j].name });
    }
  }
  return out;
}

function findChoice(teams, projectId) {
  var all = choicesOf(teams);
  for (var i = 0; i < all.length; i++) if (all[i].project_id === projectId) return all[i];
  return null;
}

function cannotGenerate(role) {
  if (!role) return false;
  return API.roles_that_cannot_generate.roles.indexOf(String(role).toLowerCase()) >= 0;
}

// o: { client, account, redactor, log(text), recordError(type),
//      oauth (oauth.js client), openPage(url) -> Promise (the browser), now() }
function createAuth(o) {
  var client = o.client;
  var account = o.account;
  var redactor = o.redactor;
  var log = o.log || function () {};
  var recordError = o.recordError || function () {};
  var oauth = o.oauth || null;
  var now =
    o.now ||
    function () {
      return Date.now();
    };
  var busy = false;
  var attempt = null; // the browser sign-in in progress: { cancelled, saving }
  var pending = null; // a sign-in waiting for its project: { signIn, tokens, session, teams, latest() }

  function fail(state, err, extra) {
    var out = { ok: false, state: state, type: STATE_TYPES[state] || (err && err.type) || "Internal", scenario_message: (err && err.scenarioMessage) || null, role: null };
    if (extra) for (var k in extra) out[k] = extra[k];
    recordError(out.type);
    return out;
  }

  // hooks.saved: the requests read the saved pair when they leave (Test connection), so a sign-out that ends
  // between them stops the next one; otherwise they carry the pasted pair (Save and test).
  function sent(pair, hooks) {
    return hooks && hooks.saved ? undefined : pair;
  }

  async function listProjects(pair, hooks) {
    var cfg = API.sign_in.projects;
    var all = [];
    var pageToken = null;
    for (var page = 0; page < cfg.max_pages; page++) {
      var query = { pageSize: String(cfg.page_size) };
      if (pageToken) query.paginationToken = pageToken;
      var res = await client.request("GET", cfg.path, { query: query, credentials: sent(pair, hooks), onWait: hooks.onWait });
      var body = res.body;
      if (!body || !Array.isArray(body.projects)) break;
      all = all.concat(body.projects);
      if (identify(all, pair.key).scope) break;
      pageToken = readString(body.nextPaginationToken);
      if (!pageToken) break;
    }
    return all;
  }

  // The two reads. Resolves an outcome; never rejects.
  async function check(pair, hooks) {
    hooks = hooks || {};
    var onStep = hooks.onStep || function () {};
    var first = null;
    onStep(1, STEPS);
    try {
      await client.request("GET", API.sign_in.auth_check.path, { query: API.sign_in.auth_check.query, credentials: sent(pair, hooks), onWait: hooks.onWait });
    } catch (e) {
      first = e;
    }
    if (first && STOP[first.type]) return fail(STOP[first.type], first);
    if (first && first.type !== "Forbidden") return fail("failed", first);

    onStep(2, STEPS);
    var ident = null;
    var second = null;
    try {
      ident = identify(await listProjects(pair, hooks), pair.key);
    } catch (e) {
      second = e;
    }
    if (second && STOP[second.type]) return fail(STOP[second.type], second);
    if (ident && ident.scope === "team") return fail("team_key", first);
    if (first) return fail("cannot_generate", first);
    if (ident && cannotGenerate(ident.role)) return fail("cannot_generate", null, { role: String(ident.role).toLowerCase() });
    // A 403 or an odd answer on the listing leaves the name unknown, nothing more.
    var project = ident && ident.project ? ident.project : null;
    return { ok: true, project_name: project ? project.name : null, project_id: project ? project.id : null, role: ident ? ident.role : null, scope: ident ? ident.scope : null };
  }

  function guard(fn) {
    return async function () {
      if (busy) return { ok: false, state: "in_progress", type: "Internal", scenario_message: null };
      busy = true;
      try {
        return await fn.apply(null, arguments);
      } finally {
        busy = false;
      }
    };
  }

  // Save and test. The pair is saved only if Scenario accepts it and the
  // listing does not show a key that cannot generate.
  var saveAndTest = guard(async function (keyText, secretText, hooks) {
    var key = split.cleanPart(keyText);
    var secret = split.cleanPart(secretText);
    if (!key || !secret) return { ok: false, state: "missing", type: "InvalidParameter", scenario_message: null };
    var pair = { key: key, secret: secret };
    if (redactor) {
      redactor.add(key);
      redactor.add(secret);
      redactor.add(clientMod.basicToken(pair));
    }
    log("sign-in: testing a key");
    var out = await check(pair, hooks);
    if (!out.ok) {
      log("sign-in: not saved (" + out.type + ")");
      return out;
    }
    // A key replaces a browser sign-in: that sign-in ends at Scenario too, as Sign out ends it. Its session is kept
    // to read the refresh token it holds once the key is saved: a renewal may have rotated it meanwhile.
    var outgoing = account.session();
    var saved;
    try {
      saved = await account.save(pair, { project_name: out.project_name, project_id: out.project_id });
    } catch (e) {
      log("sign-in: the key could not be stored");
      return fail("storage_failed", null);
    }
    var ending = outgoing ? outgoing.refreshToken() : null;
    if (ending) {
      var ended = await revoke(ending);
      log("sign-in: the key replaced a browser sign-in" + (ended ? ", which ended" : " (Scenario did not confirm the revocation)"));
    }
    log("sign-in: key saved" + (saved.project_name ? "" : " (no project name from the API)"));
    return { ok: true, account: saved };
  });

  // Test connection: the same reads with the saved pair.
  var testConnection = guard(async function (hooks) {
    var pair = account.credentials();
    var c = account.current();
    if (!pair || !c) return fail("not_signed_in", null);
    if (c.kind === "browser") {
      var b = await checkBrowser(c, hooks);
      log("test connection: " + (b.ok ? "ok" : b.type));
      return b.ok ? { ok: true, account: account.current() } : b;
    }
    var out = await check(pair, Object.assign({}, hooks, { saved: true }));
    if (!out.ok) {
      log("test connection: " + out.type);
      return out;
    }
    try {
      await account.update({ project_name: out.project_name, project_id: out.project_id });
    } catch (e) {
      // the name is display only
    }
    log("test connection: ok");
    return { ok: true, account: account.current() };
  });

  // ---- Sign in with Scenario

  async function revoke(refreshToken) {
    if (!oauth || !refreshToken) return false;
    try {
      return await oauth.revoke(refreshToken);
    } catch (e) {
      return false;
    }
  }

  // creds: a sign-in not saved yet reads with its own session; null reads with the saved account, so the client
  // still checks that account is the one signed in when the request leaves.
  async function readTeams(creds, hooks) {
    var o = { unscoped: true, onWait: hooks && hooks.onWait };
    if (creds) o.credentials = creds;
    var res = await client.request("GET", API.sign_in.teams.path, o);
    // An answer that cannot be read is a failed read, not an account without a project.
    if (!res.body || !Array.isArray(res.body.teams)) throw new errorsMod.ScenarioError("Internal", "Scenario's list of teams could not be read.");
    return teamsFrom(res.body);
  }

  // A browser sign-in's read that failed, in words for a sign-in, never a key. A sign-in that ended is gone from
  // this computer; one Scenario's API refuses with a token just renewed is still saved, and says so.
  function browserFail(e, state) {
    if (e && e.type === "NotSignedIn") return fail("session_ended", e);
    if (e && e.type === "Unauthorized") return fail("browser_refused", e);
    if (e && e.type !== "Forbidden" && STOP[e.type]) return fail(STOP[e.type], e);
    return fail(state, e, { scenario_message: (e && (e.scenarioMessage || e.message)) || null });
  }

  function oauthFail(e) {
    var state = (e && OAUTH_STATES[e.state]) || (e && e.type && STOP[e.type]) || "failed";
    if (state === "cancelled") return { ok: false, state: "cancelled", type: null, scenario_message: null };
    return fail(state, null, { scenario_message: e && e.message && state === "browser_failed" ? e.message : null });
  }

  function cancelled() {
    return { ok: false, state: "cancelled", type: null, scenario_message: null };
  }

  function openPage(url) {
    if (!o.openPage) return;
    Promise.resolve()
      .then(function () {
        return o.openPage(url);
      })
      .catch(function () {
        // the browser did not open: the code and the page stay on screen
      });
  }

  // The device sign-in. hooks: { onCode({user_code, page, verification_uri,
  // expires_at}), onStep(step, total), onWait(seconds), onSaving() (the one
  // project is being saved: no Cancel from here) }. Resolves { ok,
  // account } when one project was used, { ok, choose, teams } when the panel
  // must ask, or a failure; never rejects.
  var signInWithBrowser = guard(async function (hooks) {
    hooks = hooks || {};
    if (!oauth) return fail("browser_failed", null);
    var me = { cancelled: false, stop: null, end: null };
    me.stop = new Promise(function (resolve) {
      me.end = resolve;
    });
    attempt = me;
    // A sign-in still waiting for its project is replaced: its token goes.
    if (pending) {
      var dropped = pending.latest();
      pending = null;
      await revoke(dropped);
    }
    try {
      log("browser sign-in: started");
      var device;
      try {
        device = await oauth.startDevice();
      } catch (e) {
        log("browser sign-in: did not start (" + ((e && e.state) || "failed") + ")");
        return oauthFail(e);
      }
      if (me.cancelled) return cancelled();
      if (hooks.onCode) hooks.onCode({ user_code: device.user_code, page: device.page, verification_uri: device.verification_uri, expires_at: device.expires_at });
      openPage(device.page);
      var tokens;
      try {
        tokens = await oauth.waitForApproval(device, {
          cancelled: function () {
            return me.cancelled;
          },
          stop: me.stop,
          onWait: hooks.onWait
        });
      } catch (e) {
        log("browser sign-in: " + ((e && e.state) || "failed"));
        return oauthFail(e);
      }
      if (me.cancelled) {
        await revoke(tokens.refresh_token);
        return cancelled();
      }
      log("browser sign-in: approved, reading teams");
      if (hooks.onStep) hooks.onStep(1, 1);
      var latest = tokens.refresh_token;
      var session = oauthMod.createSession({
        oauth: oauth,
        refresh_token: tokens.refresh_token,
        access_token: tokens.access_token,
        expires_at: tokens.expires_at,
        now: now,
        save: async function (rt) {
          latest = rt;
        }
      });
      var teams;
      try {
        teams = await readTeams({ session: session, project_id: null }, hooks);
      } catch (e) {
        await revoke(latest);
        log("browser sign-in: teams unavailable (" + ((e && e.type) || "Internal") + ")");
        var f = browserFail(e, "browser_failed");
        return f.state === "session_ended" || f.state === "browser_refused" ? fail("browser_failed", e, { scenario_message: (e && e.message) || null }) : f;
      }
      // Left with Cancel while the teams were read: nothing is saved.
      if (me.cancelled) {
        await revoke(latest);
        return cancelled();
      }
      var signIn = { issuer: oauth.issuer, client_id: oauth.target.client_id, subject: tokens.subject, email: tokens.email || null, refresh_token: latest };
      var choices = choicesOf(teams);
      if (!choices.length) {
        await revoke(latest);
        log("browser sign-in: no usable project");
        return fail("no_project", null);
      }
      if (choices.length === 1) {
        // From here the one project is being saved: Cancel no longer stops it (cancelBrowser answers false), so a
        // sign-in is never saved behind a Cancel the panel took.
        me.saving = true;
        if (hooks.onSaving) hooks.onSaving();
        var only = await useChoice(signIn, choices[0], session, tokens);
        // Not saved, and no chooser to try again from: the new grant ends at Scenario too.
        if (!only.ok) await revoke(session.refreshToken());
        return only;
      }
      pending = {
        signIn: signIn,
        tokens: tokens,
        session: session,
        teams: teams,
        latest: function () {
          return latest;
        }
      };
      log("browser sign-in: " + choices.length + " projects to choose from");
      return { ok: true, choose: true, teams: teams };
    } finally {
      if (attempt === me) attempt = null;
    }
  });

  // Saves the sign-in with its project. It replaces the saved account; a
  // replaced browser sign-in's refresh token is revoked once the new one is
  // saved.
  async function useChoice(signIn, choice, session, tokens) {
    var outgoing = account.session();
    var saved;
    try {
      // The session that read the teams hands over its tokens as they are now (a read may have renewed them): the
      // access token is still valid, so the first request needs no refresh.
      var live = session && typeof session.tokens === "function" ? session.tokens() : null;
      if (live) signIn.refresh_token = live.refresh_token;
      else if (session) signIn.refresh_token = session.refreshToken();
      var handed = live && live.access_token ? live : tokens;
      saved = await account.saveBrowser(signIn, choice, handed ? { access_token: handed.access_token, expires_at: handed.expires_at } : null);
    } catch (e) {
      log("browser sign-in: the sign-in could not be stored");
      return fail("storage_failed", null);
    }
    pending = null;
    // the refresh token the replaced sign-in holds now, a renewal during the save included
    var previous = outgoing ? outgoing.refreshToken() : null;
    if (previous && previous !== signIn.refresh_token) await revoke(previous);
    log("browser sign-in: saved");
    return { ok: true, account: saved };
  }

  // The project chosen in the panel, for the sign-in that waits for one or
  // for the current browser sign-in (Choose another project).
  var chooseProject = guard(async function (projectId) {
    if (pending) {
      var choice = findChoice(pending.teams, projectId);
      if (!choice) return fail("project_gone", null);
      pending.signIn.refresh_token = pending.latest();
      // Cancel while the choice is saved leaves it alone: its refresh token is
      // the one being saved.
      var saving = pending;
      saving.saving = true;
      try {
        return await useChoice(saving.signIn, choice, saving.session, saving.tokens);
      } finally {
        saving.saving = false;
      }
    }
    var c = account.current();
    if (!c || c.kind !== "browser") return fail("not_signed_in", null);
    var teams;
    try {
      teams = await readTeams(null);
    } catch (e) {
      return browserFail(e, "browser_check_failed");
    }
    var picked = findChoice(teams, projectId);
    if (!picked) return fail("project_gone", null);
    try {
      var saved = await account.chooseProject(picked);
      log("project chosen");
      return { ok: true, account: saved };
    } catch (e) {
      return fail("storage_failed", null);
    }
  });

  // The teams and projects of the sign-in waiting for a project, or of the
  // current browser sign-in, for the chooser.
  async function listChoices() {
    if (pending) return { ok: true, teams: pending.teams };
    var c = account.current();
    if (!c || c.kind !== "browser") return fail("not_signed_in", null);
    try {
      return { ok: true, teams: await readTeams(null) };
    } catch (e) {
      return browserFail(e, "browser_check_failed");
    }
  }

  // Cancels the sign-in in progress, or forgets one waiting for its project
  // (its refresh token is revoked). Answers false, and cancels nothing, while
  // a project is being saved: that save ends as it would have.
  function cancelBrowser() {
    if ((attempt && attempt.saving) || (pending && pending.saving)) return false;
    if (attempt) {
      attempt.cancelled = true;
      // the wait between two polls ends now, so a new sign-in can start at once
      if (attempt.end) attempt.end();
    }
    if (pending) {
      var dropped = pending.latest();
      pending = null;
      revoke(dropped);
      log("browser sign-in: cancelled before choosing a project");
    }
    return true;
  }

  // Test connection for a browser sign-in: the chosen project's models, then
  // the list, which also refreshes the team and project names.
  async function checkBrowser(c, hooks) {
    hooks = hooks || {};
    var refused = null;
    if (hooks.onStep) hooks.onStep(1, STEPS);
    try {
      await client.request("GET", API.sign_in.auth_check.path, { query: API.sign_in.auth_check.query, onWait: hooks.onWait });
    } catch (e) {
      // A 403 here can be a project that is gone: the list below tells.
      if (!e || e.type !== "Forbidden") return browserFail(e, "browser_check_failed");
      refused = e;
    }
    if (hooks.onStep) hooks.onStep(2, STEPS);
    var teams;
    try {
      teams = await readTeams(null, hooks);
    } catch (e) {
      return browserFail(e, "browser_check_failed");
    }
    var choice = findChoice(teams, c.project_id);
    if (!choice) return fail("project_gone", null);
    try {
      await account.update({ project_name: choice.project_name, team_name: choice.team_name });
    } catch (e) {
      // the name is display only
    }
    // Still listed, yet its read was refused: Scenario's answer says why.
    if (refused) return browserFail(refused, "browser_check_failed");
    return { ok: true };
  }

  // Sign out: the account leaves this computer first; a browser sign-in's
  // refresh token is then revoked at Scenario. A revocation that fails is not
  // retried: that grant stays valid until it expires.
  async function signOut() {
    var outgoing = account.session();
    await account.remove();
    // read once the account is gone: a renewal that ran during the removal rotated it
    var rt = outgoing ? outgoing.refreshToken() : null;
    if (rt) {
      var ok = await revoke(rt);
      log("signed out of a browser sign-in" + (ok ? "" : " (Scenario did not confirm the revocation)"));
    } else log("signed out");
    return account.summary();
  }

  return {
    saveAndTest: saveAndTest,
    signInWithBrowser: signInWithBrowser,
    chooseProject: chooseProject,
    listChoices: listChoices,
    cancelBrowser: cancelBrowser,
    waiting: function () {
      return !!pending;
    },
    testConnection: testConnection,
    signOut: signOut,
    // What scenario_status reports: no key, no secret, no project id.
    status: function () {
      var s = account.summary();
      return { signed_in: s.signed_in, project_name: s.project_name };
    },
    current: function () {
      return account.current();
    }
  };
}

module.exports = { createAuth: createAuth, identify: identify, cannotGenerate: cannotGenerate, teamsFrom: teamsFrom, choicesOf: choicesOf, STATE_TYPES: STATE_TYPES };
