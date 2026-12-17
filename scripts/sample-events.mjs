// Placeholder events for local builds and CI checks, dated relative to today.
// Never deployed: previews, staging and production render real snapshots.

import { makeSnapshot } from "../functions/src/lib/snapshot.js";
import { TIME_ZONE, hideAfter, localDate, zonedParts, zonedToUtc } from "../functions/src/lib/time.js";

const BLURB =
  "Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.\n\n" +
  "Praesent sapien massa, convallis a pellentesque nec, egestas non nisi. Vivamus suscipit tortor eget felis porttitor volutpat.";

const SAMPLES = [
  [0, "19:30", "23:00", "Lorem Ipsum Live", "Dolor Hall", "12 Main St, Medford, OR", "$15 adv / $20 door"],
  [1, "18:00", "21:00", "Consectetur Cinema Club", "The Amet Room", "40 Oak St, Ashland, OR", "$10"],
  [3, "11:00", "16:00", "Sed Do Night Market", "Consectetur Yard", "8 River Rd, Grants Pass, OR", "Free"],
  [3, "20:00", "23:30", "Adipiscing After Dark", "Sed Do Cellar", "215 E 6th St, Medford, OR", "$12"],
  [5, "19:00", "21:30", "Tempor Incididunt Talks", "Tempor Gallery", "99 Pine St, Jacksonville, OR", "Pay what you can"],
  [8, "18:30", "22:00", "Eiusmod Supper Club", "Adipiscing Works", "3 Mill St, Talent, OR", "$45"],
  [10, null, null, "Ut Labore Print Fair", "Ut Labore Pier", "1 Lake Dr, Shady Cove, OR", "Free"],
  [12, "21:00", null, "Magna Aliqua Late Set", "Magna Club", "77 Front St, Medford, OR", "$20"],
  [15, "10:00", "13:00", "Enim Ad Minim Workshop", "Tempor Gallery", "99 Pine St, Jacksonville, OR", "$30"],
  [17, "19:00", "22:00", "Veniam Quis Listening Party", "The Amet Room", "40 Oak St, Ashland, OR", "$8"],
  [24, "11:00", "14:00", "Ullamco Laboris Brunch", "Consectetur Yard", "8 River Rd, Grants Pass, OR", "$25"],
  [36, "19:00", "21:00", "Duis Aute Quiz Night", "Magna Club", "77 Front St, Medford, OR", ""],
];

// Rough spots in each sample town, for the map view. Shady Cove is left off,
// so the "not on the map" list has something in it.
const PLACES = {
  "Dolor Hall": [42.3265, -122.8756],
  "The Amet Room": [42.1946, -122.7095],
  "Consectetur Yard": [42.4393, -123.3272],
  "Sed Do Cellar": [42.3251, -122.8691],
  "Tempor Gallery": [42.3136, -122.9667],
  "Adipiscing Works": [42.2457, -122.7884],
  "Magna Club": [42.3279, -122.8741],
};

export function sampleSnapshot(now = new Date(), tz = TIME_ZONE) {
  const t = zonedParts(now, tz);
  const events = SAMPLES.map(([offset, start, end, title, venue, address, price], i) => {
    const at = (hhmm) => {
      const [hh, mm] = (hhmm || "00:00").split(":").map(Number);
      return zonedToUtc(t.y, t.m, t.d + offset, hh, mm, tz);
    };
    const allDay = !start;
    const startsAt = at(start);
    const endsAt = end ? at(end) : null;
    return {
      id: `sample-${i + 1}`,
      title,
      description: BLURB,
      date: localDate(startsAt, tz),
      start,
      end,
      allDay,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt ? endsAt.toISOString() : null,
      hideAfter: hideAfter({ startsAt, endsAt, allDay }, tz).toISOString(),
      price,
      isFree: price === "Free",
      image: "",
      venue: { name: venue, address, ...(PLACES[venue] ? { lat: PLACES[venue][0], lng: PLACES[venue][1] } : {}) },
      orgs: [],
      links: i === 0 ? [{ kind: "tickets", url: "https://example.com/tickets", label: "Buy tickets" }] : [],
    };
  });
  return makeSnapshot(events, { buildId: "sample", generatedAt: now, tz });
}
