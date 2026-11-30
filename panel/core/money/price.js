"use strict";
// Adapted from the Scenario plugin for Photoshop (MIT, Copyright (c) 2026 Scenario),
// file plugin/src/forms/price.js. "SPEC" in the comments below is that plugin's spec (PS SPEC).
// Prices (SPEC 3.7 and 6.1 item 6). CU amounts are held as integer
// thousandths, so sums and comparisons are exact. The exact string an agent
// must repeat in approved_cost has no trailing zeros ("2", "2.5", "0.125").
// The panel shows up to three decimals; from 10,000 it shows K and M with
// three significant digits.
//
// Differs from the Photoshop original on two rules (build review round 3): there, a
// price above zero that rounds to 0.000 read "Free" and paid on one click whatever
// the confirm limit. Here it reads "under 0.001 CU" and is compared with the confirm
// limit as the amount it is (above()); only a price of exactly zero reads "Free".
// And a range whose low end is above zero but rounds to 0.000 reads "under 0.001
// to N CU" with the same words, never "0 to N CU" (a range wholly under 0.001
// reads "under 0.001 CU").

function toThousandths(cu) {
  if (typeof cu !== "number" || !isFinite(cu) || cu < 0) throw new RangeError("not a CU amount");
  return Math.round(cu * 1000);
}

function exactString(t) {
  var whole = Math.floor(t / 1000);
  var frac = t % 1000;
  if (!frac) return String(whole);
  var f = String(frac);
  while (f.length < 3) f = "0" + f;
  return whole + "." + f.replace(/0+$/, "");
}

function stripZeros(s) {
  return s.indexOf(".") >= 0 ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}

function display(t) {
  var cu = t / 1000;
  if (cu < 10000) return exactString(t);
  var k = Number((cu / 1000).toPrecision(3));
  if (k < 1000) return stripZeros((cu / 1000).toPrecision(3)) + "K";
  // String(Number(...)) keeps 1230 in digits where toPrecision gives "1.23e+3".
  return stripZeros(String(Number((cu / 1000000).toPrecision(3)))) + "M";
}

// True for an amount above zero that rounds to 0 thousandths.
function underOne(cu) {
  return typeof cu === "number" && isFinite(cu) && cu > 0 && toThousandths(cu) === 0;
}

// The amount as words: under: the amount is above zero but rounds to 0 thousandths.
function amount(t, under) {
  return under && t === 0 ? "under 0.001" : display(t);
}

// Is the amount above the limit (both in thousandths)? An amount under one thousandth is above a limit of 0.
function above(t, under, limitT) {
  return t > limitT || (!!under && t === 0 && limitT === 0);
}

// kind: exact | range | from. max: thousandths, for a range. under: the
// low amount is above zero but rounds to 0 thousandths. Only an exact price
// of exactly zero reads "Free".
function label(kind, t, max, under) {
  if (kind === "range") return under && t === 0 && max === 0 ? "under 0.001 CU" : amount(t, under) + " to " + display(max) + " CU";
  if (kind === "from") return "from " + amount(t, under) + " CU";
  if (t === 0 && !under) return "Free";
  return amount(t, under) + " CU";
}

module.exports = { toThousandths: toThousandths, exactString: exactString, display: display, label: label, amount: amount, above: above, underOne: underOne };
