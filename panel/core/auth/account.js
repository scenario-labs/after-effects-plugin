"use strict";
// The saved Scenario account (SPEC 6): one at a time, either a key or a sign-in with Scenario in the browser. Adapted
// from the Scenario plugin for Photoshop (MIT, Copyright (c) 2026 Scenario), file plugin/src/auth/accounts.js: the key
// hash, the name cleaner and the listener loop.
//
// - A key: the key, the secret, the project's name and its id are one value in the system's credential store, under
//   an entry named by a hash of the key id (entry names are readable without unlocking, so no key id and no project
//   name is written there in clear).
// - A browser sign-in: the identity provider, the client id, the signed-in subject and email, the refresh token, and
//   the chosen project (team name, project name, project id) are one value in the same store, under an entry named by
//   a hash of the identity provider, the subject and the project id. The access token stays in memory (oauth.js); a
//   refresh rotates the refresh token, which is written back to the entry. A refresh token the identity provider
//   refuses (invalid_grant) ends the sign-in here too: the entry and account.json go, as at Sign out.
// - The panel's data folder holds only account.json: {v, key_hash}, the name of that entry. Nothing else about the
//   account is written to a file or a log. The ledger carries the same hash, so a job is offered again at the next
//   sign-in with the same key. A browser sign-in's job also carries a hash of the identity provider and the subject
//   (the person, whatever the project) and the id of the Scenario project it was made in: it is followed in its own
//   project while that person is signed in, whichever project is chosen.
// - The bridge is told whether an account is saved and the Scenario project's name (controller.js tellBridge,
//   panel_state), kept in After Effects' memory only; scenario_status gives both to agents. Never the key, the secret,
//   a token, the email, the project id or the hash.
// - Only this module holds the pair or the session in memory.
// - Sign out removes the entry first. While the removal runs the credentials are not given out (nothing can be sent
//   with them); when the removal fails, the account stays signed in and remove() rejects with keyKept set.

var sha = require("../util/sha256.js");
var utf8 = require("../util/utf8.js");

var FILE = "account.json";
var NAME_MAX = 100;

function keyHash(key) {
  return sha.toHex(sha.sha256(utf8.encode(key)));
}

// One person of a browser sign-in, whatever the project: a job made in one project is still theirs in another.
function personHash(issuer, subject) {
  return keyHash(String(issuer) + "\n" + String(subject));
}

// The entry name of a browser sign-in's project: one person, one project.
function sessionHash(issuer, subject, projectId) {
  return keyHash(String(issuer) + "\n" + String(subject) + "\n" + String(projectId));
}

function cleanName(name) {
  if (typeof name !== "string") return null;
  var out = name.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (!out) return null;
  return out.length > NAME_MAX ? out.slice(0, NAME_MAX - 3) + "..." : out;
}

function parse(text) {
  if (typeof text !== "string" || !text) return null;
  try {
    var v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch (e) {
    return null;
  }
}

function token(v) {
  return typeof v === "string" && /^\S{1,512}$/.test(v) ? v : null;
}

function longToken(v) {
  return typeof v === "string" && /^\S{1,8192}$/.test(v) ? v : null;
}

function email(v) {
  return typeof v === "string" && /^[^\s@]{1,128}@[^\s@]{1,253}$/.test(v) ? v : null;
}

// o: { store: {get(entry) -> text | null, set(entry, text), remove(entry),
//      kind: "keychain" | "file"}, files: {readDataText, writeDataAtomic,
//      removeData}, redactor,
//      oauth: {issuer, target: {client_id}} (the identity provider in use),
//      makeSession({refresh_token, access_token, expires_at, save(rt), onEnd()})
//      -> session (oauth.js createSession) }
function createAccount(o) {
  var pair = null; // a key: { key, secret }
  var browser = null; // a browser sign-in: { issuer, client_id, subject, email, refresh_token, session }
  var info = null; // { key_hash, key_last4, project_name, project_id } (+ kind, team_name, email for a browser sign-in)
  var listeners = [];
  var endListeners = [];
  var removing = false; // a sign-out is removing the entry: the credentials are not given out
  var leftBehind = false; // a change could not remove the replaced account's entry

  function remember(p) {
    if (o.redactor && p) {
      o.redactor.add(p.key);
      o.redactor.add(p.secret);
    }
  }

  function notify() {
    for (var i = 0; i < listeners.length; i++) {
      try {
        listeners[i](current());
      } catch (e) {
        // a listener's fault is its own
      }
    }
  }

  function current() {
    if (!info || removing) return null;
    var out = { key_hash: info.key_hash, key_last4: info.key_last4, project_name: info.project_name, project_id: info.project_id };
    if (info.kind === "browser") {
      out.kind = "browser";
      out.team_name = info.team_name;
      out.email = info.email;
      out.person_hash = browser ? personHash(browser.issuer, browser.subject) : null;
    }
    return out;
  }

  function summary() {
    var c = current();
    var out = { signed_in: !!c, project_name: c ? c.project_name : null, key_last4: c ? c.key_last4 : null, stored_in: o.store.kind || "keychain" };
    if (c && c.kind === "browser") {
      out.kind = "browser";
      out.email = c.email;
    }
    return out;
  }

  function valueOf(p, i) {
    return JSON.stringify({ v: 1, key: p.key, secret: p.secret, project_name: i.project_name || null, project_id: i.project_id || null });
  }

  function browserValue(b, i) {
    return JSON.stringify({ v: 1, kind: "browser", issuer: b.issuer, client_id: b.client_id, subject: b.subject, email: b.email || null, refresh_token: b.refresh_token, team_name: i.team_name || null, project_name: i.project_name || null, project_id: i.project_id });
  }

  // One change of the saved account at a time. A save, a project change, a name refresh, a sign-out, the end of a
  // sign-in and the write of a rotated refresh token each wait for the one before, and read what they write once it
  // is their turn. So a rotation never lands in an entry that is being removed or replaced, a name refresh never
  // writes a refresh token that was rotated meanwhile, and a sign-out never runs between an entry and its pointer.
  // Nothing done in a turn waits for a request to Scenario, so a turn never waits for another.
  var tail = Promise.resolve();
  function inTurn(fn) {
    var run = tail.then(function () {
      return fn();
    });
    tail = run.then(
      function () {},
      function () {}
    );
    return run;
  }

  // Asks Scenario to end a refresh token that is saved nowhere. Not retried: that grant then stays valid until it
  // expires. Never inside a turn: the request can take as long as its timeout.
  async function endQuietly(rt) {
    if (!o.oauth || typeof o.oauth.revoke !== "function") return;
    try {
      await o.oauth.revoke(rt);
    } catch (e) {
      // not retried
    }
  }

  // The session of a browser sign-in. A rotated refresh token is kept in memory at once, so a sign-out or a
  // replacement that reads this sign-in's token gets the one that works, then written in its turn to the entry of
  // the project in use by then. A rotation for a sign-in that was signed out or replaced meanwhile is saved nowhere
  // and revoked. A refused refresh token ends the sign-in.
  function sessionFor(b, tokens) {
    if (typeof o.makeSession !== "function") return null;
    var s = o.makeSession({
      refresh_token: b.refresh_token,
      access_token: tokens ? tokens.access_token : null,
      expires_at: tokens ? tokens.expires_at : 0,
      save: function (rt) {
        if (o.redactor) o.redactor.add(rt);
        b.refresh_token = rt;
        return inTurn(async function () {
          if (browser !== b) return true;
          if (info && info.kind === "browser") await o.store.set(info.key_hash, browserValue(b, info));
          return false;
        }).then(function (detached) {
          if (detached) return endQuietly(rt);
        });
      },
      onEnd: function () {
        return inTurn(async function () {
          if (browser !== b) return;
          await forgetNow();
          for (var i = 0; i < endListeners.length; i++) {
            try {
              endListeners[i]();
            } catch (e) {
              // a listener's fault is its own
            }
          }
        });
      }
    });
    return s;
  }

  function sameProvider(v) {
    return !!(o.oauth && v.issuer === o.oauth.issuer && o.oauth.target && v.client_id === o.oauth.target.client_id);
  }

  // Reads the saved account, if any. Never throws: a store that cannot be read leaves the panel signed out. A browser
  // sign-in made with another identity provider or client id reads as signed out.
  async function load() {
    pair = null;
    browser = null;
    info = null;
    var text = null;
    try {
      text = await o.files.readDataText(FILE);
    } catch (e) {
      // a pointer that is a link, a folder or too large to read is no saved account
      text = null;
    }
    var index = parse(text);
    if (!index || typeof index.key_hash !== "string" || !/^[0-9a-f]{64}$/.test(index.key_hash)) return current();
    var value = null;
    try {
      value = parse(await o.store.get(index.key_hash));
    } catch (e) {
      value = null;
    }
    if (value && value.kind === "browser") return loadBrowser(index.key_hash, value);
    var key = value ? token(value.key) : null;
    var secret = value ? token(value.secret) : null;
    if (!key || !secret || keyHash(key) !== index.key_hash) return current();
    pair = { key: key, secret: secret };
    remember(pair);
    info = { key_hash: index.key_hash, key_last4: key.slice(-4), project_name: cleanName(value.project_name), project_id: token(value.project_id) };
    return current();
  }

  function loadBrowser(hash, v) {
    var subject = token(v.subject);
    var projectId = token(v.project_id);
    var rt = longToken(v.refresh_token);
    if (!subject || !projectId || !rt || typeof v.issuer !== "string" || !sameProvider(v)) return current();
    if (sessionHash(v.issuer, subject, projectId) !== hash) return current();
    if (o.redactor) o.redactor.add(rt);
    var b = { issuer: v.issuer, client_id: v.client_id, subject: subject, email: email(v.email), refresh_token: rt, session: null };
    browser = b;
    b.session = sessionFor(b, null);
    info = { kind: "browser", key_hash: hash, key_last4: null, project_name: cleanName(v.project_name), project_id: projectId, team_name: cleanName(v.team_name), email: b.email };
    return current();
  }

  // Points account.json at `hash`, after the entry is written. A failure puts the entry back as it was (prior) or
  // removes it, and throws.
  async function point(hash, prior) {
    var ok;
    try {
      ok = await o.files.writeDataAtomic(FILE, JSON.stringify({ v: 1, key_hash: hash }));
    } catch (e) {
      ok = false;
    }
    if (ok === false) {
      try {
        if (prior) await o.store.set(hash, prior);
        else await o.store.remove(hash);
      } catch (e) {
        // the entry stays; nothing points to it
      }
      throw new Error("the account file could not be written");
    }
  }

  // Once account.json names the new entry: the replaced account's entry goes.
  async function dropOld(old) {
    leftBehind = false;
    if (!old) return;
    try {
      await o.store.remove(old);
    } catch (e) {
      // an older entry left behind holds an account the person replaced: said by leftBehindOnce()
      leftBehind = true;
    }
  }

  function priorValue(hash) {
    if (!info || info.key_hash !== hash) return null;
    if (pair) return valueOf(pair, info);
    if (browser) return browserValue(browser, info);
    return null;
  }

  // Saves a pair Scenario accepted. The store is written first: a failure there leaves the previous account in place.
  function save(p, i) {
    return inTurn(async function () {
      var hash = keyHash(p.key);
      var next = { key_hash: hash, key_last4: p.key.slice(-4), project_name: cleanName(i && i.project_name), project_id: token(i && i.project_id) };
      // The same key saved again overwrites its own entry: a rollback puts the previous value back instead of
      // removing the entry.
      var prior = priorValue(hash);
      await o.store.set(hash, valueOf(p, next));
      await point(hash, prior);
      var old = info && info.key_hash !== hash ? info.key_hash : null;
      pair = { key: p.key, secret: p.secret };
      browser = null;
      remember(pair);
      info = next;
      await dropOld(old);
      notify();
      return current();
    });
  }

  // In its turn. session: the sign-in's own session, kept when given (the same sign-in choosing another project).
  async function saveBrowserNow(signIn, choice, tokens, session) {
    var subject = token(signIn.subject);
    var projectId = token(choice.project_id);
    var rt = longToken(signIn.refresh_token);
    if (!subject || !projectId || !rt) throw new Error("the sign-in is incomplete");
    var hash = sessionHash(signIn.issuer, subject, projectId);
    // The same sign-in keeps its record, so its session's rotations keep being written.
    var same = !!(session && browser && browser.session === session);
    var b = same ? browser : { issuer: signIn.issuer, client_id: signIn.client_id, subject: subject, email: email(signIn.email), refresh_token: rt, session: null };
    var next = { kind: "browser", key_hash: hash, key_last4: null, project_name: cleanName(choice.project_name), project_id: projectId, team_name: cleanName(choice.team_name), email: b.email };
    var prior = priorValue(hash);
    await o.store.set(hash, browserValue(b, next));
    await point(hash, prior);
    var old = info && info.key_hash !== hash ? info.key_hash : null;
    if (o.redactor) o.redactor.add(rt);
    pair = null;
    browser = b;
    if (!same) b.session = sessionFor(b, tokens);
    info = next;
    await dropOld(old);
    notify();
    return current();
  }

  // Saves a browser sign-in with its chosen project. signIn: {issuer, client_id, subject, email, refresh_token};
  // choice: {team_name, project_id, project_name}; tokens: {access_token, expires_at} (still valid, so the first
  // request needs no refresh) or null.
  function saveBrowser(signIn, choice, tokens) {
    return inTurn(function () {
      return saveBrowserNow(signIn, choice, tokens, null);
    });
  }

  // The same browser sign-in, another of its projects: its session and refresh token are kept. A rotation that comes
  // while the new entry is written is in memory at once and written to that entry in the next turn.
  function chooseProject(choice) {
    return inTurn(function () {
      if (!browser || !info || info.kind !== "browser") throw new Error("no browser sign-in");
      var b = browser;
      var signIn = { issuer: b.issuer, client_id: b.client_id, subject: b.subject, email: b.email, refresh_token: b.refresh_token };
      return saveBrowserNow(signIn, choice, null, b.session);
    });
  }

  // Refreshes the names. The record is built in its turn, so it holds the refresh token in use then.
  function update(i) {
    return inTurn(async function () {
      if (!info) return current();
      var next = Object.assign({}, info, { project_name: cleanName(i && i.project_name) || info.project_name, project_id: info.project_id });
      if (info.kind === "browser") next.team_name = cleanName(i && i.team_name) || info.team_name;
      else next.project_id = token(i && i.project_id) || info.project_id;
      if (next.project_name === info.project_name && next.project_id === info.project_id && next.team_name === info.team_name) return current();
      if (pair) await o.store.set(info.key_hash, valueOf(pair, next));
      else if (browser) await o.store.set(info.key_hash, browserValue(browser, next));
      else return current();
      info = next;
      notify();
      return current();
    });
  }

  // In its turn: forgets the account here, entry, pointer and memory. Used when the identity provider ended the
  // sign-in.
  async function forgetNow() {
    var hash = info ? info.key_hash : null;
    pair = null;
    browser = null;
    info = null;
    if (hash) {
      try {
        await o.store.remove(hash);
      } catch (e) {
        // an entry left behind holds a refresh token the identity provider refuses
      }
    }
    try {
      await o.files.removeData(FILE);
    } catch (e) {
      // the pointer names an entry that is gone
    }
    notify();
  }

  // Sign out: the entry is removed, then the pointer and the credentials; a key stays valid on Scenario until it is
  // deleted there (the caller revokes a browser sign-in's refresh token). From the call on no credential is given
  // out; the removal itself takes its turn, after a save or a rotation's write already running. A removal that fails
  // keeps everything as it was and rejects with keyKept: the person is told the account is still saved.
  function remove() {
    if (removing) return Promise.reject(new Error("a sign-out is already running"));
    removing = true;
    return inTurn(async function () {
      var hash = info ? info.key_hash : null;
      if (hash) {
        try {
          await o.store.remove(hash);
        } catch (e) {
          removing = false;
          notify();
          var kept = new Error("the account could not be removed from the store");
          kept.keyKept = true;
          throw kept;
        }
      }
      // The values stay in the redactor: a late error text may still hold them.
      pair = null;
      browser = null;
      info = null;
      removing = false;
      try {
        await o.files.removeData(FILE);
      } catch (e) {
        // the pointer names an entry that is gone: load() finds nothing and stays signed out
      }
      notify();
      return current();
    });
  }

  return {
    load: load,
    save: save,
    saveBrowser: saveBrowser,
    chooseProject: chooseProject,
    update: update,
    remove: remove,
    current: current,
    summary: summary,
    // A key: {key, secret}. A browser sign-in: {session, project_id}, for the client.
    credentials: function () {
      if (removing) return null;
      if (pair) return { key: pair.key, secret: pair.secret };
      if (browser && info && browser.session) return { session: browser.session, project_id: info.project_id };
      return null;
    },
    // The browser sign-in's session, for its reads that name no project (the team listing), or null.
    session: function () {
      return browser && !removing ? browser.session : null;
    },
    // The refresh token a sign-out or a replacement revokes, or null.
    refreshToken: function () {
      if (!browser) return null;
      return browser.session && typeof browser.session.refreshToken === "function" ? browser.session.refreshToken() : browser.refresh_token;
    },
    // The signed-in person of a browser sign-in: {issuer, subject}, or null.
    person: function () {
      return browser ? { issuer: browser.issuer, subject: browser.subject } : null;
    },
    // true once after a change whose replaced entry could not be removed
    leftBehindOnce: function () {
      var was = leftBehind;
      leftBehind = false;
      return was;
    },
    onChange: function (fn) {
      listeners.push(fn);
    },
    // The identity provider refused the refresh token: the sign-in is gone here too.
    onEnd: function (fn) {
      endListeners.push(fn);
    }
  };
}

module.exports = { createAccount: createAccount, keyHash: keyHash, sessionHash: sessionHash, personHash: personHash, cleanName: cleanName, FILE: FILE };
