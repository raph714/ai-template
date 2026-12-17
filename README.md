# roguetoday.events

Upcoming events from Rogue Today, live at [roguetoday.events](https://roguetoday.events).

The main page is a static page rendered from approved events and published from the admin dashboard (`/admin`). Events come from AI discovery (via a connector for the Claude or ChatGPT desktop app), the pizza site's API, and admins. See [docs/EVENT_DATA_SPEC.md](docs/EVENT_DATA_SPEC.md) and [docs/EVENTS_API.md](docs/EVENTS_API.md).

## Run locally

```bash
npm ci && npm --prefix functions ci
npm run build
firebase emulators:start --project demo-roguetoday
```

`npm run build` renders `public/index.html` with placeholder events; `npm test` runs the tests. See [docs/INFRASTRUCTURE.md](docs/INFRASTRUCTURE.md#running-it-locally) for seeding the emulator.

## Contributing (short version)

1. Commit straight to `dev` with a Conventional Commit message (e.g. `feat: add event calendar page`). Use a `feature/*` branch and a PR only when asked for.
2. Each push to `dev` deploys to staging.
3. Releases go out when the Release PR on `main` is merged.

See [docs/INFRASTRUCTURE.md](docs/INFRASTRUCTURE.md) for branching, CI/CD, releases and hosting.
