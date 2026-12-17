// The graph of orgs (venues are orgs too) that events tie together, and the
// order in which network discovery searches them. Pure functions; the
// Firestore side is in ../network.js.

import { eventOrgIds } from "./place.js";

/** Events that count as edges: anything not rejected or cancelled. */
export const EDGE_STATUSES = new Set(["pending", "approved"]);

/** How long a lead rests after it's searched. */
export const RECHECK_DAYS = 7;

export const nodeKey = (type, id) => `${type}:${id}`;

function bump(map, key) {
  map.set(key, (map.get(key) || 0) + 1);
}

/**
 * Builds the graph from events ({ id, venueId, organizerId?, orgIds, vendorIds?, status, ... }).
 * Returns a Map of node key → { type, id, events: [event ids], partners: Map<node key, shared event count> }.
 * Every org on an event is a partner of every other: its venue, organizer, acts and vendors.
 */
export function buildGraph(events) {
  const nodes = new Map();
  const node = (type, id) => {
    const k = nodeKey(type, id);
    if (!nodes.has(k)) nodes.set(k, { type, id, events: [], partners: new Map() });
    return nodes.get(k);
  };
  for (const e of events) {
    if (!EDGE_STATUSES.has(e.status)) continue;
    // vendorIds: a market's vendors, kept off its listing but part of the network.
    const members = eventOrgIds(e).map((id) => node("org", id));
    for (const m of members) {
      m.events.push(e.id);
      for (const other of members) if (other !== m) bump(m.partners, nodeKey(other.type, other.id));
    }
  }
  return nodes;
}

/** Partners of a node, most shared events first. */
export function partnersOf(graph, type, id) {
  const n = graph.get(nodeKey(type, id));
  if (!n) return [];
  return [...n.partners.entries()]
    .map(([k, count]) => {
      const [t, pid] = k.split(":");
      return { type: t, id: pid, count };
    })
    .sort((a, b) => b.count - a.count);
}

const ms = (t) => (t ? (typeof t.toMillis === "function" ? t.toMillis() : new Date(t).getTime()) : 0);

/**
 * Why a lead isn't offered right now, or null if it is. `flaggedAt` is when
 * an admin last flagged one of its events for its lineup: a flag newer than
 * the last search brings a recently searched lead back.
 */
export function restReason(discovery = {}, now = Date.now(), flaggedAt = 0) {
  if (discovery.retired) return "retired";
  if (discovery.outOfArea) return "out of area";
  if (discovery.skipUntil && ms(discovery.skipUntil) > now) return "skipped";
  if (discovery.scan?.status === "review") return "waiting for AI review";
  const checked = ms(discovery.checkedAt);
  if (checked && now - checked < RECHECK_DAYS * 864e5 && !(flaggedAt > checked)) return "checked recently";
  return null;
}

/** True if the server scanned a lead in the last RECHECK_DAYS, whatever it found. */
export function scannedRecently(discovery = {}, now = Date.now()) {
  const at = ms(discovery.scan?.at);
  return Boolean(at) && now - at < RECHECK_DAYS * 864e5;
}

/** New events and partners per search, with one free search so new leads aren't zero. */
export function productivity(discovery = {}) {
  const found = (discovery.eventsFound || 0) + (discovery.partnersFound || 0);
  return found / Math.max(1, discovery.checks || 0);
}

/** Events with many sellers or acts, whose vendors are worth finding. */
export const MARKET_RE = /\b(markets?|fairs?|faires?|bazaars?|crafts?|makers?|artisans?|art walk|pop-?ups?|festivals?|expos?|holiday shows?|swap meet)\b/i;

/** A market with fewer orgs than this still has vendors to find. */
export const FULL_MARKET = 8;

/** Food trucks, carts and trailers, by an org's name or description. */
export const FOOD_TRUCK_RE = /\b(food (trucks?|carts?|trailers?|wagons?)|(taco|bbq|coffee|pizza|dessert|ice cream|boba) (trucks?|carts?|trailers?)|trucks?|carts?|trailers?)\b/i;

/** An org filed as a food truck, or one that reads like one (older trucks were filed as vendors). */
export function isFoodTruck(node) {
  if (node?.type !== "org") return false;
  if (node.kind === "foodTruck") return true;
  // Bands called "Truck Stop" aren't food trucks.
  return node.kind !== "performer" && FOOD_TRUCK_RE.test(`${node.name || ""} ${node.description || ""}`);
}

/** Hosts whose links are all social profiles or listings; anything else counts as the org's own website. */
const NOT_OWN_SITE_RE = /(^|\.)(instagram|facebook|fb|tiktok|youtube|x|twitter|linktr|yelp|doordash|ubereats|grubhub|mapquest|google|bandcamp|spotify|eventbrite)\.[a-z]+$/i;

/** Whether an org has a website of its own (where a truck's schedule usually is), from its links ({ kind, url }). */
export function hasOwnSite(links = []) {
  return links.some((l) => {
    if (l.kind === "email" || l.kind === "tickets") return false;
    try {
      return !NOT_OWN_SITE_RE.test(new URL(l.url).hostname);
    } catch {
      return false;
    }
  });
}

/**
 * What makes a lead worth searching besides its own track record: it runs or
 * hosts a market whose vendors we haven't found ("gaps"), it has many upcoming
 * events, it's well connected, or it's a vendor or organizer (makers' show
 * schedules lead to more markets). An event an admin flagged for its lineup
 * counts most. Food trucks rank higher, more so with a website (their
 * schedule), and so do venues that have hosted them, whose rotations name
 * more. Takes { kind, upcoming, partnerCount, marketGaps, flaggedGaps,
 * foodTruck, ownSite, truckPartners }.
 */
export function hubScore(lead) {
  const gaps = lead.marketGaps || 0;
  const trucks = lead.truckPartners || 0;
  return (
    (gaps ? 3 + Math.min(2, (gaps - 1) * 0.5) : 0) +
    (lead.flaggedGaps ? 4 : 0) +
    Math.log2(1 + (lead.upcoming || 0)) +
    0.5 * Math.log2(1 + (lead.partnerCount || 0)) +
    (lead.kind === "vendor" || lead.kind === "foodTruck" ? 1 : lead.kind === "organizer" ? 0.5 : 0) +
    (lead.foodTruck ? 1.5 + (lead.ownSite ? 1 : 0) : 0) +
    (trucks ? 1.5 + Math.min(1.5, (trucks - 1) * 0.5) : 0)
  );
}

/** A never-searched lead counts as this productive until it's searched. */
export const FRESH_LEAD = 2;

/** Expected yield of searching a lead: its productivity so far (or the fresh-lead allowance) plus its hub score. */
export function leadScore(lead) {
  const base = lead.discovery?.checkedAt ? Math.min(6, productivity(lead.discovery)) : FRESH_LEAD;
  return base + hubScore(lead);
}

/**
 * Orders leads by expected yield (leadScore), highest first; ties go to the
 * least recently searched, then the newest.
 */
export function compareLeads(a, b) {
  return (
    leadScore(b) - leadScore(a) ||
    ms(a.discovery?.checkedAt) - ms(b.discovery?.checkedAt) ||
    ms(b.createdAt) - ms(a.createdAt)
  );
}

/**
 * Upcoming events on a node whose vendors or acts are still to find:
 * markets and fairs (or events marked as having vendors) with fewer than
 * FULL_MARKET orgs known, counting its hidden vendorIds and the orgs found
 * via its venue and orgs (rosterIds); and any event an admin
 * flagged for its lineup (until the flag is cleared, however many orgs it
 * has). Takes graph events ({ title, orgIds, vendorIds?, rosterIds?, hasVendors?,
 * startsAt ms, lineupAt ms? });
 * returns [{ id, title, orgs, startsAt, flaggedAt? }], flagged first, one per
 * title so a three-day market counts once.
 */
export function marketGapsOf(events, now = Date.now()) {
  const seen = new Set();
  const gaps = [];
  const upcoming = events.filter((e) => e && (e.startsAt ?? 0) >= now - 864e5);
  upcoming.sort((a, b) => Boolean(b.lineupAt) - Boolean(a.lineupAt));
  for (const e of upcoming) {
    const flagged = Boolean(e.lineupAt);
    if (!flagged && !e.hasVendors && !MARKET_RE.test(e.title || "")) continue;
    const orgs = new Set([...(e.orgIds || []), ...(e.vendorIds || []), ...(e.rosterIds || [])]).size;
    const key = (e.title || "").trim().toLowerCase();
    if ((!flagged && orgs >= FULL_MARKET) || seen.has(key)) continue;
    seen.add(key);
    gaps.push({ id: e.id, title: e.title, orgs, startsAt: e.startsAt, ...(flagged ? { flaggedAt: e.lineupAt } : {}) });
  }
  return gaps;
}

/**
 * Whether an org passes list_orgs' filters. links are its link docs ({ kind }).
 * missing: a link kind it must not have; has: one it must have; query: words its name must contain.
 */
export function orgMatches(org, links = [], { kind, missing, has, query, foodTruck } = {}) {
  if (kind && org.kind !== kind) return false;
  if (foodTruck && !isFoodTruck({ type: "org", ...org })) return false;
  if (missing && links.some((l) => l.kind === missing)) return false;
  if (has && !links.some((l) => l.kind === has)) return false;
  if (query) {
    const name = String(org.name || "").toLowerCase();
    if (!String(query).toLowerCase().split(/\s+/).filter(Boolean).every((w) => name.includes(w))) return false;
  }
  return true;
}
