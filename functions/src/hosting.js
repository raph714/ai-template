// Firebase Hosting REST API: release a copy of a channel's current version
// with one or more files swapped. Used to preview builds on the staging channel
// and publish them to live without a full deploy.
// https://firebase.google.com/docs/hosting/api-deploy

import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { GoogleAuth } from "google-auth-library";

const API = "https://firebasehosting.googleapis.com/v1beta1";

let auth;
async function authHeaders() {
  auth ??= new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"] });
  const client = await auth.getClient();
  return client.getRequestHeaders();
}

function toHeaderObject(h) {
  if (h && typeof h.entries === "function") return Object.fromEntries(h.entries());
  return h || {};
}

export function makeHostingClient({ fetchImpl = fetch, getHeaders = authHeaders } = {}) {
  async function call(method, url, body, { raw = false, contentType = "application/json" } = {}) {
    const headers = { ...toHeaderObject(await getHeaders()) };
    if (body !== undefined) headers["Content-Type"] = contentType;
    const res = await fetchImpl(url, {
      method,
      headers,
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) {
      const err = new Error(`Hosting API ${method} ${url.replace(API, "")} failed: HTTP ${res.status} ${text.slice(0, 500)}`);
      err.status = res.status;
      throw err;
    }
    return text ? JSON.parse(text) : {};
  }

  return {
    getChannel: (site, channel) => call("GET", `${API}/sites/${site}/channels/${channel}`),
    getVersion: (name) => call("GET", `${API}/${name}`),
    async listFiles(name) {
      const files = [];
      let pageToken = "";
      do {
        const q = new URLSearchParams({ pageSize: "1000", status: "ACTIVE" });
        if (pageToken) q.set("pageToken", pageToken);
        const page = await call("GET", `${API}/${name}/files?${q}`);
        files.push(...(page.files || []));
        pageToken = page.nextPageToken || "";
      } while (pageToken);
      return files;
    },
    createVersion: (site, config) => call("POST", `${API}/sites/${site}/versions`, { config }),
    populateFiles: (name, files) => call("POST", `${API}/${name}:populateFiles`, { files }),
    upload: (uploadUrl, hash, gz) => call("POST", `${uploadUrl}/${hash}`, gz, { raw: true, contentType: "application/octet-stream" }),
    finalize: (name) => call("PATCH", `${API}/${name}?updateMask=status`, { status: "FINALIZED" }),
    release: (site, channel, versionName) =>
      call("POST", `${API}/sites/${site}/channels/${channel}/releases?versionName=${encodeURIComponent(versionName)}`, {}),
  };
}

/** The URL a channel is served at, and the version it currently serves. */
export async function channelInfo(client, site, channel) {
  const ch = await client.getChannel(site, channel);
  const versionName = ch.release?.version?.name;
  if (!versionName) throw new Error(`The ${channel} channel has nothing deployed yet. Deploy the site once (push to dev or make a release) and try again.`);
  return { url: ch.url, versionName };
}

/**
 * Releases a new version on `channel`: the channel's current files and config,
 * with `replace` ({ "/index.html": "<html>…" }) swapped in.
 */
export async function releaseWithFiles(client, { site, channel, replace }) {
  const { versionName } = await channelInfo(client, site, channel);
  const [current, files] = await Promise.all([client.getVersion(versionName), client.listFiles(versionName)]);

  const manifest = {};
  for (const f of files) manifest[f.path] = f.hash;
  const uploads = new Map();
  for (const [path, content] of Object.entries(replace)) {
    const gz = gzipSync(Buffer.from(content));
    const hash = createHash("sha256").update(gz).digest("hex");
    manifest[path] = hash;
    uploads.set(hash, gz);
  }

  const version = await client.createVersion(site, current.config || {});
  const entries = Object.entries(manifest);
  for (let i = 0; i < entries.length; i += 1000) {
    const res = await client.populateFiles(version.name, Object.fromEntries(entries.slice(i, i + 1000)));
    for (const hash of res.uploadRequiredHashes || []) {
      const gz = uploads.get(hash);
      if (!gz) throw new Error(`Hosting asked for a file it should already have (${hash}). Redeploy the site and try again.`);
      await client.upload(res.uploadUrl, hash, gz);
    }
  }
  await client.finalize(version.name);
  await client.release(site, channel, version.name);
  return { versionName: version.name };
}
