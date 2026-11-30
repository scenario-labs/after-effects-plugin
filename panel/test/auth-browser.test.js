"use strict";
// Sign in with Scenario (core/auth/oauth.js, auth.js, account.js, and the
// Bearer requests of scenario/client.js): the device authorization grant
// against a fake identity provider on the fake API, the project choice, the
// saved sign-in and its refresh, and the way it replaces a key or a key
// replaces it. No socket, no keychain, no browser.

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const oauthMod = require("../core/auth/oauth.js");
const authMod = require("../core/auth/auth.js");
const accountMod = require("../core/auth/account.js");
const clientMod = require("../core/scenario/client.js");
const paidMod = require("../core/scenario/paid.js");
const { createRedactor } = require("../core/util/redact.js");
const API = require("../shared/scenario-api.json");
const { createMockScenario, answers, newKeyPair, projectRecord, fakeStore, fakeFiles } = require("./helpers/mock-scenario.js");
const { installOAuth, team, emailOf } = require("./helpers/mock-oauth.js");

// A panel's sign-in modules on the fakes. opts: installOAuth options, plus
// store/files to share between two "starts", and accounts (keys the API knows).
function setup(opts = {}) {
  const mock = createMockScenario({ accounts: opts.accounts || [] });
  const idp = installOAuth(mock, opts);
  const store = opts.store || fakeStore();
  const files = opts.files || fakeFiles();
  const redactor = createRedactor();
  const sleeps = [];
  const opened = [];
  let clock = opts.now || 1_700_000_000_000;
  const now = () => clock;
  const oauth = oauthMod.createOAuth({
    fetch: mock.fetch,
    AbortController: globalThis.AbortController,
    timers: { setTimeout, clearTimeout, now },
    redactor,
    target: idp.target,
    sleep: async (ms) => {
      sleeps.push(ms);
    }
  });
  const account = accountMod.createAccount({
    store,
    files,
    redactor,
    oauth,
    makeSession: (s) => oauthMod.createSession({ oauth, refresh_token: s.refresh_token, access_token: s.access_token, expires_at: s.expires_at, now, save: s.save, onEnd: s.onEnd })
  });
  const client = clientMod.createClient({ fetch: mock.fetch, redactor, credentials: () => account.credentials(), sleep: async () => {} });
  const logs = [];
  const errors = [];
  const auth = authMod.createAuth({
    client,
    account,
    redactor,
    log: (t) => logs.push(t),
    recordError: (t) => errors.push(t),
    oauth,
    openPage: async (url) => {
      opened.push(url);
      return true;
    },
    now
  });
  return {
    mock,
    idp,
    store,
    files,
    redactor,
    account,
    client,
    auth,
    oauth,
    logs,
    errors,
    sleeps,
    opened,
    advance(ms) {
      clock += ms;
    }
  };
}

const TWO_TEAMS = [team("team_B", "beta studio", [["project_Z", "Zoo"], ["project_Y", "alpha"]]), team("team_A", "Agency", [["project_A", "Fall campaign"]]), team("team_C", "Empty", [])];

describe("Sign in with Scenario: the device grant", () => {
  test("the production application is the panel's own client id at clerk.scenario.com, with no secret", () => {
    assert.deepEqual(oauthMod.productionTarget(), { issuer: "https://clerk.scenario.com", client_id: "hOB385z0a2vltIMd", scope: "openid email profile offline_access", api_base: "https://api.cloud.scenario.com/v1" });
    assert.equal(API.oauth.client_id, "hOB385z0a2vltIMd");
    assert.equal(Object.keys(API.oauth).some((k) => /secret/i.test(k)), false);
  });

  test("one project: the code is shown, the page opens, the panel polls at the given interval and saves the sign-in", async () => {
    const s = setup({ approveAfter: 2 });
    const codes = [];
    const out = await s.auth.signInWithBrowser({ onCode: (c) => codes.push(c) });
    assert.equal(out.ok, true);
    assert.equal(codes.length, 1);
    assert.equal(codes[0].user_code, "ABCD-EFGH");
    assert.equal(codes[0].page, "https://accounts.example.invalid/device?user_code=ABCD-EFGH");
    assert.deepEqual(s.opened, [codes[0].page]);
    assert.deepEqual(s.sleeps, [5000, 5000, 5000]);
    assert.deepEqual(out.account, {
      kind: "browser",
      key_hash: accountMod.sessionHash(s.idp.issuer, s.idp.state.subject, "project_A"),
      key_last4: null,
      project_name: "Fall campaign",
      project_id: "project_A",
      team_name: "Studio",
      email: emailOf("signed.in")
    });
    assert.deepEqual(s.auth.status(), { signed_in: true, project_name: "Fall campaign" });
    // every request to the identity provider is a form POST with the client id and no Authorization
    const idp = s.idp.idp();
    assert.deepEqual(idp.map((r) => r.path), ["/oauth/device_authorization", "/oauth/token", "/oauth/token", "/oauth/token"]);
    for (const r of idp) {
      assert.equal(r.method, "POST");
      assert.equal(r.headers["content-type"], "application/x-www-form-urlencoded");
      assert.equal(r.authorization, null);
      assert.equal(r.redirectMode, "error");
      assert.match(r.bodyText, /(^|&)client_id=mock_client(&|$)/);
      assert.doesNotMatch(r.bodyText, /secret/);
    }
    assert.match(idp[0].bodyText, /scope=openid%20email%20profile%20offline_access/);
    // the team listing names no project and carries the token
    const teams = s.mock.to("/v1/teams");
    assert.equal(teams.length, 1);
    assert.match(teams[0].authorization, /^Bearer /);
    assert.equal(teams[0].query.projectId, undefined);
  });

  test("slow_down adds 5 s to the interval for the polls after it", async () => {
    const s = setup({ approveAfter: 2, slowDownAt: 1 });
    const out = await s.auth.signInWithBrowser({});
    assert.equal(out.ok, true);
    // the first poll answered slow_down, the second pending, the third approved
    assert.deepEqual(s.sleeps, [5000, 10000, 10000]);
  });

  test("declined in the browser, an expired code and a page that is not https end the sign-in with nothing saved", async () => {
    let s = setup({ outcome: "deny" });
    let out = await s.auth.signInWithBrowser({});
    assert.equal(out.state, "browser_denied");
    assert.equal(out.type, "Unauthorized");
    assert.equal(s.account.current(), null);
    s = setup({ outcome: "expire" });
    out = await s.auth.signInWithBrowser({});
    assert.equal(out.state, "browser_expired");
    s = setup({ verification: "http://accounts.example.invalid/device" });
    out = await s.auth.signInWithBrowser({});
    assert.equal(out.state, "browser_failed");
    assert.deepEqual(s.opened, []);
    assert.equal(s.store.entries.size, 0);
  });

  test("an identity provider that does not answer reads as offline", async () => {
    const s = setup();
    s.mock.on("POST", "/oauth/device_authorization", answers.offline());
    const out = await s.auth.signInWithBrowser({});
    assert.equal(out.state, "offline");
    assert.equal(out.type, "Offline");
  });

  test("Cancel while the code is on screen stops the polls, saves nothing and says nothing", async () => {
    const s = setup({ approveAfter: 100 });
    const out = await s.auth.signInWithBrowser({ onCode: () => s.auth.cancelBrowser() });
    assert.deepEqual(out, { ok: false, state: "cancelled", type: null, scenario_message: null });
    assert.deepEqual(s.idp.idp().map((r) => r.path), ["/oauth/device_authorization"]);
    assert.equal(s.store.entries.size, 0);
    assert.deepEqual(s.errors, []);
  });

  test("an account with no usable project is told so, and its new refresh token is revoked", async () => {
    const s = setup({ teams: [team("team_C", "Empty", [])] });
    const out = await s.auth.signInWithBrowser({});
    assert.equal(out.state, "no_project");
    assert.equal(s.idp.state.revoked.length, 1);
    assert.equal(s.account.current(), null);
  });
});

describe("Sign in with Scenario: choosing a project", () => {
  test("several projects: the chooser lists teams and projects by name, teams without a project last, and nothing is saved before a choice", async () => {
    const s = setup({ teams: TWO_TEAMS });
    const out = await s.auth.signInWithBrowser({});
    assert.equal(out.ok, true);
    assert.equal(out.choose, true);
    assert.deepEqual(
      out.teams.map((t) => [t.name, t.projects.map((p) => p.name)]),
      [["Agency", ["Fall campaign"]], ["beta studio", ["alpha", "Zoo"]], ["Empty", []]]
    );
    assert.equal(s.store.entries.size, 0);
    assert.equal(s.account.current(), null);
    assert.equal(s.auth.waiting(), true);
    const chosen = await s.auth.chooseProject("project_Y");
    assert.equal(chosen.ok, true);
    assert.equal(chosen.account.project_name, "alpha");
    assert.equal(chosen.account.team_name, "beta studio");
    assert.equal(s.auth.waiting(), false);
    // the next read carries the chosen project
    await s.client.request("GET", "/models", { query: { pageSize: "1" } });
    assert.equal(s.mock.to("/v1/models").pop().query.projectId, "project_Y");
  });

  test("a project that is not in the list is refused; Cancel before choosing revokes the new refresh token", async () => {
    const s = setup({ teams: TWO_TEAMS });
    await s.auth.signInWithBrowser({});
    assert.equal((await s.auth.chooseProject("project_NOPE")).state, "project_gone");
    s.auth.cancelBrowser();
    await new Promise((r) => setImmediate(r));
    assert.equal(s.auth.waiting(), false);
    assert.equal(s.idp.state.revoked.length, 1);
    assert.equal(s.store.entries.size, 0);
  });

  test("Choose another project keeps the same sign-in and its refresh token, under the new project's entry", async () => {
    const s = setup({ teams: TWO_TEAMS });
    await s.auth.signInWithBrowser({});
    await s.auth.chooseProject("project_A");
    const rt = s.account.refreshToken();
    const firstEntry = s.account.current().key_hash;
    const list = await s.auth.listChoices();
    assert.equal(list.ok, true);
    const out = await s.auth.chooseProject("project_Z");
    assert.equal(out.ok, true);
    assert.equal(out.account.project_id, "project_Z");
    assert.equal(s.account.refreshToken(), rt);
    assert.deepEqual([...s.store.entries.keys()], [accountMod.sessionHash(s.idp.issuer, s.idp.state.subject, "project_Z")]);
    assert.notEqual(firstEntry, out.account.key_hash);
    assert.deepEqual(s.idp.state.revoked, []);
  });
});

describe("Sign in with Scenario: what is saved, and where", () => {
  test("the keychain entry holds the refresh token and the chosen project, never the access token; account.json holds only the entry name", async () => {
    const s = setup();
    const out = await s.auth.signInWithBrowser({});
    const hash = out.account.key_hash;
    assert.deepEqual([...s.store.entries.keys()], [hash]);
    const value = JSON.parse(s.store.entries.get(hash));
    assert.deepEqual(Object.keys(value).sort(), ["client_id", "email", "issuer", "kind", "project_id", "project_name", "refresh_token", "subject", "team_name", "v"]);
    assert.equal(value.kind, "browser");
    assert.match(value.refresh_token, /^rt_/);
    assert.equal(JSON.stringify(value).includes([...s.idp.state.access][0]), false);
    assert.deepEqual(JSON.parse(s.files.files.get("account.json")), { v: 1, key_hash: hash });
  });

  test("tokens and the device code go to the redactor, and no log line holds one", async () => {
    const s = setup();
    await s.auth.signInWithBrowser({});
    const access = [...s.idp.state.access][0];
    const rt = s.account.refreshToken();
    for (const t of [access, rt]) assert.equal(s.redactor.apply(`x ${t} y`).includes(t), false);
    const device = s.idp.idp()[1].bodyText.match(/device_code=([^&]+)/)[1];
    assert.equal(s.redactor.apply(device).includes(device), false);
    for (const line of s.logs) for (const t of [access, rt, device]) assert.equal(line.includes(t), false);
  });

  test("a new start reads the sign-in back, refreshes once before the first request, and saves the rotated refresh token", async () => {
    const first = setup();
    await first.auth.signInWithBrowser({});
    const before = first.account.refreshToken();
    const again = setup({ store: first.store, files: first.files, subject: first.idp.state.subject, clientId: "mock_client" });
    // the second start's identity provider knows the first one's tokens
    again.idp.state.refresh = first.idp.state.refresh;
    const loaded = await again.account.load();
    assert.equal(loaded.kind, "browser");
    assert.equal(loaded.project_id, "project_A");
    await Promise.all([again.client.request("GET", "/models", { query: { pageSize: "1" } }), again.client.request("GET", "/models", { query: { pageSize: "1" } })]);
    const refreshes = again.idp.idp().filter((r) => /grant_type=refresh_token/.test(r.bodyText));
    assert.equal(refreshes.length, 1, "one refresh at a time");
    const saved = JSON.parse(again.store.entries.get(loaded.key_hash));
    assert.notEqual(saved.refresh_token, before);
    assert.equal(again.account.refreshToken(), saved.refresh_token);
  });

  test("a sign-in saved with another identity provider or client id reads as signed out", async () => {
    const first = setup();
    await first.auth.signInWithBrowser({});
    const other = setup({ store: first.store, files: first.files, clientId: "another_client" });
    assert.equal(await other.account.load(), null);
    assert.equal(other.account.credentials(), null);
  });

  test("a refresh token the identity provider refuses (invalid_grant) signs out here too", async () => {
    const s = setup({ accessLifeS: 30 });
    await s.auth.signInWithBrowser({});
    let ended = 0;
    s.account.onEnd(() => {
      ended += 1;
    });
    s.idp.state.refreshAnswer = { status: 400, body: { error: "invalid_grant" } };
    await assert.rejects(s.client.request("GET", "/models", { query: { pageSize: "1" } }), (e) => e.type === "NotSignedIn");
    assert.equal(ended, 1);
    assert.equal(s.account.current(), null);
    assert.equal(s.store.entries.size, 0);
    assert.equal(s.files.files.has("account.json"), false);
  });

  test("an application error on refresh (invalid_client) keeps the sign-in", async () => {
    const s = setup({ accessLifeS: 30 });
    await s.auth.signInWithBrowser({});
    s.idp.state.refreshAnswer = { status: 401, body: { error: "invalid_client" } };
    await assert.rejects(s.client.request("GET", "/models", { query: { pageSize: "1" } }), (e) => e.type === "Internal");
    assert.notEqual(s.account.current(), null);
  });
});

describe("Sign in with Scenario: requests", () => {
  test("every API request carries Bearer and the chosen project; the team listing names none", async () => {
    const s = setup();
    await s.auth.signInWithBrowser({});
    await s.client.request("GET", "/jobs", { query: { pageSize: "50" } }).catch(() => {});
    const r = s.mock.to("/v1/jobs").pop();
    assert.match(r.authorization, /^Bearer /);
    assert.equal(r.query.projectId, "project_A");
    assert.equal(r.query.pageSize, "50");
  });

  test("the paid request carries no query of its own: projectId is the only parameter added", async () => {
    const s = setup();
    await s.auth.signInWithBrowser({});
    s.mock.on("POST", /^\/v1\/generate\//, answers.jobAccepted());
    await s.client.request("POST", "/generate/custom/model_x", { body: {}, paid: paidMod.PAID_REQUEST });
    const r = s.mock.requests.filter((x) => x.method === "POST" && x.path.startsWith("/v1/generate/")).pop();
    assert.equal(r.search, "?projectId=project_A");
    await assert.rejects(s.client.request("POST", "/generate/custom/model_x", { body: {}, paid: paidMod.PAID_REQUEST, query: { dryRun: "true" } }), (e) => e.beforeSend === true);
  });

  test("a read answered 401 gets one new token and one more try; a write answered 401 is not sent again", async () => {
    const s = setup();
    await s.auth.signInWithBrowser({});
    s.idp.dropAccess();
    const res = await s.client.request("GET", "/models", { query: { pageSize: "1" } });
    assert.equal(res.status, 200);
    const reads = s.mock.to("/v1/models");
    assert.equal(reads.length, 2);
    assert.notEqual(reads[0].authorization, reads[1].authorization);
    s.idp.dropAccess();
    s.mock.on("POST", "/v1/assets", answers.unauthorized());
    await assert.rejects(s.client.request("POST", "/assets", { body: { image: "x" } }), (e) => e.type === "Unauthorized");
    assert.equal(s.mock.to("/v1/assets").length, 1);
  });

  test("no Bearer token, refresh token or device code reaches an error text", async () => {
    const s = setup();
    await s.auth.signInWithBrowser({});
    const access = [...s.idp.state.access][0];
    s.mock.on("GET", "/v1/models", () => ({ status: 400, body: { reason: `bad token ${access}` } }));
    await assert.rejects(s.client.request("GET", "/models", { query: { pageSize: "1" } }), (e) => !String(e.message).includes(access));
  });
});

describe("Sign in with Scenario: Test connection, Sign out, and keys", () => {
  test("Test connection reads the chosen project's models, then the list; a project no longer listed is project_gone", async () => {
    const s = setup();
    await s.auth.signInWithBrowser({});
    const ok = await s.auth.testConnection({});
    assert.equal(ok.ok, true);
    s.idp.state.teams = [team("team_A", "Studio", [["project_B", "Other"]])];
    const gone = await s.auth.testConnection({});
    assert.equal(gone.state, "project_gone");
    assert.equal(gone.type, "Forbidden");
  });

  test("Sign out removes the sign-in from this computer, then revokes its refresh token at Scenario", async () => {
    const s = setup();
    await s.auth.signInWithBrowser({});
    const rt = s.account.refreshToken();
    await s.auth.signOut();
    assert.equal(s.account.current(), null);
    assert.equal(s.store.entries.size, 0);
    assert.deepEqual(s.idp.state.revoked, [rt]);
  });

  test("a sign-out whose keychain removal fails keeps the sign-in and revokes nothing", async () => {
    const s = setup();
    await s.auth.signInWithBrowser({});
    s.store.fail.remove = true;
    await assert.rejects(s.auth.signOut(), (e) => e.keyKept === true);
    assert.notEqual(s.account.current(), null);
    assert.deepEqual(s.idp.state.revoked, []);
  });

  test("a key saved over a browser sign-in replaces it and revokes its refresh token; a browser sign-in replaces a key", async () => {
    const p = newKeyPair();
    const s = setup({ accounts: [{ ...p, projects: [projectRecord(p.key, { id: "project_K", name: "Key project" })] }] });
    await s.auth.signInWithBrowser({});
    const rt = s.account.refreshToken();
    const saved = await s.auth.saveAndTest(p.key, p.secret, {});
    assert.equal(saved.ok, true);
    assert.equal(s.account.current().kind, undefined);
    assert.deepEqual(s.idp.state.revoked, [rt]);
    assert.deepEqual([...s.store.entries.keys()], [accountMod.keyHash(p.key)]);
    const back = await s.auth.signInWithBrowser({});
    assert.equal(back.ok, true);
    assert.equal(s.account.current().kind, "browser");
    assert.deepEqual([...s.store.entries.keys()], [back.account.key_hash]);
    assert.equal(s.idp.state.revoked.length, 1, "a key has nothing to revoke");
  });

  test("the same person signing in again replaces the saved sign-in, whose refresh token is revoked once the new one is saved", async () => {
    const s = setup();
    await s.auth.signInWithBrowser({});
    const old = s.account.refreshToken();
    const out = await s.auth.signInWithBrowser({});
    assert.equal(out.ok, true);
    assert.deepEqual(s.idp.state.revoked, [old]);
    assert.notEqual(s.account.refreshToken(), old);
  });
});
