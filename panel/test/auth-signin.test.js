"use strict";
// Sign-in (core/auth/auth.js; SPEC 5.2, PS SPEC 4.2): Save and test, Test
// connection, Sign out and switching keys, on the fake API and a fake
// credential store.

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const authMod = require("../core/auth/auth.js");
const accountMod = require("../core/auth/account.js");
const clientMod = require("../core/scenario/client.js");
const { createRedactor } = require("../core/util/redact.js");
const API = require("../shared/scenario-api.json");
const { createMockScenario, answers, basic, newKeyPair, projectRecord, fakeStore, fakeFiles } = require("./helpers/mock-scenario.js");

function setup({ accounts = [], fallback = null } = {}) {
  const mock = createMockScenario({ accounts, fallback });
  const store = fakeStore();
  const files = fakeFiles();
  const redactor = createRedactor();
  const account = accountMod.createAccount({ store, files, redactor });
  const sleeps = [];
  const client = clientMod.createClient({ fetch: mock.fetch, redactor, credentials: () => account.credentials(), sleep: async (ms) => sleeps.push(ms) });
  const logs = [];
  const errors = [];
  const auth = authMod.createAuth({ client, account, redactor, log: (t) => logs.push(t), recordError: (t) => errors.push(t) });
  return { mock, store, files, redactor, account, client, auth, logs, errors, sleeps };
}

function withProjects(pair, opts) {
  return { ...pair, projects: [projectRecord(pair.key, opts)] };
}

describe("m3: sign-in", () => {
  test("Save and test with an Editor key makes the two free reads with that key, then saves it with the project's name", async () => {
    const p = newKeyPair();
    const s = setup({ accounts: [withProjects(p, { id: "project_A", name: "Fall campaign" })] });
    const steps = [];
    const out = await s.auth.saveAndTest(`  ${p.key} `, `${p.secret}\n`, { onStep: (n, of) => steps.push(`${n}/${of}`) });
    assert.equal(out.ok, true);
    assert.deepEqual(out.account, { key_hash: accountMod.keyHash(p.key), key_last4: p.key.slice(-4), project_name: "Fall campaign", project_id: "project_A" });
    assert.deepEqual(steps, ["1/2", "2/2"]);
    assert.deepEqual(s.mock.requests.map((r) => `${r.method} ${r.path}${r.search}`), ["GET /v1/models?pageSize=1", `GET /v1/projects?pageSize=${API.sign_in.projects.page_size}`]);
    for (const r of s.mock.requests) assert.equal(r.authorization, basic(p));
    assert.deepEqual(s.account.credentials(), p);
    assert.deepEqual(s.auth.status(), { signed_in: true, project_name: "Fall campaign" });
    assert.deepEqual(s.errors, []);
  });

  test("an empty key or secret, or one with a space inside, is refused before any request", async () => {
    const s = setup();
    for (const [k, sec] of [["", "x"], ["api_TESTKEY0", ""], ["a b", "secret_TEST"], [null, "x"]]) {
      const out = await s.auth.saveAndTest(k, sec);
      assert.deepEqual(out, { ok: false, state: "missing", type: "InvalidParameter", scenario_message: null });
    }
    assert.equal(s.mock.requests.length, 0);
  });

  test("a refused key (401, or 403 'Given APIKey does not exists') is key_refused, stops after one read and is not saved", async () => {
    for (const a of [answers.unauthorized(), answers.unknownKey()]) {
      const s = setup({ fallback: () => a });
      const out = await s.auth.saveAndTest("api_TESTKEYBAD1", "secret_TESTBAD1");
      assert.equal(out.ok, false);
      assert.equal(out.state, "key_refused");
      assert.equal(out.type, "Unauthorized");
      assert.equal(s.mock.requests.length, 1);
      assert.equal(s.store.entries.size, 0);
      assert.equal(s.account.credentials(), null);
      assert.deepEqual(s.errors, ["Unauthorized"]);
    }
  });

  test("each failure of the first read gives its state, and nothing is saved", async () => {
    const cases = [
      [answers.offline(), "offline", "Offline"],
      [answers.timeout(), "offline", "Offline"],
      [answers.rateLimited(3), "busy", "RateLimited"],
      [answers.serverError(500), "failed", "Internal"],
      [answers.serverError(503), "failed", "Internal"],
      [answers.paymentRequired(), "failed", "Internal"],
      [answers.redirect("https://elsewhere.example/x"), "failed", "Internal"]
    ];
    for (const [a, state, type] of cases) {
      const s = setup({ fallback: () => a });
      // A client whose waits run in 1 ms, so the timeout case is quick.
      const timersClient = clientMod.createClient({ fetch: s.mock.fetch, redactor: s.redactor, credentials: () => null, sleep: async () => {}, timers: { setTimeout: (fn) => setTimeout(fn, 1), clearTimeout } });
      const auth = authMod.createAuth({ client: timersClient, account: s.account, redactor: s.redactor });
      const out = await auth.saveAndTest("api_TESTKEY0001", "secret_TESTSECRET0001");
      assert.equal(out.state, state, JSON.stringify(a));
      assert.equal(out.type, type);
      assert.equal(s.store.entries.size, 0);
      assert.deepEqual(s.mock.elsewhere(), []);
    }
  });

  test("a 429 on a read is waited out and retried, telling the panel how long", async () => {
    const p = newKeyPair();
    const s = setup({ accounts: [withProjects(p)] });
    s.mock.on("GET", "/v1/models", answers.rateLimited(4), answers.ok({ models: [] }));
    const waits = [];
    const out = await s.auth.saveAndTest(p.key, p.secret, { onWait: (sec) => waits.push(sec) });
    assert.equal(out.ok, true);
    assert.deepEqual(waits, [4]);
  });

  test("a Reader key is refused at once as cannot_generate, with its role, and is not saved", async () => {
    const p = newKeyPair();
    const s = setup({ accounts: [withProjects(p, { role: "reader" })] });
    const out = await s.auth.saveAndTest(p.key, p.secret);
    assert.deepEqual([out.ok, out.state, out.type, out.role], [false, "cannot_generate", "KeyCannotGenerate", "reader"]);
    assert.equal(s.store.entries.size, 0);
  });

  test("a team (Organization) key is team_key and is not saved", async () => {
    const p = newKeyPair();
    const s = setup({ accounts: [withProjects(p, { scope: "team", role: "admin" })] });
    const out = await s.auth.saveAndTest(p.key, p.secret);
    assert.deepEqual([out.ok, out.state, out.type], [false, "team_key", "KeyCannotGenerate"]);
    assert.equal(s.store.entries.size, 0);
  });

  test("a 403 on the first read with an Editor listing is cannot_generate with Scenario's message", async () => {
    const p = newKeyPair();
    const s = setup({ accounts: [withProjects(p)] });
    s.mock.on("GET", "/v1/models", answers.forbidden("Missing scope models:read"));
    const out = await s.auth.saveAndTest(p.key, p.secret);
    assert.deepEqual([out.state, out.scenario_message], ["cannot_generate", "Missing scope models:read"]);
    assert.equal(s.store.entries.size, 0);
  });

  test("a listing that fails or names no project leaves the name unknown and still saves the key", async () => {
    const p = newKeyPair();
    for (const a of [answers.forbidden(), answers.serverError(500), answers.ok({ projects: "x" }), answers.notJson(200)]) {
      const s = setup({ accounts: [withProjects(p)] });
      s.mock.on("GET", "/v1/projects", a);
      const out = await s.auth.saveAndTest(p.key, p.secret);
      assert.equal(out.ok, true, JSON.stringify(a));
      assert.equal(out.account.project_name, null);
    }
  });

  test("the listing is paged until the key's own entry is found, at most max_pages pages", async () => {
    const p = newKeyPair();
    const s = setup({ accounts: [p] });
    const other = projectRecord("api_TESTSOMEONEELSE", { id: "project_O", name: "Other" });
    s.mock.on("GET", "/v1/projects", answers.ok({ projects: [other], nextPaginationToken: "t2" }), answers.ok({ projects: [projectRecord(p.key, { id: "project_M", name: "Mine" })], nextPaginationToken: "t3" }));
    const out = await s.auth.saveAndTest(p.key, p.secret);
    assert.equal(out.account.project_name, "Mine");
    const pages = s.mock.to("/v1/projects");
    assert.deepEqual(pages.map((r) => r.query.paginationToken || null), [null, "t2"]);
    const s2 = setup({ accounts: [p] });
    s2.mock.on("GET", "/v1/projects", answers.ok({ projects: [other], nextPaginationToken: "again" }));
    await s2.auth.saveAndTest(p.key, p.secret);
    assert.equal(s2.mock.to("/v1/projects").length, API.sign_in.projects.max_pages);
  });

  test("a store that refuses the key gives storage_failed and leaves the panel signed out", async () => {
    const p = newKeyPair();
    const s = setup({ accounts: [withProjects(p)] });
    s.store.fail.set = true;
    const out = await s.auth.saveAndTest(p.key, p.secret);
    assert.deepEqual([out.ok, out.state, out.type], [false, "storage_failed", "Internal"]);
    assert.equal(s.account.credentials(), null);
  });

  test("a second Save and test while one runs is refused as in_progress", async () => {
    const p = newKeyPair();
    const s = setup({ accounts: [withProjects(p)] });
    const first = s.auth.saveAndTest(p.key, p.secret);
    const second = await s.auth.saveAndTest(p.key, p.secret);
    assert.equal(second.state, "in_progress");
    assert.equal((await first).ok, true);
    assert.equal((await s.auth.saveAndTest(p.key, p.secret)).ok, true, "free again once done");
  });

  test("switching keys signs in with the new key only, removes the old entry, and a refused third key leaves the second in place", async () => {
    const a = newKeyPair();
    const b = newKeyPair();
    const s = setup({ accounts: [withProjects(a, { id: "project_A", name: "A" }), withProjects(b, { id: "project_B", name: "B" })] });
    assert.equal((await s.auth.saveAndTest(a.key, a.secret)).ok, true);
    s.mock.reset();
    assert.equal((await s.auth.saveAndTest(b.key, b.secret)).ok, true);
    for (const r of s.mock.requests) assert.equal(r.authorization, basic(b));
    assert.deepEqual([...s.store.entries.keys()], [accountMod.keyHash(b.key)]);
    assert.equal(s.auth.status().project_name, "B");
    const bad = await s.auth.saveAndTest("api_TESTKEYREFUSED", "secret_TESTREFUSED");
    assert.equal(bad.state, "key_refused");
    assert.deepEqual(s.account.credentials(), b);
    assert.equal(s.auth.status().project_name, "B");
  });

  test("Test connection uses the saved key, refreshes the project name, and reports a revoked key without signing out", async () => {
    const p = newKeyPair();
    const s = setup({ accounts: [withProjects(p, { id: "project_A", name: "Old" })] });
    assert.deepEqual(await s.auth.testConnection(), { ok: false, state: "not_signed_in", type: "NotSignedIn", scenario_message: null, role: null });
    await s.auth.saveAndTest(p.key, p.secret);
    s.mock.accounts[0].projects = [projectRecord(p.key, { id: "project_A", name: "Renamed" })];
    const ok = await s.auth.testConnection();
    assert.equal(ok.ok, true);
    assert.equal(ok.account.project_name, "Renamed");
    s.mock.setFallback(() => answers.unknownKey());
    const refused = await s.auth.testConnection();
    assert.equal(refused.state, "key_refused");
    assert.equal(s.auth.status().signed_in, true);
  });

  test("a sign-out that ends during Test connection stops it before its second request: no request carries the removed key", async () => {
    const p = newKeyPair();
    const s = setup({ accounts: [withProjects(p, { id: "project_A", name: "A" })] });
    await s.auth.saveAndTest(p.key, p.secret);
    const before = s.mock.requests.length;
    let signingOut = null;
    // the sign-out starts once the first read is answered; the second read finds no saved key
    const out = await s.auth.testConnection({ onStep: (n) => { if (n === 2) signingOut = s.auth.signOut(); } });
    await signingOut;
    assert.equal(s.auth.status().signed_in, false);
    assert.equal(out.ok, false);
    assert.equal(out.state, "not_signed_in");
    assert.equal(s.mock.requests.length - before, 1, "only the first read left");
  });

  test("Sign out removes the key from the store and the panel, and status names no key, secret or project id", async () => {
    const p = newKeyPair();
    const s = setup({ accounts: [withProjects(p, { id: "project_A", name: "A" })] });
    await s.auth.saveAndTest(p.key, p.secret);
    assert.deepEqual(Object.keys(s.auth.status()).sort(), ["project_name", "signed_in"]);
    const out = await s.auth.signOut();
    assert.deepEqual(out, { signed_in: false, project_name: null, key_last4: null, stored_in: "keychain" });
    assert.equal(s.store.entries.size, 0);
    assert.equal(s.files.files.size, 0);
    assert.equal(s.auth.current(), null);
    s.mock.reset();
    await assert.rejects(s.client.request("GET", "/models"), (e) => e.type === "NotSignedIn");
    assert.equal(s.mock.requests.length, 0, "nothing is sent after sign-out");
  });

  test("identify finds the key's own entry, its per-project role, a team key, or the single project", () => {
    const K = "api_TESTKEY0099";
    assert.deepEqual(authMod.identify([projectRecord("api_TESTX", { id: "project_B" }), projectRecord(K, { id: "project_A", name: "N" })], K), { scope: "project", role: "editor", project: { id: "project_A", name: "N" } });
    const custom = projectRecord(K, { id: "project_C", role: "editor" });
    custom.keys[1].projects = [{ projectId: "project_C", role: "reader" }];
    assert.equal(authMod.identify([custom], K).role, "reader");
    assert.deepEqual(authMod.identify([projectRecord(K, { scope: "team", role: "admin" })], K), { scope: "team", role: "admin", project: null });
    assert.deepEqual(authMod.identify([projectRecord("x", { id: "project_1", name: "Only", withKeys: false })], K), { scope: null, role: null, project: { id: "project_1", name: "Only" } });
    assert.deepEqual(authMod.identify([projectRecord("x", { id: "p1", withKeys: false }), projectRecord("y", { id: "p2", withKeys: false })], K), { scope: null, role: null, project: null });
    assert.deepEqual(authMod.identify(null, K), { scope: null, role: null, project: null });
    assert.deepEqual(authMod.identify([null, 3, "x"], K), { scope: null, role: null, project: null });
    assert.equal(authMod.cannotGenerate("Reader"), true);
    assert.equal(authMod.cannotGenerate("editor"), false);
    assert.equal(authMod.cannotGenerate("assets:read;models:run"), false, "custom roles are not judged");
    assert.equal(authMod.cannotGenerate(null), false);
  });

  test("every state has an error type for diagnostics", () => {
    for (const [state, type] of Object.entries(authMod.STATE_TYPES)) assert.ok(typeof type === "string" && type.length > 0, state);
  });
});
