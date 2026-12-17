import { getApps, initializeApp } from "firebase-admin/app";
import { FieldValue, Timestamp, getFirestore } from "firebase-admin/firestore";

if (!getApps().length) initializeApp();

export const db = getFirestore();
export { FieldValue, Timestamp };

export const col = {
  events: () => db.collection("events"),
  // Gone once migrateToOrgs has run (venues are orgs of kind venue); read only by it.
  venues: () => db.collection("venues"),
  orgs: () => db.collection("organizations"),
  links: () => db.collection("links"),
  apiKeys: () => db.collection("apiKeys"),
  runs: () => db.collection("discoveryRuns"),
  // Server scans waiting for an AI to judge, one per lead (org id); see sweep.js.
  scans: () => db.collection("scans"),
  // Small shared state, such as the Instagram budget the sweep keeps.
  meta: () => db.collection("meta"),
  sources: () => db.collection("sources"),
  builds: () => db.collection("siteBuilds"),
  admins: () => db.collection("admins"),
  oauthClients: () => db.collection("oauthClients"),
  oauthCodes: () => db.collection("oauthCodes"),
  oauthTokens: () => db.collection("oauthTokens"),
};

/** Reads documents by id, keeping order and skipping missing ones. */
export async function getMany(collection, ids) {
  const unique = [...new Set((ids || []).filter(Boolean))];
  if (!unique.length) return [];
  const snaps = await db.getAll(...unique.map((id) => collection.doc(id)));
  return snaps.filter((s) => s.exists).map((s) => ({ id: s.id, ...s.data() }));
}

export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}
