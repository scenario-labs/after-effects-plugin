"use strict";
// Reading a pasted key and secret (core/auth/split.js; SPEC 5.2: "pasting
// key:secret or two lines fills both").

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const split = require("../core/auth/split.js");
const { KEY, SECRET } = require("./helpers/mock-scenario.js");

const K = KEY;
const S = SECRET;

describe("m3: pasted key parser", () => {
  test("key:secret, two lines, labeled lines, a space or a tab all split into the key and the secret", () => {
    const want = { key: K, secret: S };
    for (const text of [
      `${K}:${S}`,
      `  ${K}:${S}\n`,
      `${K} : ${S}`,
      `${K}\t:\t${S}`,
      `${K}\n${S}`,
      `${K}\r\n${S}\r\n`,
      `\n\n${K}\n\n${S}\n\n`,
      `  ${K}  \n  ${S}  `,
      `API key: ${K}\nAPI secret: ${S}`,
      `Key: ${K}\nSecret: ${S}`,
      `key id = ${K}\nsecret=${S}`,
      `api_key: ${K}\napi-secret: ${S}`,
      `KEY_ID: ${K}\nSECRET: ${S}`,
      `${K} ${S}`,
      `${K}\t${S}`,
      `${K}    ${S}`
    ]) {
      assert.deepEqual(split.splitPair(text), want, JSON.stringify(text));
    }
  });

  test("a secret holding a colon keeps it, the first colon splitting", () => {
    assert.deepEqual(split.splitPair(`${K}:abc:def`), { key: K, secret: "abc:def" });
  });

  test("text that is not exactly one key and one secret does not split", () => {
    for (const text of [K, "", "   ", "\n\n", `${K}:`, `:${S}`, ":", `${K} :`, "a b c", `${K} ${S} extra`, `${K}\n${S}\nthird`, `Key:\nSecret:`, `${K} x\n${S}`, null, undefined, 42, {}]) {
      assert.equal(split.splitPair(text), null, JSON.stringify(text));
    }
  });

  test("looksLikePair spots a value holding more than a key", () => {
    assert.equal(split.looksLikePair(K), false);
    assert.equal(split.looksLikePair(`  ${K}  `), false);
    for (const v of [`${K}:${S}`, `${K} ${S}`, `${K}\n${S}`]) assert.equal(split.looksLikePair(v), true);
    assert.equal(split.looksLikePair(null), false);
  });

  test("cleanPart trims a typed key or secret and refuses empty values or values with whitespace inside", () => {
    assert.equal(split.cleanPart(`  ${K}\n`), K);
    for (const v of ["", "  ", "two words", "a\tb", "a\nb", null, 5]) assert.equal(split.cleanPart(v), null, JSON.stringify(v));
    // the limit a saved pair is read back with (account.js), so a saved pair always loads again
    assert.equal(split.cleanPart("k".repeat(512)), "k".repeat(512));
    assert.equal(split.cleanPart("k".repeat(513)), null);
  });

  test("a URL pasted by mistake splits at its scheme's colon today, as recorded for the open question below", () => {
    // The pair then fails Save and test (Scenario refuses it), so nothing is
    // stored or spent; whether it should be refused earlier is open.
    const out = split.splitPair("https://app.scenario.com/settings/api-keys");
    assert.deepEqual(out, { key: "https", secret: "//app.scenario.com/settings/api-keys" });
  });

  // The parser is the Photoshop plugin's file, kept the same (the brief: sign-in the same way). Three pastes
  // it does not catch, listed in KNOWN_LIMITATIONS: a URL, a quoted pair, a single labeled line. Each
  // reaches Save and test as a wrong pair, Scenario refuses it, and nothing is stored.
  test("a URL, or a single labeled line, pasted by mistake is split as a pair and left to Scenario to refuse", () => {
    assert.deepEqual(split.splitPair("https://app.scenario.com/keys"), { key: "https", secret: "//app.scenario.com/keys" });
    assert.deepEqual(split.splitPair(`API key: ${K}`), { key: "API", secret: `key:${K}` });
  });

  test("quotes are kept today, so a quoted pair reaches Save and test as typed and Scenario refuses it", () => {
    assert.deepEqual(split.splitPair(`"${K}:${S}"`), { key: `"${K}`, secret: `${S}"` });
    assert.deepEqual(split.splitPair(`API key: ${K}`), { key: "API", secret: `key:${K}` });
  });
});
