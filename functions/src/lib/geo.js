// Venue coordinates for the map view: what to ask the geocoder and how to read
// its answer. The parts that don't touch the network.

/** The coverage area, with some room: Josephine and Jackson counties. */
export const BBOX = { south: 41.85, west: -124.2, north: 42.95, east: -122.3 };

const inBox = (lat, lng) => lat >= BBOX.south && lat <= BBOX.north && lng >= BBOX.west && lng <= BBOX.east;

const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
const withState = (s) => (/\b(OR|Oregon)\b/i.test(s) ? s : `${s}, OR`);
const isStreet = (address) => /^\d+\s+\S/.test(address);

/**
 * What to look a venue up by: its street address, or its name and town when
 * the address is only a town, or its name alone. "" if there's nothing to go on.
 * This first query also keys the stored result, so a new address looks again.
 */
export function geoQuery(venue) {
  const name = clean(venue?.name);
  const address = clean(venue?.address);
  if (isStreet(address)) return withState(address);
  if (address) return withState(`${name}, ${address}`.replace(/^, /, ""));
  return name ? withState(name) : "";
}

/** Bumped when the fallbacks change, so earlier misses are tried again at once. */
export const GEO_VERSION = 4;

/** "5 N Main St #2" → "5 N Main St"; drops suite, unit and apartment numbers. */
export function stripUnit(address) {
  return clean(String(address || "").replace(/,?\s*(?:#\s*[\w-]+|\b(?:suite|ste|unit|apt)\b\.?\s*#?\s*[\w-]+)\b/gi, ""));
}

/**
 * The town a venue gives, to check a match by name alone against: "Grants
 * Pass, OR" from "330 Kubli Rd, Grants Pass, OR 97527" or from "Downtown,
 * Grants Pass, OR". "" if the address names no town.
 */
export function townOf(venue) {
  const address = clean(venue?.address);
  const parts = address.split(",").map((p) => clean(p.replace(/\b\d{5}(?:-\d{4})?\b/, "").replace(/\b(OR|Oregon)\b/i, "")));
  const towns = parts.slice(isStreet(address) ? 1 : 0).filter((p) => p && !/^downtown$/i.test(p) && !/\d/.test(p) && !/&/.test(p));
  const town = clean((towns.at(-1) || "").replace(/^downtown\s+/i, ""));
  return town ? `${town}, OR` : "";
}

/** Kilometres between two points, near enough at this scale. */
export function kmBetween(a, b) {
  const dy = (a.lat - b.lat) * 111.2;
  const dx = (a.lng - b.lng) * 111.2 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dx, dy);
}

/** How far from its town a venue found by name alone may be. */
export const NEAR_TOWN_KM = 25;

/**
 * Every query to try, in order, for a venue the first one misses. The geocoder
 * is fussy: a unit number or a ZIP code can sink a good street address, and a
 * business is often filed under a town other than the one it gives. A street
 * address OpenStreetMap has no house numbers for (most rural roads) goes to the
 * US Census geocoder (`census`), which knows each road's number ranges. The
 * venue's name alone comes last, and only counts if it finds one place
 * (`unique`) near the town the venue gives (see townOf).
 */
export function geoQueries(venue) {
  const name = clean(venue?.name);
  const address = clean(venue?.address);
  const out = [];
  const add = (q, unique = false, census = false) => {
    if (q && !out.some((o) => o.q === q && Boolean(o.census) === census)) out.push(census ? { q, unique, census } : { q, unique });
  };
  add(geoQuery(venue));
  if (isStreet(address)) {
    const street = withState(stripUnit(address));
    add(street);
    add(street.replace(/\s+\d{5}(?:-\d{4})?(?=$|,)/g, ""));
    add(street, false, true);
  }
  if (name) add(name, true);
  return out;
}

/** Nominatim search URL for a query, kept inside the coverage area. */
export function nominatimUrl(query, limit = 1) {
  const u = new URL("https://nominatim.openstreetmap.org/search");
  u.searchParams.set("q", query);
  u.searchParams.set("format", "jsonv2");
  u.searchParams.set("limit", String(limit));
  u.searchParams.set("countrycodes", "us");
  u.searchParams.set("viewbox", `${BBOX.west},${BBOX.north},${BBOX.east},${BBOX.south}`);
  u.searchParams.set("bounded", "1");
  return u.href;
}

/** US Census geocoder URL for a street address. Free, no key, US addresses only. */
export function censusUrl(address) {
  const u = new URL("https://geocoding.geo.census.gov/geocoder/locations/onelineaddress");
  u.searchParams.set("address", address);
  u.searchParams.set("benchmark", "Public_AR_Current");
  u.searchParams.set("format", "json");
  return u.href;
}

/** The Census geocoder's best match inside the coverage area as { lat, lng }; null if none. */
export function readCensus(json) {
  const matches = json?.result?.addressMatches;
  return readNominatim((Array.isArray(matches) ? matches : []).map((m) => ({ lat: m?.coordinates?.y, lon: m?.coordinates?.x })));
}

/**
 * The first result inside the coverage area as { lat, lng }, rounded to about
 * a metre; null if none. With `unique`, null too when the results inside the
 * area are more than about half a kilometre apart: a name that fits several
 * places says nothing about which one.
 */
export function readNominatim(results, { unique = false } = {}) {
  const found = [];
  for (const r of Array.isArray(results) ? results : []) {
    const lat = Number(r.lat);
    const lng = Number(r.lon);
    if (Number.isFinite(lat) && Number.isFinite(lng) && inBox(lat, lng)) found.push({ lat: Math.round(lat * 1e5) / 1e5, lng: Math.round(lng * 1e5) / 1e5 });
  }
  if (!found.length) return null;
  if (unique && found.some((p) => Math.abs(p.lat - found[0].lat) > 0.005 || Math.abs(p.lng - found[0].lng) > 0.006)) return null;
  return found[0];
}

const RETRY_MISS_MS = 30 * 864e5;

/** True if a venue has no coordinates for its current name and address yet. */
export function needsGeocode(venue, now = Date.now()) {
  const q = geoQuery(venue);
  if (!q) return false;
  const g = venue.geo;
  if (!g || g.query !== q) return true;
  if (g.manual || typeof g.lat === "number") return false;
  if (g.v !== GEO_VERSION) return true;
  const at = g.at?.toMillis ? g.at.toMillis() : Date.parse(g.at || 0) || 0;
  return now - at > RETRY_MISS_MS;
}

/** A venue's coordinates for the page, or null. Manual ones win, whatever the address says. */
export function venueCoords(venue) {
  const g = venue?.geo;
  if (!g || typeof g.lat !== "number" || typeof g.lng !== "number") return null;
  if (!g.manual && g.query !== geoQuery(venue)) return null;
  return { lat: g.lat, lng: g.lng };
}
