import assert from "node:assert/strict";
import { test } from "node:test";
import { atLead, handleGuesses, judgeProfile, linksSoughtRecently, matchPlace, sameOrgName, splitLocation, splitScan, tidyTitle, toSubmission, unreadable } from "../functions/src/lib/sweep.js";
import { fetchableSite, mentionsWhen } from "../functions/src/lib/scan.js";
import { restReason, scannedRecently } from "../functions/src/lib/network.js";

const barn = { id: "barn", name: "The Barn", kind: "venue", address: "1 Main St, Talent, OR 97540" };
const places = [
  barn,
  { id: "sr", name: "Stone River Winery", kind: "venue", address: "5 Oak Rd, Talent, OR" },
  { id: "hall1", name: "Grange Hall", kind: "venue", address: "10 Elm St, Medford, OR" },
  { id: "hall2", name: "Grange Hall", kind: "venue", address: "22 Pine St, Ashland, OR" },
];

test("locations split into a name and an address", () => {
  assert.deepEqual(splitLocation("The Barn, 1 Main St, Talent"), { name: "The Barn", address: "1 Main St, Talent" });
  assert.deepEqual(splitLocation("1 Main St, Talent"), { name: "", address: "1 Main St, Talent" });
  assert.equal(splitLocation(""), null);
});

test("an event is at the lead with no location, its address, its name or just its town", () => {
  assert.equal(atLead(barn, undefined), true);
  assert.equal(atLead(barn, "1 Main Street, Talent"), true);
  assert.equal(atLead(barn, "The Barn"), true);
  assert.equal(atLead(barn, "Talent, OR"), true);
  assert.equal(atLead(barn, "Grange Hall, 10 Elm St, Medford"), false);
  assert.equal(atLead(barn, "The Barn, 9 Other Rd, Medford"), false);
});

test("a location matches one known place, by address or name", () => {
  assert.equal(matchPlace(places, "StoneRiver Vineyard, Talent")?.id, "sr");
  assert.equal(matchPlace(places, "5 Oak Road, Talent")?.id, "sr");
  assert.equal(matchPlace(places, "Grange Hall, 22 Pine St, Ashland")?.id, "hall2");
  // Two places by that name and no address to tell them apart.
  assert.equal(matchPlace(places, "Grange Hall"), null);
  assert.equal(matchPlace(places, "Somewhere New, 9 Elm St, Medford"), null);
});

test("a scan splits into new events, repeating ones, lines and captions", () => {
  const known = [{ date: "2026-12-17", title: "Jazz Night" }, { date: "2026-12-18", title: "Weekly Trivia" }];
  const scan = {
    events: [
      { title: "Jazz Night", startsAt: "2026-12-17T19:00" },
      { title: "Open Mic", startsAt: "2026-12-18T18:00" },
      { title: "Too Far", startsAt: "2027-06-01" },
      { title: "Trivia", startsAt: "2026-01-06T18:00", repeats: "FREQ=WEEKLY" },
      { title: "Bingo", startsAt: "2026-01-07T18:00", repeats: "FREQ=WEEKLY" },
    ],
    snippets: { "https://x": ["Dec 20 · something"] },
    posts: [
      { postedAt: "2026-12-15T10:00", caption: "Big show this Friday! 8pm", url: "p1" },
      { postedAt: "2026-12-14T10:00", caption: "New sandwiches", url: "p2" },
      { postedAt: "2026-12-13T10:00", caption: "Open Mic tomorrow night", url: "p3" },
    ],
  };
  const parts = splitScan(scan, { known, from: "2026-12-16", to: "2027-02-14" });
  assert.deepEqual(parts.events.map((e) => e.title), ["Open Mic"]);
  assert.deepEqual(parts.repeating.map((e) => e.title), ["Bingo"]);
  // A site with a calendar: its date lines say the same.
  assert.deepEqual(parts.lines, []);
  assert.deepEqual(parts.posts, [{ date: "2026-12-15", url: "p1", caption: "Big show this Friday! 8pm" }]);

  const textOnly = splitScan({ snippets: { a: ["Dec 20 · Jazz Night again", "Every Tuesday trivia"], b: ["Dec 21 · Carols"] } }, { known, from: "2026-12-16", to: "2027-02-14" });
  assert.deepEqual(textOnly.lines, ["Every Tuesday trivia", "Dec 21 · Carols"]);
});

test("unreadable only when no page and no Instagram could be read", () => {
  assert.equal(unreadable({ read: [{ url: "a", error: "HTTP 500" }] }), true);
  assert.equal(unreadable({ read: [{ url: "a", error: "HTTP 500" }, { url: "b" }] }), false);
  assert.equal(unreadable({ read: [{ url: "a", error: "HTTP 500" }], posts: [{ caption: "x" }] }), false);
  assert.equal(unreadable({ read: [], notes: ["Instagram: Instagram couldn't look up @x"] }), true);
  assert.equal(unreadable({ read: [{ url: "a" }] }), false);
});

test("titles lose emoji and capitals", () => {
  assert.equal(tidyTitle("🎉 LIVE MUSIC W/ THE BAND"), "Live Music W/ The Band");
  assert.equal(tidyTitle("Open Mic ✨"), "Open Mic");
  assert.equal(tidyTitle("DJ Kat"), "DJ Kat");
});

test("a scanned event becomes submit_events input", () => {
  const e = { title: "OPEN MIC", startsAt: "2026-12-18T18:00", price: "0", url: "https://barn.com/e/1" };
  assert.deepEqual(toSubmission(e, { venueId: "barn", lead: barn, site: "https://barn.com/" }), {
    title: "Open Mic",
    startsAt: "2026-12-18T18:00",
    venue: { id: "barn" },
    orgs: [],
    price: "Free",
    links: [{ url: "https://barn.com/e/1", label: "More info" }],
    sourceUrl: "https://barn.com/e/1",
    confidence: 0.7,
  });
  const band = { id: "bx", name: "Band X", kind: "performer" };
  const s = toSubmission({ title: "Band X", startsAt: "2026-12-19", price: "15" }, { venueId: "sr", lead: band, site: "https://bandx.com/" });
  assert.deepEqual(s.orgs, [{ id: "bx", kind: "performer" }]);
  assert.equal(s.price, "$15");
  assert.equal(s.sourceUrl, "https://bandx.com/");
});

test("captions that say when", () => {
  assert.equal(mentionsWhen("Live music this Friday!"), true);
  assert.equal(mentionsWhen("doors at 7pm"), true);
  assert.equal(mentionsWhen("See you Dec 19"), true);
  assert.equal(mentionsWhen("New sweaters in stock"), false);
});

test("a queued lead rests until an AI settles it, and the sweep waits a week", () => {
  const now = Date.UTC(2026, 11, 16);
  assert.equal(restReason({ scan: { status: "review", at: new Date(now) } }, now), "waiting for AI review");
  assert.equal(restReason({ scan: { status: "no links", at: new Date(now) } }, now), null);
  assert.equal(scannedRecently({ scan: { at: new Date(now - 2 * 864e5) } }, now), true);
  assert.equal(scannedRecently({ scan: { at: new Date(now - 8 * 864e5) } }, now), false);
  assert.equal(scannedRecently({}, now), false);
});

test("handle guesses come from the name, and short ones are skipped", () => {
  assert.deepEqual(handleGuesses("Big O' Spuds"), ["bigospuds", "big_o_spuds"]);
  assert.deepEqual(handleGuesses("Gourdgeous"), ["gourdgeous"]);
  assert.deepEqual(handleGuesses("The Barn"), []);
  assert.deepEqual(handleGuesses(""), []);
});

test("a guessed profile is the lead's only by name and town", () => {
  const lead = { name: "Big O Spuds" };
  assert.equal(judgeProfile(lead, { name: "Big O' Spuds 🥔", bio: "Grants Pass, OR" }), "match");
  assert.equal(judgeProfile(lead, { name: "Big O Spuds", bio: "Southern Oregon's best" }), "match");
  assert.equal(judgeProfile(lead, { name: "Big O Spuds", bio: "Boise, ID. Tots or fries?" }), "maybe");
  assert.equal(judgeProfile(lead, { name: "Spud Life", bio: "Medford" }), "maybe");
  assert.equal(judgeProfile(lead, { name: "Spud Life", bio: "Boise" }), "no");
  assert.equal(sameOrgName("Stone River LLC", "StoneRiver"), true);
  assert.equal(sameOrgName("Barn", "Barnyard Brewing"), false);
});

test("sites to read from an Instagram profile's website", () => {
  assert.equal(fetchableSite("www.bigospuds.com"), "https://www.bigospuds.com/");
  assert.equal(fetchableSite("https://linktr.ee/bigospuds"), null);
  assert.equal(fetchableSite("https://facebook.com/x"), null);
  assert.equal(fetchableSite(""), null);
});

test("a lead whose links weren't found waits 60 days", () => {
  const now = Date.UTC(2026, 11, 16);
  assert.equal(linksSoughtRecently({ triedAt: new Date(now - 10 * 864e5) }, now), true);
  assert.equal(linksSoughtRecently({ noneAt: new Date(now - 61 * 864e5) }, now), false);
  assert.equal(linksSoughtRecently({}, now), false);
});
