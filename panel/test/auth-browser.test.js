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
const { installOAuth, team, emailOf, jwt } = require("./helpers/mock-oauth.js");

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
    sleep:
      opts.sleep ||
      (async (ms) => {
        sleeps.push(ms);
      })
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
      email: emailOf("signed.in"),
      person_hash: accountMod.personHash(s.idp.issuer, s.idp.state.subject)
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

// ---- found in review: waits, races and failed saves

// An identity provider as one function, for the polls: answers(n, path) gives the answer of the nth request.
function scriptedOAuth(answer, opts = {}) {
  const calls = [];
  const sleeps = [];
  let clock = 1_700_000_000_000;
  const oauth = oauthMod.createOAuth({
    fetch: async (url, init) => {
      calls.push({ url, body: init.body });
      const a = answer(calls.length, new URL(url).pathname);
      if (a === "offline") throw new TypeError("fetch failed");
      return { status: a.status, text: async () => JSON.stringify(a.body) };
    },
    timers: { setTimeout, clearTimeout, now: () => clock },
    target: { issuer: "https://clerk.scenario.com", client_id: "mock_client", scope: "openid" },
    sleep: async (ms) => {
      sleeps.push(ms);
      if (opts.sleepMoves) clock += ms;
    }
  });
  return { oauth, calls, sleeps };
}

const DEVICE = (life) => ({ status: 200, body: { device_code: "dc_TEST", user_code: "ABCD-EFGH", verification_uri: "https://accounts.example.invalid/device", expires_in: life, interval: 5 } });
const TOKENS = () => ({ status: 200, body: { access_token: jwt({ sub: "user_TEST", exp: 1_800_000_000 }), token_type: "Bearer", expires_in: 3600, refresh_token: "rt_TESTNEW" } });
const PENDING = { status: 400, body: { error: "authorization_pending" } };

describe("Sign in with Scenario: waits and races", () => {
  test("a poll that got no answer is retried less often each time, up to the cap", async () => {
    const o = scriptedOAuth((n) => (n === 1 ? DEVICE(600) : n <= 6 ? "offline" : TOKENS()));
    const t = await o.oauth.waitForApproval(await o.oauth.startDevice(), {});
    assert.equal(t.subject, "user_TEST");
    assert.deepEqual(o.sleeps, [5000, 10000, 20000, 40000, 60000, 60000]);
  });

  test("the panel does not sleep past the code's end and sends no poll for a code that is over", async () => {
    const o = scriptedOAuth((n) => (n === 1 ? DEVICE(7) : PENDING), { sleepMoves: true });
    await assert.rejects(o.oauth.waitForApproval(await o.oauth.startDevice(), {}), (e) => e.state === "expired");
    assert.deepEqual(o.sleeps, [5000, 2000]);
    assert.equal(o.calls.length, 2, "the device request and one poll");
  });

  test("a token asked for while a refresh is being saved waits for it and gets its token, asked anew or not", async () => {
    let release;
    const gate = new Promise((r) => {
      release = r;
    });
    let refreshes = 0;
    const session = oauthMod.createSession({
      oauth: {
        refresh: async () => {
          refreshes += 1;
          return { access_token: "at_TESTNEW", refresh_token: "rt_TESTNEW", expires_at: Date.now() + 3600_000 };
        }
      },
      refresh_token: "rt_TESTOLD",
      save: () => gate
    });
    const first = session.token(false);
    await new Promise((r) => setImmediate(r)); // refreshed, and now saving
    const anew = session.token(true);
    const plain = session.token(false);
    let answered = 0;
    for (const p of [first, anew, plain]) p.then(() => (answered += 1));
    await new Promise((r) => setImmediate(r));
    assert.equal(answered, 0, "nobody has a token while the refresh is being saved");
    release();
    assert.deepEqual(await Promise.all([first, anew, plain]), ["at_TESTNEW", "at_TESTNEW", "at_TESTNEW"]);
    assert.equal(refreshes, 1);
  });

  // A client whose session gives its token when the test says so.
  function gatedClient(tokens) {
    const mock = createMockScenario();
    mock.setFallback(() => answers.ok({}));
    const waits = [];
    const session = {
      token: () =>
        new Promise((resolve) => {
          waits.push(() => resolve(tokens.length > 1 ? tokens.shift() : tokens[0]));
        }),
      invalidate() {}
    };
    const world = { mock, session, waits, creds: { session, project_id: "project_A" } };
    world.client = clientMod.createClient({ fetch: mock.fetch, credentials: () => world.creds, sleep: async () => {} });
    return world;
  }
  const tick = () => new Promise((r) => setImmediate(r));

  test("a project change or a sign-out while a request waits for its token: nothing is sent, the paid request included", async () => {
    const w = gatedClient(["at_TEST1"]);
    const paid = w.client.request("POST", "/generate/custom/model_x", { body: {}, paid: paidMod.PAID_REQUEST });
    await tick();
    w.creds = { session: w.session, project_id: "project_B" };
    w.waits.shift()();
    await assert.rejects(paid, (e) => e.type === "NotSignedIn" && e.beforeSend === true && e.accountChanged === true);
    const upload = w.client.request("POST", "/assets", { body: { image: "x" } });
    await tick();
    w.creds = null;
    w.waits.shift()();
    await assert.rejects(upload, (e) => e.type === "NotSignedIn" && e.beforeSend === true && e.accountChanged === false);
    assert.equal(w.mock.requests.length, 0);
    // the same account and project: the request leaves
    w.creds = { session: w.session, project_id: "project_A" };
    const ok = w.client.request("GET", "/models", {});
    await tick();
    w.waits.shift()();
    await ok;
    assert.equal(w.mock.requests.length, 1);
  });

  test("after a wait between two tries of a read, the session is asked again and its token is the one sent", async () => {
    const w = gatedClient(["at_TEST1", "at_TEST2"]);
    w.mock.on("GET", "/v1/models", answers.rateLimited(1), answers.ok({ models: [] }));
    const read = w.client.request("GET", "/models", {});
    await tick();
    w.waits.shift()();
    await tick();
    w.waits.shift()();
    await read;
    assert.deepEqual(w.mock.to("/v1/models").map((r) => r.authorization), ["Bearer at_TEST1", "Bearer at_TEST2"]);
  });

  test("a refresh token rotated while another project is being saved ends in that project's entry", async () => {
    const s = setup({ teams: TWO_TEAMS });
    await s.auth.signInWithBrowser({});
    await s.auth.chooseProject("project_A");
    const before = s.account.refreshToken();
    const write = s.files.writeDataAtomic;
    let rotation = null;
    s.files.writeDataAtomic = async (name, text) => {
      s.files.writeDataAtomic = write;
      rotation = s.account.session().token(true); // a rotation between the new entry and the pointer
      await new Promise((r) => setImmediate(r)); // Scenario answered; the token's write waits for its turn
      assert.notEqual(s.account.refreshToken(), before, "in memory at once");
      return write(name, text);
    };
    const out = await s.auth.chooseProject("project_Z");
    await rotation;
    assert.equal(out.ok, true);
    const now = s.account.refreshToken();
    assert.notEqual(now, before);
    assert.deepEqual([...s.store.entries.keys()], [out.account.key_hash]);
    assert.equal(JSON.parse(s.store.entries.get(out.account.key_hash)).refresh_token, now);
  });

  test("an account saved while an ended sign-in is being removed waits its turn and keeps its entry and its pointer", async () => {
    const p = newKeyPair();
    const s = setup({ accessLifeS: 30 });
    await s.auth.signInWithBrowser({});
    let ended = 0;
    s.account.onEnd(() => {
      ended += 1;
    });
    const remove = s.store.remove;
    let saving = null;
    s.store.remove = async (name) => {
      s.store.remove = remove;
      saving = s.account.save(p, { project_name: "Key project", project_id: "project_K" });
      await new Promise((r) => setImmediate(r));
      assert.equal(s.store.entries.has(accountMod.keyHash(p.key)), false, "the save has not started");
      return remove.call(s.store, name);
    };
    s.idp.state.refreshAnswer = { status: 400, body: { error: "invalid_grant" } };
    await assert.rejects(s.client.request("GET", "/models", { query: { pageSize: "1" } }), (e) => e.type === "NotSignedIn");
    await saving;
    assert.equal(ended, 1, "the sign-in that ended is told once, before the key is saved");
    assert.equal(s.account.current().key_hash, accountMod.keyHash(p.key));
    assert.deepEqual([...s.store.entries.keys()], [accountMod.keyHash(p.key)]);
    assert.deepEqual(JSON.parse(s.files.files.get("account.json")), { v: 1, key_hash: accountMod.keyHash(p.key) });
  });

  test("Cancel while the only project is being saved cancels nothing: the sign-in is saved and says so", async () => {
    const s = setup();
    const set = s.store.set;
    const answers2 = [];
    s.store.set = async (name, text) => {
      answers2.push(s.auth.cancelBrowser());
      return set.call(s.store, name, text);
    };
    let saving = 0;
    const out = await s.auth.signInWithBrowser({ onSaving: () => (saving += 1) });
    assert.equal(out.ok, true);
    assert.deepEqual(answers2, [false]);
    assert.equal(saving, 1);
    assert.equal(s.account.current().kind, "browser");
    assert.deepEqual(s.idp.state.revoked, []);
    assert.equal(s.auth.cancelBrowser(), true, "nothing is being saved any more");
  });

  test("the only project's save fails: nothing is saved and the new refresh token is revoked", async () => {
    const s = setup();
    s.store.fail.set = true;
    const out = await s.auth.signInWithBrowser({});
    assert.equal(out.state, "storage_failed");
    assert.equal(s.account.current(), null);
    assert.equal(s.idp.state.revoked.length, 1);
    assert.equal(s.auth.waiting(), false);
  });

  test("a chosen project's save fails: the sign-in still waits for a project, and choosing again saves it", async () => {
    const s = setup({ teams: TWO_TEAMS });
    await s.auth.signInWithBrowser({});
    s.store.fail.set = true;
    assert.equal((await s.auth.chooseProject("project_A")).state, "storage_failed");
    assert.equal(s.auth.waiting(), true);
    assert.deepEqual(s.idp.state.revoked, []);
    s.store.fail.set = false;
    assert.equal((await s.auth.chooseProject("project_A")).ok, true);
  });
});

// ---- found in the second review

describe("Sign in with Scenario: second review", () => {
  test("a refresh answer that names no new refresh token keeps the one in use; a sign-in's own answer must carry one", async () => {
    const noRefresh = () => {
      const t = TOKENS();
      delete t.body.refresh_token;
      return t;
    };
    const o = scriptedOAuth((n) => (n === 1 ? noRefresh() : n === 2 ? DEVICE(600) : noRefresh()));
    const t = await o.oauth.refresh("rt_TESTKEPT");
    assert.equal(t.refresh_token, "rt_TESTKEPT");
    assert.equal(t.subject, "user_TEST");
    await assert.rejects(o.oauth.waitForApproval(await o.oauth.startDevice(), {}), (e) => e.state === "failed");
  });

  test("an error text that is not written like a code is not repeated in the message; a code is", async () => {
    const odd = scriptedOAuth(() => ({ status: 400, body: { error: "Token rt_TESTLEAK was <b>refused</b>" } }));
    await assert.rejects(odd.oauth.startDevice(), (e) => e.state === "failed" && !/rt_TESTLEAK|refused</.test(e.message) && /HTTP 400/.test(e.message));
    await assert.rejects(odd.oauth.refresh("rt_TESTOLD"), (e) => e.state === "failed" && !/rt_TESTLEAK/.test(e.message));
    const code = scriptedOAuth(() => ({ status: 401, body: { error: "invalid_client" } }));
    await assert.rejects(code.oauth.startDevice(), (e) => /HTTP 401, invalid_client/.test(e.message));
  });

  test("the sign-in is saved with the tokens of the session that read the teams, a renewal during that read included", async () => {
    const s = setup();
    let first = true;
    s.mock.on("GET", "/v1/teams", (r) => {
      if (first) {
        first = false;
        return answers.unauthorized();
      }
      return answers.ok({ teams: s.idp.state.teams });
    });
    const out = await s.auth.signInWithBrowser({});
    assert.equal(out.ok, true);
    const teams = s.mock.to("/v1/teams");
    assert.equal(teams.length, 2);
    await s.client.request("GET", "/models", { query: { pageSize: "1" } });
    assert.equal(s.mock.to("/v1/models").pop().authorization, teams[1].authorization);
    assert.equal(s.idp.idp().filter((r) => /grant_type=refresh_token/.test(r.bodyText)).length, 1);
  });

  test("Scenario's API refusing a token just renewed is not a sign-in that ended: the account stays, and says it was refused", async () => {
    const s = setup();
    await s.auth.signInWithBrowser({});
    s.mock.on("GET", "/v1/models", answers.unauthorized());
    const out = await s.auth.testConnection({});
    assert.equal(out.state, "browser_refused");
    assert.equal(out.type, "Unauthorized");
    assert.notEqual(s.account.current(), null);
  });

  test("a refresh token that arrives after its sign-in was signed out is saved nowhere and revoked", async () => {
    const mock = createMockScenario();
    const idp = installOAuth(mock, { accessLifeS: 30 });
    // the next refresh's answer waits until the test lets it go
    let release;
    const gate = new Promise((r) => {
      release = r;
    });
    let hold = false;
    const s0 = { store: fakeStore(), files: fakeFiles(), redactor: createRedactor() };
    const fetch = async (url, init) => {
      const res = await mock.fetch(url, init);
      if (hold && /grant_type=refresh_token/.test(String(init.body))) {
        hold = false;
        await gate;
      }
      return res;
    };
    const oauth = oauthMod.createOAuth({ fetch, timers: { setTimeout, clearTimeout, now: Date.now }, redactor: s0.redactor, target: idp.target, sleep: async () => {} });
    const account = accountMod.createAccount({ ...s0, oauth, makeSession: (x) => oauthMod.createSession({ oauth, refresh_token: x.refresh_token, access_token: x.access_token, expires_at: x.expires_at, save: x.save, onEnd: x.onEnd }) });
    const client = clientMod.createClient({ fetch, redactor: s0.redactor, credentials: () => account.credentials(), sleep: async () => {} });
    const auth = authMod.createAuth({ client, account, redactor: s0.redactor, oauth });
    await auth.signInWithBrowser({});
    const old = account.refreshToken();
    hold = true;
    const read = client.request("GET", "/models", { query: { pageSize: "1" } });
    await new Promise((r) => setImmediate(r));
    await auth.signOut();
    release();
    await assert.rejects(read, (e) => e.type === "NotSignedIn" && e.beforeSend === true);
    await new Promise((r) => setImmediate(r));
    const rotated = [...idp.state.refresh.keys()].filter((t) => t !== old).pop();
    assert.deepEqual(idp.state.revoked, [old, rotated]);
    assert.equal(s0.store.entries.size, 0);
    assert.equal(s0.redactor.apply(rotated).includes(rotated), false);
  });

  test("Scenario ending the sign-in while its other project is being saved leaves the panel signed out, nothing written", async () => {
    const s = setup({ teams: TWO_TEAMS });
    await s.auth.signInWithBrowser({});
    await s.auth.chooseProject("project_A");
    const write = s.files.writeDataAtomic;
    let refused = null;
    s.files.writeDataAtomic = async (name, text) => {
      s.files.writeDataAtomic = write;
      s.idp.state.refreshAnswer = { status: 400, body: { error: "invalid_grant" } };
      refused = s.account.session().token(true).catch((e) => e);
      await new Promise((r) => setImmediate(r));
      return write(name, text);
    };
    await s.auth.chooseProject("project_Z");
    assert.equal((await refused).type, "NotSignedIn");
    // the end of the sign-in took its turn after the project was saved, and removed what that save wrote
    assert.equal(s.account.current(), null);
    assert.equal(s.account.credentials(), null);
    assert.equal(s.store.entries.size, 0);
    assert.equal(s.files.files.has("account.json"), false);
  });

  test("a sign-out asked while a name is refreshed runs after it and leaves nothing", async () => {
    const s = setup();
    await s.auth.signInWithBrowser({});
    const set = s.store.set;
    let out = null;
    s.store.set = async (name, text) => {
      s.store.set = set;
      out = s.account.remove();
      assert.equal(s.account.credentials(), null, "no credential from the sign-out's call on");
      await new Promise((r) => setImmediate(r));
      return set.call(s.store, name, text);
    };
    await s.account.update({ project_name: "Renamed", team_name: "Studio" });
    await out;
    assert.equal(s.account.current(), null);
    assert.equal(s.account.credentials(), null);
    assert.equal(s.store.entries.size, 0);
    assert.equal(s.files.files.has("account.json"), false);
  });
});

// ---- another project of the same sign-in is not another account

describe("Sign in with Scenario: jobs keep their own project", () => {
  test("the person is the same in every project of the sign-in, and differs from the project's entry name", async () => {
    const s = setup({ teams: TWO_TEAMS });
    await s.auth.signInWithBrowser({});
    const a = (await s.auth.chooseProject("project_A")).account;
    const z = (await s.auth.chooseProject("project_Z")).account;
    assert.equal(a.person_hash, z.person_hash);
    assert.notEqual(a.key_hash, z.key_hash);
    assert.match(a.person_hash, /^[0-9a-f]{64}$/);
    assert.notEqual(a.person_hash, a.key_hash);
  });

  test("a read about a job names the job's own project, whichever project is chosen; nothing paid or priced can", async () => {
    const jobsApi = require("../core/scenario/jobs-api.js");
    const s = setup({ teams: TWO_TEAMS });
    await s.auth.signInWithBrowser({});
    await s.auth.chooseProject("project_Z");
    s.mock.on("GET", "/v1/jobs/job_TEST0001", answers.job("job_TEST0001", "queued"));
    const row = { scenario_project: "project_A" };
    await jobsApi.getJob(jobsApi.forRow(s.client, row), "job_TEST0001");
    assert.equal(s.mock.to("/v1/jobs/").pop().query.projectId, "project_A");
    await jobsApi.getJob(jobsApi.forRow(s.client, { scenario_project: null }), "job_TEST0001");
    assert.equal(s.mock.to("/v1/jobs/").pop().query.projectId, "project_Z");
    const before = s.mock.requests.length;
    await assert.rejects(s.client.request("POST", "/generate/custom/model_x", { body: {}, paid: paidMod.PAID_REQUEST, project: "project_A" }), (e) => e.beforeSend === true);
    await assert.rejects(s.client.request("POST", "/assets", { body: { image: "x" }, project: "project_A" }), (e) => e.beforeSend === true);
    await assert.rejects(s.client.request("GET", "/jobs/job_TEST0001", { project: "a b&c=d" }), (e) => e.beforeSend === true);
    await assert.rejects(s.client.request("GET", "/jobs/job_TEST0001", { project: 7 }), (e) => e.beforeSend === true);
    assert.equal(s.mock.requests.length, before);
    // any id the sign-in keeps for a project is one a job read can name, percent-encoded
    await jobsApi.getJob(jobsApi.forRow(s.client, { scenario_project: "project.eu&x=1" }), "job_TEST0001").catch(() => {});
    const sent = s.mock.to("/v1/jobs/").pop();
    assert.equal(sent.query.projectId, "project.eu&x=1");
    assert.equal(sent.search, "?projectId=project.eu%26x%3D1");
  });
});

// ---- from the review threads of the pull request

describe("Sign in with Scenario: review threads", () => {
  test("a refresh that ends while Sign out removes the entry is not written back, and its token is the one revoked", async () => {
    const s = setup();
    await s.auth.signInWithBrowser({});
    const old = s.account.refreshToken();
    const session = s.account.session();
    const remove = s.store.remove;
    let rotation = null;
    s.store.remove = async (name) => {
      s.store.remove = remove;
      rotation = session.token(true);
      await new Promise((r) => setImmediate(r));
      return remove.call(s.store, name);
    };
    await s.auth.signOut();
    await rotation;
    const latest = session.refreshToken();
    assert.notEqual(latest, old);
    assert.equal(s.store.entries.size, 0, "the rotated token was not written after the removal");
    assert.ok(s.idp.state.revoked.includes(latest), "the token that works is the one Scenario is asked to end");
  });

  test("a sign-out that fails while a refresh ends keeps the sign-in, with the rotated token in its entry", async () => {
    const s = setup();
    await s.auth.signInWithBrowser({});
    const session = s.account.session();
    let rotation = null;
    s.store.remove = async () => {
      rotation = session.token(true);
      await new Promise((r) => setImmediate(r));
      throw new Error("store remove failed");
    };
    await assert.rejects(s.auth.signOut(), (e) => e.keyKept === true);
    await rotation;
    const c = s.account.current();
    assert.notEqual(c, null);
    assert.equal(JSON.parse(s.store.entries.get(c.key_hash)).refresh_token, session.refreshToken());
    assert.deepEqual(s.idp.state.revoked, []);
  });

  test("a name refreshed while the refresh token is rotated keeps the rotated token in the entry", async () => {
    const s = setup();
    await s.auth.signInWithBrowser({});
    const before = s.account.refreshToken();
    const set = s.store.set;
    let rotation = null;
    s.store.set = async (name, text) => {
      s.store.set = set;
      rotation = s.account.session().token(true);
      await new Promise((r) => setImmediate(r));
      return set.call(s.store, name, text); // the name's write, with the token of before
    };
    const c = await s.account.update({ project_name: "Renamed", team_name: "Studio" });
    await rotation;
    const saved = JSON.parse(s.store.entries.get(c.key_hash));
    assert.equal(saved.project_name, "Renamed");
    assert.notEqual(saved.refresh_token, before);
    assert.equal(saved.refresh_token, s.account.refreshToken());
  });

  test("a key saved over a sign-in whose token was rotated during the save revokes the rotated token", async () => {
    const p = newKeyPair();
    const s = setup({ accounts: [{ ...p, projects: [projectRecord(p.key, { id: "project_K", name: "Key project" })] }] });
    await s.auth.signInWithBrowser({});
    const session = s.account.session();
    const old = session.refreshToken();
    const set = s.store.set;
    let rotation = null;
    s.store.set = async (name, text) => {
      s.store.set = set;
      rotation = session.token(true);
      await new Promise((r) => setImmediate(r));
      return set.call(s.store, name, text);
    };
    assert.equal((await s.auth.saveAndTest(p.key, p.secret, {})).ok, true);
    await rotation;
    const latest = session.refreshToken();
    assert.notEqual(latest, old);
    assert.ok(s.idp.state.revoked.includes(latest));
    assert.deepEqual([...s.store.entries.keys()], [accountMod.keyHash(p.key)]);
  });

  test("a list of teams that cannot be read is a failed read, not an account without a project; an empty list is", async () => {
    let s = setup();
    s.mock.on("GET", "/v1/teams", answers.notJson(200, '{"teams":[{"id":"team_A"'));
    let out = await s.auth.signInWithBrowser({});
    assert.equal(out.state, "browser_failed");
    assert.equal(s.account.current(), null);
    s = setup();
    s.mock.on("GET", "/v1/teams", answers.ok({ teams: [] }));
    out = await s.auth.signInWithBrowser({});
    assert.equal(out.state, "no_project");
  });

  test("Cancel ends the wait between two polls, so a new sign-in starts at once", async () => {
    let waits = 0;
    const s = setup({ approveAfter: 100, sleep: () => new Promise(() => (waits += 1)) }); // a wait that never ends by itself
    const first = s.auth.signInWithBrowser({});
    await new Promise((r) => setImmediate(r));
    assert.equal(waits, 1);
    s.auth.cancelBrowser();
    assert.deepEqual(await first, { ok: false, state: "cancelled", type: null, scenario_message: null });
    const codes = [];
    const second = s.auth.signInWithBrowser({ onCode: (c) => codes.push(c.user_code) });
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(codes, ["ABCD-EFGH"], "not refused as already running");
    s.auth.cancelBrowser();
    await second;
  });

  test("the code's life counts from before the device request, not from its answer", async () => {
    let clock = 1_700_000_000_000;
    const oauth = oauthMod.createOAuth({
      fetch: async () => {
        clock += 20_000; // the answer takes 20 s
        return { status: 200, text: async () => JSON.stringify(DEVICE(600).body) };
      },
      timers: { setTimeout, clearTimeout, now: () => clock },
      target: { issuer: "https://clerk.scenario.com", client_id: "mock_client", scope: "openid" }
    });
    const device = await oauth.startDevice();
    assert.equal(device.expires_at, 1_700_000_000_000 + 600_000);
  });

  test("a refusal of a token the session already replaced does not throw the newer token away", async () => {
    let refreshes = 0;
    const session = oauthMod.createSession({
      oauth: {
        refresh: async () => {
          refreshes += 1;
          return { access_token: "at_TEST" + refreshes, refresh_token: "rt_TEST" + refreshes, expires_at: Date.now() + 3600_000 };
        }
      },
      refresh_token: "rt_TEST0",
      access_token: "at_TEST0",
      expires_at: Date.now() + 3600_000,
      save: async () => {}
    });
    assert.equal(await session.token(true, "at_TEST0"), "at_TEST1"); // the first 401 for at_TEST0
    assert.equal(await session.token(true, "at_TEST0"), "at_TEST1", "a later 401 for the same old token reuses the new one");
    session.invalidate("at_TEST0");
    assert.equal(await session.token(false), "at_TEST1");
    assert.equal(refreshes, 1);
    session.invalidate("at_TEST1");
    assert.equal(await session.token(false), "at_TEST2");
    assert.equal(await session.token(true), "at_TEST3", "asked anew with no token named");
  });
});
