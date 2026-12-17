#!/usr/bin/env node
// Renders public/index.html from public/index.template.html and a snapshot.
//
//   node scripts/build-site.mjs --snapshot sample    placeholder events (default)
//   node scripts/build-site.mjs --snapshot live      the build that's live now
//   node scripts/build-site.mjs --snapshot staging   the newest unpublished preview, else live
//   node scripts/build-site.mjs --snapshot empty     no events
//   node scripts/build-site.mjs --snapshot file.json a snapshot file
//
// "live" and "staging" read Firestore with GOOGLE_APPLICATION_CREDENTIALS
// (or the emulator if FIRESTORE_EMULATOR_HOST is set). SITE_SNAPSHOT can be
// used instead of --snapshot.

import { copyFile, readFile, writeFile } from "node:fs/promises";
import { renderPage } from "../functions/src/lib/render.js";
import { makeSnapshot, unpackSnapshot } from "../functions/src/lib/snapshot.js";
import { sampleSnapshot } from "./sample-events.mjs";

const root = new URL("../", import.meta.url);
const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const mode = arg("snapshot") || process.env.SITE_SNAPSHOT || "sample";

async function fromFirestore(which) {
  const { initializeApp } = await import("firebase-admin/app");
  const { getFirestore } = await import("firebase-admin/firestore");
  initializeApp({ projectId: process.env.FIREBASE_PROJECT || "roguetoday-events" });
  const builds = getFirestore().collection("siteBuilds");
  const latest = async (status) => {
    const snap = await builds.where("status", "==", status).get();
    const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    list.sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
    return list[0] || null;
  };
  const build = (which === "staging" && (await latest("draft"))) || (await latest("live"));
  if (!build) {
    console.log(`No ${which === "staging" ? "draft or live" : "live"} build yet; rendering an empty page.`);
    return makeSnapshot([]);
  }
  console.log(`Using ${build.status} build ${build.id} (${build.eventCount} events).`);
  return unpackSnapshot(build.snapshot);
}

async function loadSnapshot() {
  if (mode === "sample") return sampleSnapshot();
  if (mode === "empty") return makeSnapshot([]);
  if (mode === "live" || mode === "staging") return fromFirestore(mode);
  return JSON.parse(await readFile(mode, "utf8"));
}

const template = await readFile(new URL("public/index.template.html", root), "utf8");
const snapshot = await loadSnapshot();
await writeFile(new URL("public/index.html", root), renderPage(template, snapshot));
console.log(`Rendered public/index.html with ${snapshot.events.length} events (${mode}).`);

// The admin dashboard's "Copy discovery prompt" button serves this copy.
await copyFile(new URL("functions/src/discovery-prompt.md", root), new URL("public/admin/discovery-prompt.md", root));
process.exit(0);
