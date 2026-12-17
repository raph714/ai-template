// URL, name and title helpers used for matching and dedupe.

const TRACKING_PARAMS = /^(utm_.*|fbclid|gclid|dclid|msclkid|igshid|igsh|mc_cid|mc_eid|ref|ref_src|si|_ga|_gl)$/i;

// Social sites, by the hosts people write them with.
const SOCIAL = {
  "instagram.com": "instagram.com",
  "instagr.am": "instagram.com",
  "facebook.com": "facebook.com",
  "fb.com": "facebook.com",
  "tiktok.com": "tiktok.com",
  "twitter.com": "x.com",
  "x.com": "x.com",
  "youtube.com": "youtube.com",
};
// First path parts that aren't somebody's profile.
const NOT_PROFILE = new Set(["p", "reel", "reels", "stories", "explore", "events", "watch", "share", "groups", "pages", "photo", "photos", "hashtag", "i", "home", "search", "intent", "shorts", "playlist", "channel", "c", "user", "video", "tv"]);
// Profile tabs that still mean the profile, e.g. instagram.com/someband/reels.
const PROFILE_TABS = new Set(["reels", "tagged", "guides", "about", "featured", "videos"]);

/**
 * The matching key for a social profile link, so the forms people write a
 * handle in (m. or www., "@", a share parameter, a profile tab) all match:
 * "instagram.com/someband". Null if it isn't a profile link.
 */
function socialProfileKey(host, path, params) {
  const site = SOCIAL[host.replace(/^(www|m|mobile|web)\./, "")];
  if (!site) return null;
  const parts = path.split("/").filter(Boolean);
  if (!parts.length) return null;
  if (site === "facebook.com" && parts[0] === "profile.php") {
    const id = params.get("id");
    return id ? `facebook.com/profile.php?id=${id}` : null;
  }
  if (NOT_PROFILE.has(parts[0].toLowerCase()) || parts[0].includes(".")) return null;
  if (parts.length > 2 || (parts.length === 2 && !PROFILE_TABS.has(parts[1].toLowerCase()))) return null;
  const handle = parts[0].toLowerCase();
  // TikTok and YouTube handles carry their "@"; the others don't use one.
  if (site === "tiktok.com" || site === "youtube.com") return handle.startsWith("@") ? `${site}/${handle}` : null;
  return `${site}/${handle.replace(/^@/, "")}`;
}

/**
 * Normalizes a link: https, lowercase host, no tracking parameters, no
 * fragment, no trailing slash. Returns { url, key } or null if it isn't a
 * usable web or email link. `key` also drops "www." and is used for matching;
 * for a social profile it's just the site and handle (see socialProfileKey).
 */
export function normalizeUrl(input) {
  if (typeof input !== "string") return null;
  let s = input.trim();
  if (!s) return null;
  if (/^mailto:/i.test(s) || /^[^\s@/:]+@[^\s@/]+\.[^\s@/]+$/.test(s)) {
    const email = s.replace(/^mailto:/i, "").toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
    return { url: `mailto:${email}`, key: `mailto:${email}` };
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (!u.hostname.includes(".")) return null;
  u.protocol = "https:";
  u.hash = "";
  u.username = "";
  u.password = "";
  for (const k of [...u.searchParams.keys()]) {
    if (TRACKING_PARAMS.test(k)) u.searchParams.delete(k);
  }
  u.searchParams.sort();
  let path = u.pathname.replace(/\/+$/, "");
  const query = u.searchParams.toString();
  const host = u.hostname.toLowerCase();
  const url = `https://${host}${u.port ? `:${u.port}` : ""}${path}${query ? `?${query}` : ""}`;
  const key = socialProfileKey(host, path, u.searchParams) || `${host.replace(/^www\./, "")}${path.toLowerCase()}${query ? `?${query}` : ""}`;
  return { url, key };
}

export const LINK_KINDS = [
  "website",
  "tickets",
  "instagram",
  "facebook",
  "tiktok",
  "youtube",
  "spotify",
  "bandcamp",
  "email",
  "other",
];

/** Guesses a link kind from its URL when the source didn't say. */
export function guessLinkKind(url) {
  if (url.startsWith("mailto:")) return "email";
  const host = new URL(url).hostname.replace(/^(www|m|mobile|web)\./, "");
  const known = {
    "instagram.com": "instagram",
    "facebook.com": "facebook",
    "fb.me": "facebook",
    "tiktok.com": "tiktok",
    "youtube.com": "youtube",
    "youtu.be": "youtube",
    "instagr.am": "instagram",
    "open.spotify.com": "spotify",
    "spotify.com": "spotify",
  };
  if (known[host]) return known[host];
  if (host.endsWith("bandcamp.com")) return "bandcamp";
  if (/eventbrite|ticketweb|ticketmaster|tix|ticket|dice\.fm|seetickets|axs\.com/.test(host)) return "tickets";
  return "website";
}

/** Lowercase, accents and punctuation removed, words joined with "-". */
export function slugify(s) {
  return String(s || "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Matching key for venue and org names: slug without a leading "the". */
export function nameKey(s) {
  return slugify(s).replace(/^the-/, "");
}

const STOP = new Set(["the", "a", "an", "and", "at", "of", "in", "on", "with", "live", "music", "night", "presents", "feat", "ft"]);

/** A title word without its plural or -ing ending: "crafting", "crafts" and "craft" match. */
const stem = (t) => (t.length > 5 && t.endsWith("ing") ? t.slice(0, -3) : t.length > 3 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t);

function tokens(s) {
  return [...new Set(slugify(s).split("-").filter((t) => t && !STOP.has(t)).map(stem))];
}

/** True if two strings differ by at most one letter added, dropped or changed. */
function oneEditApart(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
}

/** Title words match when equal, or when long enough that one typo is a misspelling ("Gutridge", "Guthridge"). */
const sameWord = (a, b) => a === b || (a.length >= 5 && b.length >= 5 && oneEditApart(a, b));

/**
 * True if two event titles are probably the same event: one contains the
 * other, they share half their words, or every word of a title of two or
 * more words is in the other ("Brian Oliver Trio" and "New Year's Eve with
 * the Bryan Oliver Trio"). Words match across plurals and one-letter typos.
 */
export function similarTitles(a, b) {
  const sa = slugify(a);
  const sb = slugify(b);
  if (!sa || !sb) return false;
  if (sa === sb || sa.includes(sb) || sb.includes(sa)) return true;
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.length || !tb.length) return false;
  const shared = ta.filter((t) => tb.some((u) => sameWord(t, u))).length;
  const [short] = [ta, tb].sort((x, y) => x.length - y.length);
  const sharedOfShort = short.filter((t) => (short === ta ? tb : ta).some((u) => sameWord(t, u))).length;
  return shared / (ta.length + tb.length - shared) >= 0.5 || (short.length >= 2 && sharedOfShort === short.length);
}

/** A field an AI filled with a placeholder ("null", "N/A", "none") instead of leaving it out. */
const PLACEHOLDER_RE = /^(null|undefined|none|n\/?a|unknown|not listed|not specified)$/i;

/** The text, or "" when it's empty or only a placeholder. */
export function realText(v) {
  if (v == null) return "";
  const s = String(v).trim();
  return PLACEHOLDER_RE.test(s) ? "" : s;
}

// Street-address words people write either way, reduced to one form.
const ADDRESS_WORDS = {
  north: "n", south: "s", east: "e", west: "w", northeast: "ne", northwest: "nw", southeast: "se", southwest: "sw",
  street: "st", avenue: "ave", av: "ave", road: "rd", highway: "hwy", boulevard: "blvd", drive: "dr", lane: "ln",
  place: "pl", court: "ct", parkway: "pkwy", circle: "cir", terrace: "ter", way: "way", square: "sq", trail: "trl",
};
// Where the street part of an address ends: a unit, suite or floor.
const UNIT_RE = /\s(?:#|suite|ste|unit|apt|bldg|building|floor|fl|room|rm)\b.*$/i;
const UNIT_ONLY_RE = /^(?:#|suite|ste|unit|apt|bldg|building|floor|fl|room|rm)\b/i;

/**
 * Matching key for a street address, so "1701 South Pacific Highway, Medford,
 * OR 97501" and "1701 S Pacific Hwy, Medford, OR" match: street number and
 * street in one form, then the town if there is one. Null without a street
 * number. `street` and `town` come back separately for matching.
 */
export function addressKey(address) {
  const parts = String(address || "")
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p && !UNIT_ONLY_RE.test(p));
  if (!parts.length) return null;
  const street = slugify(parts[0].replace(UNIT_RE, ""))
    .split("-")
    .filter(Boolean)
    .map((w) => ADDRESS_WORDS[w] || w.replace(/^(\d+)(st|nd|rd|th)$/, "$1"));
  if (street.length < 2 || !/^\d+[a-z]?$/.test(street[0])) return null;
  const town = parts.length > 1 && !/^[a-z]{2}(\s+\d{5}(-\d{4})?)?$/i.test(parts[1]) ? slugify(parts[1]) : "";
  return { street: street.join("-"), town };
}

/** True if two addresses are the same street address (and town, when both have one). */
export function sameAddress(a, b) {
  const ka = addressKey(a);
  const kb = addressKey(b);
  if (!ka || !kb || ka.street !== kb.street) return false;
  return !ka.town || !kb.town || ka.town === kb.town;
}

// Words that say what kind of place a venue is, which names add, leave out
// or swap ("Winery" for "Vineyard"). Each maps to the kind it stands for.
const VENUE_KINDS = {
  winery: "wine", wineries: "wine", vineyard: "wine", vineyards: "wine", wines: "wine", wine: "wine", cellars: "wine", cellar: "wine", estate: "wine",
  brewery: "beer", brewing: "beer", brewhouse: "beer", taproom: "beer", taphouse: "beer", tap: "beer", pub: "beer", beer: "beer",
  restaurant: "food", cafe: "food", grill: "food", kitchen: "food", eatery: "food", bistro: "food",
};
const VENUE_FILLER = new Set(["co", "company", "llc", "inc", "room", "tasting", "house"]);

/**
 * A venue name reduced to what tells it apart and what kind of place it is:
 * "Stone River Winery" and "StoneRiver Vineyard" both give
 * { core: "stoneriver", kind: "wine" }. Null when too little is left to match on.
 */
export function venueNameCore(name) {
  const words = nameKey(name).split("-").filter(Boolean);
  const kinds = new Set(words.map((w) => VENUE_KINDS[w]).filter(Boolean));
  const core = words.filter((w) => !VENUE_KINDS[w] && !VENUE_FILLER.has(w)).join("");
  if (core.length < 4 || kinds.size > 1) return null;
  return { core, kind: [...kinds][0] || "" };
}

/**
 * True if two venue names are probably the same place: the same name once
 * spaces and kind-of-place words are dropped, and not two different kinds
 * (a winery and a brewery of the same name stay apart).
 */
export function similarVenueNames(a, b) {
  const ca = venueNameCore(a);
  const cb = venueNameCore(b);
  if (!ca || !cb || ca.core !== cb.core) return false;
  return !ca.kind || !cb.kind || ca.kind === cb.kind;
}

// Words an org's name gains or loses without becoming another org.
const ORG_FILLER = new Set(["co", "company", "llc", "inc", "ltd", "official"]);

/** An org name with no "the", no company suffix and no spaces; "" if too short to match on. */
export function orgNameCore(name) {
  const core = nameKey(name).split("-").filter((w) => w && !ORG_FILLER.has(w)).join("");
  return core.length >= 4 ? core : "";
}

/**
 * True if two org names are probably the same org: "Stone River" and
 * "StoneRiver LLC". Orgs that are venues also match the way venues do.
 */
export function similarOrgNames(a, b, kindA, kindB) {
  const ca = orgNameCore(a);
  if (ca && ca === orgNameCore(b)) return true;
  return kindA === "venue" && kindB === "venue" && similarVenueNames(a, b);
}

const NAME_FILLER = new Set(["the", "a", "an", "and", "at", "of", "co", "company", "llc", "inc", "ltd"]);
const nameWords = (s) => slugify(s).split("-").filter((w) => w && !NAME_FILLER.has(w));

/**
 * True if every word of one name is in the other: "Ashland Food Co-op" and
 * "Ashland Food Co-op Classroom", but not "Live at the Armory" and "Historic
 * Ashland Armory".
 */
export function nameWithin(a, b) {
  const [wa, wb] = [nameWords(a), nameWords(b)];
  const [short, long] = wa.length <= wb.length ? [wa, new Set(wb)] : [wb, new Set(wa)];
  return short.length > 0 && short.every((w) => long.has(w));
}

/**
 * True if two names are probably one business: the same name, the same org
 * name core ("StoneRiver LLC"), or the same venue name ("Stone River Winery"
 * and "StoneRiver Vineyard"). For telling a venue from the org that runs it.
 */
export function sameBusinessName(a, b) {
  if (nameKey(a) && nameKey(a) === nameKey(b)) return true;
  const ca = orgNameCore(a);
  return Boolean(ca && ca === orgNameCore(b)) || similarVenueNames(a, b);
}

/** The handle in a social profile link key ("instagram.com/someband" → "someband"), or "". */
export function socialHandle(key) {
  const m = /^(?:instagram\.com|facebook\.com|tiktok\.com|x\.com|youtube\.com)\/@?([^/?]+)$/.exec(String(key || ""));
  return m ? m[1].toLowerCase() : "";
}
