// Scans many leads' own websites, calendar feeds and Instagram on the server,
// so the AI gets one compact result to read instead of fetching each page.

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { HttpError } from "./db.js";
import { readInstagram } from "./instagram.js";
import { nextLeads } from "./network.js";
import { normalizeUrl } from "./lib/text.js";
import { calendarFeeds, fetchableSite, privateAddress, dateSnippets, dedupeEvents, eventPageLinks, htmlToLines, inWindow, jsonLdEvents, parseIcs, planLead, recentPosts, squarespaceEvents, tribeEvents } from "./lib/scan.js";
import { localDate } from "./lib/time.js";

const HEADERS = {
  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/json,text/calendar;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
};
const FETCH_MS = 8000;
const MAX_BYTES = 2_000_000;
const LEAD_MS = 25_000; // 15 leads, 5 at a time, stay inside the api function's 120s timeout
const PARALLEL = 5;

async function checkHost(url) {
  if (!/^https?:$/.test(url.protocol) || (url.port && !["80", "443"].includes(url.port))) throw new Error("not a web address");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (/^localhost$|\.(internal|local|localhost)$/i.test(host)) throw new Error("not a public host");
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => privateAddress(a.address))) throw new Error("not a public host");
}

/** Fetches a public page, following redirects by hand so each hop is checked; the body is cut off at MAX_BYTES. */
export async function fetchPublic(input, { json = false, timeoutMs = FETCH_MS } = {}) {
  let url = new URL(input);
  for (let hop = 0; hop < 5; hop++) {
    await checkHost(url);
    const res = await fetch(url, { headers: HEADERS, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      url = new URL(res.headers.get("location"), url);
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    while (size < MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
    }
    reader.cancel().catch(() => {});
    const body = Buffer.concat(chunks).toString("utf8");
    return { url: url.href, body: json ? JSON.parse(body) : body };
  }
  throw new Error("too many redirects");
}

async function scanSite(site, from, to, out) {
  let home;
  try {
    home = await fetchPublic(site);
  } catch (err) {
    out.read.push({ url: site, error: err.message });
    return;
  }
  out.read.push({ url: home.url });
  const origin = new URL(home.url).origin;
  const pages = [home];
  const tries = [];
  if (/wp-content|tribe-events/i.test(home.body)) {
    tries.push(
      fetchPublic(`${origin}/wp-json/tribe/events/v1/events?start_date=${from}&end_date=${to}&per_page=50`, { json: true })
        .then((r) => {
          out.events.push(...tribeEvents(r.body));
          out.read.push({ url: r.url, kind: "events calendar" });
        })
        .catch(() => {}),
    );
  }
  const squarespace = /squarespace/i.test(home.body);
  tries.push(
    ...eventPageLinks(home.body, home.url, 2).map((link) =>
      fetchPublic(link)
        .then(async (p) => {
          if (pages.some((q) => q.url === p.url)) return;
          pages.push(p);
          out.read.push({ url: p.url });
          if (squarespace) {
            const j = await fetchPublic(`${link}${link.includes("?") ? "&" : "?"}format=json`, { json: true }).catch(() => null);
            if (j) out.events.push(...squarespaceEvents(j.body, origin));
          }
        })
        .catch((err) => out.read.push({ url: link, error: err.message })),
    ),
  );
  await Promise.all(tries);
  const feeds = [...new Set(pages.flatMap((p) => calendarFeeds(p.body, p.url)))].slice(0, 2);
  await Promise.all(
    feeds.map((f) =>
      fetchPublic(f)
        .then((r) => {
          out.events.push(...parseIcs(r.body));
          out.read.push({ url: f, kind: "ical" });
        })
        .catch((err) => out.read.push({ url: f, error: err.message })),
    ),
  );
  for (const p of pages) {
    out.events.push(...jsonLdEvents(p.body));
    out.snippets.push(...dateSnippets(htmlToLines(p.body), 15).map((text) => ({ page: p.url, text })));
  }
}

/**
 * Reads one lead: its websites, and its Instagram (`profile` if it's already
 * been read). A website its Instagram profile lists that the lead doesn't have
 * comes back in `newLinks`, and is read too when the lead has no site of its own.
 */
export async function scanLead(lead, { from, to, now, profile }) {
  const plan = planLead(lead.links);
  const out = { read: [], events: [], snippets: [], posts: [], notes: [], newLinks: [] };
  const work = plan.sites.map((s) => scanSite(s, from, to, out));
  if (plan.instagram || profile) {
    const known = new Set((lead.links || []).map((l) => normalizeUrl(l.url)?.key).filter(Boolean));
    work.push(
      (profile ? Promise.resolve(profile) : readInstagram({ handle: plan.instagram, limit: 15 }))
        .then(async (p) => {
          out.posts.push(...recentPosts(p, now));
          const site = p.website && fetchableSite(p.website);
          const key = site && normalizeUrl(site)?.key;
          if (!key || known.has(key)) return;
          out.newLinks.push(site);
          if (!plan.sites.length) await scanSite(site, from, to, out);
        })
        .catch((err) => out.notes.push(`Instagram: ${err.message}`)),
    );
  }
  if (!work.length) out.notes.push("No website or Instagram to read; search for it by name.");
  let timer;
  await Promise.race([Promise.all(work), new Promise((r) => (timer = setTimeout(() => (out.notes.push("Stopped early: its pages were slow."), r()), LEAD_MS)))]);
  clearTimeout(timer);

  const events = dedupeEvents(inWindow(out.events, from, to)).sort((a, b) => a.startsAt.localeCompare(b.startsAt)).slice(0, 60);
  // Lines grouped by the page they're on.
  const snippets = {};
  const seen = new Set();
  for (const sn of out.snippets) {
    if (seen.has(sn.text) || seen.size >= (events.length ? 10 : 25)) continue;
    seen.add(sn.text);
    (snippets[sn.page] ||= []).push(sn.text);
  }
  return {
    type: lead.type,
    id: lead.id,
    name: lead.name,
    ...(lead.kind ? { kind: lead.kind } : {}),
    ...(lead.address ? { address: lead.address } : {}),
    links: lead.links,
    known: lead.knownUpcoming,
    read: out.read,
    events,
    snippets,
    posts: out.posts,
    ...(out.newLinks.length ? { newLinks: out.newLinks } : {}),
    ...(out.notes.length ? { notes: out.notes } : {}),
    found: Boolean(events.length || seen.size || out.posts.length),
  };
}

/**
 * Reads several leads' own pages at once: the next leads from next_leads, or
 * the ones asked for. Returns each one's dated events from structured data,
 * date lines from its pages and its recent Instagram posts, for the AI to judge.
 */
export async function scanLeads({ leads, limit = 8, days = 60 } = {}) {
  const now = Date.now();
  const from = localDate(new Date(now));
  const to = localDate(new Date(now + Math.min(Math.max(1, days), 120) * 864e5));
  const picked = leads?.length ? await nextLeads({ only: leads, limit: leads.length }) : await nextLeads({ limit: Math.min(Math.max(1, limit), 15) });
  if (leads?.length && picked.length < leads.length) {
    const have = new Set(picked.map((l) => l.id));
    const missing = leads.filter((l) => !have.has(l.id));
    if (missing.length === leads.length) throw new HttpError(404, `No such leads: ${missing.map((l) => l.id).join(", ")}.`);
  }
  const results = new Array(picked.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, picked.length) }, async () => {
      while (next < picked.length) {
        const i = next++;
        results[i] = await scanLead(picked[i], { from, to, now }).catch((err) => ({ type: picked[i].type, id: picked[i].id, name: picked[i].name, error: err.message }));
      }
    }),
  );
  return { from, to, leads: results };
}
