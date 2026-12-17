// Looks up venue coordinates for the map view with OpenStreetMap's Nominatim
// geocoder, and the US Census geocoder for street addresses Nominatim can't
// place, once per address, and keeps them on the venue's org as `geo`.
// Nominatim allows one request a second and asks for an identifying User-Agent.

import { Timestamp, col } from "./db.js";
import { GEO_VERSION, NEAR_TOWN_KM, censusUrl, geoQueries, geoQuery, kmBetween, needsGeocode, nominatimUrl, readCensus, readNominatim, townOf } from "./lib/geo.js";

const UA = "RogueToday/1.0 (https://roguetoday.events)";
const GAP_MS = 1100;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Geocodes the venues that need it, one request a second, until the time
 * budget runs out (the rest wait for the next build). Give venues in the order
 * they matter, soonest events first. Tries each venue's queries in turn until
 * one finds it. Updates each venue in place and in Firestore. Only a clean
 * "nothing found" counts as a miss: if the geocoder errs, refuses or is slow,
 * it stops there and the venue waits for the next build.
 *
 * Never throws. Returns what happened, for the build record: venues placed,
 * missed and left untried, how many lookups that took, and why it stopped
 * early ("" if it didn't).
 */
export async function geocodeVenues(venues, { budgetMs = 60_000, fetchImpl = fetch, collectionOf = () => col.orgs(), gapMs = GAP_MS } = {}) {
  const stopAt = Date.now() + budgetMs;
  const report = { placed: [], missed: [], left: 0, lookups: 0, stopped: "" };
  // One lookup: coordinates, null for none, or { stop } to end the run here.
  async function ask({ q, unique, census }) {
    if (Date.now() + (report.lookups ? gapMs : 0) > stopAt) return { stop: "out of time" };
    if (report.lookups) await sleep(gapMs);
    report.lookups++;
    try {
      const url = census ? censusUrl(q) : nominatimUrl(q, unique ? 5 : 1);
      const res = await fetchImpl(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(census ? 15000 : 8000) });
      if (!res.ok) {
        console.warn("geocode failed", res.status, q);
        return { stop: `the geocoder answered HTTP ${res.status}` };
      }
      const body = await res.json();
      return census ? readCensus(body) : readNominatim(body, { unique });
    } catch (err) {
      console.warn("geocode failed", q, err.message);
      return { stop: `the geocoder didn't answer (${err.name === "TimeoutError" ? "timed out" : err.message})` };
    }
  }
  // Towns looked up this run, for checking matches by name alone.
  const towns = new Map();
  async function townAt(town) {
    if (!towns.has(town)) {
      const got = await ask({ q: town, unique: false });
      if (got?.stop) return got;
      towns.set(town, got);
    }
    return towns.get(town);
  }
  const todo = venues.filter((v) => v?.id && needsGeocode(v));
  for (const [i, v] of todo.entries()) {
    let coords = null;
    let via = "";
    for (const one of geoQueries(v)) {
      let got = await ask(one);
      if (got && one.unique && !got.stop && townOf(v)) {
        // A name alone can find a namesake across the county: keep it only near the venue's own town.
        const town = await townAt(townOf(v));
        if (town?.stop) got = town;
        else if (!town || kmBetween(got, town) > NEAR_TOWN_KM) got = null;
      }
      if (got?.stop) {
        // Half-tried: leave this venue and the rest for the next build.
        report.stopped = got.stop;
        report.left = todo.length - i;
        return report;
      }
      if (got) {
        coords = got;
        via = one.census ? `${one.q} (Census)` : one.q;
        break;
      }
    }
    (coords ? report.placed : report.missed).push(v.name);
    v.geo = { ...(coords ? { ...coords, via } : { miss: true }), query: geoQuery(v), v: GEO_VERSION, at: Timestamp.now() };
    await collectionOf(v).doc(v.id).update({ geo: v.geo }).catch((err) => console.warn("geocode save failed", v.id, err.message));
  }
  return report;
}
