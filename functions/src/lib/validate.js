// Validates and normalizes event input from the API, AI discovery and the
// admin dashboard into one shape. No Firestore here.

import { TIME_ZONE, parseEventTime } from "./time.js";
import { LINK_KINDS, guessLinkKind, normalizeUrl, realText } from "./text.js";

/**
 * What an org is. "venue": a place events happen at (a winery, a pub, a
 * park), with an address. "organizer": a group with no place of its own that
 * puts on events (a guitar society, a market's organizers).
 */
export const ORG_KINDS = ["performer", "vendor", "foodTruck", "organizer", "venue"];
/** Kinds an org can be sent as: the same. */
export const ORG_INPUT_KINDS = ORG_KINDS;
/** Kinds that sell at an event: a market's vendors and its food trucks. */
export const SELLER_KINDS = ["vendor", "foodTruck"];
export const isSeller = (kind) => SELLER_KINDS.includes(kind);
/** Enough for a market's or festival's whole vendor list. */
export const MAX_ORGS = 60;

const MAX = { title: 200, description: 5000, name: 200, address: 300, label: 100, price: 100 };

function str(v, max) {
  return realText(v).replace(/\s+/g, " ").slice(0, max);
}
function longStr(v, max) {
  return realText(v).replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
}

/** Normalizes [{ kind?, url, label? }] (or plain URL strings). Bad entries become errors. */
export function normalizeLinks(input, errors, where = "links") {
  if (input == null) return [];
  if (!Array.isArray(input)) {
    errors.push(`${where} must be a list`);
    return [];
  }
  const out = [];
  const seen = new Set();
  input.slice(0, 20).forEach((raw, i) => {
    const l = typeof raw === "string" ? { url: raw } : raw || {};
    const n = normalizeUrl(l.url);
    if (!n) {
      errors.push(`${where}[${i}].url isn't a valid web or email link`);
      return;
    }
    if (seen.has(n.key)) return;
    seen.add(n.key);
    let kind = str(l.kind, 20).toLowerCase();
    if (!LINK_KINDS.includes(kind)) kind = guessLinkKind(n.url);
    out.push({ kind, url: n.url, key: n.key, label: str(l.label, MAX.label) });
  });
  return out;
}

const EMPTY_PRICE = { text: "", isFree: false, min: null, max: null };

function normalizePrice(p, errors) {
  if (typeof p === "string") p = realText(p);
  if (p == null || p === "") return { ...EMPTY_PRICE };
  if (typeof p === "string" || typeof p === "number") {
    const text = typeof p === "number" ? (p === 0 ? "Free" : `$${p}`) : str(p, MAX.price);
    return { text, isFree: /^free\b/i.test(text) || p === 0, min: null, max: null };
  }
  if (typeof p !== "object") {
    errors.push("price must be text or { text, isFree, min, max }");
    return { ...EMPTY_PRICE };
  }
  const num = (v, name) => {
    if (v == null || v === "") return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) {
      errors.push(`price.${name} must be a number of dollars`);
      return null;
    }
    return n;
  };
  const min = num(p.min, "min");
  const max = num(p.max, "max");
  let text = str(p.text, MAX.price);
  const isFree = p.isFree === true || /^free\b/i.test(text) || (min === 0 && (max == null || max === 0));
  if (!text) {
    if (isFree) text = "Free";
    else if (min != null) text = max != null && max !== min ? `$${min}–$${max}` : `$${min}`;
  }
  return { text, isFree, min, max };
}

function normalizeVenue(v, errors) {
  if (v == null || v === "") {
    errors.push("venue is required: { id } or { name, address }");
    return null;
  }
  if (typeof v === "string") v = { name: v };
  const id = str(v.id, 100);
  const name = str(v.name, MAX.name);
  if (!id && !name) {
    errors.push("venue needs an id or a name");
    return null;
  }
  return { id, name, address: str(v.address, MAX.address), links: normalizeLinks(v.links, errors, "venue.links") };
}

/** The event's organizer, if sent: { id } or { name, links }. */
function normalizeOrganizer(o, errors) {
  if (o == null || o === "") return null;
  if (typeof o === "string") o = { name: o };
  const id = str(o?.id, 100);
  const name = str(o?.name, MAX.name);
  if (!id && !name) {
    errors.push("organizer needs an id or a name");
    return null;
  }
  return { id, name, links: normalizeLinks(o.links, errors, "organizer.links") };
}

function normalizeOrgs(list, errors) {
  if (list == null) return [];
  if (!Array.isArray(list)) {
    errors.push("orgs must be a list");
    return [];
  }
  return list.slice(0, MAX_ORGS).flatMap((o, i) => {
    if (typeof o === "string") o = { name: o };
    const id = str(o?.id, 100);
    const name = str(o?.name, MAX.name);
    if (!id && !name) {
      errors.push(`orgs[${i}] needs an id or a name`);
      return [];
    }
    const kind = ORG_INPUT_KINDS.includes(o.kind) ? o.kind : "organizer";
    return [{ id, name, kind, links: normalizeLinks(o.links, errors, `orgs[${i}].links`) }];
  });
}

/**
 * Normalizes one event. Returns { value, errors }; `value` is null when there
 * are errors.
 */
export function normalizeEventInput(input, { tz = TIME_ZONE, requireExternalId = false, requireVenue = true } = {}) {
  const errors = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { value: null, errors: ["event must be an object"] };
  }
  const title = str(input.title, MAX.title);
  if (!title) errors.push("title is required");

  const start = parseEventTime(input.startsAt, tz);
  if (!start) errors.push('startsAt is required, e.g. "2026-12-12T19:30" (local time) or an ISO time with an offset');
  const end = input.endsAt ? parseEventTime(input.endsAt, tz) : null;
  if (input.endsAt && !end) errors.push("endsAt isn't a valid time");
  const allDay = input.allDay === true || Boolean(start?.dateOnly && !end);
  if (start && end && !(end.date > start.date)) errors.push("endsAt must be after startsAt");

  const externalId = str(input.externalId, 200);
  if (requireExternalId && !externalId) errors.push("externalId is required");

  let confidence = null;
  if (input.confidence != null && input.confidence !== "") {
    confidence = Number(input.confidence);
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
      errors.push("confidence must be between 0 and 1");
      confidence = null;
    }
  }

  let sourceUrl = "";
  if (input.sourceUrl) {
    const n = normalizeUrl(input.sourceUrl);
    if (n && !n.url.startsWith("mailto:")) sourceUrl = n.url;
    else errors.push("sourceUrl isn't a valid link");
  }

  let image = "";
  if (input.image) {
    const n = normalizeUrl(input.image);
    if (n && !n.url.startsWith("mailto:")) image = n.url;
    else errors.push("image must be a link to an image");
  }

  const venue = input.venue == null && !requireVenue ? null : normalizeVenue(input.venue, errors);

  const value = {
    title,
    description: longStr(input.description, MAX.description),
    startsAt: start?.date ?? null,
    endsAt: end?.date ?? null,
    allDay,
    venue,
    organizer: normalizeOrganizer(input.organizer, errors),
    orgs: normalizeOrgs(input.orgs, errors),
    price: normalizePrice(input.price, errors),
    image,
    links: normalizeLinks(input.links, errors),
    externalId,
    sourceUrl,
    confidence,
  };
  return errors.length ? { value: null, errors } : { value, errors };
}
