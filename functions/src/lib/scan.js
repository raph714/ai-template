// Reading a lead's own pages for events without an AI: structured event data
// (JSON-LD, The Events Calendar, Squarespace, iCal feeds) and the lines of text
// that mention dates or weekly happenings. The parts that don't touch the network.

import { isIP } from "node:net";
import { localDate, localTime, parseEventTime } from "./time.js";

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…", middot: "·", bull: "•", times: "×", eacute: "é" };

export function unescapeHtml(s) {
  return String(s || "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const clip = (s, n) => {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** The visible text of a page, one block per line. */
export function htmlToLines(html) {
  const body = String(html || "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr|\/section|\/article|\/header|\/footer)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return unescapeHtml(body)
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/** An event time as local wall clock ("2026-12-15T18:30", or "2026-12-15" for all day); null if unreadable. */
export function toLocal(value) {
  if (typeof value === "number") value = new Date(value);
  const t = parseEventTime(typeof value === "string" ? value.trim().replace(" ", "T") : value);
  if (!t) return null;
  return t.dateOnly ? localDate(t.date) : `${localDate(t.date)}T${localTime(t.date)}`;
}

function placeText(loc) {
  if (!loc) return undefined;
  if (typeof loc === "string") return clip(loc, 160);
  if (Array.isArray(loc)) return placeText(loc[0]);
  const a = loc.address;
  const addr = typeof a === "string" ? a : a ? [a.streetAddress, a.addressLocality].filter(Boolean).join(", ") : "";
  return clip([loc.name, addr].filter(Boolean).join(", "), 160) || undefined;
}

function shape(e) {
  const startsAt = toLocal(e.startsAt);
  if (!startsAt || !e.title) return null;
  const endsAt = e.endsAt ? toLocal(e.endsAt) : null;
  return {
    title: clip(unescapeHtml(e.title), 140),
    startsAt,
    ...(endsAt && endsAt !== startsAt ? { endsAt } : {}),
    ...(e.location ? { location: clip(unescapeHtml(e.location), 160) } : {}),
    ...(e.price ? { price: clip(e.price, 60) } : {}),
    ...(e.url ? { url: e.url } : {}),
    ...(e.repeats ? { repeats: e.repeats } : {}),
    ...(e.description ? { description: clip(unescapeHtml(String(e.description).replace(/<[^>]+>/g, " ")), 240) } : {}),
    from: e.from,
  };
}

const isEventType = (t) => (Array.isArray(t) ? t : [t]).some((x) => typeof x === "string" && /Event$/.test(x));

/** schema.org Event objects in a page's JSON-LD blocks. */
export function jsonLdEvents(html) {
  const out = [];
  const walk = (v) => {
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v)) return v.forEach(walk);
    if (isEventType(v["@type"])) {
      const offer = Array.isArray(v.offers) ? v.offers[0] : v.offers;
      out.push(
        shape({
          title: v.name,
          startsAt: v.startDate,
          endsAt: v.endDate,
          location: placeText(v.location),
          url: typeof v.url === "string" ? v.url : undefined,
          price: offer?.price != null ? `${offer.price}` : undefined,
          description: v.description,
          from: "jsonld",
        }),
      );
    }
    if (v["@graph"]) walk(v["@graph"]);
    if (v.itemListElement) walk(v.itemListElement);
    if (v.item) walk(v.item);
  };
  for (const m of String(html || "").matchAll(/<script[^>]*type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      walk(JSON.parse(m[1].trim()));
    } catch {
      // A malformed block; the text snippets still cover the page.
    }
  }
  return out.filter(Boolean);
}

/** Events from The Events Calendar's REST API (/wp-json/tribe/events/v1/events). */
export function tribeEvents(json) {
  return (json?.events || [])
    .map((e) =>
      shape({
        title: e.title,
        startsAt: e.all_day ? String(e.start_date || "").slice(0, 10) : e.start_date,
        endsAt: e.all_day ? null : e.end_date,
        location: placeText(e.venue && !Array.isArray(e.venue) ? { name: e.venue.venue, address: [e.venue.address, e.venue.city].filter(Boolean).join(", ") } : null),
        url: e.url,
        price: e.cost,
        description: e.excerpt || e.description,
        from: "tribe",
      }),
    )
    .filter(Boolean);
}

/** Events from a Squarespace events collection's JSON (?format=json). */
export function squarespaceEvents(json, origin) {
  const items = [...(json?.upcoming || []), ...(json?.items || [])];
  return items
    .map((e) =>
      shape({
        title: e.title,
        startsAt: e.startDate,
        endsAt: e.endDate,
        location: placeText(e.location ? { name: e.location.addressTitle, address: [e.location.addressLine1, e.location.addressLine2].filter(Boolean).join(", ") } : null),
        url: e.fullUrl ? new URL(e.fullUrl, origin).href : undefined,
        description: e.excerpt,
        from: "squarespace",
      }),
    )
    .filter(Boolean);
}

function icsTime(value, params) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, hh, mi, , z] = m;
  if (!hh || /VALUE=DATE(?!-)/i.test(params)) return `${y}-${mo}-${d}`;
  // Times with a TZID are read as local time: our feeds are all Pacific.
  return z ? `${y}-${mo}-${d}T${hh}:${mi}:00Z` : `${y}-${mo}-${d}T${hh}:${mi}`;
}

const icsText = (s) => s.replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1");

/** VEVENTs from an iCal feed. Recurring ones carry their RRULE in `repeats`. */
export function parseIcs(text) {
  const lines = String(text || "").replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  const out = [];
  let cur = null;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") cur = {};
    else if (line === "END:VEVENT") {
      if (cur && !/CANCELLED/i.test(cur.STATUS || "")) {
        out.push(
          shape({
            title: icsText(cur.SUMMARY || ""),
            startsAt: cur.DTSTART,
            endsAt: cur.DTEND,
            location: cur.LOCATION && icsText(cur.LOCATION),
            url: cur.URL,
            description: cur.DESCRIPTION && icsText(cur.DESCRIPTION),
            repeats: cur.RRULE,
            from: "ical",
          }),
        );
      }
      cur = null;
    } else if (cur) {
      const m = /^([A-Z-]+)((?:;[^:]*)?):(.*)$/.exec(line);
      if (!m) continue;
      const [, key, params, value] = m;
      if (key === "DTSTART" || key === "DTEND") cur[key] = icsTime(value, params);
      else if (!(key in cur)) cur[key] = value;
    }
  }
  return out.filter(Boolean);
}

const UNTIL_RE = /UNTIL=(\d{8})/;

/** Events that start inside [from, to] (local dates), or recur into it. */
export function inWindow(events, from, to) {
  return events.filter((e) => {
    const day = e.startsAt.slice(0, 10);
    if (day >= from && day <= to) return true;
    if (!e.repeats || day > to) return false;
    const until = UNTIL_RE.exec(e.repeats)?.[1];
    return !until || `${until.slice(0, 4)}-${until.slice(4, 6)}-${until.slice(6, 8)}` >= from;
  });
}

/** One copy of each event by title and start. */
export function dedupeEvents(events) {
  const seen = new Map();
  for (const e of events) {
    const k = `${e.title.toLowerCase().replace(/[^a-z0-9]/g, "")}|${e.startsAt}`;
    if (!seen.has(k)) seen.set(k, e);
  }
  return [...seen.values()];
}

const EVENT_WORDS = /\b(events?|calendar|shows?|concerts?|music|whats-?on|what's on|happenings|schedule|classes|workshops?|tickets?|lineup|entertainment|upcoming|trivia|specials)\b/i;
const SKIP_PATHS = /\.(jpe?g|png|gif|webp|pdf|zip|mp3|mp4)$|\/(wp-admin|wp-login|cart|checkout|account|login|privacy|terms)\b|[?&](share|replytocom)=/i;

/** Same-site links that look like an events or calendar page, best first. */
export function eventPageLinks(html, base, max = 3) {
  const origin = new URL(base);
  const found = new Map();
  for (const m of String(html || "").matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let u;
    try {
      u = new URL(unescapeHtml(m[1]), base);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol) || u.hostname.replace(/^www\./, "") !== origin.hostname.replace(/^www\./, "")) continue;
    if (SKIP_PATHS.test(u.pathname + u.search) || u.pathname === origin.pathname) continue;
    const text = unescapeHtml(m[2].replace(/<[^>]+>/g, " "));
    const path = decodeURIComponent(u.pathname).replace(/[-_/]/g, " ");
    const score = (EVENT_WORDS.test(path) ? 2 : 0) + (EVENT_WORDS.test(text) ? 1 : 0) - (u.pathname.split("/").filter(Boolean).length > 2 ? 1 : 0);
    if (score <= 0) continue;
    u.hash = "";
    const k = u.href.replace(/\/$/, "");
    found.set(k, Math.max(found.get(k) || 0, score));
  }
  return [...found].sort((a, b) => b[1] - a[1]).slice(0, max).map(([u]) => u);
}

/** iCal feeds a page links to or embeds: .ics links, webcal: links and Google Calendar embeds. */
export function calendarFeeds(html, base) {
  const out = new Set();
  const s = String(html || "");
  for (const m of s.matchAll(/(?:href|src)=["']([^"']+)["']/gi)) {
    const raw = unescapeHtml(m[1]);
    try {
      if (/^webcal:/i.test(raw)) out.add(raw.replace(/^webcal:/i, "https:"));
      else if (/\.ics(\?|$)/i.test(raw) || /calendar\.google\.com\/calendar\/ical\//i.test(raw)) out.add(new URL(raw, base).href);
      else if (/calendar\.google\.com\/calendar\/(u\/\d+\/)?embed/i.test(raw)) {
        const u = new URL(raw, base);
        for (const src of u.searchParams.getAll("src")) out.add(`https://calendar.google.com/calendar/ical/${encodeURIComponent(src)}/public/basic.ics`);
      }
    } catch {
      // Not a URL.
    }
  }
  return [...out].slice(0, 3);
}

const MONTHS = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const DAYS = "mon(?:day)?s?|tue(?:s|sday)?s?|wed(?:nesday)?s?|thu(?:rs?|rsday)?s?|fri(?:day)?s?|sat(?:urday)?s?|sun(?:day)?s?";
const DATED = new RegExp(`\\b(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?\\b|\\b\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?\\b|\\b20\\d\\d-\\d\\d-\\d\\d\\b`, "i");
const WEEKLY = new RegExp(
  `\\b(?:every|each|most|first|second|third|fourth|last|1st|2nd|3rd|4th)\\s+(?:other\\s+)?(?:${DAYS})\\b|\\b(?:${DAYS})\\b.{0,40}\\b(?:trivia|open mic|karaoke|bingo|live music|music|jam|comedy|dj|dance|class|workshop|market|tasting|yoga|paint|craft|game night|happy hour)|\\b(?:trivia|open mic|karaoke|bingo|live music|jam session|comedy night)\\b.{0,40}\\b(?:${DAYS})\\b`,
  "i",
);
const SOON = new RegExp(`\\b\\d{1,2}(?::\\d\\d)?\\s?(?:am|pm)\\b|\\b(?:tonight|tomorrow|this weekend|next week)\\b|\\b(?:this|next|on)\\s+(?:${DAYS})\\b`, "i");

/** True if a text names a date, a weekly happening, a time of day or a day soon ("this Friday", "tonight", "7pm"). */
export function mentionsWhen(text) {
  const s = String(text || "");
  return DATED.test(s) || WEEKLY.test(s) || SOON.test(s);
}

const NOISE = /©|copyright|all rights reserved|cookie|privacy policy|\bhours\b.*\b(am|pm)\b.*\b(am|pm)\b.*\b(am|pm)\b/i;

/**
 * Lines that mention a date or a weekly happening, with a line either side
 * for context, so a page with no structured data can still be read.
 */
export function dateSnippets(lines, max = 25, year = new Date().getFullYear()) {
  const out = [];
  const used = new Set();
  // A line whose only years are past ones is history, not an upcoming event.
  const past = (l) => {
    const years = [...l.matchAll(/\b(19|20)\d\d\b/g)].map((m) => Number(m[0]));
    return years.length > 0 && years.every((y) => y < year);
  };
  for (let i = 0; i < lines.length && out.length < max; i++) {
    const l = lines[i];
    if (l.length > 600 || NOISE.test(l) || past(l) || !(DATED.test(l) || WEEKLY.test(l))) continue;
    const ctx = [lines[i - 1], l, lines[i + 1]].filter((x, j) => x && x.length < 300 && !NOISE.test(x) && !used.has(i - 1 + j));
    for (let j = i - 1; j <= i + 1; j++) used.add(j);
    const text = clip(ctx.join(" · "), 280);
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

/** Instagram posts from the last `days` days, captions clipped. */
export function recentPosts(profile, now, days = 30, max = 12) {
  const since = localDate(new Date(now - days * 864e5));
  return (profile?.posts || [])
    .filter((p) => String(p.postedAt).slice(0, 10) >= since && p.caption)
    .slice(0, max)
    .map((p) => ({ postedAt: p.postedAt, caption: clip(p.caption, 500), url: p.url }));
}

const SOCIAL = new Set(["instagram", "facebook", "tiktok", "youtube", "spotify", "bandcamp", "email"]);
const NO_FETCH = /(^|\.)(facebook|instagram|tiktok|youtube|x|twitter|linktr|spotify|bandcamp|google|yelp|tripadvisor|eventbrite|bandsintown|songkick|tockhq|exploretock|zeffy|ticketmaster|etix)\.(com|ee|be)$/i;

/** A web address the scan can read as a site of its own (not a social profile or listing), as an https URL; null if not. */
export function fetchableSite(url) {
  let u;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(String(url || "").trim()) ? String(url).trim() : `https://${String(url || "").trim()}`);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || !u.hostname.includes(".") || NO_FETCH.test(u.hostname)) return null;
  return u.href;
}

/** A lead's own websites to read and its Instagram handle, from its links. */
export function planLead(links) {
  const sites = [];
  let instagram = null;
  for (const l of links || []) {
    if (l.kind === "instagram" && !instagram) instagram = l.url;
    if (SOCIAL.has(l.kind)) continue;
    let u;
    try {
      u = new URL(l.url);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol) || NO_FETCH.test(u.hostname)) continue;
    if (!sites.some((s) => new URL(s).hostname === u.hostname)) sites.push(u.href);
  }
  return { sites: sites.slice(0, 2), instagram };
}

/** True for loopback, private, link-local and other addresses a public site can't have. */
export function privateAddress(ip) {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
    if (mapped) return privateAddress(mapped[1]);
    return v === "::" || v === "::1" || /^f[cd]/.test(v) || /^fe[89ab]/.test(v);
  }
  const [a, b] = ip.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}
