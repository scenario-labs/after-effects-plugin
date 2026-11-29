"use strict";
// How a price is held and shown (SPEC 5.4, PS SPEC 6.1 item 6): integer
// thousandths of a CU, up to three decimals with trailing zeros dropped, K and
// M with three significant digits from 10,000, "Free" for an exact zero only,
// "under 0.001 CU" for an amount above zero that rounds to 0.000, and
// the words "N CU", "N to M CU", "from N CU".

const test = require("node:test");
const assert = require("node:assert/strict");
const price = require("../core/money/price.js");

test("a CU amount is held as integer thousandths, rounded to the nearest thousandth", () => {
  assert.equal(price.toThousandths(0), 0);
  assert.equal(price.toThousandths(2), 2000);
  assert.equal(price.toThousandths(2.5), 2500);
  assert.equal(price.toThousandths(0.125), 125);
  // 0.1 + 0.2 is 0.30000000000000004 in floating point: still 300 thousandths.
  assert.equal(price.toThousandths(0.1 + 0.2), 300);
  assert.equal(price.toThousandths(1.0004), 1000);
  assert.equal(price.toThousandths(1.0006), 1001);
});

test("a negative, infinite or non-numeric amount is refused rather than priced", () => {
  for (const bad of [-1, -0.001, Infinity, NaN, "12", null, undefined]) {
    assert.throws(() => price.toThousandths(bad), RangeError, String(bad));
  }
});

test("the exact string has no trailing zeros and keeps up to three decimals", () => {
  assert.equal(price.exactString(0), "0");
  assert.equal(price.exactString(2000), "2");
  assert.equal(price.exactString(2500), "2.5");
  assert.equal(price.exactString(125), "0.125");
  assert.equal(price.exactString(1050), "1.05");
  assert.equal(price.exactString(1), "0.001");
  assert.equal(price.exactString(10000000), "10000");
});

test("prices under 10,000 CU show exactly, up to three decimals", () => {
  assert.equal(price.display(12000), "12");
  assert.equal(price.display(12500), "12.5");
  assert.equal(price.display(9999999), "9999.999");
});

test("from 10,000 CU prices show as K and M with three significant digits", () => {
  assert.equal(price.display(price.toThousandths(10000)), "10K");
  assert.equal(price.display(price.toThousandths(12345)), "12.3K");
  assert.equal(price.display(price.toThousandths(123456)), "123K");
  assert.equal(price.display(price.toThousandths(999499)), "999K");
  // 999,500 rounds to 1,000K at three digits: it reads as 1M, never "1000K".
  assert.equal(price.display(price.toThousandths(999500)), "1M");
  assert.equal(price.display(price.toThousandths(1234567)), "1.23M");
  assert.equal(price.display(price.toThousandths(25000000)), "25M");
});

test("a price of a thousand million CU or more still reads as plain digits with M, never in exponent form", () => {
  assert.equal(price.display(price.toThousandths(1234567890)), "1230M");
  assert.equal(price.display(price.toThousandths(1e9)), "1000M");
});

test("an exact price reads N CU and an exact zero reads Free", () => {
  assert.equal(price.label("exact", 12000, null), "12 CU");
  assert.equal(price.label("exact", 125, null), "0.125 CU");
  assert.equal(price.label("exact", 0, null), "Free");
});

test("a range whose low end is above zero but under 0.001 CU reads under 0.001 to M CU, the words of a single price; a range wholly under reads under 0.001 CU", () => {
  const low = price.toThousandths(0.0004);
  assert.equal(low, 0);
  assert.equal(price.label("range", low, 3000, price.underOne(0.0004)), "under 0.001 to 3 CU");
  assert.equal(price.label("exact", low, null, true), "under 0.001 CU", "the single price's words");
  assert.equal(price.label("range", low, 0, true), "under 0.001 CU");
  assert.equal(price.label("range", 0, 3000, false), "0 to 3 CU", "a low end of exactly zero keeps 0");
});

test("a range reads N to M CU and a from price reads from N CU, zero included", () => {
  assert.equal(price.label("range", 2000, 5500), "2 to 5.5 CU");
  assert.equal(price.label("range", 0, 3000), "0 to 3 CU");
  assert.equal(price.label("from", 12000, null), "from 12 CU");
  assert.equal(price.label("from", 0, null), "from 0 CU");
  assert.equal(price.label("range", 12000, 12345000), "12 to 12.3K CU");
});

test("a price kind the code does not know is shown as an exact price (the label alone never widens it)", () => {
  // quotes.js decides the kind before a label is made; the label only words it.
  assert.equal(price.label("per_second", 12000, null), "12 CU");
});

test("a price above zero that rounds to 0.000 reads under 0.001 CU, never Free (differs from the Photoshop plugin)", () => {
  const t = price.toThousandths(0.0004);
  assert.equal(t, 0);
  assert.equal(price.underOne(0.0004), true);
  assert.equal(price.underOne(0), false);
  assert.equal(price.underOne(0.0005), false);
  assert.equal(price.label("exact", t, null, price.underOne(0.0004)), "under 0.001 CU");
  assert.equal(price.label("from", t, null, true), "from under 0.001 CU");
  assert.equal(price.label("exact", 0, null, false), "Free");
  assert.equal(price.label("exact", price.toThousandths(0.0005), null, false), "0.001 CU");
});

test("an amount under 0.001 CU is above a confirm limit of 0 and under any other; zero is above none", () => {
  assert.equal(price.above(0, true, 0), true);
  assert.equal(price.above(0, true, 1), false);
  assert.equal(price.above(0, false, 0), false);
  assert.equal(price.above(1, false, 0), true);
  assert.equal(price.above(1000, false, 1000), false);
});
