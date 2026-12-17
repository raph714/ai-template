import assert from "node:assert/strict";
import { test } from "node:test";
import { discoveryFields, instagramHandle, shapeProfile } from "../functions/src/lib/instagram.js";

test("instagram handles come from handles and profile links", () => {
  assert.equal(instagramHandle("zispice"), "zispice");
  assert.equal(instagramHandle("@ZiSpice"), "zispice");
  assert.equal(instagramHandle("https://www.instagram.com/zispice/"), "zispice");
  assert.equal(instagramHandle("instagram.com/zi.spice_2?igsh=abc"), "zi.spice_2");
  assert.equal(instagramHandle("https://instagram.com/p/Dgk0o95GHz2/"), null);
  assert.equal(instagramHandle("https://facebook.com/zispice"), null);
  assert.equal(instagramHandle(""), null);
});

test("business discovery fields page through media", () => {
  assert.match(discoveryFields("zispice"), /^business_discovery\.username\(zispice\)\{.*media\.limit\(25\)\{caption,timestamp,permalink,media_type\}\}$/);
  assert.match(discoveryFields("zispice", { limit: 5, after: "QVF" }), /media\.limit\(5\)\.after\(QVF\)\{/);
});

test("profiles come back with local post times", () => {
  const p = shapeProfile({
    username: "zispice",
    name: "Zi Spice",
    biography: "376 E. Main Street, Ashland OR",
    website: "http://www.zispice.com",
    followers_count: 1372,
    media_count: 121,
    media: {
      data: [{ caption: "After Dark: Dessert & Disco", timestamp: "2026-12-04T19:56:16+0000", permalink: "https://www.instagram.com/reel/DgigRp0PDci/", media_type: "VIDEO" }],
      paging: { cursors: { after: "QVF" }, next: "https://graph.facebook.com/..." },
    },
  });
  assert.equal(p.handle, "zispice");
  assert.equal(p.profileUrl, "https://instagram.com/zispice");
  assert.deepEqual(p.posts[0], { postedAt: "2026-12-04T11:56", type: "reel", caption: "After Dark: Dessert & Disco", url: "https://www.instagram.com/reel/DgigRp0PDci/" });
  assert.equal(p.nextCursor, "QVF");
  assert.equal(shapeProfile({ username: "x", media: { data: [], paging: { cursors: { after: "Z" } } } }).nextCursor, null);
});
