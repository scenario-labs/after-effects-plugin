"use strict";
// Charges (SPEC 5.4 "After the run", PS SPEC 2.5): cu_record is billing.cuCost
// plus the add-ons; cu_charged is null before a final status, cu_record on
// success, 0 and refunded on a failure unless the job says no refund, 0 and
// not refunded for a request never sent. The words: "quoted N, charged M",
// "Refunded by Scenario", "Charged N CU, no refund on failure".

const test = require("node:test");
const assert = require("node:assert/strict");
const charges = require("../core/money/charges.js");
const jobsApi = require("../core/scenario/jobs-api.js");
const { jobBody } = require("./helpers/fakes-jobs.js");

const read = (o) => jobsApi.readJob(jobBody({ jobId: "job_one", ...o }));

test("a succeeded job is charged its cuCost plus the add-ons, as an exact string", () => {
  const out = charges.settle("succeeded", read({ status: "success", cuCost: 12, cuCostDetails: { upscale: 0.5, extra: 0.25 } }));
  assert.equal(out.cu_record, "12.75");
  assert.equal(out.cu_charged, "12.75");
  assert.equal(out.refunded, false);
  assert.equal(out.no_refund, false);
});

test("the discount is kept but not subtracted until Scenario says whether cuCost is gross", () => {
  const out = charges.settle("succeeded", read({ status: "success", cuCost: 12, cuDiscount: 2 }));
  assert.equal(out.cu_discount, "2");
  assert.equal(out.cu_charged, "12");
});

test("every state after success (downloading, ready, placing, placed, a failed download or placement) keeps the charge", () => {
  for (const s of ["downloading", "ready", "applying", "applied", "apply_failed", "download_failed"]) {
    assert.equal(charges.settle(s, read({ status: "success", cuCost: 3 })).cu_charged, "3", s);
  }
});

test("a failed, blocked or canceled job is refunded: charged 0", () => {
  for (const s of ["failed", "blocked", "canceled"]) {
    const out = charges.settle(s, read({ status: "failure", cuCost: 12 }));
    assert.equal(out.cu_charged, "0", s);
    assert.equal(out.refunded, true, s);
    assert.equal(out.cu_record, "12", s);
  }
});

test("a failed job that carries disableRefund is charged its record and not refunded", () => {
  const out = charges.settle("failed", read({ status: "failure", cuCost: 12, disableRefund: true }));
  assert.equal(out.cu_charged, "12");
  assert.equal(out.refunded, false);
  assert.equal(out.no_refund, true);
});

test("before a final status nothing is charged yet: cu_charged stays null, never 0", () => {
  for (const s of ["queued", "generating", "uncertain", "submitting"]) {
    assert.equal(charges.settle(s, read({ status: "in-progress", cuCost: 12 })).cu_charged, null, s);
  }
});

test("a job with no billing on record gives no charge rather than a made-up 0", () => {
  const out = charges.settle("succeeded", jobsApi.readJob({ jobId: "job_one", status: "success", metadata: {} }));
  assert.equal(out.cu_record, null);
  assert.equal(out.cu_charged, null);
  assert.equal(charges.settle("succeeded", null).cu_charged, null);
});

test("a request never sent is charged 0 and not refunded", () => {
  assert.deepEqual(charges.notSent(), { cu_charged: "0", refunded: false });
});

test("the words: quoted only before the charge, then quoted and charged, for each price kind", () => {
  assert.equal(charges.words({ state: "queued", cu_quoted: "12", cu_charged: null, price_kind: "exact" }), "quoted 12 CU");
  assert.equal(charges.words({ state: "queued", cu_quoted: "2", cu_quoted_max: "5", price_kind: "range", cu_charged: null }), "quoted 2 to 5 CU");
  assert.equal(charges.words({ state: "queued", cu_quoted: "80", price_kind: "from", cu_charged: null }), "quoted from 80 CU");
  assert.equal(charges.words({ state: "applied", cu_quoted: "12", cu_charged: "12", price_kind: "exact" }), "quoted 12, charged 12 CU");
  assert.equal(charges.words({ state: "applied", cu_quoted: "2", cu_quoted_max: "5", price_kind: "range", cu_charged: "3.5" }), "quoted 2 to 5, charged 3.5 CU");
  assert.equal(charges.words({ state: "applied", cu_quoted: null, cu_charged: "4" }), "charged 4 CU");
  assert.equal(charges.words({ state: "uncertain", cu_quoted: null, cu_charged: null }), "");
});

test("the words for a refund, a failure without refund, and a request never sent", () => {
  assert.equal(charges.words({ state: "failed", cu_quoted: "12", cu_charged: "0", refunded: true }), "Refunded by Scenario");
  assert.equal(charges.words({ state: "blocked", cu_quoted: "12", cu_charged: "12", refunded: false, no_refund: true }), "Charged 12 CU, no refund on failure");
  assert.equal(charges.words({ state: "not_sent", cu_quoted: "12", cu_charged: "0" }), "Nothing charged");
});

test("a charge above its quote is found by exact thousandths; for a range only above M counts", () => {
  assert.equal(charges.aboveQuote({ price_kind: "exact", cu_quoted: "12", cu_charged: "12" }), false);
  assert.equal(charges.aboveQuote({ price_kind: "exact", cu_quoted: "12", cu_charged: "12.001" }), true);
  assert.equal(charges.aboveQuote({ price_kind: "exact", cu_quoted: "12", cu_charged: "11.999" }), false);
  assert.equal(charges.aboveQuote({ price_kind: "range", cu_quoted: "2", cu_quoted_max: "5", cu_charged: "5" }), false);
  assert.equal(charges.aboveQuote({ price_kind: "range", cu_quoted: "2", cu_quoted_max: "5", cu_charged: "5.001" }), true);
  assert.equal(charges.aboveQuote({ price_kind: "from", cu_quoted: "80", cu_charged: "81" }), true);
  assert.equal(charges.aboveQuote({ price_kind: "exact", cu_quoted: "12", cu_charged: null }), false, "missing charge");
  assert.equal(charges.aboveQuote({ price_kind: "exact", cu_quoted: null, cu_charged: "3" }), false, "missing quote");
});

test("a charge string is read only in the exact form the ledger writes", () => {
  assert.equal(charges.parse("12"), 12000);
  assert.equal(charges.parse("0.125"), 125);
  assert.equal(charges.parse("2.5"), 2500);
  for (const bad of ["", "-1", "1e3", "1.2345", " 1", "1,5", null, 12]) assert.equal(charges.parse(bad), null, String(bad));
});

test("the total adds charges exactly, with no floating-point drift, and skips missing charges", () => {
  const recs = [];
  for (let i = 0; i < 10; i++) recs.push({ cu_charged: "0.1" });
  recs.push({ cu_charged: null }, { cu_charged: "0" }, { cu_charged: "12.875" });
  assert.equal(charges.total(recs), "13.875");
  assert.equal(charges.total([]), "0");
});

test("a canceled job on Scenario reads as failed, says so, and is refunded", () => {
  const r = read({ status: "canceled", cuCost: 12 });
  assert.equal(r.status, "failed");
  assert.equal(r.error, "Canceled on Scenario.");
  const out = charges.settle(r.status, r);
  assert.equal(out.cu_charged, "0");
  assert.equal(out.refunded, true);
});
