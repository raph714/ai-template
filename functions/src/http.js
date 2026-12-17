// The one HTTP function. Firebase Hosting rewrites these paths to it:
//   /api/**                 events API (API keys)
//   /mcp                    MCP connector (OAuth access tokens)
//   /oauth/**               OAuth endpoints (the sign-in page itself is static)
//   /.well-known/oauth-*    OAuth discovery

import { HttpError, col } from "./db.js";
import { hashKey } from "./admin-api.js";
import { cancelApiEvent, listApiEvents, upsertApiEvent } from "./ingest.js";
import { handleMcp } from "./mcp.js";
import {
  OAuthError,
  approve,
  authServerMetadata,
  baseUrl,
  describeClient,
  exchange,
  protectedResourceMetadata,
  register,
  userFromAccessToken,
} from "./oauth.js";

async function apiKeyFrom(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(req.get("authorization") || "");
  if (!m) throw new HttpError(401, "Send your API key as: Authorization: Bearer <key>");
  const snap = await col.apiKeys().where("hashedKey", "==", hashKey(m[1])).limit(1).get();
  if (snap.empty || snap.docs[0].data().revoked) throw new HttpError(401, "Unknown or revoked API key.");
  const key = { id: snap.docs[0].id, ...snap.docs[0].data() };
  if (!key.scopes?.includes("events:write")) throw new HttpError(403, "This key can't write events.");
  return key;
}

async function eventsApi(req, res, rest) {
  const key = await apiKeyFrom(req);
  if (rest.length === 0) {
    if (req.method !== "GET") throw new HttpError(405, "Use GET /api/v1/events, or PUT/DELETE /api/v1/events/{externalId}.");
    return res.json({ events: await listApiEvents(key) });
  }
  if (rest.length !== 1) throw new HttpError(404, "Not found.");
  const externalId = decodeURIComponent(rest[0]);
  if (req.method === "PUT") {
    if (!req.body || typeof req.body !== "object") throw new HttpError(400, "Send the event as a JSON body with Content-Type: application/json.");
    const result = await upsertApiEvent(key, externalId, req.body);
    return res.status(result.created ? 201 : 200).json(result);
  }
  if (req.method === "DELETE") return res.json(await cancelApiEvent(key, externalId));
  throw new HttpError(405, "Use PUT or DELETE.");
}

function cors(res) {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Headers", "Authorization, Content-Type, Mcp-Protocol-Version");
  res.set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
}

export async function handleHttp(req, res) {
  res.set("Cache-Control", "no-store");
  const path = req.path.replace(/\/+$/, "") || "/";
  const parts = path.split("/").filter(Boolean);
  try {
    if (parts[0] === "api" && parts[1] === "v1" && parts[2] === "events") {
      return await eventsApi(req, res, parts.slice(3));
    }

    cors(res);
    if (req.method === "OPTIONS") return res.status(204).end();

    if (path.startsWith("/.well-known/oauth-protected-resource")) return res.json(protectedResourceMetadata(req));
    if (path.startsWith("/.well-known/oauth-authorization-server") || path.startsWith("/.well-known/openid-configuration")) {
      return res.json(authServerMetadata(req));
    }
    if (path === "/oauth/register" && req.method === "POST") return res.status(201).json(await register(req.body));
    if (path === "/oauth/client" && req.method === "GET") return res.json(await describeClient(req.query.client_id, req.query.redirect_uri));
    if (path === "/oauth/approve" && req.method === "POST") {
      const idToken = /^Bearer\s+(\S+)$/i.exec(req.get("authorization") || "")?.[1];
      return res.json(await approve(idToken, req.body));
    }
    if (path === "/oauth/token" && req.method === "POST") return res.json(await exchange(req.body));

    if (path === "/mcp") {
      const user = await userFromAccessToken(req.get("authorization"));
      if (!user) {
        res.set("WWW-Authenticate", `Bearer resource_metadata="${baseUrl(req)}/.well-known/oauth-protected-resource/mcp"`);
        return res.status(401).json({ error: "invalid_token", error_description: "Sign in to use this connector." });
      }
      return await handleMcp(req, res, user);
    }
    throw new HttpError(404, "Not found.");
  } catch (err) {
    if (err instanceof OAuthError) return res.status(err.status).json(err.oauth);
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message, ...(err.details ? { details: err.details } : {}) });
    }
    console.error("request failed", req.method, path, err);
    if (!res.headersSent) res.status(500).json({ error: "Something went wrong." });
  }
}
