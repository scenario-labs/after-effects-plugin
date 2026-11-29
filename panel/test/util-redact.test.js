"use strict";
// The redactor (core/util/redact.js): exact values out of any text.

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const { createRedactor, MARK } = require("../core/util/redact.js");
const { KEY, SECRET } = require("./helpers/mock-scenario.js");

describe("m3: redactor", () => {
  test("every occurrence of a tracked value is replaced by the mark", () => {
    const r = createRedactor();
    r.add(KEY);
    r.add(SECRET);
    assert.equal(r.apply(`${KEY}:${SECRET} and ${KEY}`), `${MARK}:${MARK} and ${MARK}`);
    assert.equal(MARK, "[redacted]");
  });

  test("a value that contains another is removed whole, whatever the order they were added in", () => {
    const r = createRedactor();
    r.add("abcd");
    r.add("xxabcdyy");
    assert.equal(r.apply("1 xxabcdyy 2 abcd"), `1 ${MARK} 2 ${MARK}`);
  });

  test("values shorter than four characters and non-strings are not tracked", () => {
    const r = createRedactor();
    r.add("abc");
    r.add(12345);
    r.add(null);
    assert.equal(r.apply("abc 12345"), "abc 12345");
  });

  test("a removed value is no longer redacted, and apply turns any value into text", () => {
    const r = createRedactor();
    r.add(KEY);
    r.add(KEY);
    r.remove(KEY);
    assert.equal(r.apply(KEY), KEY);
    assert.equal(r.apply(42), "42");
    assert.equal(r.apply(null), "null");
  });
});
