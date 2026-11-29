"use strict";
// The reference upload (core/scenario/assets.js; SPEC 5.3, 5.5): PNG only,
// under 4,000,000 bytes, a safe name, sent once to the API host.

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const assets = require("../core/scenario/assets.js");
const API = require("../shared/scenario-api.json");
const { createMockScenario, clientOn, answers, basic, API_ORIGIN, KEY, SECRET } = require("./helpers/mock-scenario.js");

const PAIR = { key: KEY, secret: SECRET };

// A minimal PNG header: signature and an IHDR chunk with the size.
function png(w, h, total = 64) {
  const b = new Uint8Array(Math.max(total, 24));
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  b.set([(w >>> 24) & 255, (w >>> 16) & 255, (w >>> 8) & 255, w & 255, (h >>> 24) & 255, (h >>> 16) & 255, (h >>> 8) & 255, h & 255], 16);
  return total < 24 ? b.slice(0, total) : b;
}

function setup(...list) {
  const mock = createMockScenario({ accounts: [PAIR] });
  mock.on("POST", "/v1/assets", ...(list.length ? list : [answers.ok({ asset: { id: "asset_REF1", metadata: { width: 640, height: 480 } } })]));
  return { mock, client: clientOn(mock, PAIR).client };
}

describe("m3: reference upload", () => {
  test("a PNG goes as standard base64 with its name and hide set, to the API host, and the asset id comes back", async () => {
    const { mock, client } = setup();
    const bytes = png(640, 480);
    const out = await assets.uploadReference(client, bytes, "aftereffects-reference-1.png");
    assert.deepEqual(out, { asset_id: "asset_REF1", width: 640, height: 480 });
    const r = mock.requests[0];
    assert.equal(r.method, "POST");
    assert.equal(r.origin, API_ORIGIN);
    assert.equal(r.path, "/v1/assets");
    assert.equal(r.search, "");
    assert.equal(r.authorization, basic(PAIR));
    assert.deepEqual(r.body, { image: Buffer.from(bytes).toString("base64"), name: "aftereffects-reference-1.png", hide: true });
  });

  test("bytes that are not a PNG with a size are refused before sending", async () => {
    const { mock, client } = setup();
    const noSize = png(0, 10);
    const badChunk = png(10, 10);
    badChunk[12] = 0x41;
    for (const bad of [new Uint8Array(0), png(1, 1, 23), new Uint8Array(64), noSize, badChunk, [0x89, 0x50], "png", null, Buffer.from("x")]) {
      await assert.rejects(assets.uploadReference(client, bad, "a.png"), (e) => e.type === "InvalidParameter" && e.beforeSend === true && /not a PNG/.test(e.message));
    }
    assert.equal(mock.requests.length, 0);
    assert.deepEqual(assets.pngSize(png(4096, 2160)), { width: 4096, height: 2160 });
    assert.deepEqual(assets.pngSize(png(0xffffffff, 1)), { width: 4294967295, height: 1 });
  });

  test("a file of 4,000,000 bytes or more is refused before sending, and one byte less goes", async () => {
    const { mock, client } = setup();
    const max = API.uploads.max_file_bytes;
    await assert.rejects(assets.uploadReference(client, png(10, 10, max), "a.png"), (e) => e.tooLarge === true && e.beforeSend === true);
    assert.equal(mock.requests.length, 0);
    await assets.uploadReference(client, png(10, 10, max - 1), "a.png");
    assert.equal(mock.requests.length, 1);
  });

  test("a name that is not a plain .png file name is refused before sending", async () => {
    const { mock, client } = setup();
    for (const name of ["a.jpg", "../a.png", "a b.png", ".png", "a/b.png", `${"x".repeat(81)}.png`, "a.png\n", null]) {
      await assert.rejects(assets.uploadReference(client, png(2, 2), name), (e) => e.type === "Internal" && e.beforeSend === true, String(name));
    }
    assert.equal(mock.requests.length, 0);
  });

  test("a 413 reads as too large, other refusals pass through, and an upload is never retried", async () => {
    let s = setup({ status: 413, body: { message: "Request Entity Too Large" } });
    await assert.rejects(assets.uploadReference(s.client, png(2, 2), "a.png"), (e) => e.tooLarge === true && e.status === 413 && e.type === "InvalidParameter");
    for (const a of [answers.serverError(503), answers.rateLimited(1), answers.paymentRequired()]) {
      s = setup(a);
      await assert.rejects(assets.uploadReference(s.client, png(2, 2), "a.png"));
      assert.equal(s.mock.requests.length, 1);
    }
  });

  test("an answer without a valid asset id is an error, and odd sizes read as null", async () => {
    for (const body of [{}, { asset: {} }, { asset: { id: "nope" } }]) {
      const s = setup(answers.ok(body));
      await assert.rejects(assets.uploadReference(s.client, png(2, 2), "a.png"), (e) => e.type === "Internal" && /no asset id/.test(e.message));
    }
    const s = setup(answers.ok({ asset: { id: "asset_X", metadata: { width: "640" } } }));
    assert.deepEqual(await assets.uploadReference(s.client, png(2, 2), "a.png"), { asset_id: "asset_X", width: null, height: null });
  });
});
