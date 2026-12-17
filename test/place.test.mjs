import assert from "node:assert/strict";
import { test } from "node:test";
import { dedupeKeyOf, eventOrgIds, hasRetiredOrg, listedOrgIds, mergeDiscovery, pairVenues, pickOrganizer, placeKind, planMigration } from "../functions/src/lib/place.js";
import { sameBusinessName } from "../functions/src/lib/text.js";
import { ORG_KINDS, normalizeEventInput } from "../functions/src/lib/validate.js";

test("a venue and the org that runs it are one business by name", () => {
  assert.ok(sameBusinessName("Rellik Winery", "Rellik Winery"));
  assert.ok(sameBusinessName("StoneRiver Vineyards", "Stone River Winery"));
  assert.ok(sameBusinessName("Caldera Brewing Company", "Caldera Brewing Co."));
  assert.ok(!sameBusinessName("Rellik Winery", "Rellik Brewing"));
  assert.ok(!sameBusinessName("Local 31 Pub", "Liquid Lounge"));
});

test("venue and organizer are org kinds; an event can name its organizer", () => {
  assert.ok(ORG_KINDS.includes("venue"));
  assert.ok(ORG_KINDS.includes("organizer"));
  const { value } = normalizeEventInput({
    title: "Guitar night",
    startsAt: "2026-12-12T19:00",
    venue: { name: "Grange Hall" },
    organizer: "Rogue Valley Guitar Society",
    orgs: [{ name: "Rellik Winery", kind: "venue" }],
  });
  assert.equal(value.organizer.name, "Rogue Valley Guitar Society");
  assert.equal(value.orgs[0].kind, "venue");
  assert.equal(normalizeEventInput({ title: "x", startsAt: "2026-12-12", venue: { name: "y" } }).value.organizer, null);
});

test("an event's orgs: every role, and the listed ones without the venue", () => {
  const e = { venueId: "hall", organizerId: "society", orgIds: ["band", "hall"], vendorIds: ["pie"] };
  assert.deepEqual(eventOrgIds(e), ["hall", "society", "band", "pie"]);
  assert.deepEqual(listedOrgIds(e), ["society", "band"]);
  assert.equal(dedupeKeyOf("hall", new Date("2026-12-13T03:00:00Z"), false), "hall|2026-12-12|19:00");
});

test("a place is a venue unless it's something more specific; the only organizer is the organizer", () => {
  assert.equal(placeKind("organizer"), "venue");
  assert.equal(placeKind(undefined), "venue");
  assert.equal(placeKind("vendor"), "vendor");
  const kinds = { a: "organizer", b: "performer", c: "organizer" };
  assert.equal(pickOrganizer(["a", "b"], (id) => kinds[id]), "a");
  assert.equal(pickOrganizer(["a", "b", "c"], (id) => kinds[id]), null);
  assert.equal(pickOrganizer(["b"], (id) => kinds[id]), null);
});

const venues = [
  { id: "vRellik", name: "Rellik Winery", linkIds: [] },
  { id: "vSalon", name: "Lovely Hair Lounge", linkIds: ["lSalon"] },
  { id: "vFair", name: "County Fairgrounds", linkIds: [] },
  { id: "vAlibi", name: "The Alibi", linkIds: [] },
];
const orgs = [
  { id: "oRellik", name: "Rellik Winery", kind: "venue" },
  { id: "oSalon", name: "Lovely Hair Lounge Studio", kind: "organizer", linkIds: ["lSalon"] },
  { id: "band", name: "Neil Mangicaro", kind: "performer" },
  { id: "alibi", name: "Alibi", kind: "performer" },
  { id: "society", name: "Guitar Society", kind: "organizer" },
  { id: "shop", name: "Pie Shop", kind: "organizer", address: "1 Main St, Talent" },
];

test("each venue pairs with the org that's its business: by name or link, never a band by name", () => {
  const pairs = pairVenues(venues, orgs);
  const of = Object.fromEntries(pairs.map((p) => [p.venue.id, p.org?.id ?? null]));
  assert.deepEqual(of, { vRellik: "oRellik", vSalon: "oSalon", vFair: null, vAlibi: null });
  assert.equal(pairs.find((p) => p.venue.id === "vSalon").why, "a shared link");
});

test("an organizer that only shares a link with a venue runs it, it isn't it", () => {
  const places = [
    { id: "vLib", name: "Ashland Library", linkIds: ["jcls"] },
    { id: "vArmory", name: "Historic Ashland Armory", linkIds: ["armory"] },
    { id: "vCoop", name: "Ashland Food Co-op Classroom", linkIds: ["coop"] },
    { id: "vCafe", name: "La Baguette", linkIds: ["cafe"] },
  ];
  const runners = [
    { id: "oLib", name: "Jackson County Library Services", kind: "organizer", linkIds: ["jcls"] },
    { id: "oArmory", name: "Live at the Armory", kind: "organizer", linkIds: ["armory"] },
    { id: "oCoop", name: "Ashland Food Co-op", kind: "organizer", linkIds: ["coop"] },
    { id: "oCafe", name: "La Baguette Music Cafe", kind: "venue", linkIds: ["cafe"] },
  ];
  const of = Object.fromEntries(pairVenues(places, runners).map((p) => [p.venue.id, p.org?.id ?? null]));
  assert.deepEqual(of, { vLib: null, vArmory: null, vCoop: "oCoop", vCafe: "oCafe" });
});

test("one org takes one venue: the best match wins", () => {
  const twins = [
    { id: "v1", name: "Rellik Winery", linkIds: [] },
    { id: "v2", name: "Rellik Winery", linkIds: ["site"] },
  ];
  const pairs = pairVenues(twins, [{ id: "o", name: "Rellik Winery", kind: "venue", linkIds: ["site"] }]);
  assert.deepEqual(
    pairs.map((p) => p.org?.id ?? null),
    [null, "o"],
  );
});

test("the migration moves events onto orgs and finds their organizers", () => {
  const events = [
    { id: "e1", status: "approved", venueId: "vRellik", orgIds: ["oRellik", "band"], startsAt: new Date("2026-12-13T03:00:00Z"), dedupeKey: "vRellik|2026-12-12|19:00" },
    { id: "e2", status: "approved", venueId: "vFair", orgIds: ["society", "band"], startsAt: new Date("2026-12-13T03:00:00Z"), dedupeKey: "vFair|2026-12-12|19:00" },
    { id: "e3", status: "approved", venueId: null, placeOrgId: "shop", orgIds: [], startsAt: new Date("2026-12-13T03:00:00Z"), dedupeKey: "org-shop|2026-12-12|19:00" },
    { id: "e4", status: "approved", venueId: "vFair", organizerId: null, orgIds: ["band"], startsAt: new Date("2026-12-13T03:00:00Z"), dedupeKey: "vFair|2026-12-12|19:00" },
  ];
  const plan = planMigration({ venues, orgs, events });
  assert.deepEqual(
    plan.newOrgs.map((v) => v.id),
    ["vFair", "vAlibi"],
  );
  const patch = Object.fromEntries(plan.events.map((e) => [e.id, e.patch]));
  assert.deepEqual(patch.e1, { venueId: "oRellik", organizerId: null, orgIds: ["band"], dedupeKey: "oRellik|2026-12-12|19:00" });
  assert.deepEqual(patch.e2, { organizerId: "society", orgIds: ["band"] });
  assert.deepEqual(patch.e3, { venueId: "shop", placeOrgId: null, organizerId: null, dedupeKey: "shop|2026-12-12|19:00" });
  assert.equal(patch.e4, undefined);
  const kinds = Object.fromEntries(plan.kinds.map((k) => [k.id, k.to]));
  assert.deepEqual(kinds, { oSalon: "venue", shop: "venue" });
});

test("a moved event plans no change the second time", () => {
  const events = [{ id: "e1", status: "approved", venueId: "oRellik", organizerId: null, orgIds: ["band"], startsAt: new Date("2026-12-13T03:00:00Z"), dedupeKey: "oRellik|2026-12-12|19:00" }];
  assert.deepEqual(planMigration({ venues: [], orgs, events }).events, []);
});

test("discovery stats merge to the larger count and the later time", () => {
  const a = { checks: 2, eventsFound: 5, checkedAt: new Date("2026-11-01") };
  const b = { checks: 3, eventsFound: 1, checkedAt: new Date("2026-12-01"), retired: true };
  assert.deepEqual(mergeDiscovery(a, b), { checks: 3, eventsFound: 5, checkedAt: b.checkedAt, retired: true });
  assert.equal(mergeDiscovery(null, null), null);
});

test("events with a retired venue, organizer or org stay off the site; vendors don't count", () => {
  const orgs = new Map([
    ["v", { id: "v" }],
    ["gone", { id: "gone", discovery: { retired: true } }],
  ]);
  assert.equal(hasRetiredOrg({ venueId: "v" }, orgs), false);
  assert.equal(hasRetiredOrg({ venueId: "gone" }, orgs), true);
  assert.equal(hasRetiredOrg({ venueId: "v", organizerId: "gone" }, orgs), true);
  assert.equal(hasRetiredOrg({ venueId: "v", orgIds: ["gone"] }, orgs), true);
  assert.equal(hasRetiredOrg({ venueId: "v", vendorIds: ["gone"] }, orgs), false);
});
