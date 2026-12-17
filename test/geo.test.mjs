import assert from "node:assert/strict";
import { test } from "node:test";
import { GEO_VERSION, geoQueries, geoQuery, kmBetween, readCensus, needsGeocode, nominatimUrl, readNominatim, stripUnit, townOf, venueCoords } from "../functions/src/lib/geo.js";
import { geocodeVenues } from "../functions/src/geo.js";
import { diffSnapshots, toPublicEvent } from "../functions/src/lib/snapshot.js";

test("venues are looked up by street address, else name and town, else name", () => {
  assert.equal(geoQuery({ name: "Liquid Lounge", address: "370 E Main St, Ashland, OR" }), "370 E Main St, Ashland, OR");
  assert.equal(geoQuery({ name: "Hall", address: "12 Main St, Medford" }), "12 Main St, Medford, OR");
  assert.equal(geoQuery({ name: "Apple Outlaw", address: "Applegate" }), "Apple Outlaw, Applegate, OR");
  assert.equal(geoQuery({ name: "Apple  Outlaw", address: "" }), "Apple Outlaw, OR");
  assert.equal(geoQuery({ name: "", address: "" }), "");
});

test("the geocoder is asked inside the coverage area", () => {
  const u = new URL(nominatimUrl("370 E Main St, Ashland, OR"));
  assert.equal(u.searchParams.get("bounded"), "1");
  assert.equal(u.searchParams.get("viewbox"), "-124.2,42.95,-122.3,41.85");
});

test("results outside the area are ignored", () => {
  assert.deepEqual(readNominatim([{ lat: "45.52", lon: "-122.68" }, { lat: "42.1947623", lon: "-122.7106087" }]), { lat: 42.19476, lng: -122.71061 });
  assert.equal(readNominatim([]), null);
  assert.equal(readNominatim({ error: "x" }), null);
});

test("a venue is geocoded again when its address changes, and misses are retried after a month", () => {
  const v = { name: "Hall", address: "12 Main St, Medford, OR" };
  assert.equal(needsGeocode(v), true);
  const placed = { ...v, geo: { lat: 42.3, lng: -122.8, query: "12 Main St, Medford, OR", at: new Date().toISOString() } };
  assert.equal(needsGeocode(placed), false);
  assert.deepEqual(venueCoords(placed), { lat: 42.3, lng: -122.8 });
  const moved = { ...placed, address: "9 Oak St, Ashland, OR" };
  assert.equal(needsGeocode(moved), true);
  assert.equal(venueCoords(moved), null);
  assert.deepEqual(venueCoords({ ...moved, geo: { ...moved.geo, manual: true } }), { lat: 42.3, lng: -122.8 });
  const now = Date.now();
  const miss = { ...v, geo: { miss: true, query: "12 Main St, Medford, OR", v: GEO_VERSION, at: new Date(now - 864e5).toISOString() } };
  assert.equal(needsGeocode(miss, now), false);
  assert.equal(needsGeocode(miss, now + 31 * 864e5), true);
  // A miss from before the current fallbacks is tried again at once; a hit is kept.
  assert.equal(needsGeocode({ ...miss, geo: { ...miss.geo, v: undefined } }, now), true);
  assert.equal(needsGeocode({ ...placed, geo: { ...placed.geo, v: undefined } }, now), false);
});

test("unit numbers come off a street address, and nothing else does", () => {
  assert.equal(stripUnit("5 N Main St #2, Ashland, OR 97520"), "5 N Main St, Ashland, OR 97520");
  assert.equal(stripUnit("125 S Central Ave, Suite 110, Medford, OR 97501"), "125 S Central Ave, Medford, OR 97501");
  assert.equal(stripUnit("4779 Airway Dr Ste 106, Medford, OR 97504"), "4779 Airway Dr, Medford, OR 97504");
  assert.equal(stripUnit("1390 Biddle Rd, Unit 101, Medford, OR"), "1390 Biddle Rd, Medford, OR");
  assert.equal(stripUnit("12 Steel St, Medford, OR"), "12 Steel St, Medford, OR");
  assert.equal(stripUnit("40 Unity Way, Ashland"), "40 Unity Way, Ashland");
});

test("a missed venue is tried without its unit, then without its ZIP, then by name alone", () => {
  assert.deepEqual(geoQueries({ name: "Astral Games", address: "125 S Central Ave, Suite 110, Medford, OR 97501" }), [
    { q: "125 S Central Ave, Suite 110, Medford, OR 97501", unique: false },
    { q: "125 S Central Ave, Medford, OR 97501", unique: false },
    { q: "125 S Central Ave, Medford, OR", unique: false },
    { q: "125 S Central Ave, Medford, OR 97501", unique: false, census: true },
    { q: "Astral Games", unique: true },
  ]);
  assert.deepEqual(geoQueries({ name: "Rellik Winery", address: "Jacksonville, OR" }), [
    { q: "Rellik Winery, Jacksonville, OR", unique: false },
    { q: "Rellik Winery", unique: true },
  ]);
  assert.deepEqual(geoQueries({ name: "", address: "" }), []);
});

test("a name alone only counts when it finds one place", () => {
  const near = [{ lat: "42.3303", lon: "-122.9605" }, { lat: "42.3304", lon: "-122.9606" }];
  assert.deepEqual(readNominatim(near, { unique: true }), { lat: 42.3303, lng: -122.9605 });
  const apart = [{ lat: "42.33", lon: "-122.96" }, { lat: "42.19", lon: "-122.71" }];
  assert.equal(readNominatim(apart, { unique: true }), null);
  assert.deepEqual(readNominatim(apart), { lat: 42.33, lng: -122.96 });
});

test("geocoding walks the fallbacks until one hits, and saves which one", async () => {
  const asked = [];
  const fetchImpl = async (url) => {
    const q = new URL(url).searchParams.get("q");
    asked.push(q);
    const hit = q === "5 N Main St, Ashland, OR 97520";
    return { ok: true, status: 200, json: async () => (hit ? [{ lat: "42.19686", lon: "-122.71568" }] : []) };
  };
  const saved = [];
  const collectionOf = () => ({ doc: (id) => ({ update: async (data) => saved.push({ id, ...data }) }) });
  const v = { id: "wr", name: "White Rabbit", address: "5 N Main St #2, Ashland, OR 97520" };
  const report = await geocodeVenues([v], { fetchImpl, collectionOf, gapMs: 0 });
  assert.deepEqual(report, { placed: ["White Rabbit"], missed: [], left: 0, lookups: 2, stopped: "" });
  assert.deepEqual(asked, ["5 N Main St #2, Ashland, OR 97520", "5 N Main St, Ashland, OR 97520"]);
  assert.equal(saved[0].geo.lat, 42.19686);
  assert.equal(saved[0].geo.via, "5 N Main St, Ashland, OR 97520");
  assert.deepEqual(venueCoords(v), { lat: 42.19686, lng: -122.71568 });
});

test("public events carry their venue's coordinates, which don't count as a change", () => {
  const stored = { id: "e1", title: "Show", startsAt: new Date("2026-12-18T03:00:00Z") };
  const geo = { lat: 42.3, lng: -122.8, query: "12 Main St, Medford, OR" };
  const e = toPublicEvent(stored, { venue: { name: "Hall", address: "12 Main St, Medford, OR", geo } });
  assert.deepEqual(e.venue, { name: "Hall", address: "12 Main St, Medford, OR", lat: 42.3, lng: -122.8 });
  const before = toPublicEvent(stored, { venue: { name: "Hall", address: "12 Main St, Medford, OR" } });
  assert.deepEqual(diffSnapshots({ events: [e] }, { events: [before] }).updated, []);
});

test("a venue's town is read from its address", () => {
  assert.equal(townOf({ address: "330 Kubli Rd, Grants Pass, OR 97527" }), "Grants Pass, OR");
  assert.equal(townOf({ address: "125 S Central Ave, Suite 110, Medford, OR 97501" }), "Medford, OR");
  assert.equal(townOf({ address: "Jacksonville, OR" }), "Jacksonville, OR");
  assert.equal(townOf({ address: "Downtown, Medford, OR" }), "Medford, OR");
  assert.equal(townOf({ address: "Downtown Grants Pass, OR" }), "Grants Pass, OR");
  assert.equal(townOf({ address: "California St & N 3rd St, Jacksonville, OR 97530" }), "Jacksonville, OR");
  assert.equal(townOf({ address: "" }), "");
  assert.ok(Math.abs(kmBetween({ lat: 42.4393, lng: -123.3272 }, { lat: 42.3265, lng: -122.8756 }) - 39) < 2); // Grants Pass to Medford
});

test("a match by name alone far from the venue's town is thrown away", async () => {
  const places = {
    "River Station": [{ lat: "41.93002", lon: "-124.148" }], // a namesake on the coast
    "Rogue River, OR": [{ lat: "42.4357", lon: "-123.1720" }],
    "Rellik Winery": [{ lat: "42.33031", lon: "-122.96048" }],
    "Jacksonville, OR": [{ lat: "42.3137", lon: "-122.9670" }],
  };
  const asked = [];
  const fetchImpl = async (url) => {
    const q = new URL(url).searchParams.get("q");
    asked.push(q);
    return { ok: true, status: 200, json: async () => places[q] || [] };
  };
  const collectionOf = () => ({ doc: () => ({ update: async () => {} }) });
  const far = { id: "rs", name: "River Station", address: "Rogue River, OR" };
  const near = { id: "rw", name: "Rellik Winery", address: "Jacksonville, OR" };
  await geocodeVenues([far, near], { fetchImpl, collectionOf, gapMs: 0 });
  assert.equal(far.geo.miss, true);
  assert.equal(near.geo.via, "Rellik Winery");
  assert.deepEqual(venueCoords(near), { lat: 42.33031, lng: -122.96048 });
});

test("when the geocoder errs it stops, and saves no venue as missing", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return calls === 1 ? { ok: true, status: 200, json: async () => [] } : { ok: false, status: 403, json: async () => ({}) };
  };
  const saved = [];
  const collectionOf = () => ({ doc: (id) => ({ update: async (data) => saved.push(id) }) });
  const venues = [
    { id: "a", name: "Hall A", address: "12 Main St #3, Medford, OR" },
    { id: "b", name: "Hall B", address: "14 Main St, Medford, OR" },
  ];
  const report = await geocodeVenues(venues, { fetchImpl, collectionOf, gapMs: 0 });
  assert.equal(report.stopped, "the geocoder answered HTTP 403");
  assert.equal(report.left, 2);
  assert.deepEqual(saved, []);
  assert.equal(needsGeocode(venues[0]), true);
});

test("a rural street address goes to the Census geocoder when OpenStreetMap can't place it", async () => {
  assert.deepEqual(readCensus({ result: { addressMatches: [{ coordinates: { x: -122.83467, y: 42.26005 } }] } }), { lat: 42.26005, lng: -122.83467 });
  assert.equal(readCensus({ result: { addressMatches: [] } }), null);
  const asked = [];
  const fetchImpl = async (url) => {
    const u = new URL(url);
    asked.push(u.host);
    const census = u.host === "geocoding.geo.census.gov";
    return { ok: true, status: 200, json: async () => (census ? { result: { addressMatches: [{ coordinates: { x: -122.83467, y: 42.26005 } }] } } : []) };
  };
  const collectionOf = () => ({ doc: () => ({ update: async () => {} }) });
  const v = { id: "sr", name: "StoneRiver Vineyards", address: "2178 Pioneer Rd, Talent, OR 97540" };
  await geocodeVenues([v], { fetchImpl, collectionOf, gapMs: 0 });
  assert.deepEqual(asked, ["nominatim.openstreetmap.org", "nominatim.openstreetmap.org", "geocoding.geo.census.gov"]);
  assert.equal(v.geo.via, "2178 Pioneer Rd, Talent, OR 97540 (Census)");
  assert.deepEqual(venueCoords(v), { lat: 42.26005, lng: -122.83467 });
});
