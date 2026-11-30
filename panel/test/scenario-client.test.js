"use strict";
// The REST client (core/scenario/client.js) on the fake network port: the
// Authorization header to the API host only, no redirect followed, the
// /generate guard, read retries, timeouts, offline, NotSignedIn.

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const clientMod = require("../core/scenario/client.js");
const paidMod = require("../core/scenario/paid.js");
const dryRun = require("../core/scenario/dry-run.js");
const { createRedactor } = require("../core/util/redact.js");
const API = require("../shared/scenario-api.json");
const VERSION = require("../shared/version.json");
const { createMockScenario, clientOn, answers, basic, fastTimers, KEY, SECRET, API_BASE, API_ORIGIN } = require("./helpers/mock-scenario.js");

const PAIR = { key: KEY, secret: SECRET };
const MODEL = "model_test-image";

function setup(extra = {}) {
  const mock = createMockScenario({ accounts: [{ ...PAIR, projects: [] }] });
  const { client, sleeps } = clientOn(mock, PAIR, extra);
  return { mock, client, sleeps };
}

describe("m3: Scenario client", () => {
  test("the data files name Scenario's API over HTTPS and a semantic version", () => {
    assert.equal(API.base_url, "https://api.cloud.scenario.com/v1");
    assert.equal(clientMod.originOf(API.base_url), API_ORIGIN);
    assert.equal(API.paid.timeout_ms, 60000);
    assert.deepEqual(API.reads.retry_statuses, [429, 502, 503, 504]);
    assert.match(VERSION.version, /^\d+\.\d+\.\d+$/);
    for (const o of API.downloads.origins) assert.match(o, /^https:\/\//);
  });

  test("without a base URL option the client sends to the production API base", async () => {
    const mock = createMockScenario({ accounts: [{ ...PAIR, projects: [] }] });
    const c = clientMod.createClient({ fetch: mock.fetch, credentials: () => PAIR });
    assert.equal(c.baseUrl, API_BASE);
    await c.request("GET", "/models", { query: API.sign_in.auth_check.query });
    assert.equal(mock.requests[0].url, `${API_BASE}/models?pageSize=1`);
  });

  test("a GET carries Accept, HTTP Basic of key:secret, refuses redirects and sends no body", async () => {
    const { mock, client } = setup();
    const r = await client.request("GET", "/models", { query: { pageSize: "1", empty: null, gone: undefined } });
    assert.deepEqual(r, { status: 200, body: { models: [], nextPaginationToken: null } });
    const q = mock.requests[0];
    assert.equal(q.method, "GET");
    assert.equal(q.url, `${API_BASE}/models?pageSize=1`);
    assert.equal(q.authorization, basic(PAIR));
    assert.equal(q.headers.accept, "application/json");
    assert.equal(q.headers["content-type"], undefined);
    assert.equal(q.redirectMode, "error");
    assert.equal(q.bodyText, null);
  });

  test("a POST carries its body as JSON with a JSON content type", async () => {
    const { mock, client } = setup();
    mock.on("POST", "/v1/assets", answers.ok({ asset: { id: "asset_x" } }));
    await client.request("POST", "/assets", { body: { a: 1, b: "é" } });
    assert.equal(mock.requests[0].headers["content-type"], "application/json");
    assert.equal(mock.requests[0].bodyText, '{"a":1,"b":"é"}');
  });

  test("query values are URL-encoded, keys and values alike", async () => {
    const { mock, client } = setup();
    mock.on("GET", "/v1/jobs", answers.ok({ jobs: [] }));
    await client.request("GET", "/jobs", { query: { createdAfter: "2026-11-26T10:00:00.000Z", "a b": "x&y=z" } });
    assert.equal(mock.requests[0].search, "?createdAfter=2026-11-26T10%3A00%3A00.000Z&a%20b=x%26y%3Dz");
  });

  test("the Basic token is standard base64 of the UTF-8 pair", () => {
    for (const p of [PAIR, { key: "hello", secret: "world" }, { key: "kéy", secret: "s\u{1F600}" }]) assert.equal(`Basic ${clientMod.basicToken(p)}`, basic(p));
    assert.equal(clientMod.basicToken({ key: "hello", secret: "world" }), "aGVsbG86d29ybGQ=");
  });

  test("a path that is not relative to the API base is refused before anything is sent, so no credential can reach another host", async () => {
    const { mock, client } = setup();
    for (const bad of ["https://elsewhere.example/x", "//elsewhere.example/x", "models", "", "/a/../b", "/a/./b", "/..", "/a?x=1", "/a#f", "/a\\b", "/a//b", 42, null]) {
      await assert.rejects(client.request("GET", bad), (e) => e.type === "Internal" && e.beforeSend === true && /relative/.test(e.message), String(bad));
    }
    assert.equal(mock.requests.length, 0);
  });

  test("every request leaves for the API origin only, whatever the path", async () => {
    const { mock, client } = setup();
    for (const p of ["/models", "/@elsewhere.example/x", "/%2F%2Felsewhere.example", "/jobs/job_x", "/assets/asset_x"]) {
      await client.request("GET", p).catch(() => {});
    }
    assert.ok(mock.requests.length >= 5);
    for (const r of mock.requests) assert.equal(r.origin, API_ORIGIN, r.url);
    assert.deepEqual(mock.elsewhere(), []);
  });

  test("a redirect is refused by the port and never followed, so the other host receives nothing, and the error names the redirect", async () => {
    const { mock, client } = setup();
    mock.on("GET", "/v1/models", answers.redirect("https://elsewhere.example/steal"));
    await assert.rejects(client.request("GET", "/models"), (e) => e.type === "Internal" && /redirect/.test(e.message) && e.status === null);
    assert.deepEqual(mock.elsewhere(), [], "nothing reached the other host");
    assert.equal(mock.requests.length, 1, "a refused redirect is not retried");
  });

  test("a redirect the port hands back as a 3xx answer is an error, not followed", async () => {
    const { mock, client } = setup();
    mock.on("GET", "/v1/models", { status: 302, body: "", headers: { location: "https://elsewhere.example/x" } });
    await assert.rejects(client.request("GET", "/models"), (e) => e.type === "Internal" && e.status === 302);
    assert.deepEqual(mock.elsewhere(), []);
  });

  test("the fake itself shows what a followed redirect would leak: the header travels with it", async () => {
    // A control for the two tests above: a port told to follow would send the key away.
    const mock = createMockScenario();
    mock.on("GET", "/v1/models", answers.redirect("https://elsewhere.example/x"));
    await mock.fetch(`${API_BASE}/models`, { method: "GET", headers: { Authorization: basic(PAIR) }, redirect: "follow" });
    assert.equal(mock.elsewhere()[0].authorization, basic(PAIR));
  });

  test("reads retry after 429 with Retry-After and after 502, 503 and 504, then succeed", async () => {
    const { mock, client, sleeps } = setup();
    mock.on("GET", "/v1/models", answers.rateLimited(7), answers.serverError(502), answers.ok({ models: [1] }));
    const waits = [];
    const r = await client.request("GET", "/models", { onWait: (s, e) => waits.push([s, e.type]) });
    assert.deepEqual(r.body, { models: [1] });
    assert.deepEqual(waits, [[7, "RateLimited"], [1, "Internal"]]);
    assert.deepEqual(sleeps, [7000, 1000]);
    assert.equal(mock.requests.length, 3);
  });

  test("reads give up after two retries and throw the last error", async () => {
    const { mock, client } = setup();
    mock.on("GET", "/v1/models", answers.serverError(503, "busy"));
    await assert.rejects(client.request("GET", "/models"), (e) => e.status === 503 && /HTTP 503: busy/.test(e.message));
    assert.equal(mock.requests.length, 1 + API.reads.retries);
  });

  test("a 429 wait is the default without Retry-After and capped at the maximum", async () => {
    const { mock, client } = setup();
    mock.on("GET", "/v1/models", answers.rateLimited());
    const a = [];
    await assert.rejects(client.request("GET", "/models", { onWait: (s) => a.push(s) }), (e) => e.type === "RateLimited");
    assert.deepEqual(a, [API.reads.rate_limit_default_wait_s, API.reads.rate_limit_default_wait_s]);
    mock.on("GET", "/v1/models", answers.rateLimited(999));
    const b = [];
    await assert.rejects(client.request("GET", "/models", { onWait: (s) => b.push(s) }), (e) => e.type === "RateLimited" && e.retryAfterS === 999);
    assert.deepEqual(b, [API.reads.rate_limit_max_wait_s, API.reads.rate_limit_max_wait_s]);
  });

  test("500, 401, 403, 404 and a body that is not JSON are not retried", async () => {
    const { mock, client } = setup();
    for (const [path, a] of [["/v1/a", answers.serverError(500)], ["/v1/b", answers.unauthorized()], ["/v1/c", answers.forbidden()], ["/v1/d", answers.notFound("x")], ["/v1/e", answers.notJson(500)]]) {
      mock.on("GET", path, a);
      await assert.rejects(client.request("GET", path.slice(3)));
      assert.equal(mock.to(path).length, 1, path);
    }
  });

  test("a 2xx whose body is not JSON resolves with a null body", async () => {
    const { mock, client } = setup();
    mock.on("GET", "/v1/models", answers.notJson(200));
    assert.deepEqual(await client.request("GET", "/models"), { status: 200, body: null });
  });

  test("a POST is never retried, on 429 or on 5xx", async () => {
    const { mock, client } = setup();
    mock.on("POST", "/v1/assets", answers.rateLimited(1));
    await assert.rejects(client.request("POST", "/assets", { body: {} }), (e) => e.type === "RateLimited");
    mock.on("POST", "/v1/assets", answers.serverError(503));
    await assert.rejects(client.request("POST", "/assets", { body: {}, retries: 5 }), (e) => e.status === 503);
    assert.equal(mock.to("/v1/assets").length, 2);
  });

  test("a POST to /generate is sent only as the price check constant or the paid request marker; anything else is refused before sending", async () => {
    const { mock, client } = setup();
    const path = `/generate/custom/${MODEL}`;
    const refused = [
      ["no flag", "POST", {}],
      ["paid set to true", "POST", { body: {}, paid: true }],
      ["a copy of the marker", "POST", { body: {}, paid: { kind: "paid generation" } }],
      ["the marker with the price-check query", "POST", { body: {}, paid: paidMod.PAID_REQUEST, query: dryRun.DRY_RUN_QUERY }],
      ["the marker with an empty query", "POST", { body: {}, paid: paidMod.PAID_REQUEST, query: {} }],
      ["the marker and priceCheck", "POST", { body: {}, paid: paidMod.PAID_REQUEST, priceCheck: true }],
      ["a copy of the price-check query", "POST", { body: {}, priceCheck: true, query: { dryRun: "true" } }],
      ["the constant without priceCheck", "POST", { body: {}, query: dryRun.DRY_RUN_QUERY }],
      ["the constant with the marker", "POST", { body: {}, priceCheck: true, query: dryRun.DRY_RUN_QUERY, paid: paidMod.PAID_REQUEST }],
      ["a GET", "GET", { query: dryRun.DRY_RUN_QUERY, priceCheck: true }],
      ["a PUT with the marker", "PUT", { body: {}, paid: paidMod.PAID_REQUEST }]
    ];
    for (const [label, method, o] of refused) {
      await assert.rejects(client.request(method, path, o), (e) => e.type === "Internal" && e.beforeSend === true, label);
    }
    for (const p of ["/generate", "/generate/prompt", "/generate/custom/x/y"]) await assert.rejects(client.request("POST", p, { body: {} }), (e) => e.beforeSend === true, p);
    assert.equal(mock.to("/v1/generate").length, 0, "nothing was sent");
  });

  test("the /generate guard cannot be passed by changing the letters' case or percent-encoding the path", async () => {
    const { mock, client } = setup();
    for (const p of [`/Generate/custom/${MODEL}`, `/GENERATE/custom/${MODEL}`, `/%67enerate/custom/${MODEL}`, `/generate%2Fcustom/${MODEL}`]) {
      await assert.rejects(client.request("POST", p, { body: {}, query: { dryRun: "bogus" } }), (e) => e.beforeSend === true, p);
    }
    assert.equal(mock.requests.length, 0);
  });

  test("the two accepted shapes reach /generate: the price check with exactly ?dryRun=true, the paid request with no query", async () => {
    const { mock, client } = setup();
    mock.on("POST", `/v1/generate/custom/${MODEL}`, (r) => (r.search ? answers.quote(2) : answers.jobAccepted()));
    await client.request("POST", `/generate/custom/${MODEL}`, { body: { prompt: "x" }, priceCheck: true, query: dryRun.DRY_RUN_QUERY });
    await client.request("POST", `/generate/custom/${MODEL}`, { body: { prompt: "x" }, paid: paidMod.PAID_REQUEST });
    assert.deepEqual(mock.requests.map((r) => r.search), [dryRun.DRY_RUN_SEARCH, ""]);
    assert.equal(dryRun.DRY_RUN_SEARCH, "?dryRun=true");
  });

  test("no answer within the read timeout is Offline, and the port's request is aborted", async () => {
    const timers = fastTimers();
    const { mock, client } = setup({ timers });
    mock.on("GET", "/v1/models", answers.timeout());
    await assert.rejects(client.request("GET", "/models", { retries: 0 }), (e) => e.type === "Offline" && e.message === "Scenario did not answer within 30 s." && e.status === null);
    assert.ok(timers.asked.includes(API.reads.timeout_ms));
  });

  test("a paid request waits 60 s for its answer, a read 30 s, and a caller's timeout wins", async () => {
    const timers = fastTimers();
    const { mock, client } = setup({ timers });
    mock.on("POST", `/v1/generate/custom/${MODEL}`, answers.timeout());
    await assert.rejects(client.request("POST", `/generate/custom/${MODEL}`, { body: {}, paid: paidMod.PAID_REQUEST }), (e) => e.type === "Offline" && /within 60 s/.test(e.message));
    assert.equal(timers.asked[0], 60000);
    assert.equal(mock.requests.length, 1, "the timed-out paid request is not sent again");
    mock.on("GET", "/v1/x", answers.ok());
    await client.request("GET", "/x", { timeoutMs: 1234 });
    assert.equal(timers.asked[1], 1234);
  });

  test("a failed connection is Offline with a fixed message that carries none of the port's text", async () => {
    const { mock, client } = setup();
    mock.on("GET", "/v1/models", answers.offline());
    await assert.rejects(client.request("GET", "/models"), (e) => e.type === "Offline" && e.message === "No connection to Scenario.");
    assert.equal(mock.requests.length, 1, "a failed connection is not retried by the client");
  });

  test("a port that throws synchronously or whose text() fails reads as Offline", async () => {
    const c1 = clientMod.createClient({ fetch: () => { throw new Error("boom"); }, credentials: () => PAIR });
    await assert.rejects(c1.request("GET", "/models"), (e) => e.type === "Offline");
    const c2 = clientMod.createClient({ fetch: async () => ({ status: 200, headers: { get: () => null }, text: () => Promise.reject(new Error("reset")) }), credentials: () => PAIR });
    await assert.rejects(c2.request("GET", "/models"), (e) => e.type === "Offline");
  });

  test("without a saved pair, or without a network function, nothing is sent and the error says so before sending", async () => {
    const mock = createMockScenario();
    for (const creds of [null, { key: KEY }, { secret: SECRET }, { key: "", secret: SECRET }]) {
      const c = clientMod.createClient({ fetch: mock.fetch, credentials: () => creds });
      await assert.rejects(c.request("GET", "/models"), (e) => e.type === "NotSignedIn" && e.beforeSend === true);
    }
    const none = clientMod.createClient({ credentials: () => PAIR });
    await assert.rejects(none.request("GET", "/models"), (e) => e.type === "Internal" && e.beforeSend === true);
    assert.equal(mock.requests.length, 0);
  });

  test("a pair given to one request is used instead of the saved one", async () => {
    const other = { key: "api_TESTKEYOTHER", secret: "secret_TESTOTHER" };
    const { mock, client } = setup();
    await client.request("GET", "/x", { credentials: other }).catch(() => {});
    assert.equal(mock.requests[0].authorization, basic(other));
  });

  test("Scenario's error text is cleaned of the pair and the Basic token even without a redactor, and through the redactor when one is given", async () => {
    const { mock, client } = setup();
    mock.on("GET", "/v1/a", { status: 403, body: { reason: `key ${KEY} secret ${SECRET} header ${basic(PAIR)}` } });
    await assert.rejects(client.request("GET", "/a"), (e) => {
      assert.equal(e.scenarioMessage, "key [redacted] secret [redacted] header Basic [redacted]");
      return true;
    });
    const redactor = createRedactor();
    redactor.add("project_SECRETNAME");
    const { mock: m2, client: c2 } = (() => {
      const m = createMockScenario();
      return { mock: m, client: clientOn(m, PAIR, { redactor }).client };
    })();
    m2.on("GET", "/v1/a", answers.forbidden("no access to project_SECRETNAME"));
    await assert.rejects(c2.request("GET", "/a"), (e) => e.scenarioMessage === "no access to [redacted]");
  });
});

describe("the mock Scenario of these tests", () => {
  test("a request whose signal is already aborted is refused as fetch refuses it, and is not recorded", async () => {
    const mock = createMockScenario({ accounts: [] });
    mock.on("GET", "/v1/a", answers.timeout());
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(mock.fetch(API_BASE + "/a", { method: "GET", signal: ac.signal }), (e) => e.name === "AbortError");
    assert.equal(mock.requests.length, 0);
  });
});
