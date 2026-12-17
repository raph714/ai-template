// Time-zone helpers. Events are shown in one local time zone; Firestore stores
// instants. No dependencies, so the site build script can use this too.

export const TIME_ZONE = "America/Los_Angeles";

const partsFormatters = new Map();
function partsFormatter(tz) {
  if (!partsFormatters.has(tz)) {
    partsFormatters.set(
      tz,
      new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
    );
  }
  return partsFormatters.get(tz);
}

/** Wall-clock parts of an instant in a time zone. */
export function zonedParts(date, tz = TIME_ZONE) {
  const out = {};
  for (const p of partsFormatter(tz).formatToParts(date)) {
    if (p.type !== "literal") out[p.type] = Number(p.value);
  }
  return { y: out.year, m: out.month, d: out.day, hh: out.hour, mm: out.minute, ss: out.second };
}

/** The instant at which the wall clock in `tz` reads y-m-d hh:mm. */
export function zonedToUtc(y, m, d, hh = 0, mm = 0, tz = TIME_ZONE) {
  const target = Date.UTC(y, m - 1, d, hh, mm);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(new Date(guess), tz);
    const seen = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm);
    const diff = target - seen;
    if (diff === 0) break;
    guess += diff;
  }
  return new Date(guess);
}

const pad = (n) => String(n).padStart(2, "0");

/** "YYYY-MM-DD" in the time zone. */
export function localDate(date, tz = TIME_ZONE) {
  const p = zonedParts(date, tz);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
}

/** "HH:MM" (24h) in the time zone. */
export function localTime(date, tz = TIME_ZONE) {
  const p = zonedParts(date, tz);
  return `${pad(p.hh)}:${pad(p.mm)}`;
}

/** Midnight at the start of the local day containing `date`. */
export function startOfLocalDay(date, tz = TIME_ZONE) {
  const p = zonedParts(date, tz);
  return zonedToUtc(p.y, p.m, p.d, 0, 0, tz);
}

/** Midnight at the start of the next local day. */
export function endOfLocalDay(date, tz = TIME_ZONE) {
  const p = zonedParts(date, tz);
  return zonedToUtc(p.y, p.m, p.d + 1, 0, 0, tz);
}

const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/;
const ZONED_RE = /(Z|[+-]\d{2}:?\d{2})$/i;

/**
 * Parses an event time. Accepts an ISO string with an offset ("...Z",
 * "...-08:00"), a local wall-clock time ("2026-12-12T19:30", read in `tz`), a
 * bare date ("2026-12-12", marked dateOnly), a Date, or a Firestore Timestamp.
 * Returns { date, dateOnly } or null.
 */
export function parseEventTime(value, tz = TIME_ZONE) {
  if (value == null || value === "") return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : { date: value, dateOnly: false };
  if (typeof value.toDate === "function") return { date: value.toDate(), dateOnly: false };
  if (typeof value !== "string") return null;
  const s = value.trim();
  if (ZONED_RE.test(s)) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : { date: d, dateOnly: false };
  }
  const m = LOCAL_RE.exec(s);
  if (!m) return null;
  const [, y, mo, d, hh, mi] = m.map((x) => (x === undefined ? undefined : Number(x)));
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || (hh ?? 0) > 23 || (mi ?? 0) > 59) return null;
  return { date: zonedToUtc(y, mo, d, hh ?? 0, mi ?? 0, tz), dateOnly: hh === undefined };
}

/**
 * When an event should drop off the list: its end, or the end of its day for
 * all-day events, or three hours after the start if it has no end.
 */
export function hideAfter({ startsAt, endsAt, allDay }, tz = TIME_ZONE) {
  if (endsAt) return endsAt;
  if (allDay) return endOfLocalDay(startsAt, tz);
  return new Date(startsAt.getTime() + 3 * 60 * 60 * 1000);
}

/** Two listings this close together at one venue on one day are one event with a wrong time; a matinee and an evening show are further apart. */
export const SAME_EVENT_MINUTES = 120;

/** Minutes past midnight from a dedupeKey's time part, or null for all-day. */
const minutesOf = (time) => (/^\d{2}:\d{2}$/.test(time || "") ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) : null);

/** True if two dedupeKeys (venue|date|time) at one venue and day start close enough to be one event. */
export function closeStarts(keyA, keyB) {
  if (keyA === keyB) return true;
  const a = minutesOf(keyA.split("|")[2]);
  const b = minutesOf(keyB.split("|")[2]);
  // An all-day copy of a timed event is the same event.
  return a === null || b === null || Math.abs(a - b) <= SAME_EVENT_MINUTES;
}
