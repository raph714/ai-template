#!/usr/bin/env node
// Renders public/index.html from public/index.template.html.
// {{SITE_NAME}} is replaced with SITE_NAME (env) or the "name" in package.json.
// public/index.html isn't committed: CI and deploys run this first.

import { readFile, writeFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const pkg = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
const siteName = process.env.SITE_NAME || pkg.name;

const template = await readFile(new URL("public/index.template.html", root), "utf8");
await writeFile(new URL("public/index.html", root), template.replaceAll("{{SITE_NAME}}", siteName));
console.log(`Rendered public/index.html for "${siteName}".`);
