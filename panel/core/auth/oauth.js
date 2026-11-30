"use strict";
// Sign in with Scenario in the browser: the OAuth 2.0 device authorization
// grant (RFC 8628) against Scenario's identity provider, and the session that
// keeps the access token fresh. Adapted from the Scenario plugin for
// Photoshop (MIT, Copyright (c) 2026 Scenario), file plugin/src/auth/oauth.js:
// the panel's paths and wording, no development target.
//
// - The panel asks for a device code, shows its short user code, opens the
//   verification page in the system browser and polls the token endpoint
//   until the person approves, denies, cancels or the code expires.
// - The panel is a public client: it sends its client id, never a secret.
// - Requests go to the issuer's origin only, form encoded, with redirects
//   refused. Token answers are never logged; tokens go to the redactor.
// - Changed here: a token asked for while a refresh runs waits for that
//   refresh and gets its token; a poll that got no answer is retried less
//   often; the panel never polls for a code past its own end.
// - account.js keeps the refresh token in the system's credential store. The
//   access token lives in memory only, so a new After Effects start refreshes
//   once. A refresh rotates the refresh token; one refresh runs at a time.

var API = require("../../shared/scenario-api.json");
var b64 = require("../util/base64url.js");
var utf8 = require("../util/utf8.js");
var errorsMod = require("../scenario/errors.js");

var CFG = API.oauth;
var DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

// What a sign-in or a refresh can end with, besides tokens. The panel words
// each one (account-view.js); none carries a token.
function OAuthError(state, message) {
  this.name = "OAuthError";
  this.state = state;
  this.message = message;
}
OAuthError.prototype = Object.create(Error.prototype);
OAuthError.prototype.constructor = OAuthError;

function originOf(url) {
  var m = /^(https?:\/\/[^\/?#]+)/i.exec(String(url));
  return m ? m[1].toLowerCase() : null;
}

// The application of shared/scenario-api.json. Tests pass their own target.
function productionTarget() {
  return { issuer: CFG.issuer, client_id: CFG.client_id, scope: CFG.scope, api_base: API.base_url };
}

function form(fields) {
  var parts = [];
  for (var k in fields) {
    if (!Object.prototype.hasOwnProperty.call(fields, k)) continue;
    if (fields[k] === null || fields[k] === undefined) continue;
    parts.push(encodeURIComponent(k) + "=" + encodeURIComponent(String(fields[k])));
  }
  return parts.join("&");
}

function parseJson(text) {
  if (typeof text !== "string" || !text) return null;
  try {
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

// The claims of a JWT access token, read without checking the signature:
// Scenario's API checks it. Only `sub` (who signed in) and `exp` are used.
function claims(token) {
  if (typeof token !== "string") return null;
  var parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    var c = JSON.parse(utf8.decode(b64.decode(parts[1])));
    return c && typeof c === "object" ? c : null;
  } catch (e) {
    return null;
  }
}

// A token answer, checked. nowMs: when the request was sent, so the expiry
// errs early. kept: the refresh token in use, for a refresh whose answer
// names no new one (RFC 6749, 6: the server may issue one); a sign-in's own
// answer must carry its refresh token.
function tokensFrom(body, nowMs, kept) {
  if (!body || typeof body.access_token !== "string" || !body.access_token) return null;
  if (typeof body.token_type !== "string" || body.token_type.toLowerCase() !== "bearer") return null;
  var refreshToken = typeof body.refresh_token === "string" && body.refresh_token ? body.refresh_token : kept || null;
  if (!refreshToken) return null;
  var c = claims(body.access_token);
  var subject = c && typeof c.sub === "string" && c.sub ? c.sub : null;
  if (!subject) return null;
  var life = typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : c && typeof c.exp === "number" ? c.exp - Math.floor(nowMs / 1000) : 0;
  // The ID token (scope openid) names the account's email, shown in the
  // panel; it must be about the same person as the access token.
  var id = claims(body.id_token);
  var email = id && id.sub === subject && typeof id.email === "string" ? id.email : null;
  return { access_token: body.access_token, refresh_token: refreshToken, expires_at: nowMs + Math.max(0, life) * 1000, subject: subject, email: email };
}

// o: { fetch, AbortController, timers: {setTimeout, clearTimeout, now},
//      target: {issuer, client_id, scope}, redactor, sleep(ms) (tests) }
function createOAuth(o) {
  var target = o.target || productionTarget();
  var issuer = String(target.issuer).replace(/\/+$/, "");
  var issuerOrigin = originOf(issuer);
  var setT = (o.timers && o.timers.setTimeout) || setTimeout;
  var clearT = (o.timers && o.timers.clearTimeout) || clearTimeout;
  var now =
    (o.timers && o.timers.now) ||
    function () {
      return Date.now();
    };
  var sleep =
    o.sleep ||
    function (ms) {
      return new Promise(function (resolve) {
        setT(resolve, ms);
      });
    };

  // Waits ms, or until `stop` (a promise) settles, whichever comes first: a Cancel does not sit out the rest of an
  // interval, and the timer of a wait that was stopped is cleared.
  function wait(ms, stop) {
    if (!stop) return sleep(ms);
    if (o.sleep) return Promise.race([sleep(ms), stop]);
    return new Promise(function (resolve) {
      var timer = setT(resolve, ms);
      stop.then(function () {
        clearT(timer);
        resolve();
      });
    });
  }

  function remember(t) {
    if (!o.redactor || !t) return;
    o.redactor.add(t.access_token);
    o.redactor.add(t.refresh_token);
  }

  // One form POST to the issuer. Resolves { status, body }; rejects with
  // OAuthError("offline") when nothing came back.
  async function post(path, fields) {
    if (typeof o.fetch !== "function") throw new OAuthError("failed", "This panel has no network function.");
    var url = issuer + path;
    if (originOf(url) !== issuerOrigin) throw new OAuthError("failed", "Sign-in requests go to the identity provider only.");
    var controller = null;
    if (o.AbortController) {
      try {
        controller = new o.AbortController();
      } catch (e) {
        controller = null;
      }
    }
    var init = {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      body: form(fields),
      redirect: "error"
    };
    if (controller) init.signal = controller.signal;
    var timer = null;
    var timeout = new Promise(function (resolve, reject) {
      timer = setT(function () {
        try {
          if (controller) controller.abort();
        } catch (e) {
          // nothing more to do
        }
        reject(new OAuthError("offline", "No answer from Scenario's sign-in."));
      }, CFG.timeout_ms);
    });
    var work = Promise.resolve()
      .then(function () {
        return o.fetch(url, init);
      })
      .then(function (res) {
        return Promise.resolve(res.text()).then(function (text) {
          return { status: res.status, body: parseJson(text) };
        });
      });
    try {
      return await Promise.race([work, timeout]);
    } catch (e) {
      if (e instanceof OAuthError) throw e;
      throw new OAuthError("offline", "No connection to Scenario's sign-in.");
    } finally {
      clearT(timer);
    }
  }

  // The answer's error code, when it is written like one (RFC 6749, 5.2: lower case words). Any other text an
  // answer puts there is not repeated in a message a person reads.
  function errorCode(res) {
    return res.body && typeof res.body.error === "string" && /^[a-z][a-z_]{0,39}$/.test(res.body.error) ? res.body.error : null;
  }

  // Step 1: a device code and the user code to show. The verification page
  // must be an https page; the complete link carries the user code.
  async function startDevice() {
    // The code's life counts from before the request, so the answer's delay never extends it.
    var asked = now();
    var res = await post(CFG.device_authorization_path, { client_id: target.client_id, scope: target.scope || CFG.scope });
    var b = res.body;
    if (res.status !== 200 || !b || typeof b.device_code !== "string" || typeof b.user_code !== "string" || typeof b.verification_uri !== "string") {
      throw new OAuthError("failed", "Scenario's sign-in did not start (HTTP " + res.status + (errorCode(res) ? ", " + errorCode(res) : "") + ").");
    }
    var page = typeof b.verification_uri_complete === "string" ? b.verification_uri_complete : b.verification_uri;
    if (!/^https:\/\//i.test(page) || !/^https:\/\//i.test(b.verification_uri)) throw new OAuthError("failed", "Scenario's sign-in page is not an https page.");
    var interval = typeof b.interval === "number" && b.interval > 0 ? b.interval : CFG.poll_default_interval_s;
    var life = typeof b.expires_in === "number" && b.expires_in > 0 ? b.expires_in : CFG.device_default_life_s;
    if (o.redactor) o.redactor.add(b.device_code);
    return {
      device_code: b.device_code,
      user_code: b.user_code,
      verification_uri: b.verification_uri,
      page: page,
      interval_s: interval,
      expires_at: asked + life * 1000
    };
  }

  // Step 2: polls until the person approves (tokens), denies, cancels or the
  // code expires. hooks: { cancelled() -> boolean, onWait(seconds), stop (a
  // promise that settles at Cancel, so the wait between two polls ends) }.
  async function waitForApproval(device, hooks) {
    hooks = hooks || {};
    var cancelled = hooks.cancelled || function () {
      return false;
    };
    var interval = device.interval_s;
    for (;;) {
      if (cancelled()) throw new OAuthError("cancelled", "Sign-in cancelled.");
      if (now() >= device.expires_at) throw new OAuthError("expired", "The sign-in code expired.");
      // Never asleep past the code's own end: no request is sent for a code this panel knows is over.
      await wait(Math.min(interval * 1000, device.expires_at - now()), hooks.stop);
      if (cancelled()) throw new OAuthError("cancelled", "Sign-in cancelled.");
      if (now() >= device.expires_at) throw new OAuthError("expired", "The sign-in code expired.");
      var sent = now();
      var res;
      try {
        res = await post(CFG.token_path, { grant_type: DEVICE_GRANT, device_code: device.device_code, client_id: target.client_id });
      } catch (e) {
        // A lost answer is retried until the code expires, less often each time (RFC 8628, 3.5).
        if (e.state === "offline") {
          interval = Math.min(Math.max(interval * 2, interval + 1), Math.max(interval, CFG.poll_max_interval_s));
          if (hooks.onWait) hooks.onWait(interval);
          continue;
        }
        throw e;
      }
      if (res.status === 200) {
        var t = tokensFrom(res.body, sent);
        if (!t) throw new OAuthError("failed", "Scenario's sign-in answered without a usable token.");
        remember(t);
        return t;
      }
      var code = errorCode(res);
      if (code === "authorization_pending") continue;
      if (code === "slow_down") {
        interval += CFG.slow_down_step_s;
        continue;
      }
      if (code === "access_denied") throw new OAuthError("denied", "The sign-in was declined in the browser.");
      if (code === "expired_token") throw new OAuthError("expired", "The sign-in code expired.");
      throw new OAuthError("failed", "Scenario's sign-in refused the code (HTTP " + res.status + (code ? ", " + code : "") + ").");
    }
  }

  // A refresh: new tokens, the refresh token rotated. A refused refresh token
  // ends the session ("ended"); a lost answer is "offline" and keeps it. A
  // client error (invalid_client, unauthorized_client) is about the
  // application's registration, not this person's grant: it keeps the session.
  async function refresh(refreshToken) {
    var sent = now();
    var res = await post(CFG.token_path, { grant_type: "refresh_token", refresh_token: refreshToken, client_id: target.client_id });
    if (res.status === 200) {
      var t = tokensFrom(res.body, sent, refreshToken);
      if (!t) throw new OAuthError("failed", "Scenario's sign-in answered without a usable token.");
      remember(t);
      return t;
    }
    var code = errorCode(res);
    if (code === "invalid_grant") throw new OAuthError("ended", "The Scenario sign-in ended. Sign in again.");
    if (res.status === 429 || res.status >= 500) throw new OAuthError("offline", "Scenario's sign-in is busy. Try again in a moment.");
    throw new OAuthError("failed", "Scenario's sign-in refused the refresh (HTTP " + res.status + (code ? ", " + code : "") + ").");
  }

  // Sign out: asks the identity provider to revoke the refresh token. Best
  // effort; the plugin forgets the token either way.
  async function revoke(refreshToken) {
    try {
      var res = await post(CFG.revocation_path, { token: refreshToken, token_type_hint: "refresh_token", client_id: target.client_id });
      return res.status === 200;
    } catch (e) {
      return false;
    }
  }

  return { startDevice: startDevice, waitForApproval: waitForApproval, refresh: refresh, revoke: revoke, target: target, issuer: issuer };
}

// The tokens of one signed-in account. The access token is refreshed when it
// has less than refresh_margin_s left, one refresh at a time; the rotated
// refresh token is saved before the new access token is used.
// o: { oauth, refresh_token, access_token, expires_at, now(),
//      save(refreshToken) -> Promise, onEnd() }
function createSession(o) {
  var refreshToken = o.refresh_token;
  var access = o.access_token || null;
  var expiresAt = o.expires_at || 0;
  var pending = null;
  var ended = false;
  var now =
    o.now ||
    function () {
      return Date.now();
    };

  function fresh() {
    return access && expiresAt - now() > CFG.refresh_margin_s * 1000;
  }

  async function renew() {
    var t;
    try {
      t = await o.oauth.refresh(refreshToken);
    } catch (e) {
      if (e && e.state === "ended") {
        ended = true;
        access = null;
        if (o.onEnd) {
          try {
            await o.onEnd();
          } catch (e2) {
            // the request fails as signed out either way
          }
        }
        throw new errorsMod.ScenarioError("NotSignedIn", "The Scenario sign-in ended. Sign in again in the panel.");
      }
      if (e && e.state === "offline") throw new errorsMod.ScenarioError("Offline", e.message);
      throw new errorsMod.ScenarioError("Internal", (e && e.message) || "The Scenario sign-in could not be refreshed.");
    }
    refreshToken = t.refresh_token;
    access = t.access_token;
    expiresAt = t.expires_at;
    // The old refresh token no longer works: a save that fails leaves this
    // start signed in, and the next start asks to sign in again.
    try {
      await o.save(t.refresh_token);
    } catch (e) {
      if (o.onSaveFailed) o.onSaveFailed(e);
    }
    // The token of this refresh, whatever was asked of the session while it was saved.
    return t.access_token;
  }

  // The access token for the next request. `force` drops the current one
  // first (after a 401). refused: the token that 401 was for; when the session
  // already holds a newer one, that refusal says nothing about it and the
  // newer token is given.
  async function token(force, refused) {
    if (ended) throw new errorsMod.ScenarioError("NotSignedIn", "The Scenario sign-in ended. Sign in again in the panel.");
    // A refresh in progress answers every caller, the one that asks for a new token included: its token is new.
    if (pending) return pending;
    if (force && !(refused && access && refused !== access)) access = null;
    if (fresh()) return access;
    if (!pending) {
      pending = renew().then(
        function (v) {
          pending = null;
          return v;
        },
        function (e) {
          pending = null;
          throw e;
        }
      );
    }
    return pending;
  }

  return {
    token: token,
    // After a write answered 401: the next request gets a new token, unless the one refused was already replaced.
    invalidate: function (refused) {
      if (!refused || refused === access) access = null;
    },
    ended: function () {
      return ended;
    },
    refreshToken: function () {
      return refreshToken;
    },
    // The tokens as they are now, to hand this sign-in to the session that keeps it.
    tokens: function () {
      return { refresh_token: refreshToken, access_token: access, expires_at: expiresAt };
    }
  };
}

module.exports = { createOAuth: createOAuth, createSession: createSession, OAuthError: OAuthError, claims: claims, tokensFrom: tokensFrom, productionTarget: productionTarget, form: form, DEVICE_GRANT: DEVICE_GRANT };
