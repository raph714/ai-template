// One-time move off the venues collection: every venue becomes an org (kind
// "venue"), folded into the org that's the same business where there is one,
// and each event records its venue and organizer as orgs. See planMigration
// in ./lib/place.js for what goes where. Safe to run again: what's moved is
// left alone, so a second run finishes what a timed-out one started.

import { FieldValue, col, db, getMany } from "./db.js";
import { collapseDuplicates } from "./ingest.js";
import { mergeDiscovery, planMigration } from "./lib/place.js";

const now = () => FieldValue.serverTimestamp();
const union = (a, b) => [...new Set([...(a || []), ...(b || [])])];

/** Writes in batches of 400, Firestore's limit being 500. */
async function writeAll(ops) {
  for (let i = 0; i < ops.length; i += 400) {
    const batch = db.batch();
    for (const op of ops.slice(i, i + 400)) op(batch);
    await batch.commit();
  }
}

/** A venue's discoveredVia as an org's: venues are orgs now. */
const viaOf = (via, venueOf) => (via?.type === "venue" ? { type: "org", id: venueOf(via.id) } : via);

/** The org a venue becomes when no org is its business: same id, so its events keep their venueId. */
function orgFromVenue(v, venueOf) {
  const via = viaOf(v.discoveredVia, venueOf);
  return {
    name: v.name || "",
    nameKey: v.nameKey || "",
    slug: v.nameKey || "",
    kind: "venue",
    address: v.address || "",
    ...(v.geo ? { geo: v.geo } : {}),
    description: v.description || "",
    image: v.image || "",
    linkIds: v.linkIds || [],
    claim: { status: "unclaimed", ownerUids: [], verifiedAt: null, verifiedBy: null },
    ...(v.discovery ? { discovery: v.discovery } : {}),
    ...(via && via.id !== v.id ? { discoveredVia: via } : {}),
    ...(v.foundAt ? { foundAt: v.foundAt } : {}),
    createdBy: v.createdBy || null,
    createdAt: v.createdAt || now(),
    updatedAt: now(),
  };
}

/** What an org gains from the venue it's the business of: links, and the address, pin and details it lacks. */
function foldVenue(org, v, venueOf) {
  const patch = { linkIds: union(org.linkIds, v.linkIds), updatedAt: now() };
  if (!org.address && v.address) {
    patch.address = v.address;
    if (v.geo) patch.geo = v.geo;
  }
  for (const k of ["description", "image", "foundAt"]) if (!org[k] && v[k]) patch[k] = v[k];
  const discovery = mergeDiscovery(org.discovery, v.discovery);
  if (discovery) patch.discovery = discovery;
  const via = viaOf(v.discoveredVia, venueOf);
  if (!org.discoveredVia && via && via.id !== org.id) patch.discoveredVia = via;
  return patch;
}

/**
 * Plans (and with `apply`, carries out) the move. Returns the plan: venues
 * folded into orgs, venues that become orgs, orgs that change kind, and how
 * many events change.
 */
export async function migrateToOrgs({ apply = false } = {}) {
  const started = Date.now();
  const [venuesSnap, orgsSnap, eventsSnap] = await Promise.all([
    col.venues().get(),
    col.orgs().get(),
    col.events().select("venueId", "placeOrgId", "organizerId", "orgIds", "vendorIds", "status", "startsAt", "allDay", "dedupeKey", "title").get(),
  ]);
  const venues = venuesSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const orgs = orgsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const events = eventsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const plan = planMigration({ venues, orgs, events });
  const { venueOf } = plan;
  const kindOf = new Map(plan.kinds.map((k) => [k.id, k.to]));

  const report = {
    applied: apply,
    counts: {
      venuesFoldedIntoOrgs: plan.pairs.length,
      venuesBecomingOrgs: plan.newOrgs.length,
      orgsChangingKind: plan.kinds.length,
      eventsChanging: plan.events.length,
      eventsGettingAnOrganizer: plan.events.filter((e) => e.patch.organizerId).length,
    },
    foldedIntoOrgs: plan.pairs.map((p) => ({ venue: p.venue.name, org: p.org.name, orgKind: p.org.kind || "organizer", why: p.why })),
    becomingOrgs: plan.newOrgs.map((v) => v.name),
    kindChanges: plan.kinds.map((k) => ({ org: k.name, from: k.from, to: k.to, why: k.why })),
  };
  if (!apply) return report;

  // Orgs first, then events, then the venues go: a run cut short leaves nothing pointing nowhere.
  const orgOps = [];
  for (const { venue, org } of plan.pairs) {
    const patch = foldVenue(org, venue, venueOf);
    if (kindOf.has(org.id)) patch.kind = kindOf.get(org.id);
    orgOps.push((b) => b.update(col.orgs().doc(org.id), patch));
  }
  for (const v of plan.newOrgs) orgOps.push((b) => b.set(col.orgs().doc(v.id), orgFromVenue(v, venueOf)));
  const paired = new Set(plan.pairs.map((p) => p.org.id));
  for (const k of plan.kinds) if (!paired.has(k.id)) orgOps.push((b) => b.update(col.orgs().doc(k.id), { kind: k.to, updatedAt: now() }));
  // Found via a venue: via its org now. defaultVenueId is gone with venues.
  for (const o of orgs) {
    const patch = {};
    if (o.discoveredVia?.type === "venue") {
      const via = viaOf(o.discoveredVia, venueOf);
      patch.discoveredVia = via.id === o.id ? FieldValue.delete() : via;
    }
    if ("defaultVenueId" in o) patch.defaultVenueId = FieldValue.delete();
    if (Object.keys(patch).length) orgOps.push((b) => b.update(col.orgs().doc(o.id), patch));
  }
  await writeAll(orgOps);

  await writeAll(
    plan.events.map(({ id, patch }) => (b) =>
      b.update(col.events().doc(id), { ...patch, ...("placeOrgId" in patch ? { placeOrgId: FieldValue.delete() } : {}), updatedAt: now() }),
    ),
  );
  await writeAll(venues.map((v) => (b) => b.delete(col.venues().doc(v.id))));

  // Two places that were one business may now list the same event twice.
  // The request times out at 120s; whatever's left can be merged by hand.
  const moved = await getMany(col.events(), plan.events.filter((e) => "venueId" in e.patch).map((e) => e.id));
  const { duplicates, unchecked } = await collapseDuplicates({ email: "migration" }, moved, { stopAt: started + 90_000 });
  report.duplicatesRejected = duplicates;
  if (unchecked) report.note = `Ran out of time checking ${unchecked} moved events for duplicates.`;
  return report;
}
