# Event data: sources and shape (draft spec)

**Status:** phases 1–4 are built (see *Phases*). Setup steps are in [INFRASTRUCTURE.md](INFRASTRUCTURE.md#8-event-data-setup); the API for the pizza site is in [EVENTS_API.md](EVENTS_API.md).

## Goal

Replace the placeholder events in `public/events.js` with real data from two sources now, and leave room for a third later:

| Source | When | Trust |
|--------|------|-------|
| **AI discovery**: I search for local events with AI in the Claude or ChatGPT desktop app | Now | Low: needs review |
| **Pizza site API**: my pizza gigs pushed from the pizza site | Now | High: approved straight away |
| **Business owners**: people claim a business and post their own events | Later | High once the claim is verified |

The rule that keeps the later phase cheap: **the pizza site is the first "business" with an API key.** Everything we build for it (organizations, keys scoped to one organization, upserts by external ID) is what a claimed business uses later.

## Data model (Firestore)

### Everyone is an org

Every business, group, band and place is one record in `organizations`. A **venue** is an org of kind `venue`: a place events happen at, with an address and a map pin (a winery, a bar, a gallery, a park, fairgrounds). An **organizer** is a group with no place of its own that puts on events (a guitar society, a market's organizers, a promoter). An event records its venue (`venueId`), who puts it on if that isn't the venue (`organizerId`), and everyone else in it (`orgIds`), all org ids. A venue's own event has no organizer, and neither the venue nor the organizer is also in `orgIds`.

### `organizations/{orgId}`

```
name, slug, kind: "venue" | "organizer" | "performer" | "vendor" | "foodTruck"   // foodTruck: food trucks, carts and trailers; treated like vendor wherever sellers are
address?, geo?             // for a place: geo is { lat, lng, query, at } or { miss: true, query, at }; manual: true for a hand-placed pin
description, image
linkIds[]                  // → links, in display order
claim: {                   // empty until claimed
  status: "unclaimed" | "pending" | "verified",
  ownerUids: [],           // Firebase Auth users who can edit
  verifiedAt, verifiedBy
}
createdBy: { type: "ai" | "admin" | "api", ref }
```

A vendor or food truck can have an address too (a maker's shop, a truck's regular spot) and be an event's venue without becoming kind `venue`.

`geo` places a venue on the map view. Each site build looks up the venues of its events that have none for their current address (`query`) with OpenStreetMap's Nominatim, one a second, inside the coverage area, for up to 150 seconds; the rest wait for the next build. A miss is retried after 30 days, and a changed name or address is looked up again unless the pin is `manual`.

### `events/{eventId}`

```
title, description
startsAt, endsAt           // Timestamps; displayed in America/Los_Angeles
allDay
venueId                    // where: an org, usually of kind venue
organizerId?               // who puts it on, if not the venue
orgIds[]                   // who else is in it: acts and others (never the venue or the organizer)
price: { text, isFree, min?, max? }
image
linkIds[]

status: "pending" | "approved" | "rejected" | "cancelled"
source: {
  type: "ai" | "api" | "admin" | "owner",
  ref,                     // discovery run ID, API key ID, or user UID
  externalId?,             // the source's own ID, used for upserts
  url?,                    // where the AI found it
  confidence?              // AI only, 0–1
}
lineup?: { by, at }        // an admin flagged it as having many vendors or artists to find; see next_leads
hasVendors?: true          // it has vendors, not listed in orgIds: a market's vendor list is never complete
vendorIds?: string[]       // those vendors, as far as discovery confirmed them: never shown or published, only the network reads them
dedupeKey                  // venueId + local date + start time
hideAfter                  // endsAt, end of day if all day, else startsAt + 3h; the page hides the event after this
review?: { by, at, action, duplicateOf? }   // set when an admin approves, rejects or edits, or a duplicate is superseded
createdAt, updatedAt
```

Unique key for upserts: `(source.ref, source.externalId)`. The pizza site sends the same ID again to update or cancel an event.

### `links/{linkId}`
Websites, socials, ticket pages and the like, in one collection shared by every kind of record. Organizations (venues included) and events hold no URLs of their own, just `linkIds[]` pointing here; anything new that needs links (performers, series) does the same.

```
kind: "website" | "tickets" | "instagram" | "facebook" | "tiktok"
    | "youtube" | "spotify" | "bandcamp" | "email" | "other"
url                        // normalized: https, no tracking parameters
label?                     // display text, e.g. "Buy tickets"
source: { type, ref }      // same provenance as events
createdAt, updatedAt
```

- Read with a batched get of the item's `linkIds`. The array order is the display order.
- One link can be listed by several items, e.g. a bar's website on both its org and its venue.
- The site reads an item's links alongside it: an event page shows the event's ticket link, then the venue's and organizers' websites and socials.
- Matching: a known website or social URL is the strongest sign that two records are the same org or venue, so AI discovery and the API look links up by normalized `url` before creating anything.
- The same precedence rules apply: automated sources never overwrite or delete a link a human added.

### `sources/{sourceId}` (seed list for AI discovery)
`name, url, urlKey, notes, status: "active" | "suggested" | "retired", lastCheckedAt, createdAt, createdBy`
The AI suggests sources with `add_source`; an admin approves them in `/admin`.

### `discoveryRuns/{runId}` (AI audit trail)
`startedAt, app: "claude" | "chatgpt" | "import", queries[], sourcesVisited[], found, created, updated, skipped, errors[]`

### `apiKeys/{keyId}`
`orgId, orgName, hashedKey, prefix, label, scopes: ["events:write"], createdAt, createdBy, lastUsedAt, revoked`
The key is shown once when created and stored only as a SHA-256 hash. Admins can read the list (label, org, prefix) in the dashboard.

## Ingest paths

All writes go through Cloud Functions (needs the Blaze plan). The admin dashboard only reads, plus approve and reject. The public site never touches Firestore (see *Publishing the site*).

### 1. Events API (pizza site now, businesses later)

```
PUT    /api/v1/events/{externalId}   create or update
DELETE /api/v1/events/{externalId}   cancel (sets status: "cancelled")
GET    /api/v1/events                list this key's events
Authorization: Bearer <api key>
```

- The key maps to one `orgId`; events are always attached to that org. A key can't write another org's events.
- Venue: by `venueId` (an org id), or by name and address, which we match or create. An optional `organizer` (`{ id }` or `{ name, links }`) names who puts it on.
- Links: the request may include `links[]` (`kind`, `url`, `label`). They replace the links this key added before and leave other sources' links alone.
- Validation: required fields, `endsAt` after `startsAt`.
- Events from a trusted key are approved straight away. They reach the site at the next publish (see below).
- The pizza site calls it whenever a gig is added, changed or removed. A nightly full sync can be added if webhooks get missed.

### 2. AI discovery (Claude or ChatGPT desktop app)

There's no AI on our servers: no scheduled agent and no LLM API bill. I run discovery by hand in the Claude or ChatGPT desktop app, using the app's own web search, and the results come into the system as pending events.

**Connector (main path).** A small remote MCP server, a Cloud Function at `/mcp`, added to both apps as a custom connector. Sign-in uses OAuth with an admin's Google account, checked against `admins`. Tools:

| Tool | Does |
|------|------|
| `get_instructions` | The discovery prompt, kept in the repo at `functions/src/discovery-prompt.md`, so both apps use the same one |
| `list_sources` | The seed list in Firestore (venue sites, local calendars, ticketing and social pages), with when each was last checked |
| `find_matches` | Looks up orgs and events by name, address, link URL or venue and start time, so the AI checks before it submits. Places (kind `venue`, or with an address) come back under `venues`, the rest under `orgs` |
| `submit_events` | Takes events in the schema above (plus `source.url` and `confidence`) and runs the steps below |
| `add_source` | Suggests a new seed source; an admin approves it |
| `reject_event` | Takes an event off the calendar, pending or approved. `reason` is one of `duplicate`, `cancelled`, `out of scope`, `wrong details`, `not an event`, with an optional `note`. `duplicate` needs `duplicateOf`, the live event to keep, which gains the duplicate's orgs, vendors, links and `lineup` flag, and the duplicate is rejected with `review.action: "duplicate"` and `duplicateOf`. `cancelled` sets status `cancelled`; the rest set `rejected` with the reason as `review.action` |
| `migrate_to_orgs` | One-time move off the old `venues` collection. Each venue that is the same business as an org we have (its owning org, a shared link or the same name, never a performer by name, nor an organizer by a link alone unless one name holds the other, since an organizer shares its website with the places it runs; one venue per org, best match first) folds into that org, which keeps its id and gains the venue's address, pin, links and discovery history; any other venue becomes an org of kind `venue` under the venue's id. Orgs that are places (paired with a venue, holding events at their own place under the old `placeOrgId`, or organizers with an address) become kind `venue` (vendors and food trucks keep their kind). Each event's `venueId` becomes its venue's org, its `organizerId` the only organizer among its orgs, and neither stays in `orgIds`; events then listed twice collapse. Reports the plan unless `apply`; safe to run again |
| `merge_places` | Merges a duplicate org (`mergeId`, a venue or not) into the one kept (`keepId`), the same as *Merge* in `/admin`: links, missing fields, events (as venue, organizer, act or vendor) and references move over, events then listed twice collapse, and `mergeId` is deleted. Takes `keepName` and `mergeName` too, so the approval prompt shows names, and refuses the merge if either doesn't match its id. A claimed org can only be kept |

**Paste import (fallback).** For when the connector isn't set up or isn't working: the prompt asks the AI for JSON in the same schema, and I paste it into an *Import* box in `/admin`. It goes through the same steps.

A session: open a chat in either app with the connector on and say "run discovery" (optionally for a town, a source or a date range). The AI gets the instructions, works through the sources and open searches ("live music Medford this weekend"), checks matches, and submits. Then I review the queue in `/admin`.

What `submit_events` and the import do:

1. Matches or creates the venue, organizer and orgs (created as unclaimed), checking known links first, and adds any websites or socials it found to `links`. The venue is the org with that id, else one sharing a link, else a place by name (a band of the same name doesn't count), else a new org of kind `venue`; an organizer taken as a venue becomes kind `venue`, and a venue gains an address it lacks. The organizer is the one sent as `organizer`, else the only org on the event filed as an organizer. An org on the event that is the venue's own business isn't added: it's the venue. A venue also matches on its street address (however "South" or "Highway" is written) or on its name without spaces and kind-of-place words ("Stone River Winery" is "StoneRiver Vineyard"), unless the addresses differ. An org also matches on its name without spaces or a company suffix ("StoneRiver LLC" is "Stone River"). Admins merge orgs that slipped through from **Find duplicates** on the Venues and Orgs tabs (orgs also pair up on a shared social handle); the merge points everything at the one kept and rejects events that are then listed twice. A claimed org is never merged away.
2. Looks for the same event at the venue that day: a listing starting within two hours, or either one all-day (a matinee and an evening show stay apart), that also has a similar title or a shared org, so two acts at the same venue and time aren't merged. Titles match when one contains the other, they share half their words, or every word of a title of two or more words is in the other, counting plurals and one-letter misspellings ("Gutridge", "Guthridge") as the same word. An exact `dedupeKey` match comes first. A later all-day copy doesn't wipe a pending event's time, and when duplicates are folded the copy with a start time is kept. If an event from a higher-trust source already exists, skips it. If an AI event exists and is still pending, updates it; once an admin has approved or edited it, AI leaves it alone.
3. Writes new events as `status: "pending"`.
4. Logs the run in `discoveryRuns`, with which app it came from, and returns a summary to the chat (created, updated, skipped and why).

**Never** overwrites events from the API, an admin or an owner, and never edits claimed orgs; at most it flags a possible change for review.

### 2b. Network discovery (crawling the graph)

Events already tie venues and orgs together, so the data is a graph: two orgs at the same event, or an org at a venue, are an edge. Vendors, bands and venues work with the same people again and again, so the best place to look for new events is the pages of the orgs and venues we already know. Each search turns up new partners, and those become the next searches.

**No new edge storage.** Edges come from every org on an event: `venueId`, `organizerId`, `orgIds[]` and `vendorIds[]` (approved and pending events; rejected and cancelled ones don't count), rebuilt from the events on each call (`functions/src/network.js`, with the pure graph and ordering in `lib/network.js`). For markets and festivals the AI lists every vendor it can find in `orgs` (up to 60 per event), since those lists add the most edges. The page shows links only for an event's first three non-vendor orgs, so a long vendor list stays off the event card.

**Frontier fields** on `organizations`:

```
discovery: {
  checkedAt?,              // last time the AI searched this one
  checks,                  // how many times
  eventsFound,             // new events those searches turned up
  partnersFound,           // new orgs those searches turned up
  outOfArea?,              // all its events are outside the coverage area
  skipUntil?,              // set from /admin
  retired?,                // set from /admin or mark_checked
  lastRunId?
}
discoveredVia?             // { type: "org", id }, the lead it was found from
```

**Connector tools:**

| Tool | Does |
|------|------|
| `next_leads` | Orgs to search next (venues included), with their links, known partners, the upcoming events we already have, and `marketGaps` (upcoming markets, fairs, art walks or `hasVendors` events on it with fewer than 8 orgs, counting `vendorIds` and the orgs found via its venue and orgs, and any event an admin flagged with `lineup`, flagged ones first). Ordered by expected yield, `leadScore`: productivity so far (`eventsFound + partnersFound` per check, capped at 6), or 2 for a never-searched lead, plus a hub score (+3 for market gaps, +4 more for a flagged event, log of upcoming events and partners, +1 vendor, +0.5 organizer, +1.5 for a food truck (kind `foodTruck`, or an org that isn't a performer with truck, cart or trailer in its name or description) and +1 more if it has a website of its own, +1.5 for a node that has hosted a food truck, up to +3 for several); ties go to the least recently checked. Skips retired, skipped and `outOfArea` leads, leads waiting in the scan queue, and anything checked in the last 7 days, unless one of its events was flagged since it was checked. `from` limits it to one org, its partners and the nodes found from it. Each lead also has its `description`, and `foodTruck: true` or `hostsFoodTrucks: n` where they apply |
| `add_orgs` | Adds up to 100 orgs without an event (a market's roster, a festival lineup), default kind vendor, with links and a short description. Each becomes a lead. Existing orgs only gain links, except that a vendor sent as `foodTruck` (here or in `submit_events`) becomes one. Credits `via` with the orgs added and counts them on the run (`orgsAdded`) |
| `get_network` | An org's partners: who it shares events with, how often, and where |
| `submit_events` | Takes an optional `via: { type: "org", id }`, the lead being searched (`type` may be left out; `"venue"` is still taken). Credits that lead's counts, sets `checkedAt`, sets `discoveredVia` on new orgs, and adds the lead to the run's `leads[]`. An event sent with two or more vendors (vendors and food trucks count alike) gets `hasVendors` and moves them from `orgIds` to `vendorIds`. On an event it can't otherwise change (reviewed, or from a higher-ranked source) it still records the vendors, and for one flagged with `lineup` its acts and organizers too; new vendor orgs get `discoveredVia` the lead, else its organizer, else its venue |
| `read_instagram` | A business account's Instagram profile and recent posts (caption, local post time, type, URL), through Meta's Business Discovery API: `GET /{our IG user id}?fields=business_discovery.username(<handle>){…}`, made as our own Instagram business account. The token (a System User token from Meta Business Settings, with `instagram_basic`, `instagram_manage_insights`, `pages_show_list`, `pages_read_engagement`, `business_management`) is the `META_IG_TOKEN` secret in Secret Manager (`firebase functions:secrets:set META_IG_TOKEN`), bound to the `api` function. Personal accounts can't be read. Pages of older posts with `after`. Rate limit about 200 calls an hour |
| `mark_checked` | Records a lead searched with nothing found, so it moves down the list; `outOfArea: true` takes it off the list. `retire: true` is for leads out of scope (established theatres, touring acts, college teams): see *Retiring* below |

**Server scan (the sweep).** Reads leads without an AI, so the AI only sees what needs judging (`functions/src/sweep.js`, with the pure rules in `lib/sweep.js`). An admin starts it from `/admin` → Discovery → Server scan; the page calls the `admin` function's `sweepLeads` action a batch at a time (up to 20 leads, 5 at once) while the tab is open. Each batch takes the leads `next_leads` would offer that haven't been scanned in 7 days, best first, reads each with the same code as `scan_leads`, and settles it:

- **no links** (no website or Instagram) or **unreadable** (every page and its Instagram failed): left for the AI, which offers them through `next_leads` as before.
- **Dated events it can place** go through `submit_events` as app `scan` (source type `ai`, confidence 0.7, pending), crediting the lead. A place is the lead itself (an event with no location, or the lead's address, name or town), else the one known place the location names by street address or name. With `onlyNew`, an event already listed is skipped rather than updating a pending copy. Titles lose emoji and all capitals.
- **To judge:** events it can't place (a performer's gig at an unknown venue, a venue's event somewhere else), repeating events (RRULE) whose title isn't known, date lines from its pages (only for sites with no structured events, whose calendar otherwise says it all) and captions from the last 30 days that mention a date, day or time, minus anything naming an event we have. These go in `scans/{orgId}` and the lead rests (`waiting for AI review`) until an AI settles it.
- **nothing:** marked checked, like `mark_checked`.

**Missing links.** A lead with no website of its own (Instagram, Facebook and listings like Marketspread or Linktree don't count) has its links looked for before it's scanned, at most once every 60 days (`discovery.links.triedAt`), with the pure rules in `lib/links.js`:

1. **Pages that list it:** the page it was found on (`foundAt`, such as a market's vendor list, read once per batch for all its vendors) and its listing pages. A link counts if its text or URL is the lead's name ("instagram.com/curbsideking_541" for Curbside King) or it comes right after the lead's name (a vendor card); on a listing page about the lead alone, its socials and a link labelled as its website count too. Never the page's own links, share buttons or platform links.
2. **Guessed domains**, when that found no website: `name.com`, `name-with-dashes.com`, the name without the kind of business on the end (`craterrock.com` for Crater Rock Museum), the part before an "and" (`dunbarfarms.com`), and `name.net` and `name.org`, none under 6 letters, all fetched at once. A site counts only if it names the lead (its title, site name or heading, or the domain is the whole name and the page says it), isn't a parked or for-sale page, and places it in the area on its home page or its contact or about page. A town only counts with its state ("Ashland, OR"), because Medford, Ashland and Jacksonville are elsewhere too and "talent" and "phoenix" are words. Other things that count: a name only the Rogue Valley has (Grants Pass, Rogue Valley, Southern Oregon), a 975xx ZIP code or a 541 phone number in its text, meta tags or JSON-LD, the lead's street address, or the market or venue it's tied to. A site that names the lead but doesn't say where it is goes in `maybe` for the AI to check.
3. **Guessed Instagram handles**, when there's still no website or Instagram: up to two from its name (`bigospuds`, `big_o_spuds`; none under 6 letters), looked up through Business Discovery within the sweep's budget. A profile whose name is the lead's and whose name or bio is in the area (a Rogue Valley town, Southern Oregon, Oregon, ", OR") counts; one that's only half right goes in `discovery.links.maybe` for an AI to confirm.

What it finds is added to the org (`addOrgLinks`) and the lead is scanned with it in the same batch. A link another org already has isn't added; it's recorded as `onOtherOrg`, a likely duplicate. Separately, a lead's Instagram profile often lists its website: one we don't have is added and, when the lead has no site, read in the same scan (`scan_leads` reports it as `newLinks`). What's still missing goes to the AI through `missing_links` and `set_links`.

The lead records the outcome in `discovery.scan: { at, status, eventsAdded?, toJudge? }` (status `no links`, `unreadable`, `added`, `nothing`, `review`, then `reviewed`). `submit_events` with `via`, `mark_checked` and `settle_scans` take a lead out of the queue; `add_orgs` doesn't. The sweep keeps Instagram to 150 lookups an hour (`meta/instagram`) so the AI keeps some of Meta's ~200; when only leads with Instagram are left it returns `waitUntil` and the page waits. If Instagram hits its limit the batch defers those leads; if the token is missing or expired the page stops with the error. The `admin` function has the `META_IG_TOKEN` secret for this.

| Tool | Does |
|------|------|
| `missing_links` | Leads with nothing to scan (no website of their own, no Instagram), best first, minus retired, out-of-area and skipped ones and those an AI found nothing for in the last 60 days: name, kind, address, description, found via, three partners, the links it has, and `maybe` Instagram profiles and websites from the sweep's guesses, or `sameAs` when a guessed handle is on another org |
| `set_links` | Up to 50 leads by id: `links` (added with `addOrgLinks`: not to a claimed org, and not a link another org has, which comes back as `alreadyOn`), after which the lead's scan is cleared so the next batch scans it; or `none`, which sets `discovery.links.noneAt` |
| `review_scans` | The queue, best lead first: per lead its known events (up to 15), queued events (numbered `n`, with `why`), `lines` and `posts`. Past events are left out |
| `settle_scans` | Up to 25 leads: accepts queued events by `n`, with an optional `venue`, `dates` (one event per date, for a repeating one), `title`, `description`, `organizer`, `orgs`; with no events marks the lead checked; or `retire` / `outOfArea` |

**A network session** ("run network discovery", optionally from one org): `review_scans` and `settle_scans` until the queue is empty, then `next_leads`, then for each lead read its website's events page, its Instagram (`read_instagram`) and Facebook, search "<name> <town>" and "<name> and <partner>", submit with `via`, and repeat with the new orgs the results add. For a market or fair: add the organizer's whole roster with `add_orgs`, put vendors confirmed for its dates on the event, then read each vendor's show schedule for more markets, and read the calendars of venues that host markets. Only events inside the coverage area are submitted; a touring act's out-of-area dates are skipped, and an org with nothing local gets `outOfArea`. A session has no fixed lead count: it runs until about ten leads in a row turn up nothing, checking vendor sites in parallel where it can.

**Scope.** Discovery looks for small, local and independent events: small businesses and makers (bars, breweries, cafés, shops, galleries, studios, farms, maker markets, local bands, workshops, community events). Established theatres and performing-arts institutions, touring shows and college athletics are out of scope; the discovery prompt names them.

**Retiring.** Retiring a lead (from `/admin` or `mark_checked` with `retire`) sets `discovery.retired`, rejects the pending, unreviewed events it's the venue, organizer or an org of that came from discovery (`source.type` `ai` or `import`, with `review.action: "lead retired"`), and makes `submit_events` refuse new events whose venue or any org is retired. Approved events and ones from the API or an admin aren't rejected, but site builds leave out every approved event whose venue, organizer or any org is retired, so they come off the site at the next publish. *Restore* undoes the retirement, which brings those back at the next publish, but not the rejections.

**Admin:** Discovery → Network lists what `next_leads` would return, with partner counts (click for the partners and shared events), search counts, what each was found via, and *Skip 30 days* and *Retire* (which asks first). *Show resting leads* lists the hidden ones with *Restore*, which also clears `checkedAt` so the lead comes back as new. Leads with market gaps say so under their name. Recent runs show how many leads each run searched and how many orgs it added.

**Admin: Venues, Orgs and Network tabs.** All three come from one admin action, `getGraph`, which returns every org (event, upcoming and partner counts, next event, links, discovery status) and the edges between them (shared pending or approved events). *Venues* lists the orgs of kind `venue` and *Orgs* the rest, as searchable, sortable tables with *Edit* (name, address or kind, links), *Retire*/*Restore*, partner details and *Graph*. *Network* (experimental) draws the graph as a force layout: dot size is event count, colour is the org's kind, and clicking a dot lists its connections. Unconnected and retired nodes are hidden unless ticked.

### 3. Admin (now) and owners (later)

- `/admin` gets a **review queue**: pending AI events with their source link. Approve, edit, reject.
- Admins can also add events by hand (`source.type: "admin"`).
- **Later:** an owner signs in, asks to claim an org, an admin verifies it, and their UID goes into `claim.ownerUids`. They then edit their org's events in a small dashboard and can create API keys for their own systems. Same collections and rules, no migration.

## Precedence

`owner` > `api` > `admin` > `ai`. A higher source always wins on the same event: when the API or an admin adds an event, lower-ranked duplicates are marked rejected with `review.duplicateOf`. Once an org is claimed, AI only suggests.

## Security rules (summary)

The public site reads nothing from Firestore, so nothing is publicly readable.

- `events`, `organizations`, `links`, `sources`, `siteBuilds`, `discoveryRuns`, `apiKeys`: admins read; nobody writes from the client. Every write goes through Cloud Functions, which check the caller is an admin. Later: owners get rules for their own org, its venues and events, and the links those list.
- `oauthClients`, `oauthCodes`, `oauthTokens` (the connector's sign-in): no client access.

## Publishing the site

The main page is a **pre-rendered static page**. It has no Firestore connection. An admin previews each new version in the dashboard and publishes it by hand.

### Build
A Cloud Function reads approved events from today onward, with their venues, organizers, orgs and links, and freezes them into a **snapshot**, stored gzipped on the build's `siteBuilds` document (no Cloud Storage needed; that holds thousands of events). It renders `index.html` from that snapshot with the page template, `public/index.template.html`, which is deployed with the site so each channel renders with its own code. The events are in the HTML for the list view, and the same data is embedded as JSON for the calendar and map views (each event's `venue` carries `lat` and `lng` when the venue has been placed). The map view loads Leaflet from unpkg (pinned, with integrity hashes) and OpenStreetMap's tiles (grayed out in CSS) only when it's opened, and shows one day at a time: a banner per venue with each event's time and title, which opens the event's dialog. Events whose venue has no place are listed under the map.

- Field mapping from the current placeholders: `venue` is the venue name, `area` is replaced by the venue's address, `price` is `price.text`, `start`/`end` come from the timestamps. The category tag, its colors and the Featured badge are removed.
- `public/events.js` goes away.

### Keeping it current without daily publishes
A small script on the page hides list-view events whose `endsAt` has passed and drops empty day headings, so the page stays correct for days after a publish. The calendar still shows past days of the current month.

### `siteBuilds/{buildId}`
```
status: "draft" | "live" | "superseded"
createdAt, createdBy, publishedAt?, publishedBy?
eventCount, eventIds[]
changes: { added[], updated[], removed[] }   // compared with the live build
snapshot                   // gzipped JSON
previewUrl                 // the staging channel's URL
hostingVersion?            // Hosting version it went live in
```

### Preview and publish (admin dashboard)
- **Build preview:** runs the build and deploys it to the existing **`staging`** channel. It's the staging site's current files with only `index.html` swapped, made with the Hosting REST API. The dashboard shows the staging link and what changed since the live build.
- **Publish:** renders the same snapshot with the **live** site's template, and releases a new live version: the live site's files with only `index.html` swapped. It doesn't clone staging, because staging runs `dev` code that hasn't been released yet. The events are exactly what you previewed. The page around them can differ only if `dev` has unreleased changes to the page.
- **History:** a list of past builds with *Republish* for rollback.

### Code releases
CI renders the page from the **live** snapshot for production and PR previews, so code releases keep the live events and draft events never go live through a deploy. For staging, CI uses the newest draft snapshot if there is one, so a push to `dev` doesn't wipe a preview you haven't published yet. The render step is one shared module, used by both CI and the build function.

## Phases

1. **Schema and static publishing:** built. Collections, rules, seed data (`npm run seed`, emulator only), render step (`npm run build`), build/preview/publish in `/admin` → Site.
2. **Events API:** built. `functions/src/http.js`, API keys in `/admin` → API keys. The pizza site still has to call it ([EVENTS_API.md](EVENTS_API.md)).
3. **Admin review queue:** built. `/admin` → Review and Events.
4. **AI discovery:** built. Prompt, paste import and sources in `/admin` → Discovery; the connector at `/mcp` with OAuth sign-in.
5. **Network discovery:** built. `functions/src/network.js`, the connector tools, the network section of the prompt, and `/admin` → Discovery → Network.
6. **Later:** claiming, owner dashboard, owner API keys.

## Open questions

- Check that the custom connector works with OAuth sign-in in both desktop apps (ChatGPT may need developer mode turned on).
- Recurring events (weekly trivia, residencies): store a rule and expand it, or have the source send each date?
- Should well-known AI sources (e.g. a venue's own calendar) skip review once they've proven accurate?
- Does the pizza site need anything back from us (e.g. our event URL)?
- Should a change from the pizza site build and publish the site on its own, or always wait for an admin to publish?
