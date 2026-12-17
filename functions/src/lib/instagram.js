// Reading Instagram business profiles through Meta's Business Discovery API:
// the parts that don't touch the network.

import { normalizeUrl, socialHandle } from "./text.js";
import { localDate, localTime } from "./time.js";

const HANDLE_RE = /^[a-z0-9._]{1,30}$/;

/** The handle in "@someband", "someband" or an instagram.com profile link, lowercased; null if there isn't one. */
export function instagramHandle(input) {
  const s = String(input || "").trim();
  if (!s) return null;
  const bare = s.replace(/^@/, "").toLowerCase();
  if (HANDLE_RE.test(bare)) return bare;
  const n = normalizeUrl(s);
  if (!n?.key.startsWith("instagram.com/")) return null;
  const handle = socialHandle(n.key);
  return HANDLE_RE.test(handle) ? handle : null;
}

/** The `fields` value for a business_discovery request. */
export function discoveryFields(handle, { limit = 25, after } = {}) {
  const page = `limit(${limit})${after ? `.after(${after})` : ""}`;
  return `business_discovery.username(${handle}){username,name,biography,website,followers_count,media_count,media.${page}{caption,timestamp,permalink,media_type}}`;
}

const TYPES = { IMAGE: "image", VIDEO: "reel", CAROUSEL_ALBUM: "carousel" };

/** The profile and posts from a business_discovery response, with post times in local time. */
export function shapeProfile(bd) {
  const media = bd.media || {};
  return {
    handle: bd.username,
    name: bd.name || null,
    bio: bd.biography || null,
    website: bd.website || null,
    profileUrl: `https://instagram.com/${bd.username}`,
    followers: bd.followers_count ?? null,
    postCount: bd.media_count ?? null,
    posts: (media.data || []).map((p) => {
      const at = new Date(p.timestamp);
      return {
        postedAt: Number.isNaN(at.getTime()) ? p.timestamp : `${localDate(at)}T${localTime(at)}`,
        type: TYPES[p.media_type] || p.media_type?.toLowerCase() || null,
        caption: p.caption || "",
        url: p.permalink,
      };
    }),
    nextCursor: media.paging?.next ? media.paging.cursors?.after || null : null,
  };
}
