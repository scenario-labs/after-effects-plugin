"use strict";
// Canonical JSON in the style of RFC 8785 (core/util/canonical-json.js):
// key order by UTF-16 code units, ECMAScript numbers, escapes, refusals.

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const cj = require("../core/util/canonical-json.js");

describe("m3: canonical JSON", () => {
  test("object keys are sorted and no whitespace is written, at every depth", () => {
    assert.equal(cj.stringify({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: null } }), '{"a":{"c":null,"d":[3,{"y":2,"z":1}]},"b":1}');
    assert.equal(cj.stringify({ b: 1, a: 2 }), cj.stringify({ a: 2, b: 1 }));
  });

  test("keys are compared by UTF-16 code units, so an astral character sorts before U+FB01", () => {
    // Code point order would put U+FB01 first; RFC 8785 sorts by UTF-16 units (0xD83D < 0xFB01).
    const obj = { "ﬁ": 1, "\u{1F600}": 2, "é": 3, z: 4, Z: 5, "": 6 };
    assert.equal(cj.stringify(obj), '{"":6,"Z":5,"z":4,"é":3,"\u{1F600}":2,"ﬁ":1}');
  });

  test("numbers are written as ECMAScript prints them, as in the RFC 8785 example", () => {
    assert.equal(cj.stringify([333333333.33333329, 1e30, 4.5, 2e-3, 0.000000000000000000000000001]), "[333333333.3333333,1e+30,4.5,0.002,1e-27]");
    assert.equal(cj.stringify([-0, 0, 1e21, 1e-7, 0.1 + 0.2, -1.5, 100]), "[0,0,1e+21,1e-7,0.30000000000000004,-1.5,100]");
  });

  test("non-finite numbers are refused", () => {
    for (const bad of [NaN, Infinity, -Infinity, { a: NaN }, [1, Infinity]]) assert.throws(() => cj.stringify(bad), /non-finite/);
  });

  test("strings are escaped as JSON.stringify does, lone surrogates included", () => {
    let all = "";
    for (let c = 0; c < 0x80; c++) all += String.fromCharCode(c);
    for (const s of [all, "  ", "\ud800", "\udc00x", "a😀b", "\ud83d😀", 'q"\\']) {
      assert.equal(cj.stringify(s), JSON.stringify(s), JSON.stringify(s));
    }
    assert.equal(cj.stringify("\ud800"), '"\\ud800"');
  });

  test("undefined members are left out, while undefined in an array, functions, dates and class instances are refused", () => {
    assert.equal(cj.stringify({ a: undefined, b: 1 }), '{"b":1}');
    assert.throws(() => cj.stringify([1, undefined]), /undefined/);
    assert.throws(() => cj.stringify({ f() {} }), /unsupported/);
    assert.throws(() => cj.stringify(new Date(0)), /plain objects/);
    assert.throws(() => cj.stringify(new Map()), /plain objects/);
    assert.throws(() => cj.stringify(10n), /unsupported/);
    assert.equal(cj.stringify(Object.assign(Object.create(null), { b: true, a: false })), '{"a":false,"b":true}');
  });

  test("hash is the SHA-256 of the canonical text in UTF-8", () => {
    const v = { prompt: "café \u{1F600}", n: 2, list: [1, "x"] };
    assert.equal(cj.hash(v), crypto.createHash("sha256").update(Buffer.from(cj.stringify(v), "utf8")).digest("hex"));
    assert.equal(cj.hash({ a: 1, b: 2 }), cj.hash({ b: 2, a: 1 }));
  });
});
