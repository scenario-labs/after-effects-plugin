"use strict";
// Error classification (core/scenario/errors.js): every status and body
// shape the code tells apart, Retry-After, one-line messages, network errors.

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const errorsMod = require("../core/scenario/errors.js");
const API = require("../shared/scenario-api.json");

const { fromResponse, readBody, retryAfter, networkError, timeoutError, oneLine, ScenarioError } = errorsMod;

function headers(map) {
  return { get: (n) => (Object.prototype.hasOwnProperty.call(map, n) ? map[n] : null) };
}

describe("m3: Scenario errors", () => {
  test("401 is Unauthorized, 403 Forbidden, 429 RateLimited, and every other status Internal with Scenario's text", () => {
    const want = { 400: "Internal", 401: "Unauthorized", 402: "Internal", 403: "Forbidden", 404: "Internal", 409: "Internal", 413: "Internal", 422: "Internal", 429: "RateLimited", 500: "Internal", 502: "Internal", 503: "Internal", 504: "Internal", 302: "Internal", 418: "Internal" };
    for (const [status, type] of Object.entries(want)) {
      const e = fromResponse(Number(status), { reason: "why" });
      assert.equal(e.type, type, status);
      assert.equal(e.status, Number(status));
      assert.equal(e.message, `Scenario answered HTTP ${status}: why`);
      assert.ok(e instanceof Error && e instanceof ScenarioError);
    }
  });

  test("the unknown-key text at 403 is Unauthorized, and only at its status", () => {
    assert.equal(fromResponse(403, { reason: "Given APIKey does not exists" }).type, "Unauthorized");
    assert.equal(fromResponse(403, { reason: "given apikey DOES NOT exists!" }).type, "Unauthorized", "matched without case, as a substring");
    assert.equal(fromResponse(404, { reason: "Given APIKey does not exists" }).type, "Internal");
    for (const e of API.known_errors.texts) assert.equal(errorsMod.typeForText(e.status, e.text), e.type);
  });

  test("the body's text is read from reason, message, a nested error, error_description or an error string, and a code is kept", () => {
    assert.deepEqual(readBody({ reason: "r", message: "m" }), { code: null, message: "r" });
    assert.deepEqual(readBody({ message: "m" }), { code: null, message: "m" });
    assert.deepEqual(readBody({ error: { message: "n", code: "c1" } }), { code: "c1", message: "n" });
    assert.deepEqual(readBody({ error: "plain" }), { code: null, message: "plain" });
    assert.deepEqual(readBody({ error_description: "d" }), { code: null, message: "d" });
    assert.deepEqual(readBody({ status: 400, code: "bad", message: "Odd" }), { code: "bad", message: "Odd" });
    assert.deepEqual(readBody({ reason: "   ", message: "second" }), { code: null, message: "second" });
    assert.deepEqual(readBody("text body"), { code: null, message: "text body" });
    assert.deepEqual(readBody(null), { code: null, message: null });
    assert.deepEqual(readBody({ reason: 5 }), { code: null, message: null });
    const e = fromResponse(400, { code: "bad", message: "Odd shape" });
    assert.equal(e.message, "Scenario answered HTTP 400: Odd shape (bad)");
    assert.equal(e.code, "bad");
  });

  test("an answer with no text says only its status", () => {
    const e = fromResponse(500, {});
    assert.equal(e.message, "Scenario answered HTTP 500");
    assert.equal(e.scenarioMessage, null);
  });

  test("Scenario's text becomes one line without control characters, capped at 300 characters, and passes through the cleaner first", () => {
    const e = fromResponse(400, { reason: "a\nb\u0000c\u007f\td   e" });
    assert.equal(e.scenarioMessage, "a b c d e");
    const long = fromResponse(400, { message: "x".repeat(1000) });
    assert.equal(long.scenarioMessage.length, 300);
    assert.ok(long.scenarioMessage.endsWith("..."));
    const cleaned = fromResponse(403, { reason: "key api_TESTKEY000", code: "api_TESTKEY000" }, null, (t) => t.split("api_TESTKEY000").join("[redacted]"));
    assert.equal(cleaned.scenarioMessage, "key [redacted]");
    assert.equal(cleaned.code, "[redacted]");
    assert.equal(oneLine("  a  b "), "a b");
  });

  test("Retry-After is read on a 429 as seconds or as an HTTP date, and ignored otherwise", () => {
    assert.equal(fromResponse(429, {}, headers({ "retry-after": "7" })).retryAfterS, 7);
    assert.equal(fromResponse(429, {}, headers({ "retry-after": " 12 " })).retryAfterS, 12);
    assert.equal(fromResponse(429, {}, headers({})).retryAfterS, null);
    assert.equal(fromResponse(503, {}, headers({ "retry-after": "7" })).retryAfterS, null);
    const now = Date.parse("2026-11-26T10:00:00Z");
    assert.equal(retryAfter(headers({ "retry-after": "Thu, 26 Nov 2026 10:00:09 GMT" }), now), 9);
    assert.equal(retryAfter(headers({ "retry-after": "Thu, 26 Nov 2026 09:00:00 GMT" }), now), 0, "a date in the past waits 0 s");
    for (const bad of ["soon", ""]) assert.equal(retryAfter(headers({ "retry-after": bad }), now), null, bad);
    // Date.parse reads "-5" and "1.5" as dates long past: 0 s, which the
    // client and paid.js both replace with their default wait.
    for (const odd of ["-5", "1.5"]) assert.ok([null, 0].includes(retryAfter(headers({ "retry-after": odd }), now)), odd);
    assert.equal(retryAfter(null), null);
    assert.equal(retryAfter({ get: () => { throw new Error("x"); } }), null);
    assert.equal(retryAfter({}), null);
  });

  test("a network failure is Offline with a fixed text, and a refused redirect is told apart", () => {
    const off = networkError(new TypeError("fetch failed", { cause: new Error("ECONNREFUSED 10.0.0.1") }));
    assert.equal(off.type, "Offline");
    assert.equal(off.message, "No connection to Scenario.");
    const redir = networkError(new TypeError("fetch failed", { cause: new Error("unexpected redirect") }));
    assert.equal(redir.type, "Internal");
    assert.match(redir.message, /does not follow redirects/);
    assert.equal(networkError(null).type, "Offline");
    const t = timeoutError(60000);
    assert.equal(t.type, "Offline");
    assert.equal(t.message, "Scenario did not answer within 60 s.");
  });

  test("a ScenarioError prints as its type and message, and its extras default to null", () => {
    const e = new ScenarioError("Forbidden", "no");
    assert.equal(String(e), "Forbidden: no");
    assert.equal(e.name, "ScenarioError");
    assert.deepEqual([e.status, e.code, e.scenarioMessage, e.retryAfterS], [null, null, null, null]);
  });
});
