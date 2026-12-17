// Reads another business's Instagram profile and recent posts with Meta's
// Business Discovery API, through our own Instagram business account.
// The access token is the META_IG_TOKEN secret in Secret Manager.

import { defineSecret } from "firebase-functions/params";
import { HttpError } from "./db.js";
import { discoveryFields, instagramHandle, shapeProfile } from "./lib/instagram.js";

const GRAPH = "https://graph.facebook.com/v27.0";
// Our own Instagram business account, which the lookups go through.
const IG_USER_ID = "17841473510504571";

/** A System User token from Meta Business Settings; bound to the api function in index.js. */
export const IG_TOKEN = defineSecret("META_IG_TOKEN");

export async function readInstagram({ handle: input, limit = 25, after }) {
  const handle = instagramHandle(input);
  if (!handle) throw new HttpError(400, `Not an Instagram handle or profile link: ${input}`);
  const token = IG_TOKEN.value();
  if (!token) throw new HttpError(503, "Instagram isn't connected: the META_IG_TOKEN secret is empty.");
  const url = new URL(`${GRAPH}/${IG_USER_ID}`);
  url.searchParams.set("fields", discoveryFields(handle, { limit, after }));
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) {
    const e = body.error || {};
    if (e.code === 190) throw new HttpError(503, "The Instagram token (META_IG_TOKEN) has expired or was revoked.");
    if (e.code === 4 || e.code === 17 || e.code === 32 || e.code === 613) throw new HttpError(429, "Instagram's rate limit is reached; read the profile another way for now.");
    // Personal accounts, and handles that don't exist, come back as an error too.
    throw new HttpError(404, `Instagram couldn't look up @${handle}: ${e.error_user_msg || e.message || res.status}. It may be a personal account or the wrong handle; read it another way.`);
  }
  return shapeProfile(body.business_discovery);
}
