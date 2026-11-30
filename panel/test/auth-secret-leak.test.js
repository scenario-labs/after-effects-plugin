"use strict";
// The key, the secret and the Authorization value never leave these modules
// except in the Authorization header to Scenario's API (SPEC 6, 8). A fake
// API echoes them back in every error text. After a refused sign-in, a good
// one, a price check, a paid request, job reads and an upload that all fail,
// every thrown message, logged line, returned object, recorded error type,
// stored file and store entry name is searched.

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const authMod = require("../core/auth/auth.js");
const accountMod = require("../core/auth/account.js");
const clientMod = require("../core/scenario/client.js");
const paid = require("../core/scenario/paid.js");
const dryRun = require("../core/scenario/dry-run.js");
const jobsApi = require("../core/scenario/jobs-api.js");
const assets = require("../core/scenario/assets.js");
const { createRedactor } = require("../core/util/redact.js");
const { createMockScenario, basic, newKeyPair, projectRecord, fakeStore, fakeFiles, fastTimers, MEMBER_EMAIL, OTHER_KEY_ID, API_ORIGIN } = require("./helpers/mock-scenario.js");

function seen(value) {
  // Everything about a value that could be shown: own fields, message, string form.
  if (value === undefined) return "";
  const parts = [String(value)];
  try {
    parts.push(JSON.stringify(value));
  } catch {
    // a cycle
  }
  if (value && typeof value === "object") {
    for (const k of Object.getOwnPropertyNames(value)) parts.push(`${k}=${String(value[k])}`);
    if (value.error) parts.push(seen(value.error));
  }
  return parts.join("\n");
}

describe("m3: no secret leaks", () => {
  test("after a full sign-in and many failing requests, no message, log line, result, file or entry name holds the key, the secret or the Authorization value", async () => {
    const good = newKeyPair();
    const bad = newKeyPair();
    // Scenario can only echo what it was sent: the pair of the request, plus
    // (later) the refused pair a support text might quote.
    const echo = (r) => (r.authorization === basic(bad) ? `refused ${r.authorization} for ${bad.key}:${bad.secret}` : `refused ${r.authorization} for ${good.key}:${good.secret} and ${bad.key}/${bad.secret}`);
    const mock = createMockScenario({ accounts: [{ ...good, projects: [projectRecord(good.key, { id: "project_LEAK", name: "Leak check" })] }] });
    const store = fakeStore();
    const files = fakeFiles();
    const redactor = createRedactor();
    const account = accountMod.createAccount({ store, files, redactor });
    const timers = fastTimers();
    const client = clientMod.createClient({ fetch: mock.fetch, AbortController, redactor, timers, credentials: () => account.credentials(), sleep: async () => {} });
    const logs = [];
    const recorded = [];
    const auth = authMod.createAuth({ client, account, redactor, log: (t) => logs.push(redactor.apply(t)), recordError: (t) => recorded.push(t) });
    const outputs = [];
    const keep = (v) => {
      outputs.push(v);
      return v;
    };
    const caught = async (p) => {
      try {
        keep(await p);
      } catch (e) {
        keep(e);
      }
    };

    // 1. A refused key whose error text repeats it.
    mock.setFallback((r) => (r.authorization === basic(bad) ? { status: 403, body: { reason: echo(r) } } : undefined));
    keep(await auth.saveAndTest(bad.key, bad.secret));
    // 2. The working key, pasted with spaces around.
    keep(await auth.saveAndTest(` ${good.key}`, `${good.secret} `));
    assert.equal(account.summary().signed_in, true);
    // 3. Everything fails, each answer echoing the secrets, in every shape.
    mock.setFallback((r) => {
      if (r.path.startsWith("/v1/jobs")) return { status: 500, body: { message: echo(r), code: good.secret } };
      if (r.path.startsWith("/v1/assets")) return { status: 413, body: { error: { message: echo(r) } } };
      if (r.search === "?dryRun=true") return { status: 400, body: { reason: echo(r) } };
      if (r.path.startsWith("/v1/generate")) return { status: 403, body: echo(r) };
      return { status: 401, body: { message: echo(r) } };
    });
    await caught(dryRun.priceCheck(client, "model_test-image", { prompt: "x" }));
    await caught(paid.submit(client, "model_test-image", { prompt: "x" }));
    await caught(jobsApi.getJob(client, "job_TEST0001"));
    await caught(jobsApi.listJobs(client, {}));
    const png = new Uint8Array(32);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 2, 0, 0, 0, 2]);
    await caught(assets.uploadReference(client, png, "a.png"));
    keep(await auth.testConnection());
    // 4. A timeout and a redirect on the paid request.
    mock.setFallback(() => ({ hang: true }));
    await caught(paid.submit(client, "model_test-image", { prompt: "x" }));
    mock.setFallback(() => ({ redirect: `https://elsewhere.example/?k=${good.secret}` }));
    await caught(paid.submit(client, "model_test-image", { prompt: "x" }));
    keep(auth.status());
    keep(account.summary());
    keep(account.current());
    keep(await auth.signOut());

    const forbidden = {
      "the key": good.key,
      "the secret": good.secret,
      "the Basic token": basic(good).slice(6),
      "the refused key": bad.key,
      "the refused secret": bad.secret,
      "the refused Basic token": basic(bad).slice(6),
      "a member's email": MEMBER_EMAIL,
      "another key id": OTHER_KEY_ID
    };
    const clean = (where, text) => {
      for (const [what, value] of Object.entries(forbidden)) assert.ok(!String(text).includes(value), `${what} reached ${where}`);
    };
    assert.ok(outputs.length >= 13);
    outputs.forEach((o, i) => clean(`result ${i}`, seen(o)));
    clean("the log", logs.join("\n"));
    // The project id is the panel's to hold (account.current()), never the log's or a file's.
    assert.ok(!logs.join("\n").includes("project_LEAK") && ![...files.files.values()].join("\n").includes("project_LEAK"));
    clean("the recorded error types", recorded.join("\n"));
    for (const [name, text] of files.files) {
      clean(`the file name ${name}`, name);
      clean(`the file ${name}`, text);
    }
    for (const c of store.calls) clean("a credential store entry name", c[1]);
    // Scenario's text still shows, with the values removed.
    const err = outputs.find((o) => o && o.type === "InvalidParameter" && /price check/.test(o.message));
    assert.match(err.scenarioMessage, /^refused Basic \[redacted\] for \[redacted\]:\[redacted\] and \[redacted\]\/\[redacted\]$/);
    // The header went to the API host only, and only with a key being tested.
    assert.deepEqual(mock.elsewhere(), []);
    for (const r of mock.requests) {
      assert.equal(r.origin, API_ORIGIN);
      assert.ok([basic(good), basic(bad)].includes(r.authorization));
    }
  });

  test("a key loaded at start is redacted from error texts before any sign-in in this session", async () => {
    const p = newKeyPair();
    const store = fakeStore();
    const files = fakeFiles();
    await accountMod.createAccount({ store, files }).save(p, {});
    const redactor = createRedactor();
    const account = accountMod.createAccount({ store, files, redactor });
    await account.load();
    const mock = createMockScenario();
    mock.setFallback(() => ({ status: 500, body: { message: `x ${p.key} ${p.secret} ${basic(p)}` } }));
    const client = clientMod.createClient({ fetch: mock.fetch, credentials: () => account.credentials(), sleep: async () => {} });
    await assert.rejects(client.request("GET", "/jobs/job_x"), (e) => e.scenarioMessage === "x [redacted] [redacted] Basic [redacted]");
    assert.equal(redactor.apply(`${p.key}:${p.secret}`), "[redacted]:[redacted]");
  });
});
