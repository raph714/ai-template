// The MCP connector for AI discovery from the Claude or ChatGPT desktop app.
// Stateless Streamable HTTP: a fresh server per request, JSON responses.

import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { HttpError } from "./db.js";
import { REJECT_REASONS, addDiscoveredOrgs, findMatches, listSources, mergePlaces, rejectEvent, saveSource, setAddresses, submitDiscovered } from "./ingest.js";
import { readInstagram } from "./instagram.js";
import { scanLeads } from "./scan.js";
import { reviewScans, setLinks, settleScans } from "./sweep.js";
import { getNetwork, leadsMissingLinks, listOrgs, markChecked, nextLeads } from "./network.js";
import { TIME_ZONE, localDate } from "./lib/time.js";
import { LINK_KINDS } from "./lib/text.js";
import { ORG_INPUT_KINDS, ORG_KINDS } from "./lib/validate.js";
import { migrateToOrgs } from "./migrate.js";

// A boolean that also takes "true"/"false": clients with an old copy of a tool's schema send unknown flags as strings.
const flag = () => z.preprocess((v) => (v === "true" ? true : v === "false" ? false : v), z.boolean());

const PROMPT = readFileSync(new URL("./discovery-prompt.md", import.meta.url), "utf8");

const link = z.object({
  kind: z.enum(LINK_KINDS).optional().describe("Defaults from the URL"),
  url: z.string().describe("https URL, or an email address"),
  label: z.string().optional().describe('Display text, e.g. "Buy tickets"'),
});

const event = z.object({
  title: z.string(),
  startsAt: z.string().describe(`Local time in ${TIME_ZONE}, e.g. "2026-12-12T19:30", or "2026-12-12" for all day`),
  endsAt: z.string().optional().describe("Local end time, if known"),
  allDay: flag().optional(),
  description: z.string().optional().describe("A few plain sentences in your own words"),
  venue: z
    .object({
      id: z.string().optional().describe("The venue's id from find_matches (venues are orgs); then name can be left out"),
      name: z.string().optional(),
      address: z.string().optional().describe("Street address with town"),
      links: z.array(link).optional().describe("The venue's own website and socials"),
    })
    .describe("Where it is: the place, which is an org of kind venue (a winery, a bar, a park, a hall)"),
  organizer: z
    .object({ id: z.string().optional(), name: z.string().optional(), links: z.array(link).optional() })
    .optional()
    .describe("Who puts it on, when that isn't the venue itself: a group with no place of its own, such as a guitar society or a market's organizers. Leave out for a venue's own event"),
  orgs: z
    .array(
      z.object({
        id: z.string().optional(),
        name: z.string().optional(),
        kind: z.enum(ORG_INPUT_KINDS).optional(),
        links: z.array(link).optional(),
      }),
    )
    .optional()
    .describe("Who is performing, selling or taking part, besides the venue and organizer: don't list the place's own business here. Food trucks are kind foodTruck, other sellers kind vendor. Kind venue is for a business with a place of its own taking part somewhere else (a winery pouring at a festival). A market's vendors and food trucks aren't shown on the event, which just says it has vendors, but they're kept for the network, so send every one you can confirm"),
  price: z.union([z.string(), z.object({ text: z.string().optional(), isFree: z.boolean().optional(), min: z.number().optional(), max: z.number().optional() })]).optional(),
  links: z.array(link).optional().describe("Links for this event only: tickets, event page"),
  image: z.string().optional(),
  sourceUrl: z.string().describe("The page where you found the event"),
  confidence: z.number().min(0).max(1).describe("How sure you are the details are right"),
});

// Every lead is an org; "venue" is still taken for one sent by its old type.
const node = z.object({ type: z.enum(["org", "venue"]).optional().describe('Always "org"'), id: z.string() });

const ok = (data) => ({ content: [{ type: "text", text: JSON.stringify(data, null, 2) }] });
const fail = (err) => ({
  isError: true,
  content: [{ type: "text", text: err instanceof HttpError ? `${err.message}${err.details ? `\n${JSON.stringify(err.details)}` : ""}` : `Error: ${err.message}` }],
});
const guarded = (fn) => async (args) => {
  try {
    return ok(await fn(args));
  } catch (err) {
    if (!(err instanceof HttpError)) console.error("mcp tool failed", err);
    return fail(err);
  }
};

export function buildServer(user) {
  const server = new McpServer({ name: "rogue-today-events", version: "1.0.0" }, { instructions: "Call get_instructions first." });

  server.registerTool(
    "get_instructions",
    { title: "Get discovery instructions", description: "How to run event discovery for Rogue Today. Call this first.", inputSchema: {}, annotations: { readOnlyHint: true } },
    guarded(async () => `Today is ${localDate(new Date())} (${TIME_ZONE}).\n\n${PROMPT}`),
  );

  server.registerTool(
    "list_sources",
    {
      title: "List sources",
      description: "The sites to check for events (venue sites, local calendars, ticketing and social pages), least recently checked first.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    guarded(() => listSources()),
  );

  server.registerTool(
    "find_matches",
    {
      title: "Find matches",
      description:
        "Look up orgs and events we already have, by name, address, link URL, or venue and start time. Places (orgs of kind venue, or with an address) come back as venues, the rest as orgs; either id works where an org id is asked for. Check before submitting.",
      inputSchema: {
        name: z.string().optional().describe("Venue or org name"),
        address: z.string().optional(),
        url: z.string().optional().describe("A website or social link"),
        startsAt: z.string().optional().describe("With venueId or name: find events at that venue at this local time"),
        venueId: z.string().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    guarded((args) => findMatches(args)),
  );

  server.registerTool(
    "submit_events",
    {
      title: "Submit events",
      description:
        "Send events you found. They go into the review queue as pending; nothing is published. Send up to 20 at a time and pass back the runId from the first call.",
      inputSchema: {
        app: z.enum(["claude", "chatgpt", "other"]).describe("Which app you are"),
        runId: z.string().optional().describe("From the first submit_events call in this session"),
        queries: z.array(z.string()).optional().describe("Searches you ran"),
        sourcesVisited: z.array(z.string()).optional().describe("URLs of the sources you checked"),
        via: node.optional().describe("Network discovery: the lead (from next_leads) whose pages or searches turned these events up"),
        events: z.array(event).min(1).max(50),
      },
    },
    guarded((args) => submitDiscovered({ ...args, by: user.email })),
  );

  server.registerTool(
    "add_orgs",
    {
      title: "Add orgs",
      description:
        "Network discovery: add vendors, makers, performers or organizers we don't have yet, without an event, such as every artist on a market's roster or every band on a festival's lineup page. Each becomes a lead, so its own future events get searched. Existing orgs only gain links. Up to 100 at a time.",
      inputSchema: {
        app: z.enum(["claude", "chatgpt", "other"]).describe("Which app you are"),
        runId: z.string().optional().describe("From the first submit_events or add_orgs call in this session"),
        via: node.optional().describe("The lead whose roster or lineup listed them, e.g. the market's org"),
        sourceUrl: z.string().optional().describe("The roster or lineup page"),
        orgs: z
          .array(
            z.object({
              name: z.string().describe("Business or stage name as they list it"),
              kind: z.enum(ORG_INPUT_KINDS).optional().describe("Defaults to vendor. Food trucks, carts and trailers are foodTruck; sending foodTruck for a known org filed as a vendor moves it to foodTruck. Kind venue is a place (a gallery on an art walk's list); organizer is a group with no place of its own"),
              description: z.string().optional().describe("What they make or do, in a few words"),
              links: z.array(link).optional().describe("Their website, shop and socials"),
            }),
          )
          .min(1)
          .max(100),
      },
    },
    guarded((args) => addDiscoveredOrgs({ ...args, by: user.email })),
  );

  server.registerTool(
    "next_leads",
    {
      title: "Next leads",
      description:
        "Network discovery: the orgs to search next (venues are orgs of kind venue), highest expected yield first: events an admin flagged to have their lineup found and markets short of vendors (marketGaps), busy venues, food trucks (foodTruck) and the venues that host them (hostsFoodTrucks), vendors and organizers, and leads that turned up the most before. Each comes with its links, its known partners and the upcoming events we already have for it.",
      inputSchema: {
        limit: z.number().int().min(1).max(50).optional().describe("How many (default 10)"),
        from: node.optional().describe("Only this org, its partners and the orgs found from it"),
      },
      annotations: { readOnlyHint: true },
    },
    guarded((args) => nextLeads(args)),
  );

  server.registerTool(
    "scan_leads",
    {
      title: "Scan leads",
      description:
        "Read several leads at once on the server, so you don't fetch their pages one by one: the next leads (as next_leads picks them) or the ones you name. For each, it reads its own website, the site's events and calendar pages, iCal feeds and events-calendar data, and its recent Instagram posts, and returns the dated events it found (local times, ready for submit_events), lines of text that mention dates or weekly happenings, recent post captions, the events we already have for it (known), and newLinks: a website its Instagram lists that we don't have (send it with set_links). Judge them yourself: check the details, skip what's known or out of scope, and open a page only where a snippet is unclear. found is false when nothing turned up; mark those checked together with mark_checked leads. Facebook and ticketing sites aren't read.",
      inputSchema: {
        leads: z.array(node).max(15).optional().describe("Leads to scan; leave out to scan the next ones"),
        limit: z.number().int().min(1).max(15).optional().describe("Without leads: how many of the next leads (default 8)"),
        days: z.number().int().min(1).max(120).optional().describe("How far ahead to keep events (default 60)"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    guarded((args) => scanLeads(args)),
  );

  server.registerTool(
    "review_scans",
    {
      title: "Review scans",
      description:
        "Network discovery, first: leads the server already scanned with no AI, whose finds need judging, best lead first. The server has already added the events it could place and marked leads with nothing new as checked; these are the rest. Each lead has the events we already have (known), dated events it couldn't place (events, numbered n, with why: venue unknown, somewhere else, or repeats), date lines from its pages (lines) and recent captions that mention a date or day (posts). Settle each with settle_scans, or with submit_events via the lead for events you found in lines or posts.",
      inputSchema: { limit: z.number().int().min(1).max(25).optional().describe("How many leads (default 10)") },
      annotations: { readOnlyHint: true },
    },
    guarded((args) => reviewScans(args)),
  );

  server.registerTool(
    "settle_scans",
    {
      title: "Settle scans",
      description:
        "Settle leads from review_scans, several at once. For each lead: events to accept by n (with venue where it was unknown or somewhere else, dates for each date of a repeating one, and a better title, description or orgs if needed); no events when nothing in it is new or in scope; or retire / outOfArea. Accepted events go into the review queue as pending, the lead is marked checked, and it leaves the queue. Events you found in its lines or posts go through submit_events with via the lead, which also settles it.",
      inputSchema: {
        app: z.enum(["claude", "chatgpt", "other"]).describe("Which app you are"),
        runId: z.string().optional().describe("From an earlier submit_events, add_orgs or settle_scans call in this session"),
        leads: z
          .array(
            z.object({
              id: z.string().describe("The lead's id from review_scans"),
              events: z
                .array(
                  z.object({
                    n: z.number().int().describe("The queued event's n"),
                    venue: event.shape.venue.optional().describe("Where it is, when the lead isn't the venue: { id } from find_matches, or { name, address, links }"),
                    dates: z.array(z.string()).optional().describe('A repeating event: each local start time in range, e.g. ["2026-12-17T19:00", "2026-12-24T19:00"]'),
                    title: z.string().optional(),
                    description: z.string().optional(),
                    organizer: event.shape.organizer,
                    orgs: event.shape.orgs.describe("Everyone in it; leave out to list the lead (unless it's the venue)"),
                    confidence: z.number().min(0).max(1).optional(),
                  }),
                )
                .optional()
                .describe("Queued events to accept; leave out when there's nothing to add"),
              outOfArea: flag().optional(),
              retire: flag().optional().describe("Out of scope: drop it for good and withdraw its pending events"),
            }),
          )
          .min(1)
          .max(25),
      },
    },
    guarded((args) => settleScans({ ...args, by: user.email })),
  );

  server.registerTool(
    "missing_links",
    {
      title: "Missing links",
      description:
        "Leads we can't scan because we have no website or Instagram for them, best first. Each has its name, kind, place, who it was found via and works with (partners), any links it does have (has, such as a Facebook page), and Instagram profiles and websites the server found by guessing that name it but don't say where they are (maybe: check the name and town). Find each one's own website and Instagram and send them with set_links, or none when there's nothing.",
      inputSchema: { limit: z.number().int().min(1).max(50).optional().describe("How many (default 30)") },
      annotations: { readOnlyHint: true },
    },
    guarded((args) => leadsMissingLinks(args)),
  );

  server.registerTool(
    "set_links",
    {
      title: "Set links",
      description:
        "Send the links you found for leads from missing_links, by id: their own website, Instagram and other socials. The server scans each one with new links in its next batch. Send none: true for a lead you searched and found nothing for, so it isn't offered again for 60 days. A link another org already has isn't added; it comes back as alreadyOn, which means the two are probably the same business (merge_places). Up to 50 at a time.",
      inputSchema: {
        leads: z
          .array(
            z.object({
              id: z.string(),
              links: z.array(z.string()).max(10).optional().describe("URLs: website, Instagram profile, Facebook page"),
              none: flag().optional().describe("Searched; found no website or socials of its own"),
            }),
          )
          .min(1)
          .max(50),
      },
      annotations: { idempotentHint: true },
    },
    guarded((args) => setLinks(args)),
  );

  server.registerTool(
    "list_orgs",
    {
      title: "List orgs",
      description:
        'Every org we have (venues, vendors, performers, organizers), by name, with its links. Filter by kind, by a link kind it lacks (missing "instagram" to find vendors with no Instagram yet) or has, and by words in its name. To add a link you found, send the org to add_orgs under its name here.',
      inputSchema: {
        kind: z.enum(ORG_KINDS).optional(),
        missing: z.enum(LINK_KINDS).optional().describe("Only orgs without a link of this kind"),
        has: z.enum(LINK_KINDS).optional().describe("Only orgs with a link of this kind"),
        query: z.string().optional().describe("Words the name must contain"),
        foodTruck: z
          .boolean()
          .optional()
          .describe('Only food trucks: kind foodTruck, or any non-performer whose name or description says truck, cart or trailer. With kind "vendor", the trucks still filed as vendors; move each with add_orgs, kind foodTruck'),
        limit: z.number().int().min(1).max(200).optional().describe("How many (default 100)"),
        offset: z.number().int().min(0).optional().describe("nextOffset from the last call"),
      },
      annotations: { readOnlyHint: true },
    },
    guarded((args) => listOrgs(args)),
  );

  server.registerTool(
    "read_instagram",
    {
      title: "Read Instagram",
      description:
        "Read a business's Instagram profile and recent posts (newest first, with captions and local post times). Works for business accounts, not personal ones. Event announcements are usually in the captions; the post URL is the event's sourceUrl.",
      inputSchema: {
        handle: z.string().describe('The handle ("someband" or "@someband") or profile link'),
        limit: z.number().int().min(1).max(50).optional().describe("How many posts (default 25)"),
        after: z.string().optional().describe("nextCursor from the last call, for older posts"),
      },
      annotations: { readOnlyHint: true },
    },
    guarded((args) => readInstagram(args)),
  );

  server.registerTool(
    "get_network",
    {
      title: "Get network",
      description: "Who an org works with: partners that share events with it (as venue, organizer, act or vendor), how often, and their recent shared events.",
      inputSchema: { type: z.enum(["org", "venue"]).optional().describe('Always "org"'), id: z.string() },
      annotations: { readOnlyHint: true },
    },
    guarded((args) => getNetwork(args)),
  );

  server.registerTool(
    "mark_checked",
    {
      title: "Mark a lead checked",
      description:
        "Record that you searched a lead and found nothing new, so it moves down the list. Set outOfArea when everything it does is outside the Rogue Valley. Set retire when the lead is out of scope (an established theatre or performing-arts institution, a touring act, a college team): it leaves the list for good, its pending events are withdrawn, and new events with it are refused. Not needed after submit_events with via.",
      inputSchema: {
        type: z.enum(["org", "venue"]).optional(),
        id: z.string().optional(),
        outOfArea: flag().optional(),
        retire: flag().optional().describe("Out of scope: drop it for good and withdraw its pending events"),
        runId: z.string().optional().describe("The runId from submit_events, if you have one"),
        leads: z
          .array(z.object({ type: z.enum(["org", "venue"]).optional(), id: z.string(), outOfArea: flag().optional(), retire: flag().optional() }))
          .max(50)
          .optional()
          .describe("Several leads at once, in place of type and id, e.g. every lead in a scan_leads result that turned up nothing"),
      },
    },
    guarded((args) => markChecked(args)),
  );

  server.registerTool(
    "reject_event",
    {
      title: "Reject an event",
      description:
        'Take an event off the calendar, pending or approved, by its id from find_matches or submit_events. reason "duplicate" with duplicateOf (the event to keep) moves its orgs, vendors and links onto that one first. "cancelled" marks it cancelled, for an event the venue or organizer called off. Use the others for events out of scope, with wrong details, or that aren\'t events. Only for problems you\'ve confirmed on the venue\'s or organizer\'s own page or posts.',
      inputSchema: {
        id: z.string().describe("The event to take off"),
        reason: z.enum(REJECT_REASONS),
        duplicateOf: z.string().optional().describe('With reason "duplicate": the id of the event to keep'),
        note: z.string().optional().describe("What you found, e.g. the post that says it's cancelled"),
      },
      annotations: { destructiveHint: true, idempotentHint: true },
    },
    guarded((args) => rejectEvent(user, args)),
  );

  server.registerTool(
    "merge_places",
    {
      title: "Merge duplicate orgs",
      description:
        "Merge two records for the same org (venues are orgs). Pass both names as stored (keepName, mergeName): the person approving sees those, not the ids, and the merge is refused if a name doesn't match its id. mergeId's links move to keepId (and any address, description or image keepId lacks), every event with it as venue, organizer, act or vendor has keepId instead, events then listed twice keep one copy, and mergeId is deleted. Can't be undone, so confirm they're the same place or business first (same address, website or social handle) with find_matches. Keep the one with more events or the better name. A claimed org can only be the one kept.",
      inputSchema: {
        type: z.enum(["org", "venue"]).optional().describe('Always "org"'),
        keepName: z.string().describe("The kept record's name, exactly as stored. Shown to the person approving the merge, and checked against keepId"),
        mergeName: z.string().describe("The duplicate's name, exactly as stored. Shown to the person approving the merge, and checked against mergeId"),
        keepId: z.string().describe("The record to keep"),
        mergeId: z.string().describe("The duplicate to merge into it and delete"),
      },
      annotations: { destructiveHint: true },
    },
    guarded((args) => mergePlaces(user, args)),
  );

  server.registerTool(
    "set_addresses",
    {
      title: "Set place addresses",
      description:
        "Give places (venues are orgs) their street addresses, such as a venue whose address is only a town, so it can go on the map. Look each one up first (its own website, or listings that agree) and send the full street address with town, state and ZIP. Each by id from list_orgs or find_matches, with its name as stored, which is checked against the id. A claimed org is left as it is. The map looks changed addresses up at the next site build. Up to 50 at a time.",
      inputSchema: {
        places: z
          .array(
            z.object({
              id: z.string(),
              name: z.string().describe("The place's name, exactly as stored; checked against id"),
              address: z.string().describe('Street address with town, state and ZIP, e.g. "114 Talent Ave, Talent, OR 97540"'),
            }),
          )
          .min(1)
          .max(50),
      },
      annotations: { idempotentHint: true },
    },
    guarded((args) => setAddresses(args.places)),
  );

  server.registerTool(
    "migrate_to_orgs",
    {
      title: "Make every venue an org",
      description:
        "One-time move: every venue becomes an org of kind venue. A venue that is the same business as an org we have (its owner, a shared link or the same name; never a performer by name, nor an organizer by a link alone unless one name holds the other) folds into that org, which keeps its id and gains the venue's address, pin, links and discovery history; any other venue becomes an org under its own id. Orgs that are places (paired with a venue, holding events at their own place, or organizers with an address) become kind venue. Each event then has its venue as an org and, where one of its orgs is the only organizer, that org as its organizer; events now listed twice keep one copy. Without apply it only reports the plan. With apply it can't be undone; run it again if it stops part way.",
      inputSchema: { apply: flag().optional().describe("Carry out the plan. Leave out to see it first") },
      annotations: { destructiveHint: true },
    },
    guarded((args) => migrateToOrgs({ apply: args.apply === true })),
  );

  server.registerTool(
    "add_source",
    {
      title: "Suggest a source",
      description: "Suggest a site worth checking regularly. An admin approves it before it shows in list_sources.",
      inputSchema: { name: z.string(), url: z.string(), notes: z.string().optional().describe("What it covers and how often it updates") },
    },
    guarded((args) => saveSource({ ...args, status: "suggested" }, user.email)),
  );

  return server;
}

export async function handleMcp(req, res, user) {
  if (req.method !== "POST") {
    res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Use POST." }, id: null });
    return;
  }
  const server = buildServer(user);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    transport.close();
    server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
