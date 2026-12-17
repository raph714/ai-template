// A small OAuth 2.1 authorization server for the MCP connector, so the Claude
// and ChatGPT desktop apps can sign in with an admin's Google account.
//
// Flow: the app registers itself (dynamic client registration), sends the
// admin to /oauth/authorize (a static page in public/oauth/ that signs in
// with Firebase Auth and calls /oauth/approve), then trades the code for
// tokens at /oauth/token, with PKCE. Tokens are random strings stored hashed.

import { createHash, randomBytes } from "node:crypto";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, HttpError, Timestamp, col } from "./db.js";
import { adminFromToken } from "./admin-api.js";

const ACCESS_TTL = 60 * 60; // 1 hour
const REFRESH_TTL = 30 * 24 * 60 * 60; // 30 days
const CODE_TTL = 5 * 60;
export const SCOPE = "events";

const sha256 = (s) => createHash("sha256").update(s).digest();
const hashToken = (t) => sha256(t).toString("hex");
const b64url = (buf) => buf.toString("base64url");
const token = (prefix) => `${prefix}_${randomBytes(32).toString("base64url")}`;
const inSeconds = (s) => Timestamp.fromMillis(Date.now() + s * 1000);

export function baseUrl(req) {
  const host = req.get("x-forwarded-host") || req.get("host");
  const proto = host?.startsWith("localhost") || host?.startsWith("127.0.0.1") ? "http" : "https";
  return `${proto}://${host}`;
}

export function protectedResourceMetadata(req) {
  const base = baseUrl(req);
  return { resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: [SCOPE], bearer_methods_supported: ["header"] };
}

export function authServerMetadata(req) {
  const base = baseUrl(req);
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [SCOPE],
  };
}

function validRedirect(uri) {
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    return u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname));
  } catch {
    return false;
  }
}

/** Dynamic client registration (RFC 7591), public clients only. */
export async function register(body) {
  const redirectUris = Array.isArray(body?.redirect_uris) ? body.redirect_uris.map(String) : [];
  if (!redirectUris.length || redirectUris.length > 10 || !redirectUris.every(validRedirect)) {
    throw new HttpError(400, "invalid_redirect_uri");
  }
  const clientName = String(body.client_name || "MCP client").slice(0, 100);
  const ref = col.oauthClients().doc(randomBytes(16).toString("hex"));
  await ref.set({ clientName, redirectUris, createdAt: FieldValue.serverTimestamp() });
  return {
    client_id: ref.id,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: clientName,
    redirect_uris: redirectUris,
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  };
}

async function getClient(clientId) {
  if (!clientId) return null;
  const snap = await col.oauthClients().doc(String(clientId)).get();
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
}

/** For the sign-in page: who is asking. */
export async function describeClient(clientId, redirectUri) {
  const client = await getClient(clientId);
  if (!client) throw new HttpError(400, "This app isn't registered. Remove the connector and add it again.");
  if (!client.redirectUris.includes(redirectUri)) throw new HttpError(400, "The app sent a redirect address it didn't register.");
  return { clientName: client.clientName, redirectHost: new URL(redirectUri).host };
}

/** Called by the sign-in page with the admin's Firebase ID token. Returns where to send the browser. */
export async function approve(idToken, params) {
  let decoded;
  try {
    decoded = await getAuth().verifyIdToken(idToken || "");
  } catch {
    throw new HttpError(401, "Sign-in expired. Try again.");
  }
  const user = await adminFromToken(decoded);
  if (!user) throw new HttpError(403, `${decoded.email || "This account"} isn't an admin.`);
  const { client_id, redirect_uri, state, code_challenge, code_challenge_method, scope, resource } = params || {};
  await describeClient(client_id, redirect_uri);
  if (!code_challenge || code_challenge_method !== "S256") throw new HttpError(400, "The app must use PKCE (S256).");

  const code = token("code");
  await col.oauthCodes().doc(hashToken(code)).set({
    clientId: client_id,
    redirectUri: redirect_uri,
    codeChallenge: code_challenge,
    scope: scope || SCOPE,
    resource: resource || null,
    uid: user.uid,
    email: user.email,
    expiresAt: inSeconds(CODE_TTL),
  });
  const to = new URL(redirect_uri);
  to.searchParams.set("code", code);
  if (state) to.searchParams.set("state", state);
  return { redirect: to.toString() };
}

async function issueTokens({ clientId, uid, email, scope }) {
  const access = token("rta");
  const refresh = token("rtr");
  const base = { clientId, uid, email, scope, createdAt: FieldValue.serverTimestamp() };
  await Promise.all([
    col.oauthTokens().doc(hashToken(access)).set({ ...base, type: "access", expiresAt: inSeconds(ACCESS_TTL) }),
    col.oauthTokens().doc(hashToken(refresh)).set({ ...base, type: "refresh", expiresAt: inSeconds(REFRESH_TTL) }),
  ]);
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL, refresh_token: refresh, scope };
}

class OAuthError extends HttpError {
  constructor(error, description) {
    super(400, description || error);
    this.oauth = { error, error_description: description };
  }
}
export { OAuthError };

/** Token endpoint: authorization_code (with PKCE) and refresh_token grants. */
export async function exchange(body) {
  const grant = body?.grant_type;
  if (grant === "authorization_code") {
    const ref = col.oauthCodes().doc(hashToken(String(body.code || "")));
    const snap = await ref.get();
    if (!snap.exists) throw new OAuthError("invalid_grant", "Unknown or used code.");
    const c = snap.data();
    await ref.delete(); // one use only
    if (c.expiresAt.toMillis() < Date.now()) throw new OAuthError("invalid_grant", "Code expired.");
    if (body.client_id && body.client_id !== c.clientId) throw new OAuthError("invalid_grant", "Code was issued to another client.");
    if (body.redirect_uri && body.redirect_uri !== c.redirectUri) throw new OAuthError("invalid_grant", "redirect_uri doesn't match.");
    if (!body.code_verifier || b64url(sha256(String(body.code_verifier))) !== c.codeChallenge) {
      throw new OAuthError("invalid_grant", "PKCE check failed.");
    }
    return issueTokens(c);
  }
  if (grant === "refresh_token") {
    const ref = col.oauthTokens().doc(hashToken(String(body.refresh_token || "")));
    const snap = await ref.get();
    if (!snap.exists || snap.data().type !== "refresh") throw new OAuthError("invalid_grant", "Unknown refresh token.");
    const t = snap.data();
    await ref.delete(); // rotate
    if (t.expiresAt.toMillis() < Date.now()) throw new OAuthError("invalid_grant", "Refresh token expired.");
    if (body.client_id && body.client_id !== t.clientId) throw new OAuthError("invalid_grant", "Token was issued to another client.");
    if (!(await adminFromToken({ email: t.email, email_verified: true, uid: t.uid }))) {
      throw new OAuthError("invalid_grant", "This account is no longer an admin.");
    }
    return issueTokens(t);
  }
  throw new OAuthError("unsupported_grant_type");
}

/** The admin behind an MCP request's access token, or null. */
export async function userFromAccessToken(authorization) {
  const m = /^Bearer\s+(\S+)$/i.exec(authorization || "");
  if (!m) return null;
  const snap = await col.oauthTokens().doc(hashToken(m[1])).get();
  if (!snap.exists) return null;
  const t = snap.data();
  if (t.type !== "access" || t.expiresAt.toMillis() < Date.now()) return null;
  return adminFromToken({ email: t.email, email_verified: true, uid: t.uid });
}
