"use strict";
// SHA-256 in plain JavaScript (core/util/sha256.js) against the FIPS 180-4
// vectors and Node's own hash, whole and fed in pieces.

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const sha = require("../core/util/sha256.js");
const utf8 = require("../core/util/utf8.js");

function hex(text) {
  return sha.toHex(sha.sha256(utf8.encode(text)));
}

function nodeHex(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function bytesOf(n, seed = 7) {
  const out = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

describe("m3: SHA-256", () => {
  test("the empty input hashes to the published FIPS 180-4 value", () => {
    assert.equal(hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });

  test("the one-block input abc hashes to the published value", () => {
    assert.equal(hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  test("the 448-bit two-block input hashes to the published value", () => {
    assert.equal(hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"), "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
  });

  test("the 896-bit multi-block input hashes to the published value", () => {
    const t = "abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu";
    assert.equal(hex(t), "cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1");
  });

  test("a million letters a hash to the published value", () => {
    assert.equal(sha.toHex(sha.sha256(new Uint8Array(1000000).fill(0x61))), "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
  });

  test("every length from 0 to 200 bytes, across the 55, 56 and 64 byte padding edges, matches Node's hash", () => {
    for (let n = 0; n <= 200; n++) {
      const b = bytesOf(n, n + 1);
      assert.equal(sha.toHex(sha.sha256(b)), nodeHex(b), `length ${n}`);
    }
  });

  test("feeding the input in pieces of any size gives the same digest as one update", () => {
    const b = bytesOf(1000);
    const want = nodeHex(b);
    for (const piece of [1, 3, 63, 64, 65, 127, 500]) {
      const h = new sha.Sha256();
      for (let i = 0; i < b.length; i += piece) h.update(b.subarray(i, i + piece));
      assert.equal(sha.toHex(h.digest()), want, `pieces of ${piece}`);
    }
  });

  test("a second digest, an update after the digest and a non-byte input are refused", () => {
    const h = new sha.Sha256().update(new Uint8Array([1]));
    h.digest();
    assert.throws(() => h.digest(), /digest called twice/);
    assert.throws(() => h.update(new Uint8Array([2])), /update after digest/);
    assert.throws(() => sha.sha256("abc"), TypeError);
    assert.throws(() => sha.sha256([1, 2, 3]), TypeError);
  });

  test("toHex writes two lowercase digits per byte", () => {
    assert.equal(sha.toHex(new Uint8Array([0, 1, 15, 16, 255])), "00010f10ff");
  });
});
