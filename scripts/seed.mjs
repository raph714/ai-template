#!/usr/bin/env node
// Seeds the Firestore emulator with an admin, a few sources and sample events.
// Refuses to run against a real project.
//
//   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 npm run seed -- you@example.com

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  console.error("Set FIRESTORE_EMULATOR_HOST (e.g. 127.0.0.1:8080). This script only seeds the emulator.");
  process.exit(1);
}
process.env.GCLOUD_PROJECT ||= "roguetoday-events";

const { col } = await import("../functions/src/db.js");
const { saveAdminEvent, saveAdminOrg, saveSource } = await import("../functions/src/ingest.js");
const { sampleSnapshot } = await import("./sample-events.mjs");

const email = (process.argv[2] || "admin@example.com").toLowerCase();
await col.admins().doc(email).set({ addedBy: "seed" });
const user = { uid: "seed", email };

for (const s of [
  { name: "Example venue calendar", url: "https://example.com/calendar", notes: "Placeholder source" },
  { name: "Example town events", url: "https://example.org/events", notes: "Placeholder source" },
]) {
  await saveSource({ ...s, status: "active" }, email);
}

await saveAdminOrg(user, { name: "Example Pizza", orgKind: "vendor", links: [{ kind: "website", url: "https://example.com/pizza" }] });

const { events } = sampleSnapshot();
for (const e of events) {
  await saveAdminEvent(user, {
    event: {
      title: e.title,
      description: e.description,
      startsAt: e.allDay ? e.date : `${e.date}T${e.start}`,
      endsAt: e.end ? `${e.date}T${e.end}` : undefined,
      allDay: e.allDay,
      venue: e.venue,
      price: e.price,
      links: e.links,
    },
    status: "approved",
  });
}
console.log(`Seeded admin ${email}, 2 sources, 1 org and ${events.length} approved events.`);
process.exit(0);
