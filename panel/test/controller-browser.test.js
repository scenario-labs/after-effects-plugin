"use strict";
// Sign in with Scenario through the controller (core/controller.js): what the
// panel shows while the code is on screen and while a project is chosen, what
// it tells the bridge and writes in diagnostics, the requests of a signed-in
// panel, Sign out, and a sign-in the identity provider ended. Fakes only.

const test = require("node:test");
const assert = require("node:assert/strict");
const { createWorld, DRY } = require("./helpers/fakes-controller.js");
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
