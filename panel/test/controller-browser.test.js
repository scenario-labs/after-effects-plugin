"use strict";
// Sign in with Scenario through the controller (core/controller.js): what the
// panel shows while the code is on screen and while a project is chosen, what
// it tells the bridge and writes in diagnostics, the requests of a signed-in
// panel, Sign out, and a sign-in the identity provider ended. Fakes only.

const test = require("node:test");
const assert = require("node:assert/strict");
const { createWorld, DRY, answers } = require("./helpers/fakes-controller.js");
const models = require("../core/models.js");
const { team, emailOf } = require("./helpers/mock-oauth.js");
const { T } = require("../core/texts.js");

const TWO = [team("team_A", "Studio", [["project_A", "Fall campaign"], ["project_B", "Spring"]])];

async function signedOutWorld(oauth = {}) {
  const w = createWorld({ signedIn: false, oauth });
  await w.start();
  return w;
}

test("Sign in with Scenario: the code is shown and the page opened, then the one project is used and the panel is signed in", async () => {
  const w = await signedOutWorld();
  const phases = [];
  w.ctl.onChange(() => {
    const b = w.ctl.view().account.browser;
    const last = phases[phases.length - 1];
    const now = b ? b.phase + (b.code ? ":" + b.code : "") : "none";
    if (now !== last) phases.push(now);
  });
  const out = await w.ctl.signInWithBrowser();
  await w.settle();
  assert.equal(out.ok, true);
  assert.deepEqual(phases.slice(0, 3), ["starting", "code:ABCD-EFGH", "reading"]);
  assert.equal(phases[phases.length - 1], "none");
  assert.deepEqual(w.pages, ["https://accounts.example.invalid/device?user_code=ABCD-EFGH"]);
  const v = w.ctl.view();
  assert.equal(v.account.signed_in, true);
  assert.equal(v.account.kind, "browser");
  assert.equal(v.account.browser, null);
  assert.equal(v.header.title, "Scenario · Fall campaign");
  assert.equal(v.account.project_line, "Project: Studio / Fall campaign");
  assert.equal(v.account.signed_in_as, "Signed in as " + emailOf("signed.in"));
  assert.equal(v.account.stored, T.stored_keychain_browser);
  assert.equal(v.account.outcome.text, T.connected);
});

test("the code screen's lines, Copy code and Open the page again", async () => {
  const w = await signedOutWorld({ approveAfter: 1 });
  let seen = null;
  w.ctl.onChange(() => {
    const b = w.ctl.view().account.browser;
    if (b && b.phase === "code" && !seen) {
      seen = b;
      w.ctl.copySignInCode();
      w.ctl.openSignInPage();
    }
  });
  await w.ctl.signInWithBrowser();
  assert.equal(seen.line, T.browser_code_wait);
  assert.equal(seen.code, "ABCD-EFGH");
  assert.equal(seen.can_cancel, true);
  assert.deepEqual(w.copied, ["ABCD-EFGH"]);
  assert.equal(w.pages.length, 2);
});

test("several projects: the chooser lists them, nothing is signed in until one is chosen, and the choice is used", async () => {
  const w = await signedOutWorld({ teams: TWO });
  await w.ctl.signInWithBrowser();
  let v = w.ctl.view();
  assert.equal(v.account.signed_in, false);
  assert.equal(v.account.browser.phase, "choose");
  assert.equal(v.account.browser.line, T.browser_choose_note);
  assert.deepEqual(v.account.browser.teams, [{ name: "Studio", none: null, projects: [{ id: "project_A", name: "Fall campaign", current: false }, { id: "project_B", name: "Spring", current: false }] }]);
  await w.ctl.chooseProject("project_B");
  await w.settle();
  v = w.ctl.view();
  assert.equal(v.account.signed_in, true);
  assert.equal(v.account.project_name, "Spring");
  assert.equal(v.account.browser, null);
});

test("Cancel in the chooser signs nothing in and revokes the new refresh token", async () => {
  const w = await signedOutWorld({ teams: TWO });
  await w.ctl.signInWithBrowser();
  w.ctl.cancelBrowser();
  await w.settle();
  const v = w.ctl.view();
  assert.equal(v.account.signed_in, false);
  assert.equal(v.account.browser, null);
  assert.equal(w.idp.state.revoked.length, 1);
  assert.equal(w.store.entries.size, 0);
});

test("Choose another project opens the chooser on the saved sign-in's projects, the current one marked", async () => {
  const w = await signedOutWorld({ teams: TWO });
  await w.ctl.signInWithBrowser();
  await w.ctl.chooseProject("project_A");
  await w.ctl.chooseAnotherProject();
  const b = w.ctl.view().account.browser;
  assert.equal(b.phase, "choose");
  assert.deepEqual(b.teams[0].projects.map((p) => p.current), [true, false]);
  await w.ctl.chooseProject("project_B");
  await w.settle();
  assert.equal(w.ctl.view().account.project_name, "Spring");
});

test("the bridge is told signed_in and the project's name only; diagnostics name the kind of sign-in and no email or token", async () => {
  const w = await signedOutWorld();
  await w.ctl.signInWithBrowser();
  await w.settle();
  const last = w.host.calls("panel_state").pop();
  assert.equal(last.args.signed_in, true);
  assert.equal(last.args.project_name, "Fall campaign");
  const sent = JSON.stringify(w.host.calls("panel_state"));
  const d = w.ctl.diagnostics();
  for (const secret of [emailOf("signed.in"), ...w.idp.state.access, ...w.idp.state.refresh.keys(), w.idp.state.subject]) {
    assert.equal(sent.includes(secret), false);
    assert.equal(d.includes(secret), false);
  }
  assert.match(d, /Signed in: yes, with Scenario in the browser \(stored in: keychain\)/);
  for (const line of w.logs) for (const t of [...w.idp.state.access, ...w.idp.state.refresh.keys()]) assert.equal(line.includes(t), false);
});

test("a signed-in panel's price check carries Bearer and the chosen project", async () => {
  const w = await signedOutWorld();
  await w.ctl.signInWithBrowser();
  w.started = true;
  await w.quoted();
  const checks = w.priceChecks();
  assert.ok(checks.length >= 1);
  for (const r of checks) {
    assert.match(r.authorization, /^Bearer /);
    assert.equal(r.query.projectId, "project_A");
    assert.equal(r.search, DRY + "&projectId=project_A");
  }
});

test("Sign out revokes the sign-in and the panel reads signed out", async () => {
  const w = await signedOutWorld();
  await w.ctl.signInWithBrowser();
  const rt = JSON.parse([...w.store.entries.values()][0]).refresh_token;
  await w.ctl.signOut();
  await w.settle();
  assert.equal(w.ctl.view().account.signed_in, false);
  assert.deepEqual(w.idp.state.revoked, [rt]);
});

test("a sign-in the identity provider ended reads signed out with its own words", async () => {
  const w = await signedOutWorld({ accessLifeS: 30 });
  await w.ctl.signInWithBrowser();
  w.idp.state.refreshAnswer = { status: 400, body: { error: "invalid_grant" } };
  await w.ctl.testConnection();
  await w.settle();
  const v = w.ctl.view();
  assert.equal(v.account.signed_in, false);
  assert.equal(v.account.outcome.text, T.state.session_ended);
  assert.equal(w.store.entries.size, 0);
});

test("a declined sign-in says so and leaves the panel signed out", async () => {
  const w = await signedOutWorld({ outcome: "deny" });
  await w.ctl.signInWithBrowser();
  const v = w.ctl.view();
  assert.equal(v.account.signed_in, false);
  assert.equal(v.account.browser, null);
  assert.equal(v.account.outcome.text, T.state.browser_denied);
});

// ---- found in review

test("a chosen project that cannot be saved: the list stays with what went wrong, and choosing again signs in", async () => {
  const w = await signedOutWorld({ teams: TWO });
  await w.ctl.signInWithBrowser();
  w.store.fail.set = true;
  await w.ctl.chooseProject("project_A");
  let v = w.ctl.view();
  assert.equal(v.account.signed_in, false);
  assert.equal(v.account.browser.phase, "choose");
  assert.equal(v.account.browser.error, T.state.storage_failed);
  assert.equal(v.account.browser.can_cancel, true);
  assert.equal(w.idp.state.revoked.length, 0);
  w.store.fail.set = false;
  await w.ctl.chooseProject("project_A");
  await w.settle();
  v = w.ctl.view();
  assert.equal(v.account.signed_in, true);
  assert.equal(v.account.browser, null);
});

test("Cancel while the only project is being saved changes nothing: the screen stays, then the panel is signed in", async () => {
  const w = await signedOutWorld();
  const set = w.store.set;
  const during = [];
  w.store.set = async (name, text) => {
    const b = w.ctl.view().account.browser;
    during.push([b.phase, b.line, b.can_cancel]);
    w.ctl.cancelBrowser();
    during.push(w.ctl.view().account.browser !== null);
    return set.call(w.store, name, text);
  };
  const out = await w.ctl.signInWithBrowser();
  await w.settle();
  assert.equal(out.ok, true);
  assert.deepEqual(during, [["reading", T.browser_saving, false], true]);
  const v = w.ctl.view();
  assert.equal(v.account.signed_in, true);
  assert.equal(v.account.outcome.text, T.connected);
  assert.deepEqual(w.idp.state.revoked, []);
});

test("the model list's prices are dropped when the project changes", async () => {
  const w = await signedOutWorld({ teams: TWO });
  await w.ctl.signInWithBrowser();
  await w.ctl.chooseProject("project_A");
  w.started = true;
  await w.quoted();
  await w.ctl.priceRows();
  const priced = (v) => v.form.models.filter((m) => m.price !== T.price_after_prompt).length;
  assert.equal(priced(w.ctl.view()), models.list("image").length);
  await w.ctl.chooseAnotherProject();
  await w.ctl.chooseProject("project_B");
  assert.equal(priced(w.ctl.view()), 0);
  await w.settle(600);
  await w.ctl.priceRows();
  const last = w.priceChecks().pop();
  assert.equal(last.query.projectId, "project_B");
});

test("a store that is a file: a sign-out that cannot remove the account says so without naming the keychain", async () => {
  const w = createWorld({ storeKind: "file" });
  await w.start();
  w.store.fail.remove = true;
  await w.ctl.signOut();
  const v = w.ctl.view();
  assert.equal(v.account.signed_in, true);
  assert.equal(v.account.outcome.text, T.state.kept_file);
  assert.doesNotMatch(T.state.kept_file, /keychain/i);
});

test("a sign-out while the paid request waits for its token, its revocation lost: nothing is paid, and the click says not sent", async () => {
  const w = await signedOutWorld({ accessLifeS: 30 }); // a token this short is renewed before every request
  await w.ctl.signInWithBrowser();
  w.started = true;
  await w.quoted();
  assert.equal(w.ctl.view().button.enabled, true);
  // the next renewal waits until the test lets it go
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  let waiting = false;
  const real = w.mock.fetch;
  w.mock.fetch = async (url, init) => {
    if (!waiting && /\/oauth\/token$/.test(url) && /grant_type=refresh_token/.test(String(init.body))) {
      waiting = true;
      await gate;
    }
    return real(url, init);
  };
  // Scenario never hears the sign-out's revocation, so the renewal that waits still gets a token: only the
  // account check after the wait keeps the request here.
  w.mock.on("POST", "/oauth/token/revoke", answers.offline());
  const click = w.ctl.generate();
  for (let i = 0; i < 20 && !waiting; i++) await w.flush();
  assert.equal(waiting, true, "the paid request waits for its token");
  await w.ctl.signOut();
  release();
  await click;
  await w.settle();
  assert.equal(w.paid().length, 0);
  assert.equal(w.ctl.view().account.signed_in, false);
  const row = w.disk().pop();
  assert.equal(row.state, "not_sent");
  assert.equal(row.error, T.not_sent_signed_out);
});

// ---- found in the second review

test("the saved sign-in's team read is not sent after a sign-out during its wait for a token", async () => {
  const w = await signedOutWorld({ teams: TWO, accessLifeS: 30 });
  await w.ctl.signInWithBrowser();
  await w.ctl.chooseProject("project_A");
  await w.settle();
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  let waiting = false;
  const real = w.mock.fetch;
  w.mock.fetch = async (url, init) => {
    if (!waiting && /\/oauth\/token$/.test(url) && /grant_type=refresh_token/.test(String(init.body))) {
      waiting = true;
      await gate;
    }
    return real(url, init);
  };
  w.mock.on("POST", "/oauth/token/revoke", answers.offline());
  const before = w.mock.to("/v1/teams").length;
  const list = w.ctl.chooseAnotherProject();
  for (let i = 0; i < 20 && !waiting; i++) await w.flush();
  assert.equal(waiting, true);
  await w.ctl.signOut();
  release();
  await list;
  await w.settle();
  assert.equal(w.mock.to("/v1/teams").length, before);
  assert.equal(w.ctl.view().account.signed_in, false);
});

test("Sign out while a project of the saved sign-in is being saved does nothing: the project is saved", async () => {
  const w = await signedOutWorld({ teams: TWO });
  await w.ctl.signInWithBrowser();
  await w.ctl.chooseProject("project_A");
  await w.ctl.chooseAnotherProject();
  const set = w.store.set;
  w.store.set = async (name, text) => {
    w.store.set = set;
    await w.ctl.signOut();
    return set.call(w.store, name, text);
  };
  await w.ctl.chooseProject("project_B");
  await w.settle();
  const v = w.ctl.view();
  assert.equal(v.account.signed_in, true);
  assert.equal(v.account.project_name, "Spring");
  assert.equal(w.store.entries.size, 1);
  assert.deepEqual(w.idp.state.revoked, []);
});

test("a price check Scenario refuses for a browser sign-in speaks of the sign-in, not of a key", async () => {
  const w = await signedOutWorld();
  await w.ctl.signInWithBrowser();
  w.scen.prices.push(answers.unauthorized());
  w.started = true;
  const v = await w.quoted();
  assert.equal(v.price_error.text, "The price check failed: " + T.state.browser_refused + " " + T.browser_refused_next);
  assert.equal(v.price_error.retry, null);
  assert.doesNotMatch(v.price_error.text, /key/i);
});

// ---- choosing another project is not a sign-out

test("a job paid in the first project is still followed after another project is chosen, read in its own project, and lands by itself", async () => {
  const w = await signedOutWorld({ teams: TWO });
  await w.ctl.signInWithBrowser();
  await w.ctl.chooseProject("project_A");
  w.started = true;
  await w.quoted();
  w.scen.jobs.push((r, id) => answers.job(id, "queued"));
  await w.ctl.generate();
  await w.settle();
  assert.equal(w.paid().length, 1);
  assert.equal(w.paid()[0].search, "?projectId=project_A");
  let row = w.disk()[0];
  assert.equal(row.state, "queued");
  assert.equal(row.scenario_project, "project_A");
  assert.match(row.person_hash, /^[0-9a-f]{64}$/);
  // another project of the same sign-in
  await w.ctl.chooseAnotherProject();
  await w.ctl.chooseProject("project_B");
  await w.settle();
  assert.equal(w.ctl.view().account.project_name, "Spring");
  row = w.disk()[0];
  assert.equal(row.signed_out_at, undefined, "not marked as having lived through a sign-out");
  assert.equal(w.rows()[0].note, null, "followed: no note about another key or account");
  // the job goes on in its own project and lands without a click on Place
  w.scen.jobs.length = 0;
  w.scen.jobs.push((r, id) => answers.job(id, "success"));
  const from = w.mock.requests.length;
  await w.settle(10000);
  await w.settle(10000);
  const later = w.mock.requests.slice(from).filter((r) => /^\/v1\/(jobs|assets)\//.test(r.path));
  assert.ok(later.length >= 2, "the job and its result were read");
  for (const r of later) assert.equal(r.query.projectId, "project_A", r.path);
  assert.equal(w.disk()[0].state, "applied");
  assert.equal(w.host.calls("place").length, 1);
  // what is priced next goes to the project now chosen
  await w.quoted("another prompt, TESTPROMPT0002");
  assert.equal(w.priceChecks().pop().query.projectId, "project_B");
});

test("a job of another Scenario account, or of this account while signed out, says so in words for an account", async () => {
  const w = await signedOutWorld({ teams: TWO });
  await w.ctl.signInWithBrowser();
  await w.ctl.chooseProject("project_A");
  w.started = true;
  await w.quoted();
  w.scen.jobs.push((r, id) => answers.job(id, "queued"));
  await w.ctl.generate();
  await w.settle();
  await w.ctl.signOut();
  await w.settle();
  assert.equal(w.rows()[0].note, T.job_not_followed_signed_out_browser);
  // the saved key of the fake API signs in: another account altogether
  const { KEY, SECRET } = require("./helpers/fakes-controller.js");
  assert.equal((await w.ctl.saveAndTest(KEY, SECRET)).ok, true);
  await w.settle();
  assert.equal(w.rows()[0].note, T.job_not_followed_other_account);
});

test("a reference waiting for its second click is not sent once another project is chosen", async () => {
  const w = await signedOutWorld({ teams: TWO });
  await w.ctl.signInWithBrowser();
  await w.ctl.chooseProject("project_A");
  w.started = true;
  await w.quoted();
  await w.ctl.setReference(true);
  await w.settle();
  await w.ctl.generate(); // uploads the reference to project A, then prices
  await w.settle(600);
  assert.equal(w.uploads().length, 1);
  await w.ctl.chooseAnotherProject();
  await w.ctl.chooseProject("project_B");
  await w.settle();
  const row = w.disk()[0];
  assert.equal(row.state, "not_sent");
  assert.equal(row.error, T.not_sent_project_changed);
  assert.equal(w.paid().length, 0);
});

// ---- from the review threads of the pull request

test("a price that comes back after a sign-out that failed leaves no placeholder on its row", async () => {
  const w = createWorld();
  await w.quoted();
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  let waiting = false;
  const real = w.mock.fetch;
  w.mock.fetch = async (url, init) => {
    if (!waiting && /dryRun=true/.test(url)) {
      waiting = true;
      await gate;
    }
    return real(url, init);
  };
  const pricing = w.ctl.priceRows();
  for (let i = 0; i < 20 && !waiting; i++) await w.flush();
  assert.equal(waiting, true);
  assert.ok(w.ctl.view().form.models.some((m) => m.price === "…"), "a row waits for its price");
  w.store.fail.remove = true;
  await w.ctl.signOut();
  assert.equal(w.ctl.view().account.signed_in, true, "the sign-out failed: still signed in");
  release();
  await pricing;
  await w.settle();
  assert.equal(w.ctl.view().form.models.filter((m) => m.price === "…").length, 0);
});

test("a job a price check created is recorded in the project the check was sent to, not the one chosen since", async () => {
  const w = await signedOutWorld({ teams: TWO });
  await w.ctl.signInWithBrowser();
  await w.ctl.chooseProject("project_A");
  w.started = true;
  // the price check answers with a job, and the answer waits until another project is chosen
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  let waiting = false;
  const real = w.mock.fetch;
  w.mock.fetch = async (url, init) => {
    const res = await real(url, init);
    if (!waiting && /dryRun=true/.test(url)) {
      waiting = true;
      await gate;
    }
    return res;
  };
  w.scen.prices.push(answers.ok({ creativeUnitsCost: 12, job: { jobId: "job_TESTMISTAKE1" } }));
  w.ctl.setPrompt("a lighthouse at dusk, TESTPROMPT0003");
  await w.clock.advance(600);
  for (let i = 0; i < 20 && !waiting; i++) await w.flush();
  assert.equal(waiting, true);
  await w.ctl.chooseAnotherProject();
  await w.ctl.chooseProject("project_B");
  release();
  await w.settle();
  const row = w.disk().find((r) => r.from_price_check);
  assert.ok(row, "the job is kept as a row");
  assert.equal(row.job_id, "job_TESTMISTAKE1");
  assert.equal(row.scenario_project, "project_A");
  assert.notEqual(row.key_hash, [...w.store.entries.keys()][0], "not the entry of the project chosen since");
});

test("a dropped price takes away its own placeholder only, not the one of a newer request for the same row", async () => {
  const w = await signedOutWorld({ teams: TWO });
  await w.ctl.signInWithBrowser();
  await w.ctl.chooseProject("project_A");
  w.started = true;
  await w.quoted();
  // each row price waits for its own gate
  const gates = [];
  const real = w.mock.fetch;
  w.mock.fetch = async (url, init) => {
    if (/dryRun=true/.test(url)) await new Promise((r) => gates.push(r));
    return real(url, init);
  };
  const pending = () => w.ctl.view().form.models.filter((m) => m.price === "…").map((m) => m.id);
  const first = w.ctl.priceRows(); // in project A
  for (let i = 0; i < 20 && gates.length < 1; i++) await w.flush();
  const [row] = pending(); // the row project A's request waits on
  assert.ok(row);
  await w.ctl.chooseAnotherProject();
  await w.ctl.chooseProject("project_B");
  const second = w.ctl.priceRows(); // in project B: let it go on until it waits on that same row
  let next = 1;
  for (let i = 0; i < 200 && !pending().includes(row); i++) {
    await w.flush();
    if (gates[next] && !pending().includes(row)) gates[next++]();
  }
  assert.deepEqual(pending(), [row], "project B's request waits on the row project A's request waited on");
  gates[0](); // project A's answer comes back, and is dropped
  await first;
  await w.flush();
  assert.deepEqual(pending(), [row], "project B's request still shows as pending");
  for (let i = 0; i < 200 && next < 12; i++) {
    await w.flush();
    if (gates[next]) gates[next++]();
  }
  await second;
  assert.deepEqual(pending(), []);
});
