// Renders the static main page from a frozen snapshot of events. Used by the
// site build script (CI and local) and by the publish Cloud Function, so the
// page is built the same way everywhere. No dependencies.
//
// The template is public/index.template.html. It must contain these markers:
//   <!--@events-->  the list view (pre-rendered event rows)
//   <!--@data-->    the snapshot as JSON, for the calendar view and dialog

export const SNAPSHOT_VERSION = 1;

const LOCALE = "en-US";
// Snapshot dates are local "YYYY-MM-DD" strings; format them as UTC midnight so
// the day never shifts.
const fmt = {
  weekday: new Intl.DateTimeFormat(LOCALE, { weekday: "short", timeZone: "UTC" }),
  month: new Intl.DateTimeFormat(LOCALE, { month: "short", timeZone: "UTC" }),
  monthYear: new Intl.DateTimeFormat(LOCALE, { month: "long", year: "numeric", timeZone: "UTC" }),
  full: new Intl.DateTimeFormat(LOCALE, { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }),
  time: new Intl.DateTimeFormat(LOCALE, { hour: "numeric", minute: "2-digit", timeZone: "UTC" }),
};

export function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const dateOf = (ymd) => new Date(`${ymd}T00:00:00Z`);

export function clock(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return fmt.time.format(new Date(Date.UTC(2000, 0, 1, h, m)));
}

export function timeRange(e) {
  if (e.allDay) return "All day";
  if (!e.start) return "";
  return e.end ? `${clock(e.start)} – ${clock(e.end)}` : clock(e.start);
}

/** First paragraph of the description, for the two-line blurb in the list. */
export function blurbOf(description) {
  const first = String(description || "").split(/\n\s*\n/)[0].replace(/\s+/g, " ").trim();
  return first.length > 280 ? `${first.slice(0, 277).replace(/\s+\S*$/, "")}…` : first;
}

function eventRow(e, i) {
  const d = dateOf(e.date);
  const where = e.venue
    ? `${escapeHtml(e.venue.name)}${e.venue.address ? `<span class="event-area">${escapeHtml(e.venue.address)}</span>` : ""}`
    : "";
  const meta = [
    `<div><dt>Time</dt><dd>${escapeHtml(timeRange(e))}</dd></div>`,
    where ? `<div><dt>Where</dt><dd>${where}</dd></div>` : "",
    e.price ? `<div><dt>Entry</dt><dd>${escapeHtml(e.price)}</dd></div>` : "",
  ].join("");
  const blurb = blurbOf(e.description);
  return (
    `<li class="event" data-id="${escapeHtml(e.id)}" data-date="${e.date}" data-hide-after="${escapeHtml(e.hideAfter)}" style="--i:${i}">` +
    `<div class="event-date" aria-hidden="true"><span class="event-wd">${fmt.weekday.format(d)}</span>` +
    `<span class="event-day">${d.getUTCDate()}</span><span class="event-mon">${fmt.month.format(d)}</span></div>` +
    `<div class="event-body"><h3 class="event-title"><button type="button" class="event-open" data-id="${escapeHtml(e.id)}">` +
    `<span class="visually-hidden">${fmt.full.format(d)}: </span>${escapeHtml(e.title)}</button></h3>` +
    (blurb ? `<p class="event-blurb">${escapeHtml(blurb)}</p>` : "") +
    `</div><dl class="event-meta">${meta}</dl><span class="event-arrow" aria-hidden="true">→</span></li>`
  );
}

export function sortEvents(events) {
  return [...events].sort(
    (a, b) => a.date.localeCompare(b.date) || (a.allDay === b.allDay ? 0 : a.allDay ? -1 : 1) || (a.start || "").localeCompare(b.start || "") || a.title.localeCompare(b.title),
  );
}

export function renderList(events) {
  if (!events.length) return `<p class="empty">Nothing on the books yet. Check back soon.</p>`;
  const groups = new Map();
  for (const e of sortEvents(events)) {
    const key = e.date.slice(0, 7);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  let i = 0;
  return [...groups]
    .map(([key, list]) => {
      const n = list.length;
      return (
        `<section class="month-group" data-month="${key}">` +
        `<h3 class="month-heading"><span>${fmt.monthYear.format(dateOf(`${key}-01`))}</span>` +
        `<span class="month-count">${n} ${n === 1 ? "event" : "events"}</span></h3>` +
        `<ol class="event-list">${list.map((e) => eventRow(e, i++)).join("")}</ol></section>`
      );
    })
    .join("");
}

/** JSON for a <script type="application/json"> block, safe against "</script>". */
export function scriptJson(data) {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
}

export function renderPage(template, snapshot) {
  if (!template.includes("<!--@events-->") || !template.includes("<!--@data-->")) {
    throw new Error("The page template is missing its <!--@events--> or <!--@data--> marker.");
  }
  const events = sortEvents(snapshot.events || []);
  const data = { version: snapshot.version, buildId: snapshot.buildId || null, generatedAt: snapshot.generatedAt, timeZone: snapshot.timeZone, events };
  return template
    .replace("<!--@events-->", () => renderList(events))
    .replace("<!--@data-->", () => `<script type="application/json" id="event-data">${scriptJson(data)}</script>`);
}
