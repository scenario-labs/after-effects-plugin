"use strict";
// base64url without padding, and standard base64 for the Basic header
// (core/util/base64url.js), against Node's Buffer.

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const b64 = require("../core/util/base64url.js");

function bytesOf(n) {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = (i * 151 + 7) & 255;
  return out;
}

describe("m3: base64url", () => {
  test("encode matches Buffer for every length from 0 to 64, so every padding length is covered", () => {
    for (let n = 0; n <= 64; n++) {
      const b = bytesOf(n);
      assert.equal(b64.encode(b), Buffer.from(b).toString("base64url"), `length ${n}`);
      assert.equal(b64.encodeStandard(b), Buffer.from(b).toString("base64"), `standard, length ${n}`);
    }
  });

  test("decode of encode returns the same bytes for every length, and for all 256 byte values", () => {
    for (let n = 0; n <= 64; n++) assert.deepEqual(b64.decode(b64.encode(bytesOf(n))), bytesOf(n));
    const all = new Uint8Array(256).map((_, i) => i);
    assert.deepEqual(b64.decode(b64.encode(all)), all);
    assert.deepEqual(b64.decodeStandard(b64.encodeStandard(all)), all);
  });

  test("the RFC 4648 vectors encode as published, without padding", () => {
    const vectors = { "": "", f: "Zg", fo: "Zm8", foo: "Zm9v", foob: "Zm9vYg", fooba: "Zm9vYmE", foobar: "Zm9vYmFy" };
    for (const [plain, coded] of Object.entries(vectors)) {
      assert.equal(b64.encode(new Uint8Array(Buffer.from(plain))), coded);
      assert.equal(Buffer.from(b64.decode(coded)).toString(), plain);
    }
  });

  test("decode refuses padding, the standard alphabet, impossible lengths, non-zero trailing bits and other characters", () => {
    for (const bad of ["Zg==", "Zg=", "+/+/", "a+b/", "Z", "Zm9vY", "Zh", "Zm9", "Zm 9v", "Zm9v\n", "éé", "Zm9v!", 42, null]) {
      assert.equal(b64.decode(bad), null, JSON.stringify(bad));
    }
    // The canonical neighbours of the refused trailing-bit forms are accepted.
    assert.deepEqual([...b64.decode("Zg")], [0x66]);
    assert.deepEqual([...b64.decode("Zm8")], [0x66, 0x6f]);
  });

  test("decodeStandard reads standard base64 with or without padding and with line breaks, and refuses the url alphabet", () => {
    const b = bytesOf(50);
    const std = Buffer.from(b).toString("base64");
    assert.deepEqual(b64.decodeStandard(std), b);
    assert.deepEqual(b64.decodeStandard(std.replace(/=+$/, "")), b);
    assert.deepEqual(b64.decodeStandard(std.slice(0, 20) + "\r\n" + std.slice(20)), b);
    assert.equal(b64.decodeStandard("ab-_"), null);
    assert.equal(b64.decodeStandard(5), null);
  });

  test("encode refuses anything but bytes", () => {
    assert.throws(() => b64.encode("abc"), TypeError);
    assert.throws(() => b64.encode([1, 2]), TypeError);
  });
});
