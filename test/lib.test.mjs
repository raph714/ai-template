import assert from "node:assert/strict";
import { test } from "node:test";
import { closeStarts, hideAfter, localDate, localTime, parseEventTime, zonedToUtc } from "../functions/src/lib/time.js";
import { addressKey, guessLinkKind, normalizeUrl, sameAddress, similarOrgNames, similarTitles, similarVenueNames, socialHandle } from "../functions/src/lib/text.js";
import { normalizeEventInput } from "../functions/src/lib/validate.js";
import { blurbOf, renderPage, timeRange } from "../functions/src/lib/render.js";
import { diffSnapshots, makeSnapshot, packSnapshot, toPublicEvent, unpackSnapshot } from "../functions/src/lib/snapshot.js";

test("local times are read in Pacific time, across DST", () => {
  assert.equal(zonedToUtc(2026, 12, 12, 19, 30).toISOString(), "2026-12-13T03:30:00.000Z"); // PST
  assert.equal(zonedToUtc(2026, 7, 4, 21, 0).toISOString(), "2026-07-05T04:00:00.000Z"); // PDT
  const p = parseEventTime("2026-12-12T19:30");
  assert.equal(localDate(p.date), "2026-12-12");
  assert.equal(localTime(p.date), "19:30");
  assert.equal(parseEventTime("2026-12-12").dateOnly, true);
  assert.equal(parseEventTime("2026-12-13T03:30:00Z").date.toISOString(), "2026-12-13T03:30:00.000Z");
  assert.equal(parseEventTime("not a date"), null);
  assert.equal(parseEventTime("2026-13-01"), null);
});

test("hideAfter: end, end of day for all-day, or start + 3h", () => {
  const s = parseEventTime("2026-12-12T19:30").date;
  assert.equal(hideAfter({ startsAt: s, endsAt: null, allDay: false }).toISOString(), "2026-12-13T06:30:00.000Z");
  const day = parseEventTime("2026-12-12").date;
  assert.equal(hideAfter({ startsAt: day, endsAt: null, allDay: true }).toISOString(), "2026-12-13T08:00:00.000Z");
});

test("URLs are normalized for matching", () => {
  const a = normalizeUrl("http://www.Example.com/Calendar/?utm_source=x&b=2&a=1#top");
  assert.equal(a.url, "https://www.example.com/Calendar?a=1&b=2");
  assert.equal(a.key, "example.com/calendar?a=1&b=2");
  assert.equal(normalizeUrl("example.com").url, "https://example.com");
  assert.equal(normalizeUrl("Hello@Example.com").url, "mailto:hello@example.com");
  assert.equal(normalizeUrl("javascript:alert(1)"), null);
  assert.equal(normalizeUrl("not a url"), null);
  // Every way of writing one handle matches the same profile; posts and events don't.
  const ig = ["https://www.instagram.com/SomeBand/", "instagram.com/someband?igsh=abc", "https://m.instagram.com/someband", "https://instagram.com/@someband", "https://www.instagram.com/someband/reels/"];
  for (const u of ig) assert.equal(normalizeUrl(u).key, "instagram.com/someband", u);
  assert.equal(normalizeUrl("instagram.com/someband?igsh=abc").url, "https://instagram.com/someband");
  assert.equal(normalizeUrl("https://www.instagram.com/p/Cx123/").key, "instagram.com/p/cx123");
  assert.equal(normalizeUrl("https://www.tiktok.com/@SomeBand?lang=en").key, "tiktok.com/@someband");
  assert.equal(normalizeUrl("https://www.tiktok.com/@someband/video/123").key, "tiktok.com/@someband/video/123");
  assert.equal(normalizeUrl("https://twitter.com/SomeBand").key, normalizeUrl("x.com/someband").key);
  assert.equal(normalizeUrl("https://www.facebook.com/profile.php?id=42&sk=about").key, "facebook.com/profile.php?id=42");
  assert.equal(normalizeUrl("https://www.facebook.com/events/12345/").key, "facebook.com/events/12345");
  assert.equal(guessLinkKind("https://m.instagram.com/someband"), "instagram");
  assert.equal(guessLinkKind("https://instagram.com/x"), "instagram");
  assert.equal(guessLinkKind("https://www.eventbrite.com/e/1"), "tickets");
});

test("similar titles", () => {
  assert.ok(similarTitles("The Example Band LIVE", "Example Band"));
  assert.ok(similarTitles("Trivia Night at the Hall", "Trivia at the Hall"));
  assert.ok(!similarTitles("Example Pizza", "Jazz Quartet"));
  // Seen as duplicates on the calendar: misspelled names, a title inside a longer one, plurals.
  assert.ok(similarTitles("Jared Gutridge", "Live Music with Jared Guthridge"));
  assert.ok(similarTitles("Bryan Oliver Trio", "New Year's Eve with the Brian Oliver Trio"));
  assert.ok(similarTitles("Holiday Crafting & Cookie Party", "Holiday Crafts & Cookies Family Event"));
  assert.ok(!similarTitles("Jim Quinby", "Open Mic at Wild Goose Cafe"));
  assert.ok(!similarTitles("Lisa and Dean", "Holiday Winemaker Dinner"));
  assert.ok(!similarTitles("The Giantess", "The Smokin' Gundersons"));
});

test("listings at one venue and day are one event when they start within two hours", () => {
  assert.ok(closeStarts("v1|2026-12-18|16:00", "v1|2026-12-18|17:00"));
  assert.ok(closeStarts("v1|2026-12-19|all-day", "v1|2026-12-19|19:00"));
  assert.ok(!closeStarts("v1|2026-12-20|14:00", "v1|2026-12-20|19:30"), "matinee and evening shows stay apart");
});

test("event input is validated and normalized", () => {
  const { value, errors } = normalizeEventInput({
    title: "  Example  Band ",
    startsAt: "2026-12-12T19:30",
    endsAt: "2026-12-12T22:00",
    venue: { name: "Hall", address: "1 Main St", links: ["hall.com"] },
    price: "Free",
    links: [{ url: "https://tix.example.com/1", label: "Tickets" }, { url: "https://tix.example.com/1/" }],
    confidence: 0.8,
  });
  assert.deepEqual(errors, []);
  assert.equal(value.title, "Example Band");
  assert.equal(value.price.isFree, true);
  assert.equal(value.links.length, 1, "duplicate links are dropped");
  assert.equal(value.links[0].kind, "tickets");
  assert.equal(value.venue.links[0].url, "https://hall.com");

  const bad = normalizeEventInput({ title: "", startsAt: "2026-12-12T19:30", endsAt: "2026-12-12T18:00" });
  assert.equal(bad.value, null);
  assert.ok(bad.errors.some((e) => e.includes("title")));
  assert.ok(bad.errors.some((e) => e.includes("endsAt")));
  assert.ok(bad.errors.some((e) => e.includes("venue")));

  assert.equal(normalizeEventInput({ title: "x", startsAt: "2026-12-12", venue: "Hall" }).value.allDay, true);
  assert.ok(normalizeEventInput({ title: "x", startsAt: "2026-12-12", venue: "Hall" }, { requireExternalId: true }).errors.length);
});

const stored = {
  id: "e1",
  title: "Example <Band>",
  description: "First para.\n\nSecond para.",
  startsAt: new Date("2026-12-13T03:30:00Z"),
  endsAt: new Date("2026-12-13T06:00:00Z"),
  allDay: false,
  price: { text: "$10", isFree: false },
  linkIds: ["l1"],
};
const linksById = new Map([
  ["l1", { kind: "tickets", url: "https://tix.example.com/1", label: "Buy" }],
  ["l2", { kind: "website", url: "https://hall.example.com", label: "" }],
]);

test("public events carry only what the page shows", () => {
  const e = toPublicEvent(stored, { venue: { name: "Hall", address: "1 Main St", linkIds: ["l2", "l1"] }, orgs: [], linksById });
  assert.equal(e.date, "2026-12-12");
  assert.equal(e.start, "19:30");
  assert.equal(e.end, "22:00");
  assert.equal(e.hideAfter, "2026-12-13T06:00:00.000Z");
  assert.deepEqual(e.links.map((l) => l.kind), ["tickets", "website"], "event links first, no duplicates");
  assert.equal(timeRange(e), "7:30 PM – 10:00 PM");
  assert.equal(blurbOf(e.description), "First para.");
});

test("food trucks are sellers: their links stay off the page, like vendors", () => {
  const withL = new Map([...linksById, ["l3", { kind: "website", url: "https://truck.example.com", label: "" }]]);
  const orgs = [{ kind: "foodTruck", linkIds: ["l3"] }, { kind: "vendor", linkIds: ["l3"] }];
  const e = toPublicEvent({ ...stored, linkIds: ["l1"] }, { venue: null, orgs, linksById: withL });
  assert.ok(!e.links.some((l) => l.url === "https://truck.example.com"));
  const { value } = normalizeEventInput({ title: "Poke night", startsAt: "2026-12-12T17:00", venue: { name: "Hall" }, orgs: [{ name: "Pacific Poke", kind: "foodTruck" }] });
  assert.equal(value.orgs[0].kind, "foodTruck");
});

test("an event with no links of its own links to the page it was found on", () => {
  const found = { ...stored, linkIds: [], source: { type: "ai", url: "https://cal.example.com/trivia" } };
  const e = toPublicEvent(found, { venue: { name: "Hall", address: "", linkIds: ["l2"] }, linksById });
  assert.deepEqual(e.links.map((l) => l.url), ["https://cal.example.com/trivia", "https://hall.example.com"]);
  const own = toPublicEvent({ ...found, linkIds: ["l1"] }, { venue: null, linksById });
  assert.deepEqual(own.links.map((l) => l.url), ["https://tix.example.com/1"], "its own links win");
});

test("the page renders escaped events and embedded JSON", () => {
  const e = toPublicEvent(stored, { venue: { name: "Hall", address: "" }, linksById });
  const snap = makeSnapshot([e], { buildId: "b1" });
  const html = renderPage("<main><!--@events--></main><!--@data-->", snap);
  assert.ok(html.includes("Example &lt;Band&gt;"));
  assert.ok(!html.includes("<Band>"));
  assert.ok(html.includes('data-hide-after="2026-12-13T06:00:00.000Z"'));
  assert.ok(html.includes("December 2026"));
  assert.ok(html.includes('<script type="application/json" id="event-data">'));
  assert.ok(html.includes("\\u003cBand>"), "JSON can't close the script tag");
  assert.throws(() => renderPage("<main></main>", snap), /marker/);
  assert.ok(renderPage("<!--@events--><!--@data-->", makeSnapshot([])).includes("Nothing on the books"));
});

test("snapshots pack, unpack and diff", () => {
  const a = makeSnapshot([{ id: "1", title: "A", date: "2026-12-12", hideAfter: "x" }, { id: "2", title: "B", date: "2026-12-13", hideAfter: "x" }]);
  const b = makeSnapshot([{ id: "2", title: "B2", date: "2026-12-13", hideAfter: "y" }, { id: "3", title: "C", date: "2026-12-14", hideAfter: "x" }]);
  assert.deepEqual(unpackSnapshot(packSnapshot(a)), a);
  const d = diffSnapshots(b, a);
  assert.deepEqual(d.added.map((e) => e.id), ["3"]);
  assert.deepEqual(d.updated.map((e) => e.id), ["2"]);
  assert.deepEqual(d.removed.map((e) => e.id), ["1"]);
  assert.deepEqual(diffSnapshots(a, null).added.length, 2);
});

test("addresses match however the street is written", () => {
  assert.ok(sameAddress("1701 South Pacific Highway, Medford, OR 97501", "1701 S Pacific Hwy, Medford, OR"));
  assert.ok(sameAddress("123 E. 4th Street, Suite 2, Medford", "123 East 4th St, Medford, OR"));
  assert.ok(sameAddress("1701 S Pacific Hwy", "1701 South Pacific Highway, Medford, OR"));
  assert.ok(!sameAddress("100 Main St, Ashland, OR", "100 Main Street, Medford, OR"));
  assert.ok(!sameAddress("100 Main St, Medford", "102 Main St, Medford"));
  assert.equal(addressKey("Talent, OR"), null);
  assert.equal(addressKey(""), null);
});

test("venue names match without spaces and kind-of-place words", () => {
  assert.ok(similarVenueNames("Stone River Winery", "StoneRiver Vineyard"));
  assert.ok(similarVenueNames("The Stone River Winery", "StoneRiver"));
  assert.ok(!similarVenueNames("Rogue Valley Winery", "Rogue Valley Brewing"));
  assert.ok(!similarVenueNames("Medford Armory", "Medford National Guard Armory"));
  assert.ok(!similarVenueNames("The Bar", "Bar Room"));
});

test("org names match without spaces and company suffixes", () => {
  assert.ok(similarOrgNames("Stone River", "StoneRiver LLC"));
  assert.ok(similarOrgNames("The Mercy Duo", "Mercy Duo"));
  assert.ok(similarOrgNames("Stone River Winery", "StoneRiver Vineyard", "venue", "venue"));
  assert.ok(!similarOrgNames("Stone River Winery", "StoneRiver Vineyard", "vendor", "venue"));
  assert.ok(!similarOrgNames("Mercy Duo", "Mercy Trio"));
  assert.ok(!similarOrgNames("Co", "Co LLC"));
  assert.equal(socialHandle("instagram.com/someband"), "someband");
  assert.equal(socialHandle("tiktok.com/@someband"), "someband");
  assert.equal(socialHandle("example.com/someband"), "");
});
