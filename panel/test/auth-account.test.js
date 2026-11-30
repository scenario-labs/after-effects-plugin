"use strict";
// The saved key (core/auth/account.js; SPEC 6): one key at a time, in a
// fake credential store under a hash of the key id, with account.json
// holding only that hash. No keychain is touched.

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const accountMod = require("../core/auth/account.js");
const { createRedactor } = require("../core/util/redact.js");
const { fakeStore, fakeFiles, newKeyPair } = require("./helpers/mock-scenario.js");

function setup() {
  const store = fakeStore();
  const files = fakeFiles();
  const redactor = createRedactor();
  const account = accountMod.createAccount({ store, files, redactor });
  return { store, files, redactor, account };
}

function hashOf(key) {
  return crypto.createHash("sha256").update(key, "utf8").digest("hex");
}

describe("m3: saved key", () => {
  test("the entry name is the SHA-256 of the key id, and account.json holds only that name", async () => {
    const { store, files, account } = setup();
    const p = newKeyPair();
    const saved = await account.save(p, { project_name: "Fall campaign", project_id: "project_A" });
    assert.equal(accountMod.keyHash(p.key), hashOf(p.key));
    assert.deepEqual(saved, { key_hash: hashOf(p.key), key_last4: p.key.slice(-4), project_name: "Fall campaign", project_id: "project_A" });
    assert.deepEqual([...store.entries.keys()], [hashOf(p.key)]);
    assert.deepEqual(JSON.parse(store.entries.get(hashOf(p.key))), { v: 1, key: p.key, secret: p.secret, project_name: "Fall campaign", project_id: "project_A" });
    assert.deepEqual([...files.files.keys()], [accountMod.FILE]);
    assert.deepEqual(JSON.parse(files.files.get(accountMod.FILE)), { v: 1, key_hash: hashOf(p.key) });
    assert.deepEqual(account.credentials(), { key: p.key, secret: p.secret });
    assert.deepEqual(account.summary(), { signed_in: true, project_name: "Fall campaign", key_last4: p.key.slice(-4), stored_in: "keychain" });
  });

  test("a saved key loads back after a restart, and its values are given to the redactor", async () => {
    const { store, files, account } = setup();
    const p = newKeyPair();
    await account.save(p, { project_name: "N", project_id: "project_A" });
    const redactor = createRedactor();
    const again = accountMod.createAccount({ store, files, redactor });
    assert.equal(again.current(), null);
    const c = await again.load();
    assert.equal(c.project_name, "N");
    assert.deepEqual(again.credentials(), p);
    assert.equal(redactor.apply(`${p.key} ${p.secret}`), "[redacted] [redacted]");
  });

  test("load leaves the panel signed out, without throwing, on a missing, broken or mismatched store", async () => {
    const p = newKeyPair();
    const cases = [
      ["no account.json", (s, f) => {}],
      ["account.json not JSON", (s, f) => f.files.set(accountMod.FILE, "{")],
      ["account.json an array", (s, f) => f.files.set(accountMod.FILE, "[]")],
      ["a hash of the wrong shape", (s, f) => f.files.set(accountMod.FILE, JSON.stringify({ v: 1, key_hash: "../x" }))],
      ["no entry", (s, f) => f.files.set(accountMod.FILE, JSON.stringify({ v: 1, key_hash: hashOf(p.key) }))],
      ["an entry that is not JSON", (s, f) => { f.files.set(accountMod.FILE, JSON.stringify({ v: 1, key_hash: hashOf(p.key) })); s.entries.set(hashOf(p.key), "x"); }],
      ["an entry for another key", (s, f) => { f.files.set(accountMod.FILE, JSON.stringify({ v: 1, key_hash: hashOf(p.key) })); s.entries.set(hashOf(p.key), JSON.stringify({ key: "api_TESTOTHER", secret: "secret_TESTX" })); }],
      ["a secret with a space", (s, f) => { f.files.set(accountMod.FILE, JSON.stringify({ v: 1, key_hash: hashOf(p.key) })); s.entries.set(hashOf(p.key), JSON.stringify({ key: p.key, secret: "a b" })); }],
      ["a store that cannot be read", (s, f) => { f.files.set(accountMod.FILE, JSON.stringify({ v: 1, key_hash: hashOf(p.key) })); s.fail.get = true; }],
      ["an account file the data folder refuses to read (a link, a folder, too large)", (s, f) => { s.entries.set(hashOf(p.key), JSON.stringify({ key: p.key, secret: p.secret })); f.readDataText = async () => { throw new Error("A data file is not a plain file of a size this panel reads."); }; }]
    ];
    for (const [label, prepare] of cases) {
      const { store, files, account } = setup();
      prepare(store, files);
      assert.equal(await account.load(), null, label);
      assert.equal(account.credentials(), null, label);
      assert.equal(account.summary().signed_in, false, label);
    }
  });

  test("a project name is cleaned of control characters and capped; a project id with spaces is dropped", async () => {
    const { account } = setup();
    const c = await account.save(newKeyPair(), { project_name: `a\u0000b\n ${"x".repeat(200)}`, project_id: "has space" });
    assert.equal(c.project_name.length, 100);
    assert.ok(c.project_name.startsWith("a b x"));
    assert.ok(c.project_name.endsWith("..."));
    assert.equal(c.project_id, null);
    assert.equal(accountMod.cleanName("   "), null);
    assert.equal(accountMod.cleanName(5), null);
  });

  test("switching to another key replaces the stored entry and the pointer, and tells the listeners", async () => {
    const { store, files, account } = setup();
    const a = newKeyPair();
    const b = newKeyPair();
    const seen = [];
    account.onChange((c) => seen.push(c && c.key_last4));
    account.onChange(() => { throw new Error("a listener's fault"); });
    await account.save(a, { project_name: "A" });
    await account.save(b, { project_name: "B" });
    assert.deepEqual([...store.entries.keys()], [hashOf(b.key)], "the replaced key's entry is removed");
    assert.equal(JSON.parse(files.files.get(accountMod.FILE)).key_hash, hashOf(b.key));
    assert.deepEqual(account.credentials(), b);
    assert.deepEqual(seen, [a.key.slice(-4), b.key.slice(-4)]);
  });

  test("a store that refuses the new key leaves the previous key in place", async () => {
    const { store, files, account } = setup();
    const a = newKeyPair();
    await account.save(a, { project_name: "A" });
    store.fail.set = true;
    await assert.rejects(account.save(newKeyPair(), {}));
    assert.deepEqual(account.credentials(), a);
    assert.equal(JSON.parse(files.files.get(accountMod.FILE)).key_hash, hashOf(a.key));
    assert.deepEqual([...store.entries.keys()], [hashOf(a.key)]);
  });

  test("an account file that cannot be written removes the new entry and leaves the previous key in place", async () => {
    for (const mode of ["false", "throw"]) {
      const { store, files, account } = setup();
      const a = newKeyPair();
      await account.save(a, { project_name: "A" });
      files.fail.write = mode;
      await assert.rejects(account.save(newKeyPair(), {}), mode);
      assert.deepEqual(account.credentials(), a, mode);
      assert.deepEqual([...store.entries.keys()], [hashOf(a.key)], `${mode}: no entry is left behind`);
      files.fail.write = null;
      const again = accountMod.createAccount({ store, files });
      assert.deepEqual((await again.load()) && again.credentials(), a, `${mode}: the previous key still loads after a restart`);
    }
  });

  test("saving the same key again when the account file cannot be written keeps that key's stored entry", async () => {
    // The entry is named by the key id's hash, so the new value overwrote the
    // old one; rolling back must put the old value back, not delete it.
    const { store, files, account } = setup();
    const a = newKeyPair();
    await account.save(a, { project_name: "A", project_id: "project_A" });
    files.fail.write = "false";
    await assert.rejects(account.save({ key: a.key, secret: "secret_TESTNEWSECRET" }, { project_name: "A2" }));
    files.fail.write = null;
    assert.deepEqual(account.credentials(), a);
    const again = accountMod.createAccount({ store, files });
    await again.load();
    assert.deepEqual(again.credentials(), a, "the key still loads after a restart");
    assert.equal(again.current().project_name, "A");
  });

  test("update changes the project name and id in the store, and does nothing when signed out or unchanged", async () => {
    const { store, account } = setup();
    assert.equal(await account.update({ project_name: "x" }), null);
    const a = newKeyPair();
    await account.save(a, { project_name: "A", project_id: "project_A" });
    const writes = () => store.calls.filter((c) => c[0] === "set").length;
    const before = writes();
    await account.update({ project_name: "A", project_id: "project_A" });
    assert.equal(writes(), before);
    await account.update({ project_name: null, project_id: null });
    assert.equal(writes(), before, "a missing name keeps the old one");
    const c = await account.update({ project_name: "Renamed" });
    assert.equal(c.project_name, "Renamed");
    assert.equal(JSON.parse(store.entries.get(hashOf(a.key))).project_name, "Renamed");
  });

  test("sign out removes the entry and the pointer, clears the pair, and keeps the values in the redactor", async () => {
    const { store, files, account, redactor } = setup();
    const a = newKeyPair();
    await account.save(a, {});
    const seen = [];
    account.onChange((c) => seen.push(c));
    assert.equal(await account.remove(), null);
    assert.equal(store.entries.size, 0);
    assert.equal(files.files.size, 0);
    assert.equal(account.credentials(), null);
    assert.deepEqual(seen, [null]);
    assert.equal(redactor.apply(a.secret), "[redacted]", "a late error text may still hold the secret");
    assert.equal(await account.remove(), null, "signing out twice is harmless");
  });

  test("sign out still clears the pair when the pointer file cannot be removed", async () => {
    const { files, account } = setup();
    await account.save(newKeyPair(), {});
    files.fail.remove = true;
    await account.remove();
    assert.equal(account.credentials(), null);
  });

  test("sign out removes the keychain entry first; the pointer and the pair are cleared only after, and no key is given out meanwhile", async () => {
    const { store, files, account } = setup();
    const a = newKeyPair();
    await account.save(a, {});
    const order = [];
    let during = null;
    const storeRemove = store.remove;
    store.remove = async (name) => {
      order.push("entry");
      during = { credentials: account.credentials(), current: account.current(), pointer: files.files.has(accountMod.FILE) };
      return storeRemove(name);
    };
    const filesRemove = files.removeData;
    files.removeData = async (name) => {
      order.push("pointer");
      return filesRemove(name);
    };
    await account.remove();
    assert.deepEqual(order, ["entry", "pointer"]);
    assert.deepEqual(during, { credentials: null, current: null, pointer: true }, "while the entry is removed: no key given out, the pointer still there");
    assert.equal(store.entries.size, 0);
    assert.equal(account.credentials(), null);
  });

  test("sign out whose keychain removal fails keeps the account signed in, its pointer and its pair, and rejects with keyKept", async () => {
    const { store, files, account } = setup();
    const a = newKeyPair();
    await account.save(a, { project_name: "Fall campaign" });
    const seen = [];
    account.onChange((c) => seen.push(c && c.key_hash));
    store.fail.remove = true;
    await assert.rejects(account.remove(), (e) => e.keyKept === true);
    assert.equal(store.entries.size, 1, "the entry is still in the keychain");
    assert.ok(files.files.has(accountMod.FILE), "the pointer that names the entry is kept");
    assert.deepEqual(account.credentials(), { key: a.key, secret: a.secret });
    assert.equal(account.summary().signed_in, true);
    assert.equal(account.current().project_name, "Fall campaign");
    assert.deepEqual(seen, [hashOf(a.key)], "listeners hear the account is still there");
    store.fail.remove = false;
    assert.equal(await account.remove(), null, "a second try that works signs out");
    assert.equal(store.entries.size, 0);
  });

  test("a key change whose old entry cannot be removed says so once", async () => {
    const { store, account } = setup();
    await account.save(newKeyPair(), {});
    assert.equal(account.leftBehindOnce(), false);
    store.fail.remove = true;
    await account.save(newKeyPair(), {});
    assert.equal(store.entries.size, 2);
    assert.equal(account.leftBehindOnce(), true);
    assert.equal(account.leftBehindOnce(), false, "said once");
  });

  test("the store kind shows in the summary", () => {
    const account = accountMod.createAccount({ store: fakeStore({ kind: "file" }), files: fakeFiles() });
    assert.deepEqual(account.summary(), { signed_in: false, project_name: null, key_last4: null, stored_in: "file" });
  });
});
