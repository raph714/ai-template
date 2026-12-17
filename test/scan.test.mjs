import assert from "node:assert/strict";
import { test } from "node:test";
import { calendarFeeds, privateAddress, dateSnippets, eventPageLinks, htmlToLines, inWindow, jsonLdEvents, parseIcs, planLead, squarespaceEvents, toLocal, tribeEvents } from "../functions/src/lib/scan.js";

test("times come back as local wall clock", () => {
  assert.equal(toLocal("2026-12-16T03:30:00Z"), "2026-12-15T19:30");
  assert.equal(toLocal("2026-12-15 18:30:00"), "2026-12-15T18:30");
  assert.equal(toLocal("2026-12-15"), "2026-12-15");
  assert.equal(toLocal(Date.UTC(2026, 11, 16, 3, 30)), "2026-12-15T19:30");
  assert.equal(toLocal("soon"), null);
});

test("JSON-LD events, including in a graph", () => {
  const html = `<script type="application/ld+json">{"@graph":[{"@type":"WebPage"},{"@type":"MusicEvent","name":"Jazz &amp; Wine","startDate":"2026-12-18T19:00-08:00","location":{"@type":"Place","name":"The Barn","address":{"streetAddress":"1 Main St","addressLocality":"Talent"}},"offers":{"price":"15"}}]}</script><script type="application/ld+json">{bad</script>`;
  assert.deepEqual(jsonLdEvents(html), [{ title: "Jazz & Wine", startsAt: "2026-12-18T19:00", location: "The Barn, 1 Main St, Talent", price: "15", from: "jsonld" }]);
});

test("Events Calendar and Squarespace feeds", () => {
  const t = tribeEvents({ events: [{ title: "Trivia", start_date: "2026-12-16 18:00:00", end_date: "2026-12-16 20:00:00", url: "https://x.org/e/1", venue: { venue: "Dos Mariposas", city: "Jacksonville" } }, { title: "Fair", all_day: true, start_date: "2027-01-23 00:00:00" }] });
  assert.equal(t[0].startsAt, "2026-12-16T18:00");
  assert.equal(t[0].endsAt, "2026-12-16T20:00");
  assert.equal(t[0].location, "Dos Mariposas, Jacksonville");
  assert.equal(t[1].startsAt, "2027-01-23");
  const s = squarespaceEvents({ upcoming: [{ title: "Open Mic", startDate: Date.UTC(2026, 11, 17, 3), fullUrl: "/events/open-mic" }] }, "https://bar.com");
  assert.deepEqual(s, [{ title: "Open Mic", startsAt: "2026-12-16T19:00", url: "https://bar.com/events/open-mic", from: "squarespace" }]);
});

test("iCal feeds, folded lines, dates and recurrence", () => {
  const ics = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART;TZID=America/Los_Angeles:20261215T183000\r\nDTEND;TZID=America/Los_Angeles:20261215T194500\r\nSUMMARY:Sound Healing\\, group\r\nLOCATION:Studio\r\n , Jacksonville\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20270123\r\nSUMMARY:Fair\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nDTSTART:20260107T020000Z\r\nRRULE:FREQ=WEEKLY;BYDAY=WE\r\nSUMMARY:Trivia\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nDTSTART:20261220T020000Z\r\nSTATUS:CANCELLED\r\nSUMMARY:Gone\r\nEND:VEVENT\r\nEND:VCALENDAR";
  const ev = parseIcs(ics);
  assert.equal(ev.length, 3);
  assert.deepEqual(ev[0], { title: "Sound Healing, group", startsAt: "2026-12-15T18:30", endsAt: "2026-12-15T19:45", location: "Studio, Jacksonville", from: "ical" });
  assert.equal(ev[1].startsAt, "2027-01-23");
  assert.equal(ev[2].startsAt, "2026-01-06T18:00");
  const kept = inWindow(ev, "2026-12-14", "2027-02-12").map((e) => e.title);
  assert.deepEqual(kept, ["Sound Healing, group", "Fair", "Trivia"]);
  assert.deepEqual(inWindow([{ ...ev[2], repeats: "FREQ=WEEKLY;UNTIL=20260301T000000Z" }], "2026-12-14", "2027-02-12"), []);
});

test("event pages and calendar feeds are found on a home page", () => {
  const html = `<a href="/events/">Upcoming Events</a><a href="https://www.bar.com/menu">Menu</a><a href="/calendar">Calendar</a><a href="https://other.com/events">x</a><a href="/wp-login.php">events</a>
    <iframe src="https://calendar.google.com/calendar/embed?src=abc%40group.calendar.google.com&ctz=America%2FLos_Angeles"></iframe><a href="webcal://bar.com/feed.ics">Subscribe</a>`;
  assert.deepEqual(eventPageLinks(html, "https://bar.com/"), ["https://bar.com/events", "https://bar.com/calendar"]);
  assert.deepEqual(calendarFeeds(html, "https://bar.com/"), ["https://calendar.google.com/calendar/ical/abc%40group.calendar.google.com/public/basic.ics", "https://bar.com/feed.ics"]);
});

test("date and weekly lines are kept with context", () => {
  const lines = htmlToLines("<script>var d='Dec 5'</script><h2>Live Music</h2><p>Saturday, Dec. 19 &middot; 7pm</p><p>Aime Barbuto</p><p>Trivia every Wednesday at 6</p><footer>© 2026 Bar</footer><p>Menu</p>");
  assert.deepEqual(dateSnippets(["Grand opening February 13th 2021", "Fire on September 8, 2020"], 25, 2026), []);
  assert.deepEqual(dateSnippets(lines, 25, 2026), ["Live Music · Saturday, Dec. 19 · 7pm · Aime Barbuto", "Trivia every Wednesday at 6"]);
});

test("a lead's own sites are read, not socials or ticketing", () => {
  const p = planLead([{ kind: "instagram", url: "https://instagram.com/bar" }, { kind: "facebook", url: "https://facebook.com/bar" }, { kind: "website", url: "https://bar.com" }, { kind: "tickets", url: "https://www.eventbrite.com/e/1" }, { kind: "other", url: "https://bar.com/about" }]);
  assert.deepEqual(p, { sites: ["https://bar.com/"], instagram: "https://instagram.com/bar" });
});

test("private addresses are refused", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "172.20.0.1", "192.168.1.1", "100.64.0.1", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) assert.equal(privateAddress(ip), true, ip);
  for (const ip of ["8.8.8.8", "172.32.0.1", "2606:4700::1111"]) assert.equal(privateAddress(ip), false, ip);
});
