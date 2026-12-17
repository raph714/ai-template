// One callable function for everything the admin dashboard writes.
// Firestore rules give admins read access only; all writes come through here.

import { createHash, randomBytes } from "node:crypto";
import { HttpsError } from "firebase-functions/v2/https";
import { FieldValue, HttpError, col } from "./db.js";
import { approveEvents, findDuplicatePlaces, mergePlaces, saveAdminEvent, saveAdminOrg, saveSource, setEventLineup, setEventStatus, submitDiscovered } from "./ingest.js";
import { buildPreview, publishBuild } from "./site.js";
import { getGraph, getNetwork, nextLeads, setLeadStatus } from "./network.js";
import { sweepLeads, sweepStatus } from "./sweep.js";

export async function adminFromToken(token) {
  if (!token?.email || token.email_verified !== true) return null;
  const email = String(token.email).toLowerCase();
  const snap = await col.admins().doc(email).get();
  return snap.exists ? { uid: token.uid || token.sub, email } : null;
}

export const hashKey = (key) => createHash("sha256").update(key).digest("hex");

async function createApiKey(user, { orgId, label }) {
  if (!orgId) throw new HttpError(400, "Pick the organization this key belongs to.");
  const org = await col.orgs().doc(orgId).get();
  if (!org.exists) throw new HttpError(400, "That organization doesn't exist.");
  const key = `rt_${randomBytes(24).toString("base64url")}`;
  const ref = await col.apiKeys().add({
    orgId,
    orgName: org.data().name,
    label: String(label || "").trim().slice(0, 100) || org.data().name,
    hashedKey: hashKey(key),
    prefix: key.slice(0, 9),
    scopes: ["events:write"],
    createdAt: FieldValue.serverTimestamp(),
    createdBy: user.email,
    lastUsedAt: null,
    revoked: false,
  });
  // The only time the key is shown.
  return { id: ref.id, key };
}

const ACTIONS = {
  saveEvent: (user, d) => saveAdminEvent(user, d),
  setEventStatus: (user, d) => setEventStatus(user, d.id, d.status),
  approveEvents: (user, d) => approveEvents(user, d.ids),
  setEventLineup: (user, d) => setEventLineup(user, d.id, d.lineup),
  // A venue is an org of kind venue; saveVenue is kept for an admin page loaded before that.
  saveVenue: (user, d) => saveAdminOrg(user, { orgKind: "venue", ...d }),
  saveOrg: (user, d) => saveAdminOrg(user, d),
  findDuplicates: (user, d) => findDuplicatePlaces(d.type),
  mergePlaces: (user, d) => mergePlaces(user, { keepId: d.keepId, mergeId: d.mergeId }),
  saveSource: (user, d) => saveSource(d, user.email),
  importEvents: (user, d) =>
    submitDiscovered({ events: d.events, app: "import", queries: d.queries || [], sourcesVisited: d.sourcesVisited || [], by: user.email }),
  createApiKey,
  revokeApiKey: async (user, d) => {
    await col.apiKeys().doc(String(d.id)).update({ revoked: true, revokedAt: FieldValue.serverTimestamp(), revokedBy: user.email });
    return { id: d.id };
  },
  nextLeads: (user, d) => nextLeads({ limit: d.limit || 25, hidden: Boolean(d.hidden), withLinks: false }),
  getNetwork: (user, d) => getNetwork(d),
  getGraph: () => getGraph(),
  setLeadStatus: (user, d) => setLeadStatus(d, user.email),
  sweepLeads: (user, d) => sweepLeads({ runId: d.runId || null, by: user.email }),
  sweepStatus: () => sweepStatus(),
  buildPreview: (user) => buildPreview(user),
  publishBuild: (user, d) => publishBuild(user, d.buildId),
};

const CODES = { 400: "invalid-argument", 401: "unauthenticated", 403: "permission-denied", 404: "not-found", 409: "already-exists" };

export async function handleAdminCall(request) {
  const user = await adminFromToken(request.auth?.token);
  if (!user) throw new HttpsError("permission-denied", "Admins only.");
  const { action, ...data } = request.data || {};
  const fn = ACTIONS[action];
  if (!fn) throw new HttpsError("invalid-argument", `Unknown action "${action}".`);
  try {
    return await fn(user, data);
  } catch (err) {
    if (err instanceof HttpError) throw new HttpsError(CODES[err.status] || "failed-precondition", err.message, err.details);
    console.error(`admin ${action} failed`, err);
    throw new HttpsError("internal", err.message || "Something went wrong.");
  }
}
