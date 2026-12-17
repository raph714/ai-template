// Site builds: freeze approved events into a snapshot, preview it on the
// staging channel, publish it to live. See "Publishing the site" in
// docs/EVENT_DATA_SPEC.md.

import { FieldValue, HttpError, Timestamp, col, db, getMany } from "./db.js";
import { geocodeVenues } from "./geo.js";
import { channelInfo, makeHostingClient, releaseWithFiles } from "./hosting.js";
import { renderPage } from "./lib/render.js";
import { diffSnapshots, makeSnapshot, packSnapshot, toPublicEvent, unpackSnapshot } from "./lib/snapshot.js";
import { eventOrgIds, hasRetiredOrg, listedOrgIds } from "./lib/place.js";

const site = () => process.env.HOSTING_SITE || process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT;

/**
 * Approved events that haven't ended, minus those with a retired venue or org, in the public shape, and what the
 * geocoder did for their venues this time (see geocodeVenues).
 */
export async function collectPublicEvents(at = new Date()) {
  // One range filter and the status checked here, so no composite index is needed.
  const snap = await col.events().where("hideAfter", ">=", Timestamp.fromDate(at)).get();
  const approved = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((e) => e.status === "approved");
  // Venues are orgs; vendors aren't shown, so they aren't read.
  const orgs = new Map((await getMany(col.orgs(), approved.flatMap((e) => eventOrgIds({ ...e, vendorIds: [] })))).map((o) => [o.id, o]));
  const events = approved.filter((e) => !hasRetiredOrg(e, orgs));
  // Coordinates for the map view, looked up once per address. Venues with the
  // soonest events go first, in case time runs out before the end.
  const soonest = new Map();
  for (const e of events) {
    const t = e.startsAt?.toMillis?.() ?? Infinity;
    if (e.venueId && !(soonest.get(e.venueId) <= t)) soonest.set(e.venueId, t);
  }
  const venueIds = [...soonest.keys()].sort((a, b) => soonest.get(a) - soonest.get(b));
  const geocode = await geocodeVenues(venueIds.map((id) => orgs.get(id)).filter(Boolean), { budgetMs: 180_000 });
  const linkIds = [...events.flatMap((e) => e.linkIds || []), ...[...orgs.values()].flatMap((o) => o.linkIds || [])];
  const linksById = new Map((await getMany(col.links(), linkIds)).map((l) => [l.id, l]));
  const publicEvents = events.map((e) =>
    toPublicEvent(e, {
      venue: orgs.get(e.venueId),
      orgs: listedOrgIds(e).map((id) => orgs.get(id)).filter(Boolean),
      linksById,
    }),
  );
  // Venues with events still off the map, whether looked up this time or before.
  const offMap = new Set(publicEvents.filter((e) => e.venue && typeof e.venue.lat !== "number").map((e) => e.venue.name));
  return { events: publicEvents, geocode: { ...geocode, offMap: [...offMap].sort() } };
}

async function latestBuild(status) {
  // Only one draft and one live build exist at a time; sorting here avoids a composite index.
  const snap = await col.builds().where("status", "==", status).get();
  const builds = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  builds.sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
  return builds[0] || null;
}

export async function fetchTemplate(baseUrl, fetchImpl = fetch) {
  const url = `${baseUrl.replace(/\/$/, "")}/index.template.html?t=${Date.now()}`;
  const res = await fetchImpl(url, { headers: { "Cache-Control": "no-cache" } });
  if (!res.ok) throw new Error(`Couldn't load the page template from ${baseUrl} (HTTP ${res.status}). Is the latest site code deployed there?`);
  return res.text();
}

/** Builds a snapshot from approved events and deploys it to the staging channel. */
export async function buildPreview(user, { client = makeHostingClient(), fetchImpl = fetch } = {}) {
  const ref = col.builds().doc();
  const { events, geocode } = await collectPublicEvents();
  const snapshot = makeSnapshot(events, { buildId: ref.id });
  const live = await latestBuild("live");
  const changes = diffSnapshots(snapshot, live ? unpackSnapshot(live.snapshot) : null);

  const staging = await channelInfo(client, site(), "staging");
  const html = renderPage(await fetchTemplate(staging.url, fetchImpl), snapshot);
  await releaseWithFiles(client, { site: site(), channel: "staging", replace: { "/index.html": html } });

  const batch = db.batch();
  const drafts = await col.builds().where("status", "==", "draft").get();
  drafts.docs.forEach((d) => batch.update(d.ref, { status: "superseded" }));
  batch.set(ref, {
    status: "draft",
    createdAt: FieldValue.serverTimestamp(),
    createdBy: user.email,
    eventCount: snapshot.events.length,
    eventIds: snapshot.events.map((e) => e.id),
    changes,
    snapshot: packSnapshot(snapshot),
    previewUrl: staging.url,
    geocode,
  });
  await batch.commit();
  return { buildId: ref.id, previewUrl: staging.url, eventCount: snapshot.events.length, changes, geocode };
}

/** Renders a build with the live site's template and releases it to live. */
export async function publishBuild(user, buildId, { client = makeHostingClient(), fetchImpl = fetch } = {}) {
  const ref = col.builds().doc(String(buildId || ""));
  const snap = await ref.get();
  if (!buildId || !snap.exists) throw new HttpError(404, "That build doesn't exist.");
  const build = snap.data();
  const snapshot = unpackSnapshot(build.snapshot);

  const live = await channelInfo(client, site(), "live");
  const html = renderPage(await fetchTemplate(live.url, fetchImpl), snapshot);
  const { versionName } = await releaseWithFiles(client, { site: site(), channel: "live", replace: { "/index.html": html } });

  const batch = db.batch();
  const previous = await col.builds().where("status", "==", "live").get();
  previous.docs.forEach((d) => d.id !== ref.id && batch.update(d.ref, { status: "superseded" }));
  batch.update(ref, {
    status: "live",
    publishedAt: FieldValue.serverTimestamp(),
    publishedBy: user.email,
    hostingVersion: versionName,
  });
  await batch.commit();
  return { buildId: ref.id, liveUrl: live.url, hostingVersion: versionName };
}
