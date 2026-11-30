"use strict";
// A fake of Scenario's identity provider on the fake Scenario API of
// mock-scenario.js (the same fetch, no socket): the device authorization
// grant (RFC 8628), refresh with rotation and revocation, with the error
// answers the Scenario plugin for Photoshop measured on 2026-11-03. Also the
// API's side of a browser sign-in: a Bearer token it issued reads
// GET /v1/teams and the chosen project's GET /v1/models.
//
// Tokens are made per test; the access token is a JWT whose claims name the
// subject, like the real one, with a dummy signature (the panel never
// checks it, Scenario's API does). Every value is fake.

const crypto = require("node:crypto");

const ISSUER = "https://clerk.scenario.com";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
}

function jwt(claims) {
  return `${b64url({ alg: "RS256", typ: "at+jwt" })}.${b64url(claims)}.${crypto.randomBytes(16).toString("base64url")}`;
}

// The email of a test account, built at run time so no address is written in a file.
function emailOf(name) {
  return [name, "example.invalid"].join("@");
}

function formOf(text) {
  return Object.fromEntries(new URLSearchParams(String(text || "")));
}

// A team record of GET /v1/teams.
function team(id, name, projects) {
  return { id, name, projects: projects.map(([pid, pname]) => ({ id: pid, name: pname })) };
}

// Installs the identity provider and the Bearer side of the API on `mock`.
// opts: { subject, email (null: no ID token), clientId, approveAfter (polls
//         answered pending), slowDownAt (the poll answered slow_down),
//         outcome ("approve", "deny", "expire"), accessLifeS,
//         teams (the GET /v1/teams list), verification (the page),
//         then (the fallback the fake had: asked for every other request,
//         and for a Bearer request this fake let through) }
function installOAuth(mock, opts = {}) {
  const state = {
    subject: opts.subject || `user_${crypto.randomBytes(6).toString("hex")}`,
    email: opts.email === undefined ? emailOf("signed.in") : opts.email,
    clientId: opts.clientId || "mock_client",
    approveAfter: opts.approveAfter === undefined ? 1 : opts.approveAfter,
    slowDownAt: opts.slowDownAt === undefined ? null : opts.slowDownAt,
    outcome: opts.outcome || "approve",
    accessLifeS: opts.accessLifeS === undefined ? 3600 : opts.accessLifeS,
    teams: opts.teams || [team("team_A", "Studio", [["project_A", "Fall campaign"]])],
    verification: opts.verification || "https://accounts.example.invalid/device",
    polls: 0,
    devices: new Map(),
    refresh: new Map(), // refresh token -> live
    access: new Set(),
    revoked: [],
    // the next refresh answers this instead (e.g. { status: 400, body: { error: "invalid_grant" } })
    refreshAnswer: null
  };

  function issue() {
    const access = jwt({ sub: state.subject, client_id: state.clientId, exp: Math.floor(Date.now() / 1000) + state.accessLifeS });
    const refresh = `rt_${crypto.randomBytes(18).toString("base64url")}`;
    state.access.add(access);
    state.refresh.set(refresh, true);
    const body = { access_token: access, token_type: "Bearer", expires_in: state.accessLifeS, refresh_token: refresh, scope: "openid email profile offline_access" };
    if (state.email) body.id_token = jwt({ sub: state.subject, email: state.email });
    return body;
  }

  const err = (status, error) => ({ status, body: { error } });

  mock.on("POST", "/oauth/device_authorization", (r) => {
    const f = formOf(r.bodyText);
    if (f.client_id !== state.clientId) return err(401, "invalid_client");
    const device = `dc_${crypto.randomBytes(12).toString("base64url")}`;
    const user = "ABCD-EFGH";
    state.devices.set(device, { used: false });
    return { status: 200, body: { device_code: device, user_code: user, verification_uri: state.verification, verification_uri_complete: `${state.verification}?user_code=${user}`, expires_in: 600, interval: 5 } };
  });

  mock.on("POST", "/oauth/token", (r) => {
    const f = formOf(r.bodyText);
    if (f.client_id !== state.clientId) return err(401, "invalid_client");
    if (f.grant_type === DEVICE_GRANT) {
      const d = state.devices.get(f.device_code);
      if (!d || d.used) return err(400, "invalid_grant");
      state.polls += 1;
      if (state.slowDownAt === state.polls) return err(400, "slow_down");
      if (state.polls <= state.approveAfter) return err(400, "authorization_pending");
      if (state.outcome === "deny") return err(400, "access_denied");
      if (state.outcome === "expire") return err(400, "expired_token");
      d.used = true;
      return { status: 200, body: issue() };
    }
    if (f.grant_type === "refresh_token") {
      if (state.refreshAnswer) {
        const a = state.refreshAnswer;
        state.refreshAnswer = null;
        return a;
      }
      if (!state.refresh.get(f.refresh_token)) return err(400, "invalid_grant");
      state.refresh.set(f.refresh_token, false);
      return { status: 200, body: issue() };
    }
    return err(400, "unsupported_grant_type");
  });

  mock.on("POST", "/oauth/token/revoke", (r) => {
    const f = formOf(r.bodyText);
    state.revoked.push(f.token);
    state.refresh.set(f.token, false);
    return { status: 200, body: {} };
  });

  function projectsOf() {
    const out = [];
    for (const t of state.teams) for (const p of t.projects) out.push(p.id);
    return out;
  }

  // The API: a Bearer token this provider issued. A key's requests keep the fake's own answers.
  mock.setFallback((r) => {
    const then = opts.then || (() => undefined);
    if (r.origin !== "https://api.cloud.scenario.com") return then(r);
    const auth = r.authorization || "";
    if (!auth.startsWith("Bearer ")) return then(r);
    if (!state.access.has(auth.slice(7))) return { status: 401, body: { message: "Unauthorized" } };
    if (r.method === "GET" && r.path === "/v1/teams") return { status: 200, body: { teams: state.teams } };
    if (!r.query.projectId || projectsOf().indexOf(r.query.projectId) < 0) return { status: 403, body: { reason: "Forbidden resource" } };
    if (r.method === "GET" && r.path === "/v1/models") return { status: 200, body: { models: [], nextPaginationToken: null } };
    return then(r);
  });

  return {
    state,
    issuer: ISSUER,
    target: { issuer: ISSUER, client_id: state.clientId, scope: "openid email profile offline_access" },
    // requests to the identity provider, in order
    idp: () => mock.requests.filter((r) => r.origin === ISSUER),
    // drops every access token issued so far, as a revocation elsewhere would
    dropAccess() {
      state.access.clear();
    }
  };
}

module.exports = { installOAuth, team, jwt, emailOf, ISSUER, DEVICE_GRANT };
