// Admin dashboard: Google sign-in via Firebase Auth, admin check via Firestore,
// then the review queue, events, site publishing, discovery and API keys.
//
// This page only decides what to *show*. The real protection is in
// firestore.rules (admins can read) and the `admin` Cloud Function (every
// write goes through it and checks the caller is an admin).

import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  connectAuthEmulator,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import {
  collection,
  connectFirestoreEmulator,
  doc,
  documentId,
  getDoc,
  getDocs,
  getFirestore,
  limit,
  orderBy,
  query,
  Timestamp,
  where,
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { connectFunctionsEmulator, getFunctions, httpsCallable } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-functions.js";

const TZ = "America/Los_Angeles";
const $ = (id) => document.getElementById(id);
const onLocalhost = ["localhost", "127.0.0.1"].includes(location.hostname);

function show(state) {
  for (const el of document.querySelectorAll("[data-state]")) {
    el.hidden = el.dataset.state !== state;
  }
}

function showError(message) {
  $("error-text").textContent = message;
  show("error");
}

function setUserChip(user) {
  $("user-chip").hidden = !user;
  if (!user) return;
  $("user-email").textContent = user.email || user.displayName || "Signed in";
  const photo = $("user-photo");
  if (user.photoURL) {
    photo.src = user.photoURL;
    photo.hidden = false;
  } else {
    photo.hidden = true;
  }
}

/** Firebase Hosting serves the project's web config at this reserved URL. */
async function loadConfig() {
  const res = await fetch("/__/firebase/init.json");
  if (!res.ok) throw new Error(`Couldn't load Firebase config (HTTP ${res.status}).`);
  return res.json();
}

async function isAdmin(db, user) {
  if (!user.email || !user.emailVerified) return false;
  // Our rules always let you read your own entry (it either exists or not), so a
  // permission error means the rules in firestore.rules aren't deployed.
  const snap = await getDoc(doc(db, "admins", user.email.toLowerCase()));
  return snap.exists();
}

// ---------- small helpers ----------

/** Tiny element builder: h("p", { class: "x" }, "text", child) */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
}

const fmt = {
  when: new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }),
  day: new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric" }),
  stamp: new Intl.DateTimeFormat("en-US", { timeZone: TZ, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }),
  ymd: new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }),
  hm: new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
  time: new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }),
};
/** An org kind as text: "foodTruck" reads "food truck". */
const kindText = (k) => (k === "foodTruck" ? "food truck" : k);
const toDate = (t) => (t?.toDate ? t.toDate() : t ? new Date(t) : null);
const stamp = (t) => (t ? fmt.stamp.format(toDate(t)) : "never");

function whenText(e) {
  const s = toDate(e.startsAt);
  if (!s) return "";
  if (e.allDay) return `${fmt.day.format(s)}, all day`;
  const end = toDate(e.endsAt);
  return end ? `${fmt.when.format(s)} – ${fmt.time.format(end)}` : fmt.when.format(s);
}

let toastTimer;
function toast(message, kind = "ok") {
  const el = $("toast");
  el.textContent = message;
  el.dataset.kind = kind;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), kind === "error" ? 10000 : 4000);
}

function errorText(err) {
  const details = Array.isArray(err?.details) ? ` ${err.details.join("; ")}` : "";
  return `${err?.message || err}${details}`;
}

/** Disables a button while an async action runs, and reports errors. */
async function busy(btn, label, fn) {
  const before = btn?.textContent;
  if (btn) {
    btn.disabled = true;
    btn.textContent = label;
  }
  try {
    return await fn();
  } catch (err) {
    console.error(err);
    toast(errorText(err), "error");
    return undefined;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = before;
    }
  }
}

async function copy(text, btn) {
  await navigator.clipboard.writeText(text);
  if (btn) {
    const before = btn.textContent;
    btn.textContent = "Copied";
    setTimeout(() => (btn.textContent = before), 1500);
  }
}

// ---------- dashboard ----------

function startDashboard(db, functions) {
  const call = async (action, data = {}) => (await httpsCallable(functions, "admin", { timeout: 300000 })({ action, ...data })).data;
  // Venues are orgs too (kind "venue").
  const cache = { orgs: new Map(), links: new Map() };

  async function loadPlaces() {
    const orgs = await getDocs(collection(db, "organizations"));
    cache.orgs = new Map(orgs.docs.map((d) => [d.id, { id: d.id, ...d.data() }]));
  }

  /** Links by id, fetched 30 at a time in parallel and cached. */
  async function loadLinks(ids) {
    const missing = [...new Set(ids.filter((id) => id && !cache.links.has(id)))];
    const chunks = [];
    for (let i = 0; i < missing.length; i += 30) chunks.push(missing.slice(i, i + 30));
    const snaps = await Promise.all(chunks.map((c) => getDocs(query(collection(db, "links"), where(documentId(), "in", c)))));
    for (const snap of snaps) for (const d of snap.docs) cache.links.set(d.id, { id: d.id, ...d.data() });
    return ids.map((id) => cache.links.get(id)).filter(Boolean);
  }

  /** Where an event is: its venue's name and address. */
  const venueText = (e) => {
    const v = cache.orgs.get(e.venueId);
    return v ? [v.name, v.address].filter(Boolean).join(", ") : "Unknown venue";
  };
  /** Who's on an event, without listing its vendors: a market's list is never complete. */
  /** Sellers at an event: vendors and food trucks. */
  const isSeller = (o) => o?.kind === "vendor" || o?.kind === "foodTruck";
  const hasVendors = (e) => Boolean(e.hasVendors) || (e.orgIds || []).filter((id) => isSeller(cache.orgs.get(id))).length >= 2;
  /** The acts to show on an event: with vendors, everyone but them, since a market's vendor list is never complete. */
  const actNames = (e) =>
    (e.orgIds || [])
      .filter((id) => id !== e.venueId && id !== e.organizerId)
      .map((id) => cache.orgs.get(id))
      .filter((o) => o && !(hasVendors(e) && isSeller(o)))
      .map((o) => o.name)
      .join(", ");
  const organizerName = (e) => cache.orgs.get(e.organizerId)?.name || "";
  const withText = (e) =>
    [organizerName(e) ? `By ${organizerName(e)}` : "", actNames(e) ? `With ${actNames(e)}` : "", hasVendors(e) ? "Has vendors" : ""].filter(Boolean).join(" · ");
  const sourceText = (e) => {
    const s = e.source || {};
    if (s.type === "ai") return `AI${s.app ? ` (${s.app})` : ""}`;
    if (s.type === "api") return "API";
    return s.type === "admin" ? "Admin" : s.type || "?";
  };
  const statusPill = (status) => h("span", { class: `admin-pill is-${status}` }, status);
  const lineupPill = (e) => (e.lineup ? h("span", { class: "admin-pill is-lineup", title: "Discovery will look for its vendors and artists" }, "lineup") : null);
  const lineupButton = (e, refresh) =>
    h(
      "button",
      {
        type: "button",
        class: "admin-btn admin-btn-small admin-btn-quiet",
        title: "Many vendors or artists: have discovery find them all",
        onclick: (ev) =>
          busy(ev.target, "…", async () => {
            await call("setEventLineup", { id: e.id, lineup: !e.lineup });
            toast(e.lineup ? "Lineup flag cleared." : "Flagged. Discovery will look for its vendors and artists first.");
            await refresh();
          }),
      },
      e.lineup ? "Unflag lineup" : "Find lineup",
    );

  // ----- tabs -----
  const loaders = {};
  function openTab(name) {
    for (const b of document.querySelectorAll("[data-tab]")) b.setAttribute("aria-pressed", String(b.dataset.tab === name));
    for (const p of document.querySelectorAll("[data-tab-panel]")) p.hidden = p.dataset.tabPanel !== name;
    history.replaceState(null, "", `#${name}`);
    loaders[name]?.();
  }
  for (const b of document.querySelectorAll("[data-tab]")) b.addEventListener("click", () => openTab(b.dataset.tab));
  for (const b of document.querySelectorAll("[data-refresh]")) b.addEventListener("click", () => loaders.review());

  // ----- review queue -----
  let reviewIds = []; // the queue as last shown, for Approve all
  const showApproveAll = (ids) => {
    reviewIds = ids;
    $("approve-all").disabled = !ids.length;
    $("approve-all").textContent = ids.length ? `Approve all ${ids.length}` : "Approve all";
  };
  $("approve-all").addEventListener("click", (ev) => {
    const ids = reviewIds;
    if (!ids.length || !confirm(`Approve all ${ids.length} events waiting for review? They go live at the next publish.`)) return;
    busy(ev.target, "Approving…", async () => {
      const r = await call("approveEvents", { ids });
      toast(`Approved ${r.approved} event${r.approved === 1 ? "" : "s"}${r.skipped ? ` (${r.skipped} had already left the queue)` : ""}. They go live at the next publish.`);
    }).then(() => loaders.review()); // after busy() puts the button back, so the new count shows
  });

  loaders.review = async () => {
    const root = $("review-list");
    if (!root.children.length) root.replaceChildren(h("p", { class: "admin-empty-line" }, "Loading the queue…"));
    try {
      await loadPlaces();
      const snap = await getDocs(query(collection(db, "events"), where("status", "==", "pending")));
      const events = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (toDate(a.startsAt)?.getTime() || 0) - (toDate(b.startsAt)?.getTime() || 0));
      // Every card's links in one go, rather than a round trip per card.
      await loadLinks(events.flatMap((e) => e.linkIds || []));
      $("review-count").textContent = String(events.length);
      $("review-count").hidden = !events.length;
      showApproveAll(events.map((e) => e.id));
      if (!events.length) {
        root.replaceChildren(h("p", { class: "admin-empty-line" }, "Nothing waiting. Run discovery to find more events."));
        return;
      }
      const cards = [];
      for (const e of events) {
        const links = await loadLinks(e.linkIds || []);
        const card = h(
          "article",
          { class: "admin-card" },
          h("p", { class: "admin-kicker" }, whenText(e)),
          h("h3", { class: "admin-card-title" }, e.title, " ", lineupPill(e)),
          h("p", { class: "admin-card-meta" }, venueText(e)),
          withText(e) ? h("p", { class: "admin-card-meta" }, withText(e)) : null,
          e.price?.text ? h("p", { class: "admin-card-meta" }, e.price.text) : null,
          e.description ? h("p", { class: "admin-card-desc" }, e.description) : null,
          links.length ? h("p", { class: "admin-card-links" }, links.map((l) => h("a", { href: l.url, target: "_blank", rel: "noopener" }, l.label || l.kind))) : null,
          h(
            "p",
            { class: "admin-card-source" },
            `${sourceText(e)}${e.source?.confidence != null ? ` · confidence ${Math.round(e.source.confidence * 100)}%` : ""} · `,
            e.source?.url ? h("a", { href: e.source.url, target: "_blank", rel: "noopener" }, "where it was found") : "no source link",
          ),
          h(
            "div",
            { class: "admin-actions" },
            h("button", { type: "button", class: "admin-btn admin-btn-small admin-btn-signal", onclick: (ev) => setStatus(ev.target, e.id, "approved") }, "Approve"),
            h("button", { type: "button", class: "admin-btn admin-btn-small", onclick: () => openEditor(e) }, "Edit"),
            lineupButton(e, () => loaders.review()),
            h("button", { type: "button", class: "admin-btn admin-btn-small admin-btn-quiet", onclick: (ev) => setStatus(ev.target, e.id, "rejected") }, "Reject"),
          ),
        );
        cards.push(card);
      }
      root.replaceChildren(...cards);
    } catch (err) {
      showApproveAll([]);
      root.replaceChildren(h("p", { class: "admin-error" }, errorText(err)));
    }
  };

  async function setStatus(btn, id, status) {
    await busy(btn, "…", async () => {
      await call("setEventStatus", { id, status });
      toast(status === "approved" ? "Approved. It goes live at the next publish." : `Marked ${status}.`);
      await Promise.all([loaders.review(), $("events-body").isConnected && !document.querySelector('[data-tab-panel="events"]').hidden ? loaders.events() : null]);
    });
  }

  // ----- events -----
  loaders.events = async () => {
    const body = $("events-body");
    try {
      await loadPlaces();
      const since = Timestamp.fromDate(new Date(Date.now() - 24 * 60 * 60 * 1000));
      const snap = await getDocs(query(collection(db, "events"), where("startsAt", ">=", since), orderBy("startsAt"), limit(500)));
      const filter = $("events-filter").value;
      const events = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((e) => filter === "all" || (filter === "lineup" ? e.lineup : e.status === filter));
      body.replaceChildren(
        ...(events.length
          ? events.map((e) =>
              h(
                "tr",
                {},
                h("td", { class: "admin-nowrap" }, whenText(e)),
                h("td", {}, e.title, " ", lineupPill(e)),
                h("td", {}, venueText(e)),
                h("td", {}, sourceText(e)),
                h("td", {}, statusPill(e.status)),
                h(
                  "td",
                  { class: "admin-nowrap" },
                  h("button", { type: "button", class: "admin-btn admin-btn-small", onclick: () => openEditor(e) }, "Edit"),
                  " ",
                  lineupButton(e, () => loaders.events()),
                ),
              ),
            )
          : [h("tr", {}, h("td", { colspan: 6, class: "admin-empty-line" }, "No events."))]),
      );
    } catch (err) {
      body.replaceChildren(h("tr", {}, h("td", { colspan: 6, class: "admin-error" }, errorText(err))));
    }
  };
  $("events-filter").addEventListener("change", () => loaders.events());
  $("new-event").addEventListener("click", () => openEditor(null));

  // ----- event editor -----
  const editor = $("event-editor");
  const form = $("event-form");
  let editing = null;

  function linkRow(l = {}) {
    const kinds = ["tickets", "website", "instagram", "facebook", "tiktok", "youtube", "spotify", "bandcamp", "email", "other"];
    const row = h(
      "div",
      { class: "admin-link-row" },
      h("select", { "data-k": "kind" }, kinds.map((k) => h("option", { value: k, selected: l.kind === k }, k))),
      h("input", { "data-k": "url", placeholder: "https://…", value: l.url || "" }),
      h("input", { "data-k": "label", placeholder: "Label (optional)", value: l.label || "" }),
      h("button", { type: "button", class: "admin-btn admin-btn-small admin-btn-quiet", "aria-label": "Remove link", onclick: () => row.remove() }, "✕"),
    );
    return row;
  }
  $("add-link").addEventListener("click", () => $("editor-links").append(linkRow()));

  /** Venues: orgs of kind venue, then other orgs with an address (a vendor's shop). */
  function fillVenueSelect(selected) {
    const byName = (a, b) => a.name.localeCompare(b.name);
    const option = (p) => h("option", { value: p.id, selected: p.id === selected }, p.address ? `${p.name} (${p.address})` : p.name);
    const all = [...cache.orgs.values()].sort(byName);
    const venues = all.filter((o) => o.kind === "venue");
    const others = all.filter((o) => o.kind !== "venue" && (o.address || o.id === selected));
    $("editor-venue").replaceChildren(
      h("option", { value: "" }, "Choose a venue…"),
      h("optgroup", { label: "Venues" }, venues.map(option)),
      others.length ? h("optgroup", { label: "Other orgs with a place" }, others.map(option)) : "",
      h("option", { value: "__new" }, "New venue…"),
    );
    $("editor-new-venue").hidden = true;
  }
  $("editor-venue").addEventListener("change", (ev) => ($("editor-new-venue").hidden = ev.target.value !== "__new"));

  async function openEditor(e) {
    editing = e;
    await loadPlaces();
    form.reset();
    $("editor-error").hidden = true;
    $("editor-title").textContent = e ? "Edit event" : "Add event";
    fillVenueSelect(e?.venueId);
    $("org-names").replaceChildren(...[...cache.orgs.values()].map((o) => h("option", { value: o.name })));
    $("editor-links").replaceChildren();
    if (e) {
      const s = toDate(e.startsAt);
      const end = toDate(e.endsAt);
      form.title.value = e.title;
      form.date.value = fmt.ymd.format(s);
      form.allDay.checked = Boolean(e.allDay);
      form.start.value = e.allDay ? "" : fmt.hm.format(s);
      form.end.value = end && !e.allDay ? fmt.hm.format(end) : "";
      form.organizer.value = organizerName(e);
      form.orgs.value = actNames(e);
      form.hasVendors.checked = hasVendors(e);
      form.price.value = e.price?.text || "";
      form.description.value = e.description || "";
      form.image.value = e.image || "";
      form.status.value = e.status;
      form.lineup.checked = Boolean(e.lineup);
      const links = await loadLinks(e.linkIds || []);
      // Older AI events kept the page they were found on only as their source; saving attaches it.
      if (!links.length && e.source?.url) links.push({ kind: "website", url: e.source.url, label: "More info" });
      for (const l of links) $("editor-links").append(linkRow(l));
    } else {
      form.status.value = "approved";
    }
    editor.showModal();
  }
  $("editor-cancel").addEventListener("click", () => editor.close());

  function addDay(ymd) {
    const [y, m, d] = ymd.split("-").map(Number);
    const next = new Date(Date.UTC(y, m - 1, d + 1));
    return next.toISOString().slice(0, 10);
  }

  /** An org typed by name: the one we have by that name, else a new one. */
  const orgRef = (name) => {
    if (!name) return null;
    const known = [...cache.orgs.values()].find((o) => o.name.toLowerCase() === name.toLowerCase());
    return known ? { id: known.id } : { name };
  };

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const f = form;
    const allDay = f.allDay.checked || !f.start.value;
    const event = {
      title: f.title.value,
      startsAt: allDay ? f.date.value : `${f.date.value}T${f.start.value}`,
      allDay,
      description: f.description.value,
      price: f.price.value,
      image: f.image.value || undefined,
      lineup: f.lineup.checked,
      hasVendors: f.hasVendors.checked,
      links: [...$("editor-links").querySelectorAll(".admin-link-row")]
        .map((r) => ({ kind: r.querySelector('[data-k="kind"]').value, url: r.querySelector('[data-k="url"]').value.trim(), label: r.querySelector('[data-k="label"]').value.trim() }))
        .filter((l) => l.url),
      organizer: orgRef(f.organizer.value.trim()) || undefined,
      orgs: f.orgs.value
        .split(",")
        .map((s) => orgRef(s.trim()))
        .filter(Boolean),
    };
    if (!allDay && f.end.value) {
      // An end time before the start time means it runs past midnight.
      event.endsAt = `${f.end.value <= f.start.value ? addDay(f.date.value) : f.date.value}T${f.end.value}`;
    }
    const venueId = f.venueId.value;
    if (venueId === "__new") event.venue = { name: f.venueName.value, address: f.venueAddress.value };
    else if (venueId) event.venue = { id: venueId };
    else {
      $("editor-error").textContent = "Choose a venue, or add a new one.";
      $("editor-error").hidden = false;
      return;
    }
    const submit = form.querySelector('[type="submit"]');
    const ok = await busy(submit, "Saving…", async () => {
      await call("saveEvent", { id: editing?.id, event, status: f.status.value });
      return true;
    });
    if (!ok) return;
    editor.close();
    toast("Saved.");
    loaders.review();
    loaders.events();
  });

  // ----- venues, orgs and the network graph -----
  // All three read one snapshot from the `getGraph` action: every org with its
  // counts and links, and the edges (shared events) between them. The Orgs
  // tab lists every org, venues included.
  let graphData = null;
  let graphLoadedAt = 0;
  async function loadGraph(force = false) {
    if (force || !graphData || Date.now() - graphLoadedAt > 60000) {
      graphData = await call("getGraph");
      graphLoadedAt = Date.now();
      graphData.byKey = new Map(graphData.nodes.map((n) => [n.key, n]));
    }
    return graphData;
  }
  const nodeKind = (n) => n.kind || "org";
  const restText = (n) => n.rest || (n.discovery.checks ? `searched ${stamp(n.discovery.checkedAt)}` : "not searched yet");

  /** Partners of a node with their shared events, from getNetwork, as a list. */
  async function partnersList(n) {
    const net = await call("getNetwork", { type: n.type, id: n.id });
    return net.partners.length
      ? h(
          "ul",
          { class: "admin-changes" },
          net.partners.map((p) =>
            h("li", {}, h("strong", {}, p.name), ` (${kindText(p.kind) || "org"}), ${p.sharedEvents} shared: `, p.recent.map((e) => `${e.title} ${e.date}`).join("; ")),
          ),
        )
      : h("p", { class: "admin-empty-line" }, "No partners yet.");
  }

  async function changeLead(btn, n, change) {
    if (change === "retire" && !confirm(`Retire ${n.name}? Discovery stops suggesting it, its pending discovered events are rejected, new ones with it are refused, and its approved events leave the site at the next publish.`)) return;
    await busy(btn, "…", async () => {
      const r = await call("setLeadStatus", { type: n.type, id: n.id, change });
      toast(change === "retire" ? `Retired. ${r.rejected || 0} pending event${r.rejected === 1 ? "" : "s"} rejected.` : "Restored.");
      await loadGraph(true);
      rerenderPlaces();
      loaders.review();
    });
  }

  const placeSort = { orgs: { key: "upcoming", dir: -1 } };
  const sorters = {
    name: (a, b) => a.name.localeCompare(b.name),
    upcoming: (a, b) => a.upcoming - b.upcoming,
    events: (a, b) => a.events - b.events,
    partners: (a, b) => a.partners - b.partners,
    next: (a, b) => (a.next?.date || "9999").localeCompare(b.next?.date || "9999"),
    rest: (a, b) => restText(a).localeCompare(restText(b)),
  };

  function renderPlaces(tab) {
    const panel = document.querySelector(`[data-tab-panel="${tab}"]`);
    const body = panel.querySelector("[data-body]");
    const q = panel.querySelector("[data-search]").value.trim().toLowerCase();
    const show = panel.querySelector("[data-show]").value;
    const kind = panel.querySelector("[data-kind]")?.value || "";
    const { key, dir } = placeSort[tab];
    const all = graphData.nodes;
    const rows = all
      .filter((n) => !q || n.name.toLowerCase().includes(q) || (n.address || "").toLowerCase().includes(q))
      .filter((n) => !kind || n.kind === kind)
      .filter((n) => ({ upcoming: n.upcoming > 0, none: n.events === 0, retired: n.rest === "retired" })[show] ?? true)
      .sort((a, b) => sorters[key](a, b) * dir || a.name.localeCompare(b.name));
    panel.querySelector("[data-count]").textContent = rows.length === all.length ? `(${all.length})` : `(${rows.length} of ${all.length})`;
    for (const th of panel.querySelectorAll("th[data-sort]")) th.dataset.dir = th.dataset.sort === key ? (dir > 0 ? "asc" : "desc") : "";
    if (!rows.length) {
      body.replaceChildren(h("tr", {}, h("td", { colspan: 7, class: "admin-empty-line" }, "Nothing matches.")));
      return;
    }
    body.replaceChildren(
      ...rows.flatMap((n) => {
        const detail = h("tr", { class: "admin-lead-detail", hidden: true }, h("td", { colspan: 7 }));
        const toggle = (ev) =>
          busy(ev.target, "…", async () => {
            if (!detail.hidden) return void (detail.hidden = true);
            detail.firstChild.replaceChildren(await partnersList(n));
            detail.hidden = false;
          });
        const small = (text, onclick, quiet = true) => h("button", { type: "button", class: `admin-btn admin-btn-small${quiet ? " admin-btn-quiet" : ""}`, onclick }, text);
        return [
          h(
            "tr",
            {},
            h(
              "td",
              {},
              h("strong", {}, n.name),
              " ",
              h("span", { class: "admin-muted" }, [kindText(nodeKind(n)), n.address].filter(Boolean).join(" · ")),
              n.links.length
                ? h("span", { class: "admin-place-links" }, n.links.map((l) => h("a", { href: l.url.includes("@") && !l.url.startsWith("http") ? `mailto:${l.url}` : l.url, target: "_blank", rel: "noopener" }, l.kind)))
                : null,
            ),
            h("td", {}, String(n.upcoming)),
            h("td", {}, String(n.events)),
            h("td", {}, n.partners ? small(String(n.partners), toggle) : "0"),
            h("td", {}, n.next ? h("span", {}, h("span", { class: "admin-nowrap" }, n.next.date), " ", h("span", { class: "admin-muted" }, n.next.title)) : ""),
            h("td", { class: "admin-muted" }, restText(n)),
            h(
              "td",
              { class: "admin-nowrap" },
              small("Edit", () => openPlaceEditor(n.kind, n), false),
              small("Graph", () => {
                graphFocus = n.key;
                openTab("network");
              }),
              n.rest === "retired" ? small("Restore", (ev) => changeLead(ev.target, n, "restore")) : small("Retire", (ev) => changeLead(ev.target, n, "retire")),
            ),
          ),
          detail,
        ];
      }),
    );
  }
  function rerenderPlaces() {
    if (!document.querySelector('[data-tab-panel="orgs"]').hidden) renderPlaces("orgs");
    if (!document.querySelector('[data-tab-panel="network"]').hidden) graph.load();
  }

  {
    const tab = "orgs";
    const panel = document.querySelector(`[data-tab-panel="${tab}"]`);
    const body = panel.querySelector("[data-body]");
    loaders[tab] = async () => {
      try {
        if (!graphData) body.replaceChildren(h("tr", {}, h("td", { colspan: 7, class: "admin-empty-line" }, "Loading…")));
        await loadGraph();
        renderPlaces(tab);
      } catch (err) {
        body.replaceChildren(h("tr", {}, h("td", { colspan: 7, class: "admin-error" }, errorText(err))));
      }
    };
    let timer;
    panel.querySelector("[data-search]").addEventListener("input", () => {
      clearTimeout(timer);
      timer = setTimeout(() => graphData && renderPlaces(tab), 150);
    });
    for (const sel of panel.querySelectorAll("select")) sel.addEventListener("change", () => graphData && renderPlaces(tab));
    for (const th of panel.querySelectorAll("th[data-sort]")) {
      th.addEventListener("click", () => {
        const s = placeSort[tab];
        s.dir = s.key === th.dataset.sort ? -s.dir : th.dataset.sort === "name" || th.dataset.sort === "next" ? 1 : -1;
        s.key = th.dataset.sort;
        if (graphData) renderPlaces(tab);
      });
    }
    panel.querySelector("[data-new]").addEventListener("click", () => openPlaceEditor(panel.querySelector("[data-kind]").value || "performer", null));
  }

  // ----- duplicate orgs -----
  // Pairs the server thinks are one place or org (places by address, name or
  // handle; the rest by name or handle); merging points everything at the
  // one kept and rejects any event that's then listed twice.
  async function showDupes(btn) {
    const panel = document.querySelector('[data-tab-panel="orgs"]');
    const box = panel.querySelector("[data-dupes]");
    const res = await busy(btn, "Looking…", async () => {
      await loadGraph();
      const [places, others] = await Promise.all([call("findDuplicates", { type: "venue" }), call("findDuplicates", { type: "org" })]);
      return { pairs: [...places.pairs, ...others.pairs] };
    });
    if (!res) return;
    const eventsOf = (n) => graphData.byKey.get(`org:${n.id}`)?.events ?? 0;
    const label = (n) => [h("strong", {}, n.name), " ", h("span", { class: "admin-muted" }, `${[kindText(n.kind) || "org", n.address].filter(Boolean).join(", ")} · ${eventsOf(n)} events`)];
    const close = h("button", { type: "button", class: "admin-btn admin-btn-small admin-btn-quiet", onclick: () => (box.hidden = true) }, "Close");
    if (!res.pairs.length) {
      box.replaceChildren(h("p", {}, "No duplicate orgs found. ", close));
      box.hidden = false;
      return;
    }
    const merge = (row, keep, gone) => async (ev) => {
      if (!confirm(`Merge "${gone.name}" into "${keep.name}"? Its events move to "${keep.name}", events then listed twice keep one copy, and "${gone.name}" is deleted.`)) return;
      const r = await busy(ev.target, "Merging…", () => call("mergePlaces", { keepId: keep.id, mergeId: gone.id }));
      if (!r) return;
      toast(`Merged. Moved ${r.moved} event${r.moved === 1 ? "" : "s"}${r.duplicates ? `, rejected ${r.duplicates} duplicate${r.duplicates === 1 ? "" : "s"}` : ""}.`);
      // Pairs with the deleted one are gone; the rest may still apply.
      for (const other of box.querySelectorAll(`[data-ids~="${gone.id}"]`)) other.remove();
      row.remove();
      await loadPlaces();
      await loadGraph(true);
      rerenderPlaces();
      loaders.review();
      loaders.events();
    };
    const small = (text, onclick) => h("button", { type: "button", class: "admin-btn admin-btn-small admin-btn-quiet", onclick }, text);
    box.replaceChildren(
      h("p", {}, h("strong", {}, `${res.pairs.length} possible duplicate${res.pairs.length === 1 ? "" : "s"}`), " ", close),
      h(
        "ul",
        { class: "admin-dupes-list" },
        res.pairs.map(({ a, b, reason }) => {
          const row = h("li", { "data-ids": `${a.id} ${b.id}` });
          row.append(
            h("div", {}, ...label(a)),
            h("div", {}, ...label(b)),
            h("div", { class: "admin-muted" }, reason),
            h("div", { class: "admin-nowrap" }, small("Keep first", merge(row, a, b)), small("Keep second", merge(row, b, a)), small("Not the same", () => row.remove())),
          );
          return row;
        }),
      ),
    );
    box.hidden = false;
  }
  document.querySelector('[data-tab-panel="orgs"] [data-dupes-find]').addEventListener("click", (ev) => showDupes(ev.target));

  // ----- org editor (venues are orgs of kind venue) -----
  const placeEditor = $("place-editor");
  const placeForm = $("place-form");
  let placeEditing = null;
  function openPlaceEditor(kind, n) {
    placeEditing = { node: n };
    placeForm.reset();
    $("place-error").hidden = true;
    $("place-title").textContent = `${n ? "Edit" : "Add"} ${kind === "venue" ? "venue" : "organization"}`;
    placeForm.name.value = n?.name || "";
    placeForm.address.value = n?.address || "";
    placeForm.orgKind.value = kind || "organizer";
    $("place-links").replaceChildren(...(n?.links || []).map((l) => linkRow(l)));
    placeEditor.showModal();
  }
  $("place-add-link").addEventListener("click", () => $("place-links").append(linkRow({ kind: "website" })));
  $("place-cancel").addEventListener("click", () => placeEditor.close());
  placeForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const { node } = placeEditing;
    const f = placeForm;
    const links = [...$("place-links").querySelectorAll(".admin-link-row")]
      .map((r) => ({ kind: r.querySelector('[data-k="kind"]').value, url: r.querySelector('[data-k="url"]').value.trim(), label: r.querySelector('[data-k="label"]').value.trim() }))
      .filter((l) => l.url);
    const ok = await busy(f.querySelector('[type="submit"]'), "Saving…", async () => {
      await call("saveOrg", { id: node?.id, name: f.name.value, address: f.address.value, orgKind: f.orgKind.value, links });
      return true;
    });
    if (!ok) return;
    placeEditor.close();
    toast("Saved.");
    await loadPlaces();
    await loadGraph(true);
    rerenderPlaces();
  });

  // ----- network graph (experimental) -----
  // A small force layout on a canvas: nodes repel, shared events pull them
  // together, a weak pull keeps loose clusters in view.
  let graphFocus = null;
  const graph = (() => {
    const canvas = $("graph-canvas");
    const ctx = canvas.getContext("2d");
    const css = getComputedStyle(document.documentElement);
    const colorVar = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
    const COLORS = {
      venue: colorVar("--signal", "#2a45e8"),
      performer: "#e2572b",
      organizer: "#16936a",
      vendor: "#c28a00",
      foodTruck: "#c2185b",
      org: "#8a4fd6",
      retired: "#b9b9bf",
    };
    const NAMES = { venue: "Venue", performer: "Performer", organizer: "Organizer", vendor: "Vendor", foodTruck: "Food truck", org: "Other org" };
    const graphKind = (n) => (n.kind && NAMES[n.kind] ? n.kind : "org");
    const colorOf = (n) => (n.rest === "retired" ? COLORS.retired : COLORS[graphKind(n)] || COLORS.org);
    const radius = (n) => Math.min(26, 3.5 + Math.sqrt(n.events) * 1.8);
    const hash = (s) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 7);

    let nodes = [];
    let edges = [];
    let adj = new Map();
    const pos = new Map(); // key → {x, y}, kept across reloads
    let view = { k: 1, tx: 0, ty: 0 };
    let alpha = 0;
    let selected = null;
    let hovered = null;
    let raf = 0;
    let width = 0;
    let heightPx = 0;

    $("graph-legend").replaceChildren(
      ...Object.entries(NAMES).map(([k, name]) => h("li", {}, h("span", { class: "admin-swatch", style: `background:${COLORS[k]}` }), name)),
      h("li", {}, h("span", { class: "admin-swatch", style: `background:${COLORS.retired}` }), "Retired"),
    );

    function resize() {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width) return false;
      const dpr = window.devicePixelRatio || 1;
      width = rect.width;
      heightPx = rect.height;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(heightPx * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw();
      return true;
    }
    new ResizeObserver(() => resize()).observe(canvas);

    function build() {
      const showRetired = $("graph-retired").checked;
      const showIsolated = $("graph-isolated").checked;
      let keep = graphData.nodes.filter((n) => showRetired || n.rest !== "retired");
      const keys = new Set(keep.map((n) => n.key));
      edges = graphData.edges.filter((e) => keys.has(e.a) && keys.has(e.b));
      const linked = new Set(edges.flatMap((e) => [e.a, e.b]));
      if (!showIsolated) keep = keep.filter((n) => linked.has(n.key) || n.key === graphFocus);
      nodes = keep.map((n) => {
        let p = pos.get(n.key);
        if (!p) {
          const hv = hash(n.key);
          const ang = ((hv >>> 0) % 3600) / 573;
          const r = 60 + ((hv >>> 8) % 400);
          p = { x: Math.cos(ang) * r, y: Math.sin(ang) * r, vx: 0, vy: 0 };
          pos.set(n.key, p);
        }
        return Object.assign(p, { n, r: radius(n) });
      });
      const byKey = new Map(nodes.map((p) => [p.n.key, p]));
      edges = edges.filter((e) => byKey.has(e.a) && byKey.has(e.b)).map((e) => ({ ...e, s: byKey.get(e.a), t: byKey.get(e.b) }));
      adj = new Map(nodes.map((p) => [p.n.key, []]));
      for (const e of edges) {
        adj.get(e.a).push(e);
        adj.get(e.b).push(e);
      }
      for (const e of edges) e.strength = 1 / Math.min(adj.get(e.a).length, adj.get(e.b).length);
      $("graph-names").replaceChildren(...nodes.map((p) => h("option", { value: p.n.name })));
      if (selected && !byKey.has(selected.n.key)) select(null);
    }

    function tick() {
      const n = nodes.length;
      for (let i = 0; i < n; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < n; j++) {
          const b = nodes[j];
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let d2 = dx * dx + dy * dy;
          if (d2 > 250000) continue;
          if (d2 < 1) {
            dx = Math.random() - 0.5;
            dy = Math.random() - 0.5;
            d2 = 1;
          }
          const w = (-70 * alpha) / d2;
          a.vx += dx * w;
          a.vy += dy * w;
          b.vx -= dx * w;
          b.vy -= dy * w;
        }
      }
      for (const e of edges) {
        const { s, t } = e;
        const dx = t.x + t.vx - s.x - s.vx;
        const dy = t.y + t.vy - s.y - s.vy;
        const d = Math.sqrt(dx * dx + dy * dy) || 1;
        const target = 30 + s.r + t.r;
        const l = ((d - target) / d) * alpha * e.strength * 0.8;
        s.vx += dx * l * 0.5;
        s.vy += dy * l * 0.5;
        t.vx -= dx * l * 0.5;
        t.vy -= dy * l * 0.5;
      }
      for (const p of nodes) {
        p.vx -= p.x * 0.012 * alpha;
        p.vy -= p.y * 0.012 * alpha;
        if (p.fixed) {
          p.vx = p.vy = 0;
          continue;
        }
        p.vx *= 0.6;
        p.vy *= 0.6;
        p.x += p.vx;
        p.y += p.vy;
      }
      alpha *= 0.985;
    }

    function loop() {
      raf = 0;
      if (alpha > 0.005) {
        const steps = nodes.length > 400 ? 1 : 3;
        for (let i = 0; i < steps; i++) tick();
        raf = requestAnimationFrame(loop);
      }
      draw();
    }
    function heat(a = 1) {
      alpha = Math.max(alpha, a);
      if (!raf) raf = requestAnimationFrame(loop);
    }

    const toScreen = (p) => [p.x * view.k + view.tx + width / 2, p.y * view.k + view.ty + heightPx / 2];
    const toWorld = (sx, sy) => [(sx - width / 2 - view.tx) / view.k, (sy - heightPx / 2 - view.ty) / view.k];

    function draw() {
      if (!width) return;
      ctx.clearRect(0, 0, width, heightPx);
      const focus = selected || hovered;
      const near = focus ? new Set([focus.n.key, ...adj.get(focus.n.key).map((e) => (e.a === focus.n.key ? e.b : e.a))]) : null;
      ctx.lineCap = "round";
      for (const e of edges) {
        const on = focus && (e.s === focus || e.t === focus);
        ctx.strokeStyle = on ? COLORS.venue : focus ? "rgba(14,14,16,0.05)" : "rgba(14,14,16,0.16)";
        ctx.lineWidth = Math.min(5, 0.6 + Math.log2(e.count) * 0.9) * (on ? 1.4 : 1);
        const [x1, y1] = toScreen(e.s);
        const [x2, y2] = toScreen(e.t);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
      const big = new Set(
        [...nodes]
          .sort((a, b) => b.n.events - a.n.events)
          .slice(0, Math.round(12 * view.k * view.k))
          .map((p) => p.n.key),
      );
      for (const p of nodes) {
        const [x, y] = toScreen(p);
        const r = p.r * Math.sqrt(view.k);
        if (x < -40 || y < -40 || x > width + 40 || y > heightPx + 40) continue;
        ctx.globalAlpha = near && !near.has(p.n.key) ? 0.2 : 1;
        ctx.fillStyle = colorOf(p.n);
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        if (p === selected || p === hovered) {
          ctx.strokeStyle = "#0e0e10";
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
      ctx.font = '500 11px "IBM Plex Mono", ui-monospace, monospace';
      ctx.textBaseline = "middle";
      for (const p of nodes) {
        const labelled = near ? near.has(p.n.key) : big.has(p.n.key);
        if (!labelled) continue;
        const [x, y] = toScreen(p);
        const r = p.r * Math.sqrt(view.k);
        const text = p.n.name.length > 32 ? `${p.n.name.slice(0, 31)}…` : p.n.name;
        ctx.lineWidth = 3;
        ctx.strokeStyle = "rgba(255,255,255,0.9)";
        ctx.strokeText(text, x + r + 4, y);
        ctx.fillStyle = "#0e0e10";
        ctx.fillText(text, x + r + 4, y);
      }
    }

    function hit(sx, sy) {
      const [wx, wy] = toWorld(sx, sy);
      let best = null;
      let bestD = Infinity;
      for (const p of nodes) {
        const d = Math.hypot(p.x - wx, p.y - wy);
        const reach = (p.r * Math.sqrt(view.k) + 4) / view.k;
        if (d < reach && d < bestD) {
          best = p;
          bestD = d;
        }
      }
      return best;
    }

    function centerOn(p) {
      view.tx = -p.x * view.k;
      view.ty = -p.y * view.k;
      draw();
    }

    function select(p) {
      selected = p;
      const info = $("graph-info");
      if (!p) {
        info.hidden = true;
        draw();
        return;
      }
      const n = p.n;
      const partners = adj
        .get(n.key)
        .map((e) => ({ other: e.s === p ? e.t : e.s, count: e.count }))
        .sort((a, b) => b.count - a.count);
      info.replaceChildren(
        ...[
        h("button", { type: "button", class: "admin-graph-close", "aria-label": "Close", onclick: () => select(null) }, "✕"),
        h("p", { class: "admin-kicker" }, NAMES[graphKind(n)] || graphKind(n), n.rest ? ` · ${n.rest}` : ""),
        h("h3", { class: "admin-h3" }, n.name),
        n.address ? h("p", { class: "admin-muted" }, n.address) : null,
        h("p", {}, `${n.events} event${n.events === 1 ? "" : "s"}, ${n.upcoming} upcoming`),
        n.next ? h("p", { class: "admin-muted" }, `Next: ${n.next.date} · ${n.next.title}`) : null,
        n.discoveredVia && graphData.byKey.get(n.discoveredVia) ? h("p", { class: "admin-muted" }, `Found via ${graphData.byKey.get(n.discoveredVia).name}`) : null,
        n.links.length ? h("p", { class: "admin-place-links" }, n.links.map((l) => h("a", { href: l.url, target: "_blank", rel: "noopener" }, l.kind))) : null,
        h(
          "p",
          {},
          h("button", { type: "button", class: "admin-btn admin-btn-small", onclick: () => openPlaceEditor(n.kind, n) }, "Edit"),
        ),
        h("p", { class: "admin-kicker" }, `${partners.length} connection${partners.length === 1 ? "" : "s"}`),
        h(
          "ul",
          { class: "admin-graph-partners" },
          partners.map(({ other, count }) =>
            h(
              "li",
              {},
              h("span", { class: "admin-swatch", style: `background:${colorOf(other.n)}` }),
              h("button", { type: "button", class: "admin-linkish", onclick: () => (select(other), centerOn(other)) }, other.n.name),
              h("span", { class: "admin-muted" }, ` ${count}`),
            ),
          ),
        ),
        ].filter(Boolean),
      );
      info.hidden = false;
      draw();
    }

    // Pointer: drag a node to move it, drag the background to pan, click to select.
    let drag = null;
    canvas.addEventListener("pointerdown", (ev) => {
      const r = canvas.getBoundingClientRect();
      const sx = ev.clientX - r.left;
      const sy = ev.clientY - r.top;
      const p = hit(sx, sy);
      drag = { p, sx, sy, tx: view.tx, ty: view.ty, moved: false };
      if (p) p.fixed = true;
      canvas.setPointerCapture(ev.pointerId);
    });
    canvas.addEventListener("pointermove", (ev) => {
      const r = canvas.getBoundingClientRect();
      const sx = ev.clientX - r.left;
      const sy = ev.clientY - r.top;
      if (!drag) {
        const p = hit(sx, sy);
        if (p !== hovered) {
          hovered = p;
          canvas.style.cursor = p ? "pointer" : "grab";
          draw();
        }
        return;
      }
      if (Math.hypot(sx - drag.sx, sy - drag.sy) > 3) drag.moved = true;
      if (drag.p) {
        const [wx, wy] = toWorld(sx, sy);
        drag.p.x = wx;
        drag.p.y = wy;
        heat(0.15);
      } else {
        view.tx = drag.tx + sx - drag.sx;
        view.ty = drag.ty + sy - drag.sy;
        canvas.style.cursor = "grabbing";
        draw();
      }
    });
    canvas.addEventListener("pointerup", () => {
      if (!drag) return;
      if (drag.p) drag.p.fixed = false;
      if (!drag.moved) select(drag.p);
      drag = null;
      canvas.style.cursor = hovered ? "pointer" : "grab";
    });
    canvas.addEventListener(
      "wheel",
      (ev) => {
        ev.preventDefault();
        const r = canvas.getBoundingClientRect();
        const sx = ev.clientX - r.left - width / 2;
        const sy = ev.clientY - r.top - heightPx / 2;
        const k = Math.min(6, Math.max(0.15, view.k * Math.exp(-ev.deltaY * 0.0015)));
        view.tx = sx - ((sx - view.tx) * k) / view.k;
        view.ty = sy - ((sy - view.ty) * k) / view.k;
        view.k = k;
        draw();
      },
      { passive: false },
    );

    function find(name) {
      const q = name.trim().toLowerCase();
      if (!q) return;
      const p = nodes.find((x) => x.n.name.toLowerCase() === q) || nodes.find((x) => x.n.name.toLowerCase().includes(q));
      if (!p) return toast(`No node matching "${name}" in this view.`, "error");
      select(p);
      centerOn(p);
    }
    $("graph-search").addEventListener("change", (ev) => find(ev.target.value));
    $("graph-search").addEventListener("keydown", (ev) => ev.key === "Enter" && find(ev.target.value));
    for (const id of ["graph-isolated", "graph-retired"])
      $(id).addEventListener("change", () => {
        build();
        heat(0.6);
      });
    $("graph-reload").addEventListener("click", (ev) =>
      busy(ev.target, "…", async () => {
        await loadGraph(true);
        build();
        heat(0.5);
      }),
    );

    async function load() {
      const fresh = !nodes.length;
      await loadGraph();
      resize();
      build();
      if (fresh) {
        // Settle most of the layout before the first frame, so it doesn't explode on screen.
        alpha = 1;
        const steps = nodes.length > 400 ? 120 : 200;
        for (let i = 0; i < steps; i++) tick();
        // Fit most nodes, not the stragglers on the edge.
        const spread = nodes.map((p) => Math.max(Math.abs(p.x), Math.abs(p.y))).sort((a, b) => a - b);
        const ext = Math.max(spread[Math.floor(spread.length * 0.9)] || 0, 100);
        view = { k: Math.min(1.5, Math.max(0.2, (Math.min(width, heightPx) / 2 - 30) / ext)), tx: 0, ty: 0 };
      }
      heat(fresh ? alpha : 0.3);
      if (graphFocus) {
        const p = nodes.find((x) => x.n.key === graphFocus);
        graphFocus = null;
        if (p) {
          select(p);
          view.k = Math.max(view.k, 1.2);
          centerOn(p);
        }
      }
    }
    return { load };
  })();
  loaders.network = () => graph.load().catch((err) => toast(errorText(err), "error"));

  // ----- site -----
  let currentDraft = null;
  function changesText(c) {
    if (!c) return "";
    return [`+${c.added?.length || 0}`, `~${c.updated?.length || 0}`, `−${c.removed?.length || 0}`].join(" ");
  }
  function changesList(c) {
    const items = [
      ...(c?.added || []).map((e) => ["Added", e]),
      ...(c?.updated || []).map((e) => ["Changed", e]),
      ...(c?.removed || []).map((e) => ["Removed", e]),
    ];
    if (!items.length) return h("p", { class: "admin-text" }, "Same events as the live page.");
    return h("ul", { class: "admin-changes" }, items.map(([what, e]) => h("li", {}, h("strong", {}, what), ` ${e.date} · ${e.title}`)));
  }

  // What the geocoder did for the map during a build.
  function geocodeText(g) {
    if (!g) return "";
    const n = (list) => (Array.isArray(list) ? list.length : 0);
    const parts = [];
    if (n(g.placed)) parts.push(`placed ${n(g.placed)} new venue${n(g.placed) === 1 ? "" : "s"}`);
    if (n(g.missed)) parts.push(`couldn't find ${n(g.missed)}`);
    if (g.left) parts.push(`${g.left} left for the next build`);
    let text = parts.length ? `Map: ${parts.join(", ")}.` : "Map: no venues needed looking up.";
    if (g.stopped) text += ` Stopped early: ${g.stopped}.`;
    if (n(g.offMap)) text += ` ${n(g.offMap)} venue${n(g.offMap) === 1 ? " is" : "s are"} off the map.`;
    return text;
  }
  function geocodeBox(g) {
    if (!g) return null;
    const list = (title, names) => (names?.length ? h("details", {}, h("summary", {}, `${title} (${names.length})`), h("p", { class: "admin-muted" }, names.join(", "))) : null);
    return h("div", { class: "admin-geocode" }, h("p", {}, geocodeText(g)), list("Placed", g.placed), list("Not found", g.missed), list("Off the map", g.offMap));
  }

  loaders.site = async () => {
    try {
      const snap = await getDocs(query(collection(db, "siteBuilds"), orderBy("createdAt", "desc"), limit(20)));
      const builds = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const live = builds.find((b) => b.status === "live");
      currentDraft = builds.find((b) => b.status === "draft") || null;
      $("site-live").replaceChildren(
        live
          ? h("div", {}, h("p", {}, `${live.eventCount} events, published ${stamp(live.publishedAt)} by ${live.publishedBy}.`), h("p", {}, h("a", { href: "/", target: "_blank" }, "Open the live page")))
          : h("p", {}, "Nothing published from here yet."),
      );
      $("site-draft").replaceChildren(
        currentDraft
          ? h(
              "div",
              {},
              h("p", {}, `${currentDraft.eventCount} events, built ${stamp(currentDraft.createdAt)}.`),
              h("p", {}, h("a", { href: currentDraft.previewUrl, target: "_blank", rel: "noopener" }, "Open the preview on staging")),
              geocodeBox(currentDraft.geocode),
              changesList(currentDraft.changes),
            )
          : h("p", {}, "No unpublished preview. Build one to see the current approved events."),
      );
      $("publish-draft").disabled = !currentDraft;
      $("builds-body").replaceChildren(
        ...(builds.length
          ? builds.map((b) =>
              h(
                "tr",
                {},
                h("td", { class: "admin-nowrap" }, stamp(b.createdAt)),
                h("td", {}, String(b.eventCount)),
                h("td", {}, changesText(b.changes)),
                h("td", {}, statusPill(b.status)),
                h(
                  "td",
                  {},
                  b.status === "superseded"
                    ? h("button", { type: "button", class: "admin-btn admin-btn-small admin-btn-quiet", onclick: (ev) => publish(ev.target, b.id, true) }, "Republish")
                    : null,
                ),
              ),
            )
          : [h("tr", {}, h("td", { colspan: 5, class: "admin-empty-line" }, "No builds yet."))]),
      );
    } catch (err) {
      $("site-live").replaceChildren(h("p", { class: "admin-error" }, errorText(err)));
    }
  };

  $("build-preview").addEventListener("click", (ev) =>
    busy(ev.target, "Building…", async () => {
      const r = await call("buildPreview");
      toast(`Preview built with ${r.eventCount} events. ${geocodeText(r.geocode)}`);
      await loaders.site();
    }),
  );

  async function publish(btn, buildId, isRollback) {
    const msg = isRollback ? "Put this older build back on the live site?" : "Publish this preview to the live site?";
    if (!confirm(msg)) return;
    await busy(btn, "Publishing…", async () => {
      await call("publishBuild", { buildId });
      toast("Published. The live page is updated.");
      await loaders.site();
    });
  }
  $("publish-draft").addEventListener("click", (ev) => currentDraft && publish(ev.target, currentDraft.id, false));

  // ----- discovery -----
  $("mcp-url").textContent = `${location.origin}/mcp`;
  $("copy-mcp").addEventListener("click", (ev) => copy($("mcp-url").textContent, ev.target));
  $("copy-prompt").addEventListener("click", (ev) =>
    busy(null, "", async () => {
      const res = await fetch("/admin/discovery-prompt.md", { cache: "no-cache" });
      if (!res.ok) throw new Error("Couldn't load the prompt.");
      await copy(await res.text(), ev.target);
    }),
  );

  $("import-run").addEventListener("click", (ev) =>
    busy(ev.target, "Importing…", async () => {
      let parsed;
      try {
        const text = $("import-json").value.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
        parsed = JSON.parse(text);
      } catch {
        throw new Error("That isn't valid JSON. Paste only the JSON from the app's reply.");
      }
      const payload = Array.isArray(parsed) ? { events: parsed } : parsed;
      const r = await call("importEvents", { events: payload.events, queries: payload.queries, sourcesVisited: payload.sourcesVisited });
      $("import-result").replaceChildren(
        h(
          "div",
          { class: "admin-box" },
          h("p", {}, `Created ${r.created.length}, updated ${r.updated.length}, skipped ${r.skipped.length}.`),
          r.skipped.length ? h("ul", { class: "admin-changes" }, r.skipped.map((s) => h("li", {}, h("strong", {}, s.title), ` ${s.reason}`))) : null,
        ),
      );
      if (r.created.length || r.updated.length) $("import-json").value = "";
      loaders.review();
      loadRuns();
    }),
  );

  async function loadSources() {
    const snap = await getDocs(collection(db, "sources"));
    const sources = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.status === "suggested" ? -1 : 0) - (b.status === "suggested" ? -1 : 0) || a.name.localeCompare(b.name));
    $("sources-body").replaceChildren(
      ...(sources.length
        ? sources.map((s) =>
            h(
              "tr",
              {},
              h("td", {}, h("a", { href: s.url, target: "_blank", rel: "noopener" }, s.name)),
              h("td", {}, s.notes || ""),
              h("td", { class: "admin-nowrap" }, stamp(s.lastCheckedAt)),
              h("td", {}, statusPill(s.status)),
              h(
                "td",
                { class: "admin-nowrap" },
                s.status !== "active"
                  ? h("button", { type: "button", class: "admin-btn admin-btn-small", onclick: (ev) => saveSourceStatus(ev.target, s, "active") }, s.status === "suggested" ? "Approve" : "Restore")
                  : null,
                s.status !== "retired"
                  ? h("button", { type: "button", class: "admin-btn admin-btn-small admin-btn-quiet", onclick: (ev) => saveSourceStatus(ev.target, s, "retired") }, s.status === "suggested" ? "Dismiss" : "Retire")
                  : null,
              ),
            ),
          )
        : [h("tr", {}, h("td", { colspan: 5, class: "admin-empty-line" }, "No sources yet. Add the venue calendars and local listings you trust."))]),
    );
  }
  async function saveSourceStatus(btn, s, status) {
    await busy(btn, "…", async () => {
      await call("saveSource", { id: s.id, name: s.name, url: s.url, notes: s.notes, status });
      await loadSources();
    });
  }
  $("source-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const f = ev.target;
    busy(f.querySelector("button"), "Adding…", async () => {
      const r = await call("saveSource", { name: f.name.value, url: f.url.value, notes: f.notes.value, status: "active" });
      toast(r.existing ? "That source is already listed." : "Source added.");
      f.reset();
      await loadSources();
    });
  });

  async function loadRuns() {
    const snap = await getDocs(query(collection(db, "discoveryRuns"), orderBy("startedAt", "desc"), limit(15)));
    $("runs-body").replaceChildren(
      ...(snap.empty
        ? [h("tr", {}, h("td", { colspan: 8, class: "admin-empty-line" }, "No runs yet."))]
        : snap.docs.map((d) => {
            const r = d.data();
            return h(
              "tr",
              { title: (r.errors || []).join("\n") },
              h("td", { class: "admin-nowrap" }, stamp(r.startedAt)),
              h("td", {}, r.app),
              h("td", {}, String((r.leads || []).length || "")),
              h("td", {}, String(r.found)),
              h("td", {}, String(r.orgsAdded || "")),
              h("td", {}, String(r.created)),
              h("td", {}, String(r.updated)),
              h("td", {}, String(r.skipped)),
            );
          })),
    );
  }
  // Network leads: what next_leads would hand the AI, with skip, retire and restore.
  const typeName = (l) => kindText(l.kind) || "org";
  async function loadLeads() {
    const resting = $("leads-resting").checked;
    const leads = await call("nextLeads", { hidden: resting, limit: 30 });
    const body = $("leads-body");
    if (!leads.length) {
      body.replaceChildren(
        h("tr", {}, h("td", { colspan: 6, class: "admin-empty-line" }, resting ? "Nothing resting." : "No leads yet. They come from the venues and orgs on events.")),
      );
      return;
    }
    body.replaceChildren(
      ...leads.flatMap((l) => {
        const detail = h("tr", { class: "admin-lead-detail", hidden: true }, h("td", { colspan: 6 }));
        const toggle = (ev) =>
          busy(ev.target, "…", async () => {
            if (!detail.hidden) return void (detail.hidden = true);
            const n = await call("getNetwork", { type: l.type, id: l.id });
            detail.firstChild.replaceChildren(
              n.partners.length
                ? h(
                    "ul",
                    { class: "admin-changes" },
                    n.partners.map((p) =>
                      h("li", {}, h("strong", {}, p.name), ` (${kindText(p.kind) || "org"}), ${p.sharedEvents} shared: `, p.recent.map((e) => `${e.title} ${e.date}`).join("; ")),
                    ),
                  )
                : h("p", { class: "admin-empty-line" }, "No partners yet."),
            );
            detail.hidden = false;
          });
        const act = (change, text, quiet) =>
          h(
            "button",
            {
              type: "button",
              class: `admin-btn admin-btn-small${quiet ? " admin-btn-quiet" : ""}`,
              onclick: (ev) =>
                change === "retire" && !confirm(`Retire ${l.name}? Discovery stops suggesting it, its pending discovered events are rejected, new ones with it are refused, and its approved events leave the site at the next publish.`)
                  ? undefined
                  : busy(ev.target, "…", async () => {
                      const r = await call("setLeadStatus", { type: l.type, id: l.id, change });
                      if (r.rejected) toast(`Retired. ${r.rejected} pending event${r.rejected === 1 ? "" : "s"} rejected.`);
                      await Promise.all([loadLeads(), loaders.review()]);
                    }),
            },
            text,
          );
        const d = l.discovery;
        return [
          h(
            "tr",
            {},
            h("td", {}, h("strong", {}, l.name), " ", h("span", { class: "admin-muted" }, typeName(l)), l.resting ? h("span", { class: "admin-muted" }, ` · ${l.resting}`) : null, (l.marketGaps || []).length ? h("div", { class: "admin-muted" }, l.marketGaps.join("; ")) : null),
            h("td", {}, l.partnerCount ? h("button", { type: "button", class: "admin-btn admin-btn-small admin-btn-quiet", onclick: toggle }, String(l.partnerCount)) : "0"),
            h("td", { class: "admin-nowrap" }, d.checks ? `${d.checks}× · ${stamp(d.checkedAt)}` : "never"),
            h("td", { class: "admin-nowrap" }, d.checks ? `${d.eventsFound} events, ${d.partnersFound} new` : ""),
            h("td", {}, l.discoveredVia ? l.discoveredVia.name : ""),
            h("td", { class: "admin-nowrap" }, l.resting ? act("restore", "Restore") : [act("skip", "Skip 30 days", true), act("retire", "Retire", true)]),
          ),
          detail,
        ];
      }),
    );
  }
  $("leads-resting").addEventListener("change", () => loadLeads().catch((err) => toast(errorText(err), "error")));

  // Server scan: the sweep runs a batch per call while this tab keeps calling.
  const sweep = { running: false, runId: null, tally: {}, scanned: 0 };
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  function sweepStatusText(st) {
    const done = [
      st.nothing ? `${st.nothing} with nothing new` : "",
      st.added ? `${st.added} added events` : "",
      st.reviewed ? `${st.reviewed} settled by the AI` : "",
      st["no links"] ? `${st["no links"]} with no links` : "",
      st.unreadable ? `${st.unreadable} unreadable` : "",
    ].filter(Boolean);
    const ig = st.instagram ? ` Instagram: ${st.instagram.used} of ${st.instagram.perHour} this hour.` : "";
    return `${plural(st.toScan, "lead")} to scan · ${st.review} waiting for the AI.${done.length ? ` Scanned this week: ${done.join(", ")}.` : ""}${ig}`;
  }
  async function loadSweep() {
    $("sweep-status").textContent = sweepStatusText(await call("sweepStatus"));
  }
  function showSweep(note) {
    const t = sweep.tally;
    const parts = Object.entries(t).map(([k, v]) => `${v} ${k}`);
    $("sweep-progress").hidden = false;
    $("sweep-progress").textContent = `This session: ${plural(sweep.scanned, "lead")} scanned${parts.length ? ` (${parts.join(", ")})` : ""}${sweep.added ? `, ${plural(sweep.added, "event")} added` : ""}${sweep.links ? `, ${plural(sweep.links, "link")} found` : ""}.${note ? ` ${note}` : ""}`;
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function runSweep() {
    sweep.running = true;
    $("sweep-start").hidden = true;
    $("sweep-stop").hidden = false;
    try {
      while (sweep.running) {
        const r = await call("sweepLeads", { runId: sweep.runId });
        sweep.runId = r.runId || sweep.runId;
        for (const x of r.results) {
          if (x.outcome === "deferred") continue;
          sweep.scanned++;
          sweep.tally[x.outcome] = (sweep.tally[x.outcome] || 0) + 1;
          sweep.added = (sweep.added || 0) + (x.added || 0);
          sweep.links = (sweep.links || 0) + (x.linksFound || 0);
        }
        if (r.instagramError) {
          toast(`Scan stopped: ${r.instagramError}`, "error");
          break;
        }
        if (!r.remaining) {
          showSweep("Done: every lead is scanned.");
          break;
        }
        if (r.waitUntil) {
          showSweep(`${plural(r.remaining, "lead")} left, all with Instagram: waiting for its limit to reset at ${fmt.time.format(new Date(r.waitUntil))}.`);
          // Check back every minute, so Stop takes effect.
          while (sweep.running && Date.now() < new Date(r.waitUntil).getTime()) await sleep(60_000);
          continue;
        }
        showSweep(`${plural(r.remaining, "lead")} left.`);
        await loadSweep().catch(() => {});
      }
    } catch (err) {
      toast(`Scan stopped: ${errorText(err)}`, "error");
    } finally {
      sweep.running = false;
      $("sweep-start").hidden = false;
      $("sweep-stop").hidden = true;
      await Promise.all([loadSweep(), loadLeads(), loadRuns()]).catch(() => {});
    }
  }
  $("sweep-start").addEventListener("click", () => runSweep());
  $("sweep-stop").addEventListener("click", () => {
    sweep.running = false;
    $("sweep-stop").hidden = true;
    showSweep("Stopping after this batch…");
  });

  loaders.discovery = () => Promise.all([loadSweep(), loadSources(), loadLeads(), loadRuns()]).catch((err) => toast(errorText(err), "error"));

  // ----- API keys -----
  async function loadKeys() {
    await loadPlaces();
    const orgs = [...cache.orgs.values()].sort((a, b) => a.name.localeCompare(b.name));
    $("key-org").replaceChildren(
      h("option", { value: "" }, "Choose…"),
      ...orgs.map((o) => h("option", { value: o.id }, o.name)),
      h("option", { value: "__new" }, "New organization…"),
    );
    const snap = await getDocs(collection(db, "apiKeys"));
    const keys = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => Number(a.revoked) - Number(b.revoked) || a.label.localeCompare(b.label));
    $("keys-body").replaceChildren(
      ...(keys.length
        ? keys.map((k) =>
            h(
              "tr",
              {},
              h("td", {}, k.label),
              h("td", {}, cache.orgs.get(k.orgId)?.name || k.orgName || k.orgId),
              h("td", {}, h("code", {}, `${k.prefix}…`)),
              h("td", { class: "admin-nowrap" }, stamp(k.lastUsedAt)),
              h("td", {}, statusPill(k.revoked ? "revoked" : "active")),
              h(
                "td",
                {},
                k.revoked
                  ? null
                  : h(
                      "button",
                      {
                        type: "button",
                        class: "admin-btn admin-btn-small admin-btn-quiet",
                        onclick: (ev) =>
                          confirm(`Revoke "${k.label}"? Anything using it stops working.`) &&
                          busy(ev.target, "…", async () => {
                            await call("revokeApiKey", { id: k.id });
                            await loadKeys();
                          }),
                      },
                      "Revoke",
                    ),
              ),
            ),
          )
        : [h("tr", {}, h("td", { colspan: 6, class: "admin-empty-line" }, "No keys yet."))]),
    );
  }
  loaders.keys = () => loadKeys().catch((err) => toast(errorText(err), "error"));
  $("key-org").addEventListener("change", (ev) => ($("key-new-org").hidden = ev.target.value !== "__new"));
  $("key-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const f = ev.target;
    busy(f.querySelector("button"), "Creating…", async () => {
      let orgId = f.orgId.value;
      if (!orgId) throw new Error("Choose an organization.");
      if (orgId === "__new") orgId = (await call("saveOrg", { name: f.orgName.value, orgKind: f.orgKind.value })).id;
      const r = await call("createApiKey", { orgId, label: f.label.value });
      $("key-value").textContent = r.key;
      $("key-created").hidden = false;
      f.reset();
      $("key-new-org").hidden = true;
      await loadKeys();
    });
  });
  $("copy-key").addEventListener("click", (ev) => copy($("key-value").textContent, ev.target));

  const first = location.hash.slice(1);
  openTab(loaders[first] ? first : "review");
  if (first && first !== "review") loaders.review();
}

// ---------- boot ----------

async function boot() {
  show("loading");

  let auth, db, functions;
  try {
    const app = initializeApp(await loadConfig());
    auth = getAuth(app);
    db = getFirestore(app);
    functions = getFunctions(app, "us-central1");
    if (onLocalhost) {
      connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
      connectFirestoreEmulator(db, "127.0.0.1", 8080);
      connectFunctionsEmulator(functions, "127.0.0.1", 5001);
    }
  } catch (err) {
    showError(err.message || String(err));
    return;
  }

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });

  const signIn = async () => {
    $("sign-in-error").hidden = true;
    try {
      await signInWithPopup(auth, provider);
    } catch (err) {
      if (err.code === "auth/popup-closed-by-user" || err.code === "auth/cancelled-popup-request") return;
      $("sign-in-error").textContent =
        err.code === "auth/unauthorized-domain"
          ? `This domain (${location.hostname}) isn't in Firebase Auth's authorized domains.`
          : `Sign-in failed: ${err.message || err.code}`;
      $("sign-in-error").hidden = false;
    }
  };

  $("sign-in").addEventListener("click", signIn);
  $("sign-out").addEventListener("click", () => signOut(auth));
  $("switch-account").addEventListener("click", async () => {
    await signOut(auth);
    signIn();
  });
  $("retry").addEventListener("click", () => location.reload());

  let started = false;
  onAuthStateChanged(auth, async (user) => {
    setUserChip(user);
    if (!user) {
      show("signed-out");
      return;
    }
    show("loading");
    try {
      if (await isAdmin(db, user)) {
        show("dashboard");
        if (!started) {
          started = true;
          startDashboard(db, functions);
        }
      } else {
        $("denied-email").textContent = user.email || "This account";
        show("denied");
      }
    } catch (err) {
      showError(
        err.code === "permission-denied"
          ? "Firestore refused the admin check. Deploy the security rules with: firebase deploy --only firestore:rules"
          : `${err.message || err} (${err.code || "unknown error"}). Check that Firestore is set up and its rules are deployed.`,
      );
    }
  });
}

boot();
