// Snapshots: the frozen list of public events a site build is rendered from.
// Stored gzipped on the siteBuilds document.

import { gunzipSync, gzipSync } from "node:zlib";
import { SNAPSHOT_VERSION } from "./render.js";
import { venueCoords } from "./geo.js";
import { guessLinkKind, realText } from "./text.js";
import { isSeller } from "./validate.js";
import { TIME_ZONE, hideAfter, localDate, localTime } from "./time.js";

const toDate = (v) => (v == null ? null : typeof v.toDate === "function" ? v.toDate() : v instanceof Date ? v : new Date(v));

/**
 * Turns a stored event plus its venue, orgs and links into the public shape
 * the page uses. Only what the site shows goes in.
 */
export const PAGE_ORG_LINKS = 3;

export function toPublicEvent(event, { venue, orgs = [], linksById = new Map() }, tz = TIME_ZONE) {
  const startsAt = toDate(event.startsAt);
  const endsAt = toDate(event.endsAt);
  const allDay = Boolean(event.allDay);
  const links = [];
  const seen = new Set();
  const add = (ids) => {
    for (const id of ids || []) {
      const l = linksById.get(id);
      if (!l || seen.has(l.url)) continue;
      seen.add(l.url);
      links.push({ kind: l.kind, url: l.url, label: realText(l.label) });
    }
  };
  add(event.linkIds);
  // Older AI events kept the page they were found on only as their source.
  const sourceUrl = event.source?.url;
  if (!links.length && sourceUrl && !seen.has(sourceUrl)) {
    seen.add(sourceUrl);
    links.push({ kind: guessLinkKind(sourceUrl), url: sourceUrl, label: "More info" });
  }
  add(venue?.linkIds);
  // A market can list dozens of vendors for the network; the page only shows
  // links for the first few non-vendor orgs (organizer, headliners).
  for (const o of orgs.filter((o) => !isSeller(o.kind)).slice(0, PAGE_ORG_LINKS)) add(o.linkIds);
  return {
    id: event.id,
    title: event.title,
    description: realText(event.description),
    date: localDate(startsAt, tz),
    start: allDay ? null : localTime(startsAt, tz),
    end: allDay || !endsAt ? null : localTime(endsAt, tz),
    allDay,
    startsAt: startsAt.toISOString(),
    endsAt: endsAt ? endsAt.toISOString() : null,
    hideAfter: hideAfter({ startsAt, endsAt, allDay }, tz).toISOString(),
    price: realText(event.price?.text),
    isFree: Boolean(event.price?.isFree),
    image: event.image || "",
    venue: venue ? { name: venue.name, address: realText(venue.address), ...venueCoords(venue) } : null,
    orgs: orgs.map((o) => ({ name: o.name })),
    links,
  };
}

export function makeSnapshot(events, { buildId = null, generatedAt = new Date(), tz = TIME_ZONE } = {}) {
  return { version: SNAPSHOT_VERSION, buildId, generatedAt: generatedAt.toISOString(), timeZone: tz, events };
}

export function packSnapshot(snapshot) {
  return gzipSync(Buffer.from(JSON.stringify(snapshot)));
}

export function unpackSnapshot(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : typeof bytes?.toUint8Array === "function" ? Buffer.from(bytes.toUint8Array()) : Buffer.from(bytes);
  return JSON.parse(gunzipSync(buf).toString("utf8"));
}

/** What changed between two snapshots, by event id. */
export function diffSnapshots(next, prev) {
  const before = new Map((prev?.events || []).map((e) => [e.id, e]));
  const after = new Map((next?.events || []).map((e) => [e.id, e]));
  // Coordinates aren't a change anyone reviews.
  const strip = ({ hideAfter: _h, venue, ...rest }) => JSON.stringify({ ...rest, venue: venue && { name: venue.name, address: venue.address } });
  const added = [];
  const updated = [];
  const removed = [];
  for (const [id, e] of after) {
    if (!before.has(id)) added.push({ id, title: e.title, date: e.date });
    else if (strip(before.get(id)) !== strip(e)) updated.push({ id, title: e.title, date: e.date });
  }
  for (const [id, e] of before) {
    if (!after.has(id)) removed.push({ id, title: e.title, date: e.date });
  }
  return { added, updated, removed };
}
