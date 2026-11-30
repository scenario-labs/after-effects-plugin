"use strict";
// A fake Scenario API behind the panel's network port (`net.fetch`), for the
// offline tests of the scenario and auth modules. No socket is opened.
//
// The port, as core/scenario/client.js uses it:
//   fetch(url, init) -> Promise<response>
//     init: { method, headers: {name: value}, redirect: "error", body?: text,
//             signal?: AbortSignal }
//     response: { status, headers: { get(name) -> text | null }, text() -> text }
//   A request with no answer from the network rejects.
//
// The fake records every request (method, URL, origin, path, query string as
// sent, headers, Authorization, body as text and parsed), answers from
// scripts given per method and path (consumed in order; the last one stays),
// and otherwise answers the two sign-in reads for the accounts it knows:
// no credentials 401 {"message": "Unauthorized"}, an unknown key 403
// {"reason": "Given APIKey does not exists"} (the live API's answers,
// measured from Photoshop on 2026-10-19).
//
// Redirects follow the fetch standard: with `redirect: "error"` the call
// rejects with TypeError("fetch failed", {cause: "unexpected redirect"}) and
// the target is never asked; with "follow" the target is asked with the same
// headers (so a test can show what a followed redirect would leak); with
// "manual" the 3xx comes back as the answer.
//
// Every value here is fake: keys look like api_TESTKEY..., never a real one.

const API_BASE = "https://api.cloud.scenario.com/v1";
const API_ORIGIN = "https://api.cloud.scenario.com";

const KEY = "api_TESTKEY000";
const SECRET = "secret_TESTSECRET000";

let pairCount = 0;
// A fresh fake pair per call, shaped like Scenario's (the key id starts api_).
function newKeyPair() {
  pairCount += 1;
  const n = String(pairCount).padStart(4, "0");
  return { key: `api_TESTKEY${n}xyz`, secret: `secret_TESTSECRET${n}abc` };
}

function basic(pair) {
  return `Basic ${Buffer.from(`${pair.key}:${pair.secret}`, "utf8").toString("base64")}`;
}

// A member's email as the live listing carries them, built at run time.
const MEMBER_EMAIL = ["member.of.project", "example.invalid"].join("@");
const OTHER_KEY_ID = "api_TESTOTHERKEY0001";

// The project record of GET /v1/projects (measured shape, PS plugin),
// holding the key, another key and a member with an email.
// opts: { id, name, role, scope, withKeys }
function projectRecord(key, opts = {}) {
  const id = opts.id || "project_TEST0001";
  const scope = opts.scope || "project";
  const role = opts.role || "editor";
  const me = { id: "apiu_mock", apiKeyId: key, apiKeyStatus: "active", name: "panel key", role, scope };
  if (scope === "project") {
    me.ownerId = id;
    me.projects = [{ projectId: id, role }];
  }
  const rec = {
    id,
    name: opts.name === undefined ? "Fall campaign" : opts.name,
    teamId: "team_mock",
    users: [{ id: "user_mock", email: MEMBER_EMAIL, role: "admin" }]
  };
  if (opts.withKeys !== false) rec.keys = [{ id: "apiu_other", apiKeyId: OTHER_KEY_ID, name: "CI key", role: "admin", scope: "project", ownerId: id, projects: [{ projectId: id, role: "admin" }] }, me];
  return rec;
}

// ---- Answers ---------------------------------------------------------------
// An answer is { status, body (object, or text sent as is), headers }, or
// { hang: true } (no answer until the request is aborted), or
// { offline: true } (the connection fails), or { redirect: url, status }.

const answers = {
  ok: (body = {}, status = 200) => ({ status, body }),
  // A price check's answer as measured over REST: 269, no job.
  quote: (cost, extra = {}) => ({ status: 269, body: { creativeUnitsCost: cost, creativeUnitsDiscount: 0, costDetails: { "custom-generation": cost }, ...extra } }),
  // The paid request accepted: 200 with the job (measured shape).
  jobAccepted: (jobId = "job_TEST0001", cost = 2) => ({
    status: 200,
    body: { job: { jobId, jobType: "custom", status: "queued", billing: { cuCost: cost, cuDiscount: 0 }, metadata: { input: { modelId: "model_test-image" } } }, creativeUnitsCost: cost, creativeUnitsDiscount: 0, costDetails: {} }
  }),
  // GET /v1/jobs/{id}: a job at one status.
  job: (jobId, status, extra = {}) => ({
    status: 200,
    body: {
      job: {
        jobId,
        jobType: "custom",
        status,
        progress: extra.progress === undefined ? (status === "success" ? 1 : 0) : extra.progress,
        createdAt: "2026-11-26T10:00:00.000Z",
        billing: { cuCost: 2, cuDiscount: 0, ...(extra.billing || {}) },
        metadata: { input: { modelId: "model_test-image", prompt: "asset_TESTPROMPT" }, assetIds: extra.assetIds || (status === "success" ? ["asset_TESTRESULT1"] : []), ...(extra.metadata || {}) }
      }
    }
  }),
  asset: (assetId, url = "https://cdn.cloud.scenario.com/assets/x.png?sig=TESTSIG", extra = {}) => ({ status: 200, body: { asset: { id: assetId, url, mimeType: "image/png", metadata: { width: 1024, height: 1024, ...(extra.metadata || {}) } } } }),
  unauthorized: () => ({ status: 401, body: { message: "Unauthorized" } }),
  unknownKey: () => ({ status: 403, body: { reason: "Given APIKey does not exists" } }),
  forbidden: (reason = "Forbidden resource") => ({ status: 403, body: { reason } }),
  paymentRequired: () => ({ status: 402, body: { message: "Payment Required" } }),
  rateLimited: (retryAfter) => ({ status: 429, body: { message: "Too Many Requests" }, headers: retryAfter === undefined ? {} : { "retry-after": String(retryAfter) } }),
  serverError: (status = 500, message = "Internal Server Error") => ({ status, body: { message } }),
  notJson: (status = 200, text = "<html>gateway</html>") => ({ status, body: text, headers: { "content-type": "text/html" } }),
  redirect: (location, status = 302) => ({ redirect: location, status }),
  timeout: () => ({ hang: true }),
  offline: () => ({ offline: true }),
  notFound: (reason) => ({ status: 404, body: { reason } })
};

function headersOf(map) {
  const lower = {};
  for (const k of Object.keys(map || {})) lower[k.toLowerCase()] = String(map[k]);
  return {
    get(name) {
      const v = lower[String(name).toLowerCase()];
      return v === undefined ? null : v;
    }
  };
}

function lowerHeaders(h) {
  const out = {};
  for (const k of Object.keys(h || {})) out[k.toLowerCase()] = h[k];
  return out;
}

// accounts: [{ key, secret, projects }]
function createMockScenario({ accounts = [], fallback = null } = {}) {
  const requests = [];
  const scripts = []; // { method, path (string or RegExp), answers: [], origin }
  let catchAll = fallback;

  function record(url, init) {
    const u = new URL(url);
    const headers = lowerHeaders(init.headers);
    let body = null;
    if (typeof init.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = null;
      }
    }
    const r = {
      method: init.method || "GET",
      url,
      origin: u.origin,
      path: u.pathname,
      search: u.search,
      query: Object.fromEntries(u.searchParams),
      headers,
      authorization: headers.authorization || null,
      redirectMode: init.redirect || null,
      bodyText: typeof init.body === "string" ? init.body : null,
      body
    };
    requests.push(r);
    return r;
  }

  function scripted(r) {
    for (let i = scripts.length - 1; i >= 0; i--) {
      const s = scripts[i];
      if (s.method !== "*" && s.method !== r.method) continue;
      if (s.origin && s.origin !== r.origin) continue;
      if (s.path instanceof RegExp ? !s.path.test(r.path) : s.path !== r.path) continue;
      const a = s.answers.length > 1 ? s.answers.shift() : s.answers[0];
      return typeof a === "function" ? a(r) : a;
    }
    return undefined;
  }

  function accountOf(auth) {
    return accounts.find((a) => auth === basic(a)) || null;
  }

  function defaultAnswer(r) {
    if (r.origin !== API_ORIGIN) return { status: 404, body: "not found" };
    if (!r.authorization) return answers.unauthorized();
    const account = accountOf(r.authorization);
    if (!account) return answers.unknownKey();
    if (r.method === "GET" && r.path === "/v1/models") return answers.ok({ models: [], nextPaginationToken: null });
    if (r.method === "GET" && r.path === "/v1/projects") return answers.ok({ projects: account.projects || [] });
    return answers.notFound(`Route ${r.path} not found`);
  }

  function respond(a) {
    const text = a.body === undefined ? "" : typeof a.body === "string" ? a.body : JSON.stringify(a.body);
    return { status: a.status, headers: headersOf({ "content-type": "application/json", ...(a.headers || {}) }), text: () => Promise.resolve(text) };
  }

  async function fetch(url, init = {}) {
    // As fetch does: a signal already aborted refuses the request before it is sent, so nothing is recorded.
    if (init.signal && init.signal.aborted) {
      const e = new Error("This operation was aborted");
      e.name = "AbortError";
      throw e;
    }
    const r = record(url, init);
    let a = scripted(r);
    if (a === undefined && catchAll) a = catchAll({ ...r, account: accountOf(r.authorization) });
    if (a === undefined) a = defaultAnswer(r);
    if (a.offline) throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED") });
    if (a.hang) {
      return new Promise((resolve, reject) => {
        if (init.signal) {
          init.signal.addEventListener("abort", () => {
            const e = new Error("This operation was aborted");
            e.name = "AbortError";
            reject(e);
          });
        }
      });
    }
    if (a.redirect) {
      const mode = init.redirect || "follow";
      if (mode === "error") throw new TypeError("fetch failed", { cause: new Error("unexpected redirect") });
      if (mode === "manual") return respond({ status: a.status || 302, body: "", headers: { location: a.redirect } });
      return fetch(new URL(a.redirect, url).href, init);
    }
    return respond(a);
  }

  return {
    fetch,
    requests,
    accounts,
    // Scripts answers for a method and a path ("/v1/..." or a RegExp). Each
    // call takes the next answer; the last one stays.
    on(method, path, ...list) {
      scripts.push({ method, path, answers: list.length ? list : [answers.ok()] });
      return this;
    },
    // A function (request with its account) -> answer | undefined, asked
    // before the defaults.
    setFallback(fn) {
      catchAll = fn;
    },
    to(pathPrefix) {
      return requests.filter((r) => r.path.startsWith(pathPrefix));
    },
    elsewhere() {
      return requests.filter((r) => r.origin !== API_ORIGIN);
    },
    reset() {
      requests.length = 0;
      scripts.length = 0;
    }
  };
}

// Timers that run every wait in 1 ms and record what was asked for, so a
// 60 s timeout runs at once and the test can still check it was 60 s.
function fastTimers() {
  const asked = [];
  return {
    asked,
    setTimeout(fn, ms) {
      asked.push(ms);
      return setTimeout(fn, 1);
    },
    clearTimeout(h) {
      clearTimeout(h);
    }
  };
}

// A client on the fake, with recorded sleeps. extra: createClient options.
function clientOn(mock, pair, extra = {}) {
  const clientMod = require("../../core/scenario/client.js");
  const sleeps = [];
  const client = clientMod.createClient({
    fetch: mock.fetch,
    AbortController: globalThis.AbortController,
    credentials: () => pair,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    ...extra
  });
  return { client, sleeps };
}

// ---- Credential store and data files (no keychain, no disk) ----------------

function fakeStore({ kind = "keychain" } = {}) {
  const entries = new Map();
  const fail = { get: false, set: false, remove: false };
  const calls = [];
  return {
    kind,
    entries,
    fail,
    calls,
    async get(name) {
      calls.push(["get", name]);
      if (fail.get) throw new Error("store read failed");
      return entries.has(name) ? entries.get(name) : null;
    },
    async set(name, text) {
      calls.push(["set", name]);
      if (fail.set) throw new Error("store write failed");
      entries.set(name, text);
    },
    async remove(name) {
      calls.push(["remove", name]);
      if (fail.remove) throw new Error("store remove failed");
      entries.delete(name);
    }
  };
}

// fail.write: "false" (writeDataAtomic answers false) or "throw".
function fakeFiles() {
  const files = new Map();
  const fail = { write: null, remove: false };
  return {
    files,
    fail,
    async readDataText(name) {
      return files.has(name) ? files.get(name) : null;
    },
    async writeDataAtomic(name, text) {
      if (fail.write === "false") return false;
      if (fail.write === "throw") throw new Error("disk full");
      files.set(name, text);
      return true;
    },
    async removeData(name) {
      if (fail.remove) throw new Error("remove failed");
      files.delete(name);
    }
  };
}

module.exports = {
  API_BASE,
  API_ORIGIN,
  KEY,
  SECRET,
  MEMBER_EMAIL,
  OTHER_KEY_ID,
  answers,
  basic,
  newKeyPair,
  projectRecord,
  createMockScenario,
  fastTimers,
  clientOn,
  fakeStore,
  fakeFiles
};
