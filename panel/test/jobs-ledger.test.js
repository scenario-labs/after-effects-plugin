"use strict";
// The job ledger (SPEC 5.4 Ledger, Jobs that outlive the panel; SPEC 7 and
// 8): one JSON file per row, written under a temporary name and renamed;
// every field read back; no prompt, key, secret or signed link; a damaged
// file never crashes the panel and never erases a paid job; the restart
// transitions of SPEC 5.4.

const test = require("node:test");
const assert = require("node:assert/strict");
const ledgerMod = require("../core/jobs/ledger.js");
const { createClock, createRandom, createDataFolder, paidFields, hashText, PROMPT, START } = require("./helpers/fakes-jobs.js");

function open(data, clock = createClock(), extra = {}) {
  const logs = [];
  const ledger = ledgerMod.createLedger({ host: data.host, random: createRandom(), now: clock.now, log: (t) => logs.push(t), importsDir: "/plugin/imports", ...extra });
  return { ledger, logs, clock };
}

// A record as the disk would hold it, for a given state.
function onDisk(data, id, fields) {
  const rec = { local_id: id, revision: 3, created_at: new Date(START).toISOString(), ...paidFields(), ...fields };
  data.files.set("jobs/" + id + ".json", JSON.stringify(rec));
  return rec;
}

const ID = (n) => `0000000${n}-0000-4000-8000-00000000000${n}`;

test("a new row gets a version 4 row id, revision 1 and its times, and is on disk under jobs/<id>.json before create resolves", async () => {
  const data = createDataFolder();
  const { ledger } = open(data);
  const rec = await ledger.create(paidFields());
  assert.match(rec.local_id, ledgerMod.LOCAL_ID);
  assert.equal(rec.revision, 1);
  assert.equal(rec.created_at, new Date(START).toISOString());
  assert.equal(rec.claimed_at, new Date(START).toISOString());
  assert.deepEqual(data.record(rec.local_id), rec);
  assert.equal(data.files.has("jobs/" + rec.local_id + ".json.tmp"), false, "the temporary copy is renamed away");
});

test("every field of a paid row is written and read back by a new panel as it was", async () => {
  const data = createDataFolder();
  const one = open(data);
  const rec = await one.ledger.create(paidFields({ reference_asset_id: "asset_ref1", price_kind: "range", cu_quoted: "2", cu_quoted_max: "5" }));
  const done = await one.ledger.update(rec.local_id, {
    state: "applied",
    job_id: "job_one",
    asset_ids: ["asset_res1"],
    outputs: [{ asset_id: "asset_res1", path: "/Users/test/Projects/Scenario/image/20261126/2026-11-26-image-res1ab.png", state: "saved", bytes: 1234 }],
    cu_record: "3.5",
    cu_charged: "3.5",
    refunded: false,
    no_refund: false,
    finished_at: new Date(START + 5000).toISOString(),
    placed: { comp_id: 1, comp_name: "Main", layer_id: 9, undo_name: "Scenario: Place image", mode: "above" }
  });
  const two = open(data);
  await two.ledger.load();
  assert.deepEqual(two.ledger.get(rec.local_id), done);
  const want = ["local_id", "idempotency_key", "body_hash", "job_id", "asset_ids", "model_id", "model_name", "kind", "cu_quoted", "cu_quoted_max", "cu_charged", "state", "created_at", "claimed_at", "finished_at", "project_path", "comp_id", "layer_id", "prompt_sha256", "fingerprint", "key_hash"];
  for (const k of want) assert.ok(Object.prototype.hasOwnProperty.call(done, k), k);
});

test("keys the ledger does not know are kept on disk and read back", async () => {
  const data = createDataFolder();
  onDisk(data, ID(1), { state: "applied", job_id: "job_one", from_a_later_version: { a: [1, 2] } });
  const { ledger } = open(data);
  await ledger.load();
  assert.deepEqual(ledger.get(ID(1)).from_a_later_version, { a: [1, 2] });
});

test("no prompt text reaches the ledger: top-level, in the parameters at any depth and in any letter case; only its SHA-256 stays", async () => {
  const data = createDataFolder();
  const { ledger } = open(data);
  const rec = await ledger.create(
    paidFields({
      prompt: PROMPT,
      negativePrompt: "blurry",
      parameters: { width: 1024, prompt: PROMPT, Prompt: PROMPT, NEGATIVEPROMPT: "blurry", nested: { deeper: [{ prompt: PROMPT }] } }
    })
  );
  await ledger.update(rec.local_id, { prompt: PROMPT, parameters: { width: 1024, prompt: PROMPT } });
  const all = [...data.files.values()].join("\n") + data.state.writes.map((w) => w.text).join("\n");
  assert.equal(all.includes(PROMPT), false, "the prompt is in no file and in no write");
  assert.equal(all.includes("blurry"), false);
  assert.equal(data.record(rec.local_id).prompt_sha256, hashText(PROMPT));
  assert.equal(data.record(rec.local_id).parameters.width, 1024);
});

test("a prompt written into a record by hand is dropped when the record is read", async () => {
  const data = createDataFolder();
  onDisk(data, ID(1), { state: "applied", prompt: PROMPT, parameters: { prompt: PROMPT, width: 1 } });
  const { ledger } = open(data);
  await ledger.load();
  assert.equal(ledger.get(ID(1)).prompt, undefined);
  assert.equal(ledger.get(ID(1)).parameters.prompt, undefined);
});

test("every write goes to a temporary name then a rename, and the revision goes up by one per update", async () => {
  const data = createDataFolder();
  const { ledger } = open(data);
  const rec = await ledger.create(paidFields());
  await ledger.update(rec.local_id, { state: "queued", job_id: "job_one" });
  await ledger.update(rec.local_id, { state: "generating" });
  assert.equal(data.record(rec.local_id).revision, 3);
  assert.deepEqual(
    data.state.writes.map((w) => w.name),
    Array(3).fill("jobs/" + rec.local_id + ".json")
  );
});

test("updates of one row are written in the order they were made, even when they overlap", async () => {
  const data = createDataFolder();
  const { ledger } = open(data);
  const rec = await ledger.create(paidFields());
  await Promise.all([ledger.update(rec.local_id, { state: "queued", job_id: "job_one" }), ledger.update(rec.local_id, { state: "generating", progress: 0.5 }), ledger.update(rec.local_id, { progress: 0.9 })]);
  const last = data.record(rec.local_id);
  assert.equal(last.state, "generating");
  assert.equal(last.progress, 0.9);
  assert.equal(last.revision, 4);
});

test("a row that cannot be written (disk full) is not kept: create rejects, nothing stays in memory or on disk", async () => {
  for (const mode of ["false", "throw"]) {
    const data = createDataFolder();
    const { ledger } = open(data);
    data.failNext(1, mode);
    await assert.rejects(ledger.create(paidFields()));
    assert.equal(ledger.all().length, 0, mode);
    assert.equal([...data.files.keys()].length, 0, mode);
  }
});

test("a create cut between the temporary write and the rename removes its temporary copy, so it never loads as a claimed request", async () => {
  const data = createDataFolder();
  const { ledger } = open(data);
  data.state.crashAfterTmp = true;
  await assert.rejects(ledger.create(paidFields()));
  await new Promise((r) => setImmediate(r));
  assert.equal([...data.files.keys()].filter((k) => k.endsWith(".tmp")).length, 0);
});

test("an update that cannot be written rejects, and the next update writes the whole row", async () => {
  const data = createDataFolder();
  const { ledger } = open(data);
  const rec = await ledger.create(paidFields());
  data.failNext(1);
  await assert.rejects(ledger.update(rec.local_id, { state: "queued", job_id: "job_one" }));
  assert.equal(data.record(rec.local_id).state, "submitting", "the disk still holds the last good copy");
  await ledger.update(rec.local_id, { progress: 0.1 });
  assert.equal(data.record(rec.local_id).job_id, "job_one");
  assert.equal(data.record(rec.local_id).state, "queued");
});

test("a row that holds a Scenario job id never becomes Not sent: that job was sent and may be charged", async () => {
  const data = createDataFolder();
  const { ledger } = open(data);
  const rec = await ledger.create(paidFields());
  await ledger.update(rec.local_id, { state: "queued", job_id: "job_one" });
  await assert.rejects(ledger.update(rec.local_id, { state: "not_sent", cu_charged: "0", refunded: false }), /job id/);
  assert.equal(ledger.get(rec.local_id).state, "queued");
  assert.equal(ledger.get(rec.local_id).cu_charged, undefined);
  assert.equal(data.record(rec.local_id).state, "queued");
  // Without a job id, Not sent is allowed (a refusal at submit).
  const other = await ledger.create(paidFields());
  await ledger.update(other.local_id, { state: "not_sent", cu_charged: "0", refunded: false });
  assert.equal(ledger.get(other.local_id).state, "not_sent");
});

test("when the record of a paid job cannot be written, the copy in memory still holds the job id so the panel keeps following it", async () => {
  // The Generate click writes queued + job id after Scenario accepted the job.
  // If that write fails, the row must not lose the job id in memory.
  const data = createDataFolder();
  const { ledger } = open(data);
  const rec = await ledger.create(paidFields());
  data.failNext(1, "throw");
  await assert.rejects(ledger.update(rec.local_id, { state: "queued", job_id: "job_one" }));
  assert.equal(ledger.get(rec.local_id).job_id, "job_one");
  assert.equal(ledger.findByJobId("job_one").local_id, rec.local_id);
});

test("a record whose file is truncated loads from its temporary copy when that copy is whole", async () => {
  const data = createDataFolder();
  const good = onDisk(data, ID(1), { state: "queued", job_id: "job_one", revision: 4 });
  data.files.set("jobs/" + ID(1) + ".json.tmp", JSON.stringify({ ...good, revision: 5, state: "generating" }));
  data.files.set("jobs/" + ID(1) + ".json", JSON.stringify(good).slice(0, 40));
  const { ledger } = open(data);
  await ledger.load();
  assert.equal(ledger.get(ID(1)).state, "generating");
  assert.equal(ledger.get(ID(1)).job_id, "job_one");
});

test("when the write stopped before the rename, the copy with the higher revision wins, and a truncated temporary copy is ignored", async () => {
  const data = createDataFolder();
  const good = onDisk(data, ID(1), { state: "queued", job_id: "job_one", revision: 4 });
  data.files.set("jobs/" + ID(1) + ".json.tmp", JSON.stringify({ ...good, revision: 5 }).slice(0, 30));
  const { ledger } = open(data);
  await ledger.load();
  assert.equal(ledger.get(ID(1)).job_id, "job_one");
});

test("a main file at revision 3 with a whole temporary copy at revision 4 loads revision 4; the reverse keeps the main file", async () => {
  const data = createDataFolder();
  const main = onDisk(data, ID(1), { state: "queued", job_id: "job_one", revision: 3, progress: 0.1 });
  data.files.set("jobs/" + ID(1) + ".json.tmp", JSON.stringify({ ...main, revision: 4, state: "generating", progress: 0.6 }));
  const older = onDisk(data, ID(2), { state: "queued", job_id: "job_two", revision: 4, progress: 0.6 });
  data.files.set("jobs/" + ID(2) + ".json.tmp", JSON.stringify({ ...older, revision: 3, state: "queued", progress: 0.1 }));
  const { ledger } = open(data);
  await ledger.load();
  assert.equal(ledger.get(ID(1)).progress, 0.6, "revision 4 from the temporary copy");
  assert.equal(ledger.get(ID(1)).job_id, "job_one");
  assert.equal(ledger.get(ID(2)).progress, 0.6, "revision 4 from the main file");
});

test("a newer temporary copy that fails the checks never hides a valid record", async () => {
  const data = createDataFolder();
  const good = onDisk(data, ID(1), { state: "queued", job_id: "job_one", revision: 4 });
  data.files.set("jobs/" + ID(1) + ".json.tmp", JSON.stringify({ ...good, revision: 5, state: "no_such_state" }));
  const { ledger } = open(data);
  await ledger.load();
  assert.equal(ledger.get(ID(1)).state, "queued", "the valid main file is kept");
  assert.equal(ledger.get(ID(1)).job_id, "job_one");
});

test("an update resolves the revision its own write committed, even when a later update changed the row meanwhile", async () => {
  const data = createDataFolder();
  const { ledger } = open(data);
  const rec = await ledger.create(paidFields());
  let release;
  const gate = new Promise((r) => (release = r));
  const orig = data.host.writeDataAtomic;
  let held = false;
  data.host.writeDataAtomic = async (name, text) => {
    if (!held) {
      held = true;
      await gate;
    }
    return orig(name, text);
  };
  const first = ledger.update(rec.local_id, { state: "queued", job_id: "job_one" });
  const second = ledger.update(rec.local_id, { state: "generating", progress: 0.5 });
  release();
  const a = await first;
  const b = await second;
  assert.equal(a.state, "queued");
  assert.equal(a.revision, 2);
  assert.equal(b.state, "generating");
  assert.equal(b.revision, 3);
});

test("a record with only a temporary copy (the first write stopped before the rename) is read back", async () => {
  const data = createDataFolder();
  data.files.set("jobs/" + ID(1) + ".json.tmp", JSON.stringify({ local_id: ID(1), revision: 1, ...paidFields() }));
  const { ledger } = open(data);
  await ledger.load();
  assert.equal(ledger.get(ID(1)).state, "uncertain", "a submitting row becomes Unknown");
});

test("an unreadable record never crashes the load, is left on disk untouched, and the other records still load", async () => {
  const data = createDataFolder();
  data.files.set("jobs/" + ID(1) + ".json", "{\"local_id\":\"" + ID(1) + "\",\"state\":\"queu");
  data.files.set("jobs/" + ID(2) + ".json", "\u0000\u0000\u0000");
  data.files.set("jobs/" + ID(3) + ".json", JSON.stringify({ local_id: ID(3), state: "a state from nowhere" }));
  data.files.set("jobs/" + ID(4) + ".json", JSON.stringify([1, 2]));
  onDisk(data, ID(5), { state: "applied", job_id: "job_five" });
  const before = new Map(data.files);
  const { ledger, logs } = open(data);
  const all = await ledger.load();
  assert.deepEqual(all.map((r) => r.local_id), [ID(5)]);
  for (const id of [1, 2, 3, 4]) assert.equal(data.files.get("jobs/" + ID(id) + ".json"), before.get("jobs/" + ID(id) + ".json"), "left as it was: " + id);
  assert.equal(logs.filter((l) => /skipped/.test(l)).length, 4);
});

test("a record file that cannot be read at all (permission denied) is skipped, the load finishes, and the others load", async () => {
  const data = createDataFolder();
  onDisk(data, ID(1), { state: "queued", job_id: "job_one" });
  onDisk(data, ID(2), { state: "applied", job_id: "job_two" });
  data.state.readThrows.add("jobs/" + ID(1) + ".json");
  const { ledger } = open(data);
  const all = await ledger.load();
  assert.deepEqual(all.map((r) => r.local_id), [ID(2)]);
  assert.ok(data.files.has("jobs/" + ID(1) + ".json"), "never removed");
});

test("files that are not records (other names, other folders) are ignored", async () => {
  const data = createDataFolder();
  data.files.set("jobs/notes.txt", "x");
  data.files.set("jobs/../../etc.json", "{}");
  data.files.set("jobs/" + ID(1).toUpperCase() + ".json", "{}");
  data.files.set("other/" + ID(2) + ".json", JSON.stringify({ local_id: ID(2), state: "queued" }));
  const { ledger } = open(data);
  assert.deepEqual(await ledger.load(), []);
});

test("a record stored under another row's name is not loaded as that row", async () => {
  const data = createDataFolder();
  data.files.set("jobs/" + ID(1) + ".json", JSON.stringify({ local_id: ID(2), state: "applied" }));
  const { ledger } = open(data);
  assert.deepEqual(await ledger.load(), []);
});

test("restart: submitting becomes Unknown, never Not sent, and keeps where it came from", async () => {
  const data = createDataFolder();
  onDisk(data, ID(1), { state: "submitting" });
  const clock = createClock(START + 60000);
  const { ledger } = open(data, clock);
  await ledger.load();
  const r = ledger.get(ID(1));
  assert.equal(r.state, "uncertain");
  assert.match(r.error, /^Unknown: the panel closed while the request was being sent/);
  assert.equal(r.recovered_from, "submitting");
  assert.equal(r.recovered_at, new Date(START + 60000).toISOString());
  assert.equal(r.cu_charged, undefined, "no charge is made up");
  assert.equal(data.record(ID(1)).state, "uncertain", "the transition is written");
  assert.equal(data.record(ID(1)).revision, 4);
});

test("restart: uploading the reference and awaiting approval become Not sent, charged 0, not refunded", async () => {
  for (const state of ["uploading_inputs", "awaiting_approval"]) {
    const data = createDataFolder();
    onDisk(data, ID(1), { state });
    const { ledger } = open(data);
    await ledger.load();
    const r = ledger.get(ID(1));
    assert.equal(r.state, "not_sent", state);
    assert.equal(r.cu_charged, "0");
    assert.equal(r.refunded, false);
    assert.equal(r.error, "Not sent: the panel closed before the request was sent.");
    assert.ok(r.finished_at);
  }
});

test("restart: queued or generating with a job id stay as they are, to resume polling; without a job id they become Unknown", async () => {
  const data = createDataFolder();
  onDisk(data, ID(1), { state: "queued", job_id: "job_one" });
  onDisk(data, ID(2), { state: "generating", job_id: "job_two" });
  onDisk(data, ID(3), { state: "queued", job_id: null });
  onDisk(data, ID(4), { state: "generating" });
  const { ledger } = open(data);
  await ledger.load();
  assert.equal(ledger.get(ID(1)).state, "queued");
  assert.equal(ledger.get(ID(1)).recovered_from, "queued");
  assert.equal(ledger.get(ID(2)).state, "generating");
  assert.equal(ledger.get(ID(3)).state, "uncertain");
  assert.match(ledger.get(ID(3)).error, /job id was not saved/);
  assert.equal(ledger.get(ID(4)).state, "uncertain");
});

test("restart: placing becomes ready with the placement to be checked; succeeded and downloading stay to resume", async () => {
  const data = createDataFolder();
  onDisk(data, ID(1), { state: "applying", job_id: "job_one" });
  onDisk(data, ID(2), { state: "succeeded", job_id: "job_two" });
  onDisk(data, ID(3), { state: "downloading", job_id: "job_three" });
  const { ledger } = open(data);
  await ledger.load();
  assert.equal(ledger.get(ID(1)).state, "ready");
  assert.equal(ledger.get(ID(1)).placement_checked, false);
  assert.equal(ledger.get(ID(2)).state, "succeeded");
  assert.equal(ledger.get(ID(2)).recovered_from, "succeeded");
  assert.equal(ledger.get(ID(3)).state, "downloading");
});

test("restart: final rows, Unknown, ready, place failed and download failed are left exactly as they were", async () => {
  const data = createDataFolder();
  const states = ["applied", "failed", "blocked", "not_sent", "uncertain", "ready", "apply_failed", "download_failed"];
  states.forEach((s, i) => onDisk(data, `0000000${i}-0000-4000-8000-000000000000`, { state: s, job_id: "job_" + i }));
  const before = new Map(data.files);
  const { ledger } = open(data);
  await ledger.load();
  for (const [k, v] of before) assert.equal(data.files.get(k), v, k);
  assert.equal(data.state.writes.length, 0, "nothing rewritten");
});

test("restart: a transition that cannot be written still applies in memory and the load finishes", async () => {
  const data = createDataFolder();
  onDisk(data, ID(1), { state: "submitting" });
  data.state.full = true;
  const { ledger, logs } = open(data);
  await ledger.load();
  assert.equal(ledger.get(ID(1)).state, "uncertain");
  assert.equal(data.record(ID(1)).state, "submitting", "the disk keeps the copy that becomes Unknown at the next start");
  assert.ok(logs.some((l) => /not saved/.test(l)));
});

test("a saved result path is trusted after a restart only when it is the panel's own name in the panel's own folders", () => {
  const ok = ["/Users/a/p/Scenario/image/20261126/2026-11-26-image-abc123.png", "/Users/a/p/Scenario/video/20261126/2026-11-26-video-abc123-2.mp4", "C:\\work\\Scenario\\image\\20261126\\2026-11-26-image-abc123.jpg", "/plugin/imports/2026-11-26-image-abc123.webp"];
  for (const p of ok) assert.equal(ledgerMod.safeFile(p, "/plugin/imports"), true, p);
  const bad = [
    "relative/Scenario/image/20261126/2026-11-26-image-abc123.png",
    "/Users/a/p/Scenario/image/20261126/../2026-11-26-image-abc123.png",
    "/Users/a/p/Scenario/image/20261126/2026-11-26-image-abc123.exe",
    "/Users/a/p/Scenario/video/20261126/2026-11-26-image-abc123.png",
    "/Users/a/p/Other/image/20261126/2026-11-26-image-abc123.png",
    "/Users/a//p/Scenario/image/20261126/2026-11-26-image-abc123.png",
    "/Users/a/p/Scenario/image/20261126/2026-11-26-image-abc123.png\n",
    "/etc/2026-11-26-image-abc123.png",
    "/plugin/imports/sub/2026-11-26-image-abc123.png",
    "\\\\server\\share\\Scenario\\image\\20261126\\2026-11-26-image-abc123.png",
    null
  ];
  for (const p of bad) assert.equal(ledgerMod.safeFile(p, "/plugin/imports"), false, String(p));
});

test("a record whose saved path is not trusted keeps the record and asks for the download again", async () => {
  const data = createDataFolder();
  onDisk(data, ID(1), { state: "ready", job_id: "job_one", outputs: [{ asset_id: "asset_res1", path: "/etc/passwd", state: "saved" }] });
  const { ledger } = open(data);
  await ledger.load();
  assert.deepEqual(ledger.get(ID(1)).outputs[0], { asset_id: "asset_res1", path: null, state: "pending" });
  assert.equal(ledger.get(ID(1)).job_id, "job_one");
});

test("the ledger keeps every row: three hundred rows load, newest first, none dropped", async () => {
  const data = createDataFolder();
  for (let i = 0; i < 300; i++) {
    const id = `${String(i).padStart(8, "0")}-0000-4000-8000-000000000000`;
    data.files.set("jobs/" + id + ".json", JSON.stringify({ local_id: id, state: "applied", created_at: new Date(START + i * 1000).toISOString() }));
  }
  const { ledger } = open(data);
  const all = await ledger.load();
  assert.equal(all.length, 300);
  assert.equal(all[0].local_id, "00000299-0000-4000-8000-000000000000");
  assert.equal(ledger.count(), 300);
  assert.deepEqual(ledger.counts(), { applied: 300 });
});

test("the ledger keeps every row: v1 prunes nothing (KNOWN_LIMITATIONS; Jobs shows the six newest)", async () => {
  const data = createDataFolder();
  const one = open(data);
  for (let i = 0; i < 250; i++) await one.ledger.create(paidFields({ state: "applied" }));
  assert.equal(one.ledger.all().length, 250);
  const two = open(data);
  await two.ledger.load();
  assert.equal(two.ledger.all().length, 250, "and all of them are read back");
});

test("a second row that names the same Scenario job is found by job id, but only one of them is returned", async () => {
  const data = createDataFolder();
  onDisk(data, ID(1), { state: "applied", job_id: "job_same" });
  onDisk(data, ID(2), { state: "uncertain", job_id: "job_same" });
  const { ledger } = open(data);
  await ledger.load();
  assert.ok([ID(1), ID(2)].includes(ledger.findByJobId("job_same").local_id));
  assert.equal(ledger.findByJobId(null), null);
});

test("a request that may still spend blocks the same fingerprint: uploading, awaiting approval, sending and Unknown", async () => {
  const data = createDataFolder();
  const { ledger } = open(data);
  for (const state of ["uploading_inputs", "awaiting_approval", "submitting", "uncertain"]) {
    const rec = await ledger.create(paidFields({ state, fingerprint: "fp_" + state }));
    assert.equal(ledger.inFlight("fp_" + state).local_id, rec.local_id, state);
    assert.equal(ledger.inFlight("fp_" + state, rec.local_id), null, "the row being sent is left out");
  }
  for (const state of ["queued", "generating", "applied", "not_sent", "failed"]) {
    await ledger.create(paidFields({ state, fingerprint: "fp_" + state, job_id: state === "not_sent" ? null : "job_" + state }));
    assert.equal(ledger.inFlight("fp_" + state), null, state);
  }
  assert.equal(ledger.inFlight(null), null);
  assert.equal(ledger.inFlight(""), null);
});

test("the idempotency key (the quote id) finds its row", async () => {
  const data = createDataFolder();
  const { ledger } = open(data);
  const rec = await ledger.create(paidFields({ idempotency_key: "quote_abc" }));
  assert.equal(ledger.findByKey("quote_abc").local_id, rec.local_id);
  assert.equal(ledger.findByKey(null), null);
});

test("the row handed out is a copy: changing it changes nothing kept", async () => {
  const data = createDataFolder();
  const { ledger } = open(data);
  const rec = await ledger.create(paidFields());
  rec.state = "applied";
  ledger.get(rec.local_id).state = "applied";
  assert.equal(ledger.get(rec.local_id).state, "submitting");
});

test("listeners hear each change, and a listener that throws does not stop the write", async () => {
  const data = createDataFolder();
  const { ledger, logs } = open(data);
  const heard = [];
  ledger.onChange((r) => heard.push(r.state));
  ledger.onChange(() => {
    throw new Error("boom");
  });
  const rec = await ledger.create(paidFields());
  await ledger.update(rec.local_id, { state: "queued", job_id: "job_one" });
  assert.deepEqual(heard, ["submitting", "queued"]);
  assert.ok(logs.some((l) => /listener failed/.test(l)));
});

test("updating a row that does not exist is refused", async () => {
  const { ledger } = open(createDataFolder());
  await assert.rejects(ledger.update(ID(9), { state: "applied" }), /no such job/);
});

test("the ledger holds no key, secret or signed link: only the key's hash", async () => {
  const data = createDataFolder();
  const { ledger } = open(data);
  // The hash is a real SHA-256 here, so no part of the stored text may name the key.
  const rec = await ledger.create(paidFields({ key_hash: hashText("api_TESTKEY000") }));
  await ledger.update(rec.local_id, { state: "ready", job_id: "job_one", outputs: [{ asset_id: "asset_res1", path: "/plugin/imports/2026-11-26-image-etres1.png", state: "saved" }] });
  const text = [...data.files.values()].join("");
  assert.equal(text.includes("api_TESTKEY"), false);
  assert.equal(text.includes("Signature="), false);
  assert.equal(/https?:\/\//.test(text), false);
});
