"use strict";
// The saved Scenario key (SPEC 6). One key at a time. Adapted from the Scenario plugin for Photoshop (MIT, Copyright
// (c) 2026 Scenario), file plugin/src/auth/accounts.js: the key hash, the name cleaner and the listener loop.
//
// - The key, the secret, the project's name and its id are one value in the
//   system's credential store, under an entry named by a hash of the key id
//   (entry names are readable without unlocking, so no key id and no project
//   name is written there in clear).
// - The panel's data folder holds only account.json: {v, key_hash}, the name
//   of that entry. Nothing else about the account is written to a file or a
//   log. The ledger carries the same hash, so a job is offered again at the
//   next sign-in with the same key.
// - The bridge is told whether a key is saved and the Scenario project's
//   name (controller.js tellBridge, panel_state), kept in After Effects'
//   memory only; scenario_status gives both to agents. Never the key, the
//   secret, the project id or the hash.
// - Only this module holds the pair in memory.
// - Sign out removes the entry first. While the removal runs the pair is not
//   given out (nothing can be sent with it); when the removal fails, the
//   account stays signed in and remove() rejects with keyKept set.

var sha = require("../util/sha256.js");
var utf8 = require("../util/utf8.js");

var FILE = "account.json";
var NAME_MAX = 100;

function keyHash(key) {
  return sha.toHex(sha.sha256(utf8.encode(key)));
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

// o: { store: {get(entry) -> text | null, set(entry, text), remove(entry),
//      kind: "keychain" | "file"}, files: {readDataText, writeDataAtomic,
//      removeData}, redactor }
function createAccount(o) {
  var pair = null;
  var info = null; // { key_hash, key_last4, project_name, project_id }
  var listeners = [];
  var removing = false; // a sign-out is removing the entry: the pair is not given out
  var leftBehind = false; // a key change could not remove the replaced key's entry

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
    return info && !removing ? { key_hash: info.key_hash, key_last4: info.key_last4, project_name: info.project_name, project_id: info.project_id } : null;
  }

  function summary() {
    var c = current();
    return { signed_in: !!c, project_name: c ? c.project_name : null, key_last4: c ? c.key_last4 : null, stored_in: o.store.kind || "keychain" };
  }

  function valueOf(p, i) {
    return JSON.stringify({ v: 1, key: p.key, secret: p.secret, project_name: i.project_name || null, project_id: i.project_id || null });
  }

  // Reads the saved key, if any. Never throws: a store that cannot be read
  // leaves the panel signed out.
  async function load() {
    pair = null;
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
    var key = value ? token(value.key) : null;
    var secret = value ? token(value.secret) : null;
    if (!key || !secret || keyHash(key) !== index.key_hash) return current();
    pair = { key: key, secret: secret };
    remember(pair);
    info = { key_hash: index.key_hash, key_last4: key.slice(-4), project_name: cleanName(value.project_name), project_id: token(value.project_id) };
    return current();
  }

  // Saves a pair Scenario accepted. The store is written first: a failure
  // there leaves the previous key in place.
  async function save(p, i) {
    var hash = keyHash(p.key);
    var next = { key_hash: hash, key_last4: p.key.slice(-4), project_name: cleanName(i && i.project_name), project_id: token(i && i.project_id) };
    // The same key saved again overwrites its own entry: a rollback puts the
    // previous value back instead of removing the entry.
    var prior = info && pair && info.key_hash === hash ? valueOf(pair, info) : null;
    await o.store.set(hash, valueOf(p, next));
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
    var old = info && info.key_hash !== hash ? info.key_hash : null;
    pair = { key: p.key, secret: p.secret };
    remember(pair);
    info = next;
    leftBehind = false;
    if (old) {
      try {
        await o.store.remove(old);
      } catch (e) {
        // an older entry left behind holds a key the person replaced: said by leftBehindOnce()
        leftBehind = true;
      }
    }
    notify();
    return current();
  }

  async function update(i) {
    if (!info || !pair) return current();
    var next = { key_hash: info.key_hash, key_last4: info.key_last4, project_name: cleanName(i && i.project_name) || info.project_name, project_id: token(i && i.project_id) || info.project_id };
    if (next.project_name === info.project_name && next.project_id === info.project_id) return current();
    await o.store.set(info.key_hash, valueOf(pair, next));
    info = next;
    notify();
    return current();
  }

  // Sign out: the entry is removed, then the pointer and the pair; the key
  // stays valid on Scenario until it is deleted there. A removal that fails
  // keeps everything as it was and rejects with keyKept: the person is told
  // the key is still saved.
  async function remove() {
    if (removing) throw new Error("a sign-out is already running");
    var hash = info ? info.key_hash : null;
    if (hash) {
      removing = true;
      try {
        await o.store.remove(hash);
      } catch (e) {
        removing = false;
        notify();
        var kept = new Error("the key could not be removed from the store");
        kept.keyKept = true;
        throw kept;
      }
    }
    // The values stay in the redactor: a late error text may still hold them.
    pair = null;
    info = null;
    removing = false;
    try {
      await o.files.removeData(FILE);
    } catch (e) {
      // the pointer names an entry that is gone: load() finds nothing and stays signed out
    }
    notify();
    return current();
  }

  return {
    load: load,
    save: save,
    update: update,
    remove: remove,
    current: current,
    summary: summary,
    credentials: function () {
      return pair && !removing ? { key: pair.key, secret: pair.secret } : null;
    },
    // true once after a key change whose replaced entry could not be removed
    leftBehindOnce: function () {
      var was = leftBehind;
      leftBehind = false;
      return was;
    },
    onChange: function (fn) {
      listeners.push(fn);
    }
  };
}

module.exports = { createAccount: createAccount, keyHash: keyHash, cleanName: cleanName, FILE: FILE };
