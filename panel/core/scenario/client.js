"use strict";
// Taken from the Scenario plugin for Photoshop (MIT, Copyright (c) 2026 Scenario), file plugin/src/scenario/client.js,
// then changed here: the refusal of a /generate path outside a price check or the paid request decodes percent
// escapes and ignores case, and refuses a broken escape; two messages (no network function, no account saved in the
// panel, the second from texts.js); one comment on redirects; the path of the shared folder; the account checked again
// after a wait for a token, and a token asked again after a wait between two tries of a read. "SPEC" in the comments below is that plugin's spec
// (PS SPEC).
// REST client for Scenario's API (SPEC 2.3, module `scenario`).
//
// - Every URL is the API base plus a relative path, so the Authorization
//   header (HTTP Basic with a key and secret, or Bearer with a browser
//   sign-in's access token) can only go to api.cloud.scenario.com.
//   Downloads and uploads to other hosts will use their own code, never this
//   client.
// - A browser sign-in's requests carry the chosen project as the projectId
//   query parameter (the account itself has no project), except reads that
//   ask for none (`unscoped`, the team listing). The token comes from the
//   session at each request, refreshed when it is about to expire; a read
//   answered 401 gets one new token and one more try; a write answered 401 is
//   not sent again, and the next request gets a new token.
// - Waiting for that token is the one wait before a request leaves. When the
//   saved account or its project is no longer the one the request was made
//   for once the token is there, nothing is sent (`beforeSend`,
//   `accountChanged`): a sign-out or a project change during a refresh never
//   lets a paid request or an upload leave.
// - A read about a job names that job's own project (`project`), which can be
//   another project of the same sign-in than the one chosen now: it is sent
//   while that sign-in is the saved one, whatever its project.
// - Redirects are refused (`redirect: "error"`): no redirected request carries
//   the key. The panel's network function refuses redirects on this host.
// - Reads (GET) retry on 429 and on 502 to 504; nothing else is retried.
// - Request and response bodies are never logged.
//
// - Generation: a POST to /generate is one of two things, and anything else
//   is refused before it leaves. A price check: `priceCheck: true` and the
//   frozen query object of scenario/dry-run.js itself (compared by identity,
//   so no other flag value can be sent). Or the paid request: `paid` set to
//   the frozen marker of scenario/paid.js (by identity) and no query at all,
//   so the paid URL never carries the price-check flag.
// - Paid requests (`paid` set) are never retried and time out after 60 s
//   (SPEC 6.1 item 8). Errors raised before anything is sent carry
//   `beforeSend: true`, so a caller never reads them as a lost answer. The
//   rule that the paid request carries no query applies to what the caller
//   passes; a browser sign-in's projectId is the only parameter added.
//
// The catalog, model schemas, price checks, asset uploads and the paid
// request are built on request() in their own modules.

var API = require("../../shared/scenario-api.json");
var errorsMod = require("./errors.js");
var utf8 = require("../util/utf8.js");
var b64 = require("../util/base64url.js");
var priceChecks = require("./dry-run.js");
var paidMod = require("./paid.js");
var texts = require("../texts.js");

var PAID_TIMEOUT_MS = API.paid.timeout_ms;

function basicToken(pair) {
  return b64.encodeStandard(utf8.encode(pair.key + ":" + pair.secret));
}

function originOf(url) {
  var m = /^(https?:\/\/[^\/?#]+)/i.exec(String(url));
  return m ? m[1].toLowerCase() : null;
}

function queryString(query) {
  if (!query) return "";
  var parts = [];
  for (var k in query) {
    if (!Object.prototype.hasOwnProperty.call(query, k)) continue;
    var v = query[k];
    if (v === null || v === undefined) continue;
    parts.push(encodeURIComponent(k) + "=" + encodeURIComponent(String(v)));
  }
  return parts.length ? "?" + parts.join("&") : "";
}

function parseJson(text) {
  if (typeof text !== "string" || !text) return null;
  try {
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

// opts: { fetch, AbortController, timers: {setTimeout, clearTimeout},
//         credentials() -> {key, secret} | {session, project_id} | null, redactor,
//         baseUrl and sleep(ms) (tests only) }
function createClient(opts) {
  var baseUrl = String(opts.baseUrl || API.base_url).replace(/\/+$/, "");
  var apiOrigin = originOf(baseUrl);
  var fetchFn = opts.fetch;
  var AC = opts.AbortController || null;
  var setT = (opts.timers && opts.timers.setTimeout) || setTimeout;
  var clearT = (opts.timers && opts.timers.clearTimeout) || clearTimeout;
  var redactor = opts.redactor || null;

  var sleep =
    opts.sleep ||
    function (ms) {
      return new Promise(function (resolve) {
        setT(resolve, ms);
      });
    };

  function cleaner(pair, bearer) {
    return function (text) {
      var out = String(text);
      if (pair || bearer) {
        var values = pair ? [pair.key, pair.secret, basicToken(pair)] : [bearer];
        for (var i = 0; i < values.length; i++) if (values[i] && values[i].length >= 4) out = out.split(values[i]).join("[redacted]");
      }
      return redactor ? redactor.apply(out) : out;
    };
  }

  function buildUrl(path, query) {
    if (typeof path !== "string" || path.charAt(0) !== "/" || path.indexOf("//") >= 0 || /[?#\\]/.test(path) || /(^|\/)\.\.?(\/|$)/.test(path)) {
      throw new errorsMod.ScenarioError("Internal", "API paths are relative to the API base.");
    }
    return baseUrl + path + queryString(query);
  }

  // before(): called in the same turn as the network function, last thing before the request leaves; what it throws
  // (a refusal marked beforeSend) is given back as it is.
  function once(url, init, timeoutMs, before) {
    var controller = null;
    if (AC) {
      try {
        controller = new AC();
      } catch (e) {
        controller = null;
      }
    }
    if (controller) init.signal = controller.signal;
    var timer = null;
    var timedOut = false;
    var timeout = new Promise(function (resolve, reject) {
      timer = setT(function () {
        timedOut = true;
        try {
          if (controller) controller.abort();
        } catch (e) {
          // nothing more to do
        }
        reject(errorsMod.timeoutError(timeoutMs));
      }, timeoutMs);
    });
    var work = Promise.resolve()
      .then(function () {
        if (before) before();
        return fetchFn(url, init);
      })
      .then(function (res) {
        return Promise.resolve(res.text()).then(function (text) {
          return { status: res.status, headers: res.headers, text: text };
        });
      });
    return Promise.race([work, timeout]).then(
      function (r) {
        clearT(timer);
        return r;
      },
      function (e) {
        clearT(timer);
        if (e && e.beforeSend) throw e;
        if (timedOut || (e && e.type === "Offline")) throw errorsMod.timeoutError(timeoutMs);
        throw errorsMod.networkError(e);
      }
    );
  }

  function refuse(type, text) {
    var e = new errorsMod.ScenarioError(type, text);
    e.beforeSend = true;
    return e;
  }

  // SPEC 6.1 items 1 and 8: a request to /generate is a price check with the
  // constant from dry-run.js, or the paid request with the marker from
  // paid.js and no query string.
  function guardGenerate(method, path, o) {
    // Compared without case and with percent escapes read, so "/Generate"
    // or "/%67enerate" (which a server may route the same) is guarded too.
    var seen = path;
    try {
      seen = decodeURIComponent(path);
    } catch (e) {
      throw refuse("Internal", "Refused before sending: the API path has a broken escape.");
    }
    if (!/^\/generate(\/|$)/i.test(seen)) return;
    if (method === "POST" && o.priceCheck === true && o.query === priceChecks.DRY_RUN_QUERY && !o.paid) return;
    if (method === "POST" && o.paid === paidMod.PAID_REQUEST && o.priceCheck !== true && (o.query === undefined || o.query === null)) return;
    throw refuse("Internal", "Refused before sending: a request to /generate must be a price check or the paid request, and the paid request carries no query.");
  }

  // The access token of a browser sign-in, before anything is sent.
  // refused: the token a 401 was answered for, so a newer one the session already holds is not thrown away.
  async function bearerOf(sessionCreds, force, refused) {
    if (!sessionCreds.session || typeof sessionCreds.session.token !== "function") throw refuse("NotSignedIn", "The Scenario sign-in is not available. Sign in again in the panel.");
    try {
      return await sessionCreds.session.token(force, refused);
    } catch (e) {
      if (e && e.type) {
        e.beforeSend = true;
        throw e;
      }
      throw refuse("Internal", "The Scenario sign-in could not give a token.");
    }
  }

  // After a wait for a token: the saved account is still the one this request was prepared for, or nothing is sent.
  // A request with its own credentials (a sign-in's first reads) has no saved account to compare.
  function stillSame(browser, o) {
    if (o.credentials || !opts.credentials) return;
    var cur = opts.credentials();
    // a request that names its own project holds for the sign-in, whichever project is chosen now
    if (cur && cur.session === browser.session && (o.project || cur.project_id === browser.project_id)) return;
    var e = refuse("NotSignedIn", "The Scenario account or project changed before the request was sent.");
    e.accountChanged = !!cur;
    throw e;
  }

  // o: { query, body, credentials (overrides the saved account, for Save and
  //      test and a sign-in's first reads), unscoped (a browser sign-in's read
  //      that names no project), project (a browser sign-in's read about a
  //      job made in that project; never with paid or priceCheck), retries,
  //      timeoutMs, paid, priceCheck, onWait(seconds, error) }
  // Resolves { status, body }; rejects with a ScenarioError.
  async function request(method, path, o) {
    o = o || {};
    guardGenerate(method, String(path), o);
    if (typeof fetchFn !== "function") throw refuse("Internal", "This panel has no network function.");
    var pair = o.credentials || (opts.credentials ? opts.credentials() : null);
    var browser = pair && pair.session ? pair : null;
    if (!browser && (!pair || !pair.key || !pair.secret)) throw refuse("NotSignedIn", texts.T.no_account);
    // Only a read may name another project than the chosen one: what is paid or priced goes to the chosen project.
    // An id is what the sign-in keeps for a project (account.js: no white space, 512 characters at most); it is
    // percent-encoded into the query.
    if (o.project !== undefined && o.project !== null && (method !== "GET" || o.paid || o.priceCheck || typeof o.project !== "string" || !/^\S{1,512}$/.test(o.project))) throw refuse("Internal", "Refused before sending: only a read names its own project.");
    var projectId = browser ? o.project || browser.project_id : null;
    if (browser && !o.unscoped && !projectId) throw refuse("NotSignedIn", "Choose a Scenario project first.");
    var url;
    try {
      url = buildUrl(path, o.query);
    } catch (e) {
      e.beforeSend = true;
      throw e;
    }
    if (o.paid === paidMod.PAID_REQUEST && url.indexOf("?") >= 0) throw refuse("Internal", "Refused before sending: the paid request carries no query string.");
    if (browser && !o.unscoped) url += (url.indexOf("?") >= 0 ? "&" : "?") + encodeURIComponent(API.sign_in.project_query) + "=" + encodeURIComponent(projectId);
    var bearer = browser ? await bearerOf(browser, false) : null;
    if (browser) stillSame(browser, o);
    var headers = { Accept: "application/json" };
    // Always true for a URL built above; kept as the one place the header is set.
    if (originOf(url) === apiOrigin) headers.Authorization = browser ? "Bearer " + bearer : "Basic " + basicToken(pair);
    var init = { method: method, headers: headers, redirect: "error" };
    if (o.body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(o.body);
    }
    var isRead = method === "GET" && !o.paid;
    var retries = isRead ? (o.retries === undefined ? API.reads.retries : o.retries) : 0;
    var timeoutMs = o.timeoutMs || (o.paid ? PAID_TIMEOUT_MS : API.reads.timeout_ms);
    var clean = cleaner(browser ? null : pair, bearer);
    var renewed = false;
    // The saved account is checked once more as the request is handed to the network.
    var lastCheck = browser
      ? function () {
          stillSame(browser, o);
        }
      : null;
    for (var attempt = 0; ; attempt++) {
      var res = await once(url, Object.assign({}, init, { headers: Object.assign({}, headers) }), timeoutMs, lastCheck);
      var body = parseJson(res.text);
      if (res.status >= 200 && res.status < 300) return { status: res.status, body: body };
      // A browser sign-in's token can be revoked or rotated elsewhere: a read
      // answered 401 asks for a new token once and tries again.
      if (browser && isRead && res.status === 401 && !renewed) {
        renewed = true;
        // Checked before a token is asked for too: no refresh starts for an account that was signed out meanwhile.
        stillSame(browser, o);
        bearer = await bearerOf(browser, true, bearer);
        stillSame(browser, o);
        headers.Authorization = "Bearer " + bearer;
        clean = cleaner(null, bearer);
        attempt--;
        continue;
      }
      // A write is never sent twice, but the token it was refused with is
      // dropped so the next request does not reuse it.
      if (browser && !isRead && res.status === 401 && typeof browser.session.invalidate === "function") browser.session.invalidate(bearer);
      var err = errorsMod.fromResponse(res.status, body !== null ? body : res.text, res.headers, clean);
      if (attempt < retries && API.reads.retry_statuses.indexOf(res.status) >= 0) {
        var wait = res.status === 429 ? err.retryAfterS || API.reads.rate_limit_default_wait_s : API.reads.server_error_wait_s;
        wait = Math.max(1, Math.min(API.reads.rate_limit_max_wait_s, wait));
        if (o.onWait) o.onWait(wait, err);
        await sleep(wait * 1000);
        // The token may have run out during the wait: the session gives the one to use now (the same if still good).
        if (browser) {
          stillSame(browser, o);
          bearer = await bearerOf(browser, false);
          stillSame(browser, o);
          headers.Authorization = "Bearer " + bearer;
          clean = cleaner(null, bearer);
        }
        continue;
      }
      throw err;
    }
  }

  return { request: request, baseUrl: baseUrl };
}

module.exports = { createClient: createClient, basicToken: basicToken, originOf: originOf, PAID_TIMEOUT_MS: PAID_TIMEOUT_MS };
