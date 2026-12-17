// Network discovery: the orgs we know (venues are orgs too), which of them
// to search next, and who each one works with. The graph is rebuilt from
// events on each call; there's no edge storage to keep in step.

import { FieldValue, HttpError, Timestamp, col, getMany } from "./db.js";
import { localDate } from "./lib/time.js";
import { planLead } from "./lib/scan.js";
import { LINK_RETRY_DAYS } from "./lib/sweep.js";
import { buildGraph, compareLeads, hasOwnSite, isFoodTruck, leadScore, marketGapsOf, nodeKey, orgMatches, partnersOf, restReason, scannedRecently } from "./lib/network.js";

/** Every lead is an org. "venue" is still taken, from clients that knew venues apart: a venue is an org now, under the same id. */
export const NODE_TYPES = ["org", "venue"];
const SKIP_DAYS = 30;

/** A lead as { type: "org", id }. */
function asOrg(node) {
  const type = node?.type ?? "org";
  if (!NODE_TYPES.includes(type)) throw new HttpError(400, `type must be "org"`);
  return { type: "org", id: String(node?.id || "") };
}

async function loadWorld() {
  const [eventsSnap, orgsSnap] = await Promise.all([
    col.events().select("title", "startsAt", "allDay", "venueId", "organizerId", "orgIds", "vendorIds", "status", "lineup", "hasVendors").get(),
    col.orgs().get(),
  ]);
  const events = new Map(eventsSnap.docs.map((d) => [d.id, { id: d.id, ...d.data() }]));
  const nodes = new Map();
  for (const d of orgsSnap.docs) nodes.set(nodeKey("org", d.id), { type: "org", id: d.id, ...d.data() });
  // Orgs found from each node, such as a market's vendors, which events don't list.
  const foundVia = new Map();
  for (const n of nodes.values()) {
    if (!n.discoveredVia) continue;
    const k = nodeKey("org", n.discoveredVia.id);
    if (!foundVia.has(k)) foundVia.set(k, new Set());
    foundVia.get(k).add(n.id);
  }
  return { events, nodes, foundVia, graph: buildGraph([...events.values()]) };
}

/** When an admin flagged an event to have its lineup found, in ms; 0 if not flagged. */
const lineupAt = (e) => (e.lineup ? e.lineup.at?.toMillis?.() || 1 : 0);

/** The orgs found via an event's venue, organizer and acts: its vendors and acts as far as discovery knows them. */
const rosterOf = (world, e) => [e.venueId, e.organizerId, ...(e.orgIds || [])].filter(Boolean).flatMap((id) => [...(world.foundVia.get(nodeKey("org", id)) || [])]);

function gapText(g) {
  const listed = `${g.orgs} org${g.orgs === 1 ? "" : "s"} known`;
  const when = localDate(new Date(g.startsAt));
  return g.flaggedAt
    ? `${g.title} (${when}), flagged by an admin: ${listed}, find every vendor, artist and act`
    : `${g.title} (${when}): ${listed}, find its vendors`;
}

const iso = (t) => (t?.toDate ? t.toDate().toISOString() : null);

function stats(n) {
  const d = n.discovery || {};
  return {
    checks: d.checks || 0,
    checkedAt: iso(d.checkedAt),
    eventsFound: d.eventsFound || 0,
    partnersFound: d.partnersFound || 0,
  };
}

function label(world, type, id) {
  const n = world.nodes.get(nodeKey("org", id));
  return { type: "org", id, name: n?.name || "(missing)", ...(n?.kind ? { kind: n.kind } : {}) };
}

function upcomingEvents(world, node, now) {
  const g = world.graph.get(nodeKey(node.type, node.id));
  return (g?.events || [])
    .map((id) => world.events.get(id))
    .filter((e) => e?.startsAt && e.startsAt.toMillis() >= now - 864e5)
    .sort((a, b) => a.startsAt.toMillis() - b.startsAt.toMillis())
    .map((e) => ({ date: localDate(e.startsAt.toDate()), title: e.title }));
}

/**
 * Every lead in `pool` (all orgs, or those given), ranked by expected yield
 * (leadScore), each with its rest reason, and `shape` to turn one into what
 * next_leads returns.
 */
async function rankLeads({ from, only, now = Date.now() } = {}) {
  const world = await loadWorld();
  let pool = [...world.nodes.values()];
  // Just these leads, resting or not.
  if (only?.length) {
    const keys = new Set(only.map((n) => nodeKey("org", asOrg(n).id)));
    pool = pool.filter((n) => keys.has(nodeKey(n.type, n.id)));
  }
  if (from) {
    from = asOrg(from);
    if (!world.nodes.has(nodeKey(from.type, from.id))) throw new HttpError(404, `No ${from.type} with id ${from.id}.`);
    const fromKey = nodeKey(from.type, from.id);
    const keep = new Set([fromKey, ...partnersOf(world.graph, from.type, from.id).map((p) => nodeKey(p.type, p.id))]);
    // Also the orgs found from it, such as a market's roster.
    pool = pool.filter((n) => keep.has(nodeKey(n.type, n.id)) || (n.discoveredVia && nodeKey("org", n.discoveredVia.id) === fromKey));
  }
  // Every node's links, to tell which food trucks have a website of their own.
  const allLinks = new Map((await getMany(col.links(), pool.flatMap((n) => n.linkIds || []))).map((l) => [l.id, l]));
  const linksOf = (n) => (n.linkIds || []).map((id) => allLinks.get(id)).filter(Boolean);
  const trucks = new Set([...world.nodes.values()].filter(isFoodTruck).map((n) => nodeKey(n.type, n.id)));
  // Trucks found from a node (add_orgs via it) count as ones it hosts, like a pod's or brewery's rotation.
  const truckPartnersOf = (n) => {
    const k = nodeKey(n.type, n.id);
    const ks = new Set(partnersOf(world.graph, n.type, n.id).map((p) => nodeKey(p.type, p.id)));
    for (const id of world.foundVia.get(k) || []) ks.add(nodeKey("org", id));
    return [...ks].filter((pk) => trucks.has(pk)).length;
  };
  const ranked = pool
    .map((n) => {
      const g = world.graph.get(nodeKey(n.type, n.id));
      const evs = (g?.events || []).map((id) => world.events.get(id)).filter((e) => e?.startsAt);
      const gaps = marketGapsOf(
        evs.map((e) => ({ id: e.id, title: e.title, orgIds: e.orgIds, vendorIds: e.vendorIds, rosterIds: rosterOf(world, e), hasVendors: e.hasVendors, startsAt: e.startsAt.toMillis(), lineupAt: lineupAt(e) })),
        now,
      );
      const flagged = gaps.filter((gap) => gap.flaggedAt);
      const lead = {
        ...n,
        rest: restReason(n.discovery, now, Math.max(0, ...flagged.map((gap) => gap.flaggedAt))),
        partnerCount: g?.partners.size || 0,
        upcoming: evs.filter((e) => e.startsAt.toMillis() >= now - 864e5).length,
        marketGaps: gaps.length,
        flaggedGaps: flagged.length,
        gaps,
        foodTruck: isFoodTruck(n),
        ownSite: hasOwnSite(linksOf(n)),
        truckPartners: isFoodTruck(n) ? 0 : truckPartnersOf(n),
      };
      return { ...lead, score: leadScore(lead) };
    })
    .sort(compareLeads);

  const shape = (n, { hidden = false, withLinks = true } = {}) => ({
    type: n.type,
    id: n.id,
    name: n.name,
    kind: n.kind,
    ...(n.address ? { address: n.address } : {}),
    ...(n.description ? { description: n.description } : {}),
    ...(n.foodTruck ? { foodTruck: true } : {}),
    ...(n.truckPartners ? { hostsFoodTrucks: n.truckPartners } : {}),
    links: withLinks ? linksOf(n).map((l) => ({ kind: l.kind, url: l.url })) : [],
    partners: partnersOf(world.graph, n.type, n.id)
      .slice(0, 10)
      .map((p) => ({ ...label(world, p.type, p.id), sharedEvents: p.count })),
    partnerCount: n.partnerCount,
    score: Math.round(n.score * 10) / 10,
    ...(n.gaps.length ? { marketGaps: n.gaps.slice(0, 5).map(gapText) } : {}),
    knownUpcoming: upcomingEvents(world, n, now).slice(0, 40),
    discovery: stats(n),
    ...(n.discoveredVia ? { discoveredVia: label(world, n.discoveredVia.type, n.discoveredVia.id) } : {}),
    ...(hidden ? { resting: n.rest, ...(n.discovery?.skipUntil ? { skipUntil: iso(n.discovery.skipUntil) } : {}) } : {}),
  });
  return { ranked, shape };
}

/**
 * The orgs to search next, by expected yield (leadScore). With
 * `from`, only that node, its partners and the nodes found from it. With `hidden`, the ones resting instead (retired, skipped, out of
 * area, checked recently, waiting for AI review), for the admin list.
 */
export async function nextLeads({ limit = 10, from, only, hidden = false, withLinks = true } = {}) {
  const { ranked, shape } = await rankLeads({ from, only });
  return ranked
    .filter((n) => only?.length || (hidden ? n.rest : !n.rest))
    .slice(0, Math.min(Math.max(1, Number(limit) || 10), 50))
    .map((n) => shape(n, { hidden, withLinks }));
}

/**
 * The server sweep's next leads: those next_leads would offer that it hasn't
 * scanned this week, best first, and how many there are in all.
 */
export async function leadsToScan({ limit = 60 } = {}) {
  const now = Date.now();
  const { ranked, shape } = await rankLeads({ now });
  const due = ranked.filter((n) => !n.rest && !scannedRecently(n.discovery, now));
  // linkSearch (when its links were last looked for) and foundAt (the roster page it came from), for sweep.js; next_leads doesn't show them.
  return { remaining: due.length, leads: due.slice(0, limit).map((n) => ({ ...shape(n), linkSearch: n.discovery?.links || null, foundAt: n.foundAt || null })) };
}

/**
 * Leads with nothing the scan can read (no website of their own, no
 * Instagram), best first, for an AI to find links for. Leaves out retired,
 * out-of-area and skipped leads, and those an AI found no links for in the
 * last LINK_RETRY_DAYS. Compact: name, kind, place, who it's tied to, any
 * links it has (a Facebook page), and Instagram profiles the sweep's guesses
 * found that might be it.
 */
export async function leadsMissingLinks({ limit = 30 } = {}) {
  const now = Date.now();
  const { ranked, shape } = await rankLeads({ now });
  const gaveUp = (n) => {
    const at = n.discovery?.links?.noneAt;
    return Boolean(at) && now - (at.toMillis ? at.toMillis() : new Date(at).getTime()) < LINK_RETRY_DAYS * 864e5;
  };
  const missing = ranked
    .filter((n) => !["retired", "out of area", "skipped"].includes(n.rest) && !gaveUp(n))
    .map((n) => ({ n, lead: shape(n) }))
    .filter(({ lead }) => {
      const plan = planLead(lead.links);
      return !plan.sites.length && !plan.instagram;
    });
  const size = Math.min(Math.max(1, Number(limit) || 30), 50);
  return {
    remaining: missing.length,
    leads: missing.slice(0, size).map(({ n, lead }) => ({
      id: lead.id,
      name: lead.name,
      kind: lead.kind,
      ...(lead.address ? { address: lead.address } : {}),
      ...(lead.description ? { description: lead.description } : {}),
      ...(lead.discoveredVia ? { via: lead.discoveredVia.name } : {}),
      ...(lead.partners.length ? { partners: lead.partners.slice(0, 3).map((p) => p.name) } : {}),
      ...(lead.links.length ? { has: lead.links.map((l) => l.url) } : {}),
      ...(n.discovery?.links?.maybe?.length ? { maybe: n.discovery.links.maybe } : {}),
      ...(n.discovery?.links?.onOtherOrg?.length ? { sameAs: n.discovery.links.onOtherOrg } : {}),
    })),
  };
}

/** Every org we have, by name, filtered by kind, link kinds and name words; paged by offset. */
export async function listOrgs({ kind, missing, has, query, foodTruck, limit = 100, offset = 0 } = {}) {
  const snap = await col.orgs().get();
  const orgs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const links = new Map((await getMany(col.links(), orgs.flatMap((o) => o.linkIds || []))).map((l) => [l.id, l]));
  const names = new Map(orgs.map((o) => [o.id, o.name]));
  const linksOf = (o) => (o.linkIds || []).map((id) => links.get(id)).filter(Boolean);
  const matched = orgs
    .filter((o) => !o.discovery?.retired)
    .filter((o) => orgMatches(o, linksOf(o), { kind, missing, has, query, foodTruck }))
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
  const start = Math.max(0, Number(offset) || 0);
  const size = Math.min(Math.max(1, Number(limit) || 100), 200);
  return {
    total: matched.length,
    offset: start,
    ...(start + size < matched.length ? { nextOffset: start + size } : {}),
    orgs: matched.slice(start, start + size).map((o) => ({
      id: o.id,
      name: o.name,
      kind: o.kind,
      ...(o.address ? { address: o.address } : {}),
      ...(o.description ? { description: o.description } : {}),
      links: linksOf(o).map((l) => ({ kind: l.kind, url: l.url })),
      ...(o.discoveredVia ? { discoveredVia: names.get(o.discoveredVia.id) || o.discoveredVia.id } : {}),
    })),
  };
}

/** An org's partners, with the events they share. */
export async function getNetwork(lead) {
  const { type, id } = asOrg(lead);
  const world = await loadWorld();
  const node = world.nodes.get(nodeKey(type, id));
  if (!node) throw new HttpError(404, `No ${type} with id ${id}.`);
  const own = new Set(world.graph.get(nodeKey(type, id))?.events || []);
  const partners = partnersOf(world.graph, type, id).map((p) => {
    const shared = (world.graph.get(nodeKey(p.type, p.id))?.events || [])
      .filter((eid) => own.has(eid))
      .map((eid) => world.events.get(eid))
      .sort((a, b) => (b.startsAt?.toMillis() || 0) - (a.startsAt?.toMillis() || 0))
      .slice(0, 5)
      .map((e) => ({ date: e.startsAt ? localDate(e.startsAt.toDate()) : null, title: e.title }));
    return { ...label(world, p.type, p.id), sharedEvents: p.count, recent: shared };
  });
  return {
    ...label(world, type, id),
    events: own.size,
    discovery: stats(node),
    ...(node.discoveredVia ? { discoveredVia: label(world, node.discoveredVia.type, node.discoveredVia.id) } : {}),
    partners,
  };
}

/**
 * Admin: every org with its event counts, discovery status and links, plus
 * the edges between them (shared events), for the Venues (orgs of kind
 * venue), Orgs and Network tabs.
 */
export async function getGraph() {
  const now = Date.now();
  const world = await loadWorld();
  const links = new Map((await getMany(col.links(), [...world.nodes.values()].flatMap((n) => n.linkIds || []))).map((l) => [l.id, l]));
  const nodes = [...world.nodes.values()].map((n) => {
    const key = nodeKey(n.type, n.id);
    const g = world.graph.get(key);
    const evs = (g?.events || []).map((id) => world.events.get(id)).filter(Boolean);
    const upcoming = evs.filter((e) => e.startsAt && e.startsAt.toMillis() >= now - 864e5);
    const next = upcoming.filter((e) => e.startsAt.toMillis() >= now).sort((a, b) => a.startsAt.toMillis() - b.startsAt.toMillis())[0];
    return {
      key,
      type: n.type,
      id: n.id,
      name: n.name || "(unnamed)",
      kind: n.kind || "organizer",
      address: n.address || "",
      links: (n.linkIds || []).map((id) => links.get(id)).filter(Boolean).map((l) => ({ kind: l.kind, url: l.url, label: l.label || "" })),
      events: evs.length,
      upcoming: upcoming.length,
      approved: evs.filter((e) => e.status === "approved").length,
      next: next ? { date: localDate(next.startsAt.toDate()), title: next.title } : null,
      partners: g?.partners.size || 0,
      rest: restReason(n.discovery, now),
      discovery: stats(n),
      createdAt: iso(n.createdAt),
      ...(n.discoveredVia ? { discoveredVia: nodeKey("org", n.discoveredVia.id) } : {}),
    };
  });
  const edges = [];
  for (const [key, g] of world.graph) {
    for (const [other, count] of g.partners) if (key < other) edges.push({ a: key, b: other, count });
  }
  return { nodes, edges };
}

/** Checks a `via` lead exists before a submit credits it. */
export async function checkVia(via) {
  if (!via) return null;
  const lead = asOrg(via);
  if (!lead.id || !(await col.orgs().doc(lead.id).get()).exists) throw new HttpError(400, `via: no org with id ${via.id}.`);
  return lead;
}

/**
 * Records a search of a lead and what it turned up. Unless `settles` is
 * false (add_orgs, which only reads a roster), it also takes the lead out of
 * the scan queue.
 */
export async function creditLead(via, { eventsFound = 0, partnersFound = 0, outOfArea, runId, settles = true } = {}) {
  via = asOrg(via);
  const ref = col.orgs().doc(via.id);
  const snap = via.id ? await ref.get() : null;
  if (!snap?.exists) throw new HttpError(404, `No org with id ${via.id}.`);
  // A lead waiting in the scan queue leaves it once it's been searched.
  const queued = settles && snap.data().discovery?.scan?.status === "review";
  await ref.update({
    ...(queued ? { "discovery.scan.status": "reviewed" } : {}),
    "discovery.checkedAt": FieldValue.serverTimestamp(),
    "discovery.checks": FieldValue.increment(1),
    "discovery.eventsFound": FieldValue.increment(eventsFound),
    "discovery.partnersFound": FieldValue.increment(partnersFound),
    ...(outOfArea !== undefined ? { "discovery.outOfArea": Boolean(outOfArea) } : {}),
    ...(runId ? { "discovery.lastRunId": runId } : {}),
  });
  if (queued) await col.scans().doc(via.id).delete();
  if (runId) await col.runs().doc(runId).update({ leads: FieldValue.arrayUnion(nodeKey(via.type, via.id)) }).catch(() => {});
  return { ...via, checked: true };
}

/** Events discovery found that a retired lead's leftovers can be withdrawn from: pending, never reviewed. */
const WITHDRAWABLE = new Set(["ai", "import"]);

/**
 * Takes a lead off the list for good and rejects its pending discovered
 * events (at it as a venue, put on by it, or with it), so out-of-scope finds
 * leave the review queue. Approved events and ones from the API or an admin stay.
 */
export async function retireLead(node, by) {
  const { type, id } = asOrg(node);
  const ref = col.orgs().doc(id);
  if (!id || !(await ref.get()).exists) throw new HttpError(404, `No org with id ${id}.`);
  await ref.update({ "discovery.retired": true });
  const snaps = await Promise.all([
    col.events().where("venueId", "==", id).get(),
    col.events().where("organizerId", "==", id).get(),
    col.events().where("orgIds", "array-contains", id).get(),
  ]);
  const docs = [...new Map(snaps.flatMap((s) => s.docs).map((d) => [d.id, d])).values()];
  const stale = docs.filter((d) => d.data().status === "pending" && !d.data().review && WITHDRAWABLE.has(d.data().source?.type));
  const at = FieldValue.serverTimestamp();
  for (const d of stale) {
    await d.ref.update({ status: "rejected", review: { by, at, action: "lead retired", lead: nodeKey(type, id) }, updatedAt: at });
  }
  return { type, id, retired: true, rejected: stale.length };
}

/** The AI searched a lead and found nothing new, found it's out of area, or found it's out of scope (retire). */
export async function markChecked({ type, id, outOfArea, retire, runId, leads }) {
  if (leads?.length) {
    const results = [];
    for (const l of leads) results.push(await markChecked({ ...l, runId }));
    return results;
  }
  const checked = await creditLead({ type, id }, { outOfArea, runId });
  return retire ? { ...checked, ...(await retireLead({ type, id }, "ai")) } : checked;
}

/** Retired orgs among these ids, so discovery doesn't bring their events back. */
export async function retiredAmong(ids) {
  return (await getMany(col.orgs(), ids)).filter((n) => n.discovery?.retired).map((n) => n.name);
}

/** Admin: skip a lead for a while, retire it, or put it back. */
export async function setLeadStatus({ type, id, change }, by = "admin") {
  if (change === "retire") return retireLead({ type, id }, by);
  ({ type, id } = asOrg({ type, id }));
  const ref = col.orgs().doc(id);
  if (!id || !(await ref.get()).exists) throw new HttpError(404, `No org with id ${id}.`);
  const patch = {
    skip: { "discovery.skipUntil": Timestamp.fromMillis(Date.now() + SKIP_DAYS * 864e5) },
    restore: {
      "discovery.retired": FieldValue.delete(),
      "discovery.skipUntil": FieldValue.delete(),
      "discovery.outOfArea": FieldValue.delete(),
      "discovery.checkedAt": FieldValue.delete(),
    },
  }[change];
  if (!patch) throw new HttpError(400, `change must be skip, retire or restore`);
  await ref.update(patch);
  return { type, id, change };
}
