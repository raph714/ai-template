// Everyone is an org: a band, a vendor, a market's organizers and the places
// events happen at (kind "venue", with an address and a map pin). An event
// records its venue (venueId), who puts it on if that isn't the venue
// (organizerId), and the acts and others taking part (orgIds, and a market's
// hidden vendorIds), all org ids. Pure functions; the Firestore side is in
// ../ingest.js and ../migrate.js.

import { nameWithin, sameBusinessName } from "./text.js";
import { localDate, localTime } from "./time.js";

/** venue|date|time, so one range over a venue and day finds its events. */
export function dedupeKeyOf(venueId, startsAt, allDay) {
  return `${venueId}|${localDate(startsAt)}|${allDay ? "all-day" : localTime(startsAt)}`;
}

/** Every org on an event, in any role: venue, organizer, acts and vendors. */
export function eventOrgIds(e) {
  return [...new Set([e?.venueId, e?.organizerId, ...(e?.orgIds || []), ...(e?.vendorIds || [])].filter(Boolean))];
}

/** Whether the event's venue, organizer or any of its orgs is retired; those events stay off the site. Vendors don't count. */
export function hasRetiredOrg(e, orgsById) {
  return eventOrgIds({ ...e, vendorIds: [] }).some((id) => orgsById.get(id)?.discovery?.retired);
}

/** The orgs an event lists besides its venue: the organizer first, then its acts. */
export function listedOrgIds(e) {
  return [...new Set([e?.organizerId, ...(e?.orgIds || [])].filter((id) => id && id !== e?.venueId))];
}

/**
 * The kind an org has once it's a place events happen at: a venue, unless
 * it's something more specific (a vendor's shop or a food truck's spot stay
 * what they are). Organizers have no place of their own.
 */
export function placeKind(kind) {
  return ["performer", "vendor", "foodTruck"].includes(kind) ? kind : "venue";
}

/** The event's organizer among these orgs: the only one filed as an organizer, else null. */
export function pickOrganizer(ids, kindOf) {
  const organizers = [...new Set(ids)].filter((id) => kindOf(id) === "organizer");
  return organizers.length === 1 ? organizers[0] : null;
}

/** Events that still count: the ones on the calendar or waiting for review. */
const LIVE = new Set(["pending", "approved"]);

/**
 * The org each venue is the same business as, if any: the venue's owning org
 * (`orgId`), an org sharing a link with it, or one with the same business
 * name, but never a performer by name or link alone, nor an organizer by a
 * link alone unless one name holds the other. Each org takes at most
 * one venue, best match first (owner, link, name, an org already filed as a
 * venue, one with an address, the one that plays it most). Returns
 * [{ venue, org, why }], org null for a venue that becomes an org of its own.
 */
export function pairVenues(venues, orgs, events = []) {
  const plays = new Map();
  for (const e of events) {
    if (!e.venueId || !LIVE.has(e.status)) continue;
    for (const id of new Set([...(e.orgIds || []), ...(e.vendorIds || [])])) {
      const k = `${e.venueId}|${id}`;
      plays.set(k, (plays.get(k) || 0) + 1);
    }
  }
  const candidates = [];
  for (const v of venues) {
    const vLinks = new Set(v.linkIds || []);
    for (const o of orgs) {
      const owner = v.orgId === o.id;
      if (o.kind === "performer" && !owner) continue;
      const named = sameBusinessName(o.name || "", v.name || "");
      // An organizer shares its website with the places it runs or books (a
      // library system and its branches, a promoter and its hall), so a link
      // alone pairs it only when one name holds the other.
      const shares = (o.linkIds || []).some((id) => vLinks.has(id));
      const link = shares && (named || o.kind === "venue" || nameWithin(o.name || "", v.name || ""));
      if (!owner && !link && !named) continue;
      const played = plays.get(`${v.id}|${o.id}`) || 0;
      const score = (owner ? 100 : 0) + (link ? 10 : 0) + (named ? 5 : 0) + (o.kind === "venue" ? 3 : 0) + (o.address ? 1 : 0) + Math.min(played, 9) / 10;
      const why = owner ? "the venue's own business" : link && named ? "same name and a shared link" : link ? "a shared link" : "same name";
      candidates.push({ v, o, score, why });
    }
  }
  candidates.sort((a, b) => b.score - a.score || String(a.o.id).localeCompare(String(b.o.id)));
  const byVenue = new Map();
  const takenOrg = new Set();
  for (const c of candidates) {
    if (byVenue.has(c.v.id) || takenOrg.has(c.o.id)) continue;
    byVenue.set(c.v.id, c);
    takenOrg.add(c.o.id);
  }
  return venues.map((v) => {
    const c = byVenue.get(v.id);
    return { venue: v, org: c ? c.o : null, why: c ? c.why : "" };
  });
}

const ms = (t) => (t ? (typeof t.toMillis === "function" ? t.toMillis() : new Date(t).getTime()) : 0);

/**
 * Discovery stats for a venue folded into an org: the larger of each count
 * (so running the migration twice changes nothing), the later of each time,
 * and retired or out of area if either was.
 */
export function mergeDiscovery(a, b) {
  if (!a && !b) return null;
  a = a || {};
  b = b || {};
  const out = { ...b, ...a };
  for (const k of ["checks", "eventsFound", "partnersFound"]) if (a[k] != null || b[k] != null) out[k] = Math.max(a[k] || 0, b[k] || 0);
  for (const k of ["checkedAt", "skipUntil"]) if (a[k] || b[k]) out[k] = ms(a[k]) >= ms(b[k]) ? a[k] || b[k] : b[k];
  for (const k of ["retired", "outOfArea"]) if (a[k] || b[k]) out[k] = true;
  return out;
}

/**
 * The plan for moving off the venues collection (see ../migrate.js):
 *
 * - pairs: each venue with the org it's the same business as (see
 *   pairVenues). The org keeps its id and gains the venue's address, pin,
 *   links and discovery history; the venue's events move to it.
 * - newOrgs: venues with no such org become orgs under the same id, so their
 *   events keep their venueId.
 * - kinds: orgs that are places become kind "venue" (see placeKind): paired
 *   orgs, orgs events were held at (placeOrgId), and organizers with an address.
 * - events: each event's venueId is its venue's org (or the org whose own
 *   place it was at), its organizer is the only organizer among its orgs,
 *   and neither is also in orgIds. Events already moved are left alone.
 *
 * Takes every venue, org and event ({ id, venueId, placeOrgId, organizerId,
 * orgIds, vendorIds, status, startsAt, allDay, dedupeKey }).
 */
export function planMigration({ venues, orgs, events }) {
  const pairing = pairVenues(venues, orgs, events);
  const orgOfVenue = new Map(pairing.map((p) => [p.venue.id, p.org ? p.org.id : p.venue.id]));
  const venueOf = (id) => orgOfVenue.get(id) || id;

  const kinds = new Map(orgs.map((o) => [o.id, o.kind || "organizer"]));
  const kindChanges = [];
  const setKind = (o, to, why) => {
    if (kinds.get(o.id) === to) return;
    kindChanges.push({ id: o.id, name: o.name, from: kinds.get(o.id), to, why });
    kinds.set(o.id, to);
  };
  const orgsById = new Map(orgs.map((o) => [o.id, o]));
  for (const p of pairing) {
    if (p.org) setKind(p.org, placeKind(kinds.get(p.org.id)), `it's the venue ${p.venue.name}`);
    else kinds.set(p.venue.id, "venue");
  }
  for (const id of new Set(events.map((e) => e.placeOrgId).filter(Boolean))) {
    if (orgsById.has(id)) setKind(orgsById.get(id), placeKind(kinds.get(id)), "events are held at its place");
  }
  for (const o of orgs) if (kinds.get(o.id) === "organizer" && o.address) setKind(o, "venue", "it has an address");

  const eventPatches = [];
  for (const e of events) {
    const venueId = e.venueId ? venueOf(e.venueId) : e.placeOrgId || null;
    let orgIds = [...new Set((e.orgIds || []).filter((id) => id !== venueId))];
    const vendorIds = e.vendorIds ? e.vendorIds.filter((id) => id !== venueId) : null;
    let organizerId = e.organizerId;
    if (organizerId === undefined) {
      organizerId = pickOrganizer(orgIds, (id) => kinds.get(id));
      if (organizerId) orgIds = orgIds.filter((id) => id !== organizerId);
    }
    if (organizerId && organizerId === venueId) organizerId = null;
    const startsAt = e.startsAt?.toDate ? e.startsAt.toDate() : e.startsAt ? new Date(e.startsAt) : null;
    const dedupeKey = venueId && startsAt ? dedupeKeyOf(venueId, startsAt, e.allDay) : e.dedupeKey;
    const patch = {};
    if (venueId !== (e.venueId ?? null)) patch.venueId = venueId;
    if (e.placeOrgId !== undefined) patch.placeOrgId = null;
    if (organizerId !== e.organizerId) patch.organizerId = organizerId ?? null;
    if (orgIds.length !== (e.orgIds || []).length || orgIds.some((id, i) => id !== e.orgIds[i])) patch.orgIds = orgIds;
    if (vendorIds && vendorIds.length !== e.vendorIds.length) patch.vendorIds = vendorIds;
    if (dedupeKey !== e.dedupeKey) patch.dedupeKey = dedupeKey;
    if (Object.keys(patch).length) eventPatches.push({ id: e.id, patch });
  }

  return {
    pairs: pairing.filter((p) => p.org).map((p) => ({ venue: p.venue, org: p.org, why: p.why })),
    newOrgs: pairing.filter((p) => !p.org).map((p) => p.venue),
    kinds: kindChanges,
    events: eventPatches,
    venueOf,
  };
}
