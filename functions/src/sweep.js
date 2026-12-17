// The server sweep: reads leads' own websites, calendar feeds and Instagram
// in the background, with no AI. A lead that turned up nothing is marked
// checked; dated events it can place go into the review queue as pending;
// the rest (events it can't place, repeating events, date lines, captions)
// waits in `scans` for an AI to judge with review_scans and settle_scans.
// An admin runs it from /admin, a batch per call.

import { FieldValue, HttpError, col, db, getMany } from "./db.js";
import { addOrgLinks, openRun, submitDiscovered } from "./ingest.js";
import { readInstagram } from "./instagram.js";
import { creditLead, leadsToScan, markChecked } from "./network.js";
import { fetchPublic, scanLead } from "./scan.js";
import { restReason, scannedRecently } from "./lib/network.js";
import { htmlToLines, planLead } from "./lib/scan.js";
import { SWEEP_DAYS, atLead, handleGuesses, isPlace, judgeProfile, linksSoughtRecently, matchPlace, splitScan, tidyTitle, toSubmission, unreadable } from "./lib/sweep.js";
import { domainGuesses, infoPages, isListing, judgeSite, namedLinks, ownSites, pageInArea } from "./lib/links.js";
import { guessLinkKind, normalizeUrl } from "./lib/text.js";
import { localDate } from "./lib/time.js";

/** Instagram lookups the sweep may make an hour, leaving the rest of Meta's ~200 for the AI's own. */
export const INSTAGRAM_PER_HOUR = 150;
const HOUR = 3600e3;
const BATCH = 20;
const PARALLEL = 5;
// No new lead starts after this, so a batch ends inside the admin function's 300s.
const START_BY_MS = 150_000;
// How much of a lead's known events to show with its queued finds.
const KNOWN_SHOWN = 15;

const igRef = () => col.meta().doc("instagram");

/** Takes up to `n` lookups from this hour's Instagram budget; returns how many, and when the hour ends. */
async function reserveInstagram(n) {
  return db.runTransaction(async (tx) => {
    const now = Date.now();
    const d = (await tx.get(igRef())).data() || {};
    const fresh = !d.windowStart || now - d.windowStart >= HOUR;
    const windowStart = fresh ? now : d.windowStart;
    const used = fresh ? 0 : d.calls || 0;
    const granted = Math.max(0, Math.min(n, INSTAGRAM_PER_HOUR - used));
    tx.set(igRef(), { windowStart, calls: used + granted });
    return { granted, resetAt: windowStart + HOUR };
  });
}

/** Instagram said no: use up the budget for the next hour. */
const exhaustInstagram = () => igRef().set({ windowStart: Date.now(), calls: INSTAGRAM_PER_HOUR });

/** Records what the sweep made of a lead on the lead itself (small; the queued finds go in `scans`). */
const markScan = (id, scan) => col.orgs().doc(id).update({ "discovery.scan": { at: FieldValue.serverTimestamp(), ...scan } });

/** What to queue for an AI: only what it needs to judge each find. */
function queued(lead, plan, { review, lines, posts }, score) {
  return {
    id: lead.id,
    name: lead.name,
    kind: lead.kind || null,
    ...(lead.address ? { address: lead.address } : {}),
    score,
    at: FieldValue.serverTimestamp(),
    sites: plan.sites,
    ...(plan.instagram ? { instagram: plan.instagram } : {}),
    known: (lead.knownUpcoming || []).slice(0, KNOWN_SHOWN).map((k) => `${k.date} ${k.title}`),
    events: review.map((e, n) => ({
      n,
      why: e.why,
      title: e.title,
      startsAt: e.startsAt,
      ...(e.endsAt ? { endsAt: e.endsAt } : {}),
      ...(e.location ? { location: e.location } : {}),
      ...(e.repeats ? { repeats: e.repeats } : {}),
      ...(e.price ? { price: e.price } : {}),
      ...(e.description ? { description: e.description.slice(0, 160) } : {}),
      ...(e.url ? { url: e.url } : {}),
      sourceUrl: e.url || plan.sites[0] || null,
    })),
    lines,
    posts,
  };
}

/** Links the sweep found go on the org as found by discovery. */
const SWEEP_SOURCE = { type: "ai", ref: "scan" };

/**
 * Settles one scanned lead (from leadsToScan) with what scanLead read; returns
 * what happened to it. A website its Instagram lists is added to it.
 */
export async function settleScan(lead, scan, ctx) {
  const plan = planLead(lead.links);
  const out = { id: lead.id, name: lead.name };
  if (scan.newLinks?.length) {
    const r = await addOrgLinks(lead.id, scan.newLinks, SWEEP_SOURCE);
    if (r.added) out.linksFound = (out.linksFound || 0) + r.added;
  }
  const ig = (scan.notes || []).find((n) => n.startsWith("Instagram:"));
  // Instagram's limit or a broken token: try the lead again later, not as a lead with nothing.
  if (ig && /rate limit/i.test(ig)) return { ...out, outcome: "deferred", instagram: "rate limit" };
  if (ig && /isn't connected|expired|revoked/i.test(ig)) return { ...out, outcome: "deferred", instagram: ig.replace(/^Instagram:\s*/, "") };
  if (scan.error) {
    await markScan(lead.id, { status: "unreadable" });
    return { ...out, outcome: "unreadable" };
  }
  if (!plan.sites.length && !plan.instagram) {
    await markScan(lead.id, { status: "no links" });
    return { ...out, outcome: "no links" };
  }
  if (unreadable(scan)) {
    await markScan(lead.id, { status: "unreadable" });
    return { ...out, outcome: "unreadable" };
  }
  const parts = splitScan(scan, { known: lead.knownUpcoming || [], from: ctx.from, to: ctx.to });
  const ready = [];
  const review = [];
  for (const e of parts.events) {
    const venue = isPlace(lead) && atLead(lead, e.location) ? lead : e.location ? matchPlace(ctx.places, e.location) : null;
    if (venue) ready.push(toSubmission(e, { venueId: venue.id, lead, site: plan.sites[0] }));
    else review.push({ ...e, why: isPlace(lead) ? "somewhere else" : "venue unknown" });
  }
  for (const e of parts.repeating) review.push({ ...e, why: "repeats" });

  let added = 0;
  const skipped = [];
  for (let i = 0; i < ready.length; i += 50) {
    const r = await submitDiscovered({ runId: await ctx.run(), app: "scan", via: { type: "org", id: lead.id }, events: ready.slice(i, i + 50), by: ctx.by, onlyNew: true });
    added += r.created.length;
    skipped.push(...r.skipped);
  }
  const toJudge = review.length + parts.lines.length + parts.posts.length;
  let status;
  if (toJudge) {
    await col.scans().doc(lead.id).set(queued(lead, plan, { review, lines: parts.lines, posts: parts.posts }, lead.score || 0));
    status = "review";
  } else {
    // Submitting credits the lead; one with nothing to submit is marked checked.
    if (!ready.length) await creditLead({ type: "org", id: lead.id }, { runId: await ctx.run() });
    status = ready.length ? "added" : "nothing";
  }
  await markScan(lead.id, { status, ...(added ? { eventsAdded: added } : {}), ...(toJudge ? { toJudge } : {}) });
  return { ...out, outcome: status, ...(added ? { added } : {}), ...(toJudge ? { toJudge } : {}), ...(skipped.length ? { skipped: skipped.length } : {}) };
}

/** Whether to look for a lead's links: no website of its own, and not looked for in the last LINK_RETRY_DAYS. */
const seeking = (lead, now) => !ownSites(lead.links).length && !linksSoughtRecently(lead.linkSearch || {}, now);

/** Instagram lookups a lead needs from the budget: its own profile, or the handles to guess. */
function instagramNeed(lead, plan, now) {
  if (plan.instagram) return 1;
  return seeking(lead, now) ? handleGuesses(lead.name).length : 0;
}

/**
 * Tries the Instagram handles a lead's name suggests. Returns the profile
 * when one is the lead's (its name, in the area), profiles that might be
 * (`maybe`, for an AI to check), or `limited` when Instagram said no.
 */
async function guessInstagram(lead) {
  const tried = [];
  const maybe = [];
  for (const handle of handleGuesses(lead.name)) {
    tried.push(handle);
    let p;
    try {
      p = await readInstagram({ handle, limit: 15 });
    } catch (err) {
      if (err.status === 429) return { limited: "rate limit" };
      if (err.status === 503) return { limited: err.message };
      continue;
    }
    const verdict = judgeProfile(lead, p);
    if (verdict === "match") return { profile: p, tried };
    if (verdict === "maybe") maybe.push({ url: p.profileUrl, name: p.name || "", bio: String(p.bio || "").slice(0, 160) });
  }
  return { tried, maybe };
}

/** A page read once per batch (a market's vendor list serves all its vendors); null if it can't be read. */
function pageOf(ctx, url) {
  if (!ctx.pages.has(url)) ctx.pages.set(url, fetchPublic(url).catch(() => null));
  return ctx.pages.get(url);
}

const within = (promise, ms, fallback) => Promise.race([promise, new Promise((r) => setTimeout(() => r(fallback), ms))]);

/**
 * Whether a site found by guessing its domain is the lead's: "yes" when it
 * names the business and places it in the area, on its home page or its
 * contact or about page; "maybe" when it only names it (for an AI to check);
 * else "no".
 */
async function confirmSite(page, lead) {
  const { named, local } = judgeSite(page.body, lead, page.url);
  if (!named) return "no";
  if (local) return "yes";
  for (const url of infoPages(page.body, page.url)) {
    const info = await fetchPublic(url, { timeoutMs: 5000 }).catch(() => null);
    if (info && pageInArea(info.body, lead)) return "yes";
  }
  return "maybe";
}

/** A site page as a `maybe` for the AI: its address, title and opening words. */
const siteMaybe = (page) => ({
  url: `${new URL(page.url).origin}/`,
  name: (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(page.body)?.[1] || "").replace(/\s+/g, " ").trim().slice(0, 80),
  bio: htmlToLines(page.body).join(" ").slice(0, 160),
});

/**
 * Looks for a lead's own website and socials without an AI: links next to
 * its name on the page it was found on (a market's vendor list) and on its
 * listing pages (Marketspread, Linktree), then, with no website among them,
 * the domains its name suggests, kept only when the site names it and is in
 * the area. Returns the URLs we don't have yet, and sites that name it but
 * don't say where they are (`maybe`).
 */
async function findLinks(lead, ctx) {
  const have = new Set((lead.links || []).map((l) => normalizeUrl(l.url)?.key).filter(Boolean));
  const listings = (lead.links || []).map((l) => l.url).filter(isListing);
  const found = new Map();
  const maybe = [];
  for (const url of [...new Set([lead.foundAt, ...listings].filter(Boolean))].slice(0, 3)) {
    const page = await pageOf(ctx, url);
    if (!page) continue;
    for (const u of namedLinks(page.body, page.url, lead.name, { about: listings.includes(url) })) {
      const key = normalizeUrl(u)?.key;
      if (key && !have.has(key)) found.set(key, u);
    }
  }
  if (![...found.values()].some((u) => guessLinkKind(u) === "website" && !isListing(u))) {
    // The market or venue it's tied to, which its site may name ("find us at the Lithia Artisans Market").
    const ties = [lead.discoveredVia?.name, ...(lead.partners || []).map((p) => p.name)].filter(Boolean);
    const who = { ...lead, ties };
    const pages = await Promise.all(domainGuesses(lead.name).map((d) => fetchPublic(`https://${d}`, { timeoutMs: 6000 }).catch(() => null)));
    const seen = new Set();
    for (const page of pages) {
      if (!page) continue;
      const home = `${new URL(page.url).origin}/`;
      if (seen.has(home)) continue;
      seen.add(home);
      const verdict = await confirmSite(page, who);
      if (verdict === "yes") {
        found.set(normalizeUrl(home)?.key || home, home);
        break;
      }
      if (verdict === "maybe") maybe.push(siteMaybe(page));
    }
  }
  const urls = [...found.values()];
  return { urls, maybe: urls.some((u) => guessLinkKind(u) === "website" && !isListing(u)) ? [] : maybe.slice(0, 2) };
}

/**
 * Sweeps one lead. With no website of its own, it first looks for its links
 * (findLinks, then guessed Instagram handles), adds what it finds and scans
 * with them; then it scans and settles the lead.
 */
async function sweepOne(lead, ctx) {
  const out = { id: lead.id, name: lead.name };
  let linksFound = 0;
  let profile = null;
  let maybe = [];
  const sameAs = [];
  if (seeking(lead, ctx.now)) {
    const tried = [];
    const { urls, maybe: sites } = await within(findLinks(lead, ctx), 30_000, { urls: [], maybe: [] });
    maybe = sites;
    if (urls.length) {
      const r = await addOrgLinks(lead.id, urls, SWEEP_SOURCE);
      linksFound += r.added;
      lead = { ...lead, links: [...(lead.links || []), ...r.links] };
      if (r.alreadyOn) sameAs.push(...r.alreadyOn.map((a) => a.org));
    }
    if (!planLead(lead.links).instagram && !ownSites(lead.links).length && handleGuesses(lead.name).length) {
      const g = await guessInstagram(lead);
      if (g.limited) return { ...out, outcome: "deferred", instagram: g.limited, ...(linksFound ? { linksFound } : {}) };
      tried.push(...(g.tried || []));
      if (g.profile) {
        const r = await addOrgLinks(lead.id, [g.profile.profileUrl], SWEEP_SOURCE);
        if (r.added) {
          linksFound += 1;
          lead = { ...lead, links: [...(lead.links || []), ...r.links] };
          profile = g.profile;
        } else if (r.alreadyOn) sameAs.push(...r.alreadyOn.map((a) => a.org));
      } else maybe = [...maybe, ...(g.maybe || [])];
    }
    // Still no website: don't look again for LINK_RETRY_DAYS.
    if (!ownSites(lead.links).length) {
      await col.orgs().doc(lead.id).update({
        "discovery.links": { triedAt: FieldValue.serverTimestamp(), tried, ...(maybe.length ? { maybe } : {}), ...(sameAs.length ? { onOtherOrg: sameAs } : {}) },
      });
    }
  }
  const plan = planLead(lead.links);
  const extra = { ...(linksFound ? { linksFound } : {}), ...(maybe.length ? { maybe: maybe.length } : {}), ...(sameAs.length ? { sameAs: sameAs[0].name } : {}) };
  if (!plan.sites.length && !plan.instagram && !profile) {
    await markScan(lead.id, { status: "no links" });
    return { ...out, outcome: "no links", ...extra };
  }
  const scan = await scanLead(lead, { from: ctx.from, to: ctx.to, now: ctx.now, ...(profile ? { profile } : {}) }).catch((err) => ({ error: err.message }));
  const res = await settleScan(lead, scan, ctx);
  return { ...res, ...extra, ...(linksFound || res.linksFound ? { linksFound: linksFound + (res.linksFound || 0) } : {}) };
}

/**
 * One batch of the sweep: scans up to BATCH of the leads next_leads would
 * offer that haven't been scanned this week, within this hour's Instagram
 * budget, and settles each. Returns the run, what happened to each lead, how
 * many are left, and `waitUntil` when only leads with Instagram are left and
 * the budget is spent.
 */
export async function sweepLeads({ runId, by = null } = {}) {
  const started = Date.now();
  const from = localDate(new Date(started));
  const to = localDate(new Date(started + SWEEP_DAYS * 864e5));
  const { leads, remaining } = await leadsToScan({ limit: 60 });
  if (!leads.length) return { runId: runId || null, remaining: 0, results: [] };

  const need = new Map(leads.map((l) => [l.id, instagramNeed(l, planLead(l.links), started)]));
  const wanted = leads.slice(0, BATCH).reduce((n, l) => n + need.get(l.id), 0);
  const { granted, resetAt } = await reserveInstagram(wanted);
  let igLeft = granted;
  const picked = [];
  for (const l of leads) {
    if (picked.length >= BATCH) break;
    const n = need.get(l.id);
    if (n > igLeft) continue;
    igLeft -= n;
    picked.push(l);
  }
  if (!picked.length) return { runId: runId || null, remaining, results: [], waitUntil: new Date(resetAt).toISOString() };

  const places = (await col.orgs().select("name", "address", "kind").get()).docs.map((d) => ({ id: d.id, ...d.data() })).filter(isPlace);
  let runPromise = runId ? Promise.resolve(runId) : null;
  const ctx = {
    from,
    to,
    now: started,
    places,
    // Pages read this batch, such as a market's vendor list.
    pages: new Map(),
    by,
    // One run for the batch (and the session, when the page passes it back), opened when first needed.
    run: () => (runPromise ||= openRun(null, "scan", by).then((ref) => ref.id)),
  };
  const results = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, picked.length) }, async () => {
      while (next < picked.length && Date.now() - started < START_BY_MS) {
        const lead = picked[next++];
        results.push(await sweepOne(lead, ctx).catch((err) => ({ id: lead.id, name: lead.name, outcome: "failed", error: err.message })));
      }
    }),
  );
  const deferred = results.filter((r) => r.outcome === "deferred");
  if (deferred.some((r) => r.instagram === "rate limit")) await exhaustInstagram();
  const instagramError = deferred.find((r) => r.instagram && r.instagram !== "rate limit")?.instagram;
  return {
    runId: runPromise ? await runPromise : null,
    remaining: remaining - results.filter((r) => r.outcome !== "deferred" && r.outcome !== "failed").length,
    results,
    ...(instagramError ? { instagramError } : {}),
  };
}

/** Admin: where the sweep stands. Counts this week's scans by outcome, the leads still to scan and the queue. */
export async function sweepStatus() {
  const now = Date.now();
  const snap = await col.orgs().select("discovery").get();
  const counts = { toScan: 0, review: 0, nothing: 0, added: 0, reviewed: 0, "no links": 0, unreadable: 0 };
  for (const d of snap.docs) {
    const disc = d.data().discovery || {};
    const status = disc.scan?.status;
    if (status === "review") counts.review++;
    else if (scannedRecently(disc, now)) {
      if (status in counts) counts[status]++;
    } else if (!restReason(disc, now)) counts.toScan++;
  }
  const ig = (await igRef().get()).data() || {};
  const fresh = !ig.windowStart || now - ig.windowStart >= HOUR;
  return {
    ...counts,
    instagram: { used: fresh ? 0 : ig.calls || 0, perHour: INSTAGRAM_PER_HOUR, ...(fresh ? {} : { resetAt: new Date(ig.windowStart + HOUR).toISOString() }) },
  };
}

// ---------- the AI's side: review_scans and settle_scans ----------

/** Queued scans, best lead first, with past events left out. */
export async function reviewScans({ limit = 10 } = {}) {
  const today = localDate(new Date());
  const ids = (await col.scans().select("score").get()).docs.map((d) => ({ id: d.id, score: d.data().score || 0 }));
  ids.sort((a, b) => b.score - a.score);
  const size = Math.min(Math.max(1, Number(limit) || 10), 25);
  const docs = await getMany(col.scans(), ids.slice(0, size).map((d) => d.id));
  return {
    remaining: ids.length,
    leads: docs.map(({ score, at, ...s }) => ({
      ...s,
      events: (s.events || []).filter((e) => e.repeats || e.startsAt.slice(0, 10) >= today).map(({ sourceUrl, ...e }) => e),
    })),
  };
}

/**
 * Settles queued leads: accepts their stored events by `n` (with a venue,
 * dates for a repeating one, or a better title or description where given),
 * marks the rest checked, or retires them or marks them out of area. Each
 * lead leaves the queue.
 */
export async function settleScans({ app, runId, leads, by }) {
  if (!Array.isArray(leads) || !leads.length) throw new HttpError(400, "leads must be a non-empty list.");
  const settled = [];
  for (const item of leads) {
    const id = String(item?.id || "");
    try {
      if (item.retire || item.outOfArea) {
        const r = await markChecked({ id, retire: item.retire, outOfArea: item.outOfArea, runId });
        settled.push({ id, ...(item.retire ? { retired: true, rejected: r.rejected || 0 } : { outOfArea: true }) });
        continue;
      }
      const snap = await col.scans().doc(id).get();
      const scan = snap.exists ? snap.data() : null;
      const events = [];
      const problems = [];
      for (const pick of item.events || []) {
        const stored = scan?.events?.find((e) => e.n === pick.n);
        if (!stored) {
          problems.push(`no queued event ${pick.n}`);
          continue;
        }
        const venue = pick.venue || (isPlace(scan) ? { id } : null);
        const isLead = venue?.id === id;
        const base = {
          title: pick.title || tidyTitle(stored.title),
          startsAt: stored.startsAt,
          ...(stored.endsAt ? { endsAt: stored.endsAt } : {}),
          ...(pick.description || stored.description ? { description: pick.description || stored.description } : {}),
          venue,
          ...(pick.organizer ? { organizer: pick.organizer } : {}),
          orgs: pick.orgs || (isLead ? [] : [{ id, kind: scan.kind || "performer" }]),
          ...(stored.price ? { price: stored.price } : {}),
          links: stored.url ? [{ url: stored.url, label: "More info" }] : [],
          sourceUrl: stored.sourceUrl || stored.url,
          confidence: pick.confidence ?? 0.7,
        };
        if (pick.dates?.length) for (const d of pick.dates) events.push({ ...base, startsAt: d, endsAt: undefined });
        else events.push(base);
      }
      if (events.length) {
        const r = await submitDiscovered({ runId, app, via: { type: "org", id }, events, by });
        runId = r.runId;
        settled.push({ id, created: r.created.length, updated: r.updated.length, ...(r.skipped.length ? { skipped: r.skipped } : {}), ...(problems.length ? { problems } : {}) });
      } else {
        await creditLead({ type: "org", id }, { runId });
        settled.push({ id, checked: true, ...(problems.length ? { problems } : {}) });
      }
    } catch (err) {
      settled.push({ id, error: err.message });
    }
  }
  const left = (await col.scans().select().get()).size;
  return { runId: runId || null, settled, remaining: left };
}

// ---------- the AI's side: missing_links and set_links ----------

/**
 * Records what an AI found for leads with no links: the links (added to the
 * org, which the sweep then scans in its next batch), or `none` when it found
 * nothing, so the lead isn't offered again for LINK_RETRY_DAYS.
 */
export async function setLinks({ leads }) {
  if (!Array.isArray(leads) || !leads.length) throw new HttpError(400, "leads must be a non-empty list.");
  const results = [];
  for (const item of leads) {
    const id = String(item?.id || "");
    try {
      const ref = col.orgs().doc(id);
      if (item.links?.length) {
        const r = await addOrgLinks(id, item.links, { type: "ai", ref: "links" });
        if (r.added) {
          const scan = (await ref.get()).data()?.discovery?.scan;
          // Scanned again in the sweep's next batch, unless it's waiting in the queue.
          await ref.update({ "discovery.links": FieldValue.delete(), ...(scan && scan.status !== "review" ? { "discovery.scan": FieldValue.delete() } : {}) });
        }
        results.push(r);
      } else if (item.none) {
        if (!(await ref.get()).exists) throw new HttpError(404, `No org with id ${id}.`);
        await ref.update({ "discovery.links.noneAt": FieldValue.serverTimestamp() });
        results.push({ id, none: true });
      } else results.push({ id, error: "send links, or none: true" });
    } catch (err) {
      results.push({ id, error: err.message });
    }
  }
  return { results };
}
