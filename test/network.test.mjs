import assert from "node:assert/strict";
import { test } from "node:test";
import { buildGraph, compareLeads, hubScore, marketGapsOf, partnersOf, productivity, restReason } from "../functions/src/lib/network.js";
import { toPublicEvent } from "../functions/src/lib/snapshot.js";

const day = 864e5;

test("events tie orgs to each other and to their venues; rejected events don't count", () => {
  const g = buildGraph([
    { id: "e1", status: "approved", venueId: "v1", orgIds: ["band", "pizza"] },
    { id: "e2", status: "pending", venueId: "v1", orgIds: ["band"] },
    { id: "e3", status: "rejected", venueId: "v2", orgIds: ["band", "ghost"] },
    { id: "e4", status: "approved", venueId: "v2", orgIds: ["pizza", "pizza"] },
  ]);
  assert.deepEqual(partnersOf(g, "org", "band"), [
    { type: "org", id: "v1", count: 2 },
    { type: "org", id: "pizza", count: 1 },
  ]);
  assert.deepEqual(
    partnersOf(g, "org", "v1").map((p) => p.id),
    ["band", "pizza"],
  );
  assert.equal(g.get("org:pizza").events.length, 2);
  assert.equal(g.has("org:ghost"), false);
  assert.deepEqual(partnersOf(g, "org", "nobody"), []);
});

test("an event's organizer is a partner of its venue and acts", () => {
  const g = buildGraph([{ id: "e1", status: "approved", venueId: "park", organizerId: "society", orgIds: ["guitarist"] }]);
  assert.deepEqual(
    partnersOf(g, "org", "society").map((p) => p.id).sort(),
    ["guitarist", "park"],
  );
});

test("leads rest after a search, a skip, a retire or out of area", () => {
  const now = Date.now();
  assert.equal(restReason({}, now), null);
  assert.equal(restReason({ checkedAt: new Date(now - 2 * day) }, now), "checked recently");
  assert.equal(restReason({ checkedAt: new Date(now - 8 * day) }, now), null);
  assert.equal(restReason({ skipUntil: new Date(now + day) }, now), "skipped");
  assert.equal(restReason({ skipUntil: new Date(now - day) }, now), null);
  assert.equal(restReason({ retired: true }, now), "retired");
  assert.equal(restReason({ outOfArea: true }, now), "out of area");
});

test("leads go by expected yield: markets short of vendors, then fresh and productive leads, then duds", () => {
  const old = new Date("2026-01-01");
  const leads = [
    { name: "dud", createdAt: old, discovery: { checkedAt: new Date("2026-11-01"), checks: 3, eventsFound: 0 } },
    { name: "comedian", kind: "performer", createdAt: new Date("2026-12-09"), upcoming: 1, partnerCount: 2 },
    { name: "market organizer", kind: "organizer", createdAt: old, upcoming: 3, partnerCount: 1, marketGaps: 1, discovery: { checkedAt: new Date("2026-11-01"), checks: 1 } },
    { name: "good", createdAt: old, discovery: { checkedAt: new Date("2026-11-20"), checks: 2, eventsFound: 6, partnersFound: 2 } },
    { name: "roster maker", kind: "vendor", createdAt: new Date("2026-12-10") },
    { name: "stale dud", createdAt: old, discovery: { checkedAt: new Date("2026-10-01"), checks: 1, eventsFound: 0 } },
  ];
  assert.deepEqual(
    leads.sort(compareLeads).map((l) => l.name),
    ["market organizer", "good", "comedian", "roster maker", "stale dud", "dud"],
  );
  assert.equal(productivity({ checks: 2, eventsFound: 6, partnersFound: 2 }), 4);
  assert.equal(productivity({}), 0);
  assert.ok(hubScore({ kind: "vendor" }) > hubScore({ kind: "performer" }));
});

test("market gaps: upcoming markets with few orgs, one per title", () => {
  const now = Date.parse("2026-12-10T12:00:00Z");
  const soon = now + 8 * 864e5;
  const gaps = marketGapsOf(
    [
      { id: "a", title: "Medford Armory Holiday Market", orgIds: ["lam"], startsAt: soon },
      { id: "b", title: "Medford Armory Holiday Market", orgIds: ["lam"], startsAt: soon + 864e5 },
      { id: "c", title: "Winter Makers Fair", orgIds: ["1", "2", "3", "4", "5", "6", "7", "8"], startsAt: soon },
      { id: "d", title: "Jazz Night", orgIds: [], startsAt: soon },
      { id: "e", title: "Fall Craft Fair", orgIds: [], startsAt: now - 30 * 864e5 },
      { id: "f", title: "Fourth Friday Art Walk", orgIds: [], startsAt: soon },
    ],
    now,
  );
  assert.deepEqual(
    gaps.map((g) => g.id),
    ["a", "f"],
  );
});

test("a market's hidden vendors are in the network: partners of the market and of each other", () => {
  const g = buildGraph([
    { id: "m1", status: "approved", venueId: "armory", orgIds: ["host"], vendorIds: ["a", "b"] },
    { id: "m2", status: "pending", venueId: "grange", orgIds: [], vendorIds: ["a"] },
  ]);
  assert.deepEqual(g.get("org:a").events, ["m1", "m2"]);
  assert.deepEqual(
    partnersOf(g, "org", "a").map((p) => p.id).sort(),
    ["armory", "b", "grange", "host"],
  );
  const now = Date.parse("2026-12-10T12:00:00Z");
  const vendorIds = ["1", "2", "3", "4", "5", "6", "7", "8"];
  assert.deepEqual(marketGapsOf([{ id: "m", title: "Holiday Market", orgIds: [], vendorIds, startsAt: now + 864e5 }], now), []);
});

test("market gaps count the vendors found via the event, and events marked as having vendors", () => {
  const now = Date.parse("2026-12-10T12:00:00Z");
  const soon = now + 8 * 864e5;
  const roster = ["1", "2", "3", "4", "5", "6", "7", "8"];
  const gaps = marketGapsOf(
    [
      { id: "full", title: "Holiday Market", orgIds: ["host"], rosterIds: roster, startsAt: soon },
      { id: "thin", title: "Winter Bazaar", orgIds: ["host"], rosterIds: roster.slice(0, 3), startsAt: soon },
      { id: "vend", title: "Solstice Night", orgIds: [], hasVendors: true, startsAt: soon },
      { id: "show", title: "Solstice Concert", orgIds: [], startsAt: soon },
    ],
    now,
  );
  assert.deepEqual(
    gaps.map((g) => [g.id, g.orgs]),
    [
      ["thin", 4],
      ["vend", 0],
    ],
  );
});

test("an event flagged for its lineup is a gap whatever its title or org count, and comes first", () => {
  const now = Date.parse("2026-12-10T12:00:00Z");
  const soon = now + 8 * 864e5;
  const gaps = marketGapsOf(
    [
      { id: "m", title: "Holiday Market", orgIds: [], startsAt: soon },
      { id: "j", title: "Jazz Night", orgIds: ["1", "2", "3", "4", "5", "6", "7", "8", "9"], startsAt: soon, lineupAt: now - 864e5 },
      { id: "old", title: "Blues Fest", orgIds: [], startsAt: now - 30 * 864e5, lineupAt: now - 40 * 864e5 },
    ],
    now,
  );
  assert.deepEqual(
    gaps.map((g) => [g.id, Boolean(g.flaggedAt)]),
    [
      ["j", true],
      ["m", false],
    ],
  );
  assert.ok(hubScore({ marketGaps: 2, flaggedGaps: 1 }) > hubScore({ marketGaps: 2 }));
});

test("flagging an event brings a recently searched lead back, until it's searched again", () => {
  const now = Date.now();
  const checkedAt = new Date(now - 2 * day);
  assert.equal(restReason({ checkedAt }, now, now - day), null);
  assert.equal(restReason({ checkedAt }, now, now - 3 * day), "checked recently");
  assert.equal(restReason({ checkedAt, skipUntil: new Date(now + day) }, now, now - day), "skipped");
  assert.equal(restReason({ retired: true }, now, now), "retired");
});

test("the page shows links for the first few non-vendor orgs only", () => {
  const linksById = new Map(
    ["org1", "org2", "org3", "org4", "v1", "v2"].map((k) => [k, { kind: "website", url: `https://${k}.example` }]),
  );
  const orgs = [
    { name: "Market", kind: "organizer", linkIds: ["org1"] },
    { name: "Vendor A", kind: "vendor", linkIds: ["v1"] },
    { name: "Band", kind: "performer", linkIds: ["org2"] },
    { name: "Vendor B", kind: "vendor", linkIds: ["v2"] },
    { name: "Band 2", kind: "performer", linkIds: ["org3"] },
    { name: "Band 3", kind: "performer", linkIds: ["org4"] },
  ];
  const e = toPublicEvent({ id: "e", title: "Market", startsAt: new Date("2026-12-12T18:00:00Z"), linkIds: [] }, { venue: null, orgs, linksById });
  assert.deepEqual(
    e.links.map((l) => l.url),
    ["https://org1.example", "https://org2.example", "https://org3.example"],
  );
  assert.equal(e.orgs.length, 6);
});

test("food trucks and the venues that host them rank higher", async () => {
  const { isFoodTruck, hasOwnSite } = await import("../functions/src/lib/network.js");
  assert.ok(isFoodTruck({ type: "org", kind: "vendor", name: "Big O' Spuds", description: "Grants Pass food truck, tacos" }));
  assert.ok(isFoodTruck({ type: "org", kind: "vendor", name: "Got Balls Meatball Truck" }));
  assert.ok(!isFoodTruck({ type: "org", kind: "performer", name: "Truck Stop Honeymoon" }));
  assert.ok(!isFoodTruck({ type: "org", kind: "vendor", name: "Wick and Balm", description: "candles" }));
  assert.ok(!isFoodTruck({ type: "venue", name: "Food Truck Pod" }));
  assert.ok(isFoodTruck({ type: "org", kind: "foodTruck", name: "Pacific Poke" }));
  assert.equal(hubScore({ kind: "foodTruck" }), hubScore({ kind: "vendor" }));
  assert.ok(hasOwnSite([{ kind: "website", url: "https://rollingsmokebbqcompany.com/" }]));
  assert.ok(!hasOwnSite([{ kind: "instagram", url: "https://www.instagram.com/x/" }, { kind: "facebook", url: "https://facebook.com/x" }]));
  assert.ok(!hasOwnSite([{ kind: "email", url: "mailto:a@b.com" }]));
  const truck = hubScore({ kind: "vendor", foodTruck: true });
  assert.ok(truck > hubScore({ kind: "vendor" }));
  assert.ok(hubScore({ kind: "vendor", foodTruck: true, ownSite: true }) > truck);
  assert.ok(hubScore({ truckPartners: 3 }) > hubScore({ truckPartners: 1 }));
  assert.ok(hubScore({ truckPartners: 1 }) > hubScore({}));
});

test("orgMatches filters by kind, missing or present link kinds, and name words", async () => {
  const { orgMatches } = await import("../functions/src/lib/network.js");
  const soap = { name: "Rogue Valley Soap", kind: "vendor" };
  const web = [{ kind: "website" }];
  assert.equal(orgMatches(soap, web, { kind: "vendor", missing: "instagram" }), true);
  assert.equal(orgMatches(soap, [...web, { kind: "instagram" }], { missing: "instagram" }), false);
  assert.equal(orgMatches(soap, web, { has: "website" }), true);
  assert.equal(orgMatches(soap, web, { kind: "performer" }), false);
  assert.equal(orgMatches(soap, web, { query: "valley soap" }), true);
  assert.equal(orgMatches(soap, web, { query: "candle" }), false);
  assert.equal(orgMatches(soap, web, { foodTruck: true }), false);
  assert.equal(orgMatches({ name: "Poppy's", kind: "vendor", description: "breakfast food truck" }, [], { kind: "vendor", foodTruck: true }), true);
  assert.equal(orgMatches({ name: "Pacific Poke", kind: "foodTruck" }, [], { foodTruck: true }), true);
});
