// Writes events, orgs (venues are orgs too) and links for every source (API,
// AI discovery, admin), with matching, dedupe and source precedence in one place.

import { FieldValue, HttpError, Timestamp, col, db, getMany } from "./db.js";
import { closeStarts, hideAfter, localDate, localTime } from "./lib/time.js";
import { addressKey, nameKey, normalizeUrl, orgNameCore, sameAddress, sameBusinessName, similarOrgNames, similarTitles, similarVenueNames, socialHandle } from "./lib/text.js";
import { ORG_INPUT_KINDS, ORG_KINDS, isSeller, normalizeEventInput, normalizeLinks } from "./lib/validate.js";
import { dedupeKeyOf, listedOrgIds, mergeDiscovery, pickOrganizer, placeKind } from "./lib/place.js";
import { checkVia, creditLead, retiredAmong } from "./network.js";

/** Higher wins on the same event. */
export const RANK = { ai: 0, admin: 1, api: 2, owner: 3 };
export const STATUSES = ["pending", "approved", "rejected", "cancelled"];

const now = () => FieldValue.serverTimestamp();
const ts = (d) => (d ? Timestamp.fromDate(d) : null);
const srcOf = (source) => ({ type: source.type, ref: source.ref });
/** Network discovery: new orgs remember the lead they were found from. */
const viaOf = (source) => (source.via ? { discoveredVia: source.via } : {});

// ---------- links ----------

/** Finds or creates a link document for each link; returns their ids in order. */
export async function resolveLinks(links, source) {
  const ids = [];
  for (const l of links || []) {
    const found = await col.links().where("urlKey", "==", l.key).limit(1).get();
    if (!found.empty) {
      ids.push(found.docs[0].id);
      continue;
    }
    const ref = await col.links().add({
      kind: l.kind,
      url: l.url,
      urlKey: l.key,
      label: l.label || "",
      source: srcOf(source),
      createdAt: now(),
      updatedAt: now(),
    });
    ids.push(ref.id);
  }
  return [...new Set(ids)];
}

/** Link ids for a list of URLs, if we know them (no writes). */
export async function knownLinkIds(urls) {
  const ids = [];
  for (const u of urls) {
    const n = normalizeUrl(u);
    if (!n) continue;
    const found = await col.links().where("urlKey", "==", n.key).limit(1).get();
    if (!found.empty) ids.push(found.docs[0].id);
  }
  return ids;
}

const union = (a, b) => [...new Set([...(a || []), ...(b || [])])];

/**
 * Adds links to an org by id (missing-links search). A link another org
 * already has isn't added: the two are probably the same business, so it's
 * reported for merge_places. AI never changes a claimed org.
 */
export async function addOrgLinks(id, urls, source) {
  const ref = col.orgs().doc(String(id || ""));
  const snap = id ? await ref.get() : null;
  if (!snap?.exists) throw new HttpError(404, `No org with id ${id}.`);
  const org = snap.data();
  if (org.claim?.status === "verified" && source.type === "ai") return { id, name: org.name, added: 0, note: "claimed by its owner; left as it is" };
  const errors = [];
  const links = normalizeLinks((urls || []).map((u) => (typeof u === "string" ? { url: u } : u)), errors);
  const linkIds = await resolveLinks(links, source);
  const mine = new Set(org.linkIds || []);
  const fresh = [];
  const addedLinks = [];
  const elsewhere = [];
  for (const [i, linkId] of linkIds.entries()) {
    if (mine.has(linkId)) continue;
    const other = await col.orgs().where("linkIds", "array-contains", linkId).limit(1).get();
    if (!other.empty && other.docs[0].id !== id) elsewhere.push({ url: links[i]?.url, org: { id: other.docs[0].id, name: other.docs[0].data().name } });
    else {
      fresh.push(linkId);
      if (links[i]) addedLinks.push({ kind: links[i].kind, url: links[i].url });
    }
  }
  if (fresh.length) await ref.update({ linkIds: [...mine, ...fresh], updatedAt: now() });
  return {
    id,
    name: org.name,
    added: fresh.length,
    links: addedLinks,
    ...(elsewhere.length ? { alreadyOn: elsewhere } : {}),
    ...(errors.length ? { errors } : {}),
  };
}

// ---------- orgs (venues are orgs too) ----------

const docOf = (d) => ({ id: d.id, ...d.data() });

/** Kinds a name alone doesn't match across: a band called "Alibi" isn't the bar The Alibi. */
const kindsClash = (a, b) => (a === "performer" && b === "venue") || (a === "venue" && b === "performer");

/** An org sharing one of these links, else one with this exact name whose kind doesn't clash (a venue name prefers a venue). */
async function findByLinksOrName(linkIds, name, kind) {
  if (linkIds.length) {
    const byLink = await col.orgs().where("linkIds", "array-contains-any", linkIds.slice(0, 30)).limit(1).get();
    if (!byLink.empty) return docOf(byLink.docs[0]);
  }
  const key = nameKey(name);
  if (!key) return null;
  const byName = await col.orgs().where("nameKey", "==", key).limit(10).get();
  const hits = byName.docs.map(docOf).filter((o) => !kindsClash(kind, o.kind));
  return (kind === "venue" && hits.find((o) => o.kind === "venue" || o.address)) || hits[0] || null;
}

/** True if both addresses have a street address and they differ. */
const addressesConflict = (a, b) => Boolean(addressKey(a) && addressKey(b)) && !sameAddress(a, b);

/** An org that's a place: filed as a venue, or with an address. */
const isPlace = (o) => o.kind === "venue" || Boolean(o.address);

/** Places that are probably this one: the same street address, or a near-identical name and no conflicting address. */
async function venuesLike(name, address, excludeId) {
  const all = await col.orgs().select("name", "address", "kind").get();
  const places = all.docs
    .filter((d) => d.id !== excludeId && isPlace(d.data()))
    .map((d) => ({ id: d.id, name: d.data().name || "", address: d.data().address || "", kind: d.data().kind || "" }));
  const byAddress = address ? places.filter((v) => sameAddress(address, v.address)) : [];
  const byName = places.filter((v) => !byAddress.includes(v) && v.kind !== "performer" && similarVenueNames(name, v.name) && !addressesConflict(address, v.address));
  return [...byAddress, ...byName];
}

/** The place a new name and address most likely mean, or null. */
async function findVenueLoosely(name, address) {
  const [hit] = await venuesLike(name, address);
  if (!hit) return null;
  const snap = await col.orgs().doc(hit.id).get();
  return snap.exists ? docOf(snap) : null;
}

/** A new org's fields. */
function newOrgData({ name, kind, address, linkIds }, source) {
  return {
    name,
    nameKey: nameKey(name),
    slug: nameKey(name),
    kind,
    ...(kind === "venue" || address ? { address: address || "" } : {}),
    description: "",
    image: "",
    linkIds,
    claim: { status: "unclaimed", ownerUids: [], verifiedAt: null, verifiedBy: null },
    createdBy: srcOf(source),
    ...viaOf(source),
    createdAt: now(),
    updatedAt: now(),
  };
}

/**
 * An event's venue: the org with that id, else one sharing a link, else a
 * place by name or street address, else a new org of kind venue. A known org
 * gains the links, an address it lacks, and kind venue if it was filed as an
 * organizer (organizers are the ones with no place of their own). AI leaves a
 * claimed org as it is.
 */
export async function resolveVenue(input, source) {
  let found;
  let linkIds = [];
  if (input.id) {
    const snap = await col.orgs().doc(input.id).get();
    if (!snap.exists) throw new HttpError(400, `venue ${input.id} doesn't exist`);
    found = docOf(snap);
  } else {
    linkIds = await resolveLinks(input.links, source);
    found = (await findByLinksOrName(linkIds, input.name, "venue")) || (await findVenueLoosely(input.name, input.address));
  }
  if (found) {
    if (found.claim?.status === "verified" && source.type === "ai") return found;
    const patch = {};
    const merged = union(found.linkIds, linkIds);
    if (merged.length !== (found.linkIds || []).length) patch.linkIds = merged;
    if (!found.address && input.address) patch.address = input.address;
    if (placeKind(found.kind) !== found.kind) patch.kind = placeKind(found.kind);
    if (Object.keys(patch).length) {
      await col.orgs().doc(found.id).update({ ...patch, updatedAt: now() });
      if (patch.kind) forgetOrgNames();
    }
    return { ...found, ...patch };
  }
  const data = newOrgData({ name: input.name, kind: "venue", address: input.address, linkIds }, source);
  const ref = await col.orgs().add(data);
  orgNames?.list.push({ id: ref.id, name: data.name, kind: data.kind });
  return { id: ref.id, ...data, created: true };
}

/**
 * A vendor sent as a food truck becomes one: food trucks used to be filed as
 * vendors. No other kind is changed.
 */
async function promoteToFoodTruck(org, input, source) {
  if (input.kind !== "foodTruck" || org.kind !== "vendor") return org;
  if (org.claim?.status === "verified" && source.type === "ai") return org;
  await col.orgs().doc(org.id).update({ kind: "foodTruck", updatedAt: now() });
  forgetOrgNames();
  return { ...org, kind: "foodTruck" };
}

/** Finds or creates an org. AI never changes a claimed org. */
export async function resolveOrg(input, source) {
  if (input.id) {
    const snap = await col.orgs().doc(input.id).get();
    if (!snap.exists) throw new HttpError(400, `org ${input.id} doesn't exist`);
    return promoteToFoodTruck(docOf(snap), input, source);
  }
  const linkIds = await resolveLinks(input.links, source);
  const found = (await findByLinksOrName(linkIds, input.name, input.kind)) || (await findOrgLoosely(input.name, input.kind));
  if (found) {
    const claimed = found.claim?.status === "verified";
    const merged = union(found.linkIds, linkIds);
    if (!(claimed && source.type === "ai") && merged.length !== (found.linkIds || []).length) {
      await col.orgs().doc(found.id).update({ linkIds: merged, updatedAt: now() });
      found.linkIds = merged;
    }
    return promoteToFoodTruck(found, input, source);
  }
  const data = newOrgData({ name: input.name, kind: ORG_KINDS.includes(input.kind) ? input.kind : "organizer", linkIds }, source);
  const ref = await col.orgs().add(data);
  orgNames?.list.push({ id: ref.id, name: data.name, kind: data.kind });
  return { id: ref.id, ...data, created: true };
}

// Org names for loose matching, read once a minute rather than per event.
let orgNames = null;
const forgetOrgNames = () => (orgNames = null);

/** Orgs whose names are probably this one written another way. */
async function orgsLike(name, kind) {
  if (!orgNameCore(name)) return [];
  if (!orgNames || Date.now() - orgNames.at > 60_000) {
    const snap = await col.orgs().select("name", "kind").get();
    orgNames = { at: Date.now(), list: snap.docs.map((d) => ({ id: d.id, name: d.data().name || "", kind: d.data().kind || "" })) };
  }
  return orgNames.list.filter((o) => !kindsClash(kind, o.kind) && similarOrgNames(name, o.name, kind, o.kind));
}

/** The org a new name most likely means ("StoneRiver" for "Stone River"), or null. */
async function findOrgLoosely(name, kind) {
  const [hit] = await orgsLike(name, kind);
  if (!hit) return null;
  const snap = await col.orgs().doc(hit.id).get();
  return snap.exists ? docOf(snap) : null;
}

// ---------- events ----------

export { dedupeKeyOf };

function eventFields(v, { venueId, organizerId = null, orgIds, linkIds }) {
  return {
    title: v.title,
    description: v.description,
    startsAt: ts(v.startsAt),
    endsAt: ts(v.endsAt),
    allDay: v.allDay,
    hideAfter: ts(hideAfter(v)),
    venueId,
    organizerId,
    orgIds,
    price: v.price,
    image: v.image,
    linkIds,
    dedupeKey: dedupeKeyOf(venueId, v.startsAt, v.allDay),
  };
}

/**
 * Other live events that are probably the same one: same venue and day,
 * starting within SAME_EVENT_MINUTES (or either all-day), with a similar
 * title or a shared org (organizer or act). Exact-start matches come first.
 */
export async function findDuplicates(probe, excludeIds = []) {
  const { dedupeKey, title } = probe;
  const mine = listedOrgIds(probe);
  // dedupeKey is venue|date|time, so one range over it is the venue's whole day.
  const day = dedupeKey.split("|").slice(0, 2).join("|") + "|";
  const snap = await col.events().where("dedupeKey", ">=", day).where("dedupeKey", "<", day + "\uf8ff").get();
  return snap.docs
    .map(docOf)
    .filter(
      (e) =>
        !excludeIds.includes(e.id) &&
        e.status !== "rejected" &&
        e.status !== "cancelled" &&
        closeStarts(e.dedupeKey, dedupeKey) &&
        (similarTitles(e.title, title) || listedOrgIds(e).some((o) => mine.includes(o))),
    )
    .sort((a, b) => Number(b.dedupeKey === dedupeKey) - Number(a.dedupeKey === dedupeKey));
}

/** True if an org on an event is the business its venue is named for (a band named like the bar isn't). */
function isPlaceBusiness(orgInput, placeInput) {
  if (orgInput.id && orgInput.id === placeInput.id) return true;
  if (orgInput.kind === "performer") return false;
  const name = orgInput.name || "";
  return Boolean(name && placeInput.name && sameBusinessName(name, placeInput.name));
}

/**
 * An event's venue, organizer and orgs, all as orgs. The venue's own business
 * isn't also one of its orgs. The organizer is the one sent as `organizer`,
 * else the only org on it filed as an organizer, and isn't listed in orgIds
 * either. `members` pairs each org with the kind it was sent as.
 */
async function resolveRefs(v, source, extraOrgIds = []) {
  const venue = await resolveVenue(v.venue, source);
  const created = venue.created ? [venue.id] : [];
  const members = [];
  for (const o of v.orgs) {
    if (isPlaceBusiness(o, venue) || isPlaceBusiness(o, v.venue)) continue;
    const org = await resolveOrg(o, source);
    if (org.id === venue.id || members.some((m) => m.org.id === org.id)) continue;
    members.push({ org, kind: o.kind });
  }
  let organizer = v.organizer && !isPlaceBusiness(v.organizer, venue) ? await resolveOrg({ kind: "organizer", ...v.organizer }, source) : null;
  if (organizer?.id === venue.id) organizer = null;
  const organizerId = organizer?.id || pickOrganizer(members.map((m) => m.org.id), (id) => members.find((m) => m.org.id === id)?.org.kind);
  const listed = members.filter((m) => m.org.id !== organizerId);
  const orgIds = union(extraOrgIds, listed.map((m) => m.org.id)).filter((id) => id !== venue.id && id !== organizerId);
  const linkIds = await resolveLinks(v.links, source);
  created.push(...[organizer, ...members.map((m) => m.org)].filter((n) => n?.created).map((n) => n.id));
  return { venue, organizerId: organizerId || null, members: listed, orgIds, linkIds, created: [...new Set(created)] };
}

/**
 * Discovery never sees a market's whole vendor list, so an AI event with two
 * or more vendors doesn't list them: it's marked `hasVendors` and keeps its
 * organizer and acts. The vendors go in `vendorIds`,
 * which only the network reads (never shown or published), so the market
 * still ties its makers together. New vendors are found via the lead being
 * searched, else the event's organizer or venue.
 */
async function splitVendors({ venue, organizerId, members, orgIds }, source) {
  const vendors = members.filter((m) => isSeller(m.kind) || isSeller(m.org.kind)).map((m) => m.org);
  if (vendors.length < 2) return { orgIds, vendorIds: [], hasVendors: false };
  const vendorIds = union(vendors.map((o) => o.id));
  const via = source.via || { type: "org", id: organizerId || venue.id };
  for (const o of vendors) {
    if (o.created && !o.discoveredVia) await col.orgs().doc(o.id).update({ discoveredVia: via });
  }
  return { orgIds: orgIds.filter((id) => !vendorIds.includes(id)), vendorIds, hasVendors: true };
}

/**
 * Adds to an event discovery can't otherwise change (reviewed, or from a
 * higher-ranked source): its vendors, which are hidden, and, if an admin
 * flagged it to have its lineup found, its acts and organizers too. Nothing
 * else about the listing changes.
 */
async function addToListed(event, { orgIds, vendorIds }) {
  const acts = event.lineup ? orgIds.filter((id) => !(event.orgIds || []).includes(id)) : [];
  const newVendors = vendorIds.filter((id) => !(event.vendorIds || []).includes(id));
  if (!acts.length && !newVendors.length) return "";
  await col.events().doc(event.id).update({
    ...(acts.length ? { orgIds: FieldValue.arrayUnion(...acts) } : {}),
    ...(newVendors.length ? { vendorIds: FieldValue.arrayUnion(...newVendors) } : {}),
    updatedAt: now(),
  });
  const added = [acts.length ? `${acts.length} acts` : "", newVendors.length ? `${newVendors.length} vendors` : ""].filter(Boolean);
  return `; added its ${added.join(" and ")}`;
}

/** Marks lower-ranked duplicates of an event as rejected. */
async function supersedeLowerDuplicates(id, fields, rank) {
  const dupes = await findDuplicates(fields, [id]);
  for (const d of dupes) {
    if ((RANK[d.source?.type] ?? 0) < rank) {
      await col.events().doc(d.id).update({
        status: "rejected",
        review: { by: "system", at: now(), action: "duplicate", duplicateOf: id },
        updatedAt: now(),
      });
    }
  }
}

// ---------- API (pizza site now, businesses later) ----------

async function findApiEvent(keyId, externalId) {
  const snap = await col.events().where("source.ref", "==", keyId).where("source.externalId", "==", externalId).limit(1).get();
  return snap.empty ? null : { id: snap.docs[0].id, ...snap.docs[0].data() };
}

export async function upsertApiEvent(key, externalId, input) {
  const { value: v, errors } = normalizeEventInput({ ...input, externalId }, { requireExternalId: true });
  if (!v) throw new HttpError(400, "The event isn't valid.", errors);
  const source = { type: "api", ref: key.id };
  const existing = await findApiEvent(key.id, v.externalId);
  const { venue, organizerId, orgIds, linkIds: newLinkIds } = await resolveRefs(v, source, [key.orgId]);

  // This key's links are replaced; links from other sources stay.
  let linkIds = newLinkIds;
  if (existing?.linkIds?.length) {
    const old = await getMany(col.links(), existing.linkIds);
    linkIds = union(newLinkIds, old.filter((l) => l.source?.ref !== key.id).map((l) => l.id));
  }

  const fields = eventFields(v, { venueId: venue.id, organizerId, orgIds, linkIds });
  const data = { ...fields, status: "approved", source: { type: "api", ref: key.id, externalId: v.externalId }, updatedAt: now() };
  let id;
  if (existing) {
    id = existing.id;
    await col.events().doc(id).update(data);
  } else {
    id = (await col.events().add({ ...data, createdAt: now() })).id;
  }
  await supersedeLowerDuplicates(id, fields, RANK.api);
  await col.apiKeys().doc(key.id).update({ lastUsedAt: now() });
  return { id, externalId: v.externalId, created: !existing, status: "approved" };
}

export async function cancelApiEvent(key, externalId) {
  const existing = await findApiEvent(key.id, externalId);
  if (!existing) throw new HttpError(404, `No event with externalId "${externalId}" for this key.`);
  await col.events().doc(existing.id).update({ status: "cancelled", updatedAt: now() });
  await col.apiKeys().doc(key.id).update({ lastUsedAt: now() });
  return { id: existing.id, externalId, status: "cancelled" };
}

export async function listApiEvents(key) {
  const snap = await col.events().where("source.ref", "==", key.id).get();
  return snap.docs
    .map((d) => {
      const e = d.data();
      return {
        id: d.id,
        externalId: e.source?.externalId || null,
        title: e.title,
        startsAt: e.startsAt?.toDate().toISOString() ?? null,
        endsAt: e.endsAt?.toDate().toISOString() ?? null,
        status: e.status,
      };
    })
    .sort((a, b) => (a.startsAt || "").localeCompare(b.startsAt || ""));
}

// ---------- AI discovery (connector and paste import) ----------

// "scan" is the server sweep (sweep.js), which reads leads' own pages with no AI.
export const APPS = ["claude", "chatgpt", "import", "scan", "other"];

/** The discovery run to record into: the given one, or a new one. */
export async function openRun(runId, appName, by) {
  if (runId) {
    const ref = col.runs().doc(String(runId));
    if (!(await ref.get()).exists) throw new HttpError(400, `discovery run ${runId} doesn't exist; leave runId out to start a new one.`);
    return ref;
  }
  const ref = col.runs().doc();
  await ref.set({
    startedAt: now(),
    app: appName,
    by: by || null,
    queries: [],
    sourcesVisited: [],
    found: 0,
    created: 0,
    updated: 0,
    skipped: 0,
    orgsAdded: 0,
    errors: [],
  });
  return ref;
}

/**
 * Takes events found by AI and writes them as pending, skipping anything a
 * higher-ranked source already has or an admin already reviewed. With
 * `onlyNew` (the sweep), an event already listed is skipped instead of
 * updating a pending copy, so a scan never overwrites what an AI wrote.
 * Returns a summary for the chat or the import box.
 */
export async function submitDiscovered({ runId, app, events, queries = [], sourcesVisited = [], via, by, onlyNew = false }) {
  if (!Array.isArray(events) || !events.length) throw new HttpError(400, "events must be a non-empty list.");
  if (events.length > 50) throw new HttpError(400, "Send at most 50 events at a time.");
  const appName = APPS.includes(app) ? app : "other";
  const lead = await checkVia(via);
  const runRef = await openRun(runId, appName, by);
  const source = { type: "ai", ref: runRef.id, ...(lead ? { via: lead } : {}) };
  const newNodes = new Set();
  const created = [];
  const updated = [];
  const skipped = [];

  for (const [i, raw] of events.entries()) {
    const label = (raw && typeof raw === "object" && raw.title) || `event ${i + 1}`;
    try {
      const { value: v, errors } = normalizeEventInput(raw);
      if (!v) {
        skipped.push({ title: label, reason: errors.join("; ") });
        continue;
      }
      // With no event page of its own, the page it was found on is its link.
      if (!v.links.length && v.sourceUrl) v.links = normalizeLinks([{ url: v.sourceUrl, label: "More info" }], []);
      const refs = await resolveRefs(v, source);
      const { venue, organizerId, linkIds, created: newIds } = refs;
      const { orgIds, vendorIds, hasVendors } = await splitVendors(refs, source);
      newIds.forEach((id) => newNodes.add(id));
      const retired = await retiredAmong([venue.id, organizerId, ...orgIds]);
      if (retired.length) {
        skipped.push({ title: v.title, reason: `out of scope: ${retired.join(", ")} retired from discovery` });
        continue;
      }
      const fields = { ...eventFields(v, { venueId: venue.id, organizerId, orgIds, linkIds }), ...(hasVendors ? { hasVendors: true, vendorIds } : {}) };
      const dupes = await findDuplicates(fields);
      const higher = dupes.find((d) => d.source?.type !== "ai");
      if (higher) {
        skipped.push({ title: v.title, reason: `already listed (from ${higher.source?.type}, event ${higher.id})${await addToListed(higher, { orgIds, vendorIds })}` });
        continue;
      }
      const aiSource = { type: "ai", ref: runRef.id, url: v.sourceUrl || null, confidence: v.confidence, app: appName };
      const twin = dupes[0];
      if (twin) {
        if (onlyNew) {
          skipped.push({ title: v.title, reason: `already listed (event ${twin.id})${await addToListed(twin, { orgIds, vendorIds })}` });
          continue;
        }
        if (twin.status !== "pending" || twin.review) {
          skipped.push({ title: v.title, reason: `already reviewed (event ${twin.id}, ${twin.status})${await addToListed(twin, { orgIds, vendorIds })}` });
          continue;
        }
        // An all-day copy doesn't wipe the time a pending twin already has.
        const keepTime = v.allDay && !twin.allDay;
        const { startsAt, endsAt, allDay, hideAfter: hide, dedupeKey, ...rest } = fields;
        await col.events().doc(twin.id).update({
          ...(keepTime ? rest : fields),
          organizerId: fields.organizerId || twin.organizerId || null,
          orgIds: union(twin.orgIds, fields.orgIds).filter((id) => id !== fields.venueId && id !== (fields.organizerId || twin.organizerId)),
          ...(hasVendors ? { vendorIds: union(twin.vendorIds, vendorIds) } : {}),
          linkIds: union(twin.linkIds, fields.linkIds),
          source: aiSource,
          updatedAt: now(),
        });
        updated.push({ id: twin.id, title: v.title, date: localDate(v.startsAt) });
        continue;
      }
      const ref = await col.events().add({ ...fields, status: "pending", source: aiSource, createdAt: now(), updatedAt: now() });
      created.push({ id: ref.id, title: v.title, date: localDate(v.startsAt) });
    } catch (err) {
      skipped.push({ title: label, reason: err instanceof HttpError ? err.message : `error: ${err.message}` });
    }
  }

  const visited = (sourcesVisited || []).map(String).slice(0, 100);
  const searched = (queries || []).map(String).slice(0, 100);
  await runRef.update({
    ...(searched.length ? { queries: FieldValue.arrayUnion(...searched) } : {}),
    ...(visited.length ? { sourcesVisited: FieldValue.arrayUnion(...visited) } : {}),
    found: FieldValue.increment(events.length),
    created: FieldValue.increment(created.length),
    updated: FieldValue.increment(updated.length),
    skipped: FieldValue.increment(skipped.length),
    ...(skipped.length ? { errors: FieldValue.arrayUnion(...skipped.slice(0, 50).map((s) => `${s.title}: ${s.reason}`)) } : {}),
    finishedAt: now(),
  });
  await markSourcesChecked(visited);
  const result = { runId: runRef.id, created, updated, skipped };
  if (lead) {
    await creditLead(lead, { eventsFound: created.length, partnersFound: newNodes.size, runId: runRef.id });
    result.via = { ...lead, eventsFound: created.length, partnersFound: newNodes.size };
  }
  return result;
}

/**
 * Network discovery: adds orgs without an event, such as every artist on a
 * market's roster, so each becomes a lead for its own future events. Existing
 * orgs only gain links. Credits `via` with the orgs it added.
 */
export async function addDiscoveredOrgs({ runId, app, orgs, via, sourceUrl, by }) {
  if (!Array.isArray(orgs) || !orgs.length) throw new HttpError(400, "orgs must be a non-empty list.");
  if (orgs.length > 100) throw new HttpError(400, "Send at most 100 orgs at a time.");
  const appName = APPS.includes(app) ? app : "other";
  const lead = await checkVia(via);
  const runRef = await openRun(runId, appName, by);
  const source = { type: "ai", ref: runRef.id, ...(lead ? { via: lead } : {}) };
  const added = [];
  const known = [];
  const skipped = [];
  for (const [i, raw] of orgs.entries()) {
    const name = String(raw?.name || "").trim().slice(0, 200);
    if (!name) {
      skipped.push({ name: `org ${i + 1}`, reason: "name is required" });
      continue;
    }
    try {
      const kind = ORG_INPUT_KINDS.includes(raw.kind) ? raw.kind : "vendor";
      const links = normalizeLinks(raw.links || [], []);
      const org = await resolveOrg({ name, kind, links }, source);
      if (org.discovery?.retired) {
        skipped.push({ name, id: org.id, reason: "retired from discovery" });
        continue;
      }
      if (org.created) {
        const extra = {
          ...(raw.description ? { description: String(raw.description).slice(0, 500) } : {}),
          ...(sourceUrl ? { foundAt: String(sourceUrl) } : {}),
        };
        if (Object.keys(extra).length) await col.orgs().doc(org.id).update(extra);
        added.push({ id: org.id, name });
      } else known.push({ id: org.id, name: org.name });
    } catch (err) {
      skipped.push({ name, reason: err instanceof HttpError ? err.message : `error: ${err.message}` });
    }
  }
  await runRef.update({
    orgsAdded: FieldValue.increment(added.length),
    ...(sourceUrl ? { sourcesVisited: FieldValue.arrayUnion(String(sourceUrl)) } : {}),
    ...(skipped.length ? { errors: FieldValue.arrayUnion(...skipped.slice(0, 50).map((s) => `${s.name}: ${s.reason}`)) } : {}),
    finishedAt: now(),
  });
  const result = { runId: runRef.id, added, known, skipped };
  if (lead) {
    await creditLead(lead, { partnersFound: added.length, runId: runRef.id, settles: false });
    result.via = { ...lead, partnersFound: added.length };
  }
  return result;
}

async function markSourcesChecked(urls) {
  for (const u of urls) {
    const n = normalizeUrl(u);
    if (!n) continue;
    const snap = await col.sources().where("urlKey", "==", n.key).limit(1).get();
    if (!snap.empty) await snap.docs[0].ref.update({ lastCheckedAt: now() });
  }
}

// ---------- seed sources ----------

export async function saveSource({ id, name, url, notes, status }, by) {
  const n = normalizeUrl(url);
  if (!n) throw new HttpError(400, "url isn't a valid link");
  const data = {
    name: String(name || "").trim().slice(0, 200) || n.url,
    url: n.url,
    urlKey: n.key,
    notes: String(notes || "").trim().slice(0, 1000),
    status: ["active", "suggested", "retired"].includes(status) ? status : "active",
    updatedAt: now(),
  };
  if (id) {
    await col.sources().doc(id).update(data);
    return { id };
  }
  const dupe = await col.sources().where("urlKey", "==", n.key).limit(1).get();
  if (!dupe.empty) return { id: dupe.docs[0].id, existing: true };
  const ref = await col.sources().add({ ...data, lastCheckedAt: null, createdAt: now(), createdBy: by || null });
  return { id: ref.id };
}

export async function listSources({ includeSuggested = false } = {}) {
  const snap = await col.sources().get();
  return snap.docs
    .map((d) => {
      const s = d.data();
      return { id: d.id, name: s.name, url: s.url, notes: s.notes, status: s.status, lastCheckedAt: s.lastCheckedAt?.toDate().toISOString() ?? null };
    })
    .filter((s) => s.status === "active" || (includeSuggested && s.status === "suggested"))
    .sort((a, b) => (a.lastCheckedAt || "").localeCompare(b.lastCheckedAt || ""));
}

// ---------- lookups for the AI ----------

export async function findMatches({ name, address, url, startsAt, venueId }) {
  const out = { venues: [], orgs: [], events: [] };
  const linkIds = url ? await knownLinkIds([url]) : [];
  const key = name ? nameKey(name) : "";
  const hits = new Map();
  if (linkIds.length) (await col.orgs().where("linkIds", "array-contains-any", linkIds).limit(10).get()).docs.forEach((d) => hits.set(d.id, docOf(d)));
  if (key) (await col.orgs().where("nameKey", "==", key).limit(10).get()).docs.forEach((d) => hits.set(d.id, docOf(d)));
  const add = (o) => {
    const list = isPlace(o) ? out.venues : out.orgs;
    if (!list.some((x) => x.id === o.id)) list.push({ id: o.id, name: o.name, kind: o.kind || undefined, address: o.address || undefined });
  };
  hits.forEach(add);
  // Loose matches: the same street address, or the same name written another way.
  if (name || address) for (const v of await venuesLike(name || "", address || "")) add(v);
  if (name) for (const o of await orgsLike(name)) if (!hits.has(o.id) && !out.venues.some((v) => v.id === o.id)) add(o);
  if (startsAt) {
    const { value } = normalizeEventInput({ title: "x", startsAt, venue: { name: "x" } });
    const places = venueId ? [venueId] : out.venues.map((v) => v.id);
    if (value) {
      for (const vid of places.slice(0, 6)) {
        for (const allDay of [false, true]) {
          const s = await col.events().where("dedupeKey", "==", dedupeKeyOf(vid, value.startsAt, allDay || value.allDay)).get();
          s.docs.forEach((d) => out.events.push({ id: d.id, title: d.data().title, status: d.data().status, source: d.data().source?.type }));
        }
      }
    }
  }
  return out;
}

// ---------- admin ----------

export async function saveAdminEvent(user, { id, event, status }) {
  const { value: v, errors } = normalizeEventInput(event);
  if (!v) throw new HttpError(400, "The event isn't valid.", errors);
  if (status && !STATUSES.includes(status)) throw new HttpError(400, `status must be one of ${STATUSES.join(", ")}`);
  const source = { type: "admin", ref: user.uid };
  const { venue, organizerId, orgIds, linkIds } = await resolveRefs(v, source);
  const fields = eventFields(v, { venueId: venue.id, organizerId, orgIds, linkIds });
  const review = { by: user.email, at: now(), action: id ? "edited" : "created" };
  if (id) {
    const ref = col.events().doc(id);
    const snap = await ref.get();
    if (!snap.exists) throw new HttpError(404, "That event doesn't exist.");
    const lineup = typeof event.lineup === "boolean" ? lineupPatch(user, event.lineup, snap.data().lineup) : {};
    const vendors = typeof event.hasVendors === "boolean" ? { hasVendors: event.hasVendors || FieldValue.delete() } : {};
    // Vendors taken off the event's orgs (the editor doesn't show them) stay in its hidden vendorIds for the network.
    const dropped = (snap.data().orgIds || []).filter((o) => !orgIds.includes(o));
    const droppedVendors = (await getMany(col.orgs(), dropped)).filter((o) => isSeller(o.kind)).map((o) => o.id);
    if (droppedVendors.length) vendors.vendorIds = FieldValue.arrayUnion(...droppedVendors);
    await ref.update({ ...fields, ...lineup, ...vendors, ...(status ? { status } : {}), review, updatedAt: now() });
    return { id };
  }
  const ref = await col.events().add({
    ...fields,
    ...(event.lineup === true ? lineupPatch(user, true) : {}),
    ...(event.hasVendors === true ? { hasVendors: true } : {}),
    status: status || "approved",
    source: { type: "admin", ref: user.uid },
    review,
    createdAt: now(),
    updatedAt: now(),
  });
  if ((status || "approved") === "approved") await supersedeLowerDuplicates(ref.id, fields, RANK.admin);
  return { id: ref.id };
}

/**
 * The `lineup` flag: an admin wants every vendor, artist or act at this event
 * found. Discovery offers its venue and orgs first (see marketGapsOf). An
 * existing flag keeps its time, so re-saving doesn't bring the leads back.
 */
function lineupPatch(user, on, current) {
  if (!on) return current ? { lineup: FieldValue.delete() } : {};
  return current ? {} : { lineup: { by: user.email, at: now() } };
}

export async function setEventLineup(user, id, on) {
  const ref = col.events().doc(String(id || ""));
  const snap = await ref.get();
  if (!snap.exists) throw new HttpError(404, "That event doesn't exist.");
  const patch = lineupPatch(user, Boolean(on), snap.data().lineup);
  if (Object.keys(patch).length) await ref.update({ ...patch, updatedAt: now() });
  return { id, lineup: Boolean(on) };
}

export async function setEventStatus(user, id, status) {
  if (!STATUSES.includes(status)) throw new HttpError(400, `status must be one of ${STATUSES.join(", ")}`);
  const ref = col.events().doc(id);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpError(404, "That event doesn't exist.");
  await ref.update({ status, review: { by: user.email, at: now(), action: status }, updatedAt: now() });
  return { id, status };
}

/**
 * Approves the listed events, the review queue as the admin saw it. Events
 * that left the queue since (approved, rejected, edited elsewhere) are skipped.
 */
export async function approveEvents(user, ids) {
  const list = [...new Set((Array.isArray(ids) ? ids : []).map(String).filter(Boolean))];
  if (!list.length) throw new HttpError(400, "No events to approve.");
  if (list.length > 1000) throw new HttpError(400, "Approve at most 1000 events at a time.");
  const events = await getMany(col.events(), list);
  const pending = events.filter((e) => e.status === "pending");
  for (let i = 0; i < pending.length; i += 400) {
    const batch = db.batch();
    for (const e of pending.slice(i, i + 400)) {
      batch.update(col.events().doc(e.id), { status: "approved", review: { by: user.email, at: now(), action: "approved" }, updatedAt: now() });
    }
    await batch.commit();
  }
  return { approved: pending.length, skipped: list.length - pending.length };
}

export const REJECT_REASONS = ["duplicate", "cancelled", "out of scope", "wrong details", "not an event"];

/**
 * Takes an event off the calendar. A duplicate folds into `duplicateOf`
 * (which keeps its orgs, vendors and links); a cancelled event gets status
 * "cancelled"; anything else is rejected with the reason as the review action.
 */
export async function rejectEvent(user, { id, reason, duplicateOf, note }) {
  if (!REJECT_REASONS.includes(reason)) throw new HttpError(400, `reason must be one of ${REJECT_REASONS.join(", ")}`);
  const cleanNote = String(note || "").trim().slice(0, 500);
  const snap = await col.events().doc(String(id || "")).get();
  if (!snap.exists) throw new HttpError(404, "That event doesn't exist.");
  const e = { id: snap.id, ...snap.data() };

  if (reason === "duplicate") {
    if (!duplicateOf) throw new HttpError(400, "duplicateOf is required: the id of the event to keep.");
    if (duplicateOf === e.id) throw new HttpError(400, "An event can't be a duplicate of itself.");
    const keepSnap = await col.events().doc(String(duplicateOf)).get();
    if (!keepSnap.exists) throw new HttpError(404, "The event to keep doesn't exist.");
    const keep = { id: keepSnap.id, ...keepSnap.data() };
    if (keep.status === "rejected" || keep.status === "cancelled") throw new HttpError(409, `The event to keep is ${keep.status}; keep a live one.`);
    await foldDuplicates(user, keep, [e], cleanNote);
    return { id: e.id, status: "rejected", duplicateOf: keep.id, title: e.title };
  }

  const status = reason === "cancelled" ? "cancelled" : "rejected";
  await snap.ref.update({
    status,
    review: { by: user.email, at: now(), action: reason, ...(cleanNote ? { note: cleanNote } : {}) },
    updatedAt: now(),
  });
  return { id: e.id, status, title: e.title };
}

/** Admin: adds or edits an org (a venue is an org of kind venue). */
export async function saveAdminOrg(user, { id, name, address, orgKind, links }) {
  const errors = [];
  const normalized = normalizeLinks(links, errors);
  if (errors.length) throw new HttpError(400, "Some links aren't valid.", errors);
  const cleanName = String(name || "").trim().slice(0, 200);
  if (!cleanName) throw new HttpError(400, "name is required");
  const source = { type: "admin", ref: user.uid };
  const linkIds = await resolveLinks(normalized, source);
  const kind = ORG_KINDS.includes(orgKind) ? orgKind : "organizer";
  const base = { name: cleanName, nameKey: nameKey(cleanName), kind, address: String(address || "").trim().slice(0, 300), linkIds, updatedAt: now() };
  forgetOrgNames();
  if (id) {
    const snap = await col.orgs().doc(id).get();
    if (!snap.exists) throw new HttpError(404, "That org doesn't exist.");
    await col.orgs().doc(id).update(base);
    return { id };
  }
  const { createdAt, updatedAt, ...fresh } = newOrgData({ name: cleanName, kind, address: base.address, linkIds }, source);
  const ref = await col.orgs().add({ ...fresh, ...base, createdAt: now() });
  return { id: ref.id };
}

/**
 * Sets the street addresses of places, such as ones discovery looked up for
 * venues that only gave a town. Each by id, with its name as stored to check
 * against. The map looks a changed address up again at the next site build.
 * A claimed org is left as it is. Never throws for one place: each gets a status.
 */
export async function setAddresses(places) {
  const results = [];
  for (const { id, name, address } of places || []) {
    const clean = String(address || "").replace(/\s+/g, " ").trim().slice(0, 300);
    const snap = id ? await col.orgs().doc(String(id)).get() : null;
    if (!snap?.exists) {
      results.push({ id, name, status: "not found: nothing changed" });
      continue;
    }
    const org = snap.data();
    const said = String(name ?? "").trim().toLowerCase();
    if (said !== String(org.name || "").trim().toLowerCase()) results.push({ id, name, status: `not changed: ${id} is "${org.name}"` });
    else if (!clean) results.push({ id, name: org.name, status: "not changed: no address given" });
    else if (isClaimed(org)) results.push({ id, name: org.name, status: "not changed: claimed by its owner" });
    else if ((org.address || "") === clean) results.push({ id, name: org.name, address: clean, status: "unchanged" });
    else {
      await col.orgs().doc(snap.id).update({ address: clean, updatedAt: now() });
      results.push({ id, name: org.name, was: org.address || "", address: clean, status: "updated" });
    }
  }
  return { updated: results.filter((r) => r.status === "updated").length, results };
}

// ---------- duplicate orgs ----------

const toDate = (t) => (t?.toDate ? t.toDate() : t ? new Date(t) : null);
const millis = (t) => toDate(t)?.getTime() ?? Infinity;
const STATUS_ORDER = { approved: 2, pending: 1 };
const isClaimed = (o) => o.claim?.status === "verified" || (o.claim?.ownerUids || []).length > 0;

/** Sorts the copy of an event to keep first: best source, flagged for its lineup, with a start time, approved, most orgs, oldest. */
function keepFirst(a, b) {
  return (
    (RANK[b.source?.type] ?? 0) - (RANK[a.source?.type] ?? 0) ||
    Number(Boolean(b.lineup)) - Number(Boolean(a.lineup)) ||
    Number(!b.allDay) - Number(!a.allDay) ||
    (STATUS_ORDER[b.status] ?? 0) - (STATUS_ORDER[a.status] ?? 0) ||
    listedOrgIds(b).length - listedOrgIds(a).length ||
    millis(a.createdAt) - millis(b.createdAt)
  );
}

/** Why two places are probably one, or "". */
function venuePairReason(a, b) {
  if (sameAddress(a.address, b.address)) return "same address";
  if (addressesConflict(a.address, b.address)) return "";
  if (nameKey(a.name) === nameKey(b.name) || similarVenueNames(a.name, b.name)) return "same name";
  const shared = a.handles.find((h) => b.handles.includes(h));
  return shared ? `same handle (@${shared})` : "";
}

/** Why two orgs are probably one org, or "". */
function orgPairReason(a, b) {
  if (kindsClash(a.kind, b.kind)) return "";
  if (nameKey(a.name) === nameKey(b.name) || similarOrgNames(a.name, b.name, a.kind, b.kind)) return "same name";
  const shared = a.handles.find((h) => b.handles.includes(h));
  return shared ? `same handle (@${shared})` : "";
}

/**
 * Pairs of orgs that are probably the same, for an admin to merge: with type
 * "venue", among places (by address, name or social handle); with "org",
 * among the rest and between a place and an org.
 */
export async function findDuplicatePlaces(type) {
  if (!["venue", "org"].includes(type)) throw new HttpError(400, `type must be "org" or "venue"`);
  const [snap, links] = await Promise.all([col.orgs().select("name", "kind", "linkIds", "address").get(), col.links().select("urlKey").get()]);
  const handleOf = new Map(links.docs.map((d) => [d.id, socialHandle(d.data().urlKey)]));
  const orgs = snap.docs.map((d) => ({
    id: d.id,
    name: d.data().name || "",
    kind: d.data().kind || "",
    address: d.data().address || "",
    handles: [...new Set((d.data().linkIds || []).map((id) => handleOf.get(id)).filter(Boolean))],
  }));
  const pairs =
    type === "venue"
      ? pairsOf(orgs.filter(isPlace), venuePairReason)
      : pairsOf(orgs, (a, b) => (isPlace(a) && isPlace(b) ? "" : orgPairReason(a, b)));
  const brief = (o) => ({ id: o.id, name: o.name, kind: o.kind, address: o.address });
  return { pairs: pairs.map(({ a, b, reason }) => ({ a: brief(a), b: brief(b), reason })) };
}

function pairsOf(items, reasonOf) {
  const pairs = [];
  for (const [i, a] of items.entries()) {
    for (const b of items.slice(i + 1)) {
      const reason = reasonOf(a, b);
      if (reason) pairs.push({ a, b, reason });
    }
  }
  return pairs;
}

/**
 * Collapses events now listed twice (same venue and start, and a similar
 * title or a shared org): one copy stays (see keepFirst) with the others'
 * orgs and links, the rest are rejected as duplicates. Stops at `stopAt`.
 * Returns how many were rejected, and how many events it didn't get to.
 */
export async function collapseDuplicates(user, events, { stopAt = Infinity } = {}) {
  const handled = new Set();
  let duplicates = 0;
  let unchecked = 0;
  for (const e of events) {
    if (handled.has(e.id) || e.status === "rejected" || e.status === "cancelled") continue;
    if (Date.now() > stopAt) {
      unchecked++;
      continue;
    }
    const group = [e, ...(await findDuplicates(e, [e.id]))].sort(keepFirst);
    group.forEach((g) => handled.add(g.id));
    if (group.length < 2) continue;
    const [winner, ...losers] = group;
    await foldDuplicates(user, winner, losers);
    duplicates += losers.length;
  }
  return { duplicates, unchecked };
}

/** The kept event gains the duplicates' orgs, organizer, vendors, links and lineup flag; the duplicates are rejected. */
async function foldDuplicates(user, winner, losers, note) {
  const group = [winner, ...losers];
  const flagged = !winner.lineup && losers.find((l) => l.lineup);
  const organizerId = winner.organizerId || losers.find((l) => l.organizerId && l.organizerId !== winner.venueId)?.organizerId || null;
  await col.events().doc(winner.id).update({
    organizerId,
    orgIds: union(group.flatMap((x) => listedOrgIds(x))).filter((id) => id !== winner.venueId && id !== organizerId),
    linkIds: union(group.flatMap((x) => x.linkIds || [])),
    ...(group.some((x) => x.vendorIds?.length) ? { vendorIds: union(group.flatMap((x) => x.vendorIds || [])).filter((id) => id !== winner.venueId) } : {}),
    ...(group.some((x) => x.hasVendors) ? { hasVendors: true } : {}),
    ...(flagged ? { lineup: flagged.lineup } : {}),
    updatedAt: now(),
  });
  for (const l of losers) {
    await col.events().doc(l.id).update({
      status: "rejected",
      review: { by: user.email, at: now(), action: "duplicate", duplicateOf: winner.id, ...(note ? { note } : {}) },
      updatedAt: now(),
    });
  }
}

/**
 * Merges org `mergeId` into `keepId`: its links (and any address, pin,
 * description or image the kept one lacks) move over, every event that has
 * it as venue, organizer, act or vendor has the kept one instead, events then
 * listed twice keep one copy (see collapseDuplicates), and the merged one is
 * deleted. When `keepName` or `mergeName` is given (the MCP tool requires
 * both, so whoever approves the call reads names rather than ids), it must
 * match that record's name.
 */
export async function mergePlaces(user, { keepId, mergeId, keepName, mergeName }) {
  if (!keepId || !mergeId || keepId === mergeId) throw new HttpError(400, "Pick two different orgs.");
  const [keepSnap, goneSnap] = await Promise.all([col.orgs().doc(keepId).get(), col.orgs().doc(mergeId).get()]);
  if (!keepSnap.exists || !goneSnap.exists) throw new HttpError(404, "That org doesn't exist.");
  const keep = keepSnap.data();
  const gone = goneSnap.data();
  const sameName = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();
  const wrong = [
    keepName !== undefined && !sameName(keepName, keep.name) && `keepId is "${keep.name}", not "${keepName}"`,
    mergeName !== undefined && !sameName(mergeName, gone.name) && `mergeId is "${gone.name}", not "${mergeName}"`,
  ].filter(Boolean);
  if (wrong.length) throw new HttpError(409, `Names don't match: ${wrong.join("; ")}. Nothing was merged.`);
  if (isClaimed(gone)) {
    throw new HttpError(409, isClaimed(keep) ? "Both orgs are claimed; merge them by hand." : `"${gone.name}" is claimed: keep that one instead.`);
  }

  const patch = { linkIds: union(keep.linkIds, gone.linkIds), updatedAt: now() };
  if (!keep.address && gone.address) {
    patch.address = gone.address;
    if (gone.geo) patch.geo = gone.geo;
  }
  for (const k of ["description", "image", "foundAt"]) if (!keep[k] && gone[k]) patch[k] = gone[k];
  // A place merged into an organizer makes it a place.
  if (keep.kind === "organizer" && gone.kind === "venue") patch.kind = "venue";
  const discovery = mergeDiscovery(keep.discovery, gone.discovery);
  if (discovery) patch.discovery = discovery;
  await keepSnap.ref.update(patch);

  const swap = (id) => (id === mergeId ? keepId : id);
  const snaps = await Promise.all([
    col.events().where("venueId", "==", mergeId).get(),
    col.events().where("organizerId", "==", mergeId).get(),
    col.events().where("orgIds", "array-contains", mergeId).get(),
    col.events().where("vendorIds", "array-contains", mergeId).get(),
  ]);
  const docs = new Map(snaps.flatMap((s) => s.docs).map((d) => [d.id, d]));
  const touched = [];
  for (const d of docs.values()) {
    const e = d.data();
    const venueId = swap(e.venueId);
    const organizerId = e.organizerId && swap(e.organizerId) !== venueId ? swap(e.organizerId) : null;
    const ids = {
      organizerId,
      orgIds: union((e.orgIds || []).map(swap)).filter((id) => id !== venueId && id !== organizerId),
      ...(e.vendorIds ? { vendorIds: union(e.vendorIds.map(swap)).filter((id) => id !== venueId) } : {}),
      ...(venueId !== e.venueId ? { venueId, dedupeKey: dedupeKeyOf(venueId, toDate(e.startsAt), e.allDay) } : {}),
    };
    await d.ref.update({ ...ids, updatedAt: now() });
    touched.push({ id: d.id, ...e, ...ids });
  }
  const keys = await col.apiKeys().where("orgId", "==", mergeId).get();
  for (const d of keys.docs) await d.ref.update({ orgId: keepId, orgName: keep.name });
  const found = await col.orgs().where("discoveredVia.id", "==", mergeId).get();
  for (const d of found.docs) await d.ref.update({ discoveredVia: { type: "org", id: keepId } });
  const { duplicates } = await collapseDuplicates(user, touched);

  await goneSnap.ref.delete();
  // Its finds waiting in the scan queue go with it.
  await col.scans().doc(goneSnap.id).delete();
  forgetOrgNames();
  return { id: keepId, kept: keep.name, merged: gone.name, moved: touched.length, duplicates };
}
