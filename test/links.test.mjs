import assert from "node:assert/strict";
import { test } from "node:test";
import { domainGuesses, infoPages, isListing, judgeSite, namedLinks, ownSites, pageInArea, siteIsLeads, urlCore, urlResembles } from "../functions/src/lib/links.js";

const roster = `<h2>Our vendors</h2>
<div><h3>Big O Spuds</h3><p>Potatoes</p><a href="https://instagram.com/bigospudsgp"><img alt="Instagram"></a><a href="https://bigospuds.com">Website</a></div>
<div><h3>Amber Bakes Cakes</h3><a href="https://instagram.com/amberbakes">Instagram</a></div>
<footer><a href="https://instagram.com/goldengrovecollective">Follow us</a><a href="https://www.facebook.com/sharer.php?u=x">Share</a><a href="/about">About</a></footer>`;

test("links next to a vendor's name on a roster page", () => {
  const base = "https://goldengrovecollective.com/vendors";
  assert.deepEqual(namedLinks(roster, base, "Big O Spuds"), ["https://instagram.com/bigospudsgp", "https://bigospuds.com"]);
  assert.deepEqual(namedLinks(roster, base, "Amber Bakes Cakes"), ["https://instagram.com/amberbakes"]);
  assert.deepEqual(namedLinks(roster, base, "Somebody Else"), []);
});

test("a listing page about the lead gives its socials and website, not the platform's", () => {
  const page = `<h1>August Moon Farm</h1><a href="https://augustmoonfarmor.com">Visit website</a><a href="https://instagram.com/augustmoon_farm">IG</a><a href="https://facebook.com/marketspread">Marketspread</a><a href="https://apps.apple.com/app/x">Get the app</a>`;
  assert.deepEqual(namedLinks(page, "https://marketspread.com/vendor/278022/august-moon-farm", "August Moon Farm", { about: true }), ["https://augustmoonfarmor.com", "https://instagram.com/augustmoon_farm"]);
});

test("handles and domains that are the name", () => {
  assert.equal(urlCore("https://instagram.com/curbsideking_541"), "curbsideking_541");
  assert.equal(urlResembles("https://instagram.com/curbsideking_541", "Curbside King"), true);
  assert.equal(urlResembles("https://www.crickethillwinery.com/visit", "Cricket Hill Winery"), true);
  assert.equal(urlResembles("https://www.facebook.com/p/Bickle-Family-Farm-100063717867291", "Bickle Family Farm"), true);
  assert.equal(urlResembles("https://instagram.com/turtletimeglass", "Ashland Art Glass"), false);
});

test("own sites leave out listings and platforms", () => {
  assert.equal(isListing("https://marketspread.com/vendor/1"), true);
  assert.equal(isListing("https://linktr.ee/someone"), true);
  assert.deepEqual(ownSites([{ kind: "website", url: "https://marketspread.com/vendor/1" }, { kind: "instagram", url: "https://instagram.com/x" }, { kind: "website", url: "https://bigospuds.com" }]), ["https://bigospuds.com"]);
});

test("domains a name suggests", () => {
  assert.deepEqual(domainGuesses("Cricket Hill Winery"), ["crickethillwinery.com", "cricket-hill-winery.com", "crickethill.com", "crickethillwinery.net", "crickethillwinery.org"]);
  assert.deepEqual(domainGuesses("Gourdgeous"), ["gourdgeous.com", "gourdgeous.net", "gourdgeous.org"]);
  assert.ok(domainGuesses("Crater Rock Museum").includes("craterrock.com"));
  assert.ok(domainGuesses("Dunbar Farms & Winery").includes("dunbarfarms.com"));
  // Never a domain shorter than 6 letters: grit.com isn't Grit Cellars.
  assert.ok(!domainGuesses("Grit Cellars").includes("grit.com"));
  assert.deepEqual(domainGuesses("BeErs"), []);
});

test("a guessed site is the lead's only when it names it, is local and isn't parked", () => {
  const body = `<p>${"Wine, views and music every weekend. ".repeat(8)}</p>`;
  const site = `<title>Cricket Hill Winery | Tasting Room</title>${body}<p>2400 Hwy 238, Jacksonville, OR 97530</p>`;
  const lead = { name: "Cricket Hill Winery" };
  assert.equal(siteIsLeads(site, lead), true);
  assert.equal(siteIsLeads(site.replace("Jacksonville, OR 97530", "Portland, OR 97201"), lead), false);
  assert.equal(siteIsLeads(`<title>Hill Country Wines</title>${body} Medford`, lead), false);
  assert.equal(siteIsLeads(`<title>crickethillwinery.com is for sale</title>${body} Medford`, lead), false);
  assert.equal(siteIsLeads(`<meta property="og:site_name" content="Cricket Hill Winery"><title>Home</title>${body} 97530`, lead), true);
});

test("the area takes a town with its state, a 975 ZIP or a 541 number, not a town's name as a word", () => {
  const body = `<title>Table Rock | Home</title><p>${"Charting the future of the creator economy. ".repeat(8)}</p>`;
  const lead = { name: "Table Rock Vineyard" };
  assert.equal(siteIsLeads(`${body}<p>We find the best talent in Phoenix and beyond.</p>`, lead), false);
  assert.equal(pageInArea("<p>Call us at (541) 218-5805</p>"), true);
  // Numbers in scripts and drawings aren't ZIP codes.
  assert.equal(pageInArea(`<script>push([["1625"],{97534(){}}])</script><svg><path d="M110.729 4.97539 3.97534"/></svg><p>Hello</p>`), false);
  assert.equal(pageInArea("<p>Talent, Oregon</p>"), true);
  assert.equal(pageInArea(`<script type="application/ld+json">{"addressLocality":"Medford","addressRegion":"OR"}</script>`), true);
  assert.equal(pageInArea(`<meta name="description" content="Small lot wines from Southern Oregon">`), true);
  assert.equal(pageInArea("<p>Find us at 2002 Scenic Ave</p>", { address: "2002 Scenic Ave, Central Point, OR 97502" }), true);
  assert.equal(pageInArea("<p>Every Saturday at the Lithia Artisans Market</p>", { ties: ["Lithia Artisans Market"] }), true);
});

test("a guessed domain that is the whole name counts when the page says the name", () => {
  const html = `<title>Home</title><p>${"Welcome to Willie's Tavern, a family-friendly gathering place. ".repeat(5)}</p>`;
  assert.deepEqual(judgeSite(html, { name: "Willie's Tavern" }, "https://www.williestavern.com/"), { named: true, local: false });
  assert.deepEqual(judgeSite(html, { name: "Willie's Tavern" }, "https://willies.com/"), { named: false, local: false });
});

test("a site's contact and about pages", () => {
  const html = `<a href="/">Home</a><a href="/menu">Menu</a><a href="/contact-us">Get in touch</a><a href="https://x.com/about">About</a><a href="/our-story">Our story</a><a href="/hours">Hours</a>`;
  assert.deepEqual(infoPages(html, "https://drunkengoatsfarm.com/"), ["https://drunkengoatsfarm.com/contact-us", "https://drunkengoatsfarm.com/our-story"]);
});
