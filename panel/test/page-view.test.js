"use strict";
// The panel's page (page/view.js; SPEC 5.1 to 5.7) on a fake DOM with a fake
// controller: text only, the two clicks that spend, fields kept while typing,
// the sign-in fields, navigation cancelled, the refresh loop, the reference
// thumbnail, the Jobs and Settings screens.
// The fake DOM (helpers/fake-dom.js) is a stand-in with no HTML parser: these
// tests do not show that the page renders in CEP or that its content security
// policy is enforced there.

const { describe, test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createWindow, FakeEvent, registry } = require("./helpers/fake-dom.js");
const { mount } = require("../page/view.js");
const { T } = require("../core/texts.js");
const connect = require("../core/connect.js");

const HOSTILE = '<img src=x onerror="alert(1)"><b>bold</b>';
const SECRET = "sEcReT-9f8e7d6c5b4a";
const KEY = "key-1234abcd";

function baseView() {
  return {
    version: "0.1.0",
    header: { title: "Scenario · " + HOSTILE, dot: "ok", agents_can_edit: false, attention: 0 },
    link: { state: "ok", text: null, version: "0.1.0" },
    account: { signed_in: true, project_name: HOSTILE, key_last4: "abcd", stored: T.stored_keychain, testing: null, outcome: null },
    target: {
      valid: true,
      line: "Target: " + HOSTILE + " · Main",
      sub_line: "1920x1080 · 16:9 · 6 s",
      modes: [
        { id: "replace", label: T.mode_replace, selected: true },
        { id: "above", label: T.mode_above, selected: false }
      ],
      mode_line: T.line_replace_single,
      notes: []
    },
    form: {
      kind: "image",
      kinds: [
        { id: "image", label: T.kind_image, selected: true },
        { id: "video", label: T.kind_video, selected: false }
      ],
      models: [
        { id: "m1", name: "Model " + HOSTILE, blurb: "Good at things", recommended: true, selected: true, price: "12 CU" },
        { id: "m2", name: "Other", blurb: "Other things", recommended: false, selected: false, price: T.price_after_prompt }
      ],
      prompt: "",
      reference: { label: T.reference_behind, ticked: false, state: "none", width: null, height: null, caption: null, warnings: [], error: null, version: 0 }
    },
    button: { label: "Replace placeholder · 12 CU", enabled: true, busy: false },
    under: ["API said " + HOSTILE],
    price_error: null,
    price_expired: false,
    confirm: null,
    last: null,
    jobs: [],
    settings: {
      confirm_above: 100,
      switches: { available: true, agents_may_modify: false, agents_may_switch_renderer: false },
      leave_prompts: false,
      leave_prices: false,
      bridge_ok: true,
      pref: true,
      clients: connect.rows([{ name: HOSTILE, last_call: 1000 }], 61000, "0.1.0", { appDir: "/Apps/Scenario" })
    }
  };
}

function fakeController(v) {
  const calls = [];
  const listeners = [];
  const record = (name, ret) =>
    function () {
      calls.push([name].concat(Array.from(arguments)));
      return typeof ret === "function" ? ret.apply(null, arguments) : ret;
    };
  const c = {
    current: v,
    calls,
    texts: T,
    refreshResult: Promise.resolve(),
    bytes: new Uint8Array([137, 80, 78, 71]),
    saveResult: { ok: true },
    view: () => c.current,
    onChange: (fn) => listeners.push(fn),
    emit: () => listeners.forEach((fn) => fn()),
    generate: record("generate", Promise.resolve()),
    confirm: record("confirm", Promise.resolve()),
    cancelConfirm: record("cancelConfirm"),
    refresh: record("refresh", () => c.refreshResult),
    setPrompt: record("setPrompt"),
    setKind: record("setKind"),
    setModel: record("setModel"),
    setMode: record("setMode"),
    setReference: record("setReference", Promise.resolve()),
    referenceBytes: record("referenceBytes", () => c.bytes),
    priceRows: record("priceRows", Promise.resolve()),
    retryPrice: record("retryPrice", Promise.resolve()),
    splitPaste: record("splitPaste", (text) => require("../core/auth/split.js").splitPair(text)),
    saveAndTest: record("saveAndTest", () => Promise.resolve(c.saveResult)),
    testConnection: record("testConnection", Promise.resolve({ ok: true })),
    signOut: record("signOut", Promise.resolve()),
    signInWithBrowser: record("signInWithBrowser", Promise.resolve({ ok: true })),
    cancelBrowser: record("cancelBrowser"),
    chooseAnotherProject: record("chooseAnotherProject", Promise.resolve({ ok: true })),
    chooseProject: record("chooseProject", Promise.resolve({ ok: true })),
    openSignInPage: record("openSignInPage", Promise.resolve(true)),
    copySignInCode: record("copySignInCode", Promise.resolve(true)),
    setBridge: record("setBridge", Promise.resolve()),
    setConfirmAbove: record("setConfirmAbove"),
    diagnostics: record("diagnostics", "Scenario for After Effects 0.1.0\nJobs: none"),
    copy: record("copy", Promise.resolve(true)),
    open: record("open", Promise.resolve(true)),
    job: record("job", Promise.resolve()),
    jobsSeen: record("jobsSeen")
  };
  return c;
}

function count(c, name) {
  return c.calls.filter((x) => x[0] === name).length;
}

const tick = () => new Promise((r) => setImmediate(r));
// the data-ui name of the element with the focus (a node itself is too large for an assertion message)
const focusedUi = (doc) => (doc.activeElement ? doc.activeElement.getAttribute("data-ui") : null);

let env;
function setup(v) {
  registry.length = 0;
  const { window, document } = createWindow();
  const c = fakeController(v || baseView());
  const page = mount(document, window, c);
  env = { window, document, c, page, q: (s) => document.querySelector(s), qa: (s) => document.querySelectorAll(s) };
  return env;
}

function input(node, value) {
  node.value = value;
  node.dispatchEvent(new FakeEvent("input"));
}

function allText(doc) {
  return doc.descendants().map((n) => n._text).join("\n");
}

describe("m3 page: outside strings are text", () => {
  test("layer, model, project, API and client names are set as text and never parsed", () => {
    const { document, q } = setup();
    q('[data-ui="model-button"]').click();
    q('[data-ui="settings"]').click();
    assert.ok(allText(document).includes(HOSTILE));
    // No element was made from the hostile string: the only IMG is the page's thumbnail.
    const imgs = document.querySelectorAll("img");
    assert.equal(imgs.length, 1);
    assert.equal(imgs[0].getAttribute("data-ui"), "thumb");
    assert.equal(document.querySelectorAll("b").length, 0);
  });

  test("the page's sources hold no markup sink, no code from text and no Node or CEP name", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "page", "view.js"), "utf8");
    for (const bad of [/innerHTML/, /outerHTML/, /insertAdjacentHTML/, /document\.write/, /\beval\b/, /new Function/, /setTimeout\(\s*["'`]/, /\brequire\b/, /cep_node/, /__adobe_cep__/, /\bprocess\b/, /localStorage/, /sessionStorage/, /\.cookie/, /console\./]) {
      assert.ok(!bad.test(src), "view.js contains " + bad);
    }
  });
});

describe("round 3: what a placement left is shown as text", () => {
  test("a row's lines, the lines under Last and the note beside the Undo line are set as text", () => {
    const v = baseView();
    v.last = { line: "Last: image", undo: "Undo: Edit > Undo Scenario: Replace placeholder", undo_note: "No undo " + HOSTILE, lines: ["Last line " + HOSTILE] };
    v.jobs = [Object.assign(jobRow("j1", ["place"]), { check: null, lines: ["Row line " + HOSTILE] })];
    const { document, q, qa } = setup(v);
    assert.equal(q('[data-ui="undo-note"]').hidden, false);
    assert.equal(q('[data-ui="undo-note"]')._text, "No undo " + HOSTILE);
    assert.ok(allText(document).includes("Last line " + HOSTILE));
    q('[data-ui="jobs"]').click();
    assert.equal(qa('[data-ui="job-line"]').length, 1);
    assert.equal(qa('[data-ui="job-line"]')[0]._text, "Row line " + HOSTILE);
    assert.equal(document.querySelectorAll("b").length, 0);
  });
});

describe("m3 page: money", () => {
  test("no event other than the two clicks calls generate or confirm", async () => {
    const v = baseView();
    v.confirm = { text: "This costs 150 CU, above your confirm limit of 100 CU.", action: "Replace placeholder · 150 CU", cancel: T.cancel };
    v.jobs = [jobRow("j1", ["check_again", "link", "mark_not_sent", "copy_error"])];
    const { window, document, c, q } = setup(v);
    const gen = q('[data-ui="generate"]');
    const conf = q('[data-ui="confirm"]');
    q('[data-ui="prompt"]').focus();
    const seen = registry.slice();
    assert.ok(seen.length > 20);
    for (const { node, type } of seen) {
      if (type === "click" && (node === gen || node === conf)) continue;
      const ev = new FakeEvent(type, { key: "Enter", keyCode: 13, clipboardData: { getData: () => KEY + ":" + SECRET } });
      if (node === window || node === document) node.fire(ev);
      else node.dispatchEvent(ev);
    }
    // Key presses on the prompt and the buttons, Enter included.
    for (const n of [q('[data-ui="prompt"]'), gen, conf]) {
      for (const type of ["keydown", "keypress", "keyup", "focus", "blur", "change", "submit", "load"]) n.dispatchEvent(new FakeEvent(type, { key: "Enter" }));
    }
    window.fire(new FakeEvent("load"));
    window.timers.advance(60000);
    c.emit();
    await tick();
    assert.equal(count(c, "generate"), 0);
    assert.equal(count(c, "confirm"), 0);
  });

  test("the Generate button's click calls generate once; the confirmation card's button calls confirm once", () => {
    const v = baseView();
    const { c, q } = setup(v);
    q('[data-ui="generate"]').click();
    assert.equal(count(c, "generate"), 1);
    c.current = Object.assign(baseView(), { confirm: { text: "This costs 150 CU.", action: "Replace placeholder · 150 CU", cancel: T.cancel } });
    c.emit();
    assert.equal(q('[data-ui="generate"]').disabled, true, "Generate waits while the card is open");
    q('[data-ui="confirm"]').click();
    assert.equal(count(c, "confirm"), 1);
    q('[data-ui="confirm-cancel"]').click();
    assert.equal(count(c, "cancelConfirm"), 1);
    assert.equal(count(c, "generate"), 1);
  });

  test("the cost question takes the focus on Cancel when it opens, and gives it back to Generate when it closes", () => {
    const { c, q, document } = setup();
    q('[data-ui="generate"]').focus();
    c.current = Object.assign(baseView(), { confirm: { text: "This costs 150 CU.", action: "Replace placeholder · 150 CU", cancel: T.cancel } });
    c.emit();
    assert.equal(focusedUi(document), "confirm-cancel");
    c.emit();
    assert.equal(focusedUi(document), "confirm-cancel", "a render while it is open leaves the focus where it is");
    c.current = baseView();
    c.emit();
    assert.equal(focusedUi(document), "generate");
  });

  test("a disabled Generate button or a closed confirmation card calls nothing", () => {
    const v = baseView();
    v.button = { label: T.fill_prompt, enabled: false, busy: false };
    const { c, q } = setup(v);
    assert.equal(q('[data-ui="generate"]').disabled, true);
    q('[data-ui="generate"]').click();
    q('[data-ui="confirm"]').click();
    assert.equal(count(c, "generate"), 0);
    assert.equal(count(c, "confirm"), 0);
  });

  test("with After Effects not reachable the main card shows the text and the Generate area is disabled", () => {
    const v = baseView();
    v.link = { state: "missing", text: T.link_missing, version: null };
    const { c, q } = setup(v);
    const card = q('[data-ui="link-text"]');
    assert.equal(card.hidden, false);
    assert.equal(card.textContent, T.link_missing);
    for (const ui of ["generate", "prompt", "model-button", "reference"]) assert.equal(q(`[data-ui="${ui}"]`).disabled, true, ui);
    q('[data-ui="generate"]').click();
    assert.equal(count(c, "generate"), 0);
  });

  test("the line under the button is announced politely", () => {
    const { q } = setup();
    assert.equal(q('[data-ui="under"]').getAttribute("aria-live"), "polite");
    assert.ok(q('[data-ui="under"]').textContent.includes("API said"));
  });
});

describe("live test of 2026-11-26: the empty prompt field says what to write", () => {
  test("the prompt field carries an example as its placeholder, and no value", () => {
    const { q } = setup();
    const prompt = q('[data-ui="prompt"]');
    assert.match(prompt.getAttribute("placeholder"), /^Describe what to make: subject, setting, light, style\. Example: /);
    assert.equal(prompt.value || "", "");
  });
});

describe("m3 page: typing is kept across renders", () => {
  test("the prompt keeps its node, value, focus and caret on every change", () => {
    const { document, c, q } = setup();
    const prompt = q('[data-ui="prompt"]');
    prompt.focus();
    input(prompt, "a red car");
    prompt.selectionStart = prompt.selectionEnd = 3;
    assert.deepEqual(c.calls.filter((x) => x[0] === "setPrompt").pop(), ["setPrompt", "a red car"]);
    for (let i = 0; i < 5; i++) {
      const v = baseView();
      v.form.prompt = "a red"; // the controller lags behind the typing
      v.button = { label: "Replace placeholder · " + i + " CU", enabled: true, busy: false };
      v.under = ["line " + i];
      v.form.models[0].price = i + " CU";
      c.current = v;
      c.emit();
    }
    assert.equal(q('[data-ui="prompt"]'), prompt);
    assert.equal(prompt.value, "a red car");
    assert.equal(document.activeElement, prompt);
    assert.equal(prompt.selectionStart, 3);
  });

  test("the key and secret fields keep their nodes and values while the controller changes", () => {
    const v = baseView();
    v.account.signed_in = false;
    const { c, q } = setup(v);
    const key = q('[data-ui="api-key"]');
    const secret = q('[data-ui="api-secret"]');
    secret.focus();
    input(key, KEY);
    input(secret, SECRET);
    for (let i = 0; i < 3; i++) {
      const n = baseView();
      n.account = { signed_in: false, testing: i ? "Checking with Scenario (step 1 of 2)" : null, outcome: null, stored: T.stored_keychain };
      c.current = n;
      c.emit();
    }
    assert.equal(q('[data-ui="api-key"]'), key);
    assert.equal(q('[data-ui="api-secret"]'), secret);
    assert.equal(key.value, KEY);
    assert.equal(secret.value, SECRET);
    assert.equal(env.document.activeElement, secret);
  });
});

describe("m3 page: the key and the secret", () => {
  let e;
  beforeEach(() => {
    const v = baseView();
    v.account.signed_in = false;
    e = setup(v);
  });

  test("the fields are a password field for the secret, with no autocomplete and no spell check", () => {
    const key = e.q('[data-ui="api-key"]');
    const secret = e.q('[data-ui="api-secret"]');
    assert.equal(secret.getAttribute("type"), "password");
    for (const f of [key, secret]) {
      assert.equal(f.getAttribute("autocomplete"), "off");
      assert.equal(f.getAttribute("spellcheck"), "false");
      assert.ok(e.document.querySelector("#" + f.id), "has an id for its label");
    }
    assert.ok(e.qa("label").some((l) => l.getAttribute("for") === "api-key" && l.textContent === T.api_key));
    assert.ok(e.qa("label").some((l) => l.getAttribute("for") === "api-secret" && l.textContent === T.api_secret));
  });

  test("a paste of key:secret or two lines into either field fills both", () => {
    for (const [field, text] of [["api-key", KEY + ":" + SECRET], ["api-secret", KEY + "\n" + SECRET]]) {
      e.q('[data-ui="api-key"]').value = "";
      e.q('[data-ui="api-secret"]').value = "";
      const ev = new FakeEvent("paste", { clipboardData: { getData: () => text } });
      e.q(`[data-ui="${field}"]`).dispatchEvent(ev);
      assert.equal(ev.defaultPrevented, true);
      assert.equal(e.q('[data-ui="api-key"]').value, KEY);
      assert.equal(e.q('[data-ui="api-secret"]').value, SECRET);
    }
    // Typed into one field as one line (a paste the browser already applied).
    e.q('[data-ui="api-secret"]').value = "";
    input(e.q('[data-ui="api-key"]'), KEY + ":" + SECRET);
    assert.equal(e.q('[data-ui="api-key"]').value, KEY);
    assert.equal(e.q('[data-ui="api-secret"]').value, SECRET);
    assert.ok(count(e.c, "splitPaste") >= 3);
  });

  test("Save and test passes both values and empties both fields after success, not after a failure", async () => {
    input(e.q('[data-ui="api-key"]'), KEY);
    input(e.q('[data-ui="api-secret"]'), SECRET);
    e.c.saveResult = { ok: false };
    e.q('[data-ui="save-and-test"]').click();
    await tick();
    assert.deepEqual(e.c.calls.filter((x) => x[0] === "saveAndTest").pop(), ["saveAndTest", KEY, SECRET]);
    assert.equal(e.q('[data-ui="api-secret"]').value, SECRET);
    e.c.saveResult = { ok: true };
    e.q('[data-ui="save-and-test"]').click();
    await tick();
    assert.equal(e.q('[data-ui="api-key"]').value, "");
    assert.equal(e.q('[data-ui="api-secret"]').value, "");
  });

  test("nothing typed there reaches storage, a cookie, an attribute or the console", async () => {
    const logged = [];
    const saved = {};
    for (const m of ["log", "info", "warn", "error", "debug"]) {
      saved[m] = console[m];
      console[m] = (...a) => logged.push(a.join(" "));
    }
    try {
      input(e.q('[data-ui="api-key"]'), KEY);
      input(e.q('[data-ui="api-secret"]'), SECRET);
      e.q('[data-ui="api-secret"]').dispatchEvent(new FakeEvent("paste", { clipboardData: { getData: () => KEY + ":" + SECRET } }));
      e.c.emit();
      e.q('[data-ui="save-and-test"]').click();
      await tick();
    } finally {
      Object.assign(console, saved);
    }
    assert.deepEqual(e.window.storageWrites, []);
    assert.deepEqual(e.document.cookieWrites, []);
    assert.ok(!logged.some((l) => l.includes(SECRET)));
    for (const n of e.document.descendants()) for (const [k, val] of Object.entries(n.attributes)) assert.ok(!String(val).includes(SECRET) && !String(val).includes(KEY), k);
    // Only saveAndTest and splitPaste saw the secret.
    for (const call of e.c.calls) if (call.slice(1).some((a) => String(a).includes(SECRET))) assert.ok(["saveAndTest", "splitPaste"].includes(call[0]), call[0]);
  });
});

describe("m3 page: the signed-out card", () => {
  test("links are buttons that open names from scenario-api.json, Copy a request and Open Settings work", () => {
    const v = baseView();
    v.account.signed_in = false;
    const { c, q, page } = setup(v);
    assert.equal(q('[data-ui="signin"]').hidden, false);
    assert.equal(q('[data-ui="work"]').hidden, true);
    const links = require("../shared/scenario-api.json").links;
    for (const name of ["create_key", "create_account", "plans"]) {
      q(`[data-ui="open-${name}"]`).click();
      assert.ok(Object.prototype.hasOwnProperty.call(links, name));
    }
    assert.deepEqual(c.calls.filter((x) => x[0] === "open").map((x) => x[1]), ["create_key", "create_account", "plans"]);
    q('[data-ui="copy-admin-request"]').click();
    assert.deepEqual(c.calls.filter((x) => x[0] === "copy").pop(), ["copy", "admin_request"]);
    assert.ok(env.document.descendants().some((n) => n._text === T.agent_only));
    q('[data-ui="open-settings"]').click();
    assert.equal(page.screen(), "settings");
    assert.equal(q('[data-ui="screen-settings"]').hidden, false);
    assert.equal(q('[data-ui="signed-out"]').hidden, false);
  });
});

describe("Sign in with Scenario on the page", () => {
  test("the signed-out card leads with Sign in with Scenario, above the key fields", () => {
    const v = baseView();
    v.account.signed_in = false;
    const { c, q } = setup(v);
    const btn = q('[data-ui="sign-in-browser"]');
    assert.equal(btn.textContent, T.sign_in_browser);
    btn.click();
    assert.equal(count(c, "signInWithBrowser"), 1);
    const order = env.document.descendants().map((n) => (n.getAttribute ? n.getAttribute("data-ui") : null)).filter(Boolean);
    assert.ok(order.indexOf("sign-in-browser") < order.indexOf("api-key"));
    assert.equal(q('[data-ui="browser-signin"]').hidden, true);
  });

  test("while the code is on screen: the code, Open the page again, Copy code and Cancel; the key card and the form are hidden", () => {
    const v = baseView();
    v.account.signed_in = false;
    v.account.browser = { phase: "code", code: "ABCD-EFGH", line: T.browser_code_wait, can_cancel: true, teams: null, saving: false };
    const { c, q } = setup(v);
    assert.equal(q('[data-ui="browser-signin"]').hidden, false);
    assert.equal(q('[data-ui="signin"]').hidden, true);
    assert.equal(q('[data-ui="work"]').hidden, true);
    assert.equal(q('[data-ui="browser-code"]').textContent, "ABCD-EFGH");
    assert.equal(q('[data-ui="browser-line"]').textContent, T.browser_code_wait);
    assert.equal(q('[data-ui="browser-chooser"]').hidden, true);
    q('[data-ui="open-sign-in-page"]').click();
    q('[data-ui="copy-sign-in-code"]').click();
    q('[data-ui="cancel-sign-in"]').click();
    assert.deepEqual(["openSignInPage", "copySignInCode", "cancelBrowser"].map((n) => count(c, n)), [1, 1, 1]);
  });

  test("the chooser lists each team's projects as buttons, names as text only, and a click chooses that project", () => {
    const v = baseView();
    v.account.signed_in = false;
    v.account.browser = {
      phase: "choose",
      code: null,
      line: T.browser_choose_note,
      can_cancel: true,
      saving: false,
      teams: [
        { name: "Team " + HOSTILE, none: null, projects: [{ id: "project_A", name: "Project " + HOSTILE, current: false }, { id: "project_B", name: "Spring", current: true }] },
        { name: "Empty", none: T.browser_choose_none, projects: [] }
      ]
    };
    const { c, q, qa } = setup(v);
    assert.equal(q('[data-ui="browser-code-box"]').hidden, true);
    assert.equal(q('[data-ui="browser-chooser"]').hidden, false);
    const buttons = qa('[data-ui="choose-project"]');
    assert.deepEqual(Array.from(buttons).map((b) => b.textContent), ["Project " + HOSTILE, "Spring"]);
    assert.equal(buttons[1].getAttribute("class"), "choice current");
    assert.ok(env.document.descendants().some((n) => n._text === T.browser_choose_none));
    buttons[0].click();
    assert.deepEqual(c.calls.filter((x) => x[0] === "chooseProject").pop(), ["chooseProject", "project_A"]);
  });

  test("a choice that could not be saved shows what went wrong above the list, which stays", () => {
    const v = baseView();
    v.account.signed_in = false;
    v.account.browser = { phase: "choose", code: null, line: T.browser_choose_note, error: T.state.storage_failed, can_cancel: true, saving: false, teams: [{ name: "Studio", none: null, projects: [{ id: "project_A", name: "Fall campaign", current: false }] }] };
    const { c, q } = setup(v);
    assert.equal(q('[data-ui="browser-error"]').hidden, false);
    assert.equal(q('[data-ui="browser-error"]').textContent, T.state.storage_failed);
    assert.equal(q('[data-ui="cancel-sign-in"]').disabled, false);
    v.account.browser = Object.assign({}, v.account.browser, { error: null });
    c.emit();
    assert.equal(q('[data-ui="browser-error"]').hidden, true);
  });

  test("Settings for a browser sign-in: project, who signed in, Choose another project, and the sign-out words of a sign-in", async () => {
    const v = baseView();
    Object.assign(v.account, { kind: "browser", key_last4: null, project_line: "Project: Studio / Fall campaign", signed_in_as: "Signed in as someone", stored: T.stored_keychain_browser });
    const { c, q, page } = setup(v);
    q('[data-ui="settings"]').click();
    assert.equal(q('[data-ui="account-project"]').textContent, "Project: Studio / Fall campaign");
    assert.equal(q('[data-ui="account-email"]').textContent, "Signed in as someone");
    assert.equal(q('[data-ui="stored"]').textContent, T.stored_keychain_browser);
    assert.equal(q('[data-ui="sign-out-note"]').textContent, T.sign_out_browser_note);
    assert.equal(q('[data-ui="sign-out-jobs"]').textContent, T.sign_out_jobs_browser);
    q('[data-ui="sign-out"]').click();
    assert.equal(q('[data-ui="sign-out"]').textContent, T.sign_out_browser_confirm);
    const another = q('[data-ui="choose-another-project"]');
    assert.equal(another.hidden, false);
    another.click();
    assert.equal(count(c, "chooseAnotherProject"), 1);
    await tick();
    assert.equal(page.screen(), "main", "the list is read: it shows on the main screen");
  });

  test("a project list that could not be read keeps Settings open, where its words show; no sign-out while a project is saved", async () => {
    const v = baseView();
    Object.assign(v.account, { kind: "browser", key_last4: null, project_line: "Project: Studio / Fall campaign", signed_in_as: "Signed in as someone", stored: T.stored_keychain_browser });
    const { c, q, page } = setup(v);
    c.chooseAnotherProject = () => Promise.resolve({ ok: false });
    q('[data-ui="settings"]').click();
    q('[data-ui="choose-another-project"]').click();
    await tick();
    assert.equal(page.screen(), "settings");
    v.account.outcome = { ok: false, text: T.state.browser_check_failed };
    c.emit();
    assert.equal(q('[data-ui="account-status"]').textContent, T.state.browser_check_failed);
    assert.equal(q('[data-ui="sign-out"]').disabled, false);
    v.account.browser = { phase: "choose", code: null, line: T.browser_saving, error: null, can_cancel: false, saving: true, teams: [] };
    c.emit();
    assert.equal(q('[data-ui="sign-out"]').disabled, true);
  });

  test("Settings for a key: no project line, no Choose another project, the key's sign-out words", () => {
    const { q } = setup(baseView());
    q('[data-ui="settings"]').click();
    assert.equal(q('[data-ui="account-project"]').hidden, true);
    assert.equal(q('[data-ui="choose-another-project"]').hidden, true);
    assert.equal(q('[data-ui="sign-out-note"]').textContent, T.sign_out_note);
    q('[data-ui="sign-out"]').click();
    assert.equal(q('[data-ui="sign-out"]').textContent, T.sign_out_confirm);
  });
});

describe("m3 page: navigation is cancelled", () => {
  test("window.open does nothing, a click on a link is prevented, a dropped file is prevented", () => {
    const { window, document } = setup();
    const before = window.opened.length;
    window.open("https://example.com");
    assert.equal(window.opened.length, before);
    const a = document.createElement("a");
    a.setAttribute("href", "https://example.com");
    const span = document.createElement("span");
    a.appendChild(span);
    document.body.appendChild(a);
    const ev = new FakeEvent("click");
    span.dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, true);
    for (const type of ["dragover", "drop"]) {
      const d = new FakeEvent(type, { dataTransfer: { files: [{ name: "x.png" }] } });
      document.body.dispatchEvent(d);
      assert.equal(d.defaultPrevented, true, type);
    }
    assert.equal(document.querySelectorAll("a").length, 1, "the page itself makes no link");
  });
});

describe("m3 page: refresh", () => {
  test("about once a second while visible, never two at once, stopped while hidden", async () => {
    const { window, document, c } = setup();
    let release;
    c.refreshResult = new Promise((r) => (release = r));
    window.timers.advance(1000);
    assert.equal(count(c, "refresh"), 1);
    window.timers.advance(5000);
    assert.equal(count(c, "refresh"), 1, "waits for the previous refresh");
    c.refreshResult = Promise.resolve();
    release();
    await tick();
    window.timers.advance(1000);
    assert.equal(count(c, "refresh"), 2);
    await tick();
    document.visibilityState = "hidden";
    document.dispatchEvent(new FakeEvent("visibilitychange"));
    window.timers.advance(10000);
    assert.equal(count(c, "refresh"), 2);
    document.visibilityState = "visible";
    document.dispatchEvent(new FakeEvent("visibilitychange"));
    window.timers.advance(1000);
    assert.equal(count(c, "refresh"), 3);
  });
});

describe("m3 page: models and the reference, focus", () => {
  test("a model row with the focus keeps it when a price comes in and the list is rebuilt", () => {
    const { c, q, document } = setup();
    q('[data-ui="model-button"]').click();
    q('[data-ui="model-m2"]').focus();
    const v = baseView();
    v.form.models[1].price = "7 CU";
    c.current = v;
    c.emit();
    assert.equal(q('[data-ui="model-m2"]').textContent.includes("7 CU"), true);
    assert.equal(focusedUi(document), "model-m2");
  });
});

describe("m3 page: models and the reference", () => {
  test("opening the model list asks for the rows' prices; picking one sets the model", () => {
    const { c, q } = setup();
    const btn = q('[data-ui="model-button"]');
    assert.equal(q('[data-ui="model-list"]').hidden, true);
    btn.click();
    assert.equal(count(c, "priceRows"), 1);
    assert.equal(btn.getAttribute("aria-expanded"), "true");
    assert.equal(q('[data-ui="model-list"]').hidden, false);
    assert.ok(q('[data-ui="model-list"]').textContent.includes(T.recommended));
    q('[data-ui="model-m2"]').click();
    assert.deepEqual(c.calls.filter((x) => x[0] === "setModel").pop(), ["setModel", "m2"]);
    assert.equal(q('[data-ui="model-list"]').hidden, true);
    q('[data-ui="kind-video"]').click();
    assert.deepEqual(c.calls.filter((x) => x[0] === "setKind").pop(), ["setKind", "video"]);
    q('[data-ui="mode-above"]').checked = true;
    q('[data-ui="mode-above"]').dispatchEvent(new FakeEvent("change"));
    assert.deepEqual(c.calls.filter((x) => x[0] === "setMode").pop(), ["setMode", "above"]);
  });

  test("the tick calls setReference; the thumbnail is remade only on a new version and the old URL is revoked", () => {
    const { window, c, q } = setup();
    const box = q('[data-ui="reference"]');
    box.checked = true;
    box.dispatchEvent(new FakeEvent("change"));
    assert.deepEqual(c.calls.filter((x) => x[0] === "setReference").pop(), ["setReference", true]);
    const ready = (version) => {
      const v = baseView();
      v.form.reference = { label: T.reference_behind, ticked: true, state: "ready", width: 960, height: 540, caption: T.reference_full, warnings: [T.reference_quantized], error: null, version };
      return v;
    };
    c.current = ready(2);
    c.emit();
    assert.equal(window.urls.made.length, 1);
    assert.equal(window.urls.made[0].blob.type, "image/png");
    assert.equal(window.urls.made[0].blob.parts[0], c.bytes);
    assert.equal(q('[data-ui="thumb"]').src, "blob:fake/1");
    assert.equal(q('[data-ui="thumb-size"]').textContent, "960x540");
    assert.equal(q('[data-ui="reference-caption"]').textContent, T.reference_full);
    c.emit();
    c.emit();
    assert.equal(window.urls.made.length, 1, "same version, same thumbnail");
    c.current = ready(3);
    c.emit();
    assert.equal(window.urls.made.length, 2);
    assert.deepEqual(window.urls.revoked, ["blob:fake/1"]);
    c.current = baseView();
    c.emit();
    assert.deepEqual(window.urls.revoked, ["blob:fake/1", "blob:fake/2"]);
    assert.equal(q('[data-ui="thumb"]').hidden, true);
  });
});

function jobRow(id, names, check) {
  return {
    id,
    title: "Image · " + HOSTILE,
    status: "Unknown",
    detail: T.unknown_help,
    attention: true,
    actions: names.map((n) => ({ name: n, label: T.act[n], disabled: false, hint: null })),
    note: null,
    check: check || {
      text: T.check_many.replace("{n}", "2"),
      preselected: null,
      candidates: [
        { job_id: "job-a", label: "2026-11-26 10:00:00 · matches · success" },
        { job_id: "job-b", label: "2026-11-26 10:01:00 · matches · success" }
      ]
    }
  };
}

describe("m3 page: jobs", () => {
  test("each action button calls job(name, id)", () => {
    const v = baseView();
    v.jobs = [jobRow("j1", ["check_again", "copy_error"]), Object.assign(jobRow("j2", ["place", "place_here"]), { check: null })];
    const { c, q, qa } = setup(v);
    q('[data-ui="jobs"]').click();
    assert.equal(q('[data-ui="screen-jobs"]').hidden, false);
    assert.equal(qa('[data-ui="job"]').length, 2);
    q('[data-ui="job-check_again"]').click();
    q('[data-ui="job-copy_error"]').click();
    q('[data-ui="job-place_here"]').click();
    assert.deepEqual(c.calls.filter((x) => x[0] === "job"), [["job", "check_again", "j1"], ["job", "copy_error", "j1"], ["job", "place_here", "j2"]]);
  });

  test("Mark not sent takes two clicks within 5 seconds", () => {
    const v = baseView();
    v.jobs = [jobRow("j1", ["check_again", "mark_not_sent"])];
    const { window, c, q } = setup(v);
    const b = q('[data-ui="job-mark_not_sent"]');
    b.click();
    assert.equal(count(c, "job"), 0);
    assert.equal(b.textContent, T.act.mark_not_sent); // the button keeps its name
    assert.match(b.className, /\barmed\b/);
    assert.equal(q('[data-ui="job-mark-note"]').hidden, false);
    assert.equal(q('[data-ui="job-mark-note"]').textContent, T.mark_confirm);
    c.emit(); // a render in between keeps the armed state
    window.timers.advance(5001);
    assert.equal(q('[data-ui="job-mark_not_sent"]').textContent, T.act.mark_not_sent);
    assert.doesNotMatch(q('[data-ui="job-mark_not_sent"]').className, /\barmed\b/);
    assert.equal(q('[data-ui="job-mark-note"]').hidden, true);
    q('[data-ui="job-mark_not_sent"]').click();
    assert.equal(count(c, "job"), 0);
    window.timers.advance(2000);
    q('[data-ui="job-mark_not_sent"]').click();
    assert.deepEqual(c.calls.filter((x) => x[0] === "job"), [["job", "mark_not_sent", "j1"]]);
  });

  test("Link this job passes the picked candidate, preselected when the look-up found one", () => {
    const v = baseView();
    v.jobs = [jobRow("j1", ["check_again", "link"])];
    const { c, q } = setup(v);
    const link = q('[data-ui="job-link"]');
    assert.equal(link.disabled, true, "nothing picked yet");
    const sel = q('[data-ui="job-candidates"]');
    sel.value = "job-b";
    sel.dispatchEvent(new FakeEvent("change"));
    c.emit();
    q('[data-ui="job-link"]').click();
    assert.deepEqual(c.calls.filter((x) => x[0] === "job").pop(), ["job", "link", "j1", "job-b"]);

    const w = baseView();
    const row = jobRow("j9", ["link"]);
    row.check.preselected = "job-a";
    w.jobs = [row];
    const e2 = setup(w);
    assert.equal(e2.q('[data-ui="job-candidates"]').value, "job-a");
    assert.equal(e2.q('[data-ui="job-link"]').disabled, false);
    e2.q('[data-ui="job-link"]').click();
    assert.deepEqual(e2.c.calls.filter((x) => x[0] === "job").pop(), ["job", "link", "j9", "job-a"]);
  });

  test("an empty list says so", () => {
    const { q } = setup();
    q('[data-ui="jobs"]').click();
    assert.equal(q('[data-ui="screen-jobs"]').textContent.includes(T.jobs_empty), true);
  });
});

describe("m3 page: settings, said in words", () => {
  test("the scripting preference's state is written beside its dot: on, off or not known", () => {
    const { c, q } = setup();
    q('[data-ui="settings"]').click();
    assert.equal(q('[data-ui="pref-state"]').textContent.trim(), T.pref_state.on);
    for (const [pref, word] of [[false, T.pref_state.off], [null, T.pref_state.unknown], [true, T.pref_state.on]]) {
      const v = baseView();
      v.settings.pref = pref;
      c.current = v;
      c.emit();
      assert.equal(q('[data-ui="pref-state"]').textContent.trim(), word, String(pref));
    }
  });
});

describe("m3 page: a stopped page", () => {
  test("stop clears the page's own timers, and a copy that answers after it changes nothing", async () => {
    const v = baseView();
    v.jobs = [{ id: "j1", title: "t", status: "s", detail: null, attention: true, actions: [{ name: "mark_not_sent", label: T.act.mark_not_sent, disabled: false, hint: null }], note: null, lines: [], check: null }];
    const { window, c, q, page } = setup(v);
    q('[data-ui="settings"]').click();
    q('[data-ui="sign-out"]').click();
    q('[data-ui="jobs"]').click();
    q('[data-ui="job-mark_not_sent"]').click();
    let answer;
    c.copy = () => new Promise((r) => (answer = r));
    q('[data-ui="settings"]').click();
    q('[data-ui="copy-diagnostics"]').click(); // shows the text
    q('[data-ui="copy-diagnostics"]').click(); // copies it
    page.stop();
    assert.equal(window.timers.count(), 0, "no timer of the page is left");
    answer(true);
    await tick();
    assert.equal(q('[data-ui="notice"]').textContent, "", "the late copy writes nothing");
    assert.equal(window.timers.count(), 0);
  });
});

describe("m3 page: settings", () => {
  test("account, switches, spending, leave-out ticks, link row, diagnostics and About", () => {
    const { window, c, q, page } = setup();
    q('[data-ui="settings"]').click();
    const scr = q('[data-ui="screen-settings"]');
    for (const t of [T.account, T.connect_agent, T.agent_lead, T.switch_note, T.spending, T.confirm_note_1, T.confirm_note_2, T.sign_out_note, T.link_row, T.pref_row]) assert.ok(scr.textContent.includes(t), t);
    q('[data-ui="test-connection"]').click();
    assert.equal(count(c, "testConnection"), 1);
    q('[data-ui="sign-out"]').click();
    assert.equal(count(c, "signOut"), 0);
    q('[data-ui="sign-out"]').click();
    assert.equal(count(c, "signOut"), 1);
    for (const name of ["agents_may_modify", "agents_may_switch_renderer", "leave_prompts", "leave_prices"]) {
      const box = q(`[data-ui="${name}"]`);
      box.checked = true;
      box.dispatchEvent(new FakeEvent("change"));
      assert.deepEqual(c.calls.filter((x) => x[0] === "setBridge").pop(), ["setBridge", name, true]);
    }
    const ca = q('[data-ui="confirm-above"]');
    assert.equal(ca.value, "100");
    ca.value = "250";
    ca.dispatchEvent(new FakeEvent("change"));
    assert.deepEqual(c.calls.filter((x) => x[0] === "setConfirmAbove").pop(), ["setConfirmAbove", "250"]);
    assert.equal(q('[data-ui="switch-unavailable"]').hidden, true);

    // Copy diagnostics shows the text first, then copies.
    assert.equal(q('[data-ui="diagnostics"]').hidden, true);
    q('[data-ui="copy-diagnostics"]').click();
    assert.equal(q('[data-ui="diagnostics"]').hidden, false);
    assert.equal(q('[data-ui="diagnostics"]').readOnly, true);
    assert.equal(q('[data-ui="diagnostics"]').value, c.diagnostics());
    assert.equal(c.calls.filter((x) => x[0] === "copy").length, 0);
    q('[data-ui="copy-diagnostics"]').click();
    assert.deepEqual(c.calls.filter((x) => x[0] === "copy").pop(), ["copy", "diagnostics"]);

    q('[data-ui="open-about"]').click();
    assert.equal(page.screen(), "about");
    const about = q('[data-ui="screen-about"]').textContent;
    for (const t of ["0.1.0", T.generative, T.licence, T.privacy_file, T.privacy_policy, T.terms, T.get_help, T.report]) assert.ok(about.includes(t), t);
    for (const name of ["privacy_policy", "terms", "get_help", "report_problem"]) q(`[data-ui="open-${name}"]`).click();
    assert.deepEqual(c.calls.filter((x) => x[0] === "open").map((x) => x[1]), ["privacy_policy", "terms", "get_help", "report_problem"]);
    void window;
  });

  test("the switches say why they are off when this install has no id", () => {
    const v = baseView();
    v.settings.switches.available = false;
    const { q } = setup(v);
    assert.equal(q('[data-ui="switch-unavailable"]').hidden, false);
    assert.equal(q('[data-ui="switch-unavailable"]').textContent, T.switch_unavailable);
    assert.equal(q('[data-ui="agents_may_modify"]').disabled, true);
  });

  test("Connect a client lists the clients and each Copy button copies its entry", async () => {
    const { c, q, qa, page } = setup();
    q('[data-ui="settings"]').click();
    q('[data-ui="open-clients"]').click();
    assert.equal(page.screen(), "clients");
    const scr = q('[data-ui="screen-clients"]');
    for (const name of ["Claude Code", "Codex", "Cursor", "Claude Desktop", T.entry_local, T.entry_hosted, T.entry_note, T.desktop_note, T.desktop_hosted_note]) assert.ok(scr.textContent.includes(name), name);
    const copies = qa('[data-ui="copy"]');
    assert.ok(copies.length >= 8);
    for (const b of copies) b.click();
    q('[data-ui="copy-skills"]').click();
    const what = c.calls.filter((x) => x[0] === "copy").map((x) => x[1]);
    assert.ok(what.includes("claude_code.local.command"));
    assert.ok(what.includes("codex.hosted.toml"));
    assert.equal(what.pop(), "skills");
    for (const w of what) assert.ok(connect.entry(w, "0.1.0", { appDir: "/Apps/Scenario" }), w);
    await tick();
    assert.equal(q('[data-ui="notice"]').textContent, T.copied);
  });
});

describe("m3 page: labels", () => {
  test("every control has a text label or an aria-label; the header buttons have text", () => {
    const v = baseView();
    v.jobs = [jobRow("j1", ["check_again", "link", "mark_not_sent", "copy_error"])];
    v.confirm = { text: "x", action: "Replace placeholder · 150 CU", cancel: T.cancel };
    v.price_error = { text: "The price check failed: x", retry: T.retry };
    const { document, q, qa } = setup(v);
    q('[data-ui="model-button"]').click();
    assert.equal(q('[data-ui="jobs"]').textContent.trim().startsWith(T.jobs), true);
    assert.equal(q('[data-ui="settings"]').textContent, T.settings);
    const labels = qa("label");
    for (const n of document.descendants()) {
      if (!["BUTTON", "INPUT", "TEXTAREA", "SELECT"].includes(n.tagName)) continue;
      const named = (n.tagName === "BUTTON" && n.textContent.trim()) || n.getAttribute("aria-label") || (n.id && labels.some((l) => l.getAttribute("for") === n.id && l.textContent.trim()));
      assert.ok(named, "unlabelled " + n.tagName + " " + JSON.stringify(n.attributes));
    }
  });
});

describe("round 4: next steps on the page", () => {
  test("a refused key at the price check shows Open Settings, which opens Settings, and no Retry (Product 4)", () => {
    const v = baseView();
    v.price_error = { text: "The price check failed: Scenario did not accept this key and secret. Open Settings, sign out, then paste a valid key and secret.", retry: null, settings: T.open_settings };
    const { c, q, page } = setup(v);
    assert.equal(q('[data-ui="retry"]').hidden, true);
    const open = q('[data-ui="price-error-settings"]');
    assert.equal(open.hidden, false);
    assert.equal(open._text, T.open_settings);
    open.click();
    assert.equal(page.screen(), "settings");
    assert.equal(count(c, "retryPrice"), 0);
    // any other failure: Retry, and no Settings button
    c.current = Object.assign(baseView(), { price_error: { text: "The price check failed: x", retry: T.retry, settings: null } });
    c.emit();
    assert.equal(q('[data-ui="retry"]').hidden, false);
    assert.equal(q('[data-ui="price-error-settings"]').hidden, true);
  });

  test("opening the Jobs screen tells the controller it was seen; leaving it does not (Product 1b)", () => {
    const { c, q } = setup();
    q('[data-ui="jobs"]').click();
    assert.equal(count(c, "jobsSeen"), 1);
    q('[data-ui="jobs"]').click();
    assert.equal(count(c, "jobsSeen"), 1);
  });

  test("a model row's reason for no price is shown as text under its price (Product 7)", () => {
    const v = baseView();
    v.form.models[1] = Object.assign({}, v.form.models[1], { price: "no price", price_note: "Refused " + HOSTILE });
    const { document, q } = setup(v);
    q('[data-ui="model-button"]').click();
    const notes = document.querySelectorAll('[data-ui="price-note"]');
    assert.equal(notes.length, 1);
    assert.equal(notes[0]._text, "Refused " + HOSTILE);
    assert.equal(document.querySelectorAll("b").length, 0);
  });

  test("Settings says that jobs still running are followed again after a sign-in with the same key (Product 7)", () => {
    const { q } = setup();
    q('[data-ui="settings"]').click();
    assert.ok(q('[data-ui="screen-settings"]').textContent.includes(T.sign_out_jobs));
  });
});
