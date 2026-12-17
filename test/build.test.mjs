import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("build renders index.html from the template", async () => {
  execFileSync("node", ["scripts/build-site.mjs"], { env: { ...process.env, SITE_NAME: "Test Site" } });
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /Test Site/);
  assert.doesNotMatch(html, /\{\{SITE_NAME\}\}/);
});
