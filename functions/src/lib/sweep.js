// Settling a server scan of a lead (see ../sweep.js) without an AI: which
// dated events can go straight into the review queue, which finds need an AI
// to judge, and when a lead turned up nothing. Pure functions.

import { mentionsWhen } from "./scan.js";
import { addressKey, nameKey, sameAddress, similarTitles, similarVenueNames, slugify } from "./text.js";

/** How far ahead the sweep keeps events, in days. */
export const SWEEP_DAYS = 60;
/** Queued date lines and posts per lead: enough to judge, few enough to read quickly. */
export const MAX_LINES = 12;
export const MAX_POSTS = 8;

/** An org that's a place: filed as a venue, or with an address. */
export const isPlace = (o) => o?.kind === "venue" || Boolean(o?.address);

const clip = (s, n) => {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** A scanned location ("The Barn, 1 Main St, Talent") as a name and an address; null if empty. */
export function splitLocation(text) {
  const parts = String(text || "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return null;
  if (/^\d/.test(parts[0])) return { name: "", address: parts.join(", ") };
  return { name: parts[0], address: parts.slice(1).join(", ") };
}

const sameName = (a, b) => Boolean(a && b) && (nameKey(a) === nameKey(b) || similarVenueNames(a, b));
const conflicting = (a, b) => Boolean(addressKey(a) && addressKey(b)) && !sameAddress(a, b);

/**
 * True if a scanned event's location is the lead's own place: no location
 * at all, its street address, its name, or just its town.
 */
export function atLead(lead, location) {
  const loc = splitLocation(location);
  if (!loc) return true;
  if (loc.address && lead.address && sameAddress(loc.address, lead.address)) return true;
  if (loc.name && sameName(loc.name, lead.name) && !conflicting(loc.address, lead.address)) return true;
  const core = nameKey(lead.name);
  if (core.length >= 5 && slugify(location).includes(core)) return true;
  // Only a town (and state), the lead's own.
  const town = addressKey(lead.address)?.town;
  return Boolean(town && !addressKey(loc.address) && nameKey(loc.name) === town);
}

/**
 * The one known place ({ id, name, address, kind }) a scanned location means,
 * by street address, else by name with no conflicting address; null when
 * none or more than one fits.
 */
export function matchPlace(places, location) {
  const loc = splitLocation(location);
  if (!loc) return null;
  if (addressKey(loc.address)) {
    const byAddress = places.filter((p) => sameAddress(loc.address, p.address));
    if (byAddress.length === 1) return byAddress[0];
    if (byAddress.length > 1) {
      const named = byAddress.filter((p) => sameName(loc.name, p.name));
      return named.length === 1 ? named[0] : null;
    }
  }
  if (!loc.name) return null;
  const byName = places.filter((p) => p.kind !== "performer" && sameName(loc.name, p.name) && !conflicting(loc.address, p.address));
  return byName.length === 1 ? byName[0] : null;
}

/**
 * What a scan read that we can use, without what we already have (`known`,
 * [{ date, title }]):
 * - events: dated events in [from, to] that don't repeat.
 * - repeating: events with a recurrence rule, unless a known event has the title.
 * - lines: date lines from its pages, only when it has no structured events
 *   (its calendar then says it all), and none naming a known event.
 * - posts: recent captions that mention a date or day, none naming an event.
 */
export function splitScan(scan, { known = [], from, to }) {
  const dated = scan.events || [];
  const isKnown = (e) => known.some((k) => k.date === e.startsAt.slice(0, 10) && similarTitles(k.title, e.title));
  const knownTitle = (e) => known.some((k) => similarTitles(k.title, e.title));
  const events = [];
  const repeating = [];
  for (const e of dated) {
    if (e.repeats) {
      if (!knownTitle(e)) repeating.push(e);
      continue;
    }
    const day = e.startsAt.slice(0, 10);
    if (day >= from && day <= to && !isKnown(e)) events.push(e);
  }
  const titles = [...known.map((k) => k.title), ...dated.map((e) => e.title)].map((t) => slugify(t)).filter((t) => t.length >= 6);
  const named = (text) => {
    const s = slugify(text);
    return titles.some((t) => s.includes(t));
  };
  const lines = dated.length
    ? []
    : Object.values(scan.snippets || {})
        .flat()
        .filter((t) => !named(t))
        .slice(0, MAX_LINES);
  const posts = (scan.posts || [])
    .filter((p) => mentionsWhen(p.caption) && !named(p.caption))
    .slice(0, MAX_POSTS)
    .map((p) => ({ date: String(p.postedAt).slice(0, 10), url: p.url, caption: clip(p.caption, 300) }));
  return { events, repeating, lines, posts };
}

/** True when nothing of a lead could be read: every page failed, and its Instagram did too or it has none. */
export function unreadable(scan) {
  const pageRead = (scan.read || []).some((r) => !r.error);
  const instagramFailed = (scan.notes || []).some((n) => n.startsWith("Instagram:"));
  return !pageRead && !(scan.posts || []).length && ((scan.read || []).length > 0 || instagramFailed);
}

/** A title without emoji, and in title case if it was all capitals. */
export function tidyTitle(title) {
  const s = String(title || "")
    .replace(/\p{Extended_Pictographic}|️/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  if (/[a-z]/.test(s) || !/[A-Z]{4}/.test(s)) return s;
  return s.toLowerCase().replace(/(^|[\s\-/(&"'])(\p{L})/gu, (m, p, c) => p + c.toUpperCase());
}

/** A scanned price ("15", "0", "$10 - $20") as listed. */
function priceText(p) {
  const s = String(p || "").trim();
  if (!s) return undefined;
  if (/^0+(\.0+)?$/.test(s)) return "Free";
  return /^\d+(\.\d+)?$/.test(s) ? `$${s}` : s;
}

/**
 * A scanned event as submit_events input, at `venueId`, with the lead as an
 * org unless it's the venue. Confidence 0.7: it's the lead's own structured
 * data, but no one has read it.
 */
export function toSubmission(e, { venueId, lead, site }) {
  const price = priceText(e.price);
  return {
    title: tidyTitle(e.title),
    startsAt: e.startsAt,
    ...(e.endsAt ? { endsAt: e.endsAt } : {}),
    ...(e.description ? { description: e.description } : {}),
    venue: { id: venueId },
    orgs: venueId === lead.id ? [] : [{ id: lead.id, kind: lead.kind || "performer" }],
    ...(price ? { price } : {}),
    links: e.url ? [{ url: e.url, label: "More info" }] : [],
    sourceUrl: e.url || site,
    confidence: 0.7,
  };
}

// ---------- finding missing links ----------

/** How long a lead whose links couldn't be found waits before it's tried again, in days. */
export const LINK_RETRY_DAYS = 60;

// Names only the Rogue Valley has, and its ZIP codes.
const AREA_ONLY_RE = /\b(rogue valley|southern oregon|so\.? ?oregon|soreg|grants pass|shady cove|applegate valley|cave junction)\b|(?<![\d.])975\d\d(?![\d.])/i;
// Towns that share their name with places elsewhere or with a word ("talent", "phoenix"): only with the state.
const TOWNS = "medford|ashland|central point|jacksonville|talent|phoenix|eagle point|rogue river|gold hill|white city|applegate|ruch|williams|merlin|butte falls|prospect|wimer";
const TOWN_STATE_RE = new RegExp(`\\b(${TOWNS})\\b\\s*,?\\s*(oregon\\b|ore\\b)`, "i");
const TOWN_OR_RE = new RegExp(`\\b(${TOWNS.replace(/\b[a-z]/g, (c) => c.toUpperCase())})\\b\\s*,?\\s*OR\\b`);
// A Southern Oregon phone number.
const PHONE_RE = /(\(541\)|\b541[-. ])\s*\d{3}[-. ]\d{4}\b/;
// In a short bio, the state or a town on its own ("📍Medford"), but not Talent or Phoenix, which are also words.
const BIO_RE = /\boregon\b|\b(medford|ashland|central point|jacksonville|eagle point|gold hill|white city|applegate)\b/i;
// "OR" as the state, in capitals ("Medford, OR"), not the word "or".
const STATE_RE = /(,\s*|\b)OR\b(?!\s+[a-z])/;

/**
 * True if text places a business in the Rogue Valley: a name only it has
 * (Grants Pass, Rogue Valley, a 975 ZIP code), a town with its state
 * ("Ashland, OR"), or a 541 phone number. With `bio` (a short Instagram
 * bio), also the state or a town alone.
 */
export function inArea(text, { bio = false } = {}) {
  const s = String(text || "");
  if (AREA_ONLY_RE.test(s) || TOWN_STATE_RE.test(s) || TOWN_OR_RE.test(s) || PHONE_RE.test(s)) return true;
  return bio && (BIO_RE.test(s) || STATE_RE.test(s));
}

/**
 * Instagram handles a business might use, from its name: "Big O' Spuds" →
 * bigospuds, big_o_spuds. At most two, and none shorter than 6 letters: a
 * short handle ("barn") is somebody else's.
 */
export function handleGuesses(name) {
  const words = nameKey(name).split("-").filter(Boolean);
  if (!words.length) return [];
  return [words.join(""), words.join("_")].filter((h, i, all) => h.replace(/_/g, "").length >= 6 && h.length <= 30 && all.indexOf(h) === i).slice(0, 2);
}

/** True if two business names are the same, ignoring spaces, "the" and company suffixes, or one holds the other. */
export function sameOrgName(a, b) {
  const core = (s) => nameKey(s).split("-").filter((w) => w && !["co", "company", "llc", "inc", "ltd", "official"].includes(w)).join("");
  const ca = core(a);
  const cb = core(b);
  if (ca.length < 4 || cb.length < 4) return false;
  return ca === cb || (ca.length >= 5 && cb.includes(ca)) || (cb.length >= 5 && ca.includes(cb));
}

/**
 * Whether an Instagram profile found by guessing a handle is the lead's:
 * "match" when its name is the lead's and its name or bio is in the area,
 * "maybe" when only one of those holds, else "no".
 */
export function judgeProfile(lead, profile) {
  const named = sameOrgName(lead.name, profile.name || "") || sameOrgName(lead.name, profile.handle || "");
  const text = `${profile.name || ""} ${profile.bio || ""}`;
  const local = inArea(text, { bio: true });
  return named && local ? "match" : named || local ? "maybe" : "no";
}

const ms = (t) => (t ? (typeof t.toMillis === "function" ? t.toMillis() : new Date(t).getTime()) : 0);

/** True while a lead's links were looked for and not found in the last LINK_RETRY_DAYS (by guessing or by an AI). */
export function linksSoughtRecently(search = {}, now = Date.now()) {
  const at = Math.max(ms(search.triedAt), ms(search.noneAt));
  return Boolean(at) && now - at < LINK_RETRY_DAYS * 864e5;
}
