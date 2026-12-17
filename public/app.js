// The main page is pre-rendered: the list view is already in the HTML and the
// same events are embedded as JSON (#event-data). This script hides events
// that have ended since the page was published, draws the calendar view and
// the event dialog, and filters every view as you type in the search box. The
// map view loads Leaflet and its map tiles when it's first opened; nothing else
// touches the network. An event's dialog has its own link, /?event=<id>, which
// opens it on load.

const data = readData();
const TZ = data.timeZone || "America/Los_Angeles";
const LOCALE = "en-US";
const fmt = {
  weekday: new Intl.DateTimeFormat(LOCALE, { weekday: "short" }),
  weekdayNarrow: new Intl.DateTimeFormat(LOCALE, { weekday: "narrow" }),
  monthYear: new Intl.DateTimeFormat(LOCALE, { month: "long", year: "numeric" }),
  full: new Intl.DateTimeFormat(LOCALE, { weekday: "long", month: "long", day: "numeric", year: "numeric" }),
  time: new Intl.DateTimeFormat(LOCALE, { hour: "numeric", minute: "2-digit" }),
  ymd: new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }),
};

const LINK_NAMES = {
  website: "Website",
  tickets: "Tickets",
  instagram: "Instagram",
  facebook: "Facebook",
  tiktok: "TikTok",
  youtube: "YouTube",
  spotify: "Spotify",
  bandcamp: "Bandcamp",
  email: "Email",
};

// "Today" is the date in the events' time zone, as a local Date for calendar maths.
const todayYmd = fmt.ymd.format(new Date());
const today = dateOf(todayYmd);
const now = Date.now();

/** "" for a placeholder an older build let through ("null", "N/A"). */
const real = (v) => (/^\s*(null|undefined|none|n\/?a|unknown|not listed|not specified)?\s*$/i.test(v || "") ? "" : v);
const events = (data.events || []).map((e) => ({
  ...e,
  price: real(e.price),
  description: real(e.description),
  venue: e.venue ? { ...e.venue, address: real(e.venue.address) } : null,
  d: dateOf(e.date),
}));
const byId = new Map(events.map((e) => [e.id, e]));
const upcoming = events.filter((e) => Date.parse(e.hideAfter) > now);

// Pre-rendered rows, kept so the calendar's day agenda can reuse them.
const rowById = new Map([...document.querySelectorAll("#list-view li.event")].map((li) => [li.dataset.id, li]));

const state = {
  view: initialView(),
  month: firstOfMonth(today),
  selected: today,
  mapDay: today, // the day the map view shows
  terms: [], // search words, folded; an event must contain all of them
  query: "", // the search as typed, for the status line
  towns: new Set(readStoredTowns()), // empty means every town
};

// ---------- helpers ----------

function readData() {
  try {
    return JSON.parse(document.getElementById("event-data")?.textContent || "{}");
  } catch {
    return {};
  }
}
function dateOf(ymd) {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function firstOfMonth(d) {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}
function sameDay(a, b) {
  return a && b && a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}
function dayKey(d) {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}
function clock(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return fmt.time.format(new Date(2000, 0, 1, h, m));
}
function timeRange(e) {
  if (e.allDay) return "All day";
  if (!e.start) return "";
  return e.end ? `${clock(e.start)} – ${clock(e.end)}` : clock(e.start);
}
function plural(n, word) {
  return `${n} ${n === 1 ? word : `${word}s`}`;
}

/** Tiny element builder: h("p", { class: "x" }, "text", child) */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
}

function readStoredView() {
  try {
    return localStorage.getItem("rt-view");
  } catch {
    return null;
  }
}
function initialView() {
  const views = ["list", "calendar", "map"];
  const fromHash = location.hash.slice(1);
  if (views.includes(fromHash)) return fromHash;
  const stored = readStoredView();
  return views.includes(stored) ? stored : "list";
}

// ---------- dialog ----------

const dialog = document.getElementById("event-dialog");

function linkName(l) {
  if (l.label) return l.label;
  if (l.kind === "website") {
    try {
      return new URL(l.url).hostname.replace(/^www\./, "");
    } catch {
      return "Website";
    }
  }
  return LINK_NAMES[l.kind] || "Link";
}

function openEvent(e) {
  document.getElementById("dlg-title").textContent = e.title;
  document.getElementById("dlg-when").textContent = [fmt.full.format(e.d), timeRange(e)].filter(Boolean).join(", ");
  document.getElementById("dlg-where").replaceChildren(
    ...(e.venue ? [e.venue.name, e.venue.address ? h("span", { class: "event-area" }, e.venue.address) : null].filter(Boolean) : []),
  );
  document.getElementById("dlg-price").textContent = e.price;
  document.getElementById("dlg-price-row").hidden = !e.price;
  const links = (e.links || []).map((l) =>
    h("a", { href: l.url, ...(l.url.startsWith("mailto:") ? {} : { target: "_blank", rel: "noopener" }) }, linkName(l)),
  );
  document.getElementById("dlg-links").replaceChildren(...links);
  document.getElementById("dlg-links-row").hidden = !links.length;
  document.getElementById("dlg-desc").textContent = e.description;
  dialog.dataset.id = e.id;
  setEventParam(e.id);
  if (!dialog.open) dialog.showModal();
}

dialog.addEventListener("click", (ev) => {
  if (ev.target === dialog) dialog.close(); // click on the backdrop
});
dialog.addEventListener("close", () => {
  delete dialog.dataset.id;
  setEventParam(null);
});

// ---------- sharing ----------

/** The page's own address, without the view or an open event. */
const siteUrl = () => `${location.origin}${location.pathname}`;
const eventUrl = (id) => `${siteUrl()}?event=${encodeURIComponent(id)}`;

/** Keeps the address bar on the open event, so it can be copied from there too. */
function setEventParam(id) {
  const url = new URL(location.href);
  if (id) url.searchParams.set("event", id);
  else url.searchParams.delete("event");
  if (url.href !== location.href) history.replaceState(null, "", url);
}

/** The device's share sheet where there is one, else the page's own share dialog. */
async function share(data) {
  if (navigator.share) {
    try {
      await navigator.share(data);
      return;
    } catch (err) {
      if (err?.name === "AbortError") return; // closed the share sheet
    }
  }
  openShareDialog(data);
}

const shareDialog = document.getElementById("share-dialog");
const shareUrl = document.getElementById("share-url");
const shareCopy = document.getElementById("share-copy");

function openShareDialog({ title, text, url }) {
  const q = encodeURIComponent;
  document.getElementById("share-what").textContent = title;
  document.getElementById("share-email").href = `mailto:?subject=${q(title)}&body=${q(`${text}\n\n${url}`)}`;
  document.getElementById("share-sms").href = `sms:?&body=${q(`${text} ${url}`)}`;
  document.getElementById("share-facebook").href = `https://www.facebook.com/sharer/sharer.php?u=${q(url)}`;
  document.getElementById("share-x").href = `https://x.com/intent/post?text=${q(text)}&url=${q(url)}`;
  shareUrl.value = url;
  shareCopy.textContent = "Copy link";
  shareDialog.showModal();
}

shareDialog.addEventListener("click", (ev) => {
  if (ev.target === shareDialog) shareDialog.close(); // click on the backdrop
});
shareUrl.addEventListener("focus", () => shareUrl.select());
shareCopy.addEventListener("click", async () => {
  let ok = false;
  try {
    await navigator.clipboard.writeText(shareUrl.value);
    ok = true;
  } catch {
    // Older browsers, or no clipboard permission.
    shareUrl.focus();
    shareUrl.select();
    try {
      ok = document.execCommand("copy");
    } catch {
      /* the link is selected, ready to copy by hand */
    }
  }
  shareCopy.textContent = ok ? "Copied" : "Copy the selected link";
});

document.getElementById("share-site").addEventListener("click", () => {
  share({ title: "Rogue Today", text: "Upcoming events from Rogue Today", url: siteUrl() });
});
document.getElementById("dlg-share").addEventListener("click", () => {
  const e = byId.get(dialog.dataset.id);
  if (!e) return;
  const when = [fmt.full.format(e.d), timeRange(e)].filter(Boolean).join(", ");
  share({ title: e.title, text: [e.title, when, e.venue?.name].filter(Boolean).join(" · "), url: eventUrl(e.id) });
});

/** Opens the event a shared link points to, if it's still listed. */
function openLinkedEvent() {
  const id = new URLSearchParams(location.search).get("event");
  if (!id) return;
  const e = byId.get(id);
  if (!e || Date.parse(e.hideAfter) <= now) {
    setEventParam(null);
    document.getElementById("search-status").textContent = "That event has ended or is no longer listed.";
    return;
  }
  state.month = firstOfMonth(e.d);
  state.selected = e.d;
  state.mapDay = e.d;
  renderCalendar();
  renderMap();
  openEvent(e);
}
document.addEventListener("click", (ev) => {
  const btn = ev.target.closest?.(".event-open[data-id], .chip[data-id]");
  const e = btn && byId.get(btn.dataset.id);
  if (e) openEvent(e);
});

// ---------- list view: drop what has ended since publishing ----------

function pruneList() {
  const root = document.getElementById("list-view");
  const keep = new Set(upcoming.map((e) => e.id));
  for (const [id, li] of rowById) {
    if (!keep.has(id)) li.remove();
    else if (li.dataset.date === todayYmd) li.querySelector(".event-wd").textContent = "Today";
  }
  let i = 0;
  for (const group of root.querySelectorAll(".month-group")) {
    const rows = group.querySelectorAll("li.event");
    if (!rows.length) {
      group.remove();
      continue;
    }
    group.querySelector(".month-count").textContent = plural(rows.length, "event");
    rows.forEach((li) => li.style.setProperty("--i", i++));
  }
  if (!root.querySelector("li.event")) root.replaceChildren(h("p", { class: "empty" }, "Nothing on the books yet. Check back soon."));
}

// ---------- search ----------

/** Lowercase without accents, so "cafe" finds "Café". */
function fold(text) {
  return String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}
for (const e of events) {
  e.text = fold([e.title, e.description, e.venue?.name, e.venue?.address, e.price, e.isFree ? "free" : "", ...(e.orgs || []).map((o) => o.name)].join(" "));
}
function matches(e) {
  return state.terms.every((t) => e.text.includes(t)) && (!state.towns.size || state.towns.has(e.town));
}

function applySearch(query) {
  state.terms = fold(query).split(/\s+/).filter(Boolean);
  state.query = query.trim();
  applyFilters();
}

/** "Medford", "Medford and Ashland", "Medford, Ashland and Talent". */
function listOf(items) {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

function applyFilters() {
  const root = document.getElementById("list-view");
  for (const [id, li] of rowById) li.classList.toggle("is-filtered", !matches(byId.get(id)));
  for (const group of root.querySelectorAll(".month-group")) {
    const n = group.querySelectorAll("li.event:not(.is-filtered)").length;
    group.classList.toggle("is-filtered", !n);
    group.querySelector(".month-count").textContent = plural(n, "event");
  }
  const found = upcoming.filter(matches).length;
  const where = state.towns.size ? ` in ${listOf(TOWNS.filter((t) => state.towns.has(t)))}` : "";
  const what = state.terms.length ? ` matching “${state.query}”` : "";
  // No result count, only a note when nothing matches.
  document.getElementById("search-status").textContent = !found && (what || where)
    ? `No events${what}${where}.`
    : "";
  renderCalendar();
  renderMap();
}

// ---------- filters ----------

/** The towns you can filter by. */
const TOWNS = ["Medford", "Grants Pass", "Ashland", "Talent", "Phoenix"];
/** Every town an address might name, so "Central Point" isn't read as somewhere else. */
const ALL_TOWNS = [...TOWNS, "Central Point", "Jacksonville", "Eagle Point", "Shady Cove", "Rogue River", "Gold Hill", "White City", "Williams", "Applegate", "Ruch"];
const townRes = ALL_TOWNS.map((t) => [t, new RegExp(`\\b${fold(t)}\\b`, "g")]);

/** The town named last in the text (an address ends with its town), or null. */
function lastTownIn(text) {
  const f = fold(text);
  let best = null;
  let at = -1;
  for (const [town, re] of townRes) {
    for (const m of f.matchAll(re)) if (m.index > at) [best, at] = [town, m.index];
  }
  return best;
}
for (const e of events) e.town = (e.venue && (lastTownIn(e.venue.address) || lastTownIn(e.venue.name))) || null;

function readStoredTowns() {
  try {
    const saved = JSON.parse(localStorage.getItem("rt-towns") || "[]");
    return Array.isArray(saved) ? saved.filter((t) => ["Medford", "Grants Pass", "Ashland", "Talent", "Phoenix"].includes(t)) : [];
  } catch {
    return [];
  }
}

const filtersButton = document.getElementById("filters-button");
const filtersPanel = document.getElementById("filters-panel");

function setTowns(towns) {
  state.towns = new Set(towns);
  try {
    localStorage.setItem("rt-towns", JSON.stringify([...state.towns]));
  } catch {
    /* storage unavailable: the choice just won't persist */
  }
  for (const box of filtersPanel.querySelectorAll("input[name=town]")) box.checked = state.towns.has(box.value);
  const count = document.getElementById("filters-count");
  count.textContent = String(state.towns.size);
  count.hidden = !state.towns.size;
  filtersButton.classList.toggle("is-active", state.towns.size > 0);
  filtersButton.setAttribute("aria-label", state.towns.size ? `Filters: ${listOf([...state.towns])}` : "Filters");
  document.getElementById("filters-clear").disabled = !state.towns.size;
  applyFilters();
}

function toggleFilters(open = filtersPanel.hidden) {
  filtersPanel.hidden = !open;
  filtersButton.setAttribute("aria-expanded", String(open));
}

document.getElementById("filters-towns").replaceChildren(
  ...TOWNS.map((t) =>
    h("label", { class: "filters-option" }, h("input", { type: "checkbox", name: "town", value: t }), h("span", {}, t)),
  ),
);
filtersPanel.addEventListener("change", (ev) => {
  if (ev.target.name !== "town") return;
  setTowns([...filtersPanel.querySelectorAll("input[name=town]:checked")].map((b) => b.value));
  if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: "instant" });
});
document.getElementById("filters-clear").addEventListener("click", () => setTowns([]));
filtersButton.addEventListener("click", () => toggleFilters());
document.addEventListener("click", (ev) => {
  if (!filtersPanel.hidden && !ev.target.closest(".filters")) toggleFilters(false);
});
document.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape" && !filtersPanel.hidden) {
    toggleFilters(false);
    filtersButton.focus();
  }
});

// ---------- calendar view ----------

function renderCalendar() {
  const { month } = state;
  document.getElementById("cal-title").textContent = fmt.monthYear.format(month);
  document.getElementById("cal-prev").disabled = month <= firstOfMonth(today);

  const byDay = new Map();
  for (const e of events.filter(matches)) {
    const k = dayKey(e.d);
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(e);
  }

  const grid = document.getElementById("cal-grid");
  const lead = month.getDay(); // weeks start on Sunday
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const weeks = Math.ceil((lead + daysInMonth) / 7);
  const start = new Date(month.getFullYear(), month.getMonth(), 1 - lead);

  const head = h("div", { class: "cal-row cal-weekdays", role: "row" });
  for (let d = 0; d < 7; d++) {
    const ref = new Date(start.getFullYear(), start.getMonth(), start.getDate() + d);
    head.append(
      h("div", { class: "cal-wd", role: "columnheader", "aria-label": fmt.full.format(ref).split(",")[0] },
        h("span", { class: "wd-short" }, fmt.weekday.format(ref)),
        h("span", { class: "wd-narrow" }, fmt.weekdayNarrow.format(ref))),
    );
  }

  const rows = [head];
  for (let w = 0; w < weeks; w++) {
    const row = h("div", { class: "cal-row", role: "row" });
    for (let d = 0; d < 7; d++) {
      const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + w * 7 + d);
      const list = byDay.get(dayKey(date)) || [];
      const outside = date.getMonth() !== month.getMonth();
      const past = date < today;
      const classes = ["cal-cell"];
      if (outside) classes.push("is-outside");
      if (past) classes.push("is-past");
      if (sameDay(date, today)) classes.push("is-today");
      if (sameDay(date, state.selected)) classes.push("is-selected");
      if (list.length) classes.push("has-events");

      const label = `${fmt.full.format(date)}, ${list.length ? plural(list.length, "event") : "no events"}`;
      row.append(
        h(
          "div",
          { class: classes.join(" "), role: "gridcell" },
          h("button", {
            type: "button",
            class: "cal-day",
            "aria-label": label,
            "aria-pressed": sameDay(date, state.selected) ? "true" : "false",
            disabled: outside || past,
            onclick: () => selectDay(date),
          }, String(date.getDate())),
          list.length && !outside
            ? h("ul", { class: "cal-chips" },
                list.map((e) => h("li", {},
                  h("button", { type: "button", class: "chip", "data-id": e.id },
                    h("span", { class: "chip-time" }, e.allDay ? "All day" : e.start ? clock(e.start) : ""),
                    h("span", { class: "chip-title" }, e.title)))))
            : null,
          list.length && !outside ? h("span", { class: "cal-dots", "aria-hidden": "true" }, list.map(() => h("i"))) : null,
        ),
      );
    }
    rows.push(row);
  }
  hidePop();
  grid.replaceChildren(...rows);
  renderAgenda();
}

function selectDay(date) {
  state.selected = date;
  renderCalendar();
}

function renderAgenda() {
  const root = document.getElementById("agenda");
  const d = state.selected;
  if (!d || d.getMonth() !== state.month.getMonth()) {
    root.replaceChildren();
    return;
  }
  const rows = events
    .filter((e) => sameDay(e.d, d) && matches(e))
    .map((e, i) => {
      const li = rowById.get(e.id)?.cloneNode(true);
      li?.style.setProperty("--i", i);
      return li;
    })
    .filter(Boolean);
  root.replaceChildren(
    h("h4", { class: "agenda-title" }, sameDay(d, today) ? `Today · ${fmt.full.format(d)}` : fmt.full.format(d)),
    rows.length
      ? h("ol", { class: "event-list agenda-list" }, rows)
      : h("p", { class: "empty" }, state.terms.length ? "Nothing matching on this day." : "Nothing listed on this day."),
  );
}

function changeMonth(delta) {
  const m = new Date(state.month.getFullYear(), state.month.getMonth() + delta, 1);
  state.month = m < firstOfMonth(today) ? firstOfMonth(today) : m;
  const first = events.find((e) => e.d.getMonth() === state.month.getMonth() && e.d.getFullYear() === state.month.getFullYear());
  state.selected = sameDay(firstOfMonth(today), state.month) ? today : first ? first.d : null;
  renderCalendar();
}

// ---------- calendar hover card ----------

// Hovering (or tabbing to) an event in a calendar day shows its details in a
// small card next to it; clicking still opens the full dialog.
const pop = h("div", { class: "chip-pop", role: "tooltip", id: "chip-pop", hidden: true });
document.body.append(pop);
let popFor = null;

function blurb(text, max = 180) {
  const first = String(text || "").split(/\n\s*\n/)[0].replace(/\s+/g, " ").trim();
  return first.length > max ? `${first.slice(0, max - 3).replace(/\s+\S*$/, "")}…` : first;
}

function showPop(chip) {
  const e = byId.get(chip.dataset.id);
  if (!e) return;
  popFor = chip;
  const parts = [
    h("p", { class: "chip-pop-when" }, [fmt.full.format(e.d).split(",")[0], timeRange(e)].filter(Boolean).join(" · ")),
    h("p", { class: "chip-pop-title" }, e.title),
    e.venue ? h("p", { class: "chip-pop-where" }, e.venue.name, e.venue.address ? h("span", {}, e.venue.address) : null) : null,
    e.price ? h("p", { class: "chip-pop-price" }, e.price) : null,
    e.description ? h("p", { class: "chip-pop-desc" }, blurb(e.description)) : null,
  ];
  // replaceChildren would print a null as the text "null".
  pop.replaceChildren(...parts.filter(Boolean));
  chip.setAttribute("aria-describedby", "chip-pop");
  pop.hidden = false;
  // Beside the chip, flipped left or above when it would run off the screen.
  const r = chip.getBoundingClientRect();
  const w = pop.offsetWidth;
  const ph = pop.offsetHeight;
  const gap = 8;
  let left = r.right + gap;
  if (left + w > window.innerWidth - gap) left = r.left - w - gap;
  if (left < gap) left = Math.min(Math.max(gap, r.left), window.innerWidth - w - gap);
  let top = r.top;
  if (top + ph > window.innerHeight - gap) top = Math.max(gap, window.innerHeight - ph - gap);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}

function hidePop() {
  popFor?.removeAttribute("aria-describedby");
  popFor = null;
  pop.hidden = true;
}

const calGrid = document.getElementById("cal-grid");
calGrid.addEventListener("pointerover", (ev) => {
  if (ev.pointerType !== "mouse") return; // touch taps open the dialog instead
  const chip = ev.target.closest?.(".chip[data-id]");
  if (chip && chip !== popFor) showPop(chip);
});
calGrid.addEventListener("pointerout", (ev) => {
  const chip = ev.target.closest?.(".chip[data-id]");
  if (chip && !chip.contains(ev.relatedTarget)) hidePop();
});
calGrid.addEventListener("focusin", (ev) => {
  const chip = ev.target.closest?.(".chip[data-id]");
  if (chip && chip.matches(":focus-visible")) showPop(chip);
});
calGrid.addEventListener("focusout", hidePop);
calGrid.addEventListener("click", hidePop);
window.addEventListener("scroll", hidePop, { passive: true });
document.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape" && popFor) hidePop();
});

// ---------- map view ----------

// Leaflet, pinned to a version with its integrity hashes, loaded the first time
// the map is shown.
const LEAFLET = "https://unpkg.com/leaflet@1.9.4/dist/";
const LEAFLET_SRI = {
  css: "sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=",
  js: "sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=",
};
/** Where the map starts, and sits on days with nothing to place: the Rogue Valley. */
const VALLEY = { center: [42.33, -123.0], zoom: 9 };

let leafletLoad = null;
function loadLeaflet() {
  leafletLoad ||= new Promise((resolve, reject) => {
    document.head.append(h("link", { rel: "stylesheet", href: `${LEAFLET}leaflet.css`, integrity: LEAFLET_SRI.css, crossorigin: "" }));
    document.head.append(
      h("script", {
        src: `${LEAFLET}leaflet.js`,
        integrity: LEAFLET_SRI.js,
        crossorigin: "",
        onload: () => resolve(window.L),
        onerror: () => {
          leafletLoad = null; // try again next time the map is opened
          reject(new Error("The map couldn't load."));
        },
      }),
    );
  });
  return leafletLoad;
}

const map = { L: null, view: null, layer: null, day: null };
const mapNote = document.getElementById("map-note");

async function initMap() {
  if (map.view) return true;
  try {
    map.L = await loadLeaflet();
  } catch (err) {
    showMapNote(`${err.message} Check your connection and try again.`);
    return false;
  }
  if (map.view) return true; // another call got here first
  const L = map.L;
  map.view = L.map("map", { zoomControl: true, scrollWheelZoom: false }).setView(VALLEY.center, VALLEY.zoom);
  // OpenStreetMap's own tiles need no key (CARTO's now do); styles.css grays them out.
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map.view);
  map.layer = L.layerGroup().addTo(map.view);
  // Scrolling the page shouldn't zoom the map; a click on it turns wheel zoom on.
  map.view.on("focus click", () => map.view.scrollWheelZoom.enable());
  map.view.on("blur", () => map.view.scrollWheelZoom.disable());
  return true;
}

function showMapNote(...content) {
  mapNote.replaceChildren(...content.filter(Boolean));
  mapNote.hidden = !content.filter(Boolean).length;
}

const ymdOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const lastDay = () => events.reduce((max, e) => (e.d > max ? e.d : max), today);

/** The day's events that are still on and match the search and towns, in time order. */
function eventsOn(day) {
  return events
    .filter((e) => sameDay(e.d, day) && Date.parse(e.hideAfter) > now && matches(e))
    .sort((a, b) => (a.allDay === b.allDay ? 0 : a.allDay ? -1 : 1) || (a.start || "").localeCompare(b.start || "") || a.title.localeCompare(b.title));
}

/** The next day after `day` with a matching event, or null. */
function nextDayWithEvents(day) {
  const later = events.filter((e) => e.d > day && Date.parse(e.hideAfter) > now && matches(e));
  return later.length ? later.reduce((min, e) => (e.d < min ? e.d : min), later[0].d) : null;
}

/** One banner per venue: each event's time and title, which open its details. */
function pinFor(venue, list) {
  const L = map.L;
  const card = h(
    "div",
    { class: "pin-card" },
    h("ul", { class: "pin-list" },
      list.map((e) => h("li", {},
        h("button", { type: "button", class: "pin-event", "data-id": e.id, title: `${e.title} at ${venue.name}` },
          h("span", { class: "pin-time" }, e.allDay ? "All day" : e.start ? clock(e.start) : ""),
          h("span", { class: "pin-title" }, e.title))))),
    h("span", { class: "pin-venue" }, venue.name),
  );
  const marker = L.marker([venue.lat, venue.lng], {
    icon: L.divIcon({ className: "map-pin", html: h("div", { class: "pin" }, card, h("span", { class: "pin-dot", "aria-hidden": "true" })), iconSize: [0, 0], iconAnchor: [0, 0] }),
    keyboard: false, // the buttons inside are the tab stops
    riseOnHover: true,
    title: "",
  });
  // Through Leaflet, so a drag that ends on a banner doesn't open it.
  marker.on("click", (ev) => {
    const btn = ev.originalEvent?.target?.closest?.(".pin-event[data-id]");
    const e = byId.get(btn ? btn.dataset.id : list[0].id);
    if (e) openEvent(e);
  });
  return marker;
}

async function renderMap() {
  if (state.view !== "map") return;
  const day = state.mapDay < today ? today : state.mapDay;
  state.mapDay = day;
  document.getElementById("map-title").textContent = sameDay(day, today) ? `Today · ${fmt.full.format(day).replace(/, \d{4}$/, "")}` : fmt.full.format(day);
  const input = document.getElementById("map-date");
  input.value = ymdOf(day);
  input.min = todayYmd;
  input.max = ymdOf(lastDay());
  document.getElementById("map-prev").disabled = !(day > today);
  document.getElementById("map-today").disabled = sameDay(day, today);

  const list = eventsOn(day);
  const placed = new Map(); // by venue position
  const unplaced = [];
  for (const e of list) {
    const v = e.venue;
    if (v && Number.isFinite(v.lat) && Number.isFinite(v.lng)) {
      const k = `${v.lat},${v.lng}`;
      if (!placed.has(k)) placed.set(k, { venue: v, list: [] });
      placed.get(k).list.push(e);
    } else unplaced.push(e);
  }

  // Events with no place on the map are listed under it.
  const root = document.getElementById("map-unplaced");
  root.replaceChildren(
    ...(unplaced.length
      ? [
          h("h4", { class: "agenda-title" }, placed.size ? "Also on this day" : "On this day", h("span", { class: "month-count" }, "Not on the map")),
          h("ol", { class: "event-list agenda-list" },
            unplaced.map((e, i) => {
              const li = rowById.get(e.id)?.cloneNode(true);
              li?.style.setProperty("--i", i);
              return li;
            }).filter(Boolean)),
        ]
      : []),
  );

  if (!(await initMap())) return;
  if (state.view !== "map" || !sameDay(state.mapDay, day)) return; // moved on while Leaflet loaded
  map.view.invalidateSize();
  map.layer.clearLayers();
  for (const { venue, list: here } of placed.values()) map.layer.addLayer(pinFor(venue, here));

  const next = nextDayWithEvents(day);
  if (!list.length) {
    showMapNote(
      h("p", {}, state.terms.length || state.towns.size ? "Nothing matching on this day." : "Nothing listed on this day."),
      next ? h("button", { type: "button", class: "map-note-next", onclick: () => setMapDay(next) }, `Next: ${fmt.full.format(next).replace(/, \d{4}$/, "")} →`) : null,
    );
  } else if (!placed.size) showMapNote(h("p", {}, "None of this day's events have a place on the map yet; they're listed below."));
  else showMapNote();

  // Frame the day's events when the day or the filters change, not on every redraw.
  const key = `${ymdOf(day)}|${[...placed.keys()].join(";")}`;
  if (key === map.day) return;
  map.day = key;
  if (!placed.size) map.view.setView(VALLEY.center, VALLEY.zoom);
  else {
    const bounds = map.L.latLngBounds([...placed.values()].map((p) => [p.venue.lat, p.venue.lng]));
    // Room above each point for its banner.
    map.view.fitBounds(bounds, { paddingTopLeft: [60, 140], paddingBottomRight: [60, 30], maxZoom: 15 });
  }
}

function setMapDay(day) {
  state.mapDay = day < today ? today : day;
  renderMap();
}

// ---------- view switching ----------

function setView(view) {
  state.view = view;
  for (const btn of document.querySelectorAll("[data-view]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.view === view));
  }
  document.getElementById("list-view").hidden = view !== "list";
  document.getElementById("calendar-view").hidden = view !== "calendar";
  document.getElementById("map-view").hidden = view !== "map";
  if (view === "map") renderMap();
  history.replaceState(null, "", `#${view}`);
  try {
    localStorage.setItem("rt-view", view);
  } catch {
    /* storage unavailable: the choice just won't persist */
  }
}

// ---------- boot ----------

document.getElementById("today-label").textContent = fmt.full.format(today);
document.getElementById("year").textContent = String(today.getFullYear());

for (const btn of document.querySelectorAll("[data-view]")) {
  btn.addEventListener("click", () => setView(btn.dataset.view));
}
document.getElementById("cal-prev").addEventListener("click", () => changeMonth(-1));
document.getElementById("cal-next").addEventListener("click", () => changeMonth(1));
document.getElementById("cal-today").addEventListener("click", () => {
  state.month = firstOfMonth(today);
  state.selected = today;
  renderCalendar();
});

document.getElementById("map-prev").addEventListener("click", () => setMapDay(addDays(state.mapDay, -1)));
document.getElementById("map-next").addEventListener("click", () => setMapDay(addDays(state.mapDay, 1)));
document.getElementById("map-today").addEventListener("click", () => setMapDay(today));
document.getElementById("map-date").addEventListener("change", (ev) => {
  if (/^\d{4}-\d{2}-\d{2}$/.test(ev.target.value)) setMapDay(dateOf(ev.target.value));
});

const search = document.getElementById("search");
search.form.addEventListener("submit", (ev) => {
  ev.preventDefault();
  search.blur(); // closes the keyboard on phones
});
search.addEventListener("input", () => {
  applySearch(search.value);
  // Results start at the top of the list, under the sticky bar.
  if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: "instant" });
});
search.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape" && search.value) {
    search.value = "";
    applySearch("");
  }
});
// "/" jumps to the search box, unless you're already typing somewhere.
document.addEventListener("keydown", (ev) => {
  if (ev.key !== "/" || ev.metaKey || ev.ctrlKey || ev.altKey || dialog.open) return;
  if (ev.target.closest?.("input, textarea, select, [contenteditable]")) return;
  ev.preventDefault();
  search.focus();
});

pruneList();
setTowns(state.towns); // also applies the search below, if any
if (search.value) applySearch(search.value); // a value the browser restored
renderCalendar();
setView(state.view);
openLinkedEvent();
document.documentElement.classList.add("is-ready");
