"use strict";
// UTF-8 (core/util/utf8.js) against the standard TextEncoder and TextDecoder
// it claims to match: surrogate pairs, lone surrogates, invalid sequences.

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const utf8 = require("../core/util/utf8.js");

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8");

const STRINGS = [
  "",
  "abc",
  "café",
  "€ 100",
  "\u{1F600} smile",
  "a\u{10FFFF}z",
  "😀😀",
  "\ud800", // a lone high surrogate at the end
  "\udc00", // a lone low surrogate
  "\ud800x", // a high surrogate followed by an ordinary character
  "\ud800𐀀", // a lone high, then a pair
  "\udc00\ud800", // reversed pair: both lone
  "x\udfffy",
  "\u0000\u007f\u0080߿ࠀ￿",
  "  "
];

describe("m3: UTF-8", () => {
  test("encode gives the same bytes as TextEncoder, a lone surrogate becoming U+FFFD", () => {
    for (const s of STRINGS) assert.deepEqual(utf8.encode(s), new Uint8Array(enc.encode(s)), JSON.stringify(s));
    assert.deepEqual([...utf8.encode("\ud800")], [0xef, 0xbf, 0xbd]);
    assert.deepEqual([...utf8.encode("\u{1F600}")], [0xf0, 0x9f, 0x98, 0x80]);
  });

  test("decode of encode returns the string, with lone surrogates replaced", () => {
    for (const s of STRINGS) assert.equal(utf8.decode(utf8.encode(s)), s.toWellFormed ? s.toWellFormed() : dec.decode(enc.encode(s)), JSON.stringify(s));
  });

  test("decode matches TextDecoder on invalid sequences: overlong forms, encoded surrogates, bytes past U+10FFFF, truncated sequences", () => {
    const corpus = [
      [0xc0, 0x80],
      [0xc1, 0xbf],
      [0xe0, 0x80, 0x80],
      [0xe0, 0x9f, 0xbf],
      [0xed, 0xa0, 0x80],
      [0xed, 0xbf, 0xbf],
      [0xf0, 0x80, 0x80, 0x80],
      [0xf4, 0x90, 0x80, 0x80],
      [0xf5, 0x80],
      [0xff],
      [0x80],
      [0xe2, 0x82],
      [0xe2, 0x82, 0x41],
      [0xf0, 0x9f, 0x98],
      [0x41, 0xf0, 0x9f, 0x42],
      [0xc3]
    ];
    for (const c of corpus) {
      const b = new Uint8Array(c);
      assert.equal(utf8.decode(b), dec.decode(b), JSON.stringify(c));
    }
  });

  test("decode matches TextDecoder on a thousand random byte strings", () => {
    let x = 99;
    for (let n = 0; n < 1000; n++) {
      const b = new Uint8Array(n % 23);
      for (let i = 0; i < b.length; i++) {
        x = (x * 1103515245 + 12345) >>> 0;
        b[i] = x >>> 24;
      }
      assert.equal(utf8.decode(b), dec.decode(b));
    }
  });

  test("a text longer than one internal chunk of 8192 units decodes whole", () => {
    const s = "\u{1F600}aé".repeat(5000);
    assert.equal(utf8.decode(utf8.encode(s)), s);
  });

  test("encode refuses a non-string and decode a non-byte array", () => {
    assert.throws(() => utf8.encode(42), TypeError);
    assert.throws(() => utf8.encode(null), TypeError);
    assert.throws(() => utf8.decode("abc"), TypeError);
    assert.throws(() => utf8.decode([0x41]), TypeError);
  });
});
