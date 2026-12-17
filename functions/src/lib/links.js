// Finding a lead's own website and socials without an AI (see ../sweep.js):
// links next to its name on the pages it was found on, and sites at the
// domains its name suggests, kept only when the page is plainly the
// business's and in the area. Pure functions.

import { htmlToLines, unescapeHtml } from "./scan.js";
import { guessLinkKind, nameKey, normalizeUrl } from "./text.js";
import { inArea, sameOrgName } from "./sweep.js";

/** Hosts that list a business rather than being its own site: we read them for its links. */
export const LISTING_RE = /(^|\.)(marketspread|linktr|linktree|beacons|lnk|komi|carrd|etsy|faire|yelp|tripadvisor|nextdoor|mapquest|allevents|eventbrite|bandsintown|songkick|reverbnation)\.[a-z.]+$/i;
/** Hosts that are never anyone's own site. */
const NOT_A_SITE_RE = /(^|\.)(google|goo\.gl|apple|microsoft|amazon|paypal|stripe|squareup|venmo|cash\.app|wix|wordpress|squarespace|godaddy|shopify|w3|schema|cloudflare|gstatic|googleapis|jquery|bootstrapcdn|fontawesome|gravatar|addtoany|sharethis|mailchimp|constantcontact|x|twitter|pinterest|linkedin|whatsapp|t\.me)\.[a-z.]+$/i;
const SHARE_RE = /\/(sharer|share|intent|dialog|plugins)\b|[?&](u|url|text)=/i;
const SOCIAL_KINDS = new Set(["instagram", "facebook", "tiktok", "youtube", "bandcamp", "spotify"]);

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};

/** True for a page that lists a business (Marketspread, Linktree, Etsy) rather than being its own site. */
export const isListing = (url) => LISTING_RE.test(hostOf(url));

/** A lead's own websites among its links: not socials, listings or ticket pages. */
export function ownSites(links = []) {
  return links.filter((l) => l.kind === "website" && !isListing(l.url) && !NOT_A_SITE_RE.test(hostOf(l.url))).map((l) => l.url);
}

/** The name-like part of a URL: a social profile's handle, or a site's domain without www and its ending. */
export function urlCore(url) {
  const n = normalizeUrl(url);
  if (!n) return "";
  const kind = guessLinkKind(n.url);
  if (SOCIAL_KINDS.has(kind)) {
    const u = new URL(n.url);
    if (kind === "bandcamp") return u.hostname.split(".")[0];
    const parts = u.pathname.split("/").filter(Boolean).filter((p) => !["p", "pg", "people", "pages", "c", "channel", "user"].includes(p.toLowerCase()));
    return (parts[0] || "").replace(/^@/, "").replace(/[-_.]\d{6,}$/, "");
  }
  return hostOf(n.url).split(".").slice(0, -1).join(".").replace(/\./g, "");
}

/** True if a URL's handle or domain is the name ("instagram.com/curbsideking_541" for "Curbside King"). */
export function urlResembles(url, name) {
  const core = urlCore(url).replace(/[-_.]/g, "");
  return core.length >= 4 && sameOrgName(core, name);
}

/** Every link on a page: its URL, its text (with image alt and title), and the line of text before it. */
export function anchorsOn(html, base) {
  const out = [];
  const s = String(html || "");
  for (const m of s.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(m[1])?.[1];
    if (!href) continue;
    let url;
    try {
      url = new URL(unescapeHtml(href).trim(), base).href;
    } catch {
      continue;
    }
    if (!/^https?:/i.test(url)) continue;
    const attrs = [...`${m[1]} ${m[2]}`.matchAll(/\b(?:alt|title|aria-label)\s*=\s*["']([^"']*)["']/gi)].map((a) => a[1]);
    const text = unescapeHtml([m[2].replace(/<[^>]+>/g, " "), ...attrs].join(" ")).replace(/\s+/g, " ").trim();
    // The nearest line of text before the link that isn't just a label like "Instagram" or "Website".
    const lines = htmlToLines(s.slice(Math.max(0, m.index - 1500), m.index));
    const before = [...lines].reverse().find((l) => !/^(instagram|facebook|tiktok|website|web|site|shop|visit|ig|fb|follow|link|@)\W*$/i.test(l)) || "";
    out.push({ url, text, before });
  }
  return out;
}

/**
 * The lead's own links on a page that lists it: external links whose text or
 * URL is its name, or that come right after its name (a vendor card). With
 * `about` (a page about the lead alone, such as its Marketspread page), also
 * its socials and a link labelled as its website. Never the page's own
 * links, share buttons or platform links.
 */
export function namedLinks(html, base, name, { about = false } = {}) {
  const pageHost = hostOf(base);
  const pageCore = pageHost.split(".").slice(-2, -1)[0] || "";
  const out = new Map();
  for (const a of anchorsOn(html, base)) {
    const n = normalizeUrl(a.url);
    if (!n) continue;
    const host = hostOf(n.url);
    if (!host || host === pageHost || host.endsWith(`.${pageHost}`) || SHARE_RE.test(a.url) || NOT_A_SITE_RE.test(host) || isListing(n.url)) continue;
    const kind = guessLinkKind(n.url);
    if (kind !== "website" && !SOCIAL_KINDS.has(kind)) continue;
    const core = urlCore(n.url).toLowerCase();
    // The listing's own socials ("instagram.com/marketspread").
    if (pageCore && core.includes(pageCore)) continue;
    if (SOCIAL_KINDS.has(kind) && !core) continue;
    const named = sameOrgName(a.text, name) || urlResembles(n.url, name) || (a.before && sameOrgName(a.before, name));
    const labelled = about && (SOCIAL_KINDS.has(kind) || /\b(website|web site|visit|our site|homepage|www)\b/i.test(a.text));
    if (named || labelled) out.set(n.key, n.url);
  }
  return [...out.values()].slice(0, 6);
}

// Words a business's domain often leaves off: "Crater Rock Museum" is craterrock.com.
const TRAILING_RE = /^(winery|vineyards?|cellars?|wines?|museum|kitchen|cafe|studios?|bar|grill|pub|farms?|brewery|brewing|company|co|llc|inc|collective|center|tavern|saloon|lounge|restaurant|shop|gallery|club|house)$/;

/**
 * Domains a business's name suggests, likeliest first: crickethillwinery.com,
 * cricket-hill-winery.com, then without the kind of business on the end
 * (craterrock.com for Crater Rock Museum), before an "and" (dunbarfarms.com
 * for Dunbar Farms & Winery), and .net and .org. None shorter than 6 letters.
 */
export function domainGuesses(name) {
  const words = nameKey(name).split("-").filter(Boolean);
  const ok = (ws) => {
    const j = ws.join("");
    return j.length >= 6 && j.length <= 40;
  };
  if (!ok(words)) return [];
  const core = [...words];
  while (core.length > 1 && TRAILING_RE.test(core.at(-1))) core.pop();
  const and = words.indexOf("and");
  const out = [`${words.join("")}.com`];
  if (words.length > 1) out.push(`${words.join("-")}.com`);
  if (core.length < words.length && ok(core)) out.push(`${core.join("")}.com`);
  if (and > 0 && ok(words.slice(0, and))) out.push(`${words.slice(0, and).join("")}.com`);
  out.push(`${words.join("")}.net`, `${words.join("")}.org`);
  return [...new Set(out)];
}

const PARKED_RE = /\b(domain (is |may be )?for sale|is for sale|buy this domain|this domain|parked (free|domain)|domain parking|hugedomains|godaddy|sedo|dan\.com|afternic|future home of|coming soon|under construction|account suspended)\b/i;

/** A page's own name: its title (each part of "Name | Tagline"), og:site_name and first heading. */
function pageNames(html) {
  const s = String(html || "");
  const title = unescapeHtml(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(s)?.[1] || "").trim();
  const site = unescapeHtml(/<meta[^>]+property=["']og:(?:site_name|title)["'][^>]+content=["']([^"']+)["']/i.exec(s)?.[1] || /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:(?:site_name|title)["']/i.exec(s)?.[1] || "");
  const h1 = unescapeHtml((/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(s)?.[1] || "").replace(/<[^>]+>/g, " ")).trim();
  return [title, ...title.split(/\s[|\-–—:·]\s/), site, h1].map((t) => t.replace(/\s+/g, " ").trim()).filter(Boolean);
}

/** The words of a text as a name key, padded, to look for a name inside it. */
const keyed = (s) => `-${nameKey(s)}-`;

/**
 * True if a page places the lead in the area: a Rogue Valley town with its
 * state, a 975 ZIP code or a 541 phone number (in its text, its tags or its
 * data), its street address, or the market or venue it's tied to.
 */
export function pageInArea(html, lead = {}) {
  const text = htmlToLines(html).join(" ");
  // Also its meta tags and JSON-LD data: a description, or an address ({"addressLocality":"Medford","addressRegion":"OR"}).
  const s = String(html || "");
  const data = [
    ...[...s.matchAll(/<meta\b[^>]*\bcontent=["']([^"']*)["']/gi)].map((m) => m[1]),
    ...[...s.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1].replace(/["{}:[\]]|\baddress(Locality|Region)\b/g, " ")),
  ].join(" ");
  if (inArea(text) || inArea(unescapeHtml(data))) return true;
  const street = /^(\d+)\s+([^,]+)/.exec(lead.address || "");
  if (street && keyed(text).includes(`-${nameKey(`${street[1]} ${street[2].split(/\s+/).slice(0, 2).join(" ")}`)}-`)) return true;
  const ties = (lead.ties || []).filter((t) => nameKey(t).replace(/-/g, "").length >= 8);
  return ties.some((t) => keyed(text).includes(`-${nameKey(t)}-`));
}

/**
 * What a site found by guessing its domain says about the lead: `named` if
 * the page is the business's (its title, site name or heading is the lead's
 * name, or the domain is its whole name and the page says it), `local` if it
 * is in the area (pageInArea). Never named for a parked, for-sale or empty page.
 */
export function judgeSite(html, lead, url = "") {
  const text = htmlToLines(html).join(" ");
  const names = pageNames(html);
  if (PARKED_RE.test(`${names.join(" ")} ${text.slice(0, 3000)}`) || text.length < 200) return { named: false, local: false };
  const label = hostOf(url).split(".").slice(0, -1).join("").replace(/-/g, "");
  const whole = label && label === nameKey(lead.name).replace(/-/g, "") && keyed(text).includes(keyed(lead.name));
  return { named: whole || names.some((t) => sameOrgName(t, lead.name)), local: pageInArea(html, lead) };
}

/** True if a site found by guessing its domain is the lead's: it names the business and is in the area. */
export function siteIsLeads(html, lead, url = "") {
  const j = judgeSite(html, lead, url);
  return j.named && j.local;
}

/** A site's own pages that say where it is: contact, about, visit, location, hours. At most two. */
export function infoPages(html, base) {
  const host = hostOf(base);
  const out = new Set();
  for (const a of anchorsOn(html, base)) {
    if (hostOf(a.url) !== host) continue;
    const path = new URL(a.url).pathname;
    if (path === "/" || !/\b(contact|about|visit|location|find us|hours|directions|our story)\b/i.test(`${a.text} ${path.replace(/[-_/]/g, " ")}`)) continue;
    out.add(a.url.split("#")[0]);
    if (out.size >= 2) break;
  }
  return [...out];
}
