# Events API

For sites that push their own events, starting with the pizza site. Each API key belongs to one organization; its events are attached to that organization and approved straight away. They show on the main page after the next publish from `/admin`.

Create a key in `/admin` → **API keys**. It's shown once; store it as a secret on the calling site.

```
Base URL:       https://roguetoday.events/api/v1
Authentication: Authorization: Bearer <api key>
```

## Create or update an event

```
PUT /api/v1/events/{externalId}
Content-Type: application/json
```

`externalId` is your own ID for the event (e.g. your booking ID). Sending the same ID again updates the event. Returns `201` when created, `200` when updated.

```json
{
  "title": "Wood-fired pizza at Example Brewing",
  "startsAt": "2026-12-20T17:00",
  "endsAt": "2026-12-20T21:00",
  "description": "Optional. Plain text; a blank line starts a new paragraph.",
  "venue": {
    "name": "Example Brewing",
    "address": "5 Brew St, Medford, OR 97501",
    "links": [{ "kind": "website", "url": "https://examplebrewing.com" }]
  },
  "orgs": [{ "name": "A band playing too", "kind": "performer" }],
  "price": "Pay as you go",
  "links": [{ "kind": "website", "url": "https://example.com/menu", "label": "Menu" }],
  "image": "https://example.com/photo.jpg"
}
```

| Field | Notes |
|-------|-------|
| `title` | Required. |
| `startsAt` | Required. Local Pacific time (`"2026-12-20T17:00"`), an ISO time with an offset (`"2026-12-21T01:00:00Z"`), or a date alone for an all-day event. |
| `endsAt` | Optional; must be after `startsAt`. Without it, the event leaves the list three hours after it starts. |
| `allDay` | Optional, `true` for all-day events. |
| `venue` | Required: `{ "id" }` of a known venue (venues are organizations of kind venue), or `{ "name", "address", "links" }`. Venues are matched by their links, then by name or address; a new one is created if nothing matches. |
| `organizer` | Optional: who puts it on, if not the venue: `{ "id" }` or `{ "name", "links" }`. |
| `orgs` | Optional. Others involved; your own organization is always attached (unless it's the venue). |
| `price` | Optional. Text (`"$10"`, `"Free"`) or `{ "text", "isFree", "min", "max" }`. |
| `links` | Optional. `kind` is one of `website`, `tickets`, `instagram`, `facebook`, `tiktok`, `youtube`, `spotify`, `bandcamp`, `email`, `other` (guessed from the URL if left out). Replaces the links your key sent before; links added by others stay. |
| `image` | Optional image URL. |

Errors come back as `400` with `{ "error", "details": [ … ] }`.

## Cancel an event

```
DELETE /api/v1/events/{externalId}
```

Marks it cancelled; it drops off at the next publish. A later `PUT` with the same ID brings it back.

## List your events

```
GET /api/v1/events
```

Returns `{ "events": [{ "id", "externalId", "title", "startsAt", "endsAt", "status" }] }`.

## Example

```bash
curl -X PUT "https://roguetoday.events/api/v1/events/booking-123" \
  -H "Authorization: Bearer $ROGUE_TODAY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"title":"Pizza at Example Brewing","startsAt":"2026-12-20T17:00","endsAt":"2026-12-20T21:00","venue":{"name":"Example Brewing","address":"5 Brew St, Medford, OR"}}'
```
